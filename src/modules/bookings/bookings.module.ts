import { Global, Module } from '@nestjs/common';
import { BookingAvailabilityController, VendorBookingSettingsController } from './booking.controllers';
import { BookingService } from './booking.service';

@Global()
@Module({
  controllers: [BookingAvailabilityController, VendorBookingSettingsController],
  providers: [BookingService],
  exports: [BookingService],
})
export class BookingsModule {}
