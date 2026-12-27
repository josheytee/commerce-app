import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { DomainsService } from '../domains/domains.service';
import { Op } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { MediaModel } from 'src/infrastructure/database/models/media.model';
import { StorefrontDesignModel } from 'src/infrastructure/database/models/storefront-design.model';
import { StorefrontDesignVersionModel } from 'src/infrastructure/database/models/storefront-design-version.model';
import { UserModel } from 'src/infrastructure/database/models/user.model';
import { vendorCanSell } from 'src/infrastructure/database/selling-vendor';
import { MediaTypeEnum } from 'src/shared';
import { MediaUploadService } from 'src/modules/vendor/media/services/media-upload.service';
import {
  DESIGN_SCHEMA_VERSION,
  DesignProblem,
  DesignSettings,
  defaultSettings,
  designCatalogue,
  designImages,
  normaliseDesign,
  resolveDesign,
} from './design-schema';

/** Images a design may use: this business's own uploads. */
const DESIGN_IMAGE_TYPES = [
  MediaTypeEnum.STOREFRONT_IMAGE,
  MediaTypeEnum.VENDOR_LOGO,
  MediaTypeEnum.VENDOR_COVER,
];
const MAX_VERSIONS_LISTED = 30;

const invalid = (problems: DesignProblem[]) =>
  new BadRequestException({
    message:
      problems.length === 1
        ? problems[0].message
        : `${problems.length} settings need fixing before this can be saved.`,
    errors: problems.map((p) => ({ field: p.path, message: p.message })),
  });

/**
 * A business's storefront design: the vendor edits a draft, publishes it
 * explicitly, and can bring back any earlier published version. Customers
 * only ever get the published design (GET /vendors/:id/storefront-design).
 */
