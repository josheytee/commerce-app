import { pageMeta } from 'src/modules/money/ledger.service';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Op, literal } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import {
  AuditLogModel,
  MediaModel,
  ProductModel,
  ProductReportModel,
  ProductVariantModel,
  SectionModel,
  StoreModel,
  UserModel,
  VendorModel,
} from 'src/infrastructure';
import { NotificationService } from 'src/modules/notifications/notification.service';
import type { AdminActor } from '../vendors/admin-vendor.service';
import { note, writeAudit } from '../audit';
import { AdminProductQueryDto } from './admin-product.dto';

const OPEN_REPORTS = literal(
  `(SELECT COUNT(*) FROM "product_reports" r WHERE r."product_id" = "ProductModel"."id" AND r."status" = 'open')`,
);
const LAST_REPORTED = literal(
  `(SELECT MAX(r."created_at") FROM "product_reports" r WHERE r."product_id" = "ProductModel"."id" AND r."status" = 'open')`,
);
const LIST_FIELDS = [
  'id',
  'name',
  'slug',
  'status',
  'is_active',
  'product_type',
  'min_variant_price',
  'max_variant_price',
  'vendor_id',
  'store_id',
  'removed_at',
  'removed_reason',
  'review_requested_at',
  'created_at',
  'updated_at',
];

/**
 * Product review by platform staff. Products go live without approval;
 * shoppers report problems and staff take a product down (the vendor sees
 * why), restore it, or dismiss the reports. Every decision is in audit_logs.
 */
