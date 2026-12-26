import { productPublicPath } from 'src/modules/public-links/public-slug';
// src/modules/vendor/products/formats/product.format.ts
import {
    MediaModel,
    ProductModel,
    ProductVariantModel,
    SectionModel,
    StoreModel,
    VendorModel,
} from 'src/infrastructure';
import {
    ProductResponseDto,
    ProductVariantResponseDto,
    ProductMediaResponseDto,
} from './dto';

const DEFAULT_CURRENCY = 'NGN';

/** How long a product counts as new after it's published (NEW_PRODUCT_DAYS, default 14). */
export function isNewProduct(publishedAt: Date | string | null | undefined, now = Date.now()): boolean {
    if (!publishedAt) return false;
    const days = Number(process.env.NEW_PRODUCT_DAYS ?? 14);
    const at = new Date(publishedAt).getTime();
    return Number.isFinite(at) && at <= now && now - at < (Number.isFinite(days) ? days : 14) * 86_400_000;
}

export abstract class ProductFormat {
    /**
     * Whether responses may include vendor-only fields (cost price, raw
     * stock and hold counts). Off for the public storefront.
     */
    protected readonly exposeInternalFields: boolean = false;

    // ============================================================
    // PUBLIC ENTRY POINT
    // ============================================================

    protected formatProductResponse(product: ProductModel): ProductResponseDto {
        const variants = this.getVariants(product);
        const media = this.getMedia(product);

        // Pricing — sourced from variants, not the product
        const prices = variants
            .map((v) => this.toNumber(v.price))
            .filter((n): n is number => n !== undefined && n > 0);

        const minPrice =
            this.toNumber(product.min_variant_price) ??
            (prices.length ? Math.min(...prices) : 0);
        const maxPrice =
            this.toNumber(product.max_variant_price) ??
            (prices.length ? Math.max(...prices) : 0);

        // The previous price of what the shown price buys: the compare-at of
        // the variant(s) priced at the minimum. (Another variant's compare-at
        // against the cheapest price would overstate the saving.) List
        // queries don't load variants and carry it as `card_compare_at`.
        const compareAtCandidates = variants
            .filter((v) => this.toNumber(v.price) === minPrice)
            .map((v) => this.toNumber(v.compare_at_price))
            .filter((n): n is number => n !== undefined && n > 0);
        const bestCompareAt = compareAtCandidates.length
            ? Math.max(...compareAtCandidates)
            : variants.length === 0
                ? this.toNumber(product.get?.('card_compare_at'))
                : undefined;

        const hasDiscount = !!bestCompareAt && bestCompareAt > minPrice;
        const discountPercentage = hasDiscount
            ? Math.round(((bestCompareAt! - minPrice) / bestCompareAt!) * 100)
            : 0;

        // Media (list queries carry the first product image as `card_image`)
        const featuredImage =
            media.find((m) => m.is_primary)?.url ??
            media[0]?.url ??
            (product.get?.('card_image') as string | null | undefined) ??
            null;
        const galleryImages = media
            .map((m) => m.url)
            .filter((url): url is string => !!url);
        const secondaryImage =
            galleryImages.find((url) => url !== featuredImage) ??
            (product.get?.('card_image_2') as string | null | undefined) ??
            null;
        const publishedAt = product.published_at ?? null;

        // Ratings: the stored figures over published reviews (ReviewAggregatesService)
        const reviewCount = Number(product.total_ratings ?? 0) || 0;
        const averageRating = reviewCount > 0 ? this.toNumber(product.average_rating) ?? 0 : 0;


        const formattedVariants = this.formatVariants(variants, product.product_type === 'service');
        const stock = this.productStock(product, formattedVariants);

        return {
            id: product.id,
            name: product.name,
            slug: product.slug,
            // The storefront address: /product/<slug>, or /service/<slug> for services
            canonical_path: productPublicPath(product),
            description: product.description,
            short_description: product.short_description,
            specification: product.specification,

            // Pricing — variant-driven
            price: minPrice,
            // price_range: {
            //     min: minPrice,
            //     max: maxPrice,
            //     is_range: minPrice !== maxPrice,
            // },
            compare_at_price: bestCompareAt,
            formatted_price: this.formatPriceRange(minPrice, maxPrice),
            discount_percentage: discountPercentage,

            // Status
            status: product.status,
            product_type: product.product_type,
            is_featured: product.is_featured,
            is_active: product.is_active,

            // Availability, by the rule checkout enforces (stock - reserved)
            ...stock,
            // is_taxable: product.is_taxable,
            // allow_backorders: product.allow_backorders,

            // Reviews
            rating: this.roundToOneDecimal(averageRating),
            review_count: reviewCount,

            // Media
            featured_image: featuredImage,
            gallery_images: galleryImages,
            secondary_image: secondaryImage,
            published_at: publishedAt,
            is_new: isNewProduct(publishedAt),
            // published_at: product.published_at,

            // Relations
            section: this.formatSection(product.section),
            // Labels for the card: sections the vendor shows on cards (at most two, in order)
            sections: ((product as any).get?.('card_sections') ?? []) as { id: number; name: string; slug: string; path: string }[],
            store: this.formatStore(product.store),
            vendor: this.formatVendor(product.vendor),
            variants: formattedVariants,
        };
    }

