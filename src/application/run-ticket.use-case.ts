import type { AgentBudget, AgentEvent } from '../domain/agent-runner.js';
import type { LlmPort } from '../domain/ports/llm.port.js';
import type { SandboxFactoryPort } from '../domain/ports/sandbox-factory.port.js';
import type { ExportOptions, SandboxPort } from '../domain/ports/sandbox.port.js';
import type {
  AgentRunSummary,
  TicketRepositoryPort,
} from '../domain/ports/ticket-repository.port.js';
import { composeTask, type Ticket } from '../domain/ticket.js';
import { AgentRunner, DEFAULT_BUDGET } from '../domain/agent-runner.js';
import { parsePlan, techLeadTask, type PlanParse } from '../domain/epic.js';
import type { QaTestFile } from '../domain/qa.js';
import { TECH_LEAD } from '../domain/roles.js';
import { describeWorkspace } from '../domain/workspace.js';
import {
  DEFAULT_QA,
  DEFAULT_REVIEW,
  developWithReview,
  type QaConfig,
  type ReviewConfig,
} from './develop-with-review.js';
import { VcsError } from '../domain/ports/vcs.port.js';
import type {
  OpenPullRequestResult,
  OpenPullRequestUseCase,
} from './open-pull-request.use-case.js';

export { DEFAULT_QA, DEFAULT_REVIEW, type QaConfig, type ReviewConfig } from './develop-with-review.js';

/** Qué sobrevivió al sandbox. Se informa aunque la extracción haya fallado. */
export interface ArtifactOutcome {
  files: number;
  /** Archivos sembrados que el agente borro (ADR 0019). */
  deleted: number;
  bytes: number;
  truncated: boolean;
  error?: string;
}

export type RunTicketResult =
  | {
      ok: true;
      ticket: Ticket;
      runId: string;
      summary: AgentRunSummary;
      artifact: ArtifactOutcome;
      /** Que paso al entregar el trabajo. Solo si la corrida termino bien. */
      delivery?: OpenPullRequestResult;
    }
  | {
      ok: false;
      /**
       * `delivery_unavailable`: el repo destino no es alcanzable. Se detecta
       * antes de gastar tokens y el ticket queda en FAILED con el motivo.
       */
      reason: 'not_found' | 'already_taken' | 'invalid_status' | 'delivery_unavailable';
      detail: string;
    };

/**
 * Ejecuta un ticket de punta a punta y deja traza de todo.
 *
 * El orden importa: el ticket pasa a IN_PROGRESS ANTES de arrancar el agente
 * y la corrida se cierra SIEMPRE, aunque el agente explote. Un ticket colgado
 * en IN_PROGRESS para siempre es peor que uno fallado.
 */
export class RunTicketUseCase {
  constructor(
    private readonly tickets: TicketRepositoryPort,
    private readonly llm: LlmPort,
    private readonly sandboxes: SandboxFactoryPort,
    /** Lleva el trabajo a un PR. Desde la fase 2, el agente termina ahi. */
    private readonly delivery: OpenPullRequestUseCase,
    private readonly budget: Partial<AgentBudget> = {},
    /** Cada cuanto se reporta el latido. Menos de la mitad del umbral del reaper. */
    private readonly heartbeatMs = 30_000,
    /** Techos de la extraccion. Ver SandboxPort.exportFiles. */
    private readonly exportOptions: ExportOptions = {},
    private readonly review: ReviewConfig = DEFAULT_REVIEW,
    private readonly qa: QaConfig = DEFAULT_QA,
    /**
     * Modelo del Tech Lead, si es otro que el del Developer (TECH_LEAD_LLM_*).
     * La calidad de una épica depende de este modelo más que de ningún otro
     * (ADR 0028): un plan malo se multiplica por cada hijo.
     */
    private readonly techLeadLlm?: LlmPort,
  ) {}

