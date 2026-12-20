import { Module } from '@nestjs/common';
import { CartModule } from './cart/cart.module';
import { WishlistModule } from './wishlist/wishlist.module';
import { ReportsModule } from './reports/reports.module';
import { PublicLinksModule } from '../public-links/public-links.module';
import { CategoryModule } from './categories/category.module';
import { ProductsModule } from './products/products.module';

@Module({
    imports: [CartModule, CategoryModule, ProductsModule, WishlistModule, ReportsModule, PublicLinksModule],
    controllers: [],
    providers: [],
    exports: [],
})
export class StorefrontModule { }
