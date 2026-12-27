import { Module } from '@nestjs/common';
import { UserVendorRoleModule } from 'src/modules/user/user-vendor-role/user-vendor-role.module';
import { MediaModule } from 'src/modules/vendor/media/media.module';
import { PublicDesignController } from './public-design.controller';
import { StorefrontDesignController } from './storefront-design.controller';
import { StorefrontDesignService } from './storefront-design.service';

@Module({
  imports: [UserVendorRoleModule, MediaModule],
  providers: [StorefrontDesignService],
  controllers: [StorefrontDesignController, PublicDesignController],
  exports: [StorefrontDesignService],
})
export class StorefrontDesignModule {}
