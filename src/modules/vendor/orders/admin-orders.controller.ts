import { BadRequestException, Body, Controller, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { AuditLogModel, OrderModel } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { OrderStatusEnum } from 'src/shared';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { OrderService } from './order.service';

export class AdminHandoverDto {
  @ApiProperty({ example: 'Customer confirmed by phone; code email bounced' })
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

@ApiTags('Admin - Orders')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrderService) {}

  @Post(':orderId/handed-over')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark an order delivered or collected without the handover code (audited)',
    description: 'For when the customer has it but the code cannot be used.',
  })
  async handedOver(@Param('orderId', ParseIntPipe) orderId: number, @Body() dto: AdminHandoverDto, @Req() req: any) {
    const order = await this.orders.findOrderById(orderId);
    const actor = { by: 'admin' as const, actorId: req.user.id as number, reason: dto.reason };
    let result: OrderModel;
    if (order.status === OrderStatusEnum.OUT_FOR_DELIVERY) result = await this.orders.deliverOrder(orderId, actor);
    else if (order.status === OrderStatusEnum.READY_FOR_PICKUP) result = await this.orders.completeOrder(orderId, actor);
    else throw new BadRequestException('This order is not out for delivery or ready for pickup');
    await AuditLogModel.create({
      user_id: req.user.id,
      action: 'order.handed_over',
      entity: 'order',
      entity_id: orderId,
      old_values: { status: order.status },
      new_values: { status: result.status, reason: dto.reason },
    } as any);
    return result;
  }
}
