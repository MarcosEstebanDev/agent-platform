import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EnqueueTicketUseCase } from '../application/enqueue-ticket.use-case.js';
import type {
  ApproveEpicPlanUseCase,
  EditEpicPlanUseCase,
  EpicActionResult,
  RejectEpicPlanUseCase,
} from '../application/epic.use-case.js';
import type { TicketCalendarUseCase } from '../application/ticket-calendar.use-case.js';
import { parseRange } from '../domain/ticket-calendar.js';
import type { TicketRepositoryPort } from '../domain/ports/ticket-repository.port.js';
import type { TicketStatus } from '../domain/ticket.js';
import { readPlan } from '../domain/epic.js';
import { CurrentActor, Requires } from './access.js';
import { actorName, type Actor } from '../domain/auth.js';
import {
  APPROVE_EPIC_PLAN,
  EDIT_EPIC_PLAN,
  ENQUEUE_TICKET,
  REJECT_EPIC_PLAN,
  TICKET_CALENDAR,
  TICKET_REPOSITORY,
} from './tokens.js';

const STATUSES: readonly TicketStatus[] = [
  'BACKLOG',
  'ASSIGNED',
  'IN_PROGRESS',
  'PR_OPEN',
  'CHECKS_RUNNING',
  'CHECKS_PASSED',
  'CHANGES_REQUESTED',
  'PLANNED',
  'DELEGATED',
  'DONE',
  'FAILED',
];

@Controller('tickets')
export class TicketsController {
  constructor(
    @Inject(TICKET_REPOSITORY) private readonly tickets: TicketRepositoryPort,
    @Inject(ENQUEUE_TICKET) private readonly enqueueTicket: EnqueueTicketUseCase,
    @Inject(TICKET_CALENDAR) private readonly calendar: TicketCalendarUseCase,
    @Inject(APPROVE_EPIC_PLAN) private readonly approvePlan: ApproveEpicPlanUseCase,
    @Inject(REJECT_EPIC_PLAN) private readonly rejectPlan: RejectEpicPlanUseCase,
    @Inject(EDIT_EPIC_PLAN) private readonly editPlan: EditEpicPlanUseCase,
  ) {}

