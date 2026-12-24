import { MailMessage } from './mail-transport';

/**
 * Email templates. Each takes the JSON stored on the notification and
 * returns subject, text and HTML. Every value is escaped in HTML.
 */
type Rendered = Omit<MailMessage, 'to'>;
type Template = (d: Record<string, any>) => Rendered;

const BRAND = () => process.env.MAIL_BRAND_NAME || 'Ojalanta';

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function naira(amount: unknown, currency = 'NGN'): string {
  const n = Number(amount ?? 0);
  const formatted = n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'NGN' ? `₦${formatted}` : `${currency} ${formatted}`;
}

/** Paragraphs of plain text; `link` adds a button (http/https only). */
function email(subject: string, paragraphs: string[], link?: { url?: string; label: string }): Rendered {
  const url = link?.url && /^https?:\/\//.test(link.url) ? link.url : undefined;
  const text = [...paragraphs, ...(url ? [`${link!.label}: ${url}`] : []), '', `— ${BRAND()}`].join('\n\n');
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:560px;margin:auto;padding:24px">
${paragraphs.map((p) => `<p style="line-height:1.5;white-space:pre-line">${esc(p)}</p>`).join('\n')}
${url ? `<p><a href="${esc(url)}" style="display:inline-block;background:#111;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(link!.label)}</a></p>` : ''}
<p style="color:#888;font-size:12px">— ${esc(BRAND())}</p>
</body></html>`;
  return { subject: `${subject} | ${BRAND()}`, text, html };
}

const itemLines = (items: Array<{ name: string; quantity: number; total: string }> = [], currency?: string) =>
  items.map((i) => `• ${i.quantity} × ${i.name} — ${naira(i.total, currency)}`).join('\n');

const hello = (name?: string) => (name ? `Hi ${name},` : 'Hello,');

/** The handover code paragraph: what to do with it, and not to share it early. */
const handoverText = (code: string, purpose: 'delivery' | 'pickup' | 'appointment') => {
  const when = {
    delivery: 'Give this code to the rider only when your order is in your hands',
    pickup: 'Show this code when you collect your order',
    appointment: 'Give this code at the start of your appointment',
  }[purpose];
  return `Your handover code: ${code}\n${when}. Don't share it before then: it confirms you received it.`;
};

