import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { imageUploadOptions } from '../media/image-upload';
import { StoreSectionService } from './store-section.service';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiSuccessResponse } from 'src/shared/dto/common/api.response';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { SectionModel } from 'src/infrastructure';
import {
  CreateSectionDto,
  ReorderSectionProductsDto,
  ReorderSectionsDto,
  SectionProductIdsDto,
  SectionProductsQueryDto,
  UpdateSectionDto,
} from './dto';

/**
 * A store's sections (categories and collections) and the products in them.
 * PermissionsGuard checks the caller belongs to the business and that
 * :storeId is one of its stores. Sections and their order need
 * section:create ("manage sections"); which products are in them needs
 * product:update. Reading needs membership only.
 */
@ApiTags('Vendor - Store Sections')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/stores/:storeId/sections')
export class StoreSectionController {
  constructor(private readonly sectionService: StoreSectionService) {}

  @Post()
  @Permissions('section:create')
  @ApiSuccessResponse(SectionModel)
  async create(
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() data: CreateSectionDto,
  ): Promise<SectionModel> {
    return this.sectionService.create({ ...data, store_id: storeId });
  }

  @Get()
  @ApiOperation({
    summary: "The store's sections in display order, with product counts",
  })
  @ApiSuccessResponse(SectionModel)
  findAll(
    @Param('storeId', ParseIntPipe) storeId: number,
  ): Promise<SectionModel[]> {
    return this.sectionService.findAllByStore(storeId);
  }

  @Put('order')
  @Permissions('section:create')
  @ApiOperation({
    summary: "Set the order of the store's sections (every section, once)",
  })
  reorder(
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() dto: ReorderSectionsDto,
  ) {
    return this.sectionService.reorder(storeId, dto);
  }

  @Get(':id')
  @ApiSuccessResponse(SectionModel)
  findOne(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
  ): Promise<SectionModel> {
    return this.sectionService.findOneByStore(id, storeId);
  }

  @Patch(':id')
  @Permissions('section:create')
  @ApiSuccessResponse(SectionModel)
  update(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() data: UpdateSectionDto,
  ): Promise<SectionModel> {
    return this.sectionService.updateByStore(storeId, id, data);
  }

  @Delete(':id')
  @Permissions('section:create')
  @ApiOperation({
    summary:
      'Delete a section (not while it is a main section). Products are never deleted.',
  })
  remove(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
  ): Promise<void> {
    return this.sectionService.removeByStore(storeId, id);
  }

  @Post(':id/cover')
  @Permissions('section:create')
  @ApiOperation({
    summary:
      "Upload the section's cover image (jpg, png, webp); it becomes the section's cover",
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { cover: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(FileInterceptor('cover', imageUploadOptions()))
  uploadCover(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: any,
  ): Promise<SectionModel> {
    if (!file) throw new BadRequestException('Choose an image to upload');
    return this.sectionService.uploadCover(storeId, id, file, req.user.id);
  }

  // ---- Products in a section ----

  @Get(':id/products')
  @ApiOperation({
    summary:
      "The section's products in order, with whether customers can see each",
  })
  products(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @Query() q: SectionProductsQueryDto,
  ) {
    return this.sectionService.products(storeId, id, q);
  }

  @Post(':id/products')
  @Permissions('product:update')
  @ApiOperation({
    summary: "Add this store's products to the section (at the end)",
  })
  addProducts(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() dto: SectionProductIdsDto,
  ) {
    return this.sectionService.addProducts(storeId, id, dto);
  }

  @Post(':id/products/remove')
  @Permissions('product:update')
  @ApiOperation({
    summary: 'Take products out of the section (the products are not changed)',
  })
  removeProducts(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() dto: SectionProductIdsDto,
  ) {
    return this.sectionService.removeProducts(storeId, id, dto);
  }

  @Put(':id/products/order')
  @Permissions('product:update')
  @ApiOperation({
    summary: "Set the order of the section's products (every product, once)",
  })
  reorderProducts(
    @Param('id', ParseIntPipe) id: number,
    @Param('storeId', ParseIntPipe) storeId: number,
    @Body() dto: ReorderSectionProductsDto,
  ) {
    return this.sectionService.reorderProducts(storeId, id, dto);
  }
}
