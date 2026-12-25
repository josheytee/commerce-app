import { Op, Transaction } from 'sequelize';
import {
  CartItemModel,
  CartModel,
  InventoryReservationModel,
  ProductVariantModel,
  ServiceBookingModel,
} from 'src/infrastructure';
import {
  BookingStatusEnum,
  CartStatusEnum,
  InventoryReservationStatusEnum,
} from 'src/shared';

/**
 * Take variants a shop is removing out of every open cart, so no customer is
 * left with a line that can never be checked out.
 *
 * Held stock is only marked released here: the caller zeroes the removed
 * variants' stock and reserved counts (zeroOutStock), which records the one
 * stock movement. Held times for a removed service are cancelled.
 *
 * Returns how many cart lines were removed.
 */
export async function removeVariantsFromCarts(
  variantIds: number[],
  t: Transaction,
): Promise<number> {
  if (!variantIds.length) return 0;

  const items = await CartItemModel.findAll({
    where: { variant_id: { [Op.in]: variantIds } },
    include: [
      {
        model: CartModel,
        as: 'cart',
        required: true,
        attributes: ['id'],
        where: { status: CartStatusEnum.ACTIVE },
      },
    ],
    attributes: ['id', 'service_booking_id'],
    transaction: t,
  });
  if (!items.length) return 0;

  const itemIds = items.map((i) => i.id);
  await InventoryReservationModel.update(
    { status: InventoryReservationStatusEnum.RELEASED, cart_item_id: null } as any,
    {
      where: { cart_item_id: itemIds, status: InventoryReservationStatusEnum.HELD },
      transaction: t,
    },
  );
  // Reservations already committed or released only lose their link to the line
  await InventoryReservationModel.update(
    { cart_item_id: null } as any,
    { where: { cart_item_id: itemIds }, transaction: t },
  );

  const bookingIds = items.map((i) => i.service_booking_id).filter(Boolean);
  if (bookingIds.length) {
    await ServiceBookingModel.update(
      {
        status: BookingStatusEnum.CANCELLED,
        cancelled_at: new Date(),
        cancel_reason: 'Service removed by the shop',
      } as any,
      { where: { id: bookingIds, status: BookingStatusEnum.HELD }, transaction: t },
    );
  }

  await CartItemModel.destroy({ where: { id: itemIds }, transaction: t });
  return itemIds.length;
}

/**
 * Lines in a cart whose variant the shop has already removed: carts filled
 * before removing a variant also cleared it from carts still hold some. The
 * cart page can't show them (there is no variant to show) and checkout
 * refuses them, so the customer could neither see nor remove them. Removes
 * them the same way; returns how many lines went.
 */
export async function dropRemovedVariantLines(cartId: number, t: Transaction): Promise<number> {
  const lines = await CartItemModel.findAll({
    where: { cart_id: cartId },
    attributes: ['id', 'variant_id'],
    include: [
      {
        model: ProductVariantModel,
        as: 'variant',
        required: false,
        paranoid: false,
        attributes: ['id', 'deleted_at'],
      },
    ],
    transaction: t,
  });
  const gone = lines.filter((l) => !l.variant || l.variant.deleted_at).map((l) => l.variant_id);
  return removeVariantsFromCarts([...new Set(gone)], t);
}
