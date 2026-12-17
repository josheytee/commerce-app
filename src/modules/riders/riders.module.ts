import { Module } from '@nestjs/common';
import { OrderModule } from 'src/modules/vendor/orders/order.module';
import { AdminRidersController, RiderAppController, VendorRidersController } from './rider.controllers';
import { RiderService } from './rider.service';

@Module({
  imports: [OrderModule],
  controllers: [VendorRidersController, AdminRidersController, RiderAppController],
  providers: [RiderService],
  exports: [RiderService],
})
export class RidersModule {}
