import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { CategoryModel } from 'src/infrastructure';
import { categoryCounts, CategoryCounts } from './category-counts';

/** What the storefront gets for a category. */
export interface PublicCategory extends CategoryCounts {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  image: string | null;
  parent_id: number | null;
  level: number;
  sort_order: number;
  meta_title: string | null;
  meta_description: string | null;
  meta_keywords: string | null;
}

const ORDER: any = [
  ['sort_order', 'ASC'],
  ['name', 'ASC'],
];

@Injectable()
export class CategoryService {
  constructor(
    @InjectModel(CategoryModel) private readonly categories: typeof CategoryModel,
    private readonly sequelize: Sequelize,
  ) {}

  /**
   * Active categories, main ones first then subcategories, each in their
   * set order. A subcategory of a hidden main category is hidden too.
   */
  async findAll(): Promise<PublicCategory[]> {
    const all = await this.categories.findAll({ where: { is_active: true }, order: ORDER });
    const active = new Set(all.map((c) => c.id));
    const visible = all.filter((c) => !c.parent_id || active.has(c.parent_id));
    const counts = await categoryCounts(this.sequelize, new Map(all.map((c) => [c.id, c.parent_id])));
    return [...visible]
      .sort((a, b) => (a.level ?? 0) - (b.level ?? 0))
      .map((c) => view(c, counts.get(c.id)));
  }

  /** An active category by id or slug, with its parent and subcategories. */
  async findOne(idOrSlug: string) {
    const where = /^\d+$/.test(idOrSlug) ? { id: Number(idOrSlug) } : { slug: idOrSlug.toLowerCase() };
    const category = await this.categories.findOne({
      where: { ...where, is_active: true },
      include: [
        { model: CategoryModel, as: 'parent', required: false },
        { model: CategoryModel, as: 'children', required: false, where: { is_active: true } },
      ],
      order: [[{ model: CategoryModel, as: 'children' }, 'sort_order', 'ASC'], [{ model: CategoryModel, as: 'children' }, 'name', 'ASC']],
    });
    if (!category || (category.parent && !category.parent.is_active)) {
      throw new NotFoundException('Category not found');
    }
    const ids = new Map<number, number | null>([[category.id, category.parent_id]]);
    for (const c of category.children ?? []) ids.set(c.id, category.id);
    const counts = await categoryCounts(this.sequelize, ids);
    return {
      ...view(category, counts.get(category.id)),
      parent: category.parent ? { id: category.parent.id, name: category.parent.name, slug: category.parent.slug } : null,
      children: (category.children ?? []).map((c) => view(c, counts.get(c.id))),
    };
  }
}

export function view(c: CategoryModel, counts?: CategoryCounts): PublicCategory {
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    description: c.description ?? null,
    icon: c.icon ?? null,
    image: c.image ?? null,
    parent_id: c.parent_id ?? null,
    level: c.level ?? 0,
    sort_order: c.sort_order ?? 0,
    meta_title: c.meta_title ?? null,
    meta_description: c.meta_description ?? null,
    meta_keywords: c.meta_keywords ?? null,
    vendor_count: counts?.vendor_count ?? 0,
    product_count: counts?.product_count ?? 0,
  };
}
