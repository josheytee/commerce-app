import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { Controller, Get, Post, Body , UseGuards } from '@nestjs/common';
import { CountryService } from './country.service';
import { ApiTags } from '@nestjs/swagger';

@Controller('countries')
@ApiTags('Addresses')
export class CountryController {
  constructor(private readonly countryService: CountryService) { }

  @Post()
  @UseGuards(TokenAuthGuard, PlatformAdminGuard)
  create(@Body() data: { name: string; code: string }) {
    return this.countryService.create(data);
  }

  @Get()
  findAll() {
    return this.countryService.findAll();
  }
}
