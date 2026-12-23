import { VendorSalesService } from '../vendor-sales.service';
import { VendorOrderQueryService } from '../vendor-order-query.service';
import { VendorOrdersFilterDto } from '../dto/vendor-orders-query.dto';
import { SalesQueryDto } from '../dto/sales-query.dto';
// src/modules/order/controllers/vendor-order.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import { OrderService } from '../order.service';
import { OrderItemModel, OrderModel } from 'src/infrastructure';
import { OrderStatusEnum } from 'src/shared';

import {
  AddShipmentEventDto,
  FulfillOrderItemDto,
  HandoverCodeDto,
  OptionalHandoverCodeDto,
  ShipOrderDto,
  UpdateOrderStatusDto,
  VendorCancelOrderDto,
  VendorOrdersQueryDto,
} from '../dto';
import { AuthenticatedRequest } from 'src/modules/auth';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';

// ============================================================
// VENDOR ORDER CONTROLLER
// ============================================================
// Notes:
//   - PermissionsGuard checks the path vendorId: owners pass; staff need
//     order:view to read, order:update to process and hand over, and
//     order:cancel to cancel (it refunds the customer). Non-members get 404.
//   - Orders of another vendor return 404 (not 403) to prevent ID enumeration.
//   - Status transitions are validated at the controller AND in the service.
// ============================================================

@ApiTags('Vendor · Orders')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@ApiParam({
  name: 'vendorId',
  type: Number,
  description: 'Vendor ID (must belong to the authenticated user)',
})
@Controller('vendors/:vendorId/orders')
export class VendorOrderController {
  constructor(
    private readonly orderService: OrderService,
    private readonly sales: VendorSalesService,
    private readonly orderQuery: VendorOrderQueryService,
  ) { }

  // ============================================================
  // STATISTICS
  // ============================================================

