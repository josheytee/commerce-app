import { Module } from '@nestjs/common';
import { OrderModule } from 'src/modules/vendor/orders/order.module';
import { VendorAppointmentsController } from './appointment.controller';
import { AppointmentService } from './appointment.service';

/** Paid bookings, after checkout (separate from BookingsModule, which the cart and checkout use). */
@Module({
  imports: [OrderModule],
  controllers: [VendorAppointmentsController],
  providers: [AppointmentService],
  exports: [AppointmentService],
})
export class AppointmentsModule {}
