import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ProductModel } from 'src/infrastructure/database/models/product.model';
import { CreateSectionDto, UpdateSectionDto } from './dto';
import { SectionModel } from 'src/infrastructure';
import { SectionRepository } from 'src/infrastructure/database/repositories';
import { StringUtils } from 'src/shared/utils';

@Injectable()
export class StoreSectionService {
  constructor(private readonly sectionRepository: SectionRepository) { }

  async create(data: CreateSectionDto & { store_id: number }): Promise<SectionModel> {
    await this.assertParentInStore(data.parent_id, data.store_id);
    return this.sectionRepository.create({
      ...data,
      slug: data.slug || StringUtils.slugify(data.name),
    });
  }

  async findOneByStore(
    id: number,
    storeId: number,
    vendorId: number,
  ): Promise<SectionModel> {
    return this.sectionRepository.findOneByStore(storeId, id);
  }

  async findAllByStore(
    storeId: number,
    vendorId: number,
  ): Promise<SectionModel[]> {
    return this.sectionRepository.findByStore(storeId, vendorId);
  }

  async findOne(id: number): Promise<SectionModel> {
    const section = await this.sectionRepository.findOne({ where: { id } });
    if (!section)
      throw new NotFoundException(`Section with id ${id} not found`);
    return section;
  }

  async updateByStore(
    storeId: number,
    sectionId: number,
    data: UpdateSectionDto,
  ): Promise<SectionModel> {
    const section = await this.sectionRepository.findOneByStore(
      storeId,
      sectionId,
    );
    if (!section)
      throw new NotFoundException(`Section with id ${sectionId} not found`);

    // A section stays in its store: the store comes from the URL, never the
    // body (the DTO has no store_id, so the whitelist strips one).
    const changes: UpdateSectionDto = { ...data };
    if (changes.parent_id !== undefined && changes.parent_id !== null) {
      if (changes.parent_id === sectionId) {
        throw new BadRequestException('A section cannot be its own parent');
      }
      await this.assertParentInStore(changes.parent_id, storeId);
    }
    if (changes.name && !changes.slug) changes.slug = StringUtils.slugify(changes.name);
    return section.update(changes);
  }

  /** A parent section must be one of the same store's sections. */
  private async assertParentInStore(parentId: number | null | undefined, storeId: number) {
    if (parentId === undefined || parentId === null) return;
    const parent = await this.sectionRepository.findOneByStore(storeId, parentId);
    if (!parent) throw new BadRequestException('The parent section must belong to the same store');
  }

  async removeByStore(storeId: number, sectionId: number): Promise<void> {
    const section = await this.sectionRepository.findOneByStore(
      storeId,
      sectionId,
    );
    if (!section)
      throw new NotFoundException(`Section with id ${sectionId} not found`);

    // Products would be left pointing at a deleted section.
    const products = await ProductModel.count({ where: { section_id: sectionId } });
    if (products > 0) {
      throw new ConflictException(
        `This section still has ${products} product${products === 1 ? '' : 's'}. Move or delete them first.`,
      );
    }
    await section.destroy();
  }
}
