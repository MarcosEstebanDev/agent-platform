/**
 * La consola narrada: traduce la historia del ticket y la traza de sus
 * corridas a frases en criollo, en un solo flujo ordenado por hora.
 *
 * Funciones puras a proposito: la consola (componente) solo trae datos y
 * dibuja; que significa cada evento se decide aca, y se puede probar sin
 * levantar nada.
 */

export type Tone = 'info' | 'agent' | 'ok' | 'fail' | 'warn' | 'muted';

export interface ConsoleLine {
  /** Unico y estable entre refrescos: es la key de React. */
  key: string;
  at: Date;
  icon: string;
  text: string;
  tone: Tone;
  /** Link opcional (el PR). */
  href?: string;
  /** El evento tal cual vino de la API, para el modo crudo. */
  raw: { source: string; type: string; payload: unknown };
}

export interface HistoryEvent {
  id: number;
  type: string;
  payload: Record<string, unknown>;
  at: string;
}

export interface RunEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  at: string;
}

export interface RunInfo {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  outcome: string | null;
  iterations: number;
  error: string | null;
}

const STATE_TEXT: Record<string, { icon: string; text: string; tone: Tone }> = {
  ASSIGNED: { icon: '📋', text: 'Ticket asignado: está en la cola del worker', tone: 'info' },
  IN_PROGRESS: { icon: '🤖', text: 'El agente empezó a trabajar', tone: 'info' },
  PR_OPEN: { icon: '📬', text: 'Trabajo entregado como Pull Request', tone: 'info' },
  CHECKS_RUNNING: { icon: '⏳', text: 'GitHub está corriendo los tests (CI)', tone: 'info' },
  CHECKS_PASSED: { icon: '🟢', text: 'CI en verde', tone: 'ok' },
  CHANGES_REQUESTED: { icon: '🔴', text: 'CI rechazó el PR', tone: 'fail' },
  PLANNED: { icon: '🧭', text: 'Plan listo: espera que una persona lo apruebe', tone: 'warn' },
  DELEGATED: { icon: '🧩', text: 'Plan aprobado: los tickets hijos están trabajando', tone: 'info' },
  DONE: { icon: '✅', text: 'DONE: CI aprobó el trabajo', tone: 'ok' },
  FAILED: { icon: '❌', text: 'FAILED', tone: 'fail' },
};

const MAX_TEXT = 220;

