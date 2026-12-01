import { epicVerdict, parsePlan, readPlan, readyChildren, rejectionFeedback } from '../domain/epic.js';
import type { TicketRepositoryPort } from '../domain/ports/ticket-repository.port.js';
import type { Ticket } from '../domain/ticket.js';
import type { EnqueueTicketUseCase } from './enqueue-ticket.use-case.js';

/**
 * Épicas (fase 4c, ADR 0028): la persona aprueba o rechaza el plan del Tech
 * Lead, y la épica se reconcilia con sus hijos cada vez que alguno cambia.
 */

export type EpicActionResult =
  | { ok: true; epic: Ticket; children: Ticket[] }
  | { ok: false; reason: 'not_found' | 'invalid_status' | 'invalid_plan'; detail: string };

/**
 * Pone la épica al día con sus hijos: encola los que ya pueden arrancar y
 * mueve la épica a DONE, FAILED o de vuelta a DELEGATED.
 *
 * Idempotente: se llama cuando un hijo termina (gates) y también desde un
 * barrido periódico del worker, que cubre cualquier camino que se olvide de
 * avisar. Dos llamadas a la vez no duplican nada: encolar es BACKLOG→ASSIGNED
 * con compare-and-set, y jobId = ticketId.
 */
export class ReconcileEpicUseCase {
  constructor(
    private readonly tickets: TicketRepositoryPort,
    private readonly enqueue: EnqueueTicketUseCase,
  ) {}

  async execute(epicId: string): Promise<{ epicId: string; status: string; started: string[] }> {
    const epic = await this.tickets.findById(epicId);
    if (!epic || epic.kind !== 'EPIC' || (epic.status !== 'DELEGATED' && epic.status !== 'FAILED')) {
      return { epicId, status: epic?.status ?? 'not_found', started: [] };
    }
    const children = await this.tickets.listChildren(epicId);
    // Una épica FAILED sin hijos es un plan que falló: no hay nada que reconciliar.
    if (children.length === 0) return { epicId, status: epic.status, started: [] };

    const started: string[] = [];
    for (const { ticket, baseBranch } of readyChildren(children)) {
      if (baseBranch) await this.tickets.updateDelivery(ticket.id, { baseBranch });
      const r = await this.enqueue.execute(ticket.id);
      if (r.ok) started.push(ticket.id);
    }

    const verdict = epicVerdict(children);
    if (verdict.status === 'DONE' && epic.status === 'DELEGATED') {
      await this.tickets.updateDelivery(epicId, { statusReason: null });
      await this.tickets.transition(epicId, 'DELEGATED', 'DONE');
    } else if (verdict.status === 'FAILED') {
      if (epic.statusReason !== verdict.reason) await this.tickets.updateDelivery(epicId, { statusReason: verdict.reason });
      if (epic.status === 'DELEGATED') await this.tickets.transition(epicId, 'DELEGATED', 'FAILED');
    } else if (verdict.status === 'DELEGATED' && epic.status === 'FAILED') {
      // Alguien reintentó el hijo que había fallado.
      await this.tickets.updateDelivery(epicId, { statusReason: null });
      await this.tickets.transition(epicId, 'FAILED', 'DELEGATED');
    }
    const after = await this.tickets.findById(epicId);
    return { epicId, status: after?.status ?? epic.status, started };
  }

  /** El barrido del worker: todas las épicas que esperan a sus hijos. */
  async sweep(): Promise<void> {
    const waiting = [...(await this.tickets.list('DELEGATED')), ...(await this.tickets.list('FAILED'))];
    for (const t of waiting.filter((t) => t.kind === 'EPIC')) {
      try {
        await this.execute(t.id);
      } catch {
        /* la próxima pasada la vuelve a mirar */
      }
    }
  }

  /** Si el ticket es hijo de una épica, reconcilia a la madre. Para los hooks. */
  async afterChildChanged(childId: string): Promise<void> {
    const child = await this.tickets.findById(childId);
    if (child?.parentId) await this.execute(child.parentId);
  }
}

/**
 * La persona aprueba el plan: recién acá existen los hijos. El compare-and-set
 * PLANNED→DELEGATED va PRIMERO, así dos clicks en "aprobar" no crean los hijos
 * dos veces.
 */
export class ApproveEpicPlanUseCase {
  constructor(
    private readonly tickets: TicketRepositoryPort,
    private readonly reconcile: ReconcileEpicUseCase,
  ) {}

