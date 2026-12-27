import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DesignPreviewDto } from './design.dto';
import { StorefrontDesignService } from './storefront-design.service';

/** Public: published designs only (never a draft), the editor's catalogue, and the stateless preview. */
@ApiTags('Storefront · Design')
@Controller()
export class PublicDesignController {
  constructor(private readonly designs: StorefrontDesignService) {}

  @Get('vendors/:vendorId/storefront-design')
  @ApiOperation({
    summary:
      "A selling business's published storefront design; design: null means the standard look",
  })
  @ApiNotFoundResponse({ description: 'Business not open to the public' })
  published(@Param('vendorId', ParseIntPipe) vendorId: number) {
    return this.designs.published(vendorId);
  }

  @Get('storefront-design/catalogue')
  @ApiOperation({
    summary:
      'Fonts, presets, section types, layouts and limits a design may use',
  })
  catalogue() {
    return this.designs.catalogue();
  }

  @Post('storefront-design/preview')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'How a design looks (for the live preview). Stores nothing; invalid parts are left out and listed in problems.',
  })
  preview(@Body() dto: DesignPreviewDto) {
    return this.designs.preview(dto.settings);
  }
}
