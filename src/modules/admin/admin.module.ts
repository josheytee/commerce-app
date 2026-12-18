import { Module } from '@nestjs/common';
import { MediaModule } from 'src/modules/vendor/media/media.module';
import { AdminMeController } from './admin-me.controller';
import { AdminVendorController } from './vendors/admin-vendor.controller';
import { AdminVendorService } from './vendors/admin-vendor.service';
import { AdminCategoryController } from './categories/admin-category.controller';
import { AdminCategoryService } from './categories/admin-category.service';

/** Platform operator endpoints (PLATFORM_ADMIN_USER_IDS). */
@Module({
  imports: [MediaModule],
  controllers: [AdminMeController, AdminVendorController, AdminCategoryController],
  providers: [AdminVendorService, AdminCategoryService],
})
export class AdminModule {}
