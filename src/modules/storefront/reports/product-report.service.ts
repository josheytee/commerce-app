import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UniqueConstraintError } from 'sequelize';
import {
  ProductModel,
  ProductReportModel,
  productCanSell,
} from 'src/infrastructure';

/** A shopper reporting a product they can see on the storefront. */
@Injectable()
export class ProductReportService {
  async report(
    productId: number,
    userId: number,
    reason: string,
    details?: string,
  ) {
    const product = await ProductModel.findByPk(productId, {
      attributes: [
        'id',
        'status',
        'is_active',
        'vendor_id',
        'store_id',
        'removed_at',
      ],
    });
    const visible =
      !!product &&
      product.status === 'published' &&
      product.is_active !== false &&
      (await productCanSell(product));
    if (!visible) throw new NotFoundException('Product not found');

    const open = await ProductReportModel.findOne({
      where: { product_id: productId, user_id: userId, status: 'open' },
    });
    if (open)
      throw new ConflictException(
        "You've already reported this product. We're looking into it.",
      );
    try {
      const report = await ProductReportModel.create({
        product_id: productId,
        user_id: userId,
        reason: reason as any,
        details: details?.trim() || null,
        status: 'open',
      } as any);
      // The reporter gets their own report back, nothing about others'
      return {
        id: report.id,
        product_id: productId,
        reason: report.reason,
        status: report.status,
        created_at: report.created_at,
      };
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new ConflictException(
          "You've already reported this product. We're looking into it.",
        );
      }
      throw error;
    }
  }
}
