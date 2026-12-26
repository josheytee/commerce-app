import { resolveOldSlug, vendorPublicPath } from 'src/modules/public-links/public-slug';
// repositories/vendor.repository.ts
import { Injectable } from '@nestjs/common';
import { categoryAndChildrenSql } from '../category-scope';
import { SELLING_STORE_STATUS, SELLING_VENDOR_STATUS } from '../selling-vendor';
import { clientVendorScope } from 'src/shared/logging/request-context';
import { InjectModel } from '@nestjs/sequelize';
import { BaseRepository } from 'src/infrastructure/database/repositories/base.repository';
import {
    AddressModel,
    CategoryModel,
    CityModel,
    MediaModel,
    SectionModel,
    StateModel,
    StoreModel,
    UserModel,
    VendorModel,
} from 'src/infrastructure';
import { Op, Sequelize } from 'sequelize';
import {
    OrderRepository,
    MediaRepository,
} from 'src/infrastructure/database/repositories';
import {
    SortOrder,
    VendorFilterDto,
    VendorListResponseDto,
    VendorSortBy,
} from '../../../modules/vendor/onboarding/dto';

/** Vendor fields anyone may see. */
export const PUBLIC_VENDOR_ATTRIBUTES = [
    'id',
    'business_name',
    'slug',
    'business_type',
    'business_description',
    'business_short_description',
    'rating_average',
    'total_ratings',
    'total_reviews',
    'delivery_options',
    'status',
    'is_verified',
    'verified_at',
    'category_id',
    'created_at',
];

/**
 * How many products a section shows on the storefront: the vendor's own,
 * published, active and not deleted — what GET /products?vendorId=&categoryId=
 * lists for a selling vendor.
 */
const PUBLISHED_IN_SECTION_SQL = `(
    SELECT COUNT(*)::int FROM "products" AS "p"
    WHERE "p"."section_id" = "stores->sections"."id"
      AND "p"."vendor_id" = "stores"."vendor_id"
      AND "p"."status" = 'published'
      AND "p"."is_active" = true
      AND "p"."deleted_at" IS NULL
)`;

@Injectable()
export class VendorRepository extends BaseRepository<VendorModel> {
    constructor(
        @InjectModel(VendorModel)
        private vendorModel: typeof VendorModel,
        private mediaRepository: MediaRepository,
        private _orderRepository: OrderRepository,
    ) {
        super(vendorModel);
    }

    // async findSingle(id: number) {
    //     const vendor = await this.vendorModel.findByPk(id);
    //     if (!vendor) {
    //         throw new Error('VendorModel not found');
    //     }

    //     // Get media
    //     const logo = await this.mediaService.getPrimary('vendor', id);
    //     const gallery = await this.mediaService.getGallery('vendor', id);
    //     const mediaStats = await this.mediaService.getStats('vendor', id);

    //     // Get reviews
    //     const reviews = await this.reviewService.findAll({
    //         entity_type: 'vendor',
    //         entity_id: id,
    //         is_approved: true,
    //         limit: 10,
    //     });

    //     // Get rating stats
    //     const ratingStats = await this.ratingService.getStats('vendor', id);

    //     return {
    //         ...vendor.toJSON(),
    //         logo,
    //         gallery,
    //         mediaStats,
    //         reviews: reviews.data,
    //         ratingStats,
    //     };
    // }

