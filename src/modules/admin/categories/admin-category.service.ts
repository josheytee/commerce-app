import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Op, QueryTypes, Transaction, UniqueConstraintError, fn, col, where as sqlWhere } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, CategoryModel, MediaModel } from 'src/infrastructure';
import { MediaTypeEnum } from 'src/shared';
import { MediaUploadService } from 'src/modules/vendor/media/services';
import { categoryCounts } from 'src/modules/storefront/categories/category-counts';
import { view } from 'src/modules/storefront/categories/category.service';
import type { AdminActor } from '../vendors/admin-vendor.service';
import { CreateCategoryDto, UpdateCategoryDto } from './admin-category.dto';
import { slugify } from './category-slug';

const MEDIA_ENTITY = 'category';

/**
 * Categories as platform staff manage them: every category (hidden ones
 * too), with how many vendors use each, so staff can see what a change
 * affects. Every change is written to audit_logs.
 */
@Injectable()
export class AdminCategoryService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly media: MediaUploadService,
  ) {}

  async list() {
    const all = await CategoryModel.findAll({ order: [['level', 'ASC'], ['sort_order', 'ASC'], ['name', 'ASC']] });
    const parents = new Map(all.map((c) => [c.id, c.parent_id]));
    const live = await categoryCounts(this.sequelize, parents);
    // Every vendor, whatever its status: a category in use can't be deleted.
    const rows = await this.sequelize.query<{ category_id: number; n: number }>(
      `SELECT "category_id", COUNT(*)::int AS "n" FROM "vendors"
        WHERE "deleted_at" IS NULL AND "category_id" IS NOT NULL GROUP BY "category_id"`,
      { type: QueryTypes.SELECT },
    );
    const used = new Map(rows.map((r) => [Number(r.category_id), r.n]));
    return all.map((c) => ({
      ...view(c, live.get(c.id)),
      is_active: c.is_active,
      all_vendor_count: used.get(c.id) ?? 0,
      children_count: all.filter((x) => x.parent_id === c.id).length,
      updated_at: (c as any).updatedAt ?? null,
    }));
  }

  async create(dto: CreateCategoryDto, actor: AdminActor) {
    return this.write(actor, 'category.create', async (t) => {
      await this.assertNameFree(dto.name, null, t);
      const parent = await this.validParent(dto.parent_id ?? null, null, t);
      const slug = await this.freeSlug(dto.slug || slugify(dto.name), null, t, !!dto.slug);
      const category = await CategoryModel.create(
        {
          name: dto.name,
          slug,
          description: dto.description ?? null,
          icon: dto.icon ?? null,
          parent_id: parent?.id ?? null,
          level: parent ? 1 : 0,
          sort_order: dto.sort_order ?? (await this.nextSortOrder(parent?.id ?? null, t)),
          is_active: dto.is_active ?? true,
          meta_title: dto.meta_title ?? null,
          meta_description: dto.meta_description ?? null,
          meta_keywords: dto.meta_keywords ?? null,
        } as any,
        { transaction: t },
      );
      return { category, before: null };
    });
  }

  async update(id: number, dto: UpdateCategoryDto, actor: AdminActor) {
    return this.write(actor, 'category.update', async (t) => {
      const category = await this.find(id, t);
      const before: Record<string, unknown> = { ...category.get({ plain: true }) };
      const patch: Record<string, unknown> = {};

      if (dto.name !== undefined && dto.name !== category.name) {
        await this.assertNameFree(dto.name, id, t);
        patch.name = dto.name;
      }
      if (dto.slug !== undefined) {
        // Blank makes a new one from the name
        const wanted = dto.slug || slugify((patch.name as string) ?? category.name);
        if (wanted !== category.slug) patch.slug = await this.freeSlug(wanted, id, t, !!dto.slug);
      }
      if (dto.parent_id !== undefined && dto.parent_id !== category.parent_id) {
        const parent = await this.validParent(dto.parent_id, category, t);
        patch.parent_id = parent?.id ?? null;
        patch.level = parent ? 1 : 0;
      }
      for (const key of ['description', 'icon', 'sort_order', 'is_active', 'meta_title', 'meta_description', 'meta_keywords'] as const) {
        if (dto[key] !== undefined) patch[key] = dto[key];
      }
      await category.update(patch, { transaction: t });
      return { category, before };
    });
  }

  /** Only a category no vendor uses and with no subcategories can go. */
  async remove(id: number, actor: AdminActor) {
    await this.write(actor, 'category.delete', async (t) => {
      const category = await this.find(id, t);
      const children = await CategoryModel.count({ where: { parent_id: id }, transaction: t });
      if (children > 0) {
        throw new ConflictException('Move or delete its subcategories first');
      }
      const [{ n }] = await this.sequelize.query<{ n: number }>(
        `SELECT COUNT(*)::int AS "n" FROM "vendors" WHERE "category_id" = :id AND "deleted_at" IS NULL`,
        { type: QueryTypes.SELECT, replacements: { id }, transaction: t },
      );
      if (n > 0) {
        throw new ConflictException(
          `${n} ${n === 1 ? 'business uses' : 'businesses use'} this category. Hide it instead, or move them first.`,
        );
      }
      const before: Record<string, unknown> = { ...category.get({ plain: true }) };
      await category.destroy({ transaction: t });
      return { category, before };
    });
    // The photo goes after the row is gone
    for (const m of await this.photos(id)) await this.media.remove(m);
    return { id, deleted: true };
  }

  /** Upload the category's picture, replacing the old one. */
  async setImage(id: number, file: Express.Multer.File, actor: AdminActor) {
    await this.find(id);
    const old = await this.photos(id);
    const saved = await this.media.uploadAndSave(file, MEDIA_ENTITY, id, MediaTypeEnum.CATEGORY_IMAGE, actor.userId);
    const result = await this.write(actor, 'category.image', async (t) => {
      const category = await this.find(id, t);
      const before = { image: category.image };
      await category.update({ image: saved.url }, { transaction: t });
      return { category, before };
    }).catch(async (e) => {
      await this.media.remove(saved);
      throw e;
    });
    for (const m of old) await this.media.remove(m);
    return result;
  }

  async removeImage(id: number, actor: AdminActor) {
    const result = await this.write(actor, 'category.image', async (t) => {
      const category = await this.find(id, t);
      const before = { image: category.image };
      await category.update({ image: null }, { transaction: t });
      return { category, before };
    });
    for (const m of await this.photos(id)) await this.media.remove(m);
    return result;
  }

  // ---------------------------------------------------------------------

  private async write(
    actor: AdminActor,
    action: string,
    run: (t: Transaction) => Promise<{ category: CategoryModel; before: Record<string, unknown> | null }>,
  ) {
    try {
      const category = await this.sequelize.transaction(async (t) => {
        const { category, before } = await run(t);
        await AuditLogModel.create(
          {
            user_id: actor.userId,
            action,
            entity: 'category',
            entity_id: category.id,
            ip_address: actor.ip?.slice(0, 45),
            user_agent: actor.userAgent,
            old_values: before,
            new_values: action === 'category.delete' ? null : category.toJSON(),
          } as any,
          { transaction: t },
        );
        return category;
      });
      if (action === 'category.delete') return category;
      return (await this.list()).find((c) => c.id === category.id);
    } catch (e) {
      if (e instanceof UniqueConstraintError) {
        throw new ConflictException('Another category already has that name or web address');
      }
      throw e;
    }
  }

  private async find(id: number, transaction?: Transaction) {
    const category = await CategoryModel.findByPk(id, { transaction, lock: transaction ? true : undefined });
    if (!category) throw new NotFoundException('Category not found');
    return category;
  }

  private photos(id: number) {
    return MediaModel.findAll({ where: { entity_type: MEDIA_ENTITY, entity_id: id } });
  }

  private async assertNameFree(name: string, exceptId: number | null, t: Transaction) {
    const clash = await CategoryModel.findOne({
      where: {
        [Op.and]: [
          sqlWhere(fn('lower', col('name')), name.toLowerCase()),
          ...(exceptId ? [{ id: { [Op.ne]: exceptId } }] : []),
        ],
      },
      transaction: t,
    });
    if (clash) throw new ConflictException(`There is already a category called "${clash.name}"`);
  }

  /**
   * A free slug. One the admin typed must be free; one made from the name
   * gets -2, -3, ... when taken.
   */
  private async freeSlug(wanted: string, exceptId: number | null, t: Transaction, typed: boolean) {
    const base = wanted || 'category';
    const taken = async (slug: string) =>
      !!(await CategoryModel.findOne({
        where: { slug, ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}) },
        transaction: t,
      }));
    if (!(await taken(base))) return base;
    if (typed) throw new ConflictException(`The web address "${base}" is already used by another category`);
    for (let i = 2; i < 100; i++) {
      const slug = `${base}-${i}`;
      if (!(await taken(slug))) return slug;
    }
    throw new ConflictException('Could not make a free web address; type one');
  }

  /** Subcategories sit under a main category: two levels, no loops. */
  private async validParent(parentId: number | null, self: CategoryModel | null, t: Transaction) {
    if (parentId === null) return null;
    if (self && parentId === self.id) throw new BadRequestException('A category cannot be inside itself');
    const parent = await CategoryModel.findByPk(parentId, { transaction: t });
    if (!parent) throw new BadRequestException('That main category does not exist');
    if (parent.parent_id) throw new BadRequestException('Subcategories can only go under a main category');
    if (self) {
      const children = await CategoryModel.count({ where: { parent_id: self.id }, transaction: t });
      if (children > 0) throw new BadRequestException('This category has subcategories, so it must stay a main category');
    }
    return parent;
  }

  private async nextSortOrder(parentId: number | null, t: Transaction) {
    const max = await CategoryModel.max<number, CategoryModel>('sort_order', {
      where: { parent_id: parentId === null ? { [Op.is]: null } : parentId } as any,
      transaction: t,
    });
    return (Number(max) || 0) + 1;
  }
}
