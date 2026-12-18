import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { LedgerService } from './ledger.service';
import { LedgerAdjustmentDto, PageQueryDto } from './money.dto';

@ApiTags('Admin - Money')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/vendors/:vendorId')
export class AdminMoneyController {
  constructor(private readonly ledger: LedgerService) {}

  @Get('balance')
  balance(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.ledger.balance(vendorId);
  }

  @Get('ledger')
  ledgerEntries(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: PageQueryDto) {
    return this.ledger.entries(vendorId, q.page ?? 1, q.limit ?? 50);
  }

  @Post('ledger-adjustments')
  @ApiOperation({ summary: "Correct a vendor's balance (audited)" })
  adjust(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: LedgerAdjustmentDto, @Req() req: any) {
    return this.ledger.adjust(vendorId, dto.amount, dto.description, req.user.id);
  }
}
