import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { WishlistItemModel } from 'src/infrastructure';
import { ProductService } from '../products/products.service';

/** Most products one customer can save; keeps the list (and its queries) small. */
export const WISHLIST_LIMIT = 500;

/**
 * A customer's saved products. Saving is idempotent. Only products the
 * storefront shows can be saved, and lists leave out ones that have since
 * been unpublished or whose vendor stopped selling (they come back if
 * they're shown again).
 */
@Injectable()
export class WishlistService {
  constructor(
    @InjectModel(WishlistItemModel) private readonly items: typeof WishlistItemModel,
    private readonly products: ProductService,
  ) {}

  /** Saved product ids, newest first, that the storefront still shows. */
  async visibleIds(customerId: number): Promise<number[]> {
    const rows = await this.items.findAll({
      where: { customer_id: customerId },
      attributes: ['product_id'],
      order: [['created_at', 'DESC'], ['id', 'DESC']],
      limit: WISHLIST_LIMIT,
    });
    const ids = rows.map((r) => r.product_id);
    const visible = new Set((await this.products.getVisibleByIds(ids)).map((p) => p.id));
    return ids.filter((id) => visible.has(id));
  }

  /** One page of saved products, as product list items. */
  async list(customerId: number, page = 1, limit = 24) {
    const ids = await this.visibleIds(customerId);
    const totalPages = Math.max(1, Math.ceil(ids.length / limit));
    const items = await this.products.getVisibleByIds(ids.slice((page - 1) * limit, page * limit));
    return {
      items,
      meta: {
        currentPage: page,
        totalPages,
        totalItems: ids.length,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }

  async save(customerId: number, productId: number) {
    const [product] = await this.products.getVisibleByIds([productId]);
    if (!product) throw new NotFoundException(`Product ${productId} not found`);

    const existing = await this.items.findOne({ where: { customer_id: customerId, product_id: productId } });
    if (!existing) {
      const count = await this.items.count({ where: { customer_id: customerId } });
      if (count >= WISHLIST_LIMIT) {
        throw new BadRequestException(`Your wishlist is full (${WISHLIST_LIMIT} items). Remove something to save this.`);
      }
      // A double click racing itself hits the unique index: still saved.
      await this.items.findOrCreate({ where: { customer_id: customerId, product_id: productId } });
    }
    return { product_id: productId, saved: true };
  }

  async remove(customerId: number, productId: number) {
    await this.items.destroy({ where: { customer_id: customerId, product_id: productId } });
    return { product_id: productId, saved: false };
  }
}
