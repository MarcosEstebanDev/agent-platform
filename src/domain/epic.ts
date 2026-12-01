import type { Ticket } from './ticket.js';

/**
 * Épicas (fase 4c, ADR 0028). Dominio puro: qué es un plan válido, cuándo
 * arranca cada hijo y qué dice el estado de los hijos del estado de la épica.
 *
 * El Tech Lead propone y una persona aprueba: el plan es una opinión hasta
 * que alguien lo convierte en tickets.
 */

/** Más hijos que esto es otra épica, no un plan. */
export const MAX_SUBTICKETS = 5;
const MAX_TITLE_CHARS = 120;
const MAX_TASK_CHARS = 4_000;
const MAX_SUMMARY_CHARS = 1_000;

export interface PlannedSubticket {
  /** Identificador dentro del plan ("1", "api"…), para las dependencias. */
  key: string;
  title: string;
  task: string;
  /** La `key` de un subticket ANTERIOR del plan. Una sola: cadenas, no grafos. */
  dependsOn?: string;
}

export interface EpicPlan {
  summary: string;
  subtickets: PlannedSubticket[];
}

export type PlanParse = { ok: true; plan: EpicPlan } | { ok: false; reason: string };

/**
 * Lo que llegó en los argumentos de submit_plan, validado. A diferencia del
 * Reviewer, un plan inválido NO se acepta igual: convertirlo en tickets
 * multiplicaría el error por N.
 */
export function parsePlan(args: Record<string, unknown> | null): PlanParse {
  if (!args) return { ok: false, reason: 'El Tech Lead no entregó un plan (no llamó a submit_plan).' };
  const raw = Array.isArray(args.subtickets) ? args.subtickets : [];
  if (raw.length === 0) return { ok: false, reason: 'El plan no tiene subtickets.' };
  if (raw.length > MAX_SUBTICKETS) {
    return { ok: false, reason: `El plan tiene ${raw.length} subtickets; el máximo es ${MAX_SUBTICKETS}.` };
  }

  const subtickets: PlannedSubticket[] = [];
  const seen = new Set<string>();
  for (const [i, item] of raw.entries()) {
    if (typeof item !== 'object' || item === null) return { ok: false, reason: `El subticket ${i + 1} no es un objeto.` };
    const fields = item as Record<string, unknown>;
    const { key, title, task } = fields;
    const deps = dependencyFields(fields);
    if (deps.length > 1) {
      return { ok: false, reason: `El subticket ${i + 1} tiene más de una dependencia (${deps.join(', ')}); el máximo es una.` };
    }
    const dependsOn = deps[0];
    const k = typeof key === 'string' && key.trim() ? key.trim() : String(i + 1);
    if (seen.has(k)) return { ok: false, reason: `La key "${k}" está repetida.` };
    if (typeof title !== 'string' || !title.trim()) return { ok: false, reason: `El subticket "${k}" no tiene título.` };
    if (typeof task !== 'string' || !task.trim()) return { ok: false, reason: `El subticket "${k}" no tiene tarea.` };

    const dep = dependsOn;
    // Solo hacia atrás: así no puede haber ciclos, y el orden del plan es un
    // orden válido de ejecución.
    if (dep !== undefined && !seen.has(dep)) {
      return { ok: false, reason: `El subticket "${k}" depende de "${dep}", que no es un subticket anterior del plan.` };
    }
    seen.add(k);
    subtickets.push({
      key: k,
      title: title.trim().slice(0, MAX_TITLE_CHARS),
      task: task.trim().slice(0, MAX_TASK_CHARS),
      ...(dep !== undefined ? { dependsOn: dep } : {}),
    });
  }
  const summary = typeof args.summary === 'string' ? args.summary.trim().slice(0, MAX_SUMMARY_CHARS) : '';
  return { ok: true, plan: { summary, subtickets } };
}

/**
 * Los valores de dependencia de un subticket, sin repetir. Una dependencia no
 * se puede perder en silencio: en la demo del 2026-12-01, qwen3.8-27b escribió
 * "dependsOn_key_de_area" en vez de "dependsOn", el parser lo ignoró y el plan
 * quedó sin dependencias. Cualquier campo que empiece con "depends" cuenta
 * como dependencia; si nombra algo que no es un subticket anterior, la
 * validación de siempre lo rechaza.
 */
