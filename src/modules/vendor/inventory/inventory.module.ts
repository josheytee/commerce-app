import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { InventoryService } from './inventory.service';
import { InventoryController } from './inventory.controller';
import {
  OrderModel,
  InventoryModel,
  VariantStoreModel,
  ProductVariantModel,
  InventoryReservationModel,
} from 'src/infrastructure';
import {
  OrderRepository,
  VariantRepository,
  InventoryRepository,
  VariantStoreRepository,
  InventoryReservationRepository,
} from 'src/infrastructure/database/repositories';
import { InventoryReservationService } from './inventory-reservation.service';
import { InventoryLedgerService } from './inventory-ledger.service';
import { VendorInventoryQueryService } from './vendor-inventory-query.service';
import { InventoryAdjustmentService } from './inventory-adjustment.service';
import { VendorInventoryController } from './vendor-inventory.controller';

@Module({
  imports: [
    SequelizeModule.forFeature([
      OrderModel,
      InventoryModel,
      VariantStoreModel,
      ProductVariantModel,
      InventoryReservationModel,
    ]),
  ],
  providers: [
    OrderRepository,
    InventoryService,
    VariantRepository,
    InventoryRepository,
    VariantStoreRepository,
    InventoryReservationService,
    InventoryReservationRepository,
    InventoryLedgerService,
    VendorInventoryQueryService,
    InventoryAdjustmentService,
  ],
  controllers: [InventoryController, VendorInventoryController],
  exports: [InventoryService, InventoryReservationService, InventoryLedgerService],
})
export class InventoryModule { }