export const TEMPLATES: Record<string, Template> = {
  'order.confirmed': (d) =>
    email(
      `Order ${d.order_reference} confirmed`,
      [
        hello(d.name),
        `We have your payment for order ${d.order_reference} from ${d.store_name}.`,
        itemLines(d.items, d.currency),
        `Total paid: ${naira(d.total, d.currency)}`,
        d.downloads
          ? 'Your downloads are ready: open your order to download them, as often as you like.'
          : null,
        d.digital_only ? null : `We'll email you as it moves along.`,
      ].filter((p): p is string => !!p),
      d.downloads
        ? { url: d.url, label: 'Get your downloads' }
        : { url: d.url, label: 'View your orders' },
    ),

  'vendor.new_order': (d) =>
    email(
      `New order ${d.order_reference}`,
      [
        `${d.vendor_name} has a new paid order: ${d.order_reference} (${d.fulfillment_mode}).`,
        itemLines(d.items, d.currency),
        `Order total: ${naira(d.total, d.currency)}`,
      ],
      { url: d.url, label: 'Open the order' },
    ),

  'order.ready_for_pickup': (d) =>
    email(`Order ${d.order_reference} is ready for pickup`, [
      hello(d.name),
      `Your order ${d.order_reference} from ${d.store_name} is ready to collect.`,
      d.code ? handoverText(d.code, 'pickup') : '',
    ].filter(Boolean)),

  'booking.confirmed': (d) =>
    email(`Booked: ${d.service} on ${d.date}`, [
      hello(d.name),
      `You're booked for ${d.service} at ${d.store_name}.`,
      `When: ${d.date}, ${d.start_time}–${d.end_time} (Lagos time)`,
      handoverText(d.code, 'appointment'),
    ]),

  'booking.reminder': (d) =>
    email(`Reminder: ${d.service} on ${d.date} at ${d.start_time}`, [
      hello(d.name),
      `This is a reminder of your booking for ${d.service} at ${d.store_name}.`,
      `When: ${d.date}, ${d.start_time}–${d.end_time} (Lagos time)`,
      `Bring the handover code from your booking email. If you've lost it, you can send a new one from your orders.`,
    ]),

  'order.handover_code': (d) =>
    email(`Your code for order ${d.order_reference}`, [
      hello(d.name),
      handoverText(d.code, d.status === 'ready_for_pickup' ? 'pickup' : d.status === 'confirmed' ? 'appointment' : 'delivery'),
      `This code replaces any earlier one.`,
    ]),

  'order.shipped': (d) =>
    email(`Order ${d.order_reference} is on its way`, [
      hello(d.name),
      `Your order ${d.order_reference} from ${d.store_name} has been sent.`,
      d.tracking_number ? `Carrier: ${d.carrier || '—'}\nTracking number: ${d.tracking_number}` : '',
      d.code ? handoverText(d.code, 'delivery') : '',
    ].filter(Boolean)),

  'order.delivered': (d) =>
    email(`Order ${d.order_reference} delivered`, [
      hello(d.name),
      `Your order ${d.order_reference} from ${d.store_name} has been delivered. Enjoy!`,
      `If something is wrong with it, reply to this email.`,
    ]),

  'order.cancelled': (d) =>
    email(`Order ${d.order_reference} cancelled`, [
      hello(d.name),
      `Your order ${d.order_reference} from ${d.store_name} has been cancelled.` + (d.reason ? `\nReason: ${d.reason}` : ''),
      Number(d.refund_due) > 0
        ? `A refund of ${naira(d.refund_due, d.currency)} is on its way back to how you paid. We'll email you when it is sent.`
        : '',
    ].filter(Boolean)),

  'refund.completed': (d) =>
    email(`Refund for order ${d.order_reference}`, [
      hello(d.name),
      `We've refunded ${naira(d.amount, d.currency)} for order ${d.order_reference} to how you paid.`,
      `Depending on your bank it can take a few working days to show.`,
    ]),

  'payout.paid': (d) =>
    email(`Payout ${d.reference} sent`, [
      `We've paid ${naira(d.amount)} to ${d.account_name} (${d.bank_name} ${d.account_number}).`,
      `Reference: ${d.reference}`,
    ]),

  'payout.scheduled': (d) =>
    email(`Payout ${d.reference} requested`, [
      `Your scheduled payout of ${naira(d.amount)} to ${d.account_name} (${d.bank_name} ${d.account_number}) is waiting for approval.`,
      `We'll email you when it is sent. Reference: ${d.reference}`,
    ]),

  'payout.failed': (d) =>
    email(`Payout ${d.reference} failed`, [
      `Your payout of ${naira(d.amount)} to ${d.bank_name} ${d.account_number} failed: ${d.reason || 'the bank did not accept it'}.`,
      `The money is back in your available balance. Check your payout account, then request it again.`,
    ]),

  'payout.rejected': (d) =>
    email(`Payout ${d.reference} not approved`, [
      `Your payout request of ${naira(d.amount)} was not approved.` + (d.reason ? `\nReason: ${d.reason}` : ''),
      `The money is back in your available balance.`,
    ]),

  'vendor.active': (d) =>
    email(`${d.vendor_name} is active`, [
      `Good news: ${d.vendor_name} is verified and active. Your products can now be sold on ${BRAND()}.`,
    ]),

  'vendor.rejected': (d) =>
    email(`${d.vendor_name} was not verified`, [
      `We could not verify ${d.vendor_name}.` + (d.reason ? `\nReason: ${d.reason}` : ''),
      `Update your details and contact us to try again.`,
    ]),

  'vendor.low_stock': (d) => {
    const item = [d.product_name, d.variant_name].filter(Boolean).join(' — ') + (d.sku ? ` (SKU ${d.sku})` : '');
    return email(
      Number(d.available) > 0 ? `Low stock: ${d.product_name}` : `Out of stock: ${d.product_name}`,
      [
        Number(d.available) > 0
          ? `${item} is running low: ${d.available} left to sell (your alert level is ${d.threshold}).`
          : `${item} is out of stock: customers can't buy it until you add more.`,
        `Restock it from Inventory in Shop Admin.`,
      ],
      { url: d.url, label: 'Open inventory' },
    );
  },

  'vendor.suspended': (d) =>
    email(`${d.vendor_name} is suspended`, [
      `${d.vendor_name} has been suspended and its products are hidden.` + (d.reason ? `\nReason: ${d.reason}` : ''),
      `Contact us if you think this is a mistake.`,
    ]),

  'store.suspended': (d) =>
    email(`${d.store_name} is suspended`, [
      `${BRAND()} has suspended your store ${d.store_name}. Its products are hidden and it can't take orders.` +
        (d.reason ? `\nReason: ${d.reason}` : ''),
      `Contact us if you think this is a mistake.`,
    ]),

  'store.reinstated': (d) =>
    email(`${d.store_name} is open again`, [
      `Your store ${d.store_name} is no longer suspended. Its products are back on ${BRAND()}.`,
    ]),

  'store.verified': (d) =>
    email(`${d.store_name} is verified`, [
      `Your store ${d.store_name} is now verified. Shoppers see a Verified badge on it.`,
    ]),

  'product.removed': (d) =>
    email(`${d.product_name} was taken down`, [
      `${BRAND()} has taken down ${d.product_name} from ${d.store_name || 'your store'}. Shoppers can't see or buy it.` +
        (d.reason ? `\nReason: ${d.reason}` : ''),
      `Fix the listing in your admin, then ask us to review it again.`,
    ]),

  'product.restored': (d) =>
    email(`${d.product_name} is back`, [
      `${d.product_name} is back on ${BRAND()}. Shoppers can see and buy it again.`,
    ]),

  'document.rejected': (d) =>
    email(`Please send a new ${d.document_label || 'document'}`, [
      `We couldn't accept the ${d.document_label || 'document'} you sent for ${d.vendor_name}.` +
        (d.reason ? `\nReason: ${d.reason}` : ''),
      `Upload a new one in your business settings so we can verify your business.`,
    ]),

  'rider.assigned': (d) =>
    email(`New delivery: ${d.order_reference}`, [
      hello(d.name),
      `You have a new delivery: order ${d.order_reference} from ${d.store_name || 'the store'}` + (d.area ? ` to ${d.area}` : '') + '.',
      `Open your rider app for the pickup and delivery details.`,
    ]),

  'rider.ready': (d) =>
    email(`Ready for collection: ${d.order_reference}`, [
      hello(d.name),
      `Order ${d.order_reference} is packed and waiting for you at ${d.store_name || 'the store'}.`,
      `The store gives you a pickup code at the counter; enter it in your rider screen when you collect.`,
    ]),

  'rider.unassigned': (d) =>
    email(`Delivery removed: ${d.order_reference}`, [
      hello(d.name),
      `Order ${d.order_reference} from ${d.store_name || 'the store'} is no longer yours to deliver. You don't need to collect it.`,
    ]),

  'auth.password_reset': (d) =>
    email(
      'Reset your password',
      [
        hello(d.name),
        `Someone asked to reset the password for your ${BRAND()} account. The link works for ${d.minutes} minutes, once.`,
        `If it wasn't you, ignore this email; your password stays the same.`,
      ],
      { url: d.url, label: 'Choose a new password' },
    ),

  'auth.password_changed': (d) =>
    email('Your password was changed', [
      hello(d.name),
      `The password for your ${BRAND()} account was just changed, and you were signed out everywhere.`,
      `If this wasn't you, reset your password now and contact us.`,
    ]),
};

export function render(template: string, data: Record<string, any>): Rendered {
  const t = TEMPLATES[template];
  if (!t) throw new Error(`Unknown email template ${template}`);
  return t(data);
}
