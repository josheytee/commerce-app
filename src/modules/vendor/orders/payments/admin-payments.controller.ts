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
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { pageMeta } from 'src/modules/money/ledger.service';
import { assertRange, commaList, DAY, likePattern, pushRange } from 'src/shared/listing/listing-query';
import {
  IsArray,
  IsIn,
  IsInt,
  Matches,
  Max,
  Min,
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
  PaymentOutcome,
} from './checkout-payment.service';

export const PROBLEM_KINDS = [
  'not_applied',
  PaymentOutcome.AMOUNT_MISMATCH,
  PaymentOutcome.PAID_AFTER_CLOSE,
  PaymentOutcome.UNKNOWN_REFERENCE,
  PaymentOutcome.DUPLICATE_PAYMENT,
  PaymentOutcome.OVERPAID,
] as const;

class PaymentProblemsFilterDto {
  @ApiPropertyOptional({ description: 'Flutterwave tx_ref or transaction id contains this' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Received on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Received on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

class PaymentProblemsQueryDto extends PaymentProblemsFilterDto {
  @ApiPropertyOptional({ enum: ['open', 'resolved'], default: 'open' })
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';

  @ApiPropertyOptional({ type: String, example: 'amount_mismatch,overpaid', description: `Comma list of ${PROBLEM_KINDS.join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(PROBLEM_KINDS as unknown as string[], { each: true })
  kind?: string[];

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** SQL for a problem's kind, matching problemKind(). */
const KIND_SQL = `CASE WHEN e."processed_at" IS NULL AND e."error" IS NOT NULL THEN 'not_applied' ELSE e."outcome" END`;
const PROBLEM_SQL = `((e."processed_at" IS NULL AND e."error" IS NOT NULL) OR e."outcome" IN (:review))`;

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
  constructor(
    private readonly payments: CheckoutPaymentService,
    private readonly sequelize: Sequelize,
  ) {}

  /** Raw-SQL where for problems matching search and dates (e = payment_events). */
  private filters(q: PaymentProblemsFilterDto) {
    assertRange(q);
    const r: Record<string, unknown> = { review: [...NEEDS_REVIEW] };
    const where = [PROBLEM_SQL];
    pushRange(where, r, 'e."created_at"', q, 'received');
    const search = q.search?.trim();
    if (search) {
      where.push('(e."tx_ref" ILIKE :search OR e."transaction_id" ILIKE :search)');
      r.search = likePattern(search);
    }
    return { where, r };
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Counts for the Payment problems page',
    description: 'Open and resolved problems matching search and dates; open ones by kind, and the open amount by currency.',
  })
  async summary(@Query() q: PaymentProblemsFilterDto) {
    const { where, r } = this.filters(q);
    const sql = where.join(' AND ');
    const [counts] = await this.sequelize.query<{ open: number; resolved: number }>(
      `SELECT count(*) FILTER (WHERE e."resolved_at" IS NULL)::int AS open,
              count(*) FILTER (WHERE e."resolved_at" IS NOT NULL)::int AS resolved
         FROM "payment_events" e WHERE ${sql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const kinds = await this.sequelize.query<{ kind: string; n: number }>(
      `SELECT ${KIND_SQL} AS kind, count(*)::int AS n
         FROM "payment_events" e WHERE ${sql} AND e."resolved_at" IS NULL GROUP BY 1`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const amounts = await this.sequelize.query<{ currency: string; amount: string }>(
      `SELECT COALESCE(e."currency", 'NGN') AS currency, COALESCE(SUM(e."amount"), 0) AS amount
         FROM "payment_events" e WHERE ${sql} AND e."resolved_at" IS NULL
        GROUP BY 1 ORDER BY 1`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const open_by_kind: Record<string, number> = Object.fromEntries(PROBLEM_KINDS.map((k) => [k, 0]));
    for (const k of kinds) open_by_kind[k.kind] = (open_by_kind[k.kind] ?? 0) + k.n;
    return {
      open: counts?.open ?? 0,
      resolved: counts?.resolved ?? 0,
      open_by_kind,
      open_amounts: amounts.map((a) => ({ currency: a.currency, amount: Math.round(Number(a.amount) * 100) / 100 })),
    };
  }

  @Get()
  @ApiOperation({
    summary:
      'Payment problems, newest first, one page (status=open, the default, or resolved)',
    description: 'Filter by kind, search (tx_ref or transaction id) and the Lagos day received.',
  })
  async list(@Query() query: PaymentProblemsQueryDto) {
    const resolved = query.status === 'resolved';
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const { where, r } = this.filters(query);
    where.push(resolved ? 'e."resolved_at" IS NOT NULL' : 'e."resolved_at" IS NULL');
    if (query.kind?.length) {
      where.push(`${KIND_SQL} IN (:kinds)`);
      r.kinds = query.kind;
    }
    const sql = where.join(' AND ');
    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "payment_events" e WHERE ${sql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const ids = await this.sequelize.query<{ id: number }>(
      `SELECT e."id" FROM "payment_events" e WHERE ${sql}
        ORDER BY e."created_at" DESC, e."id" DESC LIMIT :limit OFFSET :offset`,
      { replacements: { ...r, limit, offset: (page - 1) * limit }, type: QueryTypes.SELECT },
    );
    const found = ids.length ? await PaymentEventModel.findAll({ where: { id: ids.map((i) => i.id) } }) : [];
    const byId = new Map(found.map((e) => [e.id, e]));
    const events = ids.map((i) => byId.get(i.id)).filter((e): e is PaymentEventModel => !!e);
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
    const items = events.map((e) => {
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
    return { items, meta: pageMeta(page, limit, n) };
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