function clip(text: string, max = MAX_TEXT): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function narrateHistory(ev: HistoryEvent): ConsoleLine[] {
  const base = {
    at: new Date(ev.at),
    raw: { source: 'ticket', type: ev.type, payload: ev.payload },
  };
  const key = `h-${ev.id}`;
  const p = ev.payload;

  switch (ev.type) {
    case 'created':
      return [{
        ...base,
        key,
        icon: '🎫',
        text: `Ticket creado${p.by ? ` por ${String(p.by)}` : ''}: "${String(p.title ?? '')}"`,
        tone: 'info',
      }];

    // ADR 0033: quién decidió sobre el plan de una épica.
    case 'plan_decided': {
      const by = String(p.by ?? 'alguien');
      if (p.decision === 'approved') return [{ ...base, key, icon: '👍', text: `${by} aprobó el plan`, tone: 'ok' }];
      if (p.decision === 'edited') return [{ ...base, key, icon: '✏️', text: `${by} editó el plan`, tone: 'info' }];
      const why = p.feedback ? `: ${clip(String(p.feedback))}` : '';
      return [{ ...base, key, icon: '👎', text: `${by} rechazó el plan${why}`, tone: 'warn' }];
    }

    case 'status_changed': {
      const to = String(p.to ?? '');
      const s = STATE_TEXT[to] ?? { icon: '➡️', text: `Estado: ${to}`, tone: 'info' as Tone };
      // Volver a ASSIGNED desde CHANGES_REQUESTED es un reintento, no una
      // asignacion nueva: contarlo asi es lo que hace entendible el ciclo.
      if (to === 'ASSIGNED' && p.from === 'CHANGES_REQUESTED') {
        return [{ ...base, key, icon: '🔁', text: 'Reintento: vuelve al agente con el feedback de CI', tone: 'warn' }];
      }
      // La épica no tiene CI: su DONE sale de los hijos (ADR 0028).
      if (to === 'DONE' && p.from === 'DELEGATED') {
        return [{ ...base, key, icon: '✅', text: 'DONE: todos los tickets hijos terminaron', tone: 'ok' }];
      }
      if (to === 'ASSIGNED' && p.from === 'PLANNED') {
        return [{ ...base, key, icon: '↩️', text: 'Plan rechazado: el Tech Lead vuelve a planificar', tone: 'warn' }];
      }
      if (to === 'ASSIGNED' && p.from === 'FAILED') {
        return [{ ...base, key, icon: '🔄', text: 'Reintento manual: alguien volvió a ejecutar el ticket', tone: 'warn' }];
      }
      return [{ ...base, key, ...s }];
    }

    case 'delivery': {
      const c = (p.changes ?? {}) as Record<string, unknown>;
      const lines: ConsoleLine[] = [];
      if (typeof c.prUrl === 'string') {
        lines.push({
          ...base,
          key: `${key}-pr`,
          icon: '🔗',
          text: `PR #${String(c.prNumber ?? '')} abierto`,
          tone: 'info',
          href: c.prUrl,
        });
      } else if (typeof c.branch === 'string') {
        lines.push({ ...base, key: `${key}-branch`, icon: '🌿', text: `Commit en la rama ${c.branch}`, tone: 'muted' });
      }
      if (typeof c.gateAttempts === 'number' && c.gateAttempts > 0) {
        lines.push({ ...base, key: `${key}-att`, icon: '🧮', text: `Rechazos de CI: ${c.gateAttempts} de 3`, tone: 'fail' });
      }
      if (typeof c.gateFeedback === 'string') {
        lines.push({ ...base, key: `${key}-fb`, icon: '📝', text: `Feedback para el agente: ${clip(c.gateFeedback)}`, tone: 'muted' });
      }
      // run_error ya lo cuenta el cierre de la corrida (narrateRun): repetirlo
      // aca muestra el mismo error dos veces seguidas.
      if (typeof c.statusReason === 'string' && !c.statusReason.startsWith('run_error:')) {
        lines.push({ ...base, key: `${key}-why`, icon: 'ℹ️', text: `Motivo: ${reasonText(c.statusReason)}`, tone: 'warn' });
      }
      return lines;
    }

    default:
      return [{ ...base, key, icon: '•', text: ev.type, tone: 'muted' }];
  }
}

function reasonText(reason: string): string {
  if (reason === 'gates_exhausted') return 'CI rechazó 3 veces, se agotaron los intentos (gates_exhausted)';
  if (reason === 'checks_failed') return 'CI rechazó este intento (checks_failed)';
  if (reason === 'checks_timeout') return 'CI no respondió a tiempo (checks_timeout)';
  if (reason.startsWith('run_error:')) return `la corrida falló: ${clip(reason.slice(10))}`;
  return clip(reason);
}

