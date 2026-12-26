import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Sequelize } from 'sequelize-typescript';
import { ReviewModel } from 'src/infrastructure';
import { note, writeAudit } from 'src/modules/admin/audit';
import type { AdminActor } from 'src/modules/admin/vendors/admin-vendor.service';
import { ReviewStatus } from 'src/infrastructure/database/models/review.model';
import { ReviewAggregatesService } from './review-aggregates.service';

export type ModerationAction = 'hide' | 'restore' | 'remove';

/**
 * Staff decisions on a review. Hidden reviews can be restored; removed ones
 * are final (kept, with their text, for the audit trail; the customer can't
 * review that item again). Every decision is written to audit_logs and the
 * product's and vendor's ratings are recomputed in the same transaction.
 */
const RULES: Record<
  ModerationAction,
  { from: ReviewStatus[]; to: ReviewStatus; needsReason: boolean }
> = {
  hide: { from: ['published'], to: 'hidden', needsReason: true },
  restore: { from: ['hidden'], to: 'published', needsReason: false },
  remove: { from: ['published', 'hidden'], to: 'removed', needsReason: true },
};

const FROM_MESSAGES: Record<ModerationAction, string> = {
  hide: 'Only a published review can be hidden',
  restore: 'Only a hidden review can be restored',
  remove: 'This review is already removed',
};

@Injectable()
export class ReviewModerationService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly aggregates: ReviewAggregatesService,
  ) {}

  async moderate(
    id: number,
    action: ModerationAction,
    actor: AdminActor,
    reason?: string,
  ) {
    const rule = RULES[action];
    const why = note(reason);
    if (rule.needsReason && (!why || why.length < 3)) {
      throw new BadRequestException(`Say why you ${action} this review`);
    }
    await this.sequelize.transaction(async (t) => {
      const review = await ReviewModel.findByPk(id, {
        lock: t.LOCK.UPDATE,
        transaction: t,
      });
      if (!review || !review.order_item_id)
        throw new NotFoundException(`Review ${id} not found`);
      if (!rule.from.includes(review.status))
        throw new BadRequestException(FROM_MESSAGES[action]);
      const before = { status: review.status };
      await review.update(
        {
          status: rule.to,
          moderated_at: new Date(),
          moderated_by: actor.userId,
          moderation_reason: why,
        },
        { transaction: t },
      );
      await writeAudit(
        actor,
        `review.${action}`,
        'review',
        id,
        before,
        {
          status: rule.to,
          reason: why,
          product_id: review.product_id,
          vendor_id: review.vendor_id,
        },
        t,
      );
      await this.aggregates.refresh(review.product_id, review.vendor_id, t);
    });
  }

  /** Recount every product and vendor from the reviews table (repair / backfill). */
  async recalculate(actor: AdminActor) {
    return this.sequelize.transaction(async (t) => {
      const changed = await this.aggregates.recalculateAll(t);
      await writeAudit(
        actor,
        'review.recalculate',
        'review',
        0,
        {},
        changed,
        t,
      );
      return changed;
    });
  }
}
