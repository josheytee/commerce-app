import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, platformCommissionRate, StoreModel, UserModel, VendorModel } from 'src/infrastructure';
import { VendorStatusEnum } from 'src/shared';
import { ApiClientService } from 'src/modules/api-clients/api-client.service';
import { NotificationService } from 'src/modules/notifications/notification.service';

const S = VendorStatusEnum;

/** Which decisions are possible from which status. */
const DECISIONS = {
  verify: { from: [S.PENDING, S.REJECTED, S.INACTIVE], to: S.ACTIVE },
  reject: { from: [S.PENDING], to: S.REJECTED },
  suspend: { from: [S.ACTIVE], to: S.SUSPENDED },
  reinstate: { from: [S.SUSPENDED], to: S.ACTIVE },
} as const;

export type VendorDecision = keyof typeof DECISIONS;

export interface AdminActor {
  userId: number;
  ip?: string;
  userAgent?: string;
}

const USER_FIELDS = ['id', 'email', 'first_name', 'last_name', 'phone_number'];

/**
 * Vendor verification by the platform operator. A vendor sells only while
 * its status is `active`; every decision is written to audit_logs.
 */
@Injectable()
export class AdminVendorService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly apiClients: ApiClientService,
    private readonly notify: NotificationService,
  ) {}

  async list(status: VendorStatusEnum = S.PENDING, page = 1, limit = 20) {
    const { rows, count } = await VendorModel.findAndCountAll({
      where: { status },
      include: [
        { model: UserModel, as: 'user', attributes: USER_FIELDS },
        { model: StoreModel, as: 'stores', attributes: ['id', 'name', 'slug'] },
      ],
      order: [['created_at', 'ASC']],
      limit,
      offset: (page - 1) * limit,
      distinct: true,
    });
    return { items: rows, meta: { page, limit, total: count } };
  }

  async get(id: number): Promise<VendorModel> {
    const vendor = await VendorModel.findByPk(id, {
      include: [
        { model: UserModel, as: 'user', attributes: USER_FIELDS },
        { model: StoreModel, as: 'stores' },
      ],
    });
    if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
    return vendor;
  }

  history(id: number) {
    return AuditLogModel.findAll({
      where: { entity: 'vendor', entity_id: id },
      order: [['created_at', 'DESC'], ['id', 'DESC']],
    });
  }

  async decide(
    id: number,
    decision: VendorDecision,
    actor: AdminActor,
    reason?: string,
  ): Promise<VendorModel> {
    const rule = DECISIONS[decision];
    if ((decision === 'reject' || decision === 'suspend') && !reason?.trim()) {
      throw new BadRequestException(`A reason is required to ${decision} a vendor`);
    }

    await this.sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
      if (!(rule.from as readonly string[]).includes(vendor.status)) {
        throw new BadRequestException(`Cannot ${decision} a vendor that is ${vendor.status}`);
      }

      const before = { status: vendor.status, is_verified: vendor.is_verified };
      const changes: Partial<VendorModel> = { status: rule.to };
      if (decision === 'verify') {
        changes.is_verified = true;
        changes.verified_at = new Date();
      }
      if (decision === 'reject') changes.is_verified = false;
      await vendor.update(changes, { transaction });

      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: `vendor.${decision}`,
          entity: 'vendor',
          entity_id: vendor.id,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: before,
          new_values: {
            status: vendor.status,
            is_verified: vendor.is_verified,
            reason: reason?.trim() || null,
          },
        } as any,
        { transaction },
      );
      await this.notify.toVendor(vendor.id, `vendor.${rule.to}`, { reason: reason?.trim() || null }, undefined, transaction);
    });

    // The vendor's API keys work only while it can sell.
    this.apiClients.invalidate();
    return this.get(id);
  }

  /** Set a vendor's own commission rate (null: back to the platform default). */
  async setCommission(id: number, rate: number | null, actor: AdminActor, reason?: string) {
    await this.sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!vendor) throw new NotFoundException(`Vendor ${id} not found`);
      const before = vendor.commission_rate;
      await vendor.update({ commission_rate: rate === null ? null : String(rate) }, { transaction });
      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: 'vendor.commission',
          entity: 'vendor',
          entity_id: vendor.id,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: { commission_rate: before },
          new_values: { commission_rate: vendor.commission_rate, reason: reason?.trim() || null },
        } as any,
        { transaction },
      );
    });
    const vendor = await this.get(id);
    return {
      vendor_id: vendor.id,
      commission_rate: vendor.commission_rate === null ? null : Number(vendor.commission_rate),
      effective_rate: vendor.commission_rate === null ? platformCommissionRate() : Number(vendor.commission_rate),
    };
  }
}
