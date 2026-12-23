import { Injectable, NotFoundException } from '@nestjs/common';
import { QueryTypes, Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { StoreModel } from 'src/infrastructure';
import { pageMeta } from 'src/modules/money/ledger.service';
import {
  InventoryListQueryDto,
  InventoryMovementQueryDto,
  InventorySummaryQueryDto,
} from './dto/vendor-inventory.dto';

/** Physical goods are stocked; downloads are unlimited; services are booked (never listed here). */
export const PHYSICAL_TYPES = ['simple', 'variable', 'bundle'];
export const DIGITAL_TYPES = ['digital'];

const STOCK = `COALESCE(i."stock_quantity", 0)`;
const RESERVED = `COALESCE(i."reserved_quantity", 0)`;
const AVAILABLE = `GREATEST(${STOCK} - ${RESERVED}, 0)`;
const THRESHOLD = `COALESCE(i."low_stock_threshold", 0)`;
const STATUS = `CASE
    WHEN p."product_type" IN ('digital') THEN 'not_tracked'
    WHEN ${AVAILABLE} <= 0 THEN 'out_of_stock'
    WHEN ${AVAILABLE} <= ${THRESHOLD} THEN 'low_stock'
    ELSE 'in_stock' END`;
const UPDATED = `COALESCE(i."updated_at", v."updated_at")`;

/** Live variants of the vendor's live products, with their stock row if any. */
const FROM = `
  FROM "product_variants" v
  JOIN "products" p ON p."id" = v."product_id" AND p."deleted_at" IS NULL
  JOIN "stores" st ON st."id" = v."store_id"
  LEFT JOIN "inventories" i ON i."variant_id" = v."id"
  LEFT JOIN "sections" s ON s."id" = p."section_id"`;

const SORTS: Record<string, string> = {
  updated_at: UPDATED,
  product_name: `LOWER(p."name")`,
  available: AVAILABLE,
  stock_on_hand: STOCK,
};

const LAGOS_DAY_START = (param: string) =>
  `((:${param})::date::timestamp AT TIME ZONE 'Africa/Lagos')`;
const LAGOS_DAY_END = (param: string) =>
  `(((:${param})::date + 1)::timestamp AT TIME ZONE 'Africa/Lagos')`;

export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export interface InventoryRow {
  inventory_id: number | null;
  variant_id: number;
  product_id: number;
  product_name: string;
  product_image: string | null;
  product_type: 'physical' | 'digital';
  variant_name: string | null;
  is_default_variant: boolean;
  variant_count: number;
  attributes: Record<string, string> | null;
  sku: string | null;
  section: { id: number; name: string } | null;
  store: { id: number; name: string };
  stock_on_hand: number | null;
  reserved: number | null;
  available: number | null;
  low_stock_threshold: number | null;
  stock_status: 'in_stock' | 'low_stock' | 'out_of_stock' | 'not_tracked';
  allow_backorders: boolean;
  updated_at: string;
}

/**
 * Read side of vendor inventory: summary, the variant list, one variant and
 * the movement history. Everything is filtered to the vendor in SQL (never
 * from client-supplied ownership) and counted in SQL (never from a page).
 */
@Injectable()
export class VendorInventoryQueryService {
  constructor(private readonly sequelize: Sequelize) {}

  async summary(vendorId: number, q: InventorySummaryQueryDto) {
    const r: Record<string, unknown> = { vendorId, types: PHYSICAL_TYPES };
    const where = [
      `v."vendor_id" = :vendorId`,
      `v."deleted_at" IS NULL`,
      `p."vendor_id" = :vendorId`,
      `p."product_type" IN (:types)`,
    ];
    if (q.store_id) {
      await this.assertStore(vendorId, q.store_id);
      where.push(`v."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    const [row] = await this.sequelize.query<Record<string, string | number>>(
      `SELECT
         COUNT(DISTINCT p."id") AS products,
         COUNT(*) AS variants,
         COALESCE(SUM(${STOCK}), 0) AS stock_on_hand,
         COALESCE(SUM(${RESERVED}), 0) AS reserved,
         COALESCE(SUM(${AVAILABLE}), 0) AS available,
         COUNT(*) FILTER (WHERE ${AVAILABLE} > 0 AND ${AVAILABLE} <= ${THRESHOLD}) AS low_stock,
         COUNT(*) FILTER (WHERE ${AVAILABLE} <= 0) AS out_of_stock,
         COUNT(*) FILTER (WHERE i."low_stock_threshold" IS NULL) AS no_threshold
       ${FROM}
       WHERE ${where.join(' AND ')}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const n = (k: string) => Number(row?.[k] ?? 0);
    return {
      products: n('products'),
      variants: n('variants'),
      stock_on_hand: n('stock_on_hand'),
      reserved: n('reserved'),
      available: n('available'),
      low_stock: n('low_stock'),
      out_of_stock: n('out_of_stock'),
      no_threshold: n('no_threshold'),
    };
  }

  async list(vendorId: number, q: InventoryListQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const digital = q.product_type === 'digital';
    const r: Record<string, unknown> = {
      vendorId,
      types: digital ? DIGITAL_TYPES : PHYSICAL_TYPES,
    };
    const where = [
      `v."vendor_id" = :vendorId`,
      `v."deleted_at" IS NULL`,
      `p."vendor_id" = :vendorId`,
      `p."product_type" IN (:types)`,
    ];

    if (q.store_id) {
      await this.assertStore(vendorId, q.store_id);
      where.push(`v."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    if (q.section_id) {
      where.push(`p."section_id" = :sectionId`);
      r.sectionId = q.section_id;
    }
    const search = q.search?.trim();
    if (search) {
      r.search = likePattern(search);
      const match = [
        `p."name" ILIKE :search`,
        `v."sku" ILIKE :search`,
        `v."variant_name" ILIKE :search`,
      ];
      if (/^\d{1,9}$/.test(search)) {
        r.searchId = Number(search);
        match.push(`p."id" = :searchId`);
      }
      where.push(`(${match.join(' OR ')})`);
    }
    if (!digital) {
      switch (q.stock_status) {
        case 'in_stock':
          where.push(`${AVAILABLE} > ${THRESHOLD}`);
          break;
        case 'low_stock':
          where.push(`${AVAILABLE} > 0 AND ${AVAILABLE} <= ${THRESHOLD}`);
          break;
        case 'out_of_stock':
          where.push(`${AVAILABLE} <= 0`);
          break;
        case 'reserved':
          where.push(`${RESERVED} > 0`);
          break;
      }
      if (q.min_stock !== undefined) {
        where.push(`${STOCK} >= :minStock`);
        r.minStock = q.min_stock;
      }
      if (q.max_stock !== undefined) {
        where.push(`${STOCK} <= :maxStock`);
        r.maxStock = q.max_stock;
      }
      if (q.no_threshold) where.push(`i."low_stock_threshold" IS NULL`);
    }
    if (q.updated_from) {
      where.push(`${UPDATED} >= ${LAGOS_DAY_START('updatedFrom')}`);
      r.updatedFrom = q.updated_from;
    }
    if (q.updated_to) {
      where.push(`${UPDATED} < ${LAGOS_DAY_END('updatedTo')}`);
      r.updatedTo = q.updated_to;
    }

    const sortKey = SORTS[q.sort ?? 'updated_at']
      ? (q.sort ?? 'updated_at')
      : 'updated_at';
    const dir =
      (q.order ?? (sortKey === 'updated_at' ? 'desc' : 'asc')) === 'desc'
        ? 'DESC'
        : 'ASC';
    const whereSql = where.join(' AND ');

    const [{ total }] = await this.sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total ${FROM} WHERE ${whereSql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const rows = await this.sequelize.query<any>(
      `${this.selectRow()} ${FROM} WHERE ${whereSql}
       ORDER BY ${SORTS[sortKey]} ${dir} NULLS LAST, v."id" ${dir}
       LIMIT :limit OFFSET :offset`,
      {
        replacements: { ...r, limit, offset: (page - 1) * limit },
        type: QueryTypes.SELECT,
      },
    );
    return {
      items: rows.map((row) => this.toRow(row)),
      meta: pageMeta(page, limit, Number(total)),
    };
  }

  /** One variant of this vendor's (physical or digital); 404 otherwise, services included. */
  async row(
    vendorId: number,
    variantId: number,
    t?: Transaction,
  ): Promise<InventoryRow> {
    const [row] = await this.sequelize.query<any>(
      `${this.selectRow()} ${FROM}
       WHERE v."id" = :variantId AND v."vendor_id" = :vendorId AND p."vendor_id" = :vendorId
         AND v."deleted_at" IS NULL AND p."product_type" IN (:types)`,
      {
        replacements: {
          vendorId,
          variantId,
          types: [...PHYSICAL_TYPES, ...DIGITAL_TYPES],
        },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    if (!row) throw new NotFoundException('Variant not found');
    return this.toRow(row);
  }

  async movements(
    vendorId: number,
    q: InventoryMovementQueryDto,
    movementId?: number,
  ) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const r: Record<string, unknown> = { vendorId };
    const where = [`m."vendor_id" = :vendorId`];
    if (movementId) {
      where.push(`m."id" = :movementId`);
      r.movementId = movementId;
    }
    if (q.variant_id) {
      where.push(`m."variant_id" = :variantId`);
      r.variantId = q.variant_id;
    }
    if (q.product_id) {
      where.push(`m."product_id" = :productId`);
      r.productId = q.product_id;
    }
    if (q.store_id) {
      await this.assertStore(vendorId, q.store_id);
      where.push(`m."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    const types = q.movement_type
      ? [...new Set(q.movement_type.split(','))]
      : [];
    if (types.length) {
      where.push(`m."movement_type" IN (:types)`);
      r.types = types;
    }
    const search = q.search?.trim();
    if (search) {
      where.push(
        `(p."name" ILIKE :search OR v."sku" ILIKE :search OR v."variant_name" ILIKE :search)`,
      );
      r.search = likePattern(search);
    }
    if (q.from) {
      where.push(`m."created_at" >= ${LAGOS_DAY_START('from')}`);
      r.from = q.from;
    }
    if (q.to) {
      where.push(`m."created_at" < ${LAGOS_DAY_END('to')}`);
      r.to = q.to;
    }
    const from = `
      FROM "inventory_movements" m
      LEFT JOIN "product_variants" v ON v."id" = m."variant_id"
      LEFT JOIN "products" p ON p."id" = m."product_id"
      LEFT JOIN "orders" o ON o."id" = m."order_id" AND o."vendor_id" = m."vendor_id"
      LEFT JOIN "users" u ON m."actor_type" = 'vendor_user' AND u."id" = m."actor_id"
      WHERE ${where.join(' AND ')}`;

    const [{ total }] = await this.sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total ${from}`,
      {
        replacements: r,
        type: QueryTypes.SELECT,
      },
    );
    const rows = await this.sequelize.query<any>(
      `SELECT m.*, p."name" AS product_name, v."variant_name", v."sku", o."order_reference",
              NULLIF(TRIM(CONCAT_WS(' ', u."first_name", u."last_name")), '') AS actor_full_name, u."username" AS actor_username
       ${from}
       ORDER BY m."created_at" DESC, m."id" DESC
       LIMIT :limit OFFSET :offset`,
      {
        replacements: { ...r, limit, offset: (page - 1) * limit },
        type: QueryTypes.SELECT,
      },
    );
    return {
      items: rows.map((m) => ({
        id: m.id,
        variant_id: m.variant_id,
        product_id: m.product_id,
        product_name: m.product_name ?? `Product ${m.product_id}`,
        variant_name: m.variant_name ?? null,
        sku: m.sku ?? null,
        movement_type: m.movement_type,
        stock_before: m.stock_before,
        stock_change: m.stock_change,
        stock_after: m.stock_after,
        reserved_before: m.reserved_before,
        reserved_change: m.reserved_change,
        reserved_after: m.reserved_after,
        reason: m.reason ?? null,
        note: m.note ?? null,
        // Only orders of this vendor are named (the join is vendor-scoped)
        order_id: m.order_reference ? m.order_id : null,
        order_reference: m.order_reference ?? null,
        actor: {
          type: m.actor_type,
          id: m.actor_type === 'vendor_user' ? m.actor_id : null,
          name:
            m.actor_type === 'vendor_user'
              ? (m.actor_full_name ?? m.actor_username ?? null)
              : null,
        },
        created_at: new Date(m.created_at).toISOString(),
      })),
      meta: pageMeta(page, limit, Number(total)),
    };
  }

  async assertStore(vendorId: number, storeId: number): Promise<void> {
    const store = await StoreModel.findOne({
      where: { id: storeId, vendor_id: vendorId },
      attributes: ['id'],
    });
    if (!store) throw new NotFoundException('Store not found');
  }

  private selectRow(): string {
    return `SELECT
      i."id" AS inventory_id, v."id" AS variant_id, p."id" AS product_id, p."name" AS product_name,
      p."product_type", v."variant_name", COALESCE(v."is_default", false) AS is_default_variant,
      v."attributes", v."sku", v."image_url",
      (SELECT m."url" FROM "media" m WHERE m."entity_type" = 'product' AND m."entity_id" = p."id"
        AND m."type" IN ('product_image', 'product_gallery')
        ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1) AS product_image,
      (SELECT COUNT(*) FROM "product_variants" v2 WHERE v2."product_id" = p."id" AND v2."deleted_at" IS NULL) AS variant_count,
      s."id" AS section_id, s."name" AS section_name, st."id" AS store_id, st."name" AS store_name,
      ${STOCK} AS stock_on_hand, ${RESERVED} AS reserved, ${AVAILABLE} AS available,
      i."low_stock_threshold", COALESCE(i."allow_backorders", false) AS allow_backorders,
      ${STATUS} AS stock_status, ${UPDATED} AS updated_at`;
  }

  private toRow(r: any): InventoryRow {
    const digital = DIGITAL_TYPES.includes(r.product_type);
    const attributes =
      r.attributes &&
      typeof r.attributes === 'object' &&
      !Array.isArray(r.attributes)
        ? Object.fromEntries(
            Object.entries(r.attributes).map(([k, v]) => [k, String(v)]),
          )
        : null;
    return {
      inventory_id: r.inventory_id ?? null,
      variant_id: r.variant_id,
      product_id: r.product_id,
      product_name: r.product_name,
      product_image: r.image_url || r.product_image || null,
      product_type: digital ? 'digital' : 'physical',
      variant_name: r.variant_name ?? null,
      is_default_variant: Boolean(r.is_default_variant),
      variant_count: Number(r.variant_count),
      attributes,
      sku: r.sku ?? null,
      section: r.section_id ? { id: r.section_id, name: r.section_name } : null,
      store: { id: r.store_id, name: r.store_name },
      stock_on_hand: digital ? null : Number(r.stock_on_hand),
      reserved: digital ? null : Number(r.reserved),
      available: digital ? null : Number(r.available),
      low_stock_threshold:
        digital || r.low_stock_threshold === null
          ? null
          : Number(r.low_stock_threshold),
      stock_status: r.stock_status,
      allow_backorders: Boolean(r.allow_backorders),
      updated_at: new Date(r.updated_at).toISOString(),
    };
  }
}
