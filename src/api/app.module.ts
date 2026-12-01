import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './access.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthUseCase } from '../application/auth.use-case.js';
import { PrismaUserRepository } from '../infrastructure/persistence/prisma-user.repository.js';
import { NodeSecrets } from '../infrastructure/auth/node-secrets.js';
import { Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { EnqueueTicketUseCase } from '../application/enqueue-ticket.use-case.js';
import {
  ApproveEpicPlanUseCase,
  EditEpicPlanUseCase,
  ReconcileEpicUseCase,
  RejectEpicPlanUseCase,
} from '../application/epic.use-case.js';
import { EvaluateGatesUseCase } from '../application/evaluate-gates.use-case.js';
import { OpenPullRequestUseCase } from '../application/open-pull-request.use-case.js';
import { TicketCalendarUseCase } from '../application/ticket-calendar.use-case.js';
import { readGatesConfig, readGitHubConfig, type GitHubConfig } from '../config.js';
import { GitHubRestAdapter } from '../infrastructure/github/github-rest.adapter.js';
import type { QueuePort } from '../domain/ports/queue.port.js';
import type { TicketRepositoryPort } from '../domain/ports/ticket-repository.port.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  createPrismaClient,
  requireDatabaseUrl,
} from '../infrastructure/persistence/prisma-client.factory.js';
import { PrismaTicketRepository } from '../infrastructure/persistence/prisma-ticket.repository.js';
import { BullMqQueueAdapter } from '../infrastructure/queue/bullmq-queue.adapter.js';
import { GitHubController } from './github.controller.js';
import { TicketsController } from './tickets.controller.js';
import { CostsController } from './costs.controller.js';
import { TicketCostUseCase } from '../application/ticket-cost.use-case.js';
import { readPrices } from '../domain/pricing.js';
import {
  ENQUEUE_TICKET,
  EVALUATE_GATES,
  RECONCILE_EPIC,
  APPROVE_EPIC_PLAN,
  REJECT_EPIC_PLAN,
  EDIT_EPIC_PLAN,
  TICKET_COST,
  AUTH,
  GITHUB_CONFIG,
  OPEN_PULL_REQUEST,
  PRISMA,
  QUEUE,
  TICKET_CALENDAR,
  TICKET_REPOSITORY,
} from './tokens.js';

/**
 * Composition root de la API.
 *
 * Desde la fase 1b la API NO conoce el LLM ni el sandbox: solo valida, guarda
 * y encola. Eso significa que puede arrancar sin API key y sin Docker, y que
 * un agente enroscado no puede degradarla. El trabajo pesado vive en
 * `src/worker/main.ts`, que tiene su propio composition root.
 */

/**
 * Nest sabe apagar cosas; la infraestructura no tiene por que saber que existe
 * Nest. Este wrapper es la unica pieza que conoce a los dos.
 *
 * Sin esto, el proceso no termina con Ctrl+C: la conexion a Redis mantiene
 * vivo el event loop.
 */
@Injectable()
export class QueueShutdown implements OnApplicationShutdown {
  constructor(@Inject(QUEUE) private readonly queue: QueuePort) {}

  async onApplicationShutdown(): Promise<void> {
    const closable = this.queue as { close?: () => Promise<void> };
    await closable.close?.();
  }
}

