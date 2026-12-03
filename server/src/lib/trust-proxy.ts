import net from 'node:net'
import { normalizeToIpv4 } from './link-preview-ssrf.js'

/** proxy-addr trust callback: `hop` 0 is the socket peer, 1 the last X-Forwarded-For entry, and so on. */
export type TrustProxyFn = (address: string, hop: number) => boolean

/**
 * True for addresses our own reverse proxy can connect from: loopback and the
 * private ranges Docker bridge networks use. Narrower than the SSRF check on
 * purpose: CGNAT, 6to4 and NAT64 addresses are never trusted as a proxy.
 */
export function isInternalPeerAddress(addr: string): boolean {
  const v4 = normalizeToIpv4(addr)
  if (v4) {
    const [a, b] = v4.split('.').map((x) => Number.parseInt(x, 10))
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  if (!net.isIPv6(addr)) return false
  const lower = addr.toLowerCase()
  // ::1, unique local fc00::/7, link-local fe80::/10
  return lower === '::1' || /^f[cd][0-9a-f]{2}:/.test(lower) || /^fe[89ab][0-9a-f]:/.test(lower)
}

/**
 * Trust `hops` reverse proxies, but only when the socket peer is internal.
 *
 * Fastify 5.12+ treats a numeric `trustProxy` as "trust nothing": a bare hop
 * count cannot tell our proxy from a client that reached the published API
 * port directly and forged X-Forwarded-For. With a number, `request.ip` would
 * be Caddy's address for every request and all anonymous traffic would share
 * one rate-limit bucket. Here hop 0 must be an internal address (Caddy talks
 * to the API over a Docker network); the remaining hops are trusted by count,
 * as before.
 */
export function hopCountTrust(hops: number): TrustProxyFn {
  return (address, hop) => hop < hops && (hop > 0 || isInternalPeerAddress(address))
}

/**
 * TRUST_PROXY: "0" or "false" disables, a number N trusts N proxies (2 when
 * Cloudflare sits in front of Caddy), "true" means 1. Unset: one proxy in
 * production, disabled elsewhere.
 */
export function resolveTrustProxy(
  raw: string | undefined,
  nodeEnv: string | undefined,
): false | TrustProxyFn {
  const tp = raw?.trim().toLowerCase()
  if (tp === '0' || tp === 'false') return false
  if (tp && /^\d+$/.test(tp)) return hopCountTrust(Number(tp))
  if (tp === 'true') return hopCountTrust(1)
  return nodeEnv === 'production' ? hopCountTrust(1) : false
}