export function narrateRunEvent(run: RunInfo, n: number, ev: RunEvent): ConsoleLine[] {
  const base = {
    key: `r-${run.id}-${ev.seq}`,
    at: new Date(ev.at),
    raw: { source: `corrida ${n}`, type: ev.type, payload: ev.payload },
  };
  const p = ev.payload;

  switch (ev.type) {
    case 'text':
      return [{ ...base, icon: '💭', text: `El agente dice: "${clip(String(p.text ?? ''))}"`, tone: 'agent' }];

    case 'tool_call': {
      const args = (p.args ?? {}) as Record<string, unknown>;
      if (p.name === 'bash') {
        return [{ ...base, icon: '⚙️', text: `Ejecuta: ${clip(String(args.command ?? ''), 160)}`, tone: 'agent' }];
      }
      if (p.name === 'write_file') {
        return [{ ...base, icon: '✍️', text: `Escribe ${String(args.path ?? '')}`, tone: 'agent' }];
      }
      if (p.name === 'read_file') {
        return [{ ...base, icon: '👀', text: `Lee ${String(args.path ?? '')}`, tone: 'agent' }];
      }
      return [{ ...base, icon: '🔧', text: `Usa ${String(p.name ?? '')}`, tone: 'agent' }];
    }

    case 'tool_result': {
      // Escribir y leer siempre "salen bien" salvo error: no vale una linea.
      const ok = p.ok === true;
      if (ok && p.name !== 'bash') return [];
      const preview = clip(String(p.preview ?? ''), 160);
      return ok
        ? [{ ...base, icon: '  ✓', text: preview, tone: 'ok' }]
        : [{ ...base, icon: '  ✗', text: preview, tone: 'fail' }];
    }

    case 'tool_call_rejected':
      return [{
        ...base,
        icon: '⚠️',
        text: `El proveedor rechazó un tool call mal armado; se le avisa al modelo y sigue (${clip(String(p.reason ?? ''), 120)})`,
        tone: 'warn',
      }];

    case 'dependencies_installed': {
      const secs = `${(Number(p.durationMs ?? 0) / 1000).toFixed(1)} s`;
      const net = p.offline ? '; el agente trabaja sin red' : '';
      if (p.status === 'installed') {
        return [{ ...base, icon: '📥', text: `Instala dependencias con npm ci (${secs})${net}`, tone: 'muted' }];
      }
      if (p.status === 'failed') {
        return [{
          ...base,
          icon: '📥',
          text: `Falla la instalación de dependencias (${secs})${net}: ${clip(String(p.detail ?? ''))}`,
          tone: 'warn',
        }];
      }
      // Saltear es lo normal en un repo sin dependencias: no merece una línea.
      return [];
    }

    // Fase 4a (ADR 0022): quien esta trabajando, y que dijo el Reviewer.
    case 'phase': {
      const round = Number(p.round ?? 1);
      if (p.role === 'reviewer') {
        return [{ ...base, icon: '🔍', text: `El Reviewer revisa el cambio (ronda ${round})`, tone: 'info' }];
      }
      if (p.role === 'tech_lead') {
        return [{ ...base, icon: '🧭', text: 'El Tech Lead lee el repo y parte la épica en tickets', tone: 'info' }];
      }
      if (p.role === 'qa') {
        return [{ ...base, icon: '🧪', text: 'QA escribe tests de aceptación antes de que exista el código', tone: 'info' }];
      }
      if (round <= 1) return [{ ...base, icon: '🛠️', text: 'El Developer arranca la tarea', tone: 'muted' }];
      // Trazas de antes de QA no traen cause: entonces era siempre el Reviewer.
      const why = p.cause === 'qa' ? 'los tests de QA que fallaron' : 'lo que pidió el Reviewer';
      return [{ ...base, icon: '🛠️', text: `El Developer corrige ${why} (ronda ${round})`, tone: 'info' }];
    }

    // Fase 4c (ADR 0028): el plan del Tech Lead.
    case 'plan': {
      if (!p.ok) {
        return [{ ...base, icon: '🧭', text: `Plan inválido: ${clip(String(p.reason ?? ''))}`, tone: 'fail' }];
      }
      const n = Number(p.subtickets ?? 0);
      const summary = p.summary ? `: ${clip(String(p.summary))}` : '';
      return [{ ...base, icon: '🧭', text: `El Tech Lead propone ${n} ${n === 1 ? 'ticket' : 'tickets'}${summary}`, tone: 'ok' }];
    }

    // Fase 4b (ADR 0026): QA y sus tests, que el Developer no ve.
    case 'qa_tests': {
      const files = Array.isArray(p.files) ? p.files.length : 0;
      if (p.missing || files === 0) {
        return [{ ...base, icon: '🧪', text: 'QA no dejó tests de aceptación: se sigue sin ellos', tone: 'warn' }];
      }
      if (p.reused) {
        return [{
          ...base,
          icon: '🧪',
          text: `Se reusan los ${files} ${files === 1 ? 'archivo' : 'archivos'} de tests de QA del intento anterior (QA no corre otra vez)`,
          tone: 'muted',
        }];
      }
      const summary = p.summary ? `: ${clip(String(p.summary))}` : '';
      return [{
        ...base,
        icon: '🧪',
        text: `QA dejó ${files} ${files === 1 ? 'archivo' : 'archivos'} de tests, ocultos para el Developer${summary}`,
        tone: 'muted',
      }];
    }

    case 'qa': {
      const failures = Array.isArray(p.failures) ? (p.failures as Array<{ name?: string; detail?: string }>) : [];
      const score = `${Number(p.passed ?? 0)}/${Number(p.total ?? 0)}`;
      if (Number(p.failed ?? 0) === 0) {
        return [{ ...base, icon: '✅', text: `QA: pasan ${score} tests de aceptación`, tone: 'ok' }];
      }
      return [
        { ...base, icon: '🧪', text: `QA: pasan ${score} tests de aceptación (corrida ${Number(p.round ?? 1)})`, tone: 'warn' },
        ...failures.map((f, i) => ({
          ...base,
          key: `${base.key}-f${i}`,
          icon: '•',
          text: `${clip(String(f.name ?? ''))}: ${clip(String(f.detail ?? ''))}`,
          tone: 'muted' as const,
        })),
      ];
    }

    case 'review': {
      if (p.missing) {
        return [{ ...base, icon: '🔍', text: 'El Reviewer no entregó veredicto: se sigue sin su opinión', tone: 'warn' }];
      }
      const comments = Array.isArray(p.comments) ? (p.comments as Array<{ path?: string; comment?: string }>) : [];
      if (p.fromProse) {
        return [
          { ...base, icon: '✋', text: 'Reviewer: no llamó a submit_review; su revisión escrita se toma como pedido de cambios', tone: 'warn' },
          ...comments.map((c, i) => ({
            ...base,
            key: `${base.key}-c${i}`,
            icon: '•',
            text: clip(String(c.comment ?? '')),
            tone: 'muted' as const,
          })),
        ];
      }
      if (p.verdict === 'approve') {
        return [{ ...base, icon: '✅', text: `Reviewer: aprobado. ${clip(String(p.summary ?? ''))}`, tone: 'ok' }];
      }
      return [
        { ...base, icon: '✋', text: `Reviewer: pide cambios. ${clip(String(p.summary ?? ''))}`, tone: 'warn' },
        ...comments.map((c, i) => ({
          ...base,
          key: `${base.key}-c${i}`,
          icon: '•',
          text: `${c.path ? `${c.path}: ` : ''}${clip(String(c.comment ?? ''))}`,
          tone: 'muted' as const,
        })),
      ];
    }

    // ADR 0030: terminó el turno sin decir ni hacer nada.
    case 'silence_nudged':
      return [{ ...base, icon: '🤐', text: 'El agente cortó su turno sin decir nada: se le pidió que siga o que explique', tone: 'warn' }];

    case 'finish_nudged':
      return [{
        ...base,
        icon: '👉',
        text: `El agente terminó sin llamar a ${String(p.tool ?? 'su tool de cierre')}: se le pide una vez que la llame`,
        tone: 'warn',
      }];

    case 'workspace_seeded':
      return [{
        ...base,
        icon: '🌱',
        text: `Siembra el sandbox con el repo en ${String(p.ref ?? '?')} (${String(p.files ?? 0)} archivo(s))`,
        tone: 'muted',
      }];

    case 'write_blocked':
      return [{
        ...base,
        icon: '🚧',
        text: `Frena la escritura de ${String(p.path ?? '')}: es del repo y el agente no lo leyó`,
        tone: 'warn',
      }];

    case 'artifact': {
      if (p.error) {
        return [{ ...base, icon: '📦', text: `No se pudo rescatar el trabajo: ${clip(String(p.error))}`, tone: 'fail' }];
      }
      // `deleted` falta en las trazas de antes de ADR 0019.
      const deleted = Number(p.deleted ?? 0);
      const gone = deleted > 0 ? ` y ${deleted} borrado(s)` : '';
      return [{
        ...base,
        icon: '📦',
        text: `Rescata ${String(p.files ?? 0)} archivo(s) (${String(p.bytes ?? 0)} B)${gone} antes de destruir el sandbox`,
        tone: 'muted',
      }];
    }

    case 'done': {
      const reason = String(p.reason ?? '');
      const extra = p.budget ? ` (${String(p.budget)})` : '';
      // Con fases, cada rol emite su 'done' y la corrida sigue: lo que
      // termina es el turno del rol, no la corrida. Trazas viejas no traen rol.
      const who = ROLE_LABEL[String(p.role ?? '')];
      if (who) {
        return reason === 'completed'
          ? [{ ...base, icon: '🏁', text: `${who.name} ${who.done}`, tone: 'muted' }]
          : [{ ...base, icon: '🛑', text: `${who.name}: se cortó (${reason}${extra})`, tone: 'fail' }];
      }
      if (reason === 'completed') {
        return [{ ...base, icon: '🏁', text: `Corrida ${n} terminada: el agente da la tarea por hecha`, tone: 'ok' }];
      }
      return [{ ...base, icon: '🛑', text: `Corrida ${n} cortada: ${reason}${extra}`, tone: 'fail' }];
    }

    default:
      return [{ ...base, icon: '•', text: ev.type, tone: 'muted' }];
  }
}