  @Post()
  @Requires('ticket:create')
  async create(@CurrentActor() actor: Actor | null, @Body() body: { title?: unknown; task?: unknown; kind?: unknown }) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const task = typeof body?.task === 'string' ? body.task.trim() : '';
    if (!title || !task) {
      throw new BadRequestException('Se requieren "title" y "task" no vacios');
    }
    if (body?.kind !== undefined && body.kind !== 'TASK' && body.kind !== 'EPIC') {
      throw new BadRequestException('"kind" tiene que ser TASK o EPIC');
    }
    // Los hijos de una épica los crea la aprobación del plan, no la API.
    return this.tickets.create({
      title,
      task,
      kind: body?.kind === 'EPIC' ? 'EPIC' : 'TASK',
      // Auditoría (ADR 0033): quién lo creó. Con la API key queda sin usuario.
      ...(actor?.kind === 'user' ? { createdById: actor.id } : {}),
      createdByName: actorName(actor),
    });
  }

  @Get()
  async list(@Query('status') status?: string) {
    if (status && !STATUSES.includes(status as TicketStatus)) {
      throw new BadRequestException(`status invalido. Validos: ${STATUSES.join(', ')}`);
    }
    return this.tickets.list(status as TicketStatus | undefined);
  }

  /**
   * Lo creado o cerrado en `[from, to)`, para la vista de calendario.
   * Va ANTES de `:id`: Nest resuelve en orden, y "calendar" no es un id.
   */
  @Get('calendar')
  async listCalendar(@Query('from') from?: string, @Query('to') to?: string) {
    const range = parseRange(from, to);
    if ('error' in range) throw new BadRequestException(range.error);
    return this.calendar.execute(range);
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.requireTicket(id);
  }

  /**
   * Encola la corrida y devuelve 202. NO ejecuta nada.
   *
   * Antes esto era sincrono y la request quedaba abierta minutos: cualquier
   * proxy la cortaba y el cliente no tenia forma de saber si el trabajo seguia.
   * Ahora el progreso se sigue por GET /tickets/:id/runs.
   */
  @Post(':id/run')
  @Requires('ticket:run')
  @HttpCode(202)
  async run(@Param('id') id: string) {
    const result = await this.enqueueTicket.execute(id);

    if (!result.ok) {
      switch (result.reason) {
        case 'not_found':
          throw new NotFoundException(result.detail);
        // El ticket sigue en un estado valido y reintentable: lo unico caido
        // es la cola. 503 le dice al cliente "volve a intentar", no "no sirve".
        case 'queue_unavailable':
          throw new ServiceUnavailableException(result.detail);
        default:
          throw new ConflictException(result.detail);
      }
    }

    return { ticketId: result.ticketId, jobId: result.jobId, status: 'QUEUED' };
  }

  /** El plan del Tech Lead y los hijos de la épica (ADR 0028). */
  @Get(':id/children')
  async children(@Param('id') id: string) {
    const epic = await this.requireTicket(id);
    return { plan: readPlan(epic.plan), children: await this.tickets.listChildren(id) };
  }

  /** Una persona aprueba el plan: recién ahí se crean y arrancan los hijos. */
  @Post(':id/plan/approve')
  @Requires('plan:decide')
  async approve(@CurrentActor() actor: Actor | null, @Param('id') id: string) {
    return epicResponse(await this.approvePlan.execute(id, actorName(actor)));
  }

  /** Una persona corrige el plan antes de aprobarlo. Se valida igual que el del Tech Lead. */
  @Post(':id/plan')
  @Requires('plan:decide')
  async edit(@CurrentActor() actor: Actor | null, @Param('id') id: string, @Body() body: unknown) {
    if (typeof body !== 'object' || body === null) throw new BadRequestException('Se espera el plan como JSON');
    const result = await this.editPlan.execute(id, body as Record<string, unknown>, actorName(actor));
    if (!result.ok && result.reason === 'invalid_plan') throw new BadRequestException(result.detail);
    return epicResponse(result);
  }

  /** Una persona rechaza el plan: el Tech Lead vuelve a planificar con el motivo. */
  @Post(':id/plan/reject')
  @Requires('plan:decide')
  async reject(@CurrentActor() actor: Actor | null, @Param('id') id: string, @Body() body: { feedback?: unknown }) {
    const feedback = typeof body?.feedback === 'string' ? body.feedback : '';
    return epicResponse(await this.rejectPlan.execute(id, feedback, actorName(actor)));
  }

  @Get(':id/runs')
  async runs(@Param('id') id: string) {
    await this.requireTicket(id);
    return this.tickets.listRuns(id);
  }

  /**
   * Historia del ticket: estados, PR, rechazos de CI (ADR 0016).
   * `after` es el ultimo `id` que el cliente ya vio.
   */
  @Get(':id/history')
  async history(
    @Param('id') id: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ) {
    await this.requireTicket(id);
    return this.tickets.listTicketEvents(id, {
      after: parsePositiveInt(after, 'after'),
      limit: parsePositiveInt(limit, 'limit'),
    });
  }

  /** Traza de una corrida. `after` es el ultimo `seq` que el cliente ya vio. */
  @Get(':id/runs/:runId/events')
  async events(
    @Param('id') id: string,
    @Param('runId') runId: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ) {
    await this.requireRun(id, runId);

    return this.tickets.listEvents(runId, {
      after: parsePositiveInt(after, 'after'),
      limit: parsePositiveInt(limit, 'limit'),
    });
  }

  /**
   * El trabajo que sobrevivio al sandbox.
   *
   * Va aparte de `/runs` y no embebido en el: el listado de corridas lo pide
   * el tablero todo el tiempo, y arrastrar el contenido de los archivos en
   * cada refresco convierte la lectura mas frecuente en la mas cara.
   */
  @Get(':id/runs/:runId/artifact')
  async artifact(@Param('id') id: string, @Param('runId') runId: string) {
    await this.requireRun(id, runId);

    const artifact = await this.tickets.getRunArtifact(runId);
    if (!artifact) {
      throw new NotFoundException(
        `La corrida ${runId} no tiene trabajo rescatado. ` +
          'O no llego a arrancar el sandbox, o la extraccion fallo (mira la traza).',
      );
    }
    return artifact;
  }

  private async requireTicket(id: string) {
    const ticket = await this.tickets.findById(id);
    if (!ticket) throw new NotFoundException(`No existe el ticket ${id}`);
    return ticket;
  }

  /**
   * La corrida existe Y pertenece al ticket de la ruta.
   *
   * Sin la segunda mitad, /tickets/A/runs/<run-de-B>/events devolveria la
   * traza de B: la ruta anidada tiene que significar lo que promete.
   */
  private async requireRun(ticketId: string, runId: string) {
    await this.requireTicket(ticketId);
    const runs = await this.tickets.listRuns(ticketId);
    if (!runs.some((r) => r.id === runId)) {
      throw new NotFoundException(`La corrida ${runId} no pertenece al ticket ${ticketId}`);
    }
  }
}

function parsePositiveInt(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new BadRequestException(`"${field}" debe ser un entero >= 0`);
  }
  return value;
}

function epicResponse(result: EpicActionResult) {
  if (result.ok) return { epic: result.epic, children: result.children };
  if (result.reason === 'not_found') throw new NotFoundException(result.detail);
  throw new ConflictException(result.detail);
}
