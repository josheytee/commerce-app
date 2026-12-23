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
  AdminStoreFilterDto, AdminStoreQueryDto,
  StoreNoteDto,
  StoreReasonDto,
} from './admin-store.dto';
import { AdminStoreService } from './admin-store.service';

@ApiTags('Admin - Store review')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/stores')
export class AdminStoreController {
  constructor(private readonly stores: AdminStoreService) {}

  @Get()
  @ApiOperation({
    summary:
      'Every store, newest first, with counts (filter by status, verified, vendor, search)',
  })
  list(@Query() q: AdminStoreQueryDto) {
    return this.stores.list(q);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Store counts for the Stores page cards',
    description: 'Stores matching search, business and opened date: by status, active verified / not verified, with open reports, with no live products.',
  })
  summary(@Query() q: AdminStoreFilterDto) {
    return this.stores.summary(q);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'A store in full: owner contact, address, hours, counts, recent products',
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.stores.get(id);
  }

  @Get(':id/history')
  history(@Param('id', ParseIntPipe) id: number) {
    return this.stores.history(id);
  }

  @Post(':id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verified badge on the storefront' })
  verify(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: StoreNoteDto,
  ) {
    return this.stores.decide(id, 'verify', actorOf(req), body.reason);
  }

  @Post(':id/unverify')
  @HttpCode(HttpStatus.OK)
  unverify(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: StoreReasonDto,
  ) {
    return this.stores.decide(id, 'unverify', actorOf(req), body.reason);
  }

  @Post(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend: products hidden, no orders or bookings' })
  suspend(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: StoreReasonDto,
  ) {
    return this.stores.decide(id, 'suspend', actorOf(req), body.reason);
  }

  @Post(':id/reinstate')
  @HttpCode(HttpStatus.OK)
  reinstate(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: StoreNoteDto,
  ) {
    return this.stores.decide(id, 'reinstate', actorOf(req), body.reason);
  }
}