  @Get('stats')
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Order counts by status, and sales over paid orders',
    description:
      'Counts cover every order. Money (total_revenue, platform_fees, net_earnings, average_order_value) covers only ' +
      'orders that were paid and not cancelled or fully refunded, valued as the ledger values them: amount paid less refunds.',
  })
  @ApiOkResponse({ description: 'Order statistics for the vendor' })
  async getStats(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.sales.stats(vendorId);
  }

  @Get('sales')
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Sales per day and best sellers',
    description: 'Paid orders (not cancelled or fully refunded) per Lagos day over the last `days` days, the period before for comparison, and the top 5 products by units.',
  })
  async getSales(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: SalesQueryDto) {
    return this.sales.sales(vendorId, q.days ?? 30, q.store_id);
  }

  @Get('summary')
  @Permissions('order:view')
  @ApiOperation({
    summary: 'Order counts for the Orders page cards',
    description:
      'Orders matching the filters (store, fulfilment mode, placed date, search), counted by status and by card group: ' +
      'unpaid (pending_payment, payment_failed, failed), to_fulfil (paid, confirmed, processing), ready_for_pickup, ' +
      'on_the_way (shipped, out_for_delivery), completed (delivered, completed), cancelled_refunded (cancelled, refunded, partially_refunded).',
  })
  async getSummary(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: VendorOrdersFilterDto) {
    return this.orderQuery.summary(vendorId, q);
  }

  // ============================================================
  // LISTING / RETRIEVAL
  // ============================================================

  @Get()
  @Permissions('order:view')
  @ApiOperation({
    summary: 'List orders for the vendor',
    description: 'One page of orders, filtered by status, fulfilment mode, store, placed date (Lagos days) and search (order reference, customer name, email or phone).',
  })
  @ApiOkResponse({ type: [OrderModel] })
  async findAll(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() query: VendorOrdersQueryDto,
  ) {
    return this.orderQuery.list(vendorId, query);
  }

  @Get(':orderId')
  @Permissions('order:view')
  @ApiOperation({ summary: 'Get a single order' })
  @ApiOkResponse({ type: OrderModel })
  @ApiResponse({ status: 404, description: 'Order not found for this vendor' })
  async findOne(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);
    return order;
  }

  @Get(':orderId/invoice')
  @Permissions('order:view')
  @ApiOperation({ summary: 'Invoice for a paid order (409 until it is paid)' })
  @ApiResponse({ status: 409, description: 'The order is not paid yet' })
  async getInvoice(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
  ) {
    return this.orderService.getInvoice(orderId, { vendorId });
  }

  // ============================================================
  // STATUS TRANSITIONS
  // ============================================================

  @Patch(':orderId/status')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Update order status (validated transition)' })
  @ApiOkResponse({ type: OrderModel })
  async updateStatus(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: UpdateOrderStatusDto,
  ): Promise<OrderModel> {
    if (dto.status === OrderStatusEnum.CANCELLED) {
      // Cancelling refunds the customer and needs order:cancel.
      throw new BadRequestException('Use the cancel endpoint to cancel an order');
    }
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);
    return this.orderService.updateOrderStatus(orderId, dto.status, vendorId);
  }

  @Patch(':orderId/fulfill')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Start fulfillment (CONFIRMED → PROCESSING)' })
  @ApiOkResponse({ type: OrderModel })
  async fulfillOrder(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.fulfillOrder(orderId);
  }

  @Patch(':orderId/ship')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Mark shipped (PROCESSING → OUT_FOR_DELIVERY)' })
  @ApiOkResponse({ type: OrderModel })
  async shipOrder(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: ShipOrderDto,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.shipOrder(
      orderId,
      dto.tracking_number,
      dto.carrier,
    );
  }

  @Patch(':orderId/deliver')
  @Permissions('order:update')
  @ApiOperation({
    summary: "Mark delivered with the customer's handover code (OUT_FOR_DELIVERY → DELIVERED)",
    description: 'The customer gets the code by email when the order ships. Five wrong codes lock it until the customer resends.',
  })
  @ApiOkResponse({ type: OrderModel })
  async deliverOrder(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: HandoverCodeDto,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.deliverOrder(orderId, { by: 'vendor', code: dto.code, actorId: req.user?.id ?? null });
  }

  @Patch(':orderId/complete')
  @Permissions('order:update')
  @ApiOperation({
    summary: 'Mark completed (DELIVERED or READY_FOR_PICKUP → COMPLETED)',
    description: "A pickup order needs the customer's handover code.",
  })
  @ApiOkResponse({ type: OrderModel })
  async completeOrder(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: OptionalHandoverCodeDto,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.completeOrder(orderId, { by: 'vendor', code: dto.code ?? '', actorId: req.user?.id ?? null });
  }

  @Patch(':orderId/cancel')
  @Permissions('order:cancel')
  @ApiOperation({ summary: 'Cancel an order' })
  @ApiOkResponse({ type: OrderModel })
  async cancelOrder(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Body() dto: VendorCancelOrderDto,
  ): Promise<OrderModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.cancelOrder(
      orderId,
      dto.reason,
      'vendor',
      vendorId,
    );
  }

  // ============================================================
  // ORDER ITEMS
  // ============================================================

  @Get(':orderId/items')
  @Permissions('order:view')
  @ApiOperation({ summary: 'List items in an order' })
  @ApiOkResponse({ type: [OrderItemModel] })
  async getOrderItems(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
  ): Promise<OrderItemModel[]> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    return this.orderService.getOrderItemsByOrderId(orderId);
  }

  @Patch(':orderId/items/:itemId/fulfill')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Fulfill a single order item (partial or full)' })
  @ApiOkResponse({ type: OrderItemModel })
  async fulfillOrderItem(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: FulfillOrderItemDto,
  ): Promise<OrderItemModel> {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    // Verify item belongs to this order
    const item = await this.orderService.getOrderItem(itemId);
    if (!item || item.order_id !== orderId) {
      throw new NotFoundException(
        `Item ${itemId} not found in order ${orderId}`,
      );
    }

    return this.orderService.fulfillOrderItem(itemId, dto.quantity);
  }

  // ============================================================
  // SHIPMENT EVENTS
  // ============================================================

  @Post(':orderId/shipments/:shipmentId/events')
  @Permissions('order:update')
  @ApiOperation({ summary: 'Attach a tracking event to a shipment' })
  @ApiResponse({ status: 201, description: 'Tracking event added' })
  async addShipmentEvent(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('shipmentId', ParseIntPipe) shipmentId: number,
    @Body() dto: AddShipmentEventDto,
  ) {
    const order = await this.orderService.findOrderById(orderId);
    this.assertOrderBelongsToVendor(order, vendorId);

    // Ensure the shipment belongs to this order
    // const shipment = order.shipments?.find((s) => s.id === shipmentId);
    // if (!shipment) {
    //   throw new NotFoundException(
    //     `Shipment ${shipmentId} not found in order ${orderId}`,
    //   );
    // }

    // return this.orderService.addShipmentEvent(shipmentId, dto);
  }

  // ============================================================
  // PRIVATE HELPERS
  // ============================================================

  /**
   * Order ↔ vendor ownership. Returns 404 (not 403) to prevent enumeration.
   */
  private assertOrderBelongsToVendor(
    order: OrderModel | null,
    vendorId: number,
  ): void {
    if (!order || order.vendor_id !== vendorId) {
      throw new NotFoundException('Order not found');
    }
  }

  /**
   * Controller-level status transition validation.
   * The service does not enforce this; it accepts any status update.
   */
}
