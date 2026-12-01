import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import type { TicketCostUseCase } from '../application/ticket-cost.use-case.js';
import { TICKET_COST } from './tokens.js';

/**
 * Costos en USD a precio de lista (backlog #20, ADR 0032). Lectura pública,
 * como el resto de la demo: no expone nada que la traza no muestre ya.
 */
@Controller()
export class CostsController {
  constructor(@Inject(TICKET_COST) private readonly cost: TicketCostUseCase) {}

  @Get('tickets/:id/cost')
  async ofTicket(@Param('id') id: string) {
    const cost = await this.cost.ofTicket(id);
    if (!cost) throw new NotFoundException(`No existe el ticket ${id}`);
    return cost;
  }

  /** `?month=YYYY-MM` (UTC). Sin month, el mes en curso. */
  @Get('costs')
  async ofMonth(@Query('month') month?: string) {
    const m = month ?? new Date().toISOString().slice(0, 7);
    const cost = await this.cost.ofMonth(m);
    if (!cost) throw new BadRequestException('month tiene que ser YYYY-MM');
    return cost;
  }
}
