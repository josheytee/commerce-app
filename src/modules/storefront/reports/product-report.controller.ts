import {
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { PRODUCT_REPORT_REASONS } from 'src/infrastructure';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { SensitiveRateLimit } from 'src/shared/rate-limit/rate-limit';
import { ProductReportService } from './product-report.service';

class ReportProductDto {
  @IsString()
  @IsIn(PRODUCT_REPORT_REASONS as unknown as string[])
  reason: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  details?: string;
}

@ApiTags('Storefront - Reports')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller('products/:id/reports')
export class ProductReportController {
  constructor(private readonly reports: ProductReportService) {}

  @Post()
  @SensitiveRateLimit()
  @ApiOperation({
    summary:
      'Report a product to Ojalanta (counterfeit, prohibited, misleading, offensive, scam, other)',
    description:
      'Signed-in accounts only; one open report per person per product. Staff review reports in the platform admin.',
  })
  report(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReportProductDto,
    @Req() req: any,
  ) {
    return this.reports.report(id, req.user.id, dto.reason, dto.details);
  }
}
