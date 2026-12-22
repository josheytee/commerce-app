import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { ApiClientService, presentClient } from './api-client.service';
import { CreateApiClientDto, UpdateApiClientDto } from './api-client.dto';

/**
 * A vendor's API clients, for its own storefronts and apps. Vendor
 * members can list them; only owners create, change, rotate or revoke
 * (PermissionsGuard: writes without @Permissions are owner-only).
 */
@ApiTags('Vendor - API clients')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/api-clients')
export class VendorApiClientController {
  constructor(private readonly clients: ApiClientService) {}

  @Get()
  async list(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return (await this.clients.list(vendorId)).map((c) => presentClient(c));
  }

  @Post()
  @ApiOperation({ summary: 'Create a client. The secret key is shown only in this response.' })
  create(@Param('vendorId', ParseIntPipe) vendorId: number, @Body() dto: CreateApiClientDto, @Req() req: any) {
    return this.clients.create(vendorId, { name: dto.name, allowed_origins: dto.allowed_origins }, req.user.id);
  }

  @Patch(':id')
  async update(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateApiClientDto,
  ) {
    return this.clients.update(await this.clients.get(id, vendorId), dto);
  }

  @Post(':id/rotate-secret')
  @ApiOperation({ summary: 'New secret key (shown once); the old one stops working' })
  async rotate(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('id', ParseIntPipe) id: number) {
    return this.clients.rotateSecret(await this.clients.get(id, vendorId));
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Revoke: both keys stop working' })
  async revoke(@Param('vendorId', ParseIntPipe) vendorId: number, @Param('id', ParseIntPipe) id: number) {
    return this.clients.revoke(await this.clients.get(id, vendorId));
  }
}
