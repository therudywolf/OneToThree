// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Required Notice: Copyright (c) 2026 Rudy Wolf (https://github.com/therudywolf)

import cookie from '@fastify/cookie'
import cors, { type FastifyCorsOptions } from '@fastify/cors'
import helmet from '@fastify/helmet'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import { verifySessionJwt, type SessionJwtPayload } from './lib/auth-user.js'
import { authRoutes } from './routes/auth.js'
import { passkeyRoutes } from './routes/passkey.js'
import { chatsRoutes } from './routes/chats.js'
import { messagesRoutes } from './routes/messages.js'
import { pushRoutes } from './routes/push.js'
import { userRoutes } from './routes/users.js'
import { webrtcRoutes } from './routes/webrtc.js'
import { storageRoutes } from './routes/storage.js'
import { mediaBlobRoutes } from './routes/media-blob.js'
import { mediaDriver, mediaPublicBase } from './lib/media-driver.js'
import { adminRoutes } from './routes/admin.js'
import { vaultRoutes } from './routes/vault.js'
import { wsRoutes, MAX_WS_MESSAGE_BYTES } from './routes/ws.js'
import { devicesRoutes } from './routes/devices.js'
import { keysRoutes } from './routes/keys.js'
import { callRoutes } from './routes/call.js'
import { stickersRoutes } from './routes/stickers.js'
import { gifFavoritesRoutes } from './routes/gif-favorites.js'
import { gifRoutes } from './routes/gif.js'
import { sql } from 'drizzle-orm'
import { linkPreviewRoutes } from './routes/link-preview.js'
import { pollsRoutes } from './routes/polls.js'
import { guestRoutes } from './routes/guest.js'
import { isGuestAllowedRoute } from './lib/guest-allowed-routes.js'
import { startGuestSweeper } from './lib/guest-sweeper.js'
import { readFmSessionToken } from './lib/session-cookie.js'
import { writeApiAccessLog } from './lib/api-access-log.js'
import { registerGlobalErrorHandler } from './lib/error-handler.js'
import { getFeatureFlags, type FeatureFlags } from './lib/feature-flags.js'
import {
  SERVER_BUILT_AT,
  SERVER_COMMIT_SHA,
  SERVER_VERSION,
} from './lib/build-info.js'
import { getBooleanSetting } from './lib/instance-settings.js'
import { logCounterHooks } from './lib/log-counters.js'
import { authorizeMetrics, metricsToken, renderMetrics } from './lib/metrics.js'
import { requireSecret } from './lib/read-secret.js'
import { getRedis } from './lib/redis.js'
import { assertTotpWrapKeySecurityEnv } from './lib/totp-crypto.js'
import { resolveTrustProxy } from './lib/trust-proxy.js'
import { webviewCorsOrigins } from './lib/webview-origins.js'
import { db } from './db/index.js'

/**
 * D12: cache the verified session JWT for the lifetime of a single request.
 * `verifySessionJwt` reads the cookie, verifies the signature, and round-trips
 * Redis for the jti denylist. Several routes (and getAuthUser) call it 2-3×
 * per request — each repeat is a redundant Redis hit. The cookie cannot change
 * mid-request, so we memoize the *cookie-derived* payload on the request object.
 *
 * Only the no-explicit-token (cookie) path is memoized; callers that pass an
 * explicit token (ws tickets, refresh) keep calling verifySessionJwt directly.
 */
declare module 'fastify' {
  interface FastifyRequest {
    /** Verified `fm_session` payload (or null), cached per request. */
    sessionJwt(): Promise<SessionJwtPayload | null>
  }
  interface FastifyInstance {
    /** Feature flags (Lite self-host), resolved once at build from FEATURE_* env. */
    featureFlags: FeatureFlags
  }
}

function normalizeHttpOrigin(raw: string | undefined): string | null {
  const value = raw?.trim()
  if (!value) return null
  try {
    const u = new URL(value)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.origin
  } catch {
    return null
  }
}

