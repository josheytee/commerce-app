import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import {
  QueryTypes,
  Sequelize,
  Transaction,
  UniqueConstraintError,
  literal,
} from 'sequelize';
import { ProductModel } from 'src/infrastructure/database/models/product.model';
import { SectionProductModel } from 'src/infrastructure/database/models/section-product.model';
import { SectionModel } from 'src/infrastructure';
import { SectionRepository } from 'src/infrastructure/database/repositories';
import {
  CreateSectionDto,
  ReorderSectionProductsDto,
  ReorderSectionsDto,
  SectionProductIdsDto,
  SectionProductsQueryDto,
  UpdateSectionDto,
} from './dto';
import { MEMBER_ORDER, PRODUCT_IMAGE, PUBLIC_PRODUCT } from './section-sql';
import { MediaUploadService } from 'src/modules/vendor/media/services/media-upload.service';
import { MediaTypeEnum } from 'src/shared';

/** A clean URL slug from a name: "New Arrivals!" → "new-arrivals". */
export const sectionSlug = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90) || 'section';

@Injectable()
export class StoreSectionService {
  constructor(
    private readonly sectionRepository: SectionRepository,
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly media: MediaUploadService,
  ) {}

  // ============================================================
  // Sections
  // ============================================================

  async create(
    data: CreateSectionDto & { store_id: number },
  ): Promise<SectionModel> {
    await this.assertParentInStore(data.parent_id, data.store_id);
    const slug =
      data.slug ?? (await this.freeSlug(data.store_id, sectionSlug(data.name)));
    // New sections go last.
    const [{ next }] = await this.sequelize.query<{ next: number }>(
      `SELECT COALESCE(MAX("sort_order"), 0) + 1 AS next FROM "sections" WHERE "store_id" = :store AND "deleted_at" IS NULL`,
      { replacements: { store: data.store_id }, type: QueryTypes.SELECT },
    );
    try {
      return await this.sectionRepository.create({
        ...data,
        slug,
        sort_order: Number(next),
      });
    } catch (e) {
      throw this.slugTaken(e, slug);
    }
  }

  async findOneByStore(id: number, storeId: number): Promise<SectionModel> {
    const section = await SectionModel.findOne({
      where: { id, store_id: storeId },
      attributes: { include: this.countAttributes() },
    });
    if (!section)
      throw new NotFoundException(`Section with id ${id} not found`);
    return section;
  }

  /** The store's sections in display order, with how many products each has and shows. */
  async findAllByStore(storeId: number): Promise<SectionModel[]> {
    return SectionModel.findAll({
      where: { store_id: storeId },
      attributes: { include: this.countAttributes() },
      order: [
        ['sort_order', 'ASC'],
        ['name', 'ASC'],
        ['id', 'ASC'],
      ],
    });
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
    // The slug is the section's address: it only changes when asked.
    try {
      await section.update(changes);
    } catch (e) {
      throw this.slugTaken(e, changes.slug ?? section.slug);
    }
    return this.findOneByStore(sectionId, storeId);
  }

  /** Store an uploaded image and make it the section's cover. */
  async uploadCover(
    storeId: number,
    sectionId: number,
    file: Express.Multer.File,
    userId: number,
  ) {
    const section = await this.sectionRepository.findOneByStore(
      storeId,
      sectionId,
    );
    if (!section)
      throw new NotFoundException(`Section with id ${sectionId} not found`);
    const media = await this.media.uploadAndSave(
      file,
      'section',
      sectionId,
      MediaTypeEnum.SECTION_IMAGE,
      userId,
    );
    await section.update({ cover: media.url });
    return this.findOneByStore(sectionId, storeId);
  }