  async execute(
    ticketId: string,
    onEvent?: (event: AgentEvent) => void,
  ): Promise<RunTicketResult> {
    const ticket = await this.tickets.findById(ticketId);
    if (!ticket) {
      return { ok: false, reason: 'not_found', detail: `No existe el ticket ${ticketId}` };
    }

    // BACKLOG necesita pasar por ASSIGNED: la máquina de estados no permite
    // saltear, y el use case no es quién para hacer una excepción.
    let current = ticket;
    if (current.status === 'BACKLOG') {
      const assigned = await this.tickets.transition(current.id, 'BACKLOG', 'ASSIGNED');
      if (!assigned) {
        return { ok: false, reason: 'already_taken', detail: 'Otro proceso movió el ticket' };
      }
      current = assigned;
    }

    if (current.status !== 'ASSIGNED') {
      return {
        ok: false,
        reason: 'invalid_status',
        detail: `El ticket está en ${current.status}; sólo se puede ejecutar desde BACKLOG o ASSIGNED`,
      };
    }

    // Antes de gastar un token: si el repo destino no es alcanzable, todo lo
    // que haga el agente se va a perder igual (spec 003, "clonar falla").
    // Va ANTES del claim: si GitHub esta caido un segundo, se lanza con el
    // ticket todavia en ASSIGNED y la cola reintenta el job. Un repo que no
    // existe o un token sin permiso, en cambio, no se arreglan solos.
    let preflightError: unknown = null;
    try {
      await this.delivery.preflight();
    } catch (err) {
      if (err instanceof VcsError && err.kind === 'unavailable') throw err;
      preflightError = err;
    }

    // Compare-and-set: si dos workers agarran el mismo ticket, sólo uno gana.
    const claimed = await this.tickets.transition(current.id, 'ASSIGNED', 'IN_PROGRESS');
    if (!claimed) {
      return { ok: false, reason: 'already_taken', detail: 'Otro worker tomó el ticket' };
    }

    if (preflightError !== null) {
      const err = preflightError;
      const detail = err instanceof Error ? err.message : String(err);
      await this.tickets.updateDelivery(claimed.id, { statusReason: detail });
      await this.tickets.transition(claimed.id, 'IN_PROGRESS', 'FAILED');
      return { ok: false, reason: 'delivery_unavailable', detail };
    }

    const run = await this.tickets.startRun({
      ticketId: claimed.id,
      model: this.llm.modelName,
    });

    // El sandbox lleva el id de la corrida: es lo que despues permite saber,
    // mirando solo Docker y la base, si un container que sobrevivio a su
    // worker es basura o alguien trabajando.
    const sandbox = this.sandboxes.create({ runId: run.id });
    let seq = 0;

    // Persistir el evento no debe poder matar la corrida: si falla el log,
    // el trabajo del agente sigue siendo válido.
    const persist = async (event: AgentEvent): Promise<void> => {
      onEvent?.(event);
      try {
        await this.tickets.appendEvent(run.id, seq++, event);
      } catch {
        /* el log de auditoría es best-effort */
      }
    };

    // Latido. Mientras esto siga escribiendo, el reaper no toca la corrida.
    //
    // Es un intervalo y no un tick por evento a proposito: un solo comando
    // puede tardar minutos sin emitir nada, y ese silencio no significa que
    // el worker haya muerto.
    const beat = setInterval(() => {
      void this.tickets.heartbeat(run.id).catch(() => {
        /* si falla un latido, el siguiente lo corrige */
      });
    }, this.heartbeatMs);
    beat.unref();

    // El reloj del presupuesto arranca ACA, no dentro del loop del agente.
    // Levantar el container puede tardar segundos (y bajarse una imagen,
    // minutos): si no contaran, "10 minutos de presupuesto" seria en realidad
    // "10 minutos mas lo que tarde Docker", que no es un techo de nada.
    const runStartedAt = Date.now();

    let summary: AgentRunSummary;
    let artifact: ArtifactOutcome = { files: 0, deleted: 0, bytes: 0, truncated: false };
    // Sin start() no hay nada que extraer, y exportFiles tiraria un error
    // que taparia el motivo real de la falla.
    let started = false;
    // El commit con que se sembro: el padre del commit del agente.
    let baseSha: string | null = null;
    // Solo épicas: lo que entregó el Tech Lead (ADR 0028).
    let plan: PlanParse | null = null;
    const isEpic = claimed.kind === 'EPIC';

    try {
      await sandbox.start();
      started = true;

      // Sin esto el agente trabaja sobre un directorio vacio y reescribe de
      // cero archivos que no sabe que existen (spec 006). Si falla, la
      // corrida falla: trabajar sobre nada es justamente el bug.
      // Un hijo encadenado arranca sobre la rama de su dependencia (ADR 0028).
      const checkout = await this.delivery.checkout(claimed.branch ?? claimed.baseBranch);
      baseSha = checkout.sha;
      const seeded = await sandbox.seedWorkspace(checkout.archive);
      await persist({ type: 'workspace_seeded', ref: checkout.ref, files: seeded.files.length });

      // Con red y antes del agente; despues, sin red (ADR 0020). Si el
      // sandbox no puede cortar la red, esto lanza y el agente no arranca.
      const deps = await sandbox.installDependencies();
      await persist({ type: 'dependencies_installed', ...deps });

      const workspace = describeWorkspace({
        repo: checkout.repo,
        ref: checkout.ref,
        files: seeded.files,
        dependencies: { status: deps.status, offline: deps.offline },
      });

      if (isEpic) {
        // Si una persona rechazó el plan anterior, el motivo viene en gateFeedback.
        const planned = await this.planEpic(
          composeTask(claimed.task, claimed.gateFeedback),
          seeded.files,
          sandbox,
          runStartedAt,
          persist,
        );
        plan = planned.plan;
        summary = planned.summary;
      } else {
        const { result, totals } = await developWithReview({
          llm: this.llm,
          sandbox,
          budget: this.budget,
          startedAt: runStartedAt,
          review: this.review,
          qa: this.qa,
          previousAcceptance: this.qa.enabled ? await this.previousAcceptance(claimed.id, run.id) : undefined,
          task: composeTask(claimed.task, claimed.gateFeedback, workspace),
          ticketTask: claimed.task,
          seededFiles: seeded.files,
          exportOptions: this.exportOptions,
          persist,
        });

        summary = {
          outcome: result.reason,
          iterations: totals.iterations,
          inputTokens: totals.input,
          outputTokens: totals.output,
          usageByModel: totals.byModel,
          // Cortar por presupuesto no es un fallo del agente, pero sin dejar
          // constancia del motivo el FAILED queda inexplicable en el dashboard.
          error: result.budget ? `presupuesto agotado: ${result.budget}` : undefined,
        };
      }
    } catch (err) {
      summary = {
        outcome: 'error',
        iterations: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      // ORDEN CRITICO: extraer, despues apagar. `stop()` es irreversible, y
      // lo que el agente escribio solo existe dentro del container.
      // Una épica no deja código: su trabajo es el plan, que ya está en el ticket.
      if (started && !isEpic) {
        artifact = await this.rescue(sandbox, run.id, persist, baseSha);
      }
      // El latido se corta DESPUES de la extraccion: sacar un workspace
      // grande lleva su tiempo, y dejar de latir mientras tanto haria que el
      // reaper diera por muerta una corrida que esta terminando bien.
      clearInterval(beat);
      await sandbox.stop();
    }

    await this.tickets.finishRun(run.id, summary);

    if (isEpic) return this.finishEpic(claimed, run.id, summary, plan, artifact);

    // Desde la fase 3 el agente no da el veredicto: una corrida completada
    // termina en un PR, y DONE lo deciden los checks de CI sobre ese PR
    // (EvaluateGatesUseCase, ADR 0007). Lo que si se decide aca es que una
    // corrida que no termino no merece PR.
    if (summary.outcome !== 'completed') {
      // El motivo se pisa SIEMPRE. En un reintento por gates el ticket trae
      // "checks_failed" del rechazo anterior, y si la corrida muere por otra
      // cosa ese motivo viejo mentiria sobre por que termino en FAILED.
      await this.tickets.updateDelivery(claimed.id, { statusReason: failureReason(summary) });
      const failed = await this.tickets.transition(claimed.id, 'IN_PROGRESS', 'FAILED');
      return {
        ok: true,
        ticket: failed ?? { ...claimed, status: 'FAILED' },
        runId: run.id,
        summary,
        artifact,
      };
    }

    // Despues de finishRun el reaper ya no mira esta corrida: si la entrega
    // lanza (la base se corto armando el PR), nadie mas se entera. Se anota y
    // el ticket queda reintentable como un push fallido.
    let delivery: OpenPullRequestResult;
    try {
      delivery = await this.delivery.execute(claimed.id, run.id);
    } catch (err) {
      delivery = await this.delivery.recordUnexpectedFailure(claimed.id, err);
    }
    const latest = (await this.tickets.findById(claimed.id)) ?? claimed;
    return { ok: true, ticket: latest, runId: run.id, summary, artifact, delivery };
  }

  /**
   * El Tech Lead parte la épica (ADR 0028). Mismo sandbox sembrado que un
   * Developer, para que lea el repo; sin tools de escritura.
   */
  private async planEpic(
    task: string,
    files: readonly string[],
    sandbox: SandboxPort,
    startedAt: number,
    persist: (event: AgentEvent) => Promise<void>,
  ): Promise<{ plan: PlanParse; summary: AgentRunSummary }> {
    await persist({ type: 'phase', role: 'tech_lead', round: 1 });
    const techo = this.budget.maxWallClockMs ?? DEFAULT_BUDGET.maxWallClockMs;
    const result = await new AgentRunner(this.techLeadLlm ?? this.llm, sandbox, {
      ...this.budget,
      maxWallClockMs: Math.max(techo - (Date.now() - startedAt), 0),
    }).run(techLeadTask(task, files), (e) => void persist(e), { role: TECH_LEAD, seededFiles: files });

    const plan: PlanParse =
      result.reason === 'completed'
        ? parsePlan(result.output ?? null)
        : { ok: false, reason: `El Tech Lead no terminó: ${result.reason}${result.budget ? ` (${result.budget})` : ''}.` };
    await persist({
      type: 'plan',
      ok: plan.ok,
      summary: plan.ok ? plan.plan.summary : '',
      subtickets: plan.ok ? plan.plan.subtickets.length : 0,
      ...(plan.ok ? {} : { reason: plan.reason }),
    });
    return {
      plan,
      summary: {
        outcome: result.reason,
        iterations: result.iterations,
        inputTokens: result.usage.input,
        outputTokens: result.usage.output,
        usageByModel: result.usageByModel,
        error: result.budget ? `presupuesto agotado: ${result.budget}` : undefined,
      },
    };
  }

  /**
   * Una épica con plan válido queda PLANNED, esperando que una persona lo
   * apruebe: recién ahí se crean los hijos (ApproveEpicPlanUseCase).
   */
  private async finishEpic(
    claimed: Ticket,
    runId: string,
    summary: AgentRunSummary,
    plan: PlanParse | null,
    artifact: ArtifactOutcome,
  ): Promise<RunTicketResult> {
    if (summary.outcome === 'completed' && plan?.ok) {
      await this.tickets.savePlan(claimed.id, JSON.stringify(plan.plan));
      await this.tickets.updateDelivery(claimed.id, { statusReason: null });
      const planned = await this.tickets.transition(claimed.id, 'IN_PROGRESS', 'PLANNED');
      return { ok: true, ticket: planned ?? { ...claimed, status: 'PLANNED' }, runId, summary, artifact };
    }
    const reason = plan && !plan.ok ? plan.reason : failureReason(summary);
    await this.tickets.updateDelivery(claimed.id, { statusReason: reason });
    const failed = await this.tickets.transition(claimed.id, 'IN_PROGRESS', 'FAILED');
    return { ok: true, ticket: failed ?? { ...claimed, status: 'FAILED' }, runId, summary, artifact };
  }

  /**
   * Los tests de QA del intento anterior más reciente del ticket (ADR 0027).
   * Best-effort: si no se pueden leer, QA corre otra vez, que es lo de antes.
   */
  private async previousAcceptance(ticketId: string, currentRunId: string): Promise<QaTestFile[] | undefined> {
    try {
      const runs = (await this.tickets.listRuns(ticketId)).filter((r) => r.id !== currentRunId);
      // El repo real las da de la más nueva a la más vieja; no se asume.
      runs.sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
      for (const run of runs) {
        const events = await this.tickets.listEvents(run.id, { limit: 500 });
        const qa = events.find((e) => e.type === 'qa_tests');
        const tests = (qa?.payload as { tests?: unknown } | undefined)?.tests;
        if (Array.isArray(tests) && tests.length > 0) {
          return tests.filter(
            (t): t is QaTestFile =>
              typeof t === 'object' && t !== null && typeof t.path === 'string' && typeof t.content === 'string',
          );
        }
      }
    } catch {
      /* sin tests previos: QA escribe de cero */
    }
    return undefined;
  }

  /**
   * Saca el trabajo del sandbox y lo persiste.
   *
   * No puede tumbar la corrida: si el agente resolvio la tarea, que falle el
   * rescate no invalida lo que hizo. Pero tampoco se calla — el error queda
   * en la traza, porque un PR vacio sin explicacion es peor que uno que dice
   * por que esta vacio.
   *
   * Desde la fase 2 esto cambia de peso: sin artefacto no
   * hay PR posible, y ahi el que decide que hacer es el flujo del PR, no este
   * metodo.
   */
  private async rescue(
    sandbox: SandboxPort,
    runId: string,
    persist: (event: AgentEvent) => Promise<void>,
    baseSha: string | null,
  ): Promise<ArtifactOutcome> {
    try {
      const exported = await sandbox.exportFiles(this.exportOptions);
      await this.tickets.saveRunArtifact(runId, exported, { baseSha });

      const outcome: ArtifactOutcome = {
        files: exported.files.length,
        deleted: exported.deleted.length,
        bytes: exported.totalBytes,
        truncated: exported.truncated,
      };
      await persist({ type: 'artifact', ...outcome });
      return outcome;
    } catch (err) {
      const outcome: ArtifactOutcome = {
        files: 0,
        deleted: 0,
        bytes: 0,
        truncated: false,
        error: err instanceof Error ? err.message : String(err),
      };
      await persist({ type: 'artifact', ...outcome });
      return outcome;
    }
  }
}

/** Tope del motivo: va a una columna que el dashboard muestra en una linea. */
const MAX_REASON_CHARS = 300;

/**
 * Por que una corrida que no completo deja el ticket en FAILED.
 *
 * `run_error:` distingue una falla de la corrida (LLM, sandbox) de los
 * motivos de los gates (`checks_failed`, `gates_exhausted`), que son de CI.
 */
export function failureReason(summary: AgentRunSummary): string {
  const reason =
    summary.outcome === 'error'
      ? `run_error: ${summary.error ?? 'sin detalle'}`
      : summary.error ?? summary.outcome;
  return reason.slice(0, MAX_REASON_CHARS);
}