function normalizeMobileOrigin(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  try {
    const u = new URL(value)
    if (
      u.protocol !== 'https:' &&
      u.protocol !== 'http:' &&
      u.protocol !== 'capacitor:' &&
      u.protocol !== 'tauri:'
    ) {
      return null
    }
    // Non-standard app schemes (Capacitor WebView, Tauri WebView) have no
    // meaningful `origin` per the URL spec, so reconstruct it from protocol+host.
    if (u.protocol === 'capacitor:' || u.protocol === 'tauri:') return `${u.protocol}//${u.host}`
    return u.origin
  } catch {
    return null
  }
}

/** Enforces CORS + Redis in production — extracted for unit tests (no Fastify init). */
export function assertProdSecurityEnv(): void {
  const isProd = process.env.NODE_ENV === 'production'
  const corsOriginsRaw =
    process.env.CORS_ORIGIN?.split(',')
      .map((o) => o.trim())
      .filter(Boolean) ?? []
  const redisUrl = process.env.REDIS_URL?.trim() ?? ''

  if (isProd) {
    if (corsOriginsRaw.length === 0 || corsOriginsRaw.some((o) => o === '*')) {
      throw new Error(
        'CORS_ORIGIN must be set to explicit origin(s) in production (never use *)'
      )
    }
    if (!redisUrl) {
      throw new Error('REDIS_URL must be set in production (security-critical state storage)')
    }
  }

  assertTotpWrapKeySecurityEnv()
}

