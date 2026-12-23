import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { commaList, DAY } from 'src/shared/listing/listing-query';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { REFUND_STATUSES, RefundService, RefundStatus } from './refund.service';

export class CreateRefundDto {
  @ApiProperty({ example: 2500 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount: number;

  @ApiProperty({ example: 'One item arrived damaged' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class RefundFilterDto {
  @ApiPropertyOptional({ description: "Refunds on this business's orders" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ description: 'Order reference contains this' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Asked for on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Asked for on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class RefundQueryDto extends RefundFilterDto {
  @ApiPropertyOptional({ type: String, example: 'pending,failed', description: `Comma list of ${REFUND_STATUSES.join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(REFUND_STATUSES, { each: true })
  status?: RefundStatus[];

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ResolveRefundDto {
  @ApiProperty({ enum: ['completed', 'failed'] })
  @IsIn(['completed', 'failed'])
  outcome: 'completed' | 'failed';

  @ApiProperty({ example: 'Confirmed on the Flutterwave dashboard' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;
}

export class CancelRefundDto {
  @ApiProperty({ example: 'Duplicate of the cancellation refund' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  note: string;
}

@ApiTags('Admin - Refunds')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin')
export class AdminRefundsController {
  constructor(private readonly refunds: RefundService) {}

  @Post('orders/:orderId/refunds')
  @ApiOperation({
    summary: 'Refund part or all of a paid order to the payer (audited)',
    description: 'To refund an order that has not shipped in full, cancel it instead.',
  })
  create(@Param('orderId', ParseIntPipe) orderId: number, @Body() dto: CreateRefundDto, @Req() req: any) {
    return this.refunds.create(orderId, dto.amount, dto.reason, req.user.id);
  }

  @Get('orders/:orderId/refunds')
  forOrder(@Param('orderId', ParseIntPipe) orderId: number) {
    return this.refunds.forOrder(orderId);
  }

  @Get('refunds')
  @ApiOperation({
    summary: 'Refunds, newest first (pending ones come from cancelled orders)',
    description: 'Filter by status, business, order reference and the Lagos day asked for. Each refund has its business.',
  })
  list(@Query() q: RefundQueryDto) {
    return this.refunds.list(q);
  }

  @Get('refunds/summary')
  @ApiOperation({
    summary: 'Refund counts and amounts by status',
    description: "By status and currency (the order's), for the business, order reference and date filters.",
  })
  summary(@Query() q: RefundFilterDto) {
    return this.refunds.summary(q);
  }

  @Post('refunds/:id/process')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a pending or failed refund via Flutterwave' })
  process(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.refunds.process(id, req.user.id);
  }

  @Post('refunds/:id/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-check a processing refund with Flutterwave' })
  refresh(@Param('id', ParseIntPipe) id: number, @Req() req: any) {
    return this.refunds.refresh(id, req.user.id);
  }

  @Post('refunds/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Void a pending or failed refund that moved no money (audited; note required)',
    description: '409 for a processing or completed refund.',
  })
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: CancelRefundDto, @Req() req: any) {
    return this.refunds.cancel(id, dto.note, req.user.id);
  }

  @Post('refunds/:id/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Settle a processing refund by hand after checking Flutterwave's dashboard (audited)" })
  resolve(@Param('id', ParseIntPipe) id: number, @Body() dto: ResolveRefundDto, @Req() req: any) {
    return this.refunds.resolve(id, dto.outcome, dto.note, req.user.id);
  }
}
