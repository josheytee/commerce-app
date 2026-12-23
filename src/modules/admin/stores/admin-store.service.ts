import { pageMeta } from 'src/modules/money/ledger.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Op, QueryTypes, literal } from 'sequelize';
import { assertRange, lagosDayEndDate, lagosDayStartDate, likePattern, pushRange } from 'src/shared/listing/listing-query';
import { Sequelize } from 'sequelize-typescript';
import {
  AddressModel,
  AuditLogModel,
  ProductModel,
  StoreHoursModel,
  StoreModel,
  UserModel,
  VendorModel,
} from 'src/infrastructure';
import { StoreStatusEnum } from 'src/shared';
import { NotificationService } from 'src/modules/notifications/notification.service';
import { OPEN_ORDER_STATUSES } from 'src/infrastructure/database/repositories/order-item.repository';
import type { AdminActor } from '../vendors/admin-vendor.service';
import { note, writeAudit } from '../audit';
import { AdminStoreFilterDto, AdminStoreQueryDto } from './admin-store.dto';

export type StoreDecision = 'verify' | 'unverify' | 'suspend' | 'reinstate';

const OPEN = OPEN_ORDER_STATUSES.map((s) => `'${s}'`).join(',');

/** Per-store counts staff look at, as subqueries on "StoreModel". */
const COUNTS = [
  [
    literal(
      `(SELECT COUNT(*) FROM "products" p WHERE p."store_id" = "StoreModel"."id" AND p."deleted_at" IS NULL)`,
    ),
    'product_count',
  ],
  [
    literal(
      `(SELECT COUNT(*) FROM "products" p WHERE p."store_id" = "StoreModel"."id" AND p."deleted_at" IS NULL AND p."status" = 'published' AND p."is_active" AND p."removed_at" IS NULL)`,
    ),
    'live_product_count',
  ],
  [
    literal(
      `(SELECT COUNT(*) FROM "orders" o WHERE o."store_id" = "StoreModel"."id")`,
    ),
    'order_count',
  ],
  [
    literal(
      `(SELECT COUNT(*) FROM "orders" o WHERE o."store_id" = "StoreModel"."id" AND o."status" IN (${OPEN}))`,
    ),
    'open_order_count',
  ],
  [
    literal(
      `(SELECT COUNT(*) FROM "product_reports" r JOIN "products" p ON p."id" = r."product_id" WHERE p."store_id" = "StoreModel"."id" AND r."status" = 'open')`,
    ),
    'open_report_count',
  ],
] as const;

/** Subqueries on a store (given as a SQL column): open product reports / live products. */
const STORE_OPEN_REPORTS = (store: string) =>
  `SELECT 1 FROM "product_reports" r JOIN "products" p ON p."id" = r."product_id" WHERE p."store_id" = ${store} AND r."status" = 'open'`;
const STORE_LIVE_PRODUCTS = (store: string) =>
  `SELECT 1 FROM "products" p WHERE p."store_id" = ${store} AND p."deleted_at" IS NULL AND p."status" = 'published' AND p."is_active" AND p."removed_at" IS NULL`;

const VENDOR_FIELDS = [
  'id',
  'business_name',
  'slug',
  'status',
  'is_verified',
  'business_email',
  'business_phone',
];

/**
 * Store review by platform staff: a Verified badge, and suspension (its
 * products leave the storefront and it takes no orders or bookings).
 * Every decision is written to audit_logs and the vendor is emailed.
 */
