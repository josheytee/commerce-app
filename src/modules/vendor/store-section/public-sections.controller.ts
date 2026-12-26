import { Controller, Get, Param, ParseIntPipe, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PublicSectionQueryDto, PublicSectionsQueryDto } from './dto';
import { PublicSectionsService } from './public-sections.service';

/**
 * Public: a selling business's sections and collections for its storefront.
 * No guard: nothing private is returned. The products in a section come
 * from GET /products?sectionId=&sortBy=section (paged, the storefront's rules).
 */
@ApiTags('Storefront · Sections')
@Controller('vendors/:vendorId/sections')
export class PublicSectionsController {
  constructor(private readonly sections: PublicSectionsService) {}

  @Get()
  @ApiOperation({
    summary:
      "A business's collections for its storefront, with their first products",
    description:
      'Active sections shown on the storefront, in open stores, with at least one product customers can see; in store, then section order.',
  })
  @ApiNotFoundResponse({ description: 'Business not open to the public' })
  list(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: PublicSectionsQueryDto,
  ) {
    return this.sections.list(vendorId, q);
  }

  @Get(':slug')
  @ApiOperation({
    summary:
      'One section by its link (for its page): name, description, cover, SEO text',
  })
  @ApiNotFoundResponse({
    description:
      'No such active section on this business, or the business is not open',
  })
  get(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('slug') slug: string,
    @Query() q: PublicSectionQueryDto,
  ) {
    return this.sections.get(vendorId, slug, q);
  }
}
