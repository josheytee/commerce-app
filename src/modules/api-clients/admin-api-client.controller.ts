import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { ApiClientService, presentClient } from './api-client.service';
import { AdminCreateApiClientDto, AdminUpdateApiClientDto } from './api-client.dto';

/** All API clients: the platform's own apps and every vendor's. */
@ApiTags('Admin - API clients')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/api-clients')
export class AdminApiClientController {
  constructor(private readonly clients: ApiClientService) {}

  @Get()
  async list() {
    return (await this.clients.list('all')).map((c) => presentClient(c));
  }

  @Post()
  @ApiOperation({ summary: 'Create a platform client (or one for a vendor). The secret key is shown once.' })
  create(@Body() dto: AdminCreateApiClientDto, @Req() req: any) {
    return this.clients.create(dto.vendor_id ?? null, dto, req.user.id);
  }

  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() dto: AdminUpdateApiClientDto) {
    return this.clients.update(await this.clients.get(id, 'all'), dto);
  }

  @Post(':id/rotate-secret')
  async rotate(@Param('id', ParseIntPipe) id: number) {
    return this.clients.rotateSecret(await this.clients.get(id, 'all'));
  }

  @Delete(':id')
  async revoke(@Param('id', ParseIntPipe) id: number) {
    return this.clients.revoke(await this.clients.get(id, 'all'));
  }
}
