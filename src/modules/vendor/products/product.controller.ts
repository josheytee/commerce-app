import { withProductPublicLinks } from 'src/modules/public-links/public-status';
import { OwnedChildren } from 'src/modules/user/permission/vendor-scope.decorator';
import {
  Controller,
  Get,
  Post,
  HttpCode,
  HttpStatus,
  Req,
  Body,
  Param,
  Patch,
  Delete,
  UseGuards,
  Query,
  ParseIntPipe,
} from '@nestjs/common';
import { ProductService } from './services/product.service';
import { ProductModel } from 'src/infrastructure';

import { ApiSuccessResponse } from 'src/shared/dto/common/api.response';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { CreateProductWithVariantsDto, UpdateProductDto, VendorProductQueryDto, VendorProductSummaryQueryDto } from './dto';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';

@ApiTags('Vendor - Products')
@Controller('vendors/:vendorId/products')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@OwnedChildren({ from: 'product', param: 'id' })
export class ProductController {
  constructor(private readonly productService: ProductService) { }

  @Post()
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:create')
  @ApiOperation({
    summary: 'Create new product',
    description: `
      Creates a new product in the vendor's store inventory.
      
      **Requirements:**
      - Active vendor account
      - Valid store association
      - ProductModel name must be unique per store
      
      **Process:**
      1. Validates vendor permissions
      2. Checks for duplicate SKUs
      3. Creates product record
      4. Initializes inventory
      5. Indexes for search
      
      **Rate Limit:** 100 requests/minute
    `,
    operationId: 'createVendorProduct',
    tags: ['Vendor - Products'],
    deprecated: false,
  })
  // @ApiBody({
  //   type: CreateProductDto,
  //   description: 'ProductModel creation payload',
  //   required: true,
  //   examples: {
  //     'Simple ProductModel': {
  //       value: {
  //         name: 'Wireless Headphones',
  //         slug: 'wireless-headphones',
  //         price: 99.99,
  //         storeId: 1,
  //         sectionId: 5,
  //         details: 'High-quality wireless headphones with noise cancellation',
  //       },
  //     },
  //     'ProductModel with Variants': {
  //       value: {
  //         name: 'T-Shirt',
  //         slug: 'cotton-t-shirt',
  //         price: 29.99,
  //         storeId: 1,
  //         sectionId: 3,
  //         variants: [
  //           {
  //             sku: 'TS-BLK-S',
  //             attributes: { color: 'black', size: 'S' },
  //             priceAdjustment: 0,
  //           },
  //           {
  //             sku: 'TS-BLK-M',
  //             attributes: { color: 'black', size: 'M' },
  //             priceAdjustment: 0,
  //           },
  //         ],
  //       },
  //     },
  //   },
  // })
  @ApiResponse({
    status: 201,
    description: 'Product created successfully',
    // type: ApiResponseDto<ProductDetailResponseDto>,
    headers: {
      'X-Request-ID': {
        description: 'Unique request identifier',
        schema: { type: 'string' },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden - Insufficient permissions',
    content: {
      'application/json': {
        example: {
          success: false,
          message:
            'You do not have permission to create products in this store',
          data: null,
          meta: { errorCode: 'AUTH_1003' },
        },
      },
    },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
  })
  @ApiConsumes('application/json')
  @ApiProduces('application/json')
  create(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() data: CreateProductWithVariantsDto,
    @Req() req: any,
  ): Promise<ProductModel> {
    return this.productService.create({ ...data }, vendorId, req.user?.id);
  }

  @Get('summary')
  @Permissions('product:view')
  @ApiOperation({
    summary: 'Product counts for the Products page cards',
    description: 'Live (not deleted) products by status and by type group (physical, digital, service), plus hidden, taken down and review requested.',
  })
  summary(@Param('vendorId', ParseIntPipe) vendorId: number, @Query() q: VendorProductSummaryQueryDto) {
    return this.productService.summaryByVendor(vendorId, q.store_id);
  }

  @Get()
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:view')
  async findAll(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() query: VendorProductQueryDto,
  ) {
    const page = await this.productService.findAllByVendor(vendorId, query);
    // Each product's storefront link, and whether shoppers can open it
    return { ...page, items: await withProductPublicLinks(vendorId, page.items) };
  }

  @Get(':id')
  @Permissions('product:view')
  @ApiSuccessResponse(ProductModel)
  async findOne(
    @Param('id') id: number,
    @Param('vendorId', ParseIntPipe) vendorId: number,
  ) {
    const product = await this.productService.findOneByVendor(vendorId, id);
    return (await withProductPublicLinks(vendorId, [product]))[0];
  }

  @Patch(':id')
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:update')
  update(
    @Param('id') id: number,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() data: UpdateProductDto,
    @Req() req: any,
  ): Promise<ProductModel> {
    return this.productService.update(vendorId, id, data, req.user?.id);
  }

  @Post(':id/publish')
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Publish a product (show it in the shop)',
    description:
      'Refused with 400 unless the product has a name, at least one priced variant, an image, and stock on at least one variant (or stock not tracked, or backorders allowed). Publishing an already published product changes nothing.',
  })
  publish(
    @Param('id', ParseIntPipe) id: number,
    @Param('vendorId', ParseIntPipe) vendorId: number,
  ): Promise<ProductModel> {
    return this.productService.publishProduct(id, vendorId);
  }

  @Post(':id/unpublish')
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unpublish a product (back to draft, hidden from the shop)' })
  unpublish(
    @Param('id', ParseIntPipe) id: number,
    @Param('vendorId', ParseIntPipe) vendorId: number,
  ): Promise<ProductModel> {
    return this.productService.unpublishProduct(id, vendorId);
  }

  @Post(':id/request-review')
  @Permissions('product:update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Ask Ojalanta to look again at a product it took down (after fixing it)',
  })
  requestReview(
    @Param('id', ParseIntPipe) id: number,
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Req() req: any,
  ): Promise<ProductModel> {
    return this.productService.requestReview(vendorId, id, req.user.id);
  }

  @Delete(':id')
  @ApiSuccessResponse(ProductModel)
  @Permissions('product:delete')
  async remove(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id') id: number,
    @Req() req: any,
  ): Promise<void> {
    await this.productService.deleteProduct(vendorId, id, req.user?.id);
  }
}
