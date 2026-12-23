import { Body, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseIntPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RiderStatusEnum } from 'src/shared';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import {
  AdminDeliveryFilterDto,
  AssignRiderDto,
  CreateRiderDto,
  DeliveryCodeDto,
  DeliveryQueueDto,
  RiderActiveDto,
  RiderLocationDto,
  RiderStatusDto,
  VendorDeliveryFilterDto,
  VendorDeliveryQueueDto,
} from './rider.dto';
import { RiderService } from './rider.service';

/** A vendor's own riders (owner manages; members with order:update dispatch). */
@ApiTags('Vendor - Riders and dispatch')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId')
export class VendorRidersController {
  constructor(private readonly riders: RiderService) {}

  @Get('riders')
  list(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.riders.list(vendorId);
  }

  @Post('riders')
  @ApiOperation({ summary: 'Add a rider (an existing account) to this vendor (owner only)' })
  create(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: CreateRiderDto, @Req() req: any) {
    return this.riders.create(vendorId, dto, req.user.id);
  }

  @Patch('riders/:riderId')
  @ApiOperation({ summary: 'Switch a rider on or off (owner only)' })
  setActive(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('riderId', ParseIntPipe) riderId: number,
    @Body() dto: RiderActiveDto,
    @Req() req: any,
  ) {
    return this.riders.setActive(riderId, vendorId, dto.is_active, req.user.id);
  }

  @Get('deliveries')
  @Permissions('order:view')
  @ApiOperation({ summary: 'Delivery board, one page: to dispatch (no rider), awaiting pickup (rider assigned), out for delivery' })
  board(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: VendorDeliveryQueueDto) {
    return this.riders.vendorQueue(vendorId, q.state ?? 'to_dispatch', q);
  }

  @Get('deliveries/summary')
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Delivery board counts',
    description: 'Orders in each column; rider_requested is the part of to_dispatch waiting for an Ojalanta rider.',
  })
  boardSummary(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: VendorDeliveryFilterDto) {
    return this.riders.vendorQueueSummary(vendorId, q);
  }

  @Post('orders/:orderId/ready-for-rider')
  @HttpCode(HttpStatus.OK)
  @Permissions('order:update')
  @ApiOperation({ summary: 'Packed: the order waits at the counter for the rider' })
  ready(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('orderId', ParseIntPipe) orderId: number, @Req() req: any) {
    return this.riders.markReady(orderId, vendorId, req.user.id);
  }

  @Post('orders/:orderId/handed-to-rider')
  @HttpCode(HttpStatus.OK)
  @Permissions('order:update')
  @ApiOperation({ summary: 'You handed the parcel to the assigned rider: it goes out for delivery' })
  handedOver(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('orderId', ParseIntPipe) orderId: number, @Req() req: any) {
    return this.riders.handedToRider(orderId, vendorId, req.user.id);
  }

  @Get('orders/:orderId/delivery')
  @Permissions('order:view')
  @ApiOperation({ summary: 'Who is delivering this order' })
  delivery(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('orderId', ParseIntPipe) orderId: number) {
    return this.riders.deliveryView(orderId).then((v) => (v.vendor_id === vendorId ? v : Promise.reject(notFound())));
  }

  @Put('orders/:orderId/rider')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Give the order to one of your riders' })
  assign(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: AssignRiderDto,
    @Req() req: any,
  ) {
    return this.riders.assign(orderId, dto.rider_id, { vendorId, userId: req.user.id });
  }

  @Delete('orders/:orderId/rider')
  @Permissions('order:update')
  unassign(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('orderId', ParseIntPipe) orderId: number, @Req() req: any) {
    return this.riders.unassign(orderId, { vendorId, userId: req.user.id });
  }

  @Post('orders/:orderId/request-rider')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Ask the platform for one of its riders' })
  requestRider(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('orderId', ParseIntPipe) orderId: number, @Req() req: any) {
    return this.riders.requestPlatformRider(orderId, vendorId, req.user.id);
  }
}

@ApiTags('Admin - Riders and dispatch')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin')
export class AdminRidersController {
  constructor(private readonly riders: RiderService) {}

  @Get('riders')
  @ApiOperation({ summary: "The platform's riders" })
  list() {
    return this.riders.list(null);
  }

  @Post('riders')
  @ApiOperation({ summary: 'Add a platform rider (an existing account)' })
  create(@Body() dto: CreateRiderDto, @Req() req: any) {
    return this.riders.create(null, dto, req.user.id);
  }

  @Patch('riders/:riderId')
  setActive(@Param('riderId', ParseIntPipe) riderId: number, @Body() dto: RiderActiveDto, @Req() req: any) {
    return this.riders.setActive(riderId, null, dto.is_active, req.user.id);
  }

  @Get('deliveries')
  @ApiOperation({ summary: 'Dispatch queue, one page: requested (vendor asked for a platform rider), unassigned, active' })
  queue(@Query() q: DeliveryQueueDto) {
    return this.riders.adminQueue(q.state ?? 'requested', q);
  }

  @Get('deliveries/summary')
  @ApiOperation({ summary: 'Dispatch tab counts', description: 'Delivery orders in each tab, for the business and order reference filters.' })
  queueSummary(@Query() q: AdminDeliveryFilterDto) {
    return this.riders.adminQueueSummary(q);
  }

  @Put('orders/:orderId/rider')
  @ApiOperation({ summary: "Give an order to a platform rider (or one of the vendor's)" })
  assign(@Param('orderId', ParseIntPipe) orderId: number, @Body() dto: AssignRiderDto, @Req() req: any) {
    return this.riders.assign(orderId, dto.rider_id, { admin: true, userId: req.user.id });
  }

  @Delete('orders/:orderId/rider')
  unassign(@Param('orderId', ParseIntPipe) orderId: number, @Req() req: any) {
    return this.riders.unassign(orderId, { admin: true, userId: req.user.id });
  }
}

/** The rider's own app. */
@ApiTags('Rider')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller('rider')
export class RiderAppController {
  constructor(private readonly riders: RiderService) {}

  @Get('me')
  me(@Req() req: any) {
    return this.riders.profile(req.user.id);
  }

  @Patch('me/status')
  @ApiOperation({ summary: 'Go available or offline' })
  status(@Body() dto: RiderStatusDto, @Req() req: any) {
    return this.riders.setStatus(req.user.id, dto.status as RiderStatusEnum.AVAILABLE | RiderStatusEnum.OFFLINE);
  }

  @Patch('me/location')
  location(@Body() dto: RiderLocationDto, @Req() req: any) {
    return this.riders.setLocation(req.user.id, dto.lat, dto.lng);
  }

  @Get('deliveries')
  @ApiOperation({ summary: 'Your deliveries: where to collect and where to deliver' })
  deliveries(@Req() req: any) {
    return this.riders.myDeliveries(req.user.id);
  }

  @Post('deliveries/:orderId/pickup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "You have the parcel: enter the store's pickup code. The order goes out for delivery and the customer gets their code" })
  pickup(@Param('orderId', ParseIntPipe) orderId: number, @Body() dto: DeliveryCodeDto, @Req() req: any) {
    return this.riders.pickup(req.user.id, orderId, dto.code);
  }

  @Post('deliveries/:orderId/deliver')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Delivered: enter the customer's 6-digit code" })
  deliver(@Param('orderId', ParseIntPipe) orderId: number, @Body() dto: DeliveryCodeDto, @Req() req: any) {
    return this.riders.deliver(req.user.id, orderId, dto.code);
  }
}

const notFound = () => new NotFoundException('Order not found');
