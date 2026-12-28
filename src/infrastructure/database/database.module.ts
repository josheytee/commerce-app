import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SequelizeModule, SequelizeModuleOptions } from '@nestjs/sequelize';
import { InventoryModel } from 'src/infrastructure/database/models/inventory.model';

import { SectionModel } from 'src/infrastructure/database/models/section.model';
import { CityModel } from 'src/infrastructure/database/models/city.model';
import { StateModel } from 'src/infrastructure/database/models/state.model';
import { CountryModel } from 'src/infrastructure/database/models/country.model';
import { AddressModel } from 'src/infrastructure/database/models/address.model';
import { CartModel } from 'src/infrastructure/database/models/cart.model';
import { AttributeModel } from 'src/infrastructure/database/models/attribute.model';
import { RatingModel } from 'src/infrastructure/database/models/rating.model';
import { ReviewModel } from 'src/infrastructure/database/models/review.model';
import { MediaModel } from 'src/infrastructure/database/models/media.model';
import { RoleModel } from 'src/infrastructure/database/models/role.model';
import { UserModel } from 'src/infrastructure/database/models/user.model';
import { PermissionModel } from 'src/infrastructure/database/models/permission.model';
import { SessionModel } from 'src/infrastructure/database/models/session.model';
import { PasswordResetModel } from 'src/infrastructure/database/models/password-reset.model';
import { TwoFactorAuthModel } from 'src/infrastructure/database/models/two-factor-auth.model';
import { AuditLogModel } from 'src/infrastructure/database/models/audit-log.model';
import { CategoryModel } from 'src/infrastructure/database/models/category.model';
import { StoreModel } from 'src/infrastructure/database/models/store.model';
import { StoreCustomer } from 'src/infrastructure/database/models/store-customer.model';
import { CustomerModel } from 'src/infrastructure/database/models/customer.model';
import { VendorModel } from 'src/infrastructure/database/models/vendor.model';
import { ProductModel } from 'src/infrastructure/database/models/product.model';
import { UserStoreRoleModel } from 'src/infrastructure/database/models/user-store-role.model';
import { UserVendorRoleModel } from 'src/infrastructure/database/models/user-vendor-role.model';
import { UserVendorRolePermissionModel } from 'src/infrastructure/database/models/user-vendor-role-permission.model';
import {
    AttributeValueModel,
    CartItemModel,
    DiscountModel,
    OrderItemModel,
    OrderModel,
    ProductAttributeValueModel,
    ProductVariantAttributeValueModel,
    ProductVariantModel,
    SearchDocumentModel,
    TagModel,
    CheckoutSessionModel,
    ShipmentModel,
    ShipmentEventModel,
    OrderStatusHistoryModel,
    DigitalDeliveryModel,
    InventoryReservationModel,
    InventoryMovementModel,
    ServiceBookingModel,
    RefundModel,
    PaymentEventModel,
    VariantStoreModel,
    ApiClientModel,
    VendorLedgerEntryModel,
    VendorPayoutAccountModel,
    PlatformSettingModel,
    VendorPayoutModel,
    NotificationModel,
    RiderModel,
    StoreHoursModel,
    StoreClosureModel,
    WishlistItemModel,
    SectionProductModel,
    StorefrontDesignModel,
    StorefrontDesignVersionModel,
    VendorDomainModel,
    VendorDomainEventModel,
    ProductReportModel,
    SlugRedirectModel,
    LinkEventModel,
    DigitalFileModel,
    DigitalDownloadLinkModel,
    VendorDocumentModel,
} from './models';

const sqlLogger = new Logger('SQL');
const flag = (v: unknown) => v === true || v === 'true';

/**
 * Connection settings come only from the (validated) environment:
 * DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME, like the migration config
 * (config.js). DATABASE_URL is deliberately not read: a stray one must
 * not point the app, or the tests, at another database.
 * DB_SSL=true for hosted Postgres; DB_LOG_SQL=true logs every query.
 */
export function databaseOptions(config: ConfigService): SequelizeModuleOptions {
    return {
        dialect: 'postgres',
        host: config.get<string>('DB_HOST'),
        port: Number(config.get('DB_PORT')),
        username: config.get<string>('DB_USER'),
        password: config.get<string>('DB_PASSWORD'),
        database: config.get<string>('DB_NAME'),
        dialectOptions: flag(config.get('DB_SSL'))
            ? { ssl: { require: true, rejectUnauthorized: false } }
            : undefined,
        pool: { max: Number(config.get('DB_POOL_MAX') ?? 10) },
        logging: flag(config.get('DB_LOG_SQL')) ? (sql: string) => sqlLogger.debug(sql) : false,
        autoLoadModels: false,
        synchronize: false,
        models: [
            CityModel,
            StateModel,
            CountryModel,
            AddressModel,
            UserModel,
            RoleModel,
            PermissionModel,
            SessionModel,
            PasswordResetModel,
            TwoFactorAuthModel,
            AuditLogModel,
            CategoryModel,
            StoreModel,
            StoreCustomer,
            CustomerModel,
            SectionModel,
            VendorModel,
            InventoryModel,
            MediaModel,
            ReviewModel,
            RatingModel,
            ProductVariantModel,
            ProductModel,
            DiscountModel,
            TagModel,
            OrderModel,
            CartModel,
            CartItemModel,
            AttributeModel,
            AttributeValueModel,
            ProductAttributeValueModel,
            ProductVariantAttributeValueModel,
            OrderItemModel,
            UserStoreRoleModel,
            UserVendorRoleModel,
            UserVendorRolePermissionModel,
            SearchDocumentModel,
            CheckoutSessionModel,
            ShipmentModel,
            ShipmentEventModel,
            OrderStatusHistoryModel,
            DigitalDeliveryModel,
            InventoryReservationModel,
            InventoryMovementModel,
            ServiceBookingModel,
            RefundModel,
            PaymentEventModel,
            VariantStoreModel,
            ApiClientModel,
            VendorLedgerEntryModel,
            VendorPayoutAccountModel,
            PlatformSettingModel,
            VendorPayoutModel,
            NotificationModel,
            RiderModel,
            StoreHoursModel,
            StoreClosureModel,
            WishlistItemModel,
            SectionProductModel,
            StorefrontDesignModel,
            StorefrontDesignVersionModel,
            VendorDomainModel,
            VendorDomainEventModel,
            ProductReportModel,
            SlugRedirectModel,
            LinkEventModel,
            DigitalFileModel,
            DigitalDownloadLinkModel,
            VendorDocumentModel,
        ],
    };
}

@Module({
    imports: [
        SequelizeModule.forRootAsync({
            inject: [ConfigService],
            useFactory: databaseOptions,
        }),
    ],
})
export class DatabaseModule { }
