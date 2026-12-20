import { Module } from '@nestjs/common';
import { MediaModule } from 'src/modules/vendor/media/media.module';
import { AdminMeController } from './admin-me.controller';
import { AdminVendorController } from './vendors/admin-vendor.controller';
import { AdminVendorService } from './vendors/admin-vendor.service';
import { AdminCategoryController } from './categories/admin-category.controller';
import { AdminCategoryService } from './categories/admin-category.service';
import { AdminStoreController } from './stores/admin-store.controller';
import { AdminStoreService } from './stores/admin-store.service';
import { AdminProductController } from './products/admin-product.controller';
import { AdminProductService } from './products/admin-product.service';
import { VendorDocumentsModule } from 'src/modules/vendor/documents/vendor-documents.module';

/** Platform operator endpoints (PLATFORM_ADMIN_USER_IDS). */
@Module({
  imports: [MediaModule, VendorDocumentsModule],
  controllers: [
    AdminMeController,
    AdminVendorController,
    AdminCategoryController,
    AdminStoreController,
    AdminProductController,
  ],
  providers: [AdminVendorService, AdminCategoryService, AdminStoreService, AdminProductService],
})
export class AdminModule {}
