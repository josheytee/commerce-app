// src/modules/inventory/inventory.service.ts
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { Transaction } from 'sequelize';

import { InventoryModel, ProductVariantModel } from 'src/infrastructure';
import {
  InventoryRepository,
  VariantRepository,
  OrderRepository,
} from 'src/infrastructure/database/repositories';
import { InventoryMovementTypeEnum, StockStatusEnum } from 'src/shared';
import {
  InventoryLedgerService,
  MovementActor,
  MovementContext,
  SYSTEM_ACTOR,
} from './inventory-ledger.service';

// ============================================================
// INVENTORY SERVICE
// ============================================================
// Source of truth: InventoryModel
//   - stock_quantity          = physically on hand at a store
//   - reserved_quantity = soft hold for pending carts/orders
//   - available_quantity = stock_quantity - reserved_quantity (computed on the model)
//   - stock_status      = derived by @BeforeSave hook on the model
//
// "Store" is the fulfillment location for now. When LocationModel is
// introduced, store_id here becomes location_id — a 1-line migration.
// ============================================================

const LOW_STOCK_MULTIPLIER = 1; // threshold factor — adjust as needed

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    @InjectModel(InventoryModel)
    private readonly inventoryModel: typeof InventoryModel,
    private readonly inventoryRepo: InventoryRepository,
    private readonly variantRepo: VariantRepository,
    private readonly orderRepo: OrderRepository,
    private readonly sequelize: Sequelize,
    private readonly ledger: InventoryLedgerService,
  ) { }

  // ============================================================
  // STOCK QUERIES
  // ============================================================

  /**
   * Stock for a variant at a specific store.
   */
  async getStock(variantId: number, storeId: number) {
    const inventory = await this.inventoryRepo.findOne({
      where: { variant_id: variantId, store_id: storeId },
      include: ['variant', 'store'],
    });

    if (!inventory) {
      return {
        stock_quantity: 0,
        reserved: 0,
        available: 0,
        status: StockStatusEnum.OUT_OF_STOCK,
        store_id: storeId,
        variant_id: variantId,
      };
    }

    return {
      stock_quantity: Number(inventory.stock_quantity),
      reserved: Number(inventory.reserved_quantity),
      available: Number(inventory.available_quantity),
      status: inventory.stock_status,
      // store_id: inventory.store_id,
      // store_name: (inventory as any).store?.name,
      variant_id: inventory.variant_id,
      low_stock_threshold: Number(inventory.low_stock_threshold),
      allow_backorders: inventory.allow_backorders,
      track_quantity: inventory.track_quantity,
    };
  }

  /**
   * Stock for a single variant across all stores.
   */
  async getVariantStockAcrossAllStores(variantId: number) {
    const rows = await this.inventoryRepo.findAll({
      where: { variant_id: variantId },
      include: ['store'],
    });

    if (!rows.length) {
      return {
        variant_id: variantId,
        total_quantity: 0,
        total_reserved: 0,
        total_available: 0,
        stores: [],
        status: StockStatusEnum.OUT_OF_STOCK,
      };
    }

    const stores = rows.map((row) => ({
      // store_id: row.store_id,
      // store_name: (row as any).store?.name,
      stock_quantity: Number(row.stock_quantity),
      reserved: Number(row.reserved_quantity),
      available: Number(row.available_quantity),
      stock_status: row.stock_status,
      allow_backorders: row.allow_backorders,
    }));

    const totalQuantity = rows.reduce((sum, r) => sum + Number(r.stock_quantity), 0);
    const totalReserved = rows.reduce(
      (sum, r) => sum + Number(r.reserved_quantity),
      0,
    );
    const totalAvailable = totalQuantity - totalReserved;
    const allowAnyBackorder = rows.some((r) => r.allow_backorders);

    return {
      variant_id: variantId,
      total_quantity: totalQuantity,
      total_reserved: totalReserved,
      total_available: totalAvailable,
      stores,
      status: this.deriveAggregateStatus(totalAvailable, allowAnyBackorder),
    };
  }

  /**
   * Stock for all variants of a product across all stores.
   * This is what `ProductService.getProductDetails` calls.
   */
  async getStockAcrossAllStores(productId: number) {
    return this.getProductStock(productId);
  }

  async getProductStock(productId: number) {
    const variants = await this.variantRepo.findAll({
      where: { product_id: productId },
      include: [
        {
          model: InventoryModel,
          as: 'inventories',
          include: ['store'],
        },
      ],
    });

    if (!variants.length) {
      return {
        product_id: productId,
        total_quantity: 0,
        total_available: 0,
        variants: [],
        status: StockStatusEnum.OUT_OF_STOCK,
        has_variants: false,
      };
    }

    const variantData = variants.map((variant) => {
      const invs = (variant as any).inventories ?? [];
      const totalQuantity = invs.reduce(
        (sum: number, i: any) => sum + Number(i.stock_quantity),
        0,
      );
      const totalReserved = invs.reduce(
        (sum: number, i: any) => sum + Number(i.reserved_quantity),
        0,
      );
      const totalAvailable = totalQuantity - totalReserved;
      const allowAnyBackorder = invs.some((i: any) => i.allow_backorders);

      return {
        variant_id: variant.id,
        variant_name: variant.variant_name,
        sku: variant.sku,
        price: Number(variant.price),
        total_quantity: totalQuantity,
        total_reserved: totalReserved,
        total_available: totalAvailable,
        status: this.deriveAggregateStatus(totalAvailable, allowAnyBackorder),
        stores: invs.map((i: any) => ({
          store_id: i.store_id,
          store_name: i.store?.name,
          stock_quantity: Number(i.stock_quantity),
          reserved: Number(i.reserved_quantity),
          available: Number(i.available_quantity),
          stock_status: i.stock_status,
        })),
      };
    });

    const totalQuantity = variantData.reduce(
      (sum, v) => sum + v.total_quantity,
      0,
    );
    const totalAvailable = variantData.reduce(
      (sum, v) => sum + v.total_available,
      0,
    );
    const allowAnyBackorder = variantData.some(
      (v) =>
        variants.find((x) => x.id === v.variant_id)?.inventory
          ?.allow_backorders,
    );

    return {
      product_id: productId,
      total_quantity: totalQuantity,
      total_available: totalAvailable,
      variants: variantData,
      status: this.deriveAggregateStatus(totalAvailable, allowAnyBackorder),
      has_variants: variants.length > 1,
    };
  }

  /**
   * Available stock for a variant at a specific store.
   */
  async getAvailableStock(variantId: number, storeId: number): Promise<number> {
    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId, store_id: storeId },
      attributes: ['stock_quantity', 'reserved_quantity'],
    });
    if (!inv) return 0;
    return Number(inv.available_quantity);
  }

  /**
   * Total available stock for a variant across all stores.
   */
  async getTotalAvailableStock(variantId: number): Promise<number> {
    const rows = await this.inventoryRepo.findAll({
      where: { variant_id: variantId },
      attributes: ['stock_quantity', 'reserved_quantity'],
    });
    return rows.reduce((sum, r) => sum + Number(r.available_quantity), 0);
  }

  /**
   * Is the variant in stock at a store, for a given stock_quantity?
   */
  async isInStock(
    variantId: number,
    storeId: number,
    stock_quantity: number = 1,
  ): Promise<boolean> {
    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId, store_id: storeId },
    });

    if (!inv) return false;

    const available = Number(inv.available_quantity);
    if (available >= stock_quantity) return true;
    return inv.allow_backorders === true;
  }

  /**
   * Pick the best store to fulfill a variant for a given stock_quantity.
   *
   * Current heuristic:
   *   1. Stores with sufficient available stock
   *   2. Prefer the primary store (if flagged)
   *   3. Prefer more available stock
   *   4. Fall back to any store that allows backorders
   *
   * When LocationModel lands, distance to the customer can be added here.
   */
  async getBestFulfillmentStore(
    variantId: number,
    stock_quantity: number,
    _customerLat?: number,
    _customerLng?: number,
  ): Promise<{ available: number } | null> {
    const rows = await this.inventoryRepo.findAll({
      where: { variant_id: variantId },
      include: ['store'],
    });

    if (!rows.length) return null;

    const candidates = rows
      .map((r) => ({
        // store_id: r.store_id,
        available: Number(r.available_quantity),
        allow_backorders: r.allow_backorders,
        // `is_primary` doesn't exist on InventoryModel today; if you add it,
        // wire it here. For now, prefer stores with sufficient stock.
      }))
      .filter((c) => c.available >= stock_quantity)
      .sort((a, b) => b.available - a.available);

    if (candidates.length) {
      return {
        // store_id: candidates[0].store_id,
        available: candidates[0].available,
      };
    }

    // No store has enough on hand; fall back to a backorder-capable one.
    const backorderStore = rows.find((r) => r.allow_backorders === true);
    if (backorderStore) {
      return {
        // store_id: backorderStore.store_id,
        available: Number(backorderStore.available_quantity),
      };
    }

    return null;
  }

  // ============================================================
  // STOCK OPERATIONS
  // ============================================================

  /**
   * Reserve stock for a variant at a store.
   *
   * Increments `reserved_quantity` and re-saves the row so the
   * `@BeforeSave` hook on InventoryModel recomputes `stock_status`.
   *
   * Must be called inside a transaction with a `LOCK.UPDATE` on the row.
   */
  async reserve(
    variantId: number,
    stock_quantity: number,
    transaction?: Transaction,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<InventoryModel> {
    if (stock_quantity <= 0)
      throw new BadRequestException('Quantity must be positive');

    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId },
      lock: transaction ? Transaction.LOCK.UPDATE : undefined,
      transaction,
    });

    if (!inv) {
      throw new BadRequestException(
        `No inventory row for variant ${variantId}`,
      );
    }

    const available = Number(inv.available_quantity);

    if (available < stock_quantity && !inv.allow_backorders) {
      throw new BadRequestException(
        `Insufficient stock. Available: ${available}, Requested: ${stock_quantity}`,
      );
    }

    const before = this.ledger.snapshot(inv);
    await inv.update(
      { reserved_quantity: Number(inv.reserved_quantity) + stock_quantity },
      { transaction },
    );
    await this.ledger.record(
      inv,
      before,
      { type: InventoryMovementTypeEnum.ORDER_RESERVATION, reason: 'cart_hold', actor },
      transaction,
    );

    return inv; // caller needs the id
  }

  /**
   * Confirm a reservation — after payment succeeds.
   *
   * Decrements `stock_quantity` and `reserved_quantity` together, so
   * `available_quantity` stays the same (the hold becomes a real deduction).
   */
  async confirm(
    variantId: number,
    stock_quantity: number,
    transaction?: Transaction,
  ): Promise<void> {
    if (stock_quantity <= 0) {
      throw new BadRequestException('Quantity must be positive');
    }

    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId },
      lock: transaction ? Transaction.LOCK.UPDATE : undefined,
      transaction,
    });

    if (!inv) {
      throw new NotFoundException(
        `No inventory row for variant ${variantId}`,
      );
    }

    if (Number(inv.reserved_quantity) < stock_quantity) {
      throw new BadRequestException(
        `Cannot confirm ${stock_quantity} units. Only ${inv.reserved_quantity} reserved.`,
      );
    }

    const newQuantity = Number(inv.stock_quantity) - stock_quantity;
    if (newQuantity < 0) {
      throw new BadRequestException(
        `Stock would go negative for variant ${variantId}`,
      );
    }

    const before = this.ledger.snapshot(inv);
    await inv.update(
      {
        stock_quantity: newQuantity,
        reserved_quantity: Number(inv.reserved_quantity) - stock_quantity,
      },
      { transaction },
    );
    await this.ledger.record(inv, before, { type: InventoryMovementTypeEnum.SALE }, transaction);
  }

  /**
   * Release a reservation — payment failed, order cancelled, or TTL expired.
   *
   * Decrements `reserved_quantity` only; `stock_quantity` is untouched.
   */
  async release(
    variantId: number,
    stock_quantity: number,
    transaction?: Transaction,
    ctx: Partial<MovementContext> = {},
  ): Promise<void> {
    if (stock_quantity <= 0) return;

    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId },
      lock: transaction ? Transaction.LOCK.UPDATE : undefined,
      transaction,
    });

    if (!inv) {
      throw new NotFoundException(
        `No inventory row for variant ${variantId} }`,
      );
    }

    const before = this.ledger.snapshot(inv);
    const reserved = Number(inv.reserved_quantity);
    if (reserved < stock_quantity) {
      // Be forgiving — sometimes a confirm already consumed the hold
      this.logger.warn(
        `Release called for ${stock_quantity} but only ${reserved} reserved for variant ${variantId}`,
      );
    }
    await inv.update(
      { reserved_quantity: Math.max(0, reserved - stock_quantity) },
      { transaction },
    );
    await this.ledger.record(
      inv,
      before,
      { reason: 'cart_hold_released', ...ctx, type: InventoryMovementTypeEnum.RESERVATION_RELEASE },
      transaction,
    );
  }

  /**
   * Bulk reserve. Runs all reservations in one transaction.
   */
  async bulkReserve(
    items: Array<{ variantId: number; storeId: number; stock_quantity: number }>,
  ): Promise<void> {
    await this.sequelize.transaction(async (t) => {
      for (const item of items) {
        await this.reserve(item.variantId, item.stock_quantity, t);
      }
    });
  }

  /**
   * Bulk confirm. Runs all confirmations in one transaction.
   */
  async bulkConfirm(
    items: Array<{ variantId: number; storeId: number; stock_quantity: number }>,
  ): Promise<void> {
    await this.sequelize.transaction(async (t) => {
      for (const item of items) {
        await this.confirm(item.variantId, item.stock_quantity, t);
      }
    });
  }

  /**
   * Add stock (restock / initial add).
   */
  async addStock(
    variantId: number,
    stock_quantity: number,
    metadata?: Record<string, any>,
    transaction?: Transaction,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<InventoryModel> {
    if (stock_quantity <= 0) {
      throw new BadRequestException('Quantity must be positive');
    }

    const run = async (t: Transaction) => {
      // findOrCreate creates the row if missing (with stock_quantity = 0)
      const [created] = await this.inventoryRepo.findOrCreateForVariant(variantId, 0, t);
      const inv = await this.inventoryRepo.findOne({
        where: { id: created.id },
        lock: t.LOCK.UPDATE,
        transaction: t,
      });
      const before = this.ledger.snapshot(inv);
      await inv.update({ stock_quantity: Number(inv.stock_quantity) + stock_quantity }, { transaction: t });
      await this.ledger.record(
        inv,
        before,
        {
          type: InventoryMovementTypeEnum.MANUAL_ADDITION,
          reason: 'new_stock',
          note: metadata?.reference ? String(metadata.reference).slice(0, 500) : null,
          actor,
        },
        t,
      );
      this.logger.log(`Added ${stock_quantity} to variant ${variantId} (new_qty=${inv.stock_quantity})`);
      return inv;
    };
    return transaction ? run(transaction) : this.sequelize.transaction(run);
  }

  /**
   * Overwrite stock level.
   */
  async setStockLevel(
    variantId: number,
    stock_quantity: number,
    transaction?: Transaction,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<InventoryModel> {
    if (stock_quantity < 0) {
      throw new BadRequestException('Quantity cannot be negative');
    }

    const run = async (t: Transaction) => {
      const [created] = await this.inventoryRepo.findOrCreateForVariant(variantId, 0, t);
      const inv = await this.inventoryRepo.findOne({
        where: { id: created.id },
        lock: t.LOCK.UPDATE,
        transaction: t,
      });
      if (stock_quantity < Number(inv.reserved_quantity)) {
        throw new BadRequestException(
          `Cannot set stock to ${stock_quantity}: ${inv.reserved_quantity} unit(s) are reserved by open orders`,
        );
      }
      const before = this.ledger.snapshot(inv);
      await inv.update({ stock_quantity }, { transaction: t });
      await this.ledger.record(
        inv,
        before,
        { type: InventoryMovementTypeEnum.STOCK_CORRECTION, reason: 'correction', actor },
        t,
      );
      return inv;
    };
    return transaction ? run(transaction) : this.sequelize.transaction(run);
  }

  // ============================================================
  // STORE MANAGEMENT
  // ============================================================

  /**
   * Stores that currently have enough stock for a variant.
   */
  async getStoresWithStock(
    variantId: number,
    stock_quantity: number = 1,
  ): Promise<any[]> {
    const rows = await this.inventoryRepo.findAll({
      where: { variant_id: variantId },
      include: ['store'],
    });

    return rows
      .filter((r) => Number(r.available_quantity) >= stock_quantity)
      .map((r) => ({
        // store_id: r.store_id,
        // store_name: (r as any).store?.name,
        stock_quantity: Number(r.stock_quantity),
        reserved_quantity: Number(r.reserved_quantity),
        available: Number(r.available_quantity),
        stock_status: r.stock_status,
        allow_backorders: r.allow_backorders,
      }));
  }

  // ============================================================
  // UTILITIES
  // ============================================================

  /**
   * Aggregate status across multiple inventory rows.
   */
  private deriveAggregateStatus(
    totalAvailable: number,
    allowBackorders: boolean,
  ): StockStatusEnum {
    if (totalAvailable > 0) return StockStatusEnum.IN_STOCK;
    if (allowBackorders) return StockStatusEnum.BACKORDER;
    return StockStatusEnum.OUT_OF_STOCK;
  }

  /**
   * Recompute stock_status for a single inventory row.
   * Normally the @BeforeSave hook handles this — exposed for manual repair.
   */
  async recomputeStockStatus(
    variantId: number,
    storeId: number,
  ): Promise<void> {
    const inv = await this.inventoryRepo.findOne({
      where: { variant_id: variantId, store_id: storeId },
    });
    if (!inv) return;

    const available = Number(inv.stock_quantity) - Number(inv.reserved_quantity);
    let status: StockStatusEnum;

    if (!inv.track_quantity) {
      status = StockStatusEnum.IN_STOCK;
    } else if (available > Number(inv.low_stock_threshold)) {
      status = StockStatusEnum.IN_STOCK;
    } else if (available > 0) {
      status = StockStatusEnum.LOW_STOCK;
    } else if (inv.allow_backorders) {
      status = StockStatusEnum.BACKORDER;
    } else {
      status = StockStatusEnum.OUT_OF_STOCK;
    }

    if (inv.stock_status !== status) {
      await inv.update({ stock_status: status });
    }
  }

  // ============================================================
  // CRUD
  // ============================================================

  async create(
    data: Partial<InventoryModel>,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<InventoryModel> {
    return this.sequelize.transaction(async (t) => {
      const row = await this.inventoryModel.create(data as any, { transaction: t });
      await this.ledger.record(
        row,
        { stock: 0, reserved: 0 },
        { type: InventoryMovementTypeEnum.INITIAL_STOCK, actor },
        t,
      );
      return row;
    });
  }

  async findAll(): Promise<InventoryModel[]> {
    return this.inventoryModel.findAll({ include: ['variant'] });
  }

  async findOne(id: number): Promise<InventoryModel> {
    const row = await this.inventoryModel.findByPk(id, {
      include: ['variant'],
    });
    if (!row) throw new NotFoundException('Inventory not found');
    return row;
  }

  async update(
    id: number,
    data: Partial<InventoryModel>,
    actor: MovementActor = SYSTEM_ACTOR,
  ): Promise<InventoryModel> {
    return this.sequelize.transaction(async (t) => {
      const row = await this.inventoryModel.findByPk(id, { lock: t.LOCK.UPDATE, transaction: t });
      if (!row) throw new NotFoundException('Inventory not found');
      const stock = data.stock_quantity ?? Number(row.stock_quantity);
      const reserved = data.reserved_quantity ?? Number(row.reserved_quantity);
      if (stock < 0 || reserved < 0 || reserved > stock) {
        throw new BadRequestException('Stock and reserved must be 0 or more, and reserved no more than stock');
      }
      const before = this.ledger.snapshot(row);
      await row.update(data, { transaction: t });
      await this.ledger.record(
        row,
        before,
        { type: InventoryMovementTypeEnum.STOCK_CORRECTION, reason: 'admin_update', actor },
        t,
      );
      return row;
    });
  }

  async remove(id: number): Promise<void> {
    const row = await this.findOne(id);
    await row.destroy();
  }

  // ============================================================
  // REPOSITORY ACCESS
  // ============================================================

  getRepository(): InventoryRepository {
    return this.inventoryRepo;
  }
}