    /**
     * Product-level availability. List queries compute it in SQL
     * (`available_quantity`, `default_variant_id`, `variant_count`); detail
     * queries load the variants, so it is summed from them. Services and
     * digital products aren't limited by stock: available_quantity is null.
     */
    protected productStock(
        product: ProductModel,
        variants: ProductVariantResponseDto[],
    ): Pick<ProductResponseDto, 'in_stock' | 'available_quantity' | 'default_variant_id' | 'variant_count'> {
        const raw = (key: string) => product.get?.(key) as unknown;
        const unlimited = product.product_type === 'service' || product.product_type === 'digital';

        let available: number | null;
        if (unlimited) available = null;
        else if (raw('available_quantity') !== undefined) available = this.toNumber(raw('available_quantity')) ?? 0;
        else available = variants.reduce((sum, v) => sum + (v.available_quantity ?? 0), 0);

        const sqlDefault = this.toNumber(raw('default_variant_id'));
        const defaultVariant = variants.find((v) => (v as { is_default?: boolean }).is_default) ?? variants[0];
        const variantCount = this.toNumber(raw('variant_count')) ?? variants.length;

        return {
            in_stock: available === null ? variantCount > 0 : available > 0,
            available_quantity: available,
            default_variant_id: sqlDefault ?? defaultVariant?.id ?? null,
            variant_count: variantCount,
        };
    }

    // ============================================================
    // VARIANT FORMATTER
    // ============================================================

    protected formatVariants(
        variants: ProductVariantModel[] | null | undefined,
        isService = false,
    ): ProductVariantResponseDto[] {
        if (!variants?.length) return [];

        return variants.map((variant) => {
            const price = this.toNumber(variant.price) ?? 0;
            const compareAt = this.toNumber(variant.compare_at_price);
            const cost = this.toNumber(variant.cost_price);

            const hasDiscount = !!compareAt && compareAt > price;
            const discountPercentage = hasDiscount
                ? Math.round(((compareAt! - price) / compareAt!) * 100)
                : 0;

            // Repositories load the variant's inventory as `inventory` (HasOne).
            const inventories = variant.inventory
                ? [variant.inventory]
                : ((variant as any).inventories ?? []);
            const quantity = inventories.reduce(
                (sum: number, inv: any) => sum + (this.toNumber(inv.stock_quantity) ?? 0),
                0,
            );
            const reservedQuantity = inventories.reduce(
                (sum: number, inv: any) =>
                    sum + (this.toNumber(inv.reserved_quantity) ?? 0),
                0,
            );

            const variantMedia = this.getVariantMedia(variant);
            const variantImages = variantMedia
                .map((m) => m.url)
                .filter((url): url is string => !!url);

            return {
                id: variant.id,
                product_id: variant.product_id,
                variant_name: variant.variant_name,
                sku: variant.sku,
                barcode: variant.barcode,
                mpn: variant.mpn,

                price,
                compare_at_price: compareAt,
                discount_percentage: discountPercentage,

                // Stock (aggregated from inventories)
                available_quantity: Math.max(0, quantity - reservedQuantity),
                is_in_stock: quantity - reservedQuantity > 0,
                ...(this.exposeInternalFields
                    ? {
                        cost_price: cost,
                        stock_quantity: quantity,
                        reserved_quantity: reservedQuantity,
                    }
                    : {}),

                // Shipping
                weight: this.toNumber(variant.weight),
                length: this.toNumber(variant.length),
                width: this.toNumber(variant.width),
                height: this.toNumber(variant.height),
                requires_shipping: variant.requires_shipping,
                shipping_class: variant.shipping_class,

                status: variant.status,
                is_default: variant.is_default,

                // Services: how long one booking lasts and how many people
                // can book the same start time (null for other products)
                service_duration_minutes: isService ? this.toNumber((variant as any).service_duration_minutes) ?? null : null,
                service_capacity: isService ? this.toNumber((variant as any).service_capacity) ?? null : null,

                // Attributes
                attribute_values: this.formatVariantAttributes(variant),

                // Media
                images: variantImages,
                media: this.formatMedia(variantMedia),

                created_at: (variant as any).created_at,
                updated_at: (variant as any).updated_at,
            };
        });
    }

