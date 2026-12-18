import { Module } from '@nestjs/common';
import { AdminMeController } from './admin-me.controller';
import { AdminVendorController } from './vendors/admin-vendor.controller';
import { AdminVendorService } from './vendors/admin-vendor.service';

/** Platform operator endpoints (PLATFORM_ADMIN_USER_IDS). */
@Module({
  controllers: [AdminMeController, AdminVendorController],
  providers: [AdminVendorService],
})
export class AdminModule {}
