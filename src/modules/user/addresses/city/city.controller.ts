import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { Controller, Get, Post, Body, Param , UseGuards } from '@nestjs/common';
import { CityService } from './city.service';
import { ApiTags } from '@nestjs/swagger';

@Controller('cities')
@ApiTags('Addresses')
export class CityController {
  constructor(private readonly cityService: CityService) { }

  @Post()
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  create(@Body() data: { name: string; state_id: number }) {
    return this.cityService.create(data);
  }

  @Get(':stateId')
  findAllByState(@Param('stateId') stateId: number) {
    return this.cityService.findAllByState(stateId);
  }
}
