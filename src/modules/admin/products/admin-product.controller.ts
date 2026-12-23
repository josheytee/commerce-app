import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { actorOf } from '../audit';
import {
  AdminProductFilterDto, AdminProductQueryDto,
  ProductNoteDto,
  ProductReasonDto,
} from './admin-product.dto';
import { AdminProductService } from './admin-product.service';

@ApiTags('Admin - Product review')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/products')
export class AdminProductController {
  constructor(private readonly products: AdminProductService) {}

  @Get()
  @ApiOperation({
    summary: 'Reported, asked-for-review, taken-down or all products',
  })
  list(@Query() q: AdminProductQueryDto) {
    return this.products.list(q);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Counts for the Product reports page',
    description: 'Products matching search, business and store: with open reports, review requested, taken down; and open reports by reason.',
  })
  summary(@Query() q: AdminProductFilterDto) {
    return this.products.summary(q);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'A product in full, with its seller and every report',
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.products.get(id);
  }

  @Get(':id/history')
  history(@Param('id', ParseIntPipe) id: number) {
    return this.products.history(id);
  }

  @Post(':id/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Take down: hidden and unbuyable until restored; open reports are actioned',
  })
  remove(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ProductReasonDto,
  ) {
    return this.products.remove(id, actorOf(req), body.reason);
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  restore(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ProductNoteDto,
  ) {
    return this.products.restore(id, actorOf(req), body.reason);
  }

  @Post(':id/dismiss-reports')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close the open reports; the product stays up' })
  dismiss(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: ProductNoteDto,
  ) {
    return this.products.dismissReports(id, actorOf(req), body.reason);
  }
}
