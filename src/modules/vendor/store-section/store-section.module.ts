import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { StoreSectionService } from './store-section.service';
import { StoreSectionController } from './store-section.controller';
import { SectionModel } from 'src/infrastructure';
import { UserVendorRoleModule } from 'src/modules/user/user-vendor-role/user-vendor-role.module';
import { SectionRepository } from 'src/infrastructure/database/repositories';
import { ProductsModule } from 'src/modules/storefront/products/products.module';
import { PublicSectionsController } from './public-sections.controller';
import { PublicSectionsService } from './public-sections.service';
import { MediaModule } from 'src/modules/vendor/media/media.module';

@Module({
  imports: [
    UserVendorRoleModule,
    ProductsModule,
    MediaModule,
    SequelizeModule.forFeature([SectionModel]),
  ],
  providers: [StoreSectionService, PublicSectionsService, SectionRepository],
  controllers: [StoreSectionController, PublicSectionsController],
  exports: [StoreSectionService, SectionRepository],
})
export class StoreSectionModule {}
