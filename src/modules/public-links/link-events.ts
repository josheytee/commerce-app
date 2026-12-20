// Share clicks and visits that came from a shared link. Counts only: no
// user, IP address or user agent is stored. A share click is not proof that
// anything was shared, only that someone opened a share option.
import { QueryTypes } from 'sequelize';
import { VendorModel } from 'src/infrastructure/database/models';

export const LINK_EVENTS = ['share', 'visit'] as const;
export const LINK_RESOURCES = [
  'vendor',
  'store',
  'product',
  'service',
] as const;
export const SHARE_PLATFORMS = [
  'native',
  'copy',
  'whatsapp',
  'facebook',
  'x',
  'telegram',
  'email',
  'other',
] as const;

export interface LinkEventInput {
  event: (typeof LINK_EVENTS)[number];
  resource_type: (typeof LINK_RESOURCES)[number];
  resource_id: number;
  platform?: string;
  referrer_host?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
}

const db = () => VendorModel.sequelize!;

/** The business behind a resource, or null when it doesn't exist. */
async function vendorOf(
  type: LinkEventInput['resource_type'],
  id: number,
): Promise<number | null> {
  const sql =
    type === 'vendor'
      ? 'SELECT id AS vendor_id FROM vendors WHERE id = :id AND deleted_at IS NULL'
      : type === 'store'
        ? 'SELECT vendor_id FROM stores WHERE id = :id AND deleted_at IS NULL'
        : 'SELECT vendor_id FROM products WHERE id = :id AND deleted_at IS NULL';
  const [row] = await db().query<{ vendor_id: number }>(sql, {
    replacements: { id },
    type: QueryTypes.SELECT,
  });
  return row?.vendor_id ?? null;
}

/** Records one event; unknown resources are ignored. Returns whether it was kept. */
export async function recordLinkEvent(input: LinkEventInput): Promise<boolean> {
  const vendorId = await vendorOf(input.resource_type, input.resource_id);
  if (!vendorId) return false;
  await db().query(
    `INSERT INTO link_events
       (event, resource_type, resource_id, vendor_id, platform, referrer_host, utm_source, utm_medium, utm_campaign, created_at)
     VALUES (:event, :resource_type, :resource_id, :vendor_id, :platform, :referrer_host, :utm_source, :utm_medium, :utm_campaign, NOW())`,
    {
      replacements: {
        event: input.event,
        resource_type: input.resource_type,
        resource_id: input.resource_id,
        vendor_id: vendorId,
        platform: input.event === 'share' ? (input.platform ?? 'other') : null,
        referrer_host:
          input.event === 'visit'
            ? (input.referrer_host?.toLowerCase() ?? null)
            : null,
        utm_source: input.utm_source ?? null,
        utm_medium: input.utm_medium ?? null,
        utm_campaign: input.utm_campaign ?? null,
      },
    },
  );
  return true;
}
