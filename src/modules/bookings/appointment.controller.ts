import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { HandoverCodeDto } from 'src/modules/vendor/orders/dto/ship-order.dto';
import { AppointmentService } from './appointment.service';
import { BookingFilterQueryDto, BookingListQueryDto } from './booking.dto';

/** A vendor's appointments: who is coming, check-in, done, no-show. */
@ApiTags('Vendor - Bookings')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/bookings')
export class VendorAppointmentsController {
  constructor(private readonly appointments: AppointmentService) {}

  @Get()
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Paid bookings, one page',
    description: 'Filtered by booking date (Lagos days; default today onwards), status, store, service and search. Soonest first.',
  })
  list(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: BookingListQueryDto) {
    return this.appointments.list(vendorId, q);
  }

  @Get('summary')
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Booking counts for the Bookings page cards',
    description:
      'total and by_status follow the filters, dates included (default today onwards). ' +
      'today (bookings today, not cancelled) and upcoming (confirmed, today or later) ignore the dates.',
  })
  summary(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: BookingFilterQueryDto) {
    return this.appointments.summary(vendorId, q);
  }

  @Get(':bookingId')
  @Permissions('order:view')
  get(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('bookingId', ParseIntPipe) bookingId: number) {
    return this.appointments.get(vendorId, bookingId);
  }

  @Post(':bookingId/check-in')
  @Permissions('order:update')
  @ApiOperation({ summary: "Check the customer in with the code from their booking email (on the day)" })
  checkIn(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('bookingId', ParseIntPipe) bookingId: number,
    @Body() dto: HandoverCodeDto,
    @Req() req: any,
  ) {
    return this.appointments.checkIn(vendorId, bookingId, dto.code, req.user.id);
  }

  @Post(':bookingId/complete')
  @Permissions('order:update')
  @ApiOperation({ summary: 'The service is done (after check-in); the order completes' })
  complete(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('bookingId', ParseIntPipe) bookingId: number, @Req() req: any) {
    return this.appointments.complete(vendorId, bookingId, req.user.id);
  }

  @Post(':bookingId/no-show')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Nobody came: after the booked time, the order completes without a refund' })
  noShow(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('bookingId', ParseIntPipe) bookingId: number, @Req() req: any) {
    return this.appointments.noShow(vendorId, bookingId, req.user.id);
  }
}
