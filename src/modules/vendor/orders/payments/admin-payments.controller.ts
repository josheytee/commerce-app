import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Request } from 'express';
import { Op, WhereOptions } from 'sequelize';
import { CheckoutSessionModel } from 'src/infrastructure/database/models/checkout-session.model';
import { OrderModel } from 'src/infrastructure/database/models/order.model';
import { PaymentEventModel } from 'src/infrastructure/database/models/payment-event.model';
import { actorOf, note, writeAudit } from 'src/modules/admin/audit';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import {
  CheckoutPaymentService,
  NEEDS_REVIEW,
} from './checkout-payment.service';

class PaymentProblemsQueryDto {
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';
}

class ResolvePaymentProblemDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;
}

/** A payment that came through but did not pay its checkout, or needs a person. */
const PROBLEM: WhereOptions = {
  [Op.or]: [
    { processed_at: null, error: { [Op.ne]: null } },
    { outcome: [...NEEDS_REVIEW] },
  ],
};

/** What each kind of problem means, for staff. */
export function problemKind(
  e: Pick<PaymentEventModel, 'processed_at' | 'error' | 'outcome'>,
) {
  if (!e.processed_at && e.error) return 'not_applied';
  return e.outcome as string;
}

/**
 * Payment problems for platform staff: money Flutterwave took that did not
 * confirm a checkout (the apply failed, the amount was short, the checkout
 * had already closed, or the reference is unknown), a second charge for a
 * checkout that was already paid (duplicate_payment), or a payment above the
 * checkout total (overpaid: the checkout is paid, the excess is not). Staff try again, or
 * deal with it (e.g. refund) and close it with a note.
 */
@ApiTags('Admin - Payments')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/payments/problems')
export class AdminPaymentsController {
  constructor(private readonly payments: CheckoutPaymentService) {}

  @Get()
  @ApiOperation({
    summary:
      'Payment problems, newest first (status=open, the default, or resolved)',
  })
  async list(@Query() query: PaymentProblemsQueryDto) {
    const resolved = query.status === 'resolved';
    const events = await PaymentEventModel.findAll({
      where: {
        ...PROBLEM,
        resolved_at: resolved ? { [Op.ne]: null } : null,
      },
      order: [['created_at', 'DESC']],
      limit: 200,
    });
    const references = [
      ...new Set(events.map((e) => e.tx_ref).filter(Boolean)),
    ] as string[];
    const sessions = references.length
      ? await CheckoutSessionModel.findAll({
          where: {
            [Op.or]: [
              {
                id: events
                  .map((e) => e.checkout_session_id)
                  .filter(Boolean) as number[],
              },
              // tx_ref is the checkout reference, or it with -R<n> for a retry
              {
                checkout_reference: references.map((r) =>
                  r.replace(/-R\d+$/, ''),
                ),
              },
            ],
          },
          attributes: [
            'id',
            'checkout_reference',
            'payment_status',
            'total_amount',
            'currency',
          ],
          include: [
            {
              model: OrderModel,
              as: 'orders',
              attributes: [
                'id',
                'order_reference',
                'status',
                'customer_snapshot',
                'store_snapshot',
              ],
            },
          ],
        })
      : [];
    return events.map((e) => {
      const session = sessions.find(
        (s) =>
          s.id === e.checkout_session_id ||
          s.checkout_reference === e.tx_ref?.replace(/-R\d+$/, ''),
      );
      const buyer = (session?.orders?.[0]?.customer_snapshot ?? {}) as Record<
        string,
        any
      >;
      return {
        id: e.id,
        kind: problemKind(e),
        tx_ref: e.tx_ref,
        transaction_id: e.transaction_id,
        amount: e.amount,
        currency: e.currency,
        error: e.error,
        created_at: e.created_at,
        resolved_at: e.resolved_at,
        resolution_note: e.resolution_note,
        checkout: session
          ? {
              id: session.id,
              checkout_reference: session.checkout_reference,
              payment_status: session.payment_status,
              total_amount: session.total_amount,
              currency: session.currency,
            }
          : null,
        buyer: { name: buyer.name ?? null, email: buyer.email ?? null },
        orders: (session?.orders ?? []).map((o) => ({
          id: o.id,
          order_reference: o.order_reference,
          status: o.status,
          store: (o.store_snapshot as any)?.name ?? null,
        })),
      };
    });
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check the payment with Flutterwave again and apply it',
  })
  async retry(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    const event = await this.problem(id);
    if (!event.transaction_id)
      throw new BadRequestException(
        'This payment has no Flutterwave transaction to check',
      );
    try {
      const status = await this.payments.reconcile(event.transaction_id);
      await writeAudit(
        actorOf(req),
        'payment.retry',
        'payment_event',
        id,
        {},
        { outcome: status.outcome },
      );
      return {
        ...status,
        solved:
          status.payment_status === 'paid' && !NEEDS_REVIEW.has(status.outcome),
      };
    } catch (err) {
      throw new BadRequestException(
        `Still not applied: ${(err as Error).message}`,
      );
    }
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Close a problem staff dealt with (e.g. refunded), with a note',
  })
  async resolve(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ResolvePaymentProblemDto,
    @Req() req: Request,
  ) {
    const event = await this.problem(id);
    if (event.resolved_at)
      throw new BadRequestException('This problem is already closed');
    const actor = actorOf(req);
    await event.update({
      resolved_at: new Date(),
      resolved_by: actor.userId,
      resolution_note: note(dto.note),
    });
    await writeAudit(
      actor,
      'payment.resolve',
      'payment_event',
      id,
      {},
      { note: event.resolution_note },
    );
    return {
      id,
      resolved_at: event.resolved_at,
      resolution_note: event.resolution_note,
    };
  }

  private async problem(id: number) {
    const event = await PaymentEventModel.findOne({
      where: { id, ...PROBLEM },
    });
    if (!event) throw new NotFoundException('Payment problem not found');
    return event;
  }
}
