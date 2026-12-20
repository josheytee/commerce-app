import { pageMeta } from 'src/modules/money/ledger.service';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Sequelize } from 'sequelize-typescript';
import { Op, literal } from 'sequelize';
import {
  AuditLogModel,
  CategoryModel,
  MediaModel,
  platformCommissionRate,
  StoreModel,
  UserModel,
  VendorModel,
} from 'src/infrastructure';
import { VendorStatusEnum } from 'src/shared';
import { ApiClientService } from 'src/modules/api-clients/api-client.service';
import { NotificationService } from 'src/modules/notifications/notification.service';

const S = VendorStatusEnum;

/** Which decisions are possible from which status. */
const DECISIONS = {
  verify: { from: [S.PENDING, S.REJECTED, S.INACTIVE], to: S.ACTIVE },
  reject: { from: [S.PENDING], to: S.REJECTED },
  suspend: { from: [S.ACTIVE], to: S.SUSPENDED },
  reinstate: { from: [S.SUSPENDED], to: S.ACTIVE },
} as const;

export type VendorDecision = keyof typeof DECISIONS;

export interface AdminActor {
  userId: number;
  ip?: string;
  userAgent?: string;
}

const USER_FIELDS = ['id', 'email', 'first_name', 'last_name', 'phone_number'];

/** Counts staff look at when reviewing a business, as subqueries on "VendorModel". */
const VENDOR_COUNTS = [
  [literal(`(SELECT COUNT(*) FROM "stores" s WHERE s."vendor_id" = "VendorModel"."id" AND s."deleted_at" IS NULL)`), 'store_count'],
  [literal(`(SELECT COUNT(*) FROM "products" p WHERE p."vendor_id" = "VendorModel"."id" AND p."deleted_at" IS NULL)`), 'product_count'],
  [literal(`(SELECT COUNT(*) FROM "orders" o WHERE o."vendor_id" = "VendorModel"."id")`), 'order_count'],
  [
    literal(`(SELECT COUNT(*) FROM "vendor_documents" d WHERE d."vendor_id" = "VendorModel"."id" AND d."deleted_at" IS NULL AND d."status" = 'submitted')`),
    'documents_to_review',
  ],
  [
    literal(`(SELECT COUNT(*) FROM "product_reports" r JOIN "products" p ON p."id" = r."product_id" WHERE p."vendor_id" = "VendorModel"."id" AND r."status" = 'open')`),
    'open_report_count',
  ],
] as const;

/**
 * Vendor verification by the platform operator. A vendor sells only while
 * its status is `active`; every decision is written to audit_logs.
 */
@Injectable()
export class AdminVendorService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly apiClients: ApiClientService,
    private readonly notify: NotificationService,
  ) {}

  /** The verification queue (pending, oldest first), or any status, newest first. */
  async list(status: VendorStatusEnum | 'all' = S.PENDING, page = 1, limit = 20, search?: string) {
    const where: any = {};
    if (status !== 'all') where.status = status;
    if (search?.trim()) {
      const like = `%${search.trim()}%`;
      where[Op.or] = [
        { business_name: { [Op.iLike]: like } },
        { business_email: { [Op.iLike]: like } },
        { slug: { [Op.iLike]: like } },
      ];
    }
    const { rows, count } = await VendorModel.findAndCountAll({
      where,
      attributes: { include: VENDOR_COUNTS as any },
      include: [
        { model: UserModel, as: 'user', attributes: USER_FIELDS },
        { model: StoreModel, as: 'stores', attributes: ['id', 'name', 'slug', 'status', 'is_verified'] },
      ],
      order: [['created_at', status === S.PENDING ? 'ASC' : 'DESC'], ['id', 'ASC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });
    return { items: rows, meta: pageMeta(page, limit, count) };
  }

  async get(id: number): Promise<VendorModel> {
    const vendor = await VendorModel.findByPk(id, {
      attributes: { include: VENDOR_COUNTS as any },
      include: [
        { model: UserModel, as: 'user', attributes: USER_FIELDS },
        { model: StoreModel, as: 'stores' },
        { model: CategoryModel, as: 'category', attributes: ['id', 'name', 'slug'], required: false },
        { model: MediaModel, as: 'logo', required: false, attributes: ['id', 'url', 'thumbnail_url'] },
      ],
    });
    if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
    return vendor;
  }

  history(id: number) {
    return AuditLogModel.findAll({
      where: { entity: 'vendor', entity_id: id },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
    });
  }

  async decide(
    id: number,
    decision: VendorDecision,
    actor: AdminActor,
    reason?: string,
  ): Promise<VendorModel> {
    const rule = DECISIONS[decision];
    if ((decision === 'reject' || decision === 'suspend') && !reason?.trim()) {
      throw new BadRequestException(`A reason is required to ${decision} a vendor`);
    }

    await this.sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
      if (!(rule.from as readonly string[]).includes(vendor.status)) {
        throw new BadRequestException(`Cannot ${decision} a vendor that is ${vendor.status}`);
      }

      const before = { status: vendor.status, is_verified: vendor.is_verified };
      const changes: Partial<VendorModel> = { status: rule.to };
      if (decision === 'verify') {
        changes.is_verified = true;
        changes.verified_at = new Date();
      }
      if (decision === 'reject') changes.is_verified = false;
      await vendor.update(changes, { transaction });

      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: `vendor.${decision}`,
          entity: 'vendor',
          entity_id: vendor.id,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: before,
          new_values: {
            status: vendor.status,
            is_verified: vendor.is_verified,
            reason: reason?.trim() || null,
          },
        } as any,
        { transaction },
      );
      await this.notify.toVendor(vendor.id, `vendor.${rule.to}`, { reason: reason?.trim() || null }, undefined, transaction);
    });

    // The vendor's API keys work only while it can sell.
    this.apiClients.invalidate();
    return this.get(id);
  }

  /** Set a vendor's own commission rate (null: back to the platform default). */
  async setCommission(id: number, rate: number | null, actor: AdminActor, reason?: string) {
    await this.sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
      const before = vendor.commission_rate;
      await vendor.update({ commission_rate: rate === null ? null : String(rate) }, { transaction });
      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: 'vendor.commission',
          entity: 'vendor',
          entity_id: vendor.id,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: { commission_rate: before },
          new_values: { commission_rate: vendor.commission_rate, reason: reason?.trim() || null },
        } as any,
        { transaction },
      );
    });
    const vendor = await this.get(id);
    return {
      vendor_id: vendor.id,
      commission_rate: vendor.commission_rate === null ? null : Number(vendor.commission_rate),
      effective_rate: vendor.commission_rate === null ? platformCommissionRate() : Number(vendor.commission_rate),
    };
  }
}
