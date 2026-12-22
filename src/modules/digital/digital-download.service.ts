import {
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { Op } from 'sequelize';
import {
  CheckoutSessionModel,
  DigitalDeliveryModel,
  DigitalDownloadLinkModel,
  DigitalFileModel,
  OrderItemModel,
  OrderModel,
} from 'src/infrastructure';
import {
  FulfillmentTypeEnum,
  OrderStatusEnum,
  PaymentStatusEnum,
} from 'src/shared';
import { clientVendorScope } from 'src/shared/logging/request-context';
import { orderItemName } from 'src/modules/vendor/orders/order-item-name';
import { DigitalFileService, fileView } from './digital-file.service';

/** How long a download link works once made. */
const LINK_TTL_MS = 10 * 60 * 1000;

/** Paid orders whose downloads are open. Cancelled or refunded ones lose them. */
const DOWNLOADABLE = new Set<string>([
  OrderStatusEnum.CONFIRMED,
  OrderStatusEnum.PROCESSING,
  OrderStatusEnum.READY_FOR_PICKUP,
  OrderStatusEnum.OUT_FOR_DELIVERY,
  OrderStatusEnum.DELIVERED,
  OrderStatusEnum.COMPLETED,
  OrderStatusEnum.PARTIALLY_REFUNDED,
]);

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

export interface DownloadFile {
  file: DigitalFileModel;
  body: Buffer;
}

/**
 * Buyers download what they paid for, as often as they like, from their
 * order (signed in). Each Download click makes a link that works for ten
 * minutes, so the browser can fetch the file without the sign-in token, and
 * a link copied elsewhere soon stops working.
 */
@Injectable()
export class DigitalDownloadService {
  constructor(private readonly files: DigitalFileService) {}

  /** The order's digital items and their files. Empty for orders with none. */
  async forOrder(customerId: number, orderId: number) {
    const order = await this.order(customerId, orderId);
    const items = (order.items ?? []).filter(
      (i) => i.fulfillment_type === FulfillmentTypeEnum.DIGITAL,
    );
    const open = DOWNLOADABLE.has(order.status);
    const files = items.length
      ? await DigitalFileModel.findAll({
          where: { variant_id: items.map((i) => i.variant_id) },
          order: [['id', 'ASC']],
        })
      : [];
    const deliveries = items.length
      ? await DigitalDeliveryModel.findAll({
          where: { order_item_id: items.map((i) => i.id) },
        })
      : [];
    return {
      available: open && items.length > 0,
      reason:
        items.length === 0 || open ? null : unavailableReason(order.status),
      items: items.map((item) => {
        const delivery = deliveries.find((d) => d.order_item_id === item.id);
        return {
          order_item_id: item.id,
          name: orderItemName(item.product_variant_snapshot),
          download_count: delivery?.download_count ?? 0,
          last_downloaded_at: delivery?.last_downloaded_at ?? null,
          files: open
            ? files
                .filter((f) => f.variant_id === item.variant_id)
                .map(fileView)
            : [],
        };
      }),
    };
  }

  /** A ten-minute link to one file of the order. */
  async createLink(customerId: number, orderId: number, fileId: number) {
    const order = await this.order(customerId, orderId);
    if (!DOWNLOADABLE.has(order.status)) {
      throw new ForbiddenException(unavailableReason(order.status));
    }
    const file = await DigitalFileModel.findByPk(fileId);
    const item = (order.items ?? []).find(
      (i) =>
        i.fulfillment_type === FulfillmentTypeEnum.DIGITAL &&
        i.variant_id === file?.variant_id,
    );
    if (!file || !item)
      throw new NotFoundException('This order has no such file');

    // Orders paid before downloads existed may have no delivery record yet
    const [delivery] = await DigitalDeliveryModel.findOrCreate({
      where: { order_item_id: item.id },
      defaults: { order_item_id: item.id, variant_id: item.variant_id } as any,
    });

    // Old links are no use to anyone; clear them out as new ones are made
    await DigitalDownloadLinkModel.destroy({
      where: { expires_at: { [Op.lt]: new Date(Date.now() - 24 * 3600_000) } },
    });

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + LINK_TTL_MS);
    await DigitalDownloadLinkModel.create({
      token_hash: hashToken(token),
      delivery_id: delivery.id,
      file_id: file.id,
      customer_id: customerId,
      expires_at: expiresAt,
    } as any);
    return {
      // Relative to the API's origin
      path: `/api/v1/downloads/${token}`,
      file_name: file.file_name,
      expires_at: expiresAt,
    };
  }

  /** The file behind a link, counted as a download. */
  async download(token: string): Promise<DownloadFile> {
    if (!/^[\w-]{20,100}$/.test(token))
      throw new NotFoundException('This download link is not valid');
    const link = await DigitalDownloadLinkModel.findOne({
      where: { token_hash: hashToken(token) },
      include: [
        { model: DigitalFileModel, as: 'file' },
        {
          model: DigitalDeliveryModel,
          as: 'delivery',
          include: [
            {
              model: OrderItemModel,
              as: 'order_item',
              include: [{ model: OrderModel, as: 'order' }],
            },
          ],
        },
      ],
    });
    if (!link?.file || !link.delivery)
      throw new NotFoundException('This download link is not valid');
    if (link.expires_at.getTime() < Date.now()) {
      throw new GoneException(
        'This download link has expired. Download again from your order.',
      );
    }
    // The order may have been cancelled or refunded since the link was made
    const status = (link.delivery as any).order_item?.order?.status;
    if (!DOWNLOADABLE.has(status))
      throw new ForbiddenException(unavailableReason(status));

    const body = await this.files.storage.get(link.file.storage_key);
    await link.delivery.update({
      download_count: (link.delivery.download_count ?? 0) + 1,
      last_downloaded_at: new Date(),
      status: 'delivered',
    } as any);
    return { file: link.file, body };
  }

  private async order(
    customerId: number,
    orderId: number,
  ): Promise<OrderModel> {
    const order = await OrderModel.findOne({
      where: { id: orderId },
      include: [
        {
          model: CheckoutSessionModel,
          as: 'checkout_session',
          required: true,
          where: { customer_id: customerId },
          attributes: ['id', 'payment_status'],
        },
        { model: OrderItemModel, as: 'items' },
      ],
    });
    // Through a vendor's API client, other vendors' orders don't exist.
    const scope = clientVendorScope();
    if (!order || (scope !== undefined && order.vendor_id !== scope)) {
      throw new NotFoundException('Order not found');
    }
    if (
      order.checkout_session?.payment_status !== PaymentStatusEnum.PAID &&
      DOWNLOADABLE.has(order.status)
    ) {
      // Should not happen: paid statuses come with a paid checkout
      throw new ForbiddenException('This order is not paid');
    }
    return order;
  }
}

function unavailableReason(status: string): string {
  switch (status) {
    case OrderStatusEnum.PENDING_PAYMENT:
      return 'Downloads open once your payment is confirmed.';
    case OrderStatusEnum.PAYMENT_FAILED:
      return 'This order was not paid.';
    case OrderStatusEnum.REFUNDED:
      return 'This order was refunded, so its downloads are closed.';
    default:
      return 'This order was cancelled, so its downloads are closed.';
  }
}
