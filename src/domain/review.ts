/**
 * La revisión del Reviewer: qué entrega, qué recibe y qué le vuelve al
 * Developer. Dominio puro (ADR 0022).
 */

export type ReviewVerdict = 'approve' | 'request_changes';

export interface ReviewComment {
  path?: string;
  comment: string;
}

export interface Review {
  verdict: ReviewVerdict;
  summary: string;
  comments: ReviewComment[];
  /** El Reviewer no llamó a submit_review ni dejó texto: no hay revisión. */
  missing?: boolean;
  /**
   * No llamó a submit_review pero escribió su revisión como texto (ADR 0024):
   * se toma como pedido de cambios, con la prosa como comentario.
   */
  fromProse?: boolean;
}

/** Más que esto en un comentario es ruido para el Developer y para el PR. */
const MAX_COMMENTS = 10;
const MAX_COMMENT_CHARS = 500;
/** La prosa trae varios problemas juntos: entra más que en un comentario. */
const MAX_PROSE_CHARS = 2_000;

/**
 * Lo que llegó en los argumentos de submit_review, validado. El modelo puede
 * mandar cualquier cosa: un veredicto desconocido o pedir cambios sin decir
 * cuáles no puede frenar el trabajo.
 *
 * Sin argumentos, `prose` es lo que el Reviewer escribió como texto. En el
 * eval 2 (spec 008) eran objeciones reales que se tomaban como aprobación:
 * ahora vuelven al Developer como pedido de cambios (ADR 0024).
 */
export function parseReview(args: Record<string, unknown> | null, prose?: string | null): Review {
  if (!args && prose?.trim()) {
    return {
      verdict: 'request_changes',
      summary: 'El Reviewer escribió su revisión como texto, sin submit_review.',
      comments: [{ comment: prose.trim().slice(0, MAX_PROSE_CHARS) }],
      fromProse: true,
    };
  }
  if (!args) {
    return {
      verdict: 'approve',
      summary: 'El Reviewer terminó sin entregar una revisión: se sigue sin su opinión.',
      comments: [],
      missing: true,
    };
  }
  const comments = (Array.isArray(args.comments) ? args.comments : [])
    .map((c): ReviewComment | null => {
      if (typeof c === 'string') return { comment: c.slice(0, MAX_COMMENT_CHARS) };
      if (typeof c !== 'object' || c === null) return null;
      const { path, comment } = c as { path?: unknown; comment?: unknown };
      if (typeof comment !== 'string' || !comment.trim()) return null;
      return {
        ...(typeof path === 'string' && path.trim() ? { path: path.trim() } : {}),
        comment: comment.trim().slice(0, MAX_COMMENT_CHARS),
      };
    })
    .filter((c): c is ReviewComment => c !== null)
    .slice(0, MAX_COMMENTS);

  const summary = typeof args.summary === 'string' ? args.summary.trim().slice(0, MAX_COMMENT_CHARS) : '';
  // Pedir cambios sin decir nada no le sirve a nadie: cuenta como aprobado.
  // Pero el resumen ya dice qué está mal (ADR 0027): en la demo del
  // 2026-12-01 el Reviewer pidió cambios con "Falta implementar toRoman…" y
  // sin comments, y la traza y el PR mostraban "aprobado".
  const explained = comments.length > 0 || summary.length > 0;
  const verdict: ReviewVerdict = args.verdict === 'request_changes' && explained ? 'request_changes' : 'approve';
  return { verdict, summary, comments };
}

export interface ChangeSet {
  files: string[];
  deleted: string[];
}

/** La tarea del Reviewer: la del ticket y qué cambió. */
export function reviewTask(ticketTask: string, changes: ChangeSet): string {
  const lines = [
    'La tarea que tenía que cumplir el otro agente:',
    '"""',
    ticketTask.trim(),
    '"""',
    '',
    'Archivos que cambió o creó:',
    ...(changes.files.length > 0 ? changes.files.map((f) => `- ${f}`) : ['- (ninguno)']),
  ];
  if (changes.deleted.length > 0) {
    lines.push('', 'Archivos que borró:', ...changes.deleted.map((f) => `- ${f}`));
  }
  lines.push('', 'Revisá el cambio y entregá tu veredicto con submit_review.');
  return lines.join('\n');
}

/** Lo que vuelve al Developer cuando el Reviewer pide cambios. */
export function reviewFeedback(review: Review): string {
  return [
    'Un revisor miró tu cambio y pidió cambios antes de abrir el PR:',
    review.summary ? `Resumen: ${review.summary}` : '',
    ...review.comments.map((c) => `- ${c.path ? `${c.path}: ` : ''}${c.comment}`),
    'Corregí esto sobre el workspace actual (tu trabajo anterior sigue ahí) y volvé a correr los tests.',
  ]
    .filter(Boolean)
    .join('\n');
}
