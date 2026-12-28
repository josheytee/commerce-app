/**
 * The provider-independent last word on a domain: open
 * https://<hostname>/.well-known/ojalanta-domain the way a shopper's browser
 * would. It succeeds only if DNS reaches the storefront, the certificate is
 * valid for the hostname (fetch refuses bad certificates), and the
 * storefront says it was asked for that hostname.
 */
export interface ProbeResult {
  ok: boolean;
  tls?: boolean;
  message?: string;
}

export const PROBE_PATH = '/.well-known/ojalanta-domain';

export async function probeStorefront(
  hostname: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6000,
): Promise<ProbeResult> {
  let res: Response;
  try {
    res = await fetchImpl(`https://${hostname}${PROBE_PATH}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
  } catch (e) {
    const code = String(
      (e as { cause?: { code?: string } })?.cause?.code ??
        (e as Error)?.name ??
        '',
    );
    const tls =
      /CERT|SSL|TLS|SELF_SIGNED|ERR_TLS|UNABLE_TO_VERIFY|HOSTNAME_MISMATCH/i.test(
        code,
      );
    return {
      ok: false,
      tls,
      message: tls
        ? 'The secure certificate for this domain is not ready yet.'
        : 'This domain does not reach the shop yet. DNS changes can take up to a few hours.',
    };
  }
  if (res.status !== 200) {
    return {
      ok: false,
      tls: false,
      message: `This domain answers, but not from Ojalanta (HTTP ${res.status}). Check the DNS records.`,
    };
  }
  const body = (await res.json().catch(() => null)) as {
    app?: string;
    host?: string;
  } | null;
  if (
    body?.app !== 'ojalanta-storefront' ||
    body.host?.toLowerCase() !== hostname
  ) {
    return {
      ok: false,
      tls: false,
      message:
        'This domain answers, but not from Ojalanta. Check the DNS records.',
    };
  }
  return { ok: true };
}
