import { Request } from 'express';
import { Transaction } from 'sequelize';
import { AuditLogModel } from 'src/infrastructure';
import type { AdminActor } from './vendors/admin-vendor.service';

/** Who did it, from the request (platform staff). */
export function actorOf(req: Request): AdminActor {
  return {
    userId: (req as any).user.id,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

/** One staff decision in audit_logs. */
export function writeAudit(
  actor: AdminActor,
  action: string,
  entity: string,
  entityId: number,
  oldValues: Record<string, unknown>,
  newValues: Record<string, unknown>,
  transaction?: Transaction,
) {
  return AuditLogModel.create(
    {
      user_id: actor.userId,
      action,
      entity,
      entity_id: entityId,
      ip_address: actor.ip?.slice(0, 45),
      user_agent: actor.userAgent,
      old_values: oldValues,
      new_values: newValues,
    } as any,
    { transaction },
  );
}

/** A staff note: trimmed, or null when empty. */
export const note = (reason?: string | null) => reason?.trim() || null;
