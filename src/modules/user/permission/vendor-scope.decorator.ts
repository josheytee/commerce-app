import { SetMetadata } from '@nestjs/common';

export type ScopedEntity = 'vendor' | 'store' | 'product';

export interface VendorScopeOptions {
  /** Which entity the route parameter identifies. */
  from: ScopedEntity;
  /** Name of the route parameter holding that entity's id. */
  param: string;
}

export const VENDOR_SCOPE_KEY = 'vendorScope';
export const OWNED_CHILDREN_KEY = 'ownedChildren';

export const DEFAULT_VENDOR_SCOPE: VendorScopeOptions = {
  from: 'vendor',
  param: 'vendorId',
};

/**
 * Tells PermissionsGuard how to find the vendor a route acts on.
 * Default (no decorator): the `:vendorId` route parameter.
 *
 * @example @VendorScope('vendor', 'id')    // /vendors/:id
 * @example @VendorScope('product', 'id')   // /products/:id/gallery
 */
export const VendorScope = (from: ScopedEntity, param: string) =>
  SetMetadata(VENDOR_SCOPE_KEY, { from, param } as VendorScopeOptions);

/**
 * Extra route parameters that must belong to the resolved vendor, e.g. the
 * `:id` of a product under /vendors/:vendorId/products/:id.
 * `:storeId` is always checked when present; it does not need declaring.
 */
export const OwnedChildren = (...children: VendorScopeOptions[]) =>
  SetMetadata(OWNED_CHILDREN_KEY, children);
