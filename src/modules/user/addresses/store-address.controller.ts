import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { VendorScope } from 'src/modules/user/permission/vendor-scope.decorator';
import {
    Controller,
    Get,
    Post,
    Put,
    Delete,
    Body,
    Param,
    Query,
    ParseIntPipe,
    DefaultValuePipe,
    HttpStatus,
    HttpCode,
  UseGuards,
} from '@nestjs/common';
import {
    ApiTags,
    ApiOperation,
    ApiResponse,
    ApiBearerAuth,
    ApiParam,
    ApiQuery,
    ApiBody,
} from '@nestjs/swagger';
import { AddressService } from './address.service';
import { CreateAddressDto, UpdateAddressDto, AddressResponseDto } from './dto';
import { AddressableTypeEnum } from 'src/shared/enums';

@ApiTags('Store Address')
@Controller('stores/:storeId/addresses')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PermissionsGuard)
@VendorScope('store', 'storeId')
export class StoreAddressController {
    constructor(private readonly addressService: AddressService) { }

    // ==================== CREATE ====================

    @Post()
    @ApiOperation({
        summary: 'Create a new address for a store',
        description: 'Creates an address for a specific store',
    })
    @ApiParam({ name: 'storeId', description: 'Store ID', type: Number })
    @ApiResponse({
        status: HttpStatus.CREATED,
        description: 'Address created successfully',
        type: AddressResponseDto,
    })
    @ApiResponse({
        status: HttpStatus.BAD_REQUEST,
        description: 'Invalid input data',
    })
    @ApiResponse({
        status: HttpStatus.NOT_FOUND,
        description: 'Store not found',
    })
    @ApiBody({ type: CreateAddressDto })
    async createStoreAddress(
        @Param('storeId', ParseIntPipe) storeId: number,
        @Body() createAddressDto: CreateAddressDto,
    ) {
        const address = await this.addressService.createAddress({
            ...createAddressDto,
            addressable_id: storeId,
            addressable_type: AddressableTypeEnum.STORE,
        });
        // The model itself (serialised by toJSON); spreading the instance
        // copied Sequelize internals and failed with a 500.
        return address;
    }

    // ==================== GET ADDRESSES ====================

    @Get()
    @ApiOperation({ summary: 'Get Store address' })
    @ApiParam({ name: 'storeId', description: 'Store ID', type: Number })
    @ApiResponse({
        status: HttpStatus.OK,
        description: 'Returns store address',
        type: [AddressResponseDto],
    })
    async getStoreAddresses(@Param('storeId', ParseIntPipe) storeId: number) {
        const addresses = await this.addressService.getAddressesByEntity(
            AddressableTypeEnum.STORE,
            storeId,
        );

        return {
            data: addresses,
            // meta: { count: addresses.length },
        };
    }

    // ==================== UPDATE ====================

    @Put(':addressId')
    @ApiOperation({ summary: 'Update a specific store address' })
    @ApiParam({ name: 'storeId', description: 'Store ID', type: Number })
    @ApiParam({ name: 'addressId', description: 'Address ID', type: Number })
    @ApiResponse({
        status: HttpStatus.OK,
        description: 'Address updated successfully',
        type: AddressResponseDto,
    })
    async updateStoreAddress(
        @Param('storeId', ParseIntPipe) storeId: number,
        @Param('addressId', ParseIntPipe) addressId: number,
        @Body() updateAddressDto: UpdateAddressDto,
    ) {
        // First verify address belongs to store
        await this.addressService.verifyAddressOwnership(
            addressId,
            AddressableTypeEnum.STORE,
            storeId,
        );

        const address = await this.addressService.updateAddress(
            addressId,
            updateAddressDto,
        );
        return {
            message: 'Store address updated successfully',
            data: address,
        };
    }

    // ==================== DELETE ====================

    @Delete(':addressId')
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: 'Delete a specific store address' })
    @ApiParam({ name: 'storeId', description: 'Store ID', type: Number })
    @ApiParam({ name: 'addressId', description: 'Address ID', type: Number })
    @ApiResponse({
        status: HttpStatus.OK,
        description: 'Address deleted successfully',
    })
    async deleteStoreAddress(
        @Param('storeId', ParseIntPipe) storeId: number,
        @Param('addressId', ParseIntPipe) addressId: number,
    ) {
        // First verify address belongs to store
        await this.addressService.verifyAddressOwnership(
            addressId,
            AddressableTypeEnum.STORE,
            storeId,
        );

        return this.addressService.deleteAddress(addressId);
    }
}