@Module({
  controllers: [TicketsController, GitHubController, CostsController, AuthController],
  providers: [
    // Leer es la demo pública; escribir pide un usuario con el permiso que
    // declara la ruta, o la API key (ADR 0033).
    { provide: APP_GUARD, useClass: AccessGuard },
    {
      provide: AUTH,
      useFactory: (prisma: PrismaClient) => new AuthUseCase(new PrismaUserRepository(prisma), new NodeSecrets()),
      inject: [PRISMA],
    },
    QueueShutdown,
    {
      provide: PRISMA,
      useFactory: () => createPrismaClient(requireDatabaseUrl()),
    },
    {
      provide: QUEUE,
      useFactory: (): QueuePort =>
        new BullMqQueueAdapter(process.env.REDIS_URL ?? 'redis://localhost:6379'),
    },
    {
      provide: TICKET_REPOSITORY,
      useFactory: (prisma: PrismaClient): TicketRepositoryPort =>
        new PrismaTicketRepository(prisma),
      inject: [PRISMA],
    },
    {
      provide: ENQUEUE_TICKET,
      useFactory: (tickets: TicketRepositoryPort, queue: QueuePort) =>
        new EnqueueTicketUseCase(tickets, queue),
      inject: [TICKET_REPOSITORY, QUEUE],
    },
    // Épicas (ADR 0028): aprobar o rechazar el plan, y reconciliar con los hijos.
    {
      provide: RECONCILE_EPIC,
      useFactory: (tickets: TicketRepositoryPort, enqueue: EnqueueTicketUseCase) =>
        new ReconcileEpicUseCase(tickets, enqueue),
      inject: [TICKET_REPOSITORY, ENQUEUE_TICKET],
    },
    {
      provide: APPROVE_EPIC_PLAN,
      useFactory: (tickets: TicketRepositoryPort, reconcile: ReconcileEpicUseCase) =>
        new ApproveEpicPlanUseCase(tickets, reconcile),
      inject: [TICKET_REPOSITORY, RECONCILE_EPIC],
    },
    {
      provide: EDIT_EPIC_PLAN,
      useFactory: (tickets: TicketRepositoryPort) => new EditEpicPlanUseCase(tickets),
      inject: [TICKET_REPOSITORY],
    },
    {
      provide: REJECT_EPIC_PLAN,
      useFactory: (tickets: TicketRepositoryPort, enqueue: EnqueueTicketUseCase) =>
        new RejectEpicPlanUseCase(tickets, enqueue),
      inject: [TICKET_REPOSITORY, ENQUEUE_TICKET],
    },
    // Costo en USD a precio de lista (backlog #20). LLM_PRICES pisa los defaults.
    {
      provide: TICKET_COST,
      useFactory: (tickets: TicketRepositoryPort) =>
        new TicketCostUseCase(tickets, readPrices(process.env.LLM_PRICES)),
      inject: [TICKET_REPOSITORY],
    },
    {
      provide: TICKET_CALENDAR,
      useFactory: (tickets: TicketRepositoryPort) => new TicketCalendarUseCase(tickets),
      inject: [TICKET_REPOSITORY],
    },
    // GitHub es opcional para la API: sin token, sus rutas responden 503 y el
    // resto sigue andando. Por eso estos providers pueden valer null.
    { provide: GITHUB_CONFIG, useFactory: () => readGitHubConfig() },
    {
      provide: OPEN_PULL_REQUEST,
      useFactory: (tickets: TicketRepositoryPort, github: GitHubConfig | null) =>
        github
          ? new OpenPullRequestUseCase(tickets, new GitHubRestAdapter({ token: github.token }), {
              repo: github.repo,
              base: github.base,
              secrets: [github.token],
            })
          : null,
      inject: [TICKET_REPOSITORY, GITHUB_CONFIG],
    },
    {
      provide: EVALUATE_GATES,
      useFactory: (
        tickets: TicketRepositoryPort,
        queue: QueuePort,
        github: GitHubConfig | null,
        epics: ReconcileEpicUseCase,
      ) =>
        github
          ? new EvaluateGatesUseCase(
              tickets,
              new GitHubRestAdapter({ token: github.token }),
              queue,
              readGatesConfig(github.repo),
              Date.now,
              (ticketId) => epics.afterChildChanged(ticketId),
            )
          : null,
      inject: [TICKET_REPOSITORY, QUEUE, GITHUB_CONFIG, RECONCILE_EPIC],
    },
  ],
})
export class AppModule {}