@Injectable()
export class StorefrontDesignService {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly media: MediaUploadService,
    @Optional() private readonly domains?: DomainsService,
  ) {}

  catalogue() {
    return designCatalogue();
  }

  /** A stored design, re-checked: older or changed rules never break a page (bad parts fall back). */
  private stored(raw: unknown): DesignSettings {
    return normaliseDesign(raw).settings;
  }

  /** The editor's view: draft (and how it looks), published, whether they differ. */
  async get(vendorId: number) {
    const row = await StorefrontDesignModel.findOne({
      where: { vendor_id: vendorId },
    });
    const draft = row ? this.stored(row.draft) : defaultSettings();
    const published = row?.published ? this.stored(row.published) : null;
    return {
      draft,
      draft_design: resolveDesign(draft),
      draft_updated_at: row?.draft_updated_at ?? null,
      published,
      published_version: row?.published_version ?? 0,
      published_at: row?.published_at ?? null,
      has_unpublished_changes:
        !published || JSON.stringify(draft) !== JSON.stringify(published),
    };
  }

  private async ownImages(
    vendorId: number,
    settings: DesignSettings,
  ): Promise<Set<string>> {
    const urls = designImages(settings);
    if (!urls.length) return new Set();
    const rows = await MediaModel.findAll({
      attributes: ['url'],
      where: {
        entity_type: 'vendor',
        entity_id: vendorId,
        type: { [Op.in]: DESIGN_IMAGE_TYPES },
        url: { [Op.in]: urls },
      },
    });
    return new Set(rows.map((r) => r.url));
  }

  /** Checks a design and that every image in it is this business's own upload. */
  private async check(
    vendorId: number,
    input: unknown,
  ): Promise<DesignSettings> {
    const first = normaliseDesign(input);
    if (first.problems.length) throw invalid(first.problems);
    const own = await this.ownImages(vendorId, first.settings);
    const { settings, problems } = normaliseDesign(input, {
      imageAllowed: (u) => own.has(u),
    });
    if (problems.length) throw invalid(problems);
    return settings;
  }

  /**
   * Saves the draft (customers don't see it). `baseUpdatedAt`: when the
   * editor loaded the draft; a newer save from elsewhere is refused (409)
   * instead of overwritten.
   */
  async saveDraft(
    vendorId: number,
    input: unknown,
    userId: number | null,
    baseUpdatedAt?: string | null,
  ) {
    const settings = await this.check(vendorId, input);
    await this.sequelize.transaction(async (transaction) => {
      const row = await StorefrontDesignModel.findOne({
        where: { vendor_id: vendorId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (
        row &&
        baseUpdatedAt &&
        new Date(baseUpdatedAt).getTime() !== row.draft_updated_at.getTime()
      ) {
        throw new ConflictException(
          'Someone else saved this design after you opened it. Reload to see their changes, then make yours again.',
        );
      }
      const values = {
        draft: settings as unknown as Record<string, unknown>,
        draft_updated_at: new Date(),
        draft_updated_by: userId,
      };
      if (row) await row.update(values, { transaction });
      else
        await StorefrontDesignModel.create(
          { vendor_id: vendorId, ...values } as StorefrontDesignModel,
          { transaction },
        );
    });
    return this.get(vendorId);
  }

  /** Makes the draft live, as the next version. */
  async publish(vendorId: number, userId: number | null) {
    await this.sequelize.transaction(async (transaction) => {
      const row = await StorefrontDesignModel.findOne({
        where: { vendor_id: vendorId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      // Publishing the default design is allowed (makes "today's page" an explicit version)
      const draftRaw = row?.draft ?? defaultSettings();
      const settings = await this.check(vendorId, draftRaw);
      if (
        row?.published &&
        JSON.stringify(this.stored(row.published)) === JSON.stringify(settings)
      ) {
        throw new ConflictException(
          'This design is already live. Make a change first, then publish.',
        );
      }
      const version = (row?.published_version ?? 0) + 1;
      const now = new Date();
      const restoredFrom =
        (draftRaw as { _restored_from?: number })._restored_from ?? null;
      await StorefrontDesignVersionModel.create(
        {
          vendor_id: vendorId,
          version,
          settings: settings as unknown as Record<string, unknown>,
          schema_version: DESIGN_SCHEMA_VERSION,
          restored_from: restoredFrom,
          published_by: userId,
          published_at: now,
        } as StorefrontDesignVersionModel,
        { transaction },
      );
      const values = {
        draft: settings as unknown as Record<string, unknown>,
        published: settings as unknown as Record<string, unknown>,
        published_version: version,
        published_at: now,
        published_by: userId,
      };
      if (row) await row.update(values, { transaction });
      else
        await StorefrontDesignModel.create(
          {
            vendor_id: vendorId,
            ...values,
            draft_updated_at: now,
            draft_updated_by: userId,
          } as StorefrontDesignModel,
          { transaction },
        );
    });
    return this.get(vendorId);
  }

  async versions(vendorId: number) {
    const [row, list] = await Promise.all([
      StorefrontDesignModel.findOne({
        attributes: ['published_version'],
        where: { vendor_id: vendorId },
      }),
      StorefrontDesignVersionModel.findAll({
        where: { vendor_id: vendorId },
        include: [
          {
            model: UserModel,
            as: 'publisher',
            attributes: ['id', 'first_name', 'last_name'],
            required: false,
          },
        ],
        order: [['version', 'DESC']],
        limit: MAX_VERSIONS_LISTED,
      }),
    ]);
    return list.map((v) => {
      const s = this.stored(v.settings);
      return {
        version: v.version,
        published_at: v.published_at,
        published_by: v.publisher
          ? [v.publisher.first_name, v.publisher.last_name]
              .filter(Boolean)
              .join(' ') || null
          : null,
        restored_from: v.restored_from,
        is_live: v.version === row?.published_version,
        preset: s.preset,
        settings: s,
      };
    });
  }

  /** Copies an earlier published version into the draft. Customers see it only after Publish. */
  async restore(vendorId: number, version: number, userId: number | null) {
    const v = await StorefrontDesignVersionModel.findOne({
      where: { vendor_id: vendorId, version },
    });
    if (!v)
      throw new NotFoundException('No such published version of this design.');
    const settings = this.stored(v.settings);
    await this.sequelize.transaction(async (transaction) => {
      const row = await StorefrontDesignModel.findOne({
        where: { vendor_id: vendorId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!row)
        throw new NotFoundException(
          'No such published version of this design.',
        );
      await row.update(
        {
          draft: { ...settings, _restored_from: version } as unknown as Record<
            string,
            unknown
          >,
          draft_updated_at: new Date(),
          draft_updated_by: userId,
        },
        { transaction },
      );
    });
    return this.get(vendorId);
  }

  /** An image for the design (hero, banner, favicon, share image). Used once the draft that names it is saved. */
  async uploadImage(
    vendorId: number,
    file: Express.Multer.File | undefined,
    userId: number,
  ) {
    if (!file)
      throw new BadRequestException(
        'Choose an image (JPEG, PNG, GIF or WebP, up to 5 MB).',
      );
    const media = await this.media.uploadAndSave(
      file,
      'vendor',
      vendorId,
      MediaTypeEnum.STOREFRONT_IMAGE,
      userId,
    );
    return { id: media.id, url: media.url };
  }

  // -------------------------------------------------------------------------
  // Public
  // -------------------------------------------------------------------------

  /** The published design of a selling business, ready to render; `design: null` = the standard look. */
  async published(vendorId: number) {
    if (!(await vendorCanSell(vendorId)))
      throw new NotFoundException('Store not found');
    const [row, primaryDomain] = await Promise.all([
      StorefrontDesignModel.findOne({
        attributes: ['published', 'published_version', 'published_at'],
        where: { vendor_id: vendorId },
      }),
      // The shop's own domain, once connected and chosen: its canonical address
      this.domains?.primaryHostname(vendorId) ?? null,
    ]);
    if (!row?.published)
      return {
        design: null,
        version: 0,
        published_at: null,
        primary_domain: primaryDomain,
      };
    return {
      design: resolveDesign(this.stored(row.published)),
      version: row.published_version,
      published_at: row.published_at,
      primary_domain: primaryDomain,
    };
  }

  /**
   * For the live preview: how a design (unsaved edits from the editor) looks.
   * Stores nothing and reads nothing private; parts that fail the rules are
   * left out and listed, so the preview still shows the rest.
   */
  preview(input: unknown) {
    const { settings, problems } = normaliseDesign(input);
    return {
      design: resolveDesign(settings),
      problems: problems.map((p) => ({ field: p.path, message: p.message })),
    };
  }
}