  async execute(epicId: string, by = 'alguien'): Promise<EpicActionResult> {
    const epic = await this.tickets.findById(epicId);
    if (!epic) return { ok: false, reason: 'not_found', detail: `No existe el ticket ${epicId}` };
    if (epic.kind !== 'EPIC' || epic.status !== 'PLANNED') {
      return { ok: false, reason: 'invalid_status', detail: `Solo se aprueba el plan de una épica en PLANNED (está en ${epic.status})` };
    }
    const plan = readPlan(epic.plan);
    if (!plan) return { ok: false, reason: 'invalid_plan', detail: 'La épica no tiene un plan válido guardado' };

    const delegated = await this.tickets.transition(epicId, 'PLANNED', 'DELEGATED');
    if (!delegated) return { ok: false, reason: 'invalid_status', detail: 'Otro proceso movió la épica' };
    await this.tickets.recordHistory(epicId, { type: 'plan_decided', decision: 'approved', by });

    const idByKey = new Map<string, string>();
    const children: Ticket[] = [];
    for (const sub of plan.subtickets) {
      const created = await this.tickets.create({
        title: sub.title,
        task: sub.task,
        parentId: epicId,
        ...(sub.dependsOn ? { dependsOnId: idByKey.get(sub.dependsOn)! } : {}),
      });
      idByKey.set(sub.key, created.id);
      children.push(created);
    }

    await this.reconcile.execute(epicId);
    const latest = await this.tickets.listChildren(epicId);
    return { ok: true, epic: (await this.tickets.findById(epicId)) ?? delegated, children: latest.length ? latest : children };
  }
}

/**
 * La persona rechaza el plan: la épica vuelve a la cola, con el motivo como
 * feedback para el Tech Lead (va por gateFeedback, igual que lo que dice CI).
 */
export class RejectEpicPlanUseCase {
  constructor(
    private readonly tickets: TicketRepositoryPort,
    private readonly enqueue: EnqueueTicketUseCase,
  ) {}

  async execute(epicId: string, feedback: string, by = 'alguien'): Promise<EpicActionResult> {
    const epic = await this.tickets.findById(epicId);
    if (!epic) return { ok: false, reason: 'not_found', detail: `No existe el ticket ${epicId}` };
    if (epic.kind !== 'EPIC' || epic.status !== 'PLANNED') {
      return { ok: false, reason: 'invalid_status', detail: `Solo se rechaza el plan de una épica en PLANNED (está en ${epic.status})` };
    }
    const assigned = await this.tickets.transition(epicId, 'PLANNED', 'ASSIGNED');
    if (!assigned) return { ok: false, reason: 'invalid_status', detail: 'Otro proceso movió la épica' };
    await this.tickets.recordHistory(epicId, {
      type: 'plan_decided',
      decision: 'rejected',
      by,
      feedback: feedback.trim().slice(0, 500),
    });
    await this.tickets.updateDelivery(epicId, {
      // Suma el motivo a los de rechazos anteriores (backlog #7).
      gateFeedback: rejectionFeedback(epic.gateFeedback, feedback),
      statusReason: 'plan_rejected',
    });
    await this.enqueue.execute(epicId);
    return { ok: true, epic: (await this.tickets.findById(epicId)) ?? assigned, children: [] };
  }
}

/**
 * Una persona corrige el plan antes de aprobarlo (backlog #5): por ejemplo,
 * un dependsOn que el modelo no puso. En la demo de la 4c hicieron falta 4
 * rechazos para algo que se arreglaba cambiando un campo. El plan editado se
 * valida igual que el del Tech Lead: una persona tampoco puede meter un ciclo.
 */
export class EditEpicPlanUseCase {
  constructor(private readonly tickets: TicketRepositoryPort) {}

  async execute(epicId: string, raw: Record<string, unknown>, by = 'alguien'): Promise<EpicActionResult> {
    const epic = await this.tickets.findById(epicId);
    if (!epic) return { ok: false, reason: 'not_found', detail: `No existe el ticket ${epicId}` };
    if (epic.kind !== 'EPIC' || epic.status !== 'PLANNED') {
      return { ok: false, reason: 'invalid_status', detail: `Solo se edita el plan de una épica en PLANNED (está en ${epic.status})` };
    }
    const parsed = parsePlan(raw);
    if (!parsed.ok) return { ok: false, reason: 'invalid_plan', detail: parsed.reason };
    await this.tickets.savePlan(epicId, JSON.stringify(parsed.plan));
    await this.tickets.recordHistory(epicId, { type: 'plan_decided', decision: 'edited', by });
    // Queda en la historia: el plan que se aprueba ya no es el del Tech Lead.
    await this.tickets.updateDelivery(epicId, { statusReason: 'plan_edited' });
    return { ok: true, epic: (await this.tickets.findById(epicId)) ?? epic, children: [] };
  }
}
