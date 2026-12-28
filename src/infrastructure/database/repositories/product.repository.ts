import { resolveOldSlug } from 'src/modules/public-links/public-slug';
// repositories/product.repository.ts
import { Injectable } from '@nestjs/common';
import { categoryAndChildrenSql } from '../category-scope';
import { InjectModel } from '@nestjs/sequelize';
import { Op, QueryTypes, Transaction, literal } from 'sequelize';
import { MAX_CARD_SECTIONS } from 'src/modules/vendor/store-section/section-sql';
import { Sequelize } from 'sequelize-typescript';
import {
    ProductModel,
    ProductVariantModel,
    VendorModel,
    StoreModel,
    SectionModel,
    MediaModel,
    InventoryModel,
    ProductVariantAttributeValueModel,
    AttributeModel,
    AttributeValueModel,
    AddressModel,
    CityModel,
    StateModel,
} from 'src/infrastructure';
import { BaseRepository } from './base.repository';
import { NOT_REMOVED, sellingStoreIds, sellingVendorIds } from '../selling-vendor';
import { topRatedOrder } from '../rating-order';

// ---- What a product card needs, as subqueries (one query, no row fan-out) ----
const P = '"ProductModel"."id"';
const LIVE_VARIANTS = `FROM "product_variants" v WHERE v."product_id" = ${P} AND v."deleted_at" IS NULL`;
/**
 * Units that can be bought now, summed over the product's variants: stock
 * minus what checkouts have reserved (the rule InventoryReservationService
 * applies). NULL for services and digital products, which aren't limited
 * by stock.
 */
const AVAILABLE_SQL = `(CASE WHEN "ProductModel"."product_type" IN ('service', 'digital') THEN NULL ELSE (
  SELECT COALESCE(SUM(GREATEST(i."stock_quantity" - i."reserved_quantity", 0)), 0)
  FROM "product_variants" v JOIN "inventories" i ON i."variant_id" = v."id"
  WHERE v."product_id" = ${P} AND v."deleted_at" IS NULL) END)`;
const LIST_CARD_ATTRIBUTES: [any, string][] = [
    [Sequelize.literal(AVAILABLE_SQL), 'available_quantity'],
    [Sequelize.literal(`(SELECT COUNT(*) ${LIVE_VARIANTS})`), 'variant_count'],
    // The variant a card's "Add to cart" uses: the default one, else the cheapest.
    [Sequelize.literal(`(SELECT v."id" ${LIVE_VARIANTS} ORDER BY v."is_default" DESC, v."price" ASC, v."id" ASC LIMIT 1)`), 'default_variant_id'],
    [Sequelize.literal(`(SELECT m."url" FROM "media" m WHERE m."entity_type" = 'product' AND m."entity_id" = ${P}
      AND m."type" IN ('product_image', 'product_gallery') ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1)`), 'card_image'],
    // The previous price of the cheapest variant(s), for a card's sale price
    [Sequelize.literal(`(SELECT MAX(v."compare_at_price") ${LIVE_VARIANTS} AND v."price" =
      (SELECT MIN(v2."price") FROM "product_variants" v2 WHERE v2."product_id" = ${P} AND v2."deleted_at" IS NULL))`), 'card_compare_at'],
    // The next image, which a card shows on hover
    [Sequelize.literal(`(SELECT m."url" FROM "media" m WHERE m."entity_type" = 'product' AND m."entity_id" = ${P}
      AND m."type" IN ('product_image', 'product_gallery') ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1 OFFSET 1)`), 'card_image_2'],
];
import {
    MediaEntityTypeEnum,
    MediaTypeEnum,
    ProductStatusEnum,
    VariantStatusEnum,
} from 'src/shared/enums';

interface ProductFilterOptions {
    where?: any;
    sortBy?: string;
    sortOrder?: string;
    limit?: number;
    offset?: number;
    fields?: string[];
    include?: string[];
    /** With sortBy 'section': order by this section's positions. */
    sectionId?: number;
}

@Injectable()
export class ProductRepository extends BaseRepository<ProductModel> {
    constructor(
        @InjectModel(ProductModel)
        private productModel: typeof ProductModel,
        // @InjectModel(ProductVariantModel)
        // private productVariantModel: typeof ProductVariantModel,
    ) {
        super(productModel);
    }

