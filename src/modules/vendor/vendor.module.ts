import { VendorDocumentsModule } from './documents/vendor-documents.module';
import { forwardRef, Module } from '@nestjs/common';
import { RoleModule } from '../user/role/role.module';
import { MediaModule } from './media/media.module';
import { UserVendorRoleModule } from '../user/user-vendor-role/user-vendor-role.module';
import { SequelizeModule } from '@nestjs/sequelize';
import { VendorService } from './onboarding/vendor.service';
import { VendorRepository } from '../../infrastructure/database/repositories/vendor.repository';
import { VendorMediaController } from './vendor-media.controller';
import { VendorController } from './vendor.controller';
import {
  RoleModel,
  VendorModel,
  PermissionModel,
  UserVendorRoleModel,
  MediaModel,
} from 'src/infrastructure';
import { StoreSectionModule } from './store-section/store-section.module';
import { StoreModule } from './store/store.module';
import { StorefrontDesignModule } from './storefront-design/storefront-design.module';
import { DomainsModule } from './domains/domains.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { OrderModule } from './orders/order.module';
import { DeliveryModule } from './delivery/delivery.module';
import { ProductModule } from './products/product.module';
import { MediaRepository } from 'src/infrastructure/database/repositories';

@Module({
  imports: [
    VendorDocumentsModule,
    forwardRef(() => RoleModule),
    forwardRef(() => StoreSectionModule),
    forwardRef(() => StoreModule),
    StorefrontDesignModule,
    DomainsModule,
    OnboardingModule,
    MediaModule,
    UserVendorRoleModule,
    ProductModule,
    OrderModule,
    DeliveryModule,
    SequelizeModule.forFeature([
      RoleModel,
      MediaModel,
      VendorModel,
      PermissionModel,
      UserVendorRoleModel,
    ]),
  ],
  providers: [VendorService, VendorRepository, MediaRepository],
  controllers: [VendorController, VendorMediaController],
  exports: [VendorService, VendorRepository, MediaRepository],
})
export class VendorModule { }
