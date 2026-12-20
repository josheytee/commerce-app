import { VendorModel } from 'src/infrastructure/database/models';
import { storePublicLink } from 'src/modules/public-links/public-status';
import { OwnedChildren } from 'src/modules/user/permission/vendor-scope.decorator';
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
  UseGuards,
  Req,
  ParseIntPipe,
} from '@nestjs/common';
import { StoreService } from './store.service';

import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { CreateStoreDto, UpdateStoreDto } from './dto';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiSuccessResponse } from 'src/shared/dto/common/api.response';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { ProductModel, StoreModel } from 'src/infrastructure';
import { ProductService } from '../products/services';
import { AuthenticatedRequest } from 'src/modules/auth';

@ApiBearerAuth()
@ApiTags('Vendor - Stores')
@Controller('vendors/:vendorId/stores')
@UseGuards(TokenAuthGuard, PermissionsGuard)
@OwnedChildren({ from: 'store', param: 'id' })
export class StoreController {
  constructor(
    private readonly storeService: StoreService,
    private readonly productService: ProductService,
  ) { }

  @Post()
  @Permissions('store:create')
  @ApiSuccessResponse(StoreModel)
  create(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Body() data: CreateStoreDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<StoreModel> {
    return this.storeService.create({
      ...data,
      vendor_id: vendorId,
    });
  }

  @Get()
  @Permissions('store:view')
  @ApiSuccessResponse(StoreModel)
  async findAll(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Req() req: AuthenticatedRequest,
  ) {
    const [stores, vendor] = await Promise.all([
      this.storeService.findAllByVendorId(vendorId),
      VendorModel.findByPk(vendorId, { attributes: ['id', 'slug', 'status'] }),
    ]);
    // Each store's link: the shop page, showing that store
    return stores.map((s) => ({ ...s.toJSON(), public_link: vendor ? storePublicLink(vendor, s) : null }));
  }

  @Get(':id')
  @Permissions('store:view')
  @ApiSuccessResponse(StoreModel)
  findOne(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) storeId: number,
  ): Promise<StoreModel> {
    return this.storeService.findOneByVendorId(vendorId, storeId);
  }

  @Get(':id/products')
  @Permissions('store:view')
  @ApiSuccessResponse(ProductModel)
  async findOneProducts(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) storeId: number,
  ): Promise<ProductModel[]> {
    return (await this.productService.findAllByStore(storeId)).rows;
  }

  @Patch(':id')
  @Permissions('store:update')
  @ApiSuccessResponse(StoreModel)
  update(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) storeId: number,
    @Body() data: UpdateStoreDto,
  ): Promise<StoreModel> {
    return this.storeService.updateByVendor(vendorId, storeId, data);
  }

  @Delete(':id')
  @Permissions('store:delete')
  @ApiSuccessResponse(StoreModel)
  remove(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Param('id', ParseIntPipe) storeId: number,
  ): Promise<void> {
    return this.storeService.removeByVendorId(vendorId, storeId);
  }
}