function dependencyFields(fields: Record<string, unknown>): string[] {
  const values = Object.entries(fields)
    .filter(([name, value]) => /^depends/i.test(name) && typeof value === 'string' && value.trim())
    .map(([, value]) => (value as string).trim());
  return [...new Set(values)];
}

/** El plan guardado en el ticket. Null si no hay o si no se puede leer. */
export function readPlan(json: string | null): EpicPlan | null {
  if (!json) return null;
  try {
    const parsed = parsePlan(JSON.parse(json) as Record<string, unknown>);
    return parsed.ok ? parsed.plan : null;
  } catch {
    return null;
  }
}

/** La tarea del Tech Lead: la épica y qué hay en el repo. */
export function techLeadTask(epicTask: string, repoFiles: readonly string[]): string {
  const files = repoFiles.slice(0, 200);
  return [
    'La épica que tenés que partir en tickets:',
    '"""',
    epicTask.trim(),
    '"""',
    '',
    'Archivos que hay hoy en el repo (relativos a /workspace):',
    ...(files.length > 0 ? files.map((f) => `- ${f}`) : ['- (repo vacío)']),
    ...(repoFiles.length > files.length ? [`- … y ${repoFiles.length - files.length} más`] : []),
    '',
    `Entregá el plan con submit_plan: entre 1 y ${MAX_SUBTICKETS} subtickets.`,
  ].join('\n');
}

/**
 * Los hijos que ya pueden arrancar: en BACKLOG y con su dependencia en DONE
 * (o sin dependencia). Con la rama base que les toca: la de su dependencia,
 * para que el PR salga encadenado sobre ese trabajo.
 */
export function readyChildren(children: readonly Ticket[]): Array<{ ticket: Ticket; baseBranch: string | null }> {
  const byId = new Map(children.map((c) => [c.id, c]));
  const ready: Array<{ ticket: Ticket; baseBranch: string | null }> = [];
  for (const child of children) {
    if (child.status !== 'BACKLOG') continue;
    if (child.dependsOnId === null) {
      ready.push({ ticket: child, baseBranch: null });
      continue;
    }
    const dep = byId.get(child.dependsOnId);
    // Sin rama no hay sobre qué encadenar: un DONE siempre tiene rama, pero
    // si faltara, mejor esperar que arrancar desde la base sin ese código.
    if (dep && dep.status === 'DONE' && dep.branch) ready.push({ ticket: child, baseBranch: dep.branch });
  }
  return ready;
}

export type EpicVerdict =
  | { status: 'DONE' }
  | { status: 'FAILED'; reason: string }
  | { status: 'DELEGATED'; done: number; total: number };

/**
 * Qué dice el estado de los hijos del estado de la épica. DONE cuando todos
 * lo están; FAILED si alguno falló (reintentarlo la devuelve a DELEGATED).
 */
export function epicVerdict(children: readonly Pick<Ticket, 'title' | 'status'>[]): EpicVerdict {
  if (children.length === 0) return { status: 'FAILED', reason: 'La épica no tiene hijos.' };
  const failed = children.filter((c) => c.status === 'FAILED');
  if (failed.length > 0) {
    return { status: 'FAILED', reason: `Falló: ${failed.map((c) => `"${c.title}"`).join(', ')}. Reintentá ese hijo.` };
  }
  const done = children.filter((c) => c.status === 'DONE').length;
  return done === children.length ? { status: 'DONE' } : { status: 'DELEGATED', done, total: children.length };
}

const REJECTION_HEADER = 'Una persona rechazó planes anteriores. Motivos, del más viejo al más nuevo:';
const MAX_REJECTIONS = 5;

/**
 * El feedback para el Tech Lead después de un rechazo (backlog #7). Suma el
 * motivo nuevo a los anteriores en vez de pisarlos: en la demo de la 4c hubo
 * 4 rechazos, y en cada uno había que repetir lo que seguía valiendo.
 */
export function rejectionFeedback(previous: string | null, motive: string): string {
  const motives = previousMotives(previous);
  motives.push(motive.replace(/\s+/g, ' ').trim() || 'Sin motivo.');
  const kept = motives.slice(-MAX_REJECTIONS);
  return [
    REJECTION_HEADER,
    ...kept.map((m) => `- ${m}`),
    'Hacé un plan nuevo que tenga en cuenta TODOS estos motivos.',
  ].join('\n');
}

function previousMotives(feedback: string | null): string[] {
  if (!feedback?.startsWith(REJECTION_HEADER)) return [];
  return feedback
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2));
}
