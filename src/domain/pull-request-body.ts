import type { SkippedFile } from './ports/sandbox.port.js';

/**
 * El contenido del Pull Request. Dominio puro.
 *
 * Se arma desde la traza y nunca desde el texto del agente: es evidencia
 * verificable, no una narracion del modelo sobre si mismo (ADR 0007). Por eso
 * los eventos `text` se ignoran a proposito.
 */

/** Un evento tal como sale de la traza persistida: tipo + payload. */
export interface TraceEvent {
  type: string;
  payload: unknown;
}

export interface PullRequestBodyInput {
  ticket: { id: string; title: string; task: string };
  run: {
    id: string;
    model: string;
    iterations: number;
    inputTokens: number;
    outputTokens: number;
  };
  /** Rutas de lo que se commitea. */
  files: string[];
  /** Rutas que el commit borra (ADR 0019). */
  deleted?: string[];
  skipped: SkippedFile[];
  events: TraceEvent[];
}

/** `feature/TICKET-<id>`, con sufijo cuando la rama ya existe y no es nuestra. */
export function branchFor(ticketId: string, attempt = 1): string {
  const base = `feature/TICKET-${ticketId}`;
  return attempt <= 1 ? base : `${base}-${attempt}`;
}

export function buildPullRequestBody(input: PullRequestBodyInput): string {
  const { ticket, run, files, skipped, events } = input;
  const deleted = input.deleted ?? [];

  const lines = [`## ${ticket.title}`, '', ticket.task, '', '### Qué hizo el agente', ''];
  lines.push(`- ${files.length} ${files.length === 1 ? 'archivo escrito' : 'archivos escritos'}`);
  if (deleted.length > 0) {
    lines.push(`- ${deleted.length} ${deleted.length === 1 ? 'archivo borrado' : 'archivos borrados'}`);
  }
  for (const command of commandsWithExitCode(events)) {
    lines.push(`- \`${command.command}\` → exit ${command.exitCode ?? '?'}`);
  }

  if (deleted.length > 0) {
    // Se listan aparte: un borrado no tiene diff de contenido que lo explique,
    // y el que revisa tiene que poder verlo sin abrir cada archivo.
    lines.push('', '### Archivos borrados', '');
    for (const path of deleted) lines.push(`- \`${path}\``);
  }

  const reviews = reviewsOf(events);
  if (reviews.length > 0) {
    // El Reviewer opina; el veredicto es de CI (ADR 0007). Va en el PR para
    // que el humano que lo mira sepa que ya hubo una revision, y que dijo.
    lines.push('', '### Revisión', '');
    for (const r of reviews) {
      const label = r.missing
        ? 'sin revisión (el Reviewer no entregó veredicto)'
        : r.fromProse
          ? 'pidió cambios (revisión escrita como texto, sin submit_review)'
          : r.verdict === 'approve'
            ? 'aprobado'
            : 'pidió cambios';
      // En la prosa, el resumen es la etiqueta: lo que dijo va en el comentario.
      const summary = r.summary && !r.missing && !r.fromProse ? ` — ${flat(r.summary, 200)}` : '';
      lines.push(`- Ronda ${r.round}: ${label}${summary}`);
      for (const c of r.comments) lines.push(`  - ${c.path ? `\`${c.path}\`: ` : ''}${flat(c.comment, 300)}`);
    }
  }

  const qa = qaOf(events);
  if (qa.tests || qa.runs.length > 0) {
    // Los tests de QA no van en el PR (ADR 0026): se dice que existieron y
    // que dieron, para que el humano sepa que hubo una verificacion mas.
    lines.push('', '### QA', '');
    if (qa.tests?.missing || !qa.tests?.files?.length) {
      lines.push('- QA no dejó tests de aceptación: se siguió sin ellos');
    } else {
      const n = qa.tests.files.length;
      const summary = qa.tests.summary ? ` — ${flat(qa.tests.summary, 200)}` : '';
      lines.push(
        qa.tests.reused
          ? `- ${n} ${n === 1 ? 'archivo' : 'archivos'} de tests de aceptación de un intento anterior, reusados y fuera del PR`
          : `- ${n} ${n === 1 ? 'archivo' : 'archivos'} de tests de aceptación, escritos antes del código y fuera del PR${summary}`,
      );
    }
    for (const r of qa.runs) {
      lines.push(`- Corrida ${r.round}: ${r.passed}/${r.total} tests de aceptación pasan`);
      for (const f of r.failures ?? []) lines.push(`  - ${flat(f.name, 120)}: ${flat(f.detail, 200)}`);
    }
  }

  if (skipped.length > 0) {
    // Un PR incompleto sin explicacion es peor que uno que dice que falta.
    lines.push('', '### Quedó afuera del rescate', '');
    for (const s of skipped) lines.push(`- ${s.path} (${s.reason})`);
  }

  const tokens = run.inputTokens + run.outputTokens;
  lines.push(
    '',
    '---',
    `Ticket: ${ticket.id} · Corrida: ${run.id} · Modelo: ${run.model} · ` +
      `${run.iterations} iteraciones · ${formatTokens(tokens)} tokens`,
  );
  return lines.join('\n');
}

/**
 * Empareja cada `tool_call` de bash con el `tool_result` que le sigue.
 *
 * El exit code sale del preview (`exit code: N`), que es lo que el runner
 * registra como primera linea de la salida del comando.
 */
function commandsWithExitCode(
  events: TraceEvent[],
): Array<{ command: string; exitCode: number | null }> {
  const out: Array<{ command: string; exitCode: number | null }> = [];
  let pending: string | null = null;

  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === 'tool_call' && payload.name === 'bash') {
      const args = (payload.args ?? {}) as Record<string, unknown>;
      pending = typeof args.command === 'string' ? args.command : null;
    } else if (event.type === 'tool_result' && pending !== null) {
      const preview = typeof payload.preview === 'string' ? payload.preview : '';
      const match = /exit code: (-?\d+)/.exec(preview);
      out.push({ command: oneLine(pending), exitCode: match ? Number(match[1]) : null });
      pending = null;
    }
  }
  return out;
}

/** Una linea, con un techo mas generoso que el de los comandos. */
function flat(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

function oneLine(command: string): string {
  const flat = command.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

interface ReviewEntry {
  round: number;
  verdict: string;
  summary: string;
  comments: Array<{ path?: string; comment: string }>;
  missing?: boolean;
  fromProse?: boolean;
}

interface QaTestsEntry {
  files?: string[];
  summary?: string;
  missing?: boolean;
  reused?: boolean;
}

interface QaRunEntry {
  round: number;
  total: number;
  passed: number;
  failures?: Array<{ name: string; detail: string }>;
}

/** Lo que dejo QA en la traza (ADR 0026): sus tests y cada corrida. */
function qaOf(events: TraceEvent[]): { tests?: QaTestsEntry; runs: QaRunEntry[] } {
  const tests = events.find((e) => e.type === 'qa_tests')?.payload as QaTestsEntry | undefined;
  const runs = events
    .filter((e) => e.type === 'qa')
    .map((e) => e.payload as QaRunEntry)
    .filter((r) => r && typeof r.round === 'number');
  return { tests, runs };
}

/** Los veredictos del Reviewer, tal como quedaron en la traza (ADR 0022). */
function reviewsOf(events: TraceEvent[]): ReviewEntry[] {
  return events
    .filter((e) => e.type === 'review')
    .map((e) => e.payload as ReviewEntry)
    .filter((r) => r && typeof r.round === 'number');
}