    async findVendorsWithFilters(
        filters: VendorFilterDto,
    ): Promise<VendorListResponseDto> {
        const {
            page = 1,
            limit = 10,
            search,
            status,
            categoryId,
            userId,
            isVerified,
            isFeatured,
            sortBy = VendorSortBy.CREATED_AT,
            sortOrder = SortOrder.DESC,
            minRating,
            maxRating,
            minReviews,
            startDate,
            endDate,
            hasStores,
            hasOrders,
            bestSellers,
            mostActive,
            newVendors,
            featured,
        } = filters;

        // Public listing: only vendors that are selling (verified, not
        // suspended or closed), and only public fields. A vendor's API
        // client sees only that vendor.
        const where: any = { status: SELLING_VENDOR_STATUS };
        const scope = clientVendorScope();
        if (scope !== undefined) where.id = scope;
        void status;
        void userId;

        // Category filter: the category and its subcategories
        if (categoryId) {
            where.category_id = { [Op.in]: Sequelize.literal(categoryAndChildrenSql(categoryId)) };
        }

        // Verification filter
        if (isVerified !== undefined) {
            where.is_verified = isVerified;
        }

        // (Vendors have no is_featured column: isFeatured/featured are ignored.)
        void isFeatured;

        // Search filter
        if (search) {
            const searchTerm = `%${search}%`;
            where[Op.or] = [
                { business_name: { [Op.iLike]: searchTerm } },
                { business_email: { [Op.iLike]: searchTerm } },
                { business_phone: { [Op.iLike]: searchTerm } },
                { slug: { [Op.iLike]: searchTerm } },
                { business_description: { [Op.iLike]: searchTerm } },
                { business_short_description: { [Op.iLike]: searchTerm } },
            ];
        }

        // Rating range filter
        if (minRating !== undefined || maxRating !== undefined) {
            where.rating_average = {};
            if (minRating !== undefined) {
                where.rating_average[Op.gte] = minRating;
            }
            if (maxRating !== undefined) {
                where.rating_average[Op.lte] = maxRating;
            }
        }

        // Reviews count filter; a minimum rating also needs at least one review
        const leastReviews = Math.max(minReviews ?? 0, minRating ? 1 : 0);
        if (minReviews !== undefined || leastReviews > 0) {
            where.total_reviews = { [Op.gte]: leastReviews };
        }

        // Date range filter
        if (startDate || endDate) {
            where.created_at = {};
            if (startDate) {
                where.created_at[Op.gte] = new Date(startDate);
            }
            if (endDate) {
                where.created_at[Op.lte] = new Date(endDate);
            }
        }

        // New vendors filter (last 30 days)
        if (newVendors) {
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
            where.created_at = { [Op.gte]: thirtyDaysAgo };
        }

        // Build include array
        const include: any[] = [
            {
                model: CategoryModel,
                as: 'category',
                attributes: ['id', 'name', 'slug', 'icon'],
            },
            {
                model: StoreModel,
                as: 'stores',
                required: false,
                // Open stores only: not closed by the vendor or suspended
                where: { status: SELLING_STORE_STATUS },
                attributes: ['id', 'name', 'slug', 'status', 'is_verified'],
            },
            {
                model: MediaModel,
                as: 'logo',
                required: false,
                attributes: ['id', 'url', 'thumbnail_url', 'alt_text'],
            },
            {
                model: MediaModel,
                as: 'cover_image',
                required: false,
                attributes: ['id', 'url', 'thumbnail_url', 'alt_text'],
            },
        ];

        // Special filters that require subqueries
        if (hasStores !== undefined) {
            include.push({
                model: StoreModel,
                as: 'stores',
                required: hasStores,
                where: hasStores ? { status: 'active' } : {},
                attributes: ['id'],
            });
        }

        // Calculate pagination
        const offset = (page - 1) * limit;

        // Build order by clause
        let order: any = [[sortBy, sortOrder]];

        // Special sorting for numeric fields
        if (
            sortBy === VendorSortBy.RATING_AVERAGE ||
            sortBy === VendorSortBy.TOTAL_RATINGS ||
            sortBy === VendorSortBy.TOTAL_REVIEWS
        ) {
            order = [[Sequelize.literal(`CAST(${sortBy} AS DECIMAL)`), sortOrder]];
            // Equal ratings: the one with more reviews first
            if (sortBy === VendorSortBy.RATING_AVERAGE) order.push(['total_reviews', 'DESC']);
        }

        // Best sellers filter - vendors with highest orders
        if (bestSellers) {
            const orderCounts = await this._orderRepository.findAll({
                attributes: [
                    'vendor_id',
                    [Sequelize.fn('COUNT', Sequelize.col('vendor_id')), 'order_count'],
                ],
                where: { vendor_id: { [Op.ne]: null } },
                group: ['vendor_id'],
                order: [[Sequelize.literal('order_count'), 'DESC']],
                limit: 20,
            });

            const vendorIds = orderCounts.map((o: any) => o.vendor_id);
            if (vendorIds.length > 0) {
                where.id = scope !== undefined
                    ? (vendorIds.includes(scope) ? scope : -1)
                    : { [Op.in]: vendorIds };
            } else {
                return {
                    data: [],
                    meta: {
                        total: 0,
                        page,
                        limit,
                        totalPages: 0,
                    },
                };
            }
        }

        // Most active vendors - recently updated
        if (mostActive) {
            order = [['updated_at', 'DESC']];
        }

        void featured;

        // Equal rows keep one order across pages
        order.push(['id', 'ASC']);

        // Execute main query
        const { rows, count } = await this.vendorModel.findAndCountAll({
            where,
            attributes: PUBLIC_VENDOR_ATTRIBUTES,
            include,
            order,
            offset,
            limit: parseInt(limit.toString()),
            distinct: true,
            subQuery: false,
        });

        // Additional filter: hasOrders (requires separate query)
        if (hasOrders !== undefined && rows.length > 0) {
            const vendorIds = rows.map((v) => v.id);
            const orderCounts = await this._orderRepository.findAll({
                attributes: [
                    'vendor_id',
                    [Sequelize.fn('COUNT', Sequelize.col('vendor_id')), 'order_count'],
                ],
                where: {
                    vendor_id: { [Op.in]: vendorIds },
                },
                group: ['vendor_id'],
            });

            const vendorIdsWithOrders = orderCounts.map((o: any) => o.vendor_id);
            const filteredRows = hasOrders
                ? rows.filter((v) => vendorIdsWithOrders.includes(v.id))
                : rows.filter((v) => !vendorIdsWithOrders.includes(v.id));

            const totalPages = Math.ceil(filteredRows.length / limit);
            return {
                data: filteredRows,
                meta: {
                    total: filteredRows.length,
                    page,
                    limit,
                    totalPages,
                    hasNextPage: page < totalPages,
                    hasPrevPage: page > 1,
                },
            };
        }

        const totalPages = Math.ceil(count / limit);
        return {
            data: rows,
            meta: {
                total: count,
                page,
                limit,
                totalPages,
                hasNextPage: page < totalPages,
                hasPrevPage: page > 1,
            },
        };
    }

