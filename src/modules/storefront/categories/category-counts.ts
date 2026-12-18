import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SELLING_VENDOR_STATUS } from 'src/infrastructure/database/selling-vendor';

export interface CategoryCounts {
  vendor_count: number;
  product_count: number;
}

/**
 * Selling vendors and their listed products per category, as the
 * storefront shows them (the same rules as GET /vendors and
 * GET /products). A main category's counts include its subcategories.
 */
export async function categoryCounts(
  sequelize: Sequelize,
  parents: Map<number, number | null>,
): Promise<Map<number, CategoryCounts>> {
  const rows = await sequelize.query<{ category_id: number; vendors: number; products: number }>(
    `SELECT v."category_id",
            COUNT(DISTINCT v."id")::int AS "vendors",
            COUNT(p."id")::int AS "products"
       FROM "vendors" v
       LEFT JOIN "products" p
         ON p."vendor_id" = v."id"
        AND p."status" = 'published'
        AND p."is_active" = true
        AND p."deleted_at" IS NULL
      WHERE v."status" = :selling
        AND v."deleted_at" IS NULL
        AND v."category_id" IS NOT NULL
      GROUP BY v."category_id"`,
    { type: QueryTypes.SELECT, replacements: { selling: SELLING_VENDOR_STATUS } },
  );

  const counts = new Map<number, CategoryCounts>();
  const add = (id: number, vendors: number, products: number) => {
    const c = counts.get(id) ?? { vendor_count: 0, product_count: 0 };
    c.vendor_count += vendors;
    c.product_count += products;
    counts.set(id, c);
  };
  for (const r of rows) {
    const id = Number(r.category_id);
    add(id, r.vendors, r.products);
    const parent = parents.get(id);
    if (parent) add(parent, r.vendors, r.products);
  }
  return counts;
}
