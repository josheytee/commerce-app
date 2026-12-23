import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { AuthenticatedRequest, requireUserId } from 'src/modules/auth';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import {
  InventoryListQueryDto,
  InventoryMovementQueryDto,
  InventoryRowDto,
  InventorySummaryDto,
  InventorySummaryQueryDto,
  StockAdjustmentDto,
  StockAdjustmentResultDto,
  StockThresholdDto,
} from './dto/vendor-inventory.dto';
import { VendorInventoryQueryService } from './vendor-inventory-query.service';
import { InventoryAdjustmentService } from './inventory-adjustment.service';

/**
 * A vendor's inventory: one shared stock pool per product variant.
 * PermissionsGuard scopes every route to :vendorId (non-members get 404);
 * every query is also filtered to that vendor in SQL.
 */
@ApiTags('Vendor · Inventory')
@ApiBearerAuth()
@ApiParam({ name: 'vendorId', type: Number })
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/inventory')
export class VendorInventoryController {
  constructor(
    private readonly query: VendorInventoryQueryService,
    private readonly adjustments: InventoryAdjustmentService,
  ) {}

  @Get('summary')
  @Permissions('product:view')
  @ApiOperation({
    summary: 'Physical inventory totals for the vendor (or one store)',
  })
  @ApiOkResponse({ type: InventorySummaryDto })
  summary(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: InventorySummaryQueryDto,
  ) {
    return this.query.summary(vendorId, q);
  }

  @Get()
  @Permissions('product:view')
  @ApiOperation({
    summary: 'Stock per variant, filtered, sorted and paginated',
  })
  @ApiOkResponse({
    description: '{ items: InventoryRow[], meta }',
    type: [InventoryRowDto],
  })
  list(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: InventoryListQueryDto,
  ) {
    return this.query.list(vendorId, q);
  }

  @Get('movements')
  @Permissions('product:view')
  @ApiOperation({ summary: 'Stock movement history (read-only), newest first' })
  @ApiOkResponse({ description: '{ items: InventoryMovement[], meta }' })
  movements(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: InventoryMovementQueryDto,
  ) {
    return this.query.movements(vendorId, q);
  }

  @Get('variants/:variantId')
  @Permissions('product:view')
  @ApiOperation({ summary: 'Stock for one variant' })
  @ApiOkResponse({ type: InventoryRowDto })
  variant(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
  ) {
    return this.query.row(vendorId, variantId);
  }

  @Post('variants/:variantId/adjustments')
  @HttpCode(HttpStatus.OK)
  @Permissions('product:update')
  @ApiOperation({
    summary:
      'Adjust stock on hand (increase, decrease, or set); recorded in the movement history',
    description:
      'Stock on hand never goes below the reserved quantity. Send expected_stock_on_hand to be told (409) if stock changed since you looked.',
  })
  @ApiOkResponse({ type: StockAdjustmentResultDto })
  @ApiConflictResponse({
    description: 'expected_stock_on_hand no longer matches',
  })
  adjust(
    @Req() req: AuthenticatedRequest,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Body() dto: StockAdjustmentDto,
  ) {
    return this.adjustments.adjust(
      vendorId,
      variantId,
      dto,
      requireUserId(req),
    );
  }

  @Patch('variants/:variantId/threshold')
  @Permissions('product:update')
  @ApiOperation({ summary: 'Set or clear (null) the low-stock threshold' })
  @ApiOkResponse({ type: InventoryRowDto })
  threshold(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('variantId', ParseIntPipe) variantId: number,
    @Body() dto: StockThresholdDto,
  ) {
    return this.adjustments.setThreshold(vendorId, variantId, dto);
  }
}
