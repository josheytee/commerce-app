import { AsyncLocalStorage } from 'node:async_hooks';

/** The API client (see ApiClientModel) making the request, if it sent a key. */
export interface RequestClient {
  id: number;
  /** Set for a vendor's client: it only sees and sells this vendor's catalogue. */
  vendorId: number | null;
  kind: 'publishable' | 'secret';
  rateLimitPerMinute: number | null;
}

export interface RequestContext {
  requestId: string;
  client?: RequestClient;
  /** The browser Origin header, lowercase (unverified: check before trusting). */
  origin?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs fn with this request's context; log lines written inside carry its id. */
export function runWithRequestContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentRequestId(): string | undefined {
  return storage.getStore()?.requestId;
}

export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * The vendor whose catalogue this request is limited to: set when the
 * request uses a vendor's API client key, otherwise undefined.
 */
export function clientVendorScope(): number | undefined {
  return storage.getStore()?.client?.vendorId ?? undefined;
}

/** The request's Origin header, if a browser sent one. Not proof of anything by itself. */
export function currentRequestOrigin(): string | undefined {
  return storage.getStore()?.origin;
}
