/** Why stock or reserved quantity changed. One row per change in inventory_movements. */
export enum InventoryMovementTypeEnum {
  /** Stock set when the variant was created (or the opening balance at migration). */
  INITIAL_STOCK = 'initial_stock',
  /** Vendor adjustment that adds units. */
  MANUAL_ADDITION = 'manual_addition',
  /** Vendor adjustment that removes units. */
  MANUAL_DEDUCTION = 'manual_deduction',
  /** Stock set to an exact figure: "set to" adjustments, product-form edits, removed variants. */
  STOCK_CORRECTION = 'stock_correction',
  /** A cart or checkout hold: reserved goes up. */
  ORDER_RESERVATION = 'order_reservation',
  /** A hold let go: removed from cart, hold expired, checkout failed, expired or cancelled. */
  RESERVATION_RELEASE = 'reservation_release',
  /** Payment succeeded: the hold becomes a sale and stock goes down. */
  SALE = 'sale',
  /** A paid order was cancelled before it left: its units go back into stock. */
  SALE_REVERSAL = 'sale_reversal',
  /** The vendor confirmed a returned item can be sold again. */
  CUSTOMER_RETURN = 'customer_return',
}

export enum InventoryActorTypeEnum {
  VENDOR_USER = 'vendor_user',
  CUSTOMER = 'customer',
  SYSTEM = 'system',
  PLATFORM_ADMIN = 'platform_admin',
}

/** Reasons a vendor gives for a manual stock adjustment. */
export enum StockAdjustmentReasonEnum {
  NEW_STOCK = 'new_stock',
  RETURNED = 'returned',
  DAMAGED = 'damaged',
  LOST = 'lost',
  CORRECTION = 'correction',
  OTHER = 'other',
}

export enum StockAdjustmentTypeEnum {
  INCREASE = 'increase',
  DECREASE = 'decrease',
  SET = 'set',
}