@Injectable()
export class AdminProductService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly notify: NotificationService,
  ) {}

  async list(q: AdminProductQueryDto) {
    const view = q.view ?? 'reported';
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const where: any = {};
    const and: any[] = [];
    if (view === 'reported') and.push(Sequelize.where(OPEN_REPORTS, Op.gt, 0));
    if (view === 'removed') where.removed_at = { [Op.ne]: null };
    if (view === 'review_requested') {
      where.removed_at = { [Op.ne]: null };
      where.review_requested_at = { [Op.ne]: null };
    }
    if (q.vendor_id) where.vendor_id = q.vendor_id;
    if (q.store_id) where.store_id = q.store_id;
    if (q.search?.trim()) {
      const like = `%${q.search.trim()}%`;
      and.push({
        [Op.or]: [
          { name: { [Op.iLike]: like } },
          { slug: { [Op.iLike]: like } },
        ],
      });
    }
    if (and.length) where[Op.and] = and;

    const order: any[] =
      view === 'reported'
        ? [
            [OPEN_REPORTS, 'DESC'],
            [LAST_REPORTED, 'DESC'],
          ]
        : view === 'review_requested'
          ? [['review_requested_at', 'ASC']]
          : view === 'removed'
            ? [['removed_at', 'DESC']]
            : [['created_at', 'DESC']];

    const { rows, count } = await ProductModel.findAndCountAll({
      where,
      attributes: [
        ...LIST_FIELDS,
        [OPEN_REPORTS, 'open_report_count'],
        [LAST_REPORTED, 'last_reported_at'],
      ],
      include: [
        {
          model: VendorModel,
          as: 'vendor',
          attributes: ['id', 'business_name', 'status'],
        },
        {
          model: StoreModel,
          as: 'store',
          attributes: ['id', 'name', 'status'],
        },
        {
          model: MediaModel,
          as: 'featured_image',
          required: false,
          attributes: ['id', 'url', 'thumbnail_url'],
        },
      ],
      order: [...order, ['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });
    return { items: rows, meta: pageMeta(page, limit, count) };
  }

  /** Everything a reviewer needs: the listing as shoppers see it, who sells it, and the reports. */
  async get(id: number) {
    const product = await ProductModel.findByPk(id, {
      paranoid: false,
      include: [
        {
          model: VendorModel,
          as: 'vendor',
          attributes: [
            'id',
            'business_name',
            'slug',
            'status',
            'is_verified',
            'business_email',
            'business_phone',
          ],
        },
        {
          model: StoreModel,
          as: 'store',
          attributes: ['id', 'name', 'slug', 'status', 'is_verified'],
        },
        {
          model: SectionModel,
          as: 'section',
          required: false,
          attributes: ['id', 'name'],
        },
        { model: ProductVariantModel, as: 'variants', required: false },
        {
          model: MediaModel,
          as: 'gallery_images',
          required: false,
          attributes: ['id', 'url', 'thumbnail_url', 'alt_text', 'is_primary'],
        },
      ],
    });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    const reports = await ProductReportModel.findAll({
      where: { product_id: id },
      include: [
        {
          model: UserModel,
          as: 'user',
          attributes: ['id', 'email', 'first_name', 'last_name'],
        },
      ],
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: 200,
    });
    return {
      ...product.toJSON(),
      open_report_count: reports.filter((r) => r.status === 'open').length,
      reports,
    };
  }

  history(id: number) {
    return AuditLogModel.findAll({
      where: { entity: 'product', entity_id: id },
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
    });
  }

  /** Take it off the storefront; open reports count as acted on. */
  async remove(id: number, actor: AdminActor, reason: string) {
    if (!note(reason))
      throw new BadRequestException('Say why, so the vendor knows what to fix');
    await this.sequelize.transaction(async (transaction) => {
      const product = await this.lock(id, transaction);
      if (product.removed_at)
        throw new BadRequestException('This product is already taken down');
      await product.update(
        {
          removed_at: new Date(),
          removed_reason: note(reason),
          removed_by: actor.userId,
          review_requested_at: null,
        },
        { transaction },
      );
      const [actioned] = await ProductReportModel.update(
        {
          status: 'actioned',
          resolved_by: actor.userId,
          resolved_at: new Date(),
          resolution_note: note(reason),
        },
        { where: { product_id: id, status: 'open' }, transaction },
      );
      await writeAudit(
        actor,
        'product.remove',
        'product',
        id,
        { removed_at: null },
        {
          removed_at: product.removed_at,
          reason: note(reason),
          reports_actioned: actioned,
        },
        transaction,
      );
      await this.notify.toVendor(
        product.vendor_id,
        'product.removed',
        {
          product_name: product.name,
          store_name:
            (
              await StoreModel.findByPk(product.store_id, {
                attributes: ['name'],
                transaction,
              })
            )?.name ?? null,
          reason: note(reason),
        },
        `product.removed:${id}:${Date.now()}`,
        transaction,
      );
    });
    return this.get(id);
  }

  /** Back on the storefront (as far as the vendor's own settings allow). */
  async restore(id: number, actor: AdminActor, reason?: string) {
    await this.sequelize.transaction(async (transaction) => {
      const product = await this.lock(id, transaction);
      if (!product.removed_at)
        throw new BadRequestException('This product is not taken down');
      const before = {
        removed_at: product.removed_at,
        removed_reason: product.removed_reason,
      };
      await product.update(
        {
          removed_at: null,
          removed_reason: null,
          removed_by: null,
          review_requested_at: null,
        },
        { transaction },
      );
      await writeAudit(
        actor,
        'product.restore',
        'product',
        id,
        before,
        { removed_at: null, reason: note(reason) },
        transaction,
      );
      await this.notify.toVendor(
        product.vendor_id,
        'product.restored',
        { product_name: product.name },
        `product.restored:${id}:${Date.now()}`,
        transaction,
      );
    });
    return this.get(id);
  }

  /** The reports don't hold up: close them, the product stays. */
  async dismissReports(id: number, actor: AdminActor, reason?: string) {
    await this.sequelize.transaction(async (transaction) => {
      await this.lock(id, transaction);
      const [dismissed] = await ProductReportModel.update(
        {
          status: 'dismissed',
          resolved_by: actor.userId,
          resolved_at: new Date(),
          resolution_note: note(reason),
        },
        { where: { product_id: id, status: 'open' }, transaction },
      );
      if (!dismissed)
        throw new BadRequestException(
          'There are no open reports on this product',
        );
      await writeAudit(
        actor,
        'product.dismiss_reports',
        'product',
        id,
        {},
        { dismissed, reason: note(reason) },
        transaction,
      );
    });
    return this.get(id);
  }

  private async lock(id: number, transaction: any) {
    const product = await ProductModel.findByPk(id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!product) throw new NotFoundException(`Product ${id} not found`);
    return product;
  }
}