export async function buildApp() {
  /**
   * Behind Caddy/nginx: trust X-Forwarded-* for real client IPs. Set as a
   * *hop count* (number of reverse proxies in front of the API) rather than
   * a boolean: a plain `true` trusts the whole X-Forwarded-For chain, so a
   * client can inject `X-Forwarded-For: 127.0.0.1` and impersonate the
   * loopback address — bypassing the rate-limit allowList below. With a hop
   * count, only the addresses appended by our own proxies are trusted.
   * Defaults to 1 in production (Caddy); set TRUST_PROXY=2 if also behind
   * Cloudflare, or TRUST_PROXY=0 to disable. Passed to Fastify as a function
   * that also requires the socket peer to be internal: Fastify 5.12+ ignores
   * a plain number (see lib/trust-proxy.ts).
   */
  const trustProxy = resolveTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV)

  const app = Fastify({
    // The hook counts warnings and errors as they are written (see
    // lib/log-counters.ts). A background job failing on every tick used to be
    // invisible for days because the only trace was a `"level":40` line nobody
    // read; the admin panel now shows the tally.
    logger: { hooks: logCounterHooks },
    trustProxy,
    // Default body cap; routes that need more (vault sync, prekey upload)
    // bump it via per-route `bodyLimit`. The Fastify default of 1 MiB was
    // fine for everything except `/messages/send` for PUBLIC chats (which
    // can ship attachment-encoded plaintext) — explicit cap keeps abuse
    // bounded while letting individual routes opt into more.
    bodyLimit: 1 * 1024 * 1024,
  })

  // Feature flags (Lite self-host) resolved once at build from FEATURE_* env (all
  // default ON, so the full build is unchanged). Decorated so route plugins (the
  // storage media gate, the ws call gate) can read them, and used below to SKIP
  // registering whole route groups a disabled instance must not expose — server
  // enforcement behind the client UI gating, not just cosmetic hiding.
  const flags = getFeatureFlags()
  app.decorate('featureFlags', flags)

  registerGlobalErrorHandler(app)

  // NOTE: setNotFoundHandler is deliberately registered AFTER @fastify/rate-limit
  // below, so it can carry the limiter as a preHandler — see there.

  assertProdSecurityEnv()

  const corsOriginsRaw =
    process.env.CORS_ORIGIN?.split(',')
      .map((o) => o.trim())
      .filter(Boolean) ?? []
  const corsOriginsValid = corsOriginsRaw.filter(
    (raw) => normalizeMobileOrigin(raw) !== null
  )
  const invalidCorsOrigins = corsOriginsRaw.filter(
    (raw) => normalizeMobileOrigin(raw) === null
  )
  if (invalidCorsOrigins.length > 0) {
    process.stderr.write(
      `${JSON.stringify({
        level: 'warn',
        msg: 'CORS_ORIGIN: ignoring entries that are not valid origin URLs (need scheme, e.g. https://app.example.com)',
        dropped: invalidCorsOrigins,
      })}\n`
    )
  }
  if (
    process.env.NODE_ENV === 'production' &&
    corsOriginsRaw.length > 0 &&
    corsOriginsValid.length === 0
  ) {
    throw new Error(
      `CORS_ORIGIN has no valid origins after parsing — fix or remove invalid entries. Raw: ${corsOriginsRaw.join(', ')}`
    )
  }

  // Shared with the S3 bucket policy (lib/webview-origins.ts): the two used to
  // carry separate lists, and the object store's copy was missing the WebView
  // origins entirely — so media failed in the APK while the API worked.
  const mobileCorsOrigins = webviewCorsOrigins()
  const corsOriginsList = Array.from(
    new Set(
      [...corsOriginsValid, ...mobileCorsOrigins]
        .map((o) => normalizeMobileOrigin(o))
        .filter((o): o is string => !!o)
    )
  )

  const corsOriginSet = new Set(corsOriginsList)
  const corsOrigins: FastifyCorsOptions['origin'] =
    corsOriginsValid.length > 0
      ? (
          origin: string | undefined,
          callback: (err: Error | null, allow: string | boolean | RegExp) => void
        ) => {
          if (!origin) {
            callback(null, true)
            return
          }
          callback(null, corsOriginSet.has(origin))
        }
      : true
  const apiOrigin = normalizeHttpOrigin(process.env.NEXT_PUBLIC_API_URL)
  // Where media bytes actually come from. On the fs driver that is this API's
  // own public base (MEDIA_PUBLIC_URL); on S3 it is the object store. Getting
  // this wrong does not fail loudly -- it fails as pictures that never appear,
  // with only a CSP line in the browser console to say why.
  const storageOrigin = normalizeHttpOrigin(
    mediaDriver() === 'fs'
      ? mediaPublicBase() || process.env.NEXT_PUBLIC_API_URL
      : process.env.MINIO_PUBLIC_URL
  )
  const gifMediaOrigins = ['https://*.giphy.com', 'https://media.tenor.com', 'https://*.tenor.com']
  const gifApiOrigins = ['https://api.giphy.com', 'https://api.tenor.com', 'https://tenor.googleapis.com']
  const connectSrc = new Set<string>(["'self'", 'wss:', 'https:', 'https://cdn.jsdelivr.net/npm/'])
  const imgSrc = new Set<string>(["'self'", 'blob:', 'data:', 'https://cdn.jsdelivr.net', ...gifMediaOrigins])
  const mediaSrc = new Set<string>(["'self'", 'blob:', ...gifMediaOrigins])
  for (const origin of corsOriginsList) connectSrc.add(origin)
  for (const origin of gifApiOrigins) connectSrc.add(origin)
  if (apiOrigin) {
    connectSrc.add(apiOrigin)
    imgSrc.add(apiOrigin)
    mediaSrc.add(apiOrigin)
  }
  if (storageOrigin) {
    connectSrc.add(storageOrigin)
    imgSrc.add(storageOrigin)
    mediaSrc.add(storageOrigin)
  }

  await app.register(rateLimit, {
    /**
     * Budget per minute — SPLIT by whether we know who is asking.
     *
     * A flat 100/min throttled ordinary use. Opening the app costs a burst
     * before the user has done anything: session, chat list, presence, key
     * inventory, call config, version — and then ONE presign per attachment as
     * a media-heavy chat scrolls into view. Two of those chats, or a couple of
     * reloads while testing, and the app starts 429-ing its own owner; that is
     * exactly what the production logs showed (bursts on /users/me, /chats,
     * /users/presence, /keys/inventory during a normal session).
     *
     * Anonymous traffic keeps the tight budget, because that is the traffic
     * this limiter exists for. A signed-in session gets room to work: the
     * account is identified, the security-critical throttles (auth, recovery,
     * upload presign) are separate route-level budgets that this does not
     * loosen, and abusing your own account is not the threat model.
     */
    max: (_req: FastifyRequest, key: string) =>
      key.startsWith('user:') ? 400 : 100,
    timeWindow: '1 minute',
    // Counters must survive a deploy. The default LocalStore is per-process, so
    // `docker compose up -d --build api` (and any OOM/`restart: unless-stopped`
    // bounce) handed every attacker a fresh budget — and two api replicas would
    // each get their own. REDIS_URL is already a hard production requirement
    // (assertProdSecurityEnv), and @fastify/rate-limit namespaces its keys per
    // route, so the route-level `config.rateLimit` overrides stay independent.
    redis: getRedis() ?? undefined,
    // Fail OPEN on a store error: this limiter is abuse control, not an
    // authorization boundary, and 500-ing every request during a Redis blip is a
    // far worse outage than a window of unthrottled traffic. The auth lockout
    // (per-username, Redis-backed, fail-closed) is the security-critical layer.
    skipOnError: true,
    allowList: (request: FastifyRequest) => {
      // Escape hatch for load / end-to-end harnesses ONLY (e.g. the multi-account
      // e2e suite behind a reverse proxy, where requests don't arrive from
      // loopback). NEVER set this in production — it disables all rate limiting.
      if (process.env.RATE_LIMIT_DISABLED === '1') return true
      // Key the loopback bypass on the RAW SOCKET address, never on `request.ip`.
      // With trustProxy set (1 in production) `request.ip` is derived from
      // X-Forwarded-For, so any client able to reach the API directly — which the
      // shipped docker-compose.yml allows via `ports: "8080:8080"` — could send
      // `X-Forwarded-For: 127.0.0.1` and skip EVERY limiter, including the
      // 5-per-15-min /auth/verify budget. The socket address cannot be spoofed.
      const raw = request.socket.remoteAddress?.trim()
      return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1'
    },
    /**
     * Key AUTHENTICATED traffic by user, anonymous traffic by IP.
     *
     * Keying everything by IP means everyone behind one NAT — an office, a
     * campus, a CGNAT carrier — shares a single budget, so a handful of ordinary
     * users throttle each other. That is not theoretical: a 30/min IP budget on
     * the ECDH-publish challenge silently stopped devices from registering their
     * encryption keys, and the only symptom peers ever saw was "this contact has
     * no encryption keys yet". Per-user keying removes the collision while
     * keeping the cap that matters — one account still cannot exceed its own
     * budget, and unauthenticated abuse is still capped per address.
     *
     * The session lookup is the SAME memoized `sessionJwt()` every route uses
     * (D12), so this costs at most one verify per request, shared downstream.
     * It must be the verified payload, never the raw cookie: a forged cookie
     * would otherwise let an attacker pick someone else's bucket — or mint a
     * fresh one per request and evade the limiter entirely.
     */
    keyGenerator: async (request: FastifyRequest) => {
      try {
        const session = await request.sessionJwt()
        if (session?.sub) return `user:${session.sub}`
      } catch {
        /* fall through to the address */
      }
      return `ip:${request.ip}`
    },
  })

  // Unmatched paths must be throttled too. Without a limiter here every
  // `/api/<anything>` was free: an attacker could enumerate the whole path space
  // at line speed to fingerprint which feature-gated route groups this instance
  // registered (a disabled group 404s, an enabled one 401/403s), and each probe
  // still paid a full Fastify lifecycle.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_request, reply) => {
    reply.status(404).send({ error: 'NOT_FOUND' })
  })

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://cdn.jsdelivr.net/npm/"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: Array.from(imgSrc),
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        connectSrc: Array.from(connectSrc),
        mediaSrc: Array.from(mediaSrc),
        workerSrc: ["'self'", "blob:"],
        upgradeInsecureRequests: [],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginEmbedderPolicy: false,
  })

  await app.register(cors, {
    origin: corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Client-Device-Id',
      'X-Device-Name',
      'X-Nonce',
      'X-Signature',
      'X-TOTP-Code',
      // Native apps (Capacitor/Tauri) tag every request with this so the server
      // returns the session JWT in the body. Tauri's WebView enforces CORS and
      // preflights this custom header — omitting it here CORS-blocks every auth
      // call and breaks desktop login entirely. (Capacitor escapes only because
      // CapacitorHttp bypasses browser CORS.)
      'X-Native-Client',
    ],
  })

  await app.register(cookie)

  // CSRF defense (#39): body-less "simple request" mutations (POST /auth/logout,
  // /auth/refresh, /auth/clear-session, /auth/2fa/setup) don't trigger a CORS
  // preflight, so a cross-site page could fire them with the SameSite=None
  // session cookie. Reject any state-changing request whose Origin header is
  // present but not in the CORS allowlist (same set CORS itself enforces). A
  // missing Origin (curl / server-to-server / some native clients) is allowed —
  // browsers always set Origin on cross-origin POSTs, so its absence can't be a
  // cross-site browser attack. Only enforced when an allowlist is configured
  // (prod requires one via assertProdSecurityEnv).
  if (corsOriginsValid.length > 0) {
    const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
    app.addHook('onRequest', async (request, reply) => {
      // A WebSocket handshake is a GET, so the mutating-method filter below
      // never saw it — yet it is the single most dangerous cross-site request
      // in the app. CORS does not apply to WebSockets, and in production the
      // session cookie is deliberately SameSite=None (the web origin and the
      // api origin are siblings), so ANY page on the internet could open
      // `wss://api.<domain>/api/ws`, have the browser attach the victim's
      // cookie, and get a fully authenticated socket in their name — reading
      // realtime traffic and sending frames as them (Cross-Site WebSocket
      // Hijacking). Browsers always set Origin on a WS handshake, so checking
      // it here is a complete browser-side defense; a MISSING Origin is still
      // allowed for the same reason as below (native clients, server-to-server).
      const isWsUpgrade =
        request.method === 'GET' &&
        typeof request.headers.upgrade === 'string' &&
        request.headers.upgrade.toLowerCase() === 'websocket'
      if (!isWsUpgrade && !MUTATING_METHODS.has(request.method)) return
      const origin = request.headers.origin
      if (origin && !corsOriginSet.has(origin)) {
        return reply.status(403).send({ error: 'CROSS_ORIGIN_FORBIDDEN' })
      }
    })
  }

  // One-shot startup diagnostics for the most-misconfigured knobs. Helps
  // operators spot the "logs in but client says still anonymous" class of
  // bugs: CORS origin missing, COOKIE_DOMAIN unset across sibling subdomains,
  // mobile-CORS toggle disagreeing with cookie SameSite policy.
  app.log.info(
    {
      corsOrigins: corsOriginsList,
      cookieDomain: process.env.COOKIE_DOMAIN?.trim() || null,
      cookieSecure: process.env.COOKIE_SECURE === '1' || process.env.NODE_ENV === 'production',
      allowMobileCors: (process.env.CORS_ALLOW_MOBILE_APP ?? '1').trim() !== '0',
      apiPublicUrl: process.env.NEXT_PUBLIC_API_URL?.trim() || null,
    },
    '[boot] effective auth/CORS config'
  )
  if (
    process.env.NODE_ENV === 'production' &&
    corsOriginsList.some((o) => !o.startsWith('http://localhost')) &&
    !process.env.COOKIE_DOMAIN?.trim()
  ) {
    app.log.warn(
      'COOKIE_DOMAIN is unset but CORS allows non-localhost origins — set COOKIE_DOMAIN to the registrable parent (e.g. onetothree.ru) so the session cookie is shared between sibling subdomains.'
    )
  }

  const jwtSecret = requireSecret('JWT_SECRET')
  if (jwtSecret.length < 32) {
    throw new Error(
      'FATAL: JWT_SECRET must be at least 32 characters. Generate with: openssl rand -hex 32'
    )
  }

  await app.register(jwt, {
    secret: jwtSecret,
    sign: { algorithm: 'HS256', expiresIn: '24h', iss: 'onetothree' },
    verify: { allowedIss: 'onetothree', algorithms: ['HS256'] },
  })

  // Transport-level memory backstop. Without it @fastify/websocket uses ws's
  // 100 MiB default, so a hostile client could make the server fully buffer a
  // ~100 MiB frame before the app-level 64 KiB check (ws.ts) even runs —
  // amplifiable. Cap a few multiples above the app limit: legit frames are
  // <=64 KiB and frames up to this cap still get the graceful app-level close
  // (1009 + MESSAGE_TOO_LARGE); anything larger ws drops at the protocol level.
  await app.register(websocket, {
    options: { maxPayload: MAX_WS_MESSAGE_BYTES * 4 },
  })

  // D12: per-request memoization of the cookie-derived session JWT. A WeakMap
  // keyed by the request keeps the cache off the public request shape and avoids
  // leaking between requests. `decorateRequest` with a function lets every route
  // (and getAuthUser) share a single verify + Redis denylist round-trip.
  const sessionJwtCache = new WeakMap<
    FastifyRequest,
    Promise<SessionJwtPayload | null>
  >()
  app.decorateRequest('sessionJwt', function (this: FastifyRequest) {
    let cached = sessionJwtCache.get(this)
    if (!cached) {
      cached = verifySessionJwt(this)
      sessionJwtCache.set(this, cached)
    }
    return cached
  })

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id)
  })

  // Deny-by-default guest gate (docs/project/GUEST_MODE_CONCEPT.ru.md §6.3).
  // A temp-chat guest session carries `grp:'guest'`; outside the explicit
  // allowlist every route — including any future one — answers 403 from this
  // single chokepoint. Decode-only (no signature verify) is sound here because
  // the gate can only DENY: forging a token without the claim gains nothing
  // (getAuthUser still rejects the bad signature), and forging one WITH the
  // claim only restricts the forger. The authoritative user_group check stays
  // in the handlers via getAuthUser.
  app.addHook('onRequest', async (request, reply) => {
    const token = readFmSessionToken(request)
    if (!token) return
    let grp: string | undefined
    try {
      grp = app.jwt.decode<{ grp?: string }>(token)?.grp
    } catch {
      return
    }
    if (grp !== 'guest') return
    if (isGuestAllowedRoute(request.method, request.routeOptions?.url)) return
    return reply.status(403).send({ error: 'GUEST_FORBIDDEN' })
  })

  // Always-on core (text messaging, auth, devices, keys, chats, polls, vault).
  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(passkeyRoutes, { prefix: '/api/auth/passkey' })
  await app.register(userRoutes, { prefix: '/api/users' })
  await app.register(chatsRoutes, { prefix: '/api/chats' })
  await app.register(messagesRoutes, { prefix: '/api/messages' })
  // storageRoutes is SHARED (chat media + always-on avatars); the media-only
  // endpoints self-gate on flags.media via a preHandler, /avatar-url stays open.
  await app.register(storageRoutes, { prefix: '/api/storage' })
  // Byte transport for MEDIA_DRIVER=fs. On the S3 driver these routes are never
  // registered, so the endpoints simply do not exist.
  if (mediaDriver() === 'fs') {
    await app.register(mediaBlobRoutes, { prefix: '/api/media' })
  }
  await app.register(vaultRoutes, { prefix: '/api/vault' })
  await app.register(linkPreviewRoutes, { prefix: '/api' })
  await app.register(wsRoutes, { prefix: '/api' })
  await app.register(devicesRoutes, { prefix: '/api/devices' })
  await app.register(keysRoutes, { prefix: '/api/keys' })
  await app.register(pollsRoutes, { prefix: '/api/polls' })

  // Optional feature route groups — skipped entirely (→ 404) when the instance
  // disables the feature, so a Lite server can't be poked to start a call, fetch
  // a GIF, register push, or reach the admin panel it turned off.
  if (flags.calls) {
    await app.register(webrtcRoutes, { prefix: '/api' })
    await app.register(callRoutes, { prefix: '/api' })
  }
  if (flags.stickers) {
    await app.register(stickersRoutes, { prefix: '/api/stickers' })
  }
  if (flags.gif) {
    await app.register(gifFavoritesRoutes, { prefix: '/api/gif-favorites' })
    await app.register(gifRoutes, { prefix: '/api/gif' })
  }
  if (flags.push) {
    await app.register(pushRoutes, { prefix: '/api/push' })
  }
  if (flags.admin) {
    await app.register(adminRoutes, { prefix: '/api/admin' })
  }
  if (flags.guests) {
    await app.register(guestRoutes, { prefix: '/api' })
  }

  // The guest sweeper runs regardless of FEATURE_GUESTS so that turning the
  // flag off still cleans up existing guests, dead links, and temp chats.
  if (process.env.NODE_ENV !== 'test') {
    const stopGuestSweeper = startGuestSweeper(app.log)
    app.addHook('onClose', async () => stopGuestSweeper())
  }

  app.get('/health', async () => ({ ok: true }))

  // Public version probe — clients poll this to detect a new release and
  // prompt the user to refresh. Reads VERSION at module load (cached for
  // process lifetime; a deploy rebuilds the container so the cache is
  // implicitly invalidated).
  app.get('/version', async () => ({
    version: SERVER_VERSION,
    commit: SERVER_COMMIT_SHA,
    built_at: SERVER_BUILT_AT,
  }))

  // Public capability probe (Lite self-host). The client reads this once at
  // startup to hide UI for features this instance doesn't run. All flags default
  // ON, so the full build reports everything enabled. See feature-flags.ts.
  // Exposed at root (infra/healthcheck convention, next to /version) AND under
  // /api so the same-origin web client — whose base is `<origin>/api` — can reach
  // it without a dedicated host.
  // `openRegistration` is the one knob an admin can flip at runtime (it gates a
  // branch, not a route group), so it is read from the instance settings and
  // never from the boot snapshot — which no longer carries it at all. Otherwise
  // closing sign-ups in the panel left every client still showing the "create
  // account" tab until the next restart.
  const capabilitiesHandler = async () => ({
    features: {
      ...flags,
      openRegistration: await getBooleanSetting('open_registration'),
    },
  })
  app.get('/capabilities', capabilitiesHandler)
  app.get('/api/capabilities', capabilitiesHandler)

  // Deploy-version probe for the client's update banner (version-check.ts polls
  // this every 15 min). It 404'd since forever — the banner never fired and the
  // recurring 404s fed edge anti-bot heuristics. Reads /app/VERSION (copied in
  // the api image) with an APP_VERSION env override; null = "unknown", which the
  // client treats as no-change.
  let cachedVersion: string | null | undefined
  app.get('/api/version', async () => {
    if (cachedVersion === undefined) {
      const fromEnv = process.env.APP_VERSION?.trim()
      if (fromEnv) {
        cachedVersion = fromEnv
      } else {
        try {
          const { readFile } = await import('node:fs/promises')
          cachedVersion = (await readFile('/app/VERSION', 'utf8')).trim() || null
        } catch {
          cachedVersion = null
        }
      }
    }
    return { version: cachedVersion }
  })

  // Prometheus scrape target. Registered ONLY when METRICS_TOKEN is set, so an
  // instance that did not ask for metrics answers 404 rather than serving them
  // to whoever guesses the path. See lib/metrics.ts for why it carries no
  // per-user labels and does no I/O.
  if (metricsToken()) {
    app.get('/metrics', async (request, reply) => {
      if (!authorizeMetrics(request.headers.authorization)) {
        // 404, not 401: a wrong token should not confirm that this instance
        // exposes metrics at all.
        return reply.status(404).send({ error: 'NOT_FOUND' })
      }
      return reply
        .header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
        .header('Cache-Control', 'no-store')
        .send(renderMetrics({ version: SERVER_VERSION, commit: SERVER_COMMIT_SHA }))
    })
    app.log.info('metrics endpoint enabled at GET /metrics (bearer token required)')
  }

  app.get('/health/ready', async (request, reply) => {
    try {
      await db.execute(sql`SELECT 1`)
      return { ok: true, db: 'up' }
    } catch (err) {
      request.log.error(err, 'health/ready: db check failed')
      return reply.status(503).send({ ok: false, db: 'down' })
    }
  })

  if (process.env.API_FILE_LOG === '1') {
    app.addHook('onResponse', (request, reply, done) => {
      const ip = request.ip
      writeApiAccessLog(
        `${request.method} ${request.url} ${reply.statusCode} ip=${ip} ua=${request.headers['user-agent'] ?? ''}`
      )
      done()
    })
  }

  return app
}