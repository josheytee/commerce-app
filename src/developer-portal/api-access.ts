import { INestApplication } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ModulesContainer } from '@nestjs/core';
import { IS_PUBLIC_KEY } from 'src/modules/auth/decorators/public.decorator';
import { PERMISSIONS_KEY } from 'src/modules/user/permission/permissions.decorator';
import {
  DEFAULT_VENDOR_SCOPE,
  VENDOR_SCOPE_KEY,
  VendorScopeOptions,
} from 'src/modules/user/permission/vendor-scope.decorator';

/**
 * Who may call an operation, read from the guards and decorators the route
 * really runs (not from hand-written documentation), so the published
 * contract cannot drift from what the server enforces.
 *
 * - public:   no sign-in (an API client key may still be required)
 * - user:     any signed-in user
 * - customer: a signed-in user acting on their own customer record
 * - vendor:   a signed-in member of the vendor named in the path
 * - staff:    Ojalanta platform staff only (never published)
 */
export type Audience = 'public' | 'user' | 'customer' | 'vendor' | 'staff';

export interface OperationAccess {
  audience: Audience;
  /** Sends `Authorization: Bearer <access_token>`. */
  bearer: boolean;
  /** Vendor permissions every member (not owner) needs. */
  permissions: string[];
  /** Vendor routes: only the owner may call it (a write listing no permissions). */
  ownerOnly: boolean;
  /** Path parameter naming the vendor scope (vendor routes). */
  vendorParam?: string;
}

const SIGN_IN_GUARDS = new Set([
  'TokenAuthGuard',
  'JwtAuthGuard',
  'AdminJwtGuard',
]);
const STAFF_GUARDS = new Set(['PlatformAdminGuard', 'AdminJwtGuard']);
const CUSTOMER_GUARDS = new Set(['CustomerOwnerGuard', 'AddressOwnerGuard']);
const SAFE = new Set(['get', 'head', 'options']);

const guardName = (g: any): string =>
  (typeof g === 'function' ? g.name : g?.constructor?.name) ?? '';

interface Handler {
  guards: string[];
  isPublic: boolean;
  permissions: string[];
  scope: VendorScopeOptions;
}

/** operationId (Controller_method, as @nestjs/swagger names them) → the handler's access metadata. */
export function collectHandlers(app: INestApplication): Map<string, Handler> {
  const out = new Map<string, Handler>();
  const modules = app.get(ModulesContainer);
  for (const mod of modules.values()) {
    for (const wrapper of mod.controllers.values()) {
      const cls = wrapper.metatype as any;
      if (!cls?.prototype) continue;
      for (const key of Object.getOwnPropertyNames(cls.prototype)) {
        if (key === 'constructor') continue;
        const fn = cls.prototype[key];
        if (
          typeof fn !== 'function' ||
          Reflect.getMetadata('path', fn) === undefined
        )
          continue;
        const guards = [
          ...(Reflect.getMetadata(GUARDS_METADATA, cls) ?? []),
          ...(Reflect.getMetadata(GUARDS_METADATA, fn) ?? []),
        ].map(guardName);
        const meta = <T>(k: string): T | undefined =>
          Reflect.getMetadata(k, fn) ?? Reflect.getMetadata(k, cls);
        out.set(`${cls.name}_${key}`, {
          guards,
          isPublic: !!meta<boolean>(IS_PUBLIC_KEY),
          permissions: meta<string[]>(PERMISSIONS_KEY) ?? [],
          scope:
            meta<VendorScopeOptions>(VENDOR_SCOPE_KEY) ?? DEFAULT_VENDOR_SCOPE,
        });
      }
    }
  }
  return out;
}

/** The access rule for one operation (method in lower case, OpenAPI path). */
export function accessOf(
  handler: Handler | undefined,
  method: string,
  path: string,
): OperationAccess {
  const none: OperationAccess = {
    audience: 'public',
    bearer: false,
    permissions: [],
    ownerOnly: false,
  };
  if (!handler) return none;
  const { guards, isPublic, permissions, scope } = handler;
  const has = (set: Set<string>) => guards.some((g) => set.has(g));

  if (has(STAFF_GUARDS) || path.includes('/admin/')) {
    return { audience: 'staff', bearer: true, permissions, ownerOnly: false };
  }
  if (isPublic) return none;
  // PermissionsGuard also turns away anyone not signed in (401)
  const bearer =
    has(SIGN_IN_GUARDS) ||
    guards.includes('PermissionsGuard') ||
    has(CUSTOMER_GUARDS);
  if (!bearer) return none;

  if (
    guards.includes('PermissionsGuard') &&
    path.includes(`{${scope.param}}`)
  ) {
    return {
      audience: 'vendor',
      bearer: true,
      permissions,
      ownerOnly: !permissions.length && !SAFE.has(method),
      vendorParam: scope.param,
    };
  }
  if (has(CUSTOMER_GUARDS))
    return {
      audience: 'customer',
      bearer: true,
      permissions: [],
      ownerOnly: false,
    };
  return { audience: 'user', bearer: true, permissions: [], ownerOnly: false };
}

/** One sentence for the operation's description. */
export function describeAccess(a: OperationAccess): string {
  switch (a.audience) {
    case 'public':
      return 'No sign-in needed.';
    case 'user':
      return 'Needs a signed-in user (`Authorization: Bearer`).';
    case 'customer':
      return 'Needs the signed-in customer who owns the record.';
    case 'staff':
      return 'Ojalanta staff only.';
    case 'vendor': {
      const who = `a member of vendor \`{${a.vendorParam}}\``;
      if (a.ownerOnly)
        return `Needs the owner of vendor \`{${a.vendorParam}}\` (members cannot call it).`;
      if (a.permissions.length) {
        return `Needs the vendor's owner, or ${who} holding ${a.permissions.map((p) => `\`${p}\``).join(' and ')}.`;
      }
      return `Needs the vendor's owner or ${who}.`;
    }
  }
}