@Injectable()
export class AdminStoreService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly notify: NotificationService,
  ) {}

  async list(q: AdminStoreQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    assertRange(q);
    const where: any = {};
    const and: any[] = [];
    if (q.status?.length) where.status = q.status;
    if (q.verified !== undefined) where.is_verified = q.verified;
    if (q.vendor_id) where.vendor_id = q.vendor_id;
    if (q.from || q.to) {
      where.created_at = {
        ...(q.from ? { [Op.gte]: lagosDayStartDate(q.from) } : {}),
        ...(q.to ? { [Op.lt]: lagosDayEndDate(q.to) } : {}),
      };
    }
    if (q.search?.trim()) {
      const like = likePattern(q.search.trim());
      and.push({
        [Op.or]: [
          { name: { [Op.iLike]: like } },
          { slug: { [Op.iLike]: like } },
          { '$vendor.business_name$': { [Op.iLike]: like } },
        ],
      });
    }
    if (q.open_reports !== undefined) {
      and.push(literal(`${q.open_reports ? '' : 'NOT '}EXISTS (${STORE_OPEN_REPORTS('"StoreModel"."id"')})`));
    }
    if (q.no_live_products !== undefined) {
      and.push(literal(`${q.no_live_products ? 'NOT ' : ''}EXISTS (${STORE_LIVE_PRODUCTS('"StoreModel"."id"')})`));
    }
    if (and.length) where[Op.and] = and;
    const { rows, count } = await StoreModel.findAndCountAll({
      where,
      attributes: { include: COUNTS as any },
      include: [
        { model: VendorModel, as: 'vendor', attributes: VENDOR_FIELDS },
        { model: AddressModel, as: 'address', required: false },
      ],
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
      subQuery: false,
    });
    return { items: rows, meta: pageMeta(page, limit, count) };
  }

  /** Counts for the Stores page cards. "Not verified" counts active stores only: the ones waiting for a badge. */
  async summary(q: AdminStoreFilterDto = {}) {
    assertRange(q);
    const r: Record<string, unknown> = {};
    const where = ['st."deleted_at" IS NULL'];
    if (q.vendor_id) {
      where.push('st."vendor_id" = :vendorId');
      r.vendorId = q.vendor_id;
    }
    pushRange(where, r, 'st."created_at"', q, 'opened');
    if (q.search?.trim()) {
      where.push('(st."name" ILIKE :search OR st."slug" ILIKE :search OR v."business_name" ILIKE :search)');
      r.search = likePattern(q.search.trim());
    }
    const statuses = Object.values(StoreStatusEnum);
    const [row] = await this.sequelize.query<Record<string, number>>(
      `SELECT count(*)::int AS total,
              ${statuses.map((s) => `count(*) FILTER (WHERE st."status" = '${s}')::int AS "status_${s}"`).join(',\n              ')},
              count(*) FILTER (WHERE st."status" = 'active' AND st."is_verified")::int AS active_verified,
              count(*) FILTER (WHERE st."status" = 'active' AND NOT st."is_verified")::int AS active_unverified,
              count(*) FILTER (WHERE EXISTS (${STORE_OPEN_REPORTS('st."id"')}))::int AS open_reports,
              count(*) FILTER (WHERE NOT EXISTS (${STORE_LIVE_PRODUCTS('st."id"')}))::int AS no_live_products
         FROM "stores" st
         LEFT JOIN "vendors" v ON v."id" = st."vendor_id"
        WHERE ${where.join(' AND ')}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    return {
      total: row?.total ?? 0,
      by_status: Object.fromEntries(statuses.map((s) => [s, row?.[`status_${s}`] ?? 0])),
      active_verified: row?.active_verified ?? 0,
      active_unverified: row?.active_unverified ?? 0,
      open_reports: row?.open_reports ?? 0,
      no_live_products: row?.no_live_products ?? 0,
    };
  }

  async get(id: number) {
    const store = await StoreModel.findByPk(id, {
      attributes: { include: COUNTS as any },
      include: [
        {
          model: VendorModel,
          as: 'vendor',
          attributes: VENDOR_FIELDS,
          include: [
            {
              model: UserModel,
              as: 'user',
              attributes: [
                'id',
                'email',
                'first_name',
                'last_name',
                'phone_number',
              ],
            },
          ],
        },
        { model: AddressModel, as: 'address', required: false },
      ],
    });
    if (!store) throw new NotFoundException(`Store ${id} not found`);
    const [hours, products] = await Promise.all([
      StoreHoursModel.findAll({
        where: { store_id: id },
        order: [
          ['weekday', 'ASC'],
          ['opens_at', 'ASC'],
        ],
      }),
      ProductModel.findAll({
        where: { store_id: id },
        attributes: [
          'id',
          'name',
          'slug',
          'status',
          'is_active',
          'product_type',
          'min_variant_price',
          'removed_at',
          'created_at',
        ],
        order: [['created_at', 'DESC']],
        limit: 12,
      }),
    ]);
    return { ...store.toJSON(), hours, recent_products: products };
  }

  history(id: number) {
    return AuditLogModel.findAll({
      where: { entity: 'store', entity_id: id },
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
    });
  }

  async decide(
    id: number,
    decision: StoreDecision,
    actor: AdminActor,
    reason?: string,
  ) {
    if ((decision === 'suspend' || decision === 'unverify') && !note(reason)) {
      throw new BadRequestException(
        `A reason is required to ${decision} a store`,
      );
    }
    let template: string | null = null;

    await this.sequelize.transaction(async (transaction) => {
      const store = await StoreModel.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!store) throw new NotFoundException(`Store ${id} not found`);
      const before = { status: store.status, is_verified: store.is_verified };
      const changes: Partial<StoreModel> = {};

      switch (decision) {
        case 'verify':
          if (store.is_verified)
            throw new BadRequestException('This store is already verified');
          Object.assign(changes, {
            is_verified: true,
            verified_at: new Date(),
          });
          template = 'store.verified';
          break;
        case 'unverify':
          if (!store.is_verified)
            throw new BadRequestException('This store is not verified');
          Object.assign(changes, { is_verified: false, verified_at: null });
          break;
        case 'suspend':
          if (store.status === StoreStatusEnum.SUSPENDED)
            throw new BadRequestException('This store is already suspended');
          changes.status = StoreStatusEnum.SUSPENDED;
          template = 'store.suspended';
          break;
        case 'reinstate': {
          if (store.status !== StoreStatusEnum.SUSPENDED)
            throw new BadRequestException('This store is not suspended');
          // Back to what the vendor had before the suspension
          const last = await AuditLogModel.findOne({
            where: { entity: 'store', entity_id: id, action: 'store.suspend' },
            order: [
              ['created_at', 'DESC'],
              ['id', 'DESC'],
            ],
            transaction,
          });
          const previous = (last?.old_values as any)?.status;
          changes.status =
            previous && previous !== StoreStatusEnum.SUSPENDED
              ? previous
              : StoreStatusEnum.ACTIVE;
          template = 'store.reinstated';
          break;
        }
      }

      await store.update(changes, { transaction });
      await writeAudit(
        actor,
        `store.${decision}`,
        'store',
        id,
        before,
        {
          status: store.status,
          is_verified: store.is_verified,
          reason: note(reason),
        },
        transaction,
      );
      if (template) {
        await this.notify.toVendor(
          store.vendor_id,
          template,
          { store_name: store.name, reason: note(reason) },
          `${template}:${id}:${Date.now()}`,
          transaction,
        );
      }
    });

    return this.get(id);
  }
}
