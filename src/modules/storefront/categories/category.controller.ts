import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CategoryService } from './category.service';

@ApiTags('Storefront - Categories')
@Controller('categories')
export class CategoryController {
  constructor(private readonly categoryService: CategoryService) {}

  @Get()
  @ApiOperation({ summary: 'Active categories (main ones first) with selling vendor and product counts' })
  findAll() {
    return this.categoryService.findAll();
  }

  @Get(':idOrSlug')
  @ApiOperation({ summary: 'One active category by id or slug, with its parent and subcategories (404 otherwise)' })
  findOne(@Param('idOrSlug') idOrSlug: string) {
    return this.categoryService.findOne(String(idOrSlug).slice(0, 100));
  }
}
