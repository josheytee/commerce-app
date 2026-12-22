import { Body, Controller, Delete, Get, NotFoundException, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { StoreModel } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { clientVendorScope } from 'src/shared/logging/request-context';
import { SELLING_STORE_STATUS, vendorCanSell } from 'src/infrastructure/database/selling-vendor';
import { BookingSettingsDto, ClosureDto, ServiceSettingsDto, SetHoursDto, SlotsQueryDto } from './booking.dto';
import { BookingService } from './booking.service';

/** Public: when a store's services can be booked. */
@ApiTags('Storefront - Bookings')
@Controller('stores/:storeId')
export class BookingAvailabilityController {
  constructor(private readonly bookings: BookingService) {}

  @Get('hours')
  @ApiOperation({ summary: "A store's booking hours and upcoming closures (Lagos time)" })
  async hours(@Param('storeId', ParseIntPipe) storeId: number) {
    await assertBookableStore(storeId);
    return this.bookings.hours(storeId);
  }

  @Get('services/:variantId/slots')
  @ApiOperation({
    summary: 'Free times for a service on a day',
    description: 'Add one to the cart with booking_date and start_time; it is held for BOOKING_HOLD_MINUTES.',
  })
  async slots(
    @Param('storeId', ParseIntPipe) storeId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Query() q: SlotsQueryDto,
  ) {
    await assertBookableStore(storeId);
    return this.bookings.slots(storeId, variantId, q.date);
  }
}

/** A store's opening hours, closures and cancellation cutoff. */
@ApiTags('Vendor - Bookings')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId')
export class VendorBookingSettingsController {
  constructor(private readonly bookings: BookingService) {}

  @Get('stores/:storeId/hours')
  hours(@Param('storeId', ParseIntPipe) storeId: number) {
    return this.bookings.hours(storeId);
  }

  @Put('stores/:storeId/hours')
  @Permissions('store:update')
  @ApiOperation({ summary: 'Replace the weekly booking hours' })
  setHours(@Param('storeId', ParseIntPipe) storeId: number, @Body() dto: SetHoursDto, @Req() req: any) {
    return this.bookings.setHours(storeId, dto.hours, req.user.id);
  }

  @Post('stores/:storeId/closures')
  @Permissions('store:update')
  addClosure(@Param('storeId', ParseIntPipe) storeId: number, @Body() dto: ClosureDto, @Req() req: any) {
    return this.bookings.addClosure(storeId, dto.date, dto.reason, req.user.id);
  }

  @Delete('stores/:storeId/closures/:date')
  @Permissions('store:update')
  removeClosure(@Param('storeId', ParseIntPipe) storeId: number, @Param('date') date: string, @Req() req: any) {
    return this.bookings.removeClosure(storeId, date, req.user.id);
  }

  @Patch('stores/:storeId/booking-settings')
  @Permissions('store:update')
  @ApiOperation({ summary: 'Set the free-cancellation cutoff (hours before a booking)' })
  settings(@Param('storeId', ParseIntPipe) storeId: number, @Body() dto: BookingSettingsDto, @Req() req: any) {
    return this.bookings.setCancelCutoff(storeId, dto.cancel_cutoff_hours, req.user.id);
  }

  @Patch('services/:variantId')
  @Permissions('product:update')
  @ApiOperation({ summary: "Set a service's duration and how many can book the same time" })
  configure(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Body() dto: ServiceSettingsDto,
  ) {
    return this.bookings.configureService(vendorId, variantId, dto.duration_minutes, dto.capacity);
  }
}

/** Only open (active) stores of selling vendors (and of the client key's vendor) are bookable. */
async function assertBookableStore(storeId: number) {
  const store = await StoreModel.findByPk(storeId, { attributes: ['id', 'vendor_id', 'status'] });
  const scope = clientVendorScope();
  if (
    !store ||
    store.status !== SELLING_STORE_STATUS ||
    (scope !== undefined && store.vendor_id !== scope) ||
    !(await vendorCanSell(store.vendor_id))
  ) {
    throw new NotFoundException('Store not found');
  }
}