    // ============================================================
    // HELPERS
    // ============================================================

    private getVariants(product: ProductModel): ProductVariantModel[] {
        const variants =
            product.variants ?? product.getDataValue?.('variants') ?? [];
        return Array.isArray(variants) ? variants : [];
    }

    private getMedia(product: ProductModel): MediaModel[] {
        const media =
            product.gallery_images ?? product.getDataValue?.('gallery_images') ?? [];
        return Array.isArray(media) ? media : [];
    }

    private getVariantMedia(variant: ProductVariantModel): MediaModel[] {
        const media =
            (variant as any).gallery ?? variant.getDataValue?.('gallery') ?? [];
        return Array.isArray(media) ? media : [];
    }

    private formatVariantAttributes(variant: ProductVariantModel) {
        const values = (variant as any).attribute_values ?? [];
        return values.map((v: any) => ({
            attribute_id: v.attribute_id,
            attribute_code: v.attribute?.code,
            attribute_name: v.attribute?.name,
            attribute_value_id: v.attribute_value_id,
            value: v.attribute_value?.value,
            display_value:
                v.attribute_value?.display_value ?? v.attribute_value?.value,
            color_code: v.attribute_value?.color_code,
        }));
    }

    private formatMedia(
        media: MediaModel[] | null | undefined,
    ): ProductMediaResponseDto[] {
        if (!media?.length) return [];
        return media
            .filter((m) => !!m.url)
            .map((m) => ({
                id: m.id,
                url: m.url,
                type: m.type,
                is_primary: m.is_primary,
                sort_order: (m as any).sort_order ?? 0,
            }));
    }

    private toNumber(value: unknown): number | undefined {
        if (value === null || value === undefined || value === '') return undefined;
        const num = Number(value);
        return Number.isNaN(num) ? undefined : num;
    }

    private formatCurrency(amount: number, currency: string = DEFAULT_CURRENCY): string {
        try {
            return new Intl.NumberFormat('en-NG', {
                style: 'currency',
                currency,
            }).format(amount);
        } catch {
            // Unknown currency code — fall back to plain number
            return `${amount.toFixed(2)} ${currency}`;
        }
    }

    private formatPriceRange(min: number, max: number): string {
        if (min === max) return this.formatCurrency(min);
        return `${this.formatCurrency(min)} – ${this.formatCurrency(max)}`;
    }

    private roundToOneDecimal(num: number): number {
        return Math.round(num * 10) / 10;
    }

    private formatStore(store?: StoreModel | null) {
        if (!store?.id) return null;
        // Where the store is, when loaded: city and state only
        const address = (store as any).address;
        const city = address?.city?.name ?? null;
        const state = address?.state?.name ?? null;
        return {
            id: store.id,
            name: store.name,
            slug: store.slug,
            // Ojalanta checked this store (the storefront's Verified badge)
            ...(store.is_verified !== undefined ? { verified: !!store.is_verified } : {}),
            ...(address ? { city, state } : {}),
        };
    }

    private formatSection(section?: SectionModel | null) {
        if (!section?.id) return null;
        return {
            id: section.id,
            name: section.name,
            slug: section.slug,
        };
    }

    private formatVendor(vendor?: VendorModel | null) {
        if (!vendor?.id) return null;
        // No rating: vendor ratings aren't kept up to date by anything yet
        const logo = (vendor as any).logo;
        return {
            id: vendor.id,
            name: vendor.business_name ?? 'Unknown',
            ...(vendor.slug ? { slug: vendor.slug } : {}),
            ...(logo ? { logo: logo.thumbnail_url || logo.url || null } : {}),
            // The vendor's line of business, for "from similar stores" (?vendorCategoryId=)
            ...(vendor.category_id ? { category_id: vendor.category_id } : {}),
            verified: vendor.is_verified ?? false,
        };
    }
}