/** Cómo se nombra el fin del turno de cada rol (ADR 0022 y 0026). */
const ROLE_LABEL: Record<string, { name: string; done: string }> = {
  developer: { name: 'El Developer', done: 'da su parte por hecha' },
  qa: { name: 'QA', done: 'terminó de escribir sus tests' },
  reviewer: { name: 'El Reviewer', done: 'terminó la revisión' },
  tech_lead: { name: 'El Tech Lead', done: 'terminó el plan' },
};

/** Arranque y cierre de cada corrida, que no son eventos de la traza. */
export function narrateRun(run: RunInfo, n: number): ConsoleLine[] {
  const lines: ConsoleLine[] = [{
    key: `run-${run.id}-start`,
    at: new Date(run.startedAt),
    icon: '🚀',
    text: `Arranca la corrida ${n} en un sandbox Docker nuevo`,
    tone: 'info',
    raw: { source: `corrida ${n}`, type: 'run_started', payload: { runId: run.id } },
  }];
  // Un error no deja 'done' en la traza: el cierre es lo unico que lo cuenta.
  if (run.finishedAt && run.outcome === 'error') {
    lines.push({
      key: `run-${run.id}-end`,
      at: new Date(run.finishedAt),
      icon: '💥',
      text: `Corrida ${n} falló: ${clip(run.error ?? 'sin detalle')}`,
      tone: 'fail',
      raw: { source: `corrida ${n}`, type: 'run_finished', payload: { outcome: run.outcome, error: run.error } },
    });
  }
  return lines;
}

/**
 * Orden estable: por hora y, empatando, por orden de llegada. Varios eventos
 * caen en el mismo milisegundo y el orden de cada fuente es el verdadero.
 */
export function sortLines(lines: ConsoleLine[]): ConsoleLine[] {
  return lines
    .map((line, i) => ({ line, i }))
    .sort((a, b) => a.line.at.getTime() - b.line.at.getTime() || a.i - b.i)
    .map(({ line }) => line);
}