    async findByBusinessName(name: string): Promise<VendorModel | null> {
        return this.findOne({
            where: { business_name: name },
        });
    }

    async findByUserId(userId: number): Promise<VendorModel[] | null> {
        return this.findAll({
            where: { user_id: userId },
            include: [
                {
                    model: MediaModel,
                    as: 'images',
                    where: { entity_type: 'vendor' },
                    separate: true,
                    required: false, // LEFT JOIN - get vendors even without images
                },
            ],
        });
    }

    /**
     * A vendor's public profile: selling vendors only, public fields only
     * (no owner or staff accounts, orders, tax or KYC documents).
     */
    async findPublicProfile(id: number): Promise<VendorModel | null> {
        return this.findPublic({ id: Number(id) });
    }

    /** The same public profile, looked up by the vendor's slug. */
    async findPublicProfileBySlug(slug: string): Promise<VendorModel | null> {
        const vendor = await this.findPublic({ slug });
        if (vendor) return vendor;
        // A slug the business used before: its current profile (the
        // storefront then redirects to the current address)
        const id = await resolveOldSlug('vendor', slug);
        return id ? this.findPublic({ id }) : null;
    }

    private async findPublic(by: { id: number } | { slug: string }): Promise<VendorModel | null> {
        const scope = clientVendorScope();
        if (scope !== undefined && 'id' in by && scope !== by.id) return null;
        const vendor = await this.vendorModel.findOne({
            where: { ...by, status: SELLING_VENDOR_STATUS },
            attributes: PUBLIC_VENDOR_ATTRIBUTES,
            include: [
                { model: CategoryModel, as: 'category', attributes: ['id', 'name', 'slug', 'icon'] },
                { model: MediaModel, as: 'logo', required: false, attributes: ['id', 'url', 'thumbnail_url', 'alt_text'] },
                { model: MediaModel, as: 'cover_image', required: false, attributes: ['id', 'url', 'thumbnail_url', 'alt_text'] },
                {
                    model: StoreModel,
                    as: 'stores',
                    required: false,
                    // Open stores only: not closed by the vendor or suspended
                    where: { status: SELLING_STORE_STATUS },
                    attributes: ['id', 'name', 'slug', 'description', 'status', 'is_verified'],
                    include: [
                        // Where the store is: its city and state, never the street address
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
                        // What the store sells, so a storefront can filter by it (?categoryId=)
                        {
                            model: SectionModel,
                            as: 'sections',
                            required: false,
                            where: { is_active: true },
                            attributes: [
                                'id',
                                'name',
                                'slug',
                                'parent_id',
                                'sort_order',
                                [Sequelize.literal(PUBLISHED_IN_SECTION_SQL), 'product_count'],
                            ],
                        },
                    ],
                },
            ],
            order: [
                [{ model: StoreModel, as: 'stores' }, 'id', 'ASC'],
                [{ model: StoreModel, as: 'stores' }, { model: SectionModel, as: 'sections' }, 'sort_order', 'ASC'],
                [{ model: StoreModel, as: 'stores' }, { model: SectionModel, as: 'sections' }, 'name', 'ASC'],
            ],
        });
        // A vendor-scoped client key sees only its own vendor.
        if (vendor && scope !== undefined && vendor.id !== scope) return null;
        if (vendor) vendor.setDataValue('canonical_path' as any, vendorPublicPath(vendor.slug));
        return vendor;
    }

