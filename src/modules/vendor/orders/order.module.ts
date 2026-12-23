import { forwardRef, Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { OrderService } from './order.service';
import { PaymentModule } from 'src/infrastructure/payment/payment.module';
import { CustomerModule } from 'src/modules/user/customer/customer.module';
import {
  OrderModel,
  OrderItemModel,
  ProductVariantModel,
  FulfillmentModel,
  FulfillmentItemModel,
  VendorModel,
  MediaModel,
  VariantStoreModel,
  StoreModel,
  CheckoutSessionModel,
  CartModel,
  CartItemModel,
  InventoryModel,
  InventoryReservationModel,
  ServiceBookingModel,
  ShipmentModel,
  ShipmentEventModel,
  OrderStatusHistoryModel,
  DigitalDeliveryModel,
  CustomerModel,
  AddressModel,
} from 'src/infrastructure';
import {
  VariantRepository,
  OrderRepository,
  OrderItemRepository,
  FulfillmentRepository,
  MediaRepository,
  VariantStoreRepository,
  StoreRepository,
  VendorRepository,
  CheckoutSessionRepository,
  CartRepository,
  InventoryRepository,
  InventoryReservationRepository,
  ServiceBookingRepository,
  ShipmentRepository,
  ShipmentEventRepository,
  OrderStatusHistoryRepository,
  DigitalDeliveryRepository,
  AddressRepository,
} from 'src/infrastructure/database/repositories';
import { InventoryModule } from '../inventory/inventory.module';
import { CustomerOrderController, VendorOrderController } from './controllers';
import { CheckoutPaymentService } from './payments/checkout-payment.service';
import { PaymentsController } from './payments/payments.controller';
import { CheckoutExpiryService } from './payments/checkout-expiry.service';
import { RefundService } from './refunds/refund.service';
import { AdminRefundsController } from './refunds/admin-refunds.controller';
import { AdminOrdersController } from './admin-orders.controller';
import { AdminPaymentsController } from './payments/admin-payments.controller';
import { DeliveryConfirmService } from './delivery-confirm.service';
import { VendorSalesService } from './vendor-sales.service';
import { VendorOrderQueryService } from './vendor-order-query.service';
import { CartModule } from 'src/modules/storefront/cart/cart.module';
import { AddressService } from 'src/modules/user/addresses/address.service';
import { UserVendorRoleModule } from 'src/modules/user/user-vendor-role/user-vendor-role.module';

@Module({
  imports: [
    forwardRef(() => CartModule),
    forwardRef(() => InventoryModule),
    PaymentModule,
    forwardRef(() => CustomerModule),
    UserVendorRoleModule,
    SequelizeModule.forFeature([
      StoreModel,
      CartModel,
      MediaModel,
      OrderModel,
      AddressModel,
      VendorModel,
      CartItemModel,
      ShipmentModel,
      CustomerModel,
      InventoryModel,
      OrderItemModel,
      FulfillmentModel,
      VariantStoreModel,
      ShipmentEventModel,
      ServiceBookingModel,
      ProductVariantModel,
      CheckoutSessionModel,
      FulfillmentItemModel,
      DigitalDeliveryModel,
      OrderStatusHistoryModel,
      InventoryReservationModel,
    ]),
  ],
  providers: [
    OrderService,
    RefundService,
    DeliveryConfirmService,
    VendorSalesService,
    VendorOrderQueryService,
    CheckoutPaymentService,
    CheckoutExpiryService,
    AddressService,
    CartRepository,
    OrderRepository,
    MediaRepository,
    StoreRepository,
    VendorRepository,
    VariantRepository,
    AddressRepository,
    ShipmentRepository,
    InventoryRepository,
    OrderItemRepository,
    FulfillmentRepository,
    VariantStoreRepository,
    ShipmentEventRepository,
    ServiceBookingRepository,
    CheckoutSessionRepository,
    DigitalDeliveryRepository,
    OrderStatusHistoryRepository,
    InventoryReservationRepository,
  ],
  controllers: [VendorOrderController, CustomerOrderController, PaymentsController, AdminRefundsController, AdminOrdersController, AdminPaymentsController],
  exports: [OrderService, OrderItemRepository, OrderRepository],
})
export class OrderModule { }
