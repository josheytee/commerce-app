import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { AddDomainDto } from './domains.dto';
import { DomainsService } from './domains.service';

/**
 * A business's custom domains, for Shop Admin. No @Permissions: members may
 * look; only the owner can add, check, choose or remove domains (the guard
 * lets members read only when a route lists no permission).
 */
@ApiTags('Vendor - Custom domains')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/domains')
export class DomainsController {
  constructor(private readonly domains: DomainsService) {}

  @Get()
  @ApiOperation({
    summary: "The business's domains, their status and the DNS records to add",
  })
  list(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.domains.list(vendorId);
  }

  @Post()
  @ApiOperation({
    summary:
      'Add a domain (owner). It serves the shop once verified, pointed here and secure.',
  })
  add(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() dto: AddDomainDto,
    @Req() req: any,
  ) {
    return this.domains.add(vendorId, dto.hostname, req.user?.id ?? null);
  }

  @Get(':id/events')
  @ApiOperation({ summary: "A domain's history" })
  events(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.domains.events(vendorId, id);
  }

  @Post(':id/check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check DNS and HTTPS now (owner)' })
  check(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.domains.checkNow(vendorId, id, req.user?.id ?? null);
  }

  @Post(':id/primary')
  @HttpCode(200)
  @ApiOperation({ summary: 'Make a connected domain the main address (owner)' })
  primary(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.domains.setPrimary(vendorId, id, req.user?.id ?? null);
  }

  @Delete('primary')
  @ApiOperation({
    summary: 'Make the Ojalanta address the main one again (owner)',
  })
  clearPrimary(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Req() req: any,
  ) {
    return this.domains.clearPrimary(vendorId, req.user?.id ?? null);
  }

  @Delete(':id')
  @ApiOperation({
    summary: 'Remove a domain (owner). The shop stops answering on it.',
  })
  remove(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) id: number,
    @Req() req: any,
  ) {
    return this.domains.remove(vendorId, id, req.user?.id ?? null);
  }
}
