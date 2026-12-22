import { vendorPublicLink } from 'src/modules/public-links/public-status';
import { checkVendorSlug, claimSlug, recordSlugChange, releaseOldSlug } from 'src/modules/public-links/public-slug';
import { AuditLogModel } from 'src/infrastructure';
import { OWNER_ROLE_ID } from 'src/modules/user/permission/permissions.guard';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { VendorRepository } from '../../../infrastructure/database/repositories/vendor.repository';
import {
  VendorModel,
  MediaModel,
  UserModel,
  CategoryModel,
  ProductModel,
  StoreModel,
} from 'src/infrastructure';
import { Sequelize } from 'sequelize-typescript';
import { RoleRepository } from '../../user/role/role.repository';
import { UserVendorRoleRepository } from '../../user/user-vendor-role/user-vendor-role.repository';
import {
  CreateVendorDto,
  stripVendorProtectedFields,
  VendorFilterDto,
  VendorListResponseDto,
} from './dto';
import { VendorStatusEnum } from 'src/shared';
import { MediaRepository } from 'src/infrastructure/database/repositories';

@Injectable()
export class VendorService {
  constructor(
    private vendorRepository: VendorRepository,
    private roleRepository: RoleRepository,
    private mediaRepository: MediaRepository,
    private userVendorRoleRepository: UserVendorRoleRepository,
    private _sequelize: Sequelize,
  ) { }

  async create(
    createVendorDto: Partial<CreateVendorDto>,
  ): Promise<VendorModel> {
    await this.assertCategory(createVendorDto.category_id);
    // Check if vendor already exists
    const transaction = await this._sequelize.transaction();
    try {
      // const existingVendor = await this.vendorRepository.findByUserId(
      //   createVendorDto.user_id,
      // );

      // if (existingVendor.length) {
      //   throw new Error('User already has a vendor account');
      // }
      const vendorData = {
        // Protected fields are stripped below, then set to safe defaults.
        //   business_name: createVendorDto.business_name,
        //   business_phone: createVendorDto.business_phone,
        //   business_email: createVendorDto.business_email,
        //   business_description: createVendorDto.business_description,
        //   business_short_description: createVendorDto.business_short_description,
        //   business_address: createVendorDto.business_address,
        //   business_website: createVendorDto.business_website,
        //   logo_url: createVendorDto.logo_url,
        //   cover_image_url: createVendorDto.cover_image_url,
        //   rating_average: createVendorDto.rating_average || 0,
        //   total_ratings: createVendorDto.total_ratings || 0,
        //   total_reviews: createVendorDto.total_reviews || 0,
        //   business_hours: createVendorDto.business_hours || {},
        //   social_media: createVendorDto.social_media || {},
        //   business_services: createVendorDto.business_services || [],
        payment_methods: createVendorDto.payment_methods || [],
        //   delivery_options: createVendorDto.delivery_options || [],
        //   status: createVendorDto.status || 'pending',
        //   is_verified: createVendorDto.is_verified || false,
        //   tax_id: createVendorDto.tax_id,
        //   registration_number: createVendorDto.registration_number,
        //   settings: createVendorDto.settings || {},
        //   metadata: createVendorDto.metadata || {},
        //   user_id: createVendorDto.user_id,
        //   category_id: createVendorDto.category_id,
        ...stripVendorProtectedFields(createVendorDto),
        user_id: createVendorDto.user_id,
        status: VendorStatusEnum.PENDING,
        is_verified: false,
      };

      // Remove undefined values
      Object.keys(vendorData).forEach((key) => {
        if (vendorData[key] === undefined) {
          delete vendorData[key];
        }
      });


      (vendorData as any).slug = await claimSlug(
        'vendor',
        createVendorDto.slug,
        createVendorDto.business_name ?? '',
        { transaction },
      );
      await releaseOldSlug('vendor', (vendorData as any).slug, transaction);

      const vendor = await this.vendorRepository.createWithTransaction(
        vendorData,
        transaction,
      );

      // 3. 🔑 ATTACH OWNER ROLE - This is where it belongs!
      const ownerRole = await this.roleRepository.findOne({
        where: { id: OWNER_ROLE_ID },
        transaction,
      });

      if (!ownerRole) {
        throw new BadRequestException(
          'Owner role not found. Please seed roles first.',
        );
      }

      await this.userVendorRoleRepository.createWithTransaction(
        {
          user_id: createVendorDto.user_id,
          vendor_id: vendor.id,
          role_id: ownerRole.id,
        },
        transaction,
      );

      // 4. Commit transaction
      await transaction.commit();

      // 5. Return vendor with relationships
      return this.vendorRepository.findById(vendor.id);
    } catch (error) {
      // console.error('Detailed SQL Error:', {
      //   message: error.message,
      //   sql: error.sql,
      //   parameters: error.parameters,
      //   original: error.original,
      // });
      await transaction.rollback();
      throw error;
    }
  }