    // likely somewhere in product.repository.ts
    async findByIdWithVariants(id: number, t?: Transaction) {
        return this.model.findByPk(id, {
            include: [
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            as: 'attribute_values',
                            include: [
                                { model: AttributeModel, as: 'attribute' },
                                { model: AttributeValueModel, as: 'attribute_value' },
                            ],
                        },
                        { model: InventoryModel, as: 'inventory' },
                    ],
                },
            ],
            transaction: t,
        });
    }

    async findWithVariantsAndInventory(id: number) {
        return this.productModel.findByPk(id, {
            include: [
                { association: 'variants', include: [{ association: 'inventory' }] },
                { association: 'featured_image' },
            ],
        });
    }

    async findForPublish(id: number, t?: Transaction) {
        return this.model.findByPk(id, {
            include: [
                {
                    association: 'variants',
                    include: [{ association: 'inventory' }],
                },
                { association: 'featured_image' },
            ],
            transaction: t,
        });
    }

    // ==================== ADVANCED PRODUCT QUERY ====================

    async findProductsWithFilters(
        options: ProductFilterOptions,
    ): Promise<{ rows: ProductModel[]; count: number }> {
        const { where, sortBy, sortOrder, limit, offset, fields, include, sectionId } =
            options;

        // Build WHERE clause
        const whereClause = this.buildWhereClause(where);

        // Build ORDER clause
        // The vendor's order within a section, then newest
        const orderClause =
            sortBy === 'section' && sectionId
                ? [
                      [literal(`(SELECT sp."sort_order" FROM "section_products" sp WHERE sp."section_id" = ${Number(sectionId)} AND sp."product_id" = "ProductModel"."id")`), 'ASC'],
                      ['id', 'ASC'],
                  ]
                : this.buildOrderClause(sortBy === 'section' ? 'created_at' : sortBy, sortOrder);

        // Build SELECT clause (field selection)
        const attributes = this.buildSelectClause(fields);

        // Build INCLUDE clause (relations)
        const includeClause = this.buildIncludeClause(include);

        const result = await this.productModel.findAndCountAll({
            where: whereClause,
            attributes,
            order: orderClause,
            limit,
            offset,
            include: includeClause,
            distinct: true,
            subQuery: false,
        });
        await this.attachCardSections(result.rows);
        return result;
    }

    /**
     * Section labels for product cards: each product's active sections that
     * show on cards, in section order, at most MAX_CARD_SECTIONS, with the
     * path of the section's page on the vendor's shop. ?store= is added only
     * when another of the business's stores has a section with that slug.
     * Set as card_sections; ProductFormat reads it.
     */
    async attachCardSections(products: ProductModel[]): Promise<void> {
        if (!products.length) return;
        const ids = products.map((p) => p.id);
        const rows = await this.productModel.sequelize!.query<{
            product_id: number; id: number; name: string; slug: string; path: string;
        }>(
            `SELECT * FROM (
               SELECT sp."product_id", s."id", s."name", s."slug",
                      '/vendor/' || v."slug" || '/sections/' || s."slug" ||
                        CASE WHEN EXISTS (
                          SELECT 1 FROM "sections" s2 JOIN "stores" st2 ON st2."id" = s2."store_id"
                           WHERE st2."vendor_id" = st."vendor_id" AND s2."slug" = s."slug" AND s2."id" <> s."id"
                             AND s2."deleted_at" IS NULL AND st2."deleted_at" IS NULL
                        ) THEN '?store=' || st."slug" ELSE '' END AS path,
                      ROW_NUMBER() OVER (PARTITION BY sp."product_id" ORDER BY s."sort_order", s."name", s."id") AS n
                 FROM "section_products" sp
                 JOIN "sections" s ON s."id" = sp."section_id"
                 JOIN "stores" st ON st."id" = s."store_id"
                 JOIN "vendors" v ON v."id" = st."vendor_id"
                WHERE sp."product_id" IN (:ids)
                  AND s."deleted_at" IS NULL AND s."is_active" = true AND s."show_on_cards" = true
                  AND v."slug" IS NOT NULL
             ) x WHERE x.n <= :max
             ORDER BY x."product_id", x.n`,
            { replacements: { ids, max: MAX_CARD_SECTIONS }, type: QueryTypes.SELECT },
        );
        const byProduct = new Map<number, { id: number; name: string; slug: string; path: string }[]>();
        for (const r of rows) {
            const list = byProduct.get(r.product_id) ?? [];
            list.push({ id: r.id, name: r.name, slug: r.slug, path: r.path });
            byProduct.set(r.product_id, list);
        }
        for (const p of products) p.setDataValue('card_sections' as any, byProduct.get(p.id) ?? []);
    }

    // ==================== WHERE CLAUSE BUILDER ====================

    private buildWhereClause(conditions: any): any {
        const where: any = {
            deletedAt: null,
            status: ProductStatusEnum.PUBLISHED,
            is_active: true,
            vendor_id: sellingVendorIds(),
            store_id: sellingStoreIds(),
            ...NOT_REMOVED,
        };

        // Search
        if (conditions.search) {
            where[Op.or] = [
                { name: { [Op.iLike]: `%${conditions.search}%` } },
                { description: { [Op.iLike]: `%${conditions.search}%` } },
                { short_description: { [Op.iLike]: `%${conditions.search}%` } },
                { meta_keywords: { [Op.iLike]: `%${conditions.search}%` } },
            ];
        }

        // Exactly these products (a customer's wishlist)
        if (conditions.ids) {
            where[Op.and] = [...(where[Op.and] ?? []), { id: { [Op.in]: conditions.ids } }];
        }

        // In a section or collection (any membership), while the section is active
        if (conditions.inSection) {
            where[Op.and] = [
                ...(where[Op.and] ?? []),
                literal(`"ProductModel"."id" IN (SELECT sp."product_id" FROM "section_products" sp JOIN "sections" s ON s."id" = sp."section_id" WHERE sp."section_id" = ${Number(conditions.inSection)} AND s."is_active" = true AND s."deleted_at" IS NULL)`),
            ];
        }

        // Category
        if (conditions.section_id) {
            where.section_id = conditions.section_id;
        }

        // Kinds of product
        if (Array.isArray(conditions.product_type) && conditions.product_type.length) {
            where.product_type = { [Op.in]: conditions.product_type };
        }

        // Vendor
        if (conditions.vendor_id) {
            where.vendor_id = { ...sellingVendorIds(), [Op.eq]: conditions.vendor_id };
        }

        // Store
        if (conditions.store_id) {
            where.store_id = sellingStoreIds(Number(conditions.store_id));
        }

        // Featured
        if (conditions.isFeatured) {
            where.is_featured = true;
        }

        // Flash Deals
        if (conditions.flashDeals) {
            // Prices live on variants: a deal is a variant priced below its compare-at price.
            where.id = {
                [Op.in]: Sequelize.literal(
                    '(SELECT "product_id" FROM "product_variants" WHERE "compare_at_price" > "price" AND "deleted_at" IS NULL)',
                ),
            };
        }

        // Best Sellers
        if (conditions.bestSellers) {
            // No additional where needed, just order by sales_count
        }

        // Most Popular
        if (conditions.mostPopular) {
            // No additional where needed, just order by views and sales
        }

        // Top Rated
        if (conditions.topRated) {
            where.total_ratings = { [Op.gte]: 1 };
        }

        // New Arrivals
        if (conditions.newArrivals) {
            where.createdAt = { [Op.gte]: conditions.newArrivals.since };
        }

        // Price Range
        if (conditions.priceRange) {
            const { min, max } = conditions.priceRange;
            if (min !== undefined && max !== undefined) {
                where.min_variant_price = { [Op.between]: [min, max] };
            } else if (min !== undefined) {
                where.min_variant_price = { [Op.gte]: min };
            } else if (max !== undefined) {
                where.min_variant_price = { [Op.lte]: max };
            }
        }

        // Min Rating
        // Only products with published reviews: an unrated product has no rating to meet.
        if (conditions.minRating) {
            where.average_rating = { [Op.gte]: conditions.minRating };
            where.total_ratings = { [Op.gte]: 1 };
        }

        // Vendors in a business category or its subcategories (validated as a positive integer)
        if (conditions.vendorCategoryId) {
            where[Op.and] = [
                ...(where[Op.and] ?? []),
                Sequelize.literal(
                    `"ProductModel"."vendor_id" IN (SELECT "id" FROM "vendors" WHERE "category_id" IN ${categoryAndChildrenSql(conditions.vendorCategoryId)})`,
                ),
            ];
        }

        // In stock: the same rule checkout applies (see AVAILABLE_SQL).
        if (conditions.inStock !== undefined) {
            where[Op.and] = [
                ...(where[Op.and] ?? []),
                Sequelize.literal(
                    conditions.inStock
                        ? `(${AVAILABLE_SQL} IS NULL OR ${AVAILABLE_SQL} > 0)`
                        : `(${AVAILABLE_SQL} = 0)`,
                ),
            ];
        }

        return where;
    }

    // ==================== ORDER CLAUSE BUILDER ====================

    private buildOrderClause(sortBy?: string, sortOrder?: string): any[] {
        const order: any[] = [];

        // Map sort field to database column
        const sortFieldMap = {
            name: 'name',
            price: 'min_variant_price',
            base_price: 'min_variant_price',
            created_at: 'created_at',
            sales_count: 'sales_count',
            views: 'views',
            rating: 'average_rating',
            total_ratings: 'total_ratings',
        };

        const field = sortFieldMap[sortBy] || 'created_at';
        const direction = sortOrder?.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

        // Special handling for certain sorts
        if (sortBy === 'mostPopular') {
            order.push(['views', 'DESC']);
            order.push(['sales_count', 'DESC']);
        } else if (sortBy === 'rating' && direction === 'DESC') {
            // Top Rated (see rating-order.ts)
            return topRatedOrder();
        } else {
            order.push([field, direction]);
        }

        // Always add secondary sorts, ending on id so equal rows keep one order
        if (sortBy !== 'created_at') {
            order.push(['created_at', 'DESC']);
        }
        order.push(['id', direction]);

        return order;
    }

    // ==================== SELECT CLAUSE BUILDER ====================

    private buildSelectClause(fields?: string[]): any {
        if (!fields || fields.length === 0) {
            // Exclude heavy fields by default; add what a product card needs.
            return {
                exclude: ['deletedAt', 'search_keywords', 'description_full'],
                include: LIST_CARD_ATTRIBUTES,
            };
        }

        // Map field names to database columns
        const fieldMap = {
            id: 'id',
            name: 'name',
            slug: 'slug',
            description: 'description',
            shortDescription: 'short_description',
            basePrice: 'min_variant_price',
            minVariantPrice: 'min_variant_price',
            maxVariantPrice: 'max_variant_price',
            productType: 'product_type',
            isActive: 'is_active',
            isFeatured: 'is_featured',
            isTaxable: 'is_taxable',
            status: 'status',
            views: 'views',
            salesCount: 'sales_count',
            totalRatings: 'total_ratings',
            averageRating: 'average_rating',
            metaTitle: 'meta_title',
            metaDescription: 'meta_description',
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        };

        // Only known fields: anything else would be an unknown column (500).
        const selected = fields.map((f) => fieldMap[f]).filter(Boolean);
        if (selected.length > 0 && !selected.includes('id')) selected.unshift('id');

        return selected.length > 0 ? selected : undefined;
    }

    // ==================== INCLUDE CLAUSE BUILDER ====================

    private buildIncludeClause(include?: string[]): any[] {
        if (!include || include.length === 0) {
            // Default includes (lightweight)
            return [
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
            ];
        }

        const includes: any[] = [];

        // Map include names to Sequelize include configurations
        const includeMap = {
            vendor: {
                model: VendorModel,
                as: 'vendor',
                attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
            },
            store: {
                model: StoreModel,
                as: 'store',
                attributes: ['id', 'name', 'description', 'slug', 'is_verified'],
            },
            section: {
                model: SectionModel,
                as: 'section',
                attributes: ['id', 'name', 'slug'],
            },
            gallery: {
                model: MediaModel,
                as: 'gallery_images',
                where: {
                    entity_type: MediaEntityTypeEnum.PRODUCT,
                    type: MediaTypeEnum.PRODUCT_IMAGE,
                },
                required: false,
                attributes: ['id', 'url', 'thumbnail_url', 'caption'],
            },
            featuredImage: {
                model: MediaModel,
                as: 'featured_image',
                where: {
                    is_primary: true,
                    entity_type: MediaEntityTypeEnum.PRODUCT,
                },
                required: false,
                attributes: ['id', 'url', 'thumbnail_url'],
            },
            variants: {
                model: ProductVariantModel,
                as: 'variants',
                required: false,
                include: [
                    {
                        model: InventoryModel,
                        attributes: [
                            'stock_quantity',
                            'reserved_quantity',
                            'stock_status',
                        ],
                    },
                    {
                        model: ProductVariantAttributeValueModel,
                        as: 'attribute_values',
                        include: [
                            { model: AttributeModel, as: 'attribute' },
                            { model: AttributeValueModel, as: 'attribute_value' },
                        ],
                    },
                    {
                        model: MediaModel,
                        as: 'gallery',
                    },
                ],
            },
        };

        // Add requested includes
        include.forEach((name) => {
            const includeConfig = includeMap[name];
            if (includeConfig) {
                includes.push(includeConfig);
            }
        });

        return includes;
    }

    // ==================== EXISTING METHODS (Updated) ====================

    async findProductDetails(
        id: number,
        options?: { include?: string[] },
    ): Promise<ProductModel | null> {
        return this.findDetail({ id }, options?.include);
    }

    async findBySlug(
        slug: string,
        options?: { include?: string[] },
    ): Promise<ProductModel | null> {
        const product = await this.findDetail({ slug }, options?.include);
        if (product) return product;
        // A slug the product had before a rename
        const id = await resolveOldSlug('product', slug);
        return id ? this.findDetail({ id }, options?.include) : null;
    }

    /**
     * One product for its details page. Without an explicit `include` it loads
     * what a shopper needs: photos in the vendor's order (primary first), the
     * variants that can be sold or are temporarily out of stock, the vendor's
     * public face, and where the store is (city and state only).
     */
    private findDetail(where: { id?: number; slug?: string }, include?: string[]): Promise<ProductModel | null> {
        if (include?.length) {
            return this.productModel.findOne({
                where: { ...where, deletedAt: null },
                include: this.buildIncludeClause(include),
            });
        }
        return this.productModel.findOne({
            where: { ...where, deletedAt: null },
            include: DETAIL_INCLUDES(),
            order: DETAIL_ORDER,
        });
    }

    async findByStore(
        storeId: number,
        vendorId: number,
    ): Promise<ProductModel[]> {
        if (!storeId || !vendorId) return [];

        return this.findAll({
            where: { store_id: storeId },
        });
    }

    async findOneByStore(
        storeId: number,
        sectionId: number,
    ): Promise<ProductModel | null> {
        return this.findOne({
            where: { id: sectionId, store_id: storeId },
        });
    }

    async findAllWithRelationships(options?: {
        where?: any;
        include?: any[];
        order?: any[];
        limit?: number;
        offset?: number;
    }): Promise<{ rows: ProductModel[]; count: number }> {
        const { where, include, order, limit, offset } = options || {};

        return this.productModel.findAndCountAll({
            where: { ...where, deletedAt: null },
            include: include || [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'slug', 'is_verified'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: order || [['created_at', 'DESC']],
            limit,
            offset,
            distinct: true,
        });
    }

    async findByIdR(id: number): Promise<ProductModel | null> {
        return this.productModel.findByPk(id, {
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'slug', 'is_verified'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
                {
                    model: MediaModel,
                    as: 'gallery_images',
                    where: { entity_type: 'product', type: MediaTypeEnum.PRODUCT_IMAGE },
                    required: false,
                },
            ],
        });
    }
    /**
     * Flash deals = published products where at least one variant has
     * `compare_at_price > price`. Ordered by the deepest discount % across
     * the product's variants.
     *
     * Returns products with their variants eagerly loaded so the caller can
     * render the "from $X (was $Y)" badge without a second query.
     */
    async findFlashDeals(limit: number = 10): Promise<ProductModel[]> {
        const products = await this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    required: true, // INNER JOIN — only products that have a discounted variant
                    where: {
                        status: VariantStatusEnum.ACTIVE,
                        price: { [Op.gt]: 0 },
                        compare_at_price: { [Op.ne]: null },
                        [Op.and]: Sequelize.where(
                            Sequelize.col('variants.compare_at_price'),
                            Op.gt,
                            Sequelize.col('variants.price'),
                        ),
                    },
                },
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [
                [
                    Sequelize.literal(
                        `(
                            SELECT MAX(
                            (v.compare_at_price - v.price) / v.compare_at_price * 100
                            )
                            FROM product_variants v
                            WHERE v.product_id = "ProductModel"."id"
                            AND v.compare_at_price IS NOT NULL
                            AND v.compare_at_price > v.price
                            AND v.deletedAt IS NULL
                        )`,
                    ),
                    'DESC',
                ],
                ['is_featured', 'DESC'],
                ['created_at', 'DESC'],
            ],
            limit,
            subQuery: false, // we intentionally want variants joined in the outer query
        });

        return products;
    }

    async findBestSellers(limit: number = 8): Promise<ProductModel[]> {
        return this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [['sales_count', 'DESC']],
            limit,
        });
    }

    async findMostPopular(limit: number = 8): Promise<ProductModel[]> {
        return this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [
                ['views', 'DESC'],
                ['sales_count', 'DESC'],
            ],
            limit,
        });
    }

    async findTopRated(limit: number = 8): Promise<ProductModel[]> {
        return this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: topRatedOrder(),
            limit,
        });
    }

    async findNewArrivals(limit: number = 8): Promise<ProductModel[]> {
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        return this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
                createdAt: { [Op.gte]: thirtyDaysAgo },
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [['createdAt', 'DESC']],
            limit,
        });
    }

    async findFeaturedProducts(limit: number = 6): Promise<ProductModel[]> {
        return this.productModel.findAll({
            where: {
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
                is_featured: true,
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [['createdAt', 'ASC']],
            limit,
        });
    }

    async findByCategory(
        categoryId: number,
        options: {
            sort?: string;
            limit?: number;
            offset?: number;
        },
    ): Promise<{ rows: ProductModel[]; count: number }> {
        const { sort, limit, offset } = options;

        let order = [];
        switch (sort) {
            case 'price_asc':
                order = [['min_variant_price', 'ASC']];
                break;
            case 'price_desc':
                order = [['min_variant_price', 'DESC']];
                break;
            case 'rating':
                order = topRatedOrder();
                break;
            case 'newest':
                order = [['createdAt', 'DESC']];
                break;
            case 'popular':
                order = [['sales_count', 'DESC']];
                break;
            default:
                order = [['createdAt', 'DESC']];
        }

        return this.productModel.findAndCountAll({
            where: {
                section_id: categoryId,
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order,
            limit,
            offset,
            distinct: true,
        });
    }

    async searchProducts(
        query: string,
        options: {
            limit?: number;
            offset?: number;
        },
    ): Promise<{ rows: ProductModel[]; count: number }> {
        const { limit, offset } = options;

        return this.productModel.findAndCountAll({
            where: {
                [Op.or]: [
                    { name: { [Op.iLike]: `%${query}%` } },
                    { description: { [Op.iLike]: `%${query}%` } },
                    { short_description: { [Op.iLike]: `%${query}%` } },
                ],
                status: ProductStatusEnum.PUBLISHED,
                is_active: true,
                vendor_id: sellingVendorIds(),
                store_id: sellingStoreIds(),
                ...NOT_REMOVED,
            },
            include: [
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                },
            ],
            order: [['sales_count', 'DESC']],
            limit,
            offset,
            distinct: true,
        });
    }

    async incrementViews(id: number): Promise<void> {
        await this.productModel.increment(['views'], { by: 1, where: { id } });
    }

    async incrementSales(id: number, quantity: number = 1): Promise<void> {
        await this.productModel.increment('sales_count', {
            by: quantity,
            where: { id },
        });
    }

    /**
     * Find product with variants optimized for quick view/preview
     */
    async findProductPreview(productId: number): Promise<ProductModel | null> {
        return this.productModel.findOne({
            where: {
                id: productId,
                is_active: true,
            },
            attributes: [
                'id',
                'name',
                'slug',
                'min_variant_price',
                'max_variant_price',
                'product_type',
            ],
            include: [
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    where: { status: 'active' },
                    required: false,
                    attributes: ['id', 'sku', 'price', 'variant_name'],
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            include: [
                                {
                                    model: AttributeModel,
                                    attributes: ['code'],
                                },
                                {
                                    model: AttributeValueModel,
                                    attributes: ['value', 'display_value'],
                                },
                            ],
                        },
                    ],
                },
                {
                    model: MediaModel,
                    as: 'featured_image',
                    attributes: ['url', 'thumbnail_url'],
                },
            ],
        });
    }

    /**
     * Get variant details with inventory for add-to-cart
     */
    async findVariantForCart(
        variantId: number,
    ): Promise<ProductVariantModel | null> {
        return ProductVariantModel.findOne({
            where: {
                id: variantId,
                status: 'active',
            },
            include: [
                {
                    model: ProductModel,
                    attributes: ['id', 'name', 'slug', 'product_type', 'is_taxable'],
                },
                {
                    model: InventoryModel,
                    attributes: [
                        'stock_quantity',
                        'reserved_quantity',
                        'stock_status',
                        'allow_backorders',
                    ],
                },
                {
                    model: ProductVariantAttributeValueModel,
                    include: [
                        {
                            model: AttributeModel,
                            attributes: ['name', 'code'],
                        },
                        {
                            model: AttributeValueModel,
                            attributes: ['value', 'display_value'],
                        },
                    ],
                },
            ],
        });
    }

    /** Counts behind the Products page cards: live (not deleted) products, taken-down ones included. */
    async summaryByVendor(vendorId: number, storeId?: number, groups: Record<string, string[]> = {}) {
        const replacements: Record<string, unknown> = { vendorId, storeId: storeId ?? null };
        const statuses = ['draft', 'pending', 'published', 'out_of_stock', 'discontinued', 'archived'];
        const statusCols = statuses.map((st) => `count(*) FILTER (WHERE "status" = '${st}')::int AS "status_${st}"`);
        const groupCols = Object.keys(groups).map((g) => {
            replacements[`group_${g}`] = groups[g];
            return `count(*) FILTER (WHERE "product_type" IN (:group_${g}))::int AS "type_${g}"`;
        });
        const [row] = await this.model.sequelize!.query<Record<string, number>>(
            `SELECT count(*)::int AS total,
                    ${[...statusCols, ...groupCols].join(',\n                    ')},
                    count(*) FILTER (WHERE "is_active" = false)::int AS hidden,
                    count(*) FILTER (WHERE "removed_at" IS NOT NULL)::int AS removed,
                    count(*) FILTER (WHERE "review_requested_at" IS NOT NULL)::int AS review_requested
               FROM "products"
              WHERE "vendor_id" = :vendorId AND "deleted_at" IS NULL
                AND (CAST(:storeId AS integer) IS NULL OR "store_id" = :storeId)`,
            { replacements, type: QueryTypes.SELECT },
        );
        return {
            total: row?.total ?? 0,
            by_status: Object.fromEntries(statuses.map((st) => [st, row?.[`status_${st}`] ?? 0])),
            by_type: Object.fromEntries(Object.keys(groups).map((g) => [g, row?.[`type_${g}`] ?? 0])),
            hidden: row?.hidden ?? 0,
            removed: row?.removed ?? 0,
            review_requested: row?.review_requested ?? 0,
        };
    }

    /** One page of a vendor's products (admin list). */
    async findByVendorId(
        vendorId: number,
        q: {
            page?: number;
            limit?: number;
            status?: string[];
            product_type?: string;
            types?: string[];
            store_id?: number;
            section_id?: number;
            is_active?: boolean;
            removed?: boolean;
            review_requested?: boolean;
            search?: string;
            sortBy?: string;
            sortOrder?: 'ASC' | 'DESC';
        } = {},
    ) {
        const page = q.page ?? 1;
        const limit = q.limit ?? 20;
        const where: any = { vendor_id: vendorId };
        if (q.status?.length) where.status = q.status;
        const types = [q.product_type, ...(q.types ?? [])].filter(Boolean) as string[];
        if (q.product_type && q.types) {
            // Both given: only types in both (none when they disagree).
            where.product_type = q.types.includes(q.product_type) ? q.product_type : [];
        } else if (types.length) {
            where.product_type = types;
        }
        if (q.store_id) where.store_id = q.store_id;
        if (q.section_id) where.section_id = q.section_id;
        if (q.is_active !== undefined) where.is_active = q.is_active;
        if (q.removed !== undefined) where.removed_at = q.removed ? { [Op.ne]: null } : null;
        if (q.review_requested !== undefined) where.review_requested_at = q.review_requested ? { [Op.ne]: null } : null;
        const search = q.search?.trim();
        if (search) {
            const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
            const like = this.model.sequelize!.escape(pattern);
            where[Op.or] = [
                { name: { [Op.iLike]: pattern } },
                {
                    id: {
                        [Op.in]: Sequelize.literal(
                            `(SELECT product_id FROM product_variants WHERE sku ILIKE ${like} AND deleted_at IS NULL)`,
                        ),
                    },
                },
            ];
        }
        const sortable = ['created_at', 'name', 'min_variant_price', 'status'];
        const sortBy = sortable.includes(q.sortBy ?? '') ? q.sortBy! : 'created_at';
        const sortOrder = q.sortOrder === 'ASC' ? 'ASC' : 'DESC';
        return this.model.findAndCountAll({
            where,
            limit,
            offset: (page - 1) * limit,
            order: [[sortBy, sortOrder], ['id', 'DESC']],
            // Variants are one-to-many: count products, not joined rows.
            distinct: true,
            include: [
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                    where: {
                        id: vendorId,
                    },
                },
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'description', 'slug', 'is_verified'],
                },
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name', 'slug'],
                },
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            as: 'attribute_values',
                            include: [
                                { model: AttributeModel, as: 'attribute' },
                                { model: AttributeValueModel, as: 'attribute_value' },
                            ],
                        },
                        { model: InventoryModel },
                    ],
                },
                // {
                //     model: MediaModel,
                //     as: 'gallery_images',
                //     where: { entity_type: MediaEntityTypeEnum.PRODUCT },
                //     required: false,
                // },
                {
                    model: MediaModel,
                    as: 'featured_image',
                    where: { is_primary: true, entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
            ],
        });
    }

    async findOneByVendorId(vendorId: number, productId: number) {
        return this.model.findOne({
            where: {
                id: productId,
                vendor_id: vendorId,
            },
            include: [
                {
                    model: VendorModel,
                    as: 'vendor',
                    attributes: ['id', 'business_name', 'total_ratings', 'is_verified'],
                    where: {
                        id: vendorId,
                    },
                },
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'description', 'slug', 'is_verified'],
                },
                {
                    model: SectionModel,
                    as: 'section',
                    attributes: ['id', 'name'],
                    required: false,
                },
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            as: 'attribute_values',
                            include: [
                                { model: AttributeModel, as: 'attribute' },
                                { model: AttributeValueModel, as: 'attribute_value' },
                            ],
                        },
                        { model: InventoryModel },
                    ],
                },
                {
                    model: MediaModel,
                    as: 'gallery_images',
                    where: { entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
                {
                    model: MediaModel,
                    as: 'featured_image',
                    where: { is_primary: true, entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
            ],
        });
    }

    async findByStoreId(storeId: number) {
        return this.model.findAndCountAll({
            where: {
                store_id: storeId,
            },
            include: [
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'description', 'slug', 'is_verified'],
                },
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            as: 'attribute_values',
                            include: [
                                { model: AttributeModel, as: 'attribute' },
                                { model: AttributeValueModel, as: 'attribute_value' },
                            ],
                        },
                    ],
                },
                { model: InventoryModel },
                {
                    model: MediaModel,
                    as: 'gallery_images',
                    where: { entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
                {
                    model: MediaModel,
                    as: 'featured_image',
                    where: { is_primary: true, entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
            ],
        });
    }

    async findOneByStoreId(storeId: number, productId: number) {
        return this.model.findOne({
            where: {
                id: productId,
                store_id: storeId,
            },
            include: [
                {
                    model: StoreModel,
                    as: 'store',
                    attributes: ['id', 'name', 'description', 'slug', 'is_verified'],
                },
                {
                    model: ProductVariantModel,
                    as: 'variants',
                    include: [
                        {
                            model: ProductVariantAttributeValueModel,
                            as: 'attribute_values',
                            include: [
                                { model: AttributeModel, as: 'attribute' },
                                { model: AttributeValueModel, as: 'attribute_value' },
                            ],
                        },
                    ],
                },
                { model: InventoryModel },
                {
                    model: MediaModel,
                    as: 'gallery_images',
                    where: { entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
                {
                    model: MediaModel,
                    as: 'featured_image',
                    where: { is_primary: true, entity_type: MediaEntityTypeEnum.PRODUCT },
                    required: false,
                },
            ],
        });
    }
}

// ==================== DETAILS PAGE ====================

const DETAIL_INCLUDES = () => [
    {
        model: VendorModel,
        as: 'vendor',
        attributes: ['id', 'business_name', 'slug', 'is_verified', 'category_id'],
        include: [{ model: MediaModel, as: 'logo', required: false, attributes: ['id', 'url', 'thumbnail_url'] }],
    },
    {
        model: StoreModel,
        as: 'store',
        attributes: ['id', 'name', 'slug', 'is_verified'],
        include: [
            {
                model: AddressModel.unscoped(),
                as: 'address',
                required: false,
                attributes: ['id'],
                include: [
                    { model: CityModel, as: 'city', required: false, attributes: ['id', 'name'] },
                    { model: StateModel, as: 'state', required: false, attributes: ['id', 'name'] },
                ],
            },
        ],
    },
    { model: SectionModel, as: 'section', attributes: ['id', 'name', 'slug'] },
    {
        model: MediaModel,
        as: 'gallery_images',
        required: false,
        where: {
            entity_type: MediaEntityTypeEnum.PRODUCT,
            type: [MediaTypeEnum.PRODUCT_IMAGE, MediaTypeEnum.PRODUCT_GALLERY],
        },
        attributes: ['id', 'url', 'thumbnail_url', 'caption', 'is_primary', 'sort_order'],
    },
    {
        model: ProductVariantModel,
        as: 'variants',
        required: false,
        // Inactive and discontinued options aren't for sale; out of stock ones
        // are still shown, as unavailable.
        where: { status: [VariantStatusEnum.ACTIVE, VariantStatusEnum.OUT_OF_STOCK] },
        include: [
            { model: InventoryModel, attributes: ['stock_quantity', 'reserved_quantity', 'stock_status'] },
            {
                model: ProductVariantAttributeValueModel,
                as: 'attribute_values',
                include: [
                    { model: AttributeModel, as: 'attribute' },
                    { model: AttributeValueModel, as: 'attribute_value' },
                ],
            },
            { model: MediaModel, as: 'gallery' },
        ],
    },
];

const DETAIL_ORDER: any[] = [
    [{ model: MediaModel, as: 'gallery_images' }, 'is_primary', 'DESC'],
    [{ model: MediaModel, as: 'gallery_images' }, 'sort_order', 'ASC'],
    [{ model: MediaModel, as: 'gallery_images' }, 'id', 'ASC'],
    [{ model: ProductVariantModel, as: 'variants' }, 'id', 'ASC'],
    [{ model: ProductVariantModel, as: 'variants' }, { model: ProductVariantAttributeValueModel, as: 'attribute_values' }, { model: AttributeModel, as: 'attribute' }, 'sort_order', 'ASC'],
    [{ model: ProductVariantModel, as: 'variants' }, { model: ProductVariantAttributeValueModel, as: 'attribute_values' }, { model: AttributeValueModel, as: 'attribute_value' }, 'sort_order', 'ASC'],
];
