import { claimSlug, recordSlugChange, releaseOldSlug } from 'src/modules/public-links/public-slug';
import { StoreStatusEnum } from 'src/shared';
import { StoreRepository } from './store.repository';
import { CreateStoreDto } from './dto';
import { Sequelize } from 'sequelize-typescript';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { AddressModel, ProductModel, StoreModel } from 'src/infrastructure';
import { AddressableTypeEnum } from 'src/shared';
import { Op } from 'sequelize';
import { OrderModel } from 'src/infrastructure/database/models/order.model';
import { OPEN_ORDER_STATUSES } from 'src/infrastructure/database/repositories/order-item.repository';
// import { VendorRepository } from '../onboarding/vendor.repository';
@Injectable()
export class StoreService {
  constructor(
    private storeRepository: StoreRepository,
    // private vendorRepository: VendorRepository,
    private sequelize: Sequelize,
  ) { }

  async create(createStoreDto: CreateStoreDto & { vendor_id: number }): Promise<StoreModel> {
    // Check if vendor already exists
    const transaction = await this.sequelize.transaction();
    try {
      const slug = await claimSlug('store', createStoreDto.slug, createStoreDto.name ?? '', { transaction });
      await releaseOldSlug('store', slug, transaction);
      const store = await this.storeRepository.createWithTransaction(
        {
          ...sanitizeStoreInput(createStoreDto),
          slug,
          vendor_id: createStoreDto.vendor_id,
          is_verified: false,
          is_featured: false,
        },
        transaction,
      );

      // 4. Commit transaction
      await transaction.commit();

      // 5. Return vendor with relationships
      return this.storeRepository.findById(store.id);
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  async findAllByUserId(id: number): Promise<StoreModel[]> {
    try {
      // Validate input
      if (!id || id <= 0) {
        throw new BadRequestException('Invalid user ID');
      }

      // Direct query through associations
      const stores = await this.storeRepository.findAllByUserId(id);

      return stores;
    } catch (error) {
      console.error(`Error finding stores for user ${id}:`, error.message);
      throw new InternalServerErrorException('Failed to retrieve stores');
    }
  }

  async findAllByVendorId(id: number): Promise<StoreModel[]> {
    try {
      // Validate input
      if (!id || id <= 0) {
        throw new BadRequestException('Invalid vendor ID');
      }

      // Direct query through associations
      const stores = await this.storeRepository.findAllByVendorId(id);

      return stores;
    } catch (error) {
      console.error(`Error finding stores for vendor ${id}:`, error.message);
      throw new InternalServerErrorException('Failed to retrieve stores');
    }
  }

  async findOne(id: number): Promise<StoreModel> {
    const store = await this.storeRepository.findById(id);
    if (!store) {
      throw new NotFoundException('Store not found');
    }
    return store;
  }

  async findOneByVendorId(
    vendorId: number,
    storeId: number,
  ): Promise<StoreModel> {
    const store = await this.storeRepository.findOneByVendorId(
      vendorId,
      storeId,
    );
    if (!store) {
      throw new NotFoundException('Store not found');
    }
    return store;
  }

  async update(id: number, data: Partial<StoreModel>): Promise<StoreModel> {
    const [affectedCount, [updatedVendor]] = await this.storeRepository.update(
      id,
      sanitizeStoreInput(data),
    );
    if (affectedCount === 0) {
      throw new NotFoundException('Store not found');
    }
    return updatedVendor;
  }

  async updateByVendor(
    vendorId: number,
    storeId: number,
    data: Partial<StoreModel>,
  ): Promise<StoreModel> {
    const store = await this.findOneByVendorId(vendorId, storeId);

    const changes: any = sanitizeStoreInput(data);
    // A suspended store stays suspended until the platform lifts it.
    if (store.status === StoreStatusEnum.SUSPENDED) delete changes.status;
    // The main address can only be one of this store's own addresses: an
    // id from the request is never trusted to point anywhere else.
    if ((data as any).address_id !== undefined) {
      const addressId = (data as any).address_id;
      if (addressId !== null) await assertStoreOwnsAddress(store.id, Number(addressId));
      changes.address_id = addressId;
    }
    await StoreModel.sequelize!.transaction(async (transaction) => {
      if (changes.slug !== undefined) {
        const slug = await claimSlug('store', String(changes.slug ?? ''), store.name, { excludeId: store.id, transaction });
        if (slug === store.slug) delete changes.slug;
        else {
          await recordSlugChange('store', store.id, store.slug, slug, transaction);
          changes.slug = slug;
        }
      }
      await store.update(changes, { transaction });
    });

    return store;
  }

  /**
   * Close a store: it is soft-deleted (orders keep their history) and its
   * products are taken off the storefront.
   */
  async removeByVendorId(vendorId: number, storeId: number): Promise<void> {
    const store = await this.findOneByVendorId(vendorId, storeId);
    // Customers are still waiting on these: finish or cancel them first.
    const open = await OrderModel.count({
      where: { store_id: store.id, status: { [Op.in]: OPEN_ORDER_STATUSES } },
    });
    if (open > 0) {
      throw new ConflictException(
        `This store has ${open} unfinished order${open === 1 ? '' : 's'}. Complete or cancel them before closing it.`,
      );
    }
    await StoreModel.sequelize!.transaction(async (transaction) => {
      await ProductModel.update(
        { is_active: false },
        { where: { store_id: store.id }, transaction },
      );
      await store.destroy({ transaction });
    });
  }
}

/**
 * Store fields a vendor must never set directly: verification, featuring and
 * ownership are platform-controlled, and address_id is only accepted through
 * the ownership check in updateByVendor (store addresses are otherwise linked
 * by POST /stores/:storeId/addresses).
 */
const STORE_PROTECTED_FIELDS = [
  'id',
  'vendor_id',
  'address_id',
  'is_verified',
  'is_featured',
  'created_at',
  'updated_at',
  'deleted_at',
] as const;

function sanitizeStoreInput<T extends object>(data: T): Partial<T> & { status?: any } {
  const copy: any = { ...data };
  for (const field of STORE_PROTECTED_FIELDS) delete copy[field];
  if (copy.status === StoreStatusEnum.SUSPENDED) {
    throw new BadRequestException('Only the platform can suspend a store');
  }
  return copy;
}

async function assertStoreOwnsAddress(storeId: number, addressId: number): Promise<void> {
  const owned = await AddressModel.unscoped().count({
    where: { id: addressId, addressable_type: AddressableTypeEnum.STORE, addressable_id: storeId },
  });
  if (!owned) {
    throw new BadRequestException("That address isn't one of this store's addresses");
  }
}