    /**
     * The business as its own members see it: any status (a new business is
     * 'pending' until approved, and the public profile hides it), plus the
     * contact details its settings form edits. Still no owner or staff
     * accounts, orders, tax or KYC documents. Callers check membership.
     */
    async findMemberProfile(id: number): Promise<VendorModel | null> {
        return this.vendorModel.findOne({
            where: { id },
            attributes: [...PUBLIC_VENDOR_ATTRIBUTES, 'business_phone', 'business_email', 'tax_id', 'registration_number'],
            include: [
                { model: CategoryModel, as: 'category', attributes: ['id', 'name', 'slug', 'icon'] },
                { model: MediaModel, as: 'logo', required: false, attributes: ['id', 'url', 'thumbnail_url', 'alt_text'] },
                { model: MediaModel, as: 'cover_image', required: false, attributes: ['id', 'url', 'thumbnail_url', 'alt_text'] },
            ],
        });
    }

    async addVendorLogo(vendorId: number, imageUrl: string): Promise<MediaModel> {
        return this.mediaRepository.createVendorImage(vendorId, imageUrl);
    }

    async setAsDefault(
        userId: number,
        vendorId: number,
    ): Promise<VendorModel | null> {
        // Verify vendor belongs to user
        const vendor = await this.vendorModel.findOne({
            where: { id: vendorId, user_id: userId },
        });

        if (!vendor) {
            throw new Error(
                `Vendor with ID ${vendorId} not found for user ${userId}`,
            );
        }

        const transaction = await this.vendorModel.sequelize!.transaction();

        try {
            // Reset all other vendors for this user
            await this.vendorModel.update(
                { is_default: false },
                {
                    where: { user_id: userId, id: { [Op.ne]: vendorId } },
                    transaction,
                },
            );

            // Set the selected vendor as default
            await this.vendorModel.update(
                { is_default: true },
                {
                    where: { id: vendorId },
                    transaction,
                },
            );

            await transaction.commit();

            return this.findById(vendorId);
        } catch (error) {
            await transaction.rollback();
            throw error;
        }
    }

    async getDefaultVendor(userId: number): Promise<VendorModel | null> {
        return this.vendorModel.findOne({
            where: { user_id: userId, is_default: true },
        });
    }

    async getVendorsById(ids: number[]): Promise<VendorModel[] | null> {
        return this.vendorModel.findAll({
            where: { id: ids },
            include: [
                {
                    model: StoreModel,
                    as: 'stores',
                    where: { status: 'active' },
                    required: false,
                },
            ],
        });
    }
}