  async findVendorsWithFilters(
    options: VendorFilterDto,
  ): Promise<VendorListResponseDto> {
    return this.vendorRepository.findVendorsWithFilters(options);
  }

  async getVendor(id: number): Promise<VendorModel> {
    const vendor = await this.vendorRepository.findPublicProfile(id);
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
    return vendor;
  }

  /** The business for its own members (any status, with contact details). */
  async getMemberProfile(id: number): Promise<VendorModel> {
    const vendor = await this.vendorRepository.findMemberProfile(id);
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
    // Why Ojalanta rejected or suspended it, so the business knows what to fix
    if (vendor.status === 'rejected' || vendor.status === 'suspended') {
      const decision = await AuditLogModel.findOne({
        where: { entity: 'vendor', entity_id: id, action: vendor.status === 'rejected' ? 'vendor.reject' : 'vendor.suspend' },
        order: [['created_at', 'DESC'], ['id', 'DESC']],
      });
      vendor.setDataValue('status_reason' as any, (decision?.new_values as any)?.reason ?? null);
    }
    // The shop's storefront link, and whether shoppers can open it yet
    vendor.setDataValue('public_link' as any, vendorPublicLink(vendor));
    return vendor;
  }

  async getVendorBySlug(slug: string): Promise<VendorModel> {
    const vendor = await this.vendorRepository.findPublicProfileBySlug(slug);
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
    return vendor;
  }

  async setAsDefault(userId: number, vendorId: number): Promise<VendorModel> {
    // Check if vendor exists and belongs to user
    const vendor = await this.vendorRepository.findById(vendorId);

    if (!vendor) {
      throw new NotFoundException(`Vendor with ID ${vendorId} not found`);
    }

    if (vendor.user_id !== userId) {
      throw new ForbiddenException('You do not own this vendor');
    }

    // If it's already default, just return it
    if (vendor.is_default) {
      return vendor;
    }

    // Set as default
    const updatedVendor = await this.vendorRepository.setAsDefault(
      userId,
      vendorId,
    );

    if (!updatedVendor) {
      throw new Error('Failed to set vendor as default');
    }

    return updatedVendor;
  }

  async getDefaultVendor(userId: number): Promise<VendorModel | null> {
    return this.vendorRepository.getDefaultVendor(userId);
  }

  async findVendorsByUserId(userId: number): Promise<VendorModel[]> {
    const vendors = await this.vendorRepository.findByUserId(userId);
    // if (!vendors) {
    //   throw new NotFoundException('Vendors not found');
    // }
    return vendors;
  }

  async findById(id: number): Promise<VendorModel> {
    const vendor = await this.vendorRepository.findOne({
      where: { id },
      include: [
        { model: MediaModel, as: 'logo' }, // Single logo
        { model: UserModel, as: 'user' },
        { model: CategoryModel, as: 'category' },
      ],
    });

    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }

    return vendor; // Returns VendorModel with vendor.logo (single object)
  }

  async update(id: number, data: Partial<VendorModel>): Promise<VendorModel> {
    if (data.category_id !== undefined && data.category_id !== null) {
      const current = await VendorModel.findByPk(id, { attributes: ['id', 'category_id'] });
      // Keeping a category staff have since hidden is fine; moving to one is not
      if (current?.category_id !== Number(data.category_id)) await this.assertCategory(data.category_id);
    }
    const changes = stripVendorProtectedFields(data) as Partial<VendorModel>;
    return this._sequelize.transaction(async (transaction) => {
      // A new web address: links to the old one keep working
      if (changes.slug !== undefined) {
        const current = await VendorModel.findByPk(id, { attributes: ['id', 'slug', 'business_name'], transaction });
        if (!current) throw new NotFoundException('VendorModel not found');
        // The vendor picked it: say so when it can't be had, rather than add "-2"
        const check = await checkVendorSlug(id, String(changes.slug ?? ''), transaction);
        if (!check.available) {
          const message = check.suggestion
            ? `${check.reason} Try "${check.suggestion}".`
            : (check.reason as string);
          const errors = [{ field: 'slug', message, suggestion: check.suggestion }];
          if (check.suggestion) throw new ConflictException({ message, errors });
          throw new BadRequestException({ message, errors });
        }
        if (check.is_current) delete changes.slug;
        else {
          changes.slug = check.slug;
          await recordSlugChange('vendor', id, current.slug, check.slug, transaction);
        }
      }
      const [affectedCount, [updatedVendor]] = await VendorModel.update(changes as any, {
        where: { id },
        returning: true,
        transaction,
      });
      if (affectedCount === 0) {
        throw new NotFoundException('VendorModel not found');
      }
      return updatedVendor;
    });
  }

  /** A business can only pick a category that exists and is shown. */
  private async assertCategory(categoryId: number | null | undefined): Promise<void> {
    if (categoryId === undefined || categoryId === null) return;
    const category = await CategoryModel.findOne({
      where: { id: Number(categoryId), is_active: true },
      attributes: ['id'],
    });
    if (!category) throw new BadRequestException('Choose one of the listed categories');
  }

  /**
   * Closes a vendor: its products leave the storefront and it and its
   * stores are soft-deleted. Nothing is erased, so orders, payouts and
   * the audit trail keep their vendor.
   */
  async delete(id: number): Promise<void> {
    await this._sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!vendor) throw new NotFoundException('Vendor not found');
      await ProductModel.update({ is_active: false }, { where: { vendor_id: id }, transaction });
      await StoreModel.destroy({ where: { vendor_id: id }, transaction });
      await vendor.destroy({ transaction });
    });
  }

  // Transaction example
  async createVendorWithStores(
    vendorData: Partial<VendorModel>,
    storesData: any[],
  ): Promise<VendorModel> {
    const transaction = await this._sequelize.transaction();

    try {
      // Create vendor within transaction
      const vendor = await this.vendorRepository.createWithTransaction(
        vendorData,
        transaction,
      );

      // Create stores (you'd have a store repository)
      // await this.storeRepository.createWithTransaction(...);

      await transaction.commit();
      return vendor;
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  // async generateApiKey(vendorId: number): Promise<string> {
  //   const apiKey = crypto.randomBytes(32).toString('hex');
  //   await VendorModel.update({ api_key: apiKey }, { where: { id: vendorId } });
  //   return apiKey;
  // }

  async getVendorStats(id: number): Promise<any> {
    const vendor = await this.vendorRepository.findById(id, {
      include: [
        {
          association: 'stores',
          attributes: ['id', 'name'],
        },
      ],
    });

    if (!vendor) {
      throw new NotFoundException('VendorModel not found');
    }

    return {
      totalStores: vendor.stores?.length || 0,
      businessName: vendor.business_name,
    };
  }
}
