import { pageMeta } from 'src/modules/money/ledger.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Op, literal } from 'sequelize';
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
import { AdminStoreQueryDto } from './admin-store.dto';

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
    const where: any = {};
    if (q.status) where.status = q.status;
    if (q.verified !== undefined) where.is_verified = q.verified;
    if (q.vendor_id) where.vendor_id = q.vendor_id;
    if (q.search?.trim()) {
      const like = `%${q.search.trim()}%`;
      where[Op.or] = [
        { name: { [Op.iLike]: like } },
        { slug: { [Op.iLike]: like } },
        { '$vendor.business_name$': { [Op.iLike]: like } },
      ];
    }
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
