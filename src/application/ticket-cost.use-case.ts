import type { TicketRepositoryPort } from '../domain/ports/ticket-repository.port.js';
import { costOfRun, sumCosts, ZERO_COST, type Cost, type PriceTable } from '../domain/pricing.js';

/**
 * El costo en USD de un ticket y del mes (backlog #20, ADR 0032). Es lo que
 * pregunta quien paga (NEGOCIO.md).
 */

export interface TicketCost extends Cost {
  ticketId: string;
  /** Cada corrida del ticket, para ver qué intento costó qué. */
  runs: Array<{ runId: string; usd: number; estimated: boolean }>;
  /** Si es una épica: el costo de cada hijo, ya incluido en el total. */
  children: Array<{ ticketId: string; title: string; usd: number }>;
}

export interface MonthCost extends Cost {
  month: string;
  /** Los tickets que más costaron en el mes, de mayor a menor. */
  tickets: Array<{ ticketId: string; title: string; usd: number; runs: number }>;
}

export class TicketCostUseCase {
  constructor(
    private readonly tickets: TicketRepositoryPort,
    private readonly prices: PriceTable,
  ) {}

  /** Null si el ticket no existe. Una épica suma su plan y todos sus hijos. */
  async ofTicket(ticketId: string): Promise<TicketCost | null> {
    const ticket = await this.tickets.findById(ticketId);
    if (!ticket) return null;
    const own = await this.ownCost(ticketId);
    const children: TicketCost['children'] = [];
    const childCosts: Cost[] = [];
    if (ticket.kind === 'EPIC') {
      for (const child of await this.tickets.listChildren(ticketId)) {
        const c = await this.ownCost(child.id);
        childCosts.push(c.total);
        children.push({ ticketId: child.id, title: child.title, usd: c.total.usd });
      }
    }
    return { ticketId, ...sumCosts([own.total, ...childCosts]), runs: own.runs, children };
  }

  /** `month` como "YYYY-MM", en UTC. */
  async ofMonth(month: string): Promise<MonthCost | null> {
    const m = /^(\d{4})-(\d{2})$/.exec(month);
    if (!m) return null;
    const year = Number(m[1]);
    const mon = Number(m[2]);
    if (mon < 1 || mon > 12) return null;
    const from = new Date(Date.UTC(year, mon - 1, 1));
    const to = new Date(Date.UTC(year, mon, 1));

    const runs = await this.tickets.listRunsStartedBetween({ from, to });
    const byTicket = new Map<string, { costs: Cost[]; runs: number }>();
    for (const run of runs) {
      const entry = byTicket.get(run.ticketId) ?? { costs: [], runs: 0 };
      entry.costs.push(costOfRun(run, this.prices));
      entry.runs += 1;
      byTicket.set(run.ticketId, entry);
    }
    const tickets: MonthCost['tickets'] = [];
    for (const [ticketId, e] of byTicket) {
      const t = await this.tickets.findById(ticketId);
      tickets.push({ ticketId, title: t?.title ?? '(borrado)', usd: sumCosts(e.costs).usd, runs: e.runs });
    }
    tickets.sort((a, b) => b.usd - a.usd);
    const total = sumCosts([...byTicket.values()].flatMap((e) => e.costs));
    return { month, ...total, tickets };
  }

  private async ownCost(ticketId: string): Promise<{ total: Cost; runs: TicketCost['runs'] }> {
    const runs = await this.tickets.listRuns(ticketId);
    const costs = runs.map((r) => ({ runId: r.id, cost: costOfRun(r, this.prices) }));
    return {
      total: costs.length ? sumCosts(costs.map((c) => c.cost)) : ZERO_COST,
      runs: costs.map((c) => ({ runId: c.runId, usd: c.cost.usd, estimated: c.cost.estimated })),
    };
  }
}