  /** Set the store's section order: every section of the store, once. */
  async reorder(storeId: number, dto: ReorderSectionsDto) {
    return this.sequelize.transaction(async (t) => {
      const rows = await SectionModel.findAll({
        where: { store_id: storeId },
        attributes: ['id'],
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      const ids = new Set(rows.map((r) => r.id));
      if (
        dto.section_ids.length !== ids.size ||
        dto.section_ids.some((id) => !ids.has(id))
      ) {
        throw new BadRequestException(
          "List every one of this store's sections, once each",
        );
      }
      await this.sequelize.query(
        `UPDATE "sections" s SET "sort_order" = v.pos, "updated_at" = NOW()
           FROM unnest(ARRAY[:ids]::int[]) WITH ORDINALITY AS v(id, pos)
          WHERE s."id" = v.id AND s."store_id" = :store`,
        {
          replacements: { ids: dto.section_ids, store: storeId },
          transaction: t,
        },
      );
      return { section_ids: dto.section_ids };
    });
  }

  /** Not while it is products' main section; its other memberships go with it. Products are never deleted. */
  async removeByStore(storeId: number, sectionId: number): Promise<void> {
    const section = await this.sectionRepository.findOneByStore(
      storeId,
      sectionId,
    );
    if (!section)
      throw new NotFoundException(`Section with id ${sectionId} not found`);

    // Products would be left pointing at a deleted section.
    const products = await ProductModel.count({
      where: { section_id: sectionId },
    });
    if (products > 0) {
      throw new ConflictException(
        `This section is the main section of ${products} product${products === 1 ? '' : 's'}. Give them another main section first, or turn the section off instead.`,
      );
    }
    await this.sequelize.transaction(async (transaction) => {
      await SectionProductModel.destroy({
        where: { section_id: sectionId },
        transaction,
      });
      await section.destroy({ transaction });
    });
  }

  // ============================================================
  // Products in a section
  // ============================================================

  /** The section's products in its order, with whether customers can see each. */
  async products(
    storeId: number,
    sectionId: number,
    q: SectionProductsQueryDto,
  ) {
    await this.findOneByStore(sectionId, storeId);
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const where = [`sp."section_id" = :section`, `p."deleted_at" IS NULL`];
    const replacements: Record<string, unknown> = {
      section: sectionId,
      limit,
      offset: (page - 1) * limit,
    };
    if (q.search) {
      where.push(`p."name" ILIKE :search`);
      replacements.search = `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    }
    const rows = await this.sequelize.query<any>(
      `SELECT p."id", p."name", p."slug", p."status", p."is_active", p."removed_at", p."product_type",
              p."min_variant_price", p."max_variant_price", sp."sort_order" AS position,
              (p."section_id" = sp."section_id") AS is_main,
              (${PUBLIC_PRODUCT}) AS is_public,
              ${PRODUCT_IMAGE} AS image,
              COUNT(*) OVER() AS total
         FROM "section_products" sp
         JOIN "products" p ON p."id" = sp."product_id"
        WHERE ${where.join(' AND ')}
        ORDER BY ${MEMBER_ORDER}
        LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    );
    const total = rows.length
      ? Number(rows[0].total)
      : await this.memberCount(sectionId, replacements, where);
    return {
      items: rows.map(({ removed_at, ...r }) => ({
        ...r,
        total: undefined,
        position: Number(r.position),
        is_main: Boolean(r.is_main),
        is_public: Boolean(r.is_public),
        taken_down: removed_at !== null,
      })),
      meta: {
        currentPage: page,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        totalItems: total,
        itemsPerPage: limit,
      },
    };
  }

  /** Add products at the end, in the order given. Only this store's products; already-in ones are left where they are. */
  async addProducts(
    storeId: number,
    sectionId: number,
    dto: SectionProductIdsDto,
  ) {
    return this.sequelize.transaction(async (t) => {
      await this.lockSection(storeId, sectionId, t);
      await this.assertStoreProducts(storeId, dto.product_ids, t);
      const [rows] = (await this.sequelize.query(
        `INSERT INTO "section_products" ("section_id", "product_id", "sort_order", "created_at", "updated_at")
         SELECT :section, v.id,
                COALESCE((SELECT MAX("sort_order") FROM "section_products" WHERE "section_id" = :section), 0) + v.pos,
                NOW(), NOW()
           FROM unnest(ARRAY[:ids]::int[]) WITH ORDINALITY AS v(id, pos)
         ON CONFLICT ("section_id", "product_id") DO NOTHING
         RETURNING "product_id"`,
        {
          replacements: { section: sectionId, ids: dto.product_ids },
          transaction: t,
        },
      )) as [Array<{ product_id: number }>, unknown];
      const added = rows.map((r) => r.product_id);
      return {
        added,
        already_in: dto.product_ids.filter((id) => !added.includes(id)),
      };
    });
  }

  /** Take products out of the section. Never touches the products; refused for a product's main section. */
  async removeProducts(
    storeId: number,
    sectionId: number,
    dto: SectionProductIdsDto,
  ) {
    return this.sequelize.transaction(async (t) => {
      await this.lockSection(storeId, sectionId, t);
      const main = await ProductModel.findAll({
        where: { id: dto.product_ids, section_id: sectionId },
        attributes: ['id', 'name'],
        transaction: t,
      });
      if (main.length) {
        throw new ConflictException(
          `This is the main section of ${main.map((p) => p.name).join(', ')}. Change the main section on the product instead.`,
        );
      }
      const removed = await SectionProductModel.destroy({
        where: { section_id: sectionId, product_id: dto.product_ids },
        transaction: t,
      });
      return { removed };
    });
  }

  /** Set the order of the section's products: every product in it, once. */
  async reorderProducts(
    storeId: number,
    sectionId: number,
    dto: ReorderSectionProductsDto,
  ) {
    return this.sequelize.transaction(async (t) => {
      await this.lockSection(storeId, sectionId, t);
      const rows = await SectionProductModel.findAll({
        where: { section_id: sectionId },
        attributes: ['product_id'],
        transaction: t,
      });
      const ids = new Set(rows.map((r) => r.product_id));
      if (
        dto.product_ids.length !== ids.size ||
        dto.product_ids.some((id) => !ids.has(id))
      ) {
        throw new BadRequestException(
          'List every product in this section, once each',
        );
      }
      await this.sequelize.query(
        `UPDATE "section_products" sp SET "sort_order" = v.pos, "updated_at" = NOW()
           FROM unnest(ARRAY[:ids]::int[]) WITH ORDINALITY AS v(id, pos)
          WHERE sp."section_id" = :section AND sp."product_id" = v.id`,
        {
          replacements: { ids: dto.product_ids, section: sectionId },
          transaction: t,
        },
      );
      return { product_ids: dto.product_ids };
    });
  }

  // ============================================================
  // Helpers
  // ============================================================

  private countAttributes(): [ReturnType<typeof literal>, string][] {
    const members = `FROM "section_products" sp JOIN "products" p ON p."id" = sp."product_id" WHERE sp."section_id" = "SectionModel"."id"`;
    return [
      [
        literal(`(SELECT COUNT(*)::int ${members} AND p."deleted_at" IS NULL)`),
        'product_count',
      ],
      [
        literal(`(SELECT COUNT(*)::int ${members} AND ${PUBLIC_PRODUCT})`),
        'public_product_count',
      ],
    ];
  }

  private async memberCount(
    sectionId: number,
    replacements: Record<string, unknown>,
    where: string[],
  ) {
    const [{ n }] = await this.sequelize.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM "section_products" sp JOIN "products" p ON p."id" = sp."product_id" WHERE ${where.join(' AND ')}`,
      {
        replacements: { ...replacements, section: sectionId },
        type: QueryTypes.SELECT,
      },
    );
    return Number(n);
  }

  /** The section, locked so concurrent changes to its products queue up. 404 when not this store's. */
  private async lockSection(
    storeId: number,
    sectionId: number,
    t: Transaction,
  ) {
    const section = await SectionModel.findOne({
      where: { id: sectionId, store_id: storeId },
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!section)
      throw new NotFoundException(`Section with id ${sectionId} not found`);
    return section;
  }

  /** Every product must be this store's (so this business's) and not deleted. */
  private async assertStoreProducts(
    storeId: number,
    ids: number[],
    t: Transaction,
  ) {
    const found = await ProductModel.findAll({
      where: { id: ids, store_id: storeId },
      attributes: ['id'],
      transaction: t,
    });
    if (found.length !== ids.length) {
      const ok = new Set(found.map((p) => p.id));
      throw new BadRequestException(
        `Not this store's products: ${ids.filter((id) => !ok.has(id)).join(', ')}. Nothing was added.`,
      );
    }
  }

  /** base, base-2, base-3 … : the first slug no section of the store uses (deleted ones included). */
  private async freeSlug(storeId: number, base: string) {
    const rows = await this.sequelize.query<{ slug: string }>(
      `SELECT "slug" FROM "sections" WHERE "store_id" = :store AND ("slug" = :base OR "slug" LIKE :like)`,
      {
        replacements: { store: storeId, base, like: `${base}-%` },
        type: QueryTypes.SELECT,
      },
    );
    const taken = new Set(rows.map((r) => r.slug));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++)
      if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  }

  private slugTaken(e: unknown, slug: string) {
    if (e instanceof UniqueConstraintError) {
      return new ConflictException(
        `Another section in this store already uses the link "${slug}"`,
      );
    }
    return e;
  }

  /** A parent section must be one of the same store's sections. */
  private async assertParentInStore(
    parentId: number | null | undefined,
    storeId: number,
  ) {
    if (parentId === undefined || parentId === null) return;
    const parent = await this.sectionRepository.findOneByStore(
      storeId,
      parentId,
    );
    if (!parent)
      throw new BadRequestException(
        'The parent section must belong to the same store',
      );
  }
}
