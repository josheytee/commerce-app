import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { Controller, Get, Post, Body, Param , UseGuards } from '@nestjs/common';
import { StateService } from './state.service';
import { ApiTags } from '@nestjs/swagger';

@ApiTags('Addresses')
@Controller('states')
export class StateController {
  constructor(private readonly stateService: StateService) { }

  @Post()
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  create(@Body() data: { name: string; country_id: number }) {
    return this.stateService.create(data);
  }

  @Get(':countryId')
  findAllByCountry(@Param('countryId') countryId: number) {
    return this.stateService.findAllByCountry(countryId);
  }
}
