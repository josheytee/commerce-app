import {
  SELLING_STORE_STATUS,
  SELLING_VENDOR_STATUS,
} from 'src/infrastructure/database/selling-vendor';

/**
 * SQL shared by the section services. `p` is a product row.
 *
 * PUBLIC_PRODUCT: the storefront's rules (ProductRepository.buildWhereClause):
 * published, active, not deleted, not taken down by staff, and its business
 * and store selling.
 */
export const PUBLIC_PRODUCT = `p."deleted_at" IS NULL AND p."status" = 'published' AND p."is_active" = true
  AND p."removed_at" IS NULL
  AND p."vendor_id" IN (SELECT "id" FROM "vendors" WHERE "status" = '${SELLING_VENDOR_STATUS}' AND "deleted_at" IS NULL)
  AND p."store_id" IN (SELECT "id" FROM "stores" WHERE "status" = '${SELLING_STORE_STATUS}' AND "deleted_at" IS NULL)`;

/** The product's first image (as the inventory list picks it). */
export const PRODUCT_IMAGE = `(SELECT m."url" FROM "media" m WHERE m."entity_type" = 'product' AND m."entity_id" = p."id"
  AND m."type" IN ('product_image', 'product_gallery')
  ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1)`;

/** Sections in display order. `s` is a section row. */
export const SECTION_ORDER = `s."sort_order" ASC, s."name" ASC, s."id" ASC`;

/** Products in a section, in the vendor's order. `sp` is a section_products row. */
export const MEMBER_ORDER = `sp."sort_order" ASC, sp."product_id" ASC`;

/** Most labels a product card shows. */
export const MAX_CARD_SECTIONS = 2;
