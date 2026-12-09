'use strict';
/*
 * CHI insurance-verification provider registry.
 *
 * No provider is active until the official connection details are configured on the server.
 * Nothing here scrapes the public CHI web page, solves CAPTCHAs, or invents an endpoint.
 *
 * Provider interface:
 *   name: string
 *   limits: { concurrency, minIntervalMs }   — the official rate limits for this channel
 *   verify(idNumber, { signal }) → Promise<{ found, status, fields, extra, source }>
 *     found:  boolean — the official source answered and the person has (true) / has no (false) insurance record
 *     status: 'active' | 'expired' | 'inactive' | 'unknown'
 *     fields: { memberName, idNumber, insurer, policyNumber, status, startDate, endDate, class, coverage, network }
 *             only values present in the official response
 *     extra:  [{ label, value }] — any other field the official response returns
 *   Errors: throw ProviderError with httpStatus (429 → retry later, 5xx → transient, 4xx → permanent).
 *
 * Available adapters:
 *   'gateway' — forwards to an integration gateway operated by the organisation (for example its NPHIES
 *               eligibility middleware or an official CHI integration it has been granted), which already
 *               returns the contract above. Env: CHI_PROVIDER=gateway, CHI_GATEWAY_URL, CHI_GATEWAY_TOKEN,
 *               optional CHI_MAX_CONCURRENCY, CHI_MIN_INTERVAL_MS, CHI_TIMEOUT_MS.
 * An adapter for a direct official CHI API is added here once its documentation and credentials are issued.
 */

class ProviderError extends Error {
  constructor(message, httpStatus = 502, retryAfter = 0) { super(message); this.httpStatus = httpStatus; this.retryAfter = retryAfter; }
}

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

function gatewayProvider(env, fetchImpl) {
  const url = env.CHI_GATEWAY_URL, token = env.CHI_GATEWAY_TOKEN;
  if (!url || !token || !/^https:\/\//.test(url)) return null;
  const timeout = num(env.CHI_TIMEOUT_MS, 20000);
  return {
    name: 'gateway',
    limits: { concurrency: num(env.CHI_MAX_CONCURRENCY, 2), minIntervalMs: num(env.CHI_MIN_INTERVAL_MS, 1000) },
    async verify(idNumber, { signal } = {}) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeout);
      if (signal) signal.addEventListener('abort', () => ctl.abort());
      let r;
      try {
        r = await fetchImpl(url, {
          method: 'POST', signal: ctl.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ idNumber }),
        });
      } catch (e) {
        throw new ProviderError(ctl.signal.aborted ? 'gateway-timeout' : 'gateway-unreachable', 504);
      } finally { clearTimeout(timer); }
      if (!r.ok) throw new ProviderError('gateway-http-' + r.status, r.status, Number(r.headers.get('retry-after')) || 0);
      const body = await r.json();
      if (typeof body.found !== 'boolean') throw new ProviderError('gateway-invalid-response', 502);
      return { found: body.found, status: body.status || 'unknown', fields: body.fields || {}, extra: body.extra || [], source: body.source || 'gateway' };
    },
  };
}

const ADAPTERS = { gateway: gatewayProvider };

/** The configured provider, or null when the official connection is not set up yet. */
function getProvider(env = process.env, fetchImpl = globalThis.fetch) {
  const make = ADAPTERS[String(env.CHI_PROVIDER || '').trim()];
  return make ? make(env, fetchImpl) : null;
}

module.exports = { getProvider, ProviderError, ADAPTERS };
