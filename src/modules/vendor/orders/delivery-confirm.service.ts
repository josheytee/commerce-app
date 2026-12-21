import { scheduleJob } from 'src/shared/background-jobs';
import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { OrderService } from './order.service';

/** Days out for delivery before an order counts as delivered anyway. */
export function deliveryAutoConfirmDays(): number {
  const raw = process.env.DELIVERY_AUTO_CONFIRM_DAYS;
  const n = raw === undefined || raw === '' ? 7 : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 7;
}

/**
 * Orders sent with a courier the customer never confirms would otherwise
 * stay "out for delivery" forever and the vendor would never be paid. After
 * DELIVERY_AUTO_CONFIRM_DAYS (default 7; 0 turns it off) they are marked
 * delivered; the payout hold then still applies. Runs hourly.
 */
@Injectable()
export class DeliveryConfirmService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeliveryConfirmService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly orders: OrderService) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test' || deliveryAutoConfirmDays() === 0) return;
    this.timer = scheduleJob('delivery-auto-confirm', 60 * 60 * 1000, () => this.sweep());
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<number> {
    const days = deliveryAutoConfirmDays();
    if (days === 0) return 0;
    let confirmed = 0;
    for (const { id } of await this.orders.findUnconfirmedDeliveries(days)) {
      try {
        await this.orders.deliverOrder(id, {
          by: 'system',
          actorId: null,
          reason: `not confirmed within ${days} days of shipping`,
        });
        confirmed++;
      } catch (error) {
        this.logger.warn(`Order ${id} not auto-confirmed: ${(error as Error).message}`);
      }
    }
    if (confirmed) this.logger.log(`Auto-confirmed ${confirmed} delivery(ies)`);
    return confirmed;
  }
}
