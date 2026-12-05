# Changelog

All notable changes to OneToThree are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

---

## [Unreleased]

### 2026-12-05 — `deploy.sh` reads `.env.prod`

`deploy.sh` ran compose without `--env-file`, so `docker-compose.prod.yml` was interpolated
from `./.env`. On a host where that file lags `.env.prod`, `METRICS_TOKEN: ${METRICS_TOKEN:-}`
resolved to an empty string and overrode the `env_file` value: the api never registered
`GET /metrics` and the scrape alert fired until the stack was redeployed with
`scripts/deploy-prod.sh`.

#### Fixed
- Every compose call in `deploy.sh` (image snapshot, `pg_dump`, `up`, the printed rollback
  commands) passes `--env-file .env.prod`, the file `scripts/deploy-prod.sh` and the api/web
  `env_file` entries already use. The script stops before doing anything if `.env.prod` is
  missing.

### 2026-12-03 — LiveKit: `LIVEKIT_EXCLUDE_INTERFACES`

With host networking LiveKit binds its UDP media port (`rtc.udp_port`) on the address of
every host interface. When two interfaces carry the same address (a pair of VPN tunnels
numbered identically is enough), the second bind fails with `listen udp ADDR:50000: bind:
address already in use` and the SFU never starts; a running container does not notice, so it
shows up at the next recreate or reboot.

#### Added
- `LIVEKIT_EXCLUDE_INTERFACES` (`.env.prod`, comma-separated interface names, empty by
  default = unchanged behaviour). `docker/livekit/entrypoint.sh` splices the names into a
  copy of `livekit.yaml` as `rtc.interfaces.excludes` (the file is read literally, no
  `${VAR}`), at the new `# LIVEKIT_EXCLUDE_INTERFACES` marker line under `rtc:`. Bad names, a
  missing marker or no `--config` argument stop the container with a message instead of being
  ignored. Documented in `config/env/.env.prod.example`.

### 2026-12-03 — licence changed to PolyForm Noncommercial 1.0.0

The project moves from the GNU AGPL v3.0 to the PolyForm Noncommercial License
1.0.0 (source-available): reading, running, self-hosting, forking and changing it
is free for non-commercial purposes with the credit kept; commercial use is not
allowed. Copies obtained before the change, v0.11.1 and earlier included, stay
under the AGPL ([`8e6731a`](https://github.com/therudywolf/OneToThree/tree/8e6731ad5f9833197f3160b59f67471a64235361) is the last commit under it).
Nothing in the behaviour of the app changes.

#### Changed
- `LICENSE` is the official text with the `Required Notice` line; new `NOTICE`
  lists what the licence does not cover (name and logo, three sound files of
  undocumented origin, the MediaPipe model, the Gradle wrapper) and the
  third-party components that keep their own terms.
- `SPDX-License-Identifier` and `Required Notice` in the header of every source
  file that had an AGPL line; `license` in the four `package.json` files, both
  lockfiles and `Cargo.toml`; `copyright` in `tauri.conf.json`.
- README, README.ru, FOSS, FOSS.ru, CONTRIBUTING: the new terms in plain words and
  a paragraph on the earlier versions. CONTRIBUTING: contributions come under the
  same licence and the contributor lets the maintainer relicense them.
- In the client: footer of the legal pages, the licence sentences of the terms and
  the privacy policy (their "last updated" date is now 2026-12-03), and the two
  unused `welcome.licenseLink` strings, which still said MIT.

### 2026-12-03 — design-token linter passes under STRICT=1

`node scripts/audit-security-lint.mjs` with `STRICT=1` (the
`audit-security-design-tokens` job of `prod-checks`) counted 17 violations: 13
palette literals in the admin panel and the login QR tile, 4 `bg-[#hex]` dots in
the call overlay and the meeting participants panel. It reports 0 now. Nothing is
meant to look different: every renamed utility compiles to the same colour
(checked rule by rule on the built CSS).

#### Changed
- Six fixed-hue colour tokens next to the theme palette (`client/tailwind.config.ts`,
  values in `:root` of `globals.css`): `status-ok` / `status-warn` (the
  connection-quality traffic light), `group-creator` / `group-premium` /
  `group-test` (account-group badges in the admin panel) and `paper` (the white
  tile behind the login QR code). ThemeApplicator does not touch them, so they read
  the same on every theme, which is what a traffic light and a scannable QR need;
  `--success` and `--neon-amber` are one value in most palettes. They hold their
  channels as `r g b` so `/alpha` still works: a plain `var()` colour cannot take an
  opacity modifier in Tailwind 3 and the utility is not generated at all.

---

## [0.11.1] — 2026-12-03

The first release since 0.11.0 (2026-09-07): dependency security fixes (Next.js,
Fastify, Capacitor and the rest of both lockfiles), per-user TURN credentials,
hardened containers, and the phone-navigation fixes that missed 0.11.0 — the
chat list as the start screen and a three-tab bar.

Android APK built by hand on the prod host with the same release key as 0.11.0,
so it installs over 0.11.0 — nothing to uninstall. Desktop bundles need a machine
of each OS, and a platform without one is simply not in the release; the release
page lists the files that are. macOS: no machine to build on, so no dmg.

### 2026-12-03 — dependency security fixes

`npm audit` on main reported 2 critical and 8 high advisories in the root lock,
and the client's own lock (the one the web image is built from) had a similar
set. Both locks now audit clean (`npm audit`: 0 at every level).

#### Security
- Direct bumps: fastify 5.8.5 → 5.12.8, zod 3.25 → 4.6 on the server (no code
  changes needed), Capacitor 8.4 → 8.6, serwist and `@serwist/next` 9.5 → 9.6,
  vitest 4.1.10 → 4.1.12, dompurify → 3.5.
- Root overrides: `tar ^8.1.0` (the Capacitor CLI still asks for tar 7 and every
  fix landed in 8.x; its `extract({ file, cwd })` call works unchanged),
  `websocket-driver ^0.8.3` (firebase-admin → faye-websocket), `ws ^8.23.1`,
  `js-yaml ^4.3.2`, `cross-spawn ^7.1.2`, `vite ^7.3.8`. The global
  `glob ^10.4.6` override is gone: it pinned serwist and rimraf below the glob fix.
- `client/package.json` carries the overrides its standalone lock needs.

#### Fixed
- **`TRUST_PROXY` works again on Fastify 5.12+.** Fastify now treats a numeric
  `trustProxy` as "trust nothing", so after the bump `request.ip` would have been
  Caddy's address for every request and all anonymous traffic would have shared
  one rate-limit bucket. `server/src/lib/trust-proxy.ts` passes a trust function
  instead: the same hop count, and the socket peer must be loopback or a private
  address. A client that reaches the published API port directly can no longer
  pick its IP through `X-Forwarded-For`. Tests: `server/src/lib/trust-proxy.test.ts`.

### 2026-11-16 — web reaches the api by container name

Docker's DNS on the shared `edge` network returned two addresses for the alias
`api` — ours and wolf4x-cloud-api's — so about half of the fresh connections the
web container opened to `http://api:8080` landed on the other stack and got a
404 (measured from inside web: 10 of 20 and 11 of 20 requests).

#### Fixed
- **`API_INTERNAL_URL` is now `http://forestmessenger-api-1:8080`** — the default
  in `docker-compose.prod.yml` (`name: forestmessenger` fixes the container name)
  and documented in `config/env/.env.prod.example`. The value is baked into the
  image's `/api/*` rewrite (`routes-manifest.json`) and read at runtime by
  `proxy.ts`, so web was rebuilt and swapped: against the running image only that
  destination and the build id differ. From inside web, 20 of 20 requests to the
  api answer 200 (the alias still gives 9 + 11 404s for comparison). Caddy's
  `web:3000` and `minio:9000` upstreams moved to container names in the same
  change (that config lives in the separate caddy repo).
- `docs/OPS.md` gets the symptom, the check and the rebuild-required warning.

### 2026-11-16 — MinIO is built from source

Upstream archived MinIO in April 2026 and deleted the `minio/minio` image from
Docker Hub. The three compose files pinned
`minio/minio:RELEASE.2025-04-22T22-12-26Z`, which no longer pulls on a fresh
machine, and the copy that kept running carried seven fixable CRITICAL findings
(Go stdlib, `grpc`, `amqp091-go`) that nobody will patch upstream.

#### Changed
- **`minio` is built from `docker/minio/Dockerfile`** in all three compose files
  (image `forestmessenger-minio:2025-10-15-r1`). It is the last upstream release,
  `RELEASE.2025-10-15T17-29-55Z`, fetched by commit id, compiled with Go 1.27.4
  and with `google.golang.org/grpc` v1.79.3 and `amqp091-go` v1.13.0; `mc` (the
  healthcheck client) is rebuilt the same way. Same UBI micro base, entrypoint,
  `*_FILE` variables, volume and healthcheck as the official image, so it is a
  drop-in. Trivy: 0 fixable CRITICAL (was 7 of 9). The two that remain,
  CVE-2026-33322 (OIDC) and CVE-2026-33419 (LDAP login), have no fix in any
  community source and concern features this stack does not use.
- Compatibility was checked with the app's own S3 code (`server/src/lib/s3.ts`:
  bucket setup with policy and CORS, SDK and presigned uploads, presigned reads,
  the Deny-unless-SigV4 policy): 16 checks pass on the new image over data
  written by the old one, and again after a rollback from a copy of the volume.

#### Upgrading
- **Copy the data volume before switching an existing install**: a newer MinIO
  rewrites metadata on `/data`. The procedure, with the rollback, is in
  `docker/minio/README.md`. Build on a workstation, not on a small host: the
  build needs several minutes and 2–3 GB of RAM.

### 2026-11-16 — prod deploys build one image at a time

`scripts/deploy-prod.sh` handed `web` and `api` to a single
`docker compose up --build`, which builds every service at once. On the 8 GB
production host that raised a critical `MemoryPressureHigh` alert on 2026-11-12.

#### Fixed
- **`deploy-prod.sh` builds the images one at a time.** `COMPOSE_PARALLEL_LIMIT=1`
  is now exported (an operator's own value wins), but it is not what does the
  work: on Compose v5 image builds are delegated to buildx bake, which starts
  every target together. Measured: two toy builds began in the same second with
  the limit at 1, and with `COMPOSE_BAKE=false` as well. The script therefore
  runs one `docker compose build <service>` per service first, so the
  `up --build` that follows only finds every layer cached and swaps the
  containers. A failed build now stops the deploy before anything is swapped.
  Pinned by five tests in `scripts/lib/build-stamp.test.mjs`: one build per
  service, all of them before the swap, the limit defaulting to 1, an operator's
  value kept, a failed build stopping the run. Not changed: the self-host
  `deploy.sh`.

### 2026-11-13 — the web image stops shipping a vulnerable Next.js

Trivy on the deployed web image reported five CRITICAL findings, all in
`next@16.2.11`, all with a fix.

#### Security
- **`next` 16.2.11 → 16.4.6** (and `eslint-config-next` with it). Clears
  CVE-2026-75604, GHSA-2xp9-vwfh-vxw4 (unauthenticated RCE in the Image
  Optimization API when AVIF files are used), GHSA-2464-fhr4-w9xw,
  GHSA-673q-mjm6-r5xr and GHSA-vcvr-r3jv-pc5j (fixed in 16.3.3 / 16.3.6 /
  16.4.1). Both lockfiles moved: the root one and `client/package-lock.json`,
  the one the production image is actually built from. Verified: typecheck,
  lint, 603 unit tests, a clean `docker build` of `client/Dockerfile`
  (`npm ci` passes without the lockfile-drift fallback) and Trivy reporting 0
  CRITICAL on the result.

### 2026-11-12 — the TURN relay stops being a shared password

A security review found that `/api/ice-servers` handed every signed-in account
the same static coturn password, and that with registration open by default
"signed-in" meant anyone. The coturn side of this was checked against a live
coturn 4.13.1 with the new `scripts/turn-probe.mjs`, not read off the config.

#### Security
- **Per-user, time-limited TURN credentials.** coturn runs `use-auth-secret`;
  the api signs `<expiry>:<user id>` with it (TURN REST API) and answers with the
  expiry as `expiresAt`. Lifetime `TURN_CREDENTIAL_TTL_SEC`, default **2 hours**
  (it was 24 h, and the static password never expired). The static
  `TURN_USERNAME` / `TURN_PASSWORD` / `TURN_SECRET` path is **removed**, not
  merely unused: the api never reads those variables, so a leftover value in
  `.env.prod` cannot be issued (it logs one error naming them). `NEXT_PUBLIC_TURN_*`
  credentials were never read by the client.
- **The secret is a file, not an argument.** `secrets/turn_auth_secret` is mounted
  into both the api and coturn; the coturn entrypoint appends it to a runtime
  config on a tmpfs. The old `--user=turn:<password>` put a long-lived password
  in `docker inspect` and `ps`. `generate-secrets.sh` creates the file and
  `startup.sh` creates it on upgrade; a missing, short or odd-looking secret stops
  coturn from starting instead of starting open.
- **No RFC 6062 TCP relay** (`no-tcp-relay`): the way a TURN user opens TCP
  connections from the relay to services on its host. Browsers never use it.
- **The mesh helper node runs the same hardened config.** It started coturn with
  `-n`, which ignores `turnserver.conf` — no private-range denial at all — and a
  static `--user`.

#### Fixed
- **`cap_drop: [ALL]` on coturn made the container unable to start** ("operation
  not permitted" in exec: the image's `turnserver` carries a file capability).
  It had sat in `docker-compose.prod.yml` unnoticed because nothing recreated the
  container. `cap_add: [NET_BIND_SERVICE]` is added back.
- **…and the first recreate then started coturn without TURNS (:5349).** The TLS
  key is bind-mounted from the deploying user's directory (mode 0640, owned by
  that user); root in a container with no capabilities is not its owner, so
  coturn logged "cannot find certificate file" and carried on with plain TURN
  only. `cap_add` gains `DAC_READ_SEARCH` (read-only; the container sees nothing
  but its own mounts). Found by running the probe over `--transport tls` right
  after the deploy — `docs/OPS.md` now says to probe all three transports.
- **Long calls survive the shorter credentials.** An ICE restart (network change,
  wake from sleep) re-fetches the ICE servers first when the connection's own are
  within 10 minutes of expiry; before, it would have restarted with a username
  coturn refuses and never got its relay back.

#### Decided against
- **The server's own public address stays off `denied-peer-ip`.** The api asks for
  relay-only, so every call is relay ↔ relay and each leg's peer *is* that
  address: denying it turned CreatePermission into `403 Forbidden IP` and broke
  every call (measured). What it would have blocked is UDP to the host's public
  address once TCP relay is gone; `docs/OPS.md → TURN relay hardening` describes
  that residue and a firewall rule that closes it without touching calls.
  `TURN_DENIED_PEER_IPS` lets an operator add addresses that must not be
  committed (their own IPv6 is safe to add).

#### Added
- `scripts/turn-probe.mjs` — a dependency-free TURN client that audits a
  deployment: anonymous / wrong / old credentials, TCP allocation, every private
  and loopback range, a *delivery* test (a datagram sent through the relay must
  not arrive at a listener on the host), relay ↔ relay.

### 2026-11-18 → 2026-12-03 — container and image housekeeping

These went into `main` without a changelog entry of their own.

#### Security
- **`docker-compose.prod.yml` hardens `api`, `web`, `redis`, `coturn`,
  `db-migrate`, `livekit`, `minio` and `db`:** `no-new-privileges`, `cap_drop`,
  `read_only`, pid / memory / CPU limits and explicit logging. A compose change
  only: an existing install picks it up when its containers are recreated.
- **coturn 4.19.2-alpine** (0 critical CVEs in Trivy), with an `nc` healthcheck
  and a 256 MB memory limit; the mesh compose file moves with it.
- **livekit-server v1.13.1 → v1.13.11.** Trivy flagged `pion/dtls` v3.1.2 in
  v1.13.1 as CRITICAL (fixed in 3.1.13); v1.13.11 scans clean. Same minor line,
  no config change.

#### Fixed
- **`scripts/sync-turn-certs.sh` read the certificate from "the first container
  that mounts the Caddy data volume".** When another container without a shell
  mounted the same volume and was the newest, `docker exec` failed with exit 127
  and the job died without a message. It now filters by name too
  (`CADDY_CONTAINER`, a substring, default `caddy`), and a failing `docker exec`
  reaches the script's own "container lookup failed" message and exit 3.

### 2026-09-08 — the phone's start screen and the tab bar

#### Fixed
- **The chat list is the phone's start screen.** It used to be a
  viewport-sized drawer over an empty "pick a chat from the list on the left"
  panel — on a screen with no left — and its ✕ was the only way out, straight
  into that dead end. It now sits between the header and the tab bar and IS
  the screen; the ✕ and the scrim appear only when there is a chat behind it.
- **Three bottom tabs instead of four.** "Contacts" and "Calls" both opened
  the direct-chats folder, so three of four tabs showed the same view. A real
  calls tab needs a call-history surface that neither side has yet, so the
  decoy is gone; a test now fails if two tabs ever resolve to the same action.
- The backup nag is one line on a phone instead of three (it cost ~110px
  above the messages on every launch); the full explanation stays on wider
  screens. Dialog close buttons and the end-guest-chat control are 44px on
  touch, and the first-run card gets phone padding.

## [0.11.0] — 2026-09-07

Android APK built from `96a30cf5` on the prod host with the new release key
(see *Changed* below: uninstall a v0.10.0 install first). Desktop bundles need
a Windows / Linux / macOS machine each and are not part of this release.

### 2026-09-07 — the phone, the key, and the release that never shipped

Three complaints in one sentence — "the mobile UI is terrible, the APK does
not work, there is no 1Password integration" — and every one had a concrete
cause.

#### Fixed
- **The composer fit a 375px phone on paper only.** Five 44–48px icon
  buttons plus a textarea with an intrinsic `cols=20` width pushed the send
  button to x=480 on a 375px screen; `body { overflow-x: hidden }` hid the
  evidence. The wrapper gets `min-w-0`, attach/poll/burn-timer fold into one
  "+" menu on phones, the composer uses 44px targets there, and the mic and
  send buttons are rendered one at a time instead of both (Tailwind's
  `hidden` lost to a display rule on `.p13-icon-btn`).
- **Calls on a phone:** the 1:1 control bar wraps instead of squeezing 7–8
  fixed buttons into slivers; the participants/debug side panel (1:1,
  group, guest meet) is a full-screen sheet below `md` instead of leaving
  ~56px of video.
- `select` joins the 16px rule, so settings dropdowns stop zooming iOS
  Safari. The bottom tab bar hides inside an open conversation.
- **Native builds showed a permanent, useless update banner.** The bundle
  bakes `0.10.0`, the server stamps `0.10.0+<sha>`; they could never match,
  and the button reloaded the immutable bundle. Native clients now compare
  the release part only and link to the download page; "later" is
  remembered per release.
- **Sign-in on a new device told existing users to register.** A correct
  password with no local key answered "Local data not found. Register on
  this device." It now explains that the account exists and names the four
  ways to bring the key here.

#### Added
- **Key string** (`otk1.…`): the key file's payload as one line for a field
  in 1Password, Bitwarden, KeePass or a note. Copy it from the
  post-registration prompt or Settings → export (behind the password gate);
  paste it on the sign-in screen of a new device. Same security as the file
  — the password is still required.
- **Passkey token:** the keyring sealed under a passkey's WebAuthn PRF
  output (1Password, Bitwarden, iCloud Keychain, Google Password Manager,
  YubiKey 5). Settings → "Passkey token" enrols one; the no-key sign-in
  panel offers "Sign in with a passkey token". The server stores only
  ciphertext and a public key. Browser-only (Chrome 116+, Safari 18+,
  Firefox 135+); the app keeps the key string and device linking.
- `scripts/publish-release.sh`: tags `v<VERSION>` at HEAD, writes sha256
  sidecars, takes notes from this file, opens a **draft** GitHub Release —
  the manual half of `release.yml` while Actions billing is off.
- Playwright: an iPhone SE (375px) project and a test that checks the send
  button's position, not just its size.

#### Changed
- **New Android signing key.** The v0.10.0 key existed only as a GitHub
  secret nothing could read back; the release key now lives on the prod host
  (mirrored into the secrets) and `assetlinks.json` carries its fingerprint.
  A v0.10.0 install must be uninstalled before 0.11.0 goes on.
- Version 0.11.0. A rebuild at 0.10.0 would have collided with the shipped
  APK's `versionCode`.
- README no longer lists a macOS `.dmg`: no release has ever carried one
  (the `macos-14` job failed under `fail-fast: false`).

Six weeks of work on the three surfaces people actually spend time in: **calls**
(rebuilt, with a real media pipeline behind them), **guests** (let someone into a
meeting or a temporary chat without an account), and **channels** (which finally
have a face and, more to the point, a working composer).

### Added
- **The call screens are rebuilt.** 1:1 and group share one tile component and
  gain a participants panel, a draggable floating window (PiP), a stats/debug
  panel, and an in-call side chat that docks the *real* chat next to the call
  rather than a stripped-down copy.
- **Camera background blur and replacement.** MediaPipe selfie segmentation runs
  in a dedicated Worker on OffscreenCanvas, driven by the capture stream instead
  of main-thread timers — so a backgrounded tab keeps full frame rate instead of
  collapsing to ~1 fps. The DOM pipeline stays as the non-Chromium fallback.
  Segmentation assets are self-hosted; nothing is fetched from a CDN.
- **Noise suppression on your microphone** — an AudioWorklet noise gate plus an
  optional RNNoise ML denoise stage, and a "hear yourself" mic check in Settings
  that loops back through the real processing chain so you can judge it before a
  call rather than during one.
- **Camera and screen at the same time.** A share now rides its own senders, so
  your face keeps flowing while you present: the other side gets a separate
  screen tile, you get your own preview, and the camera is untouched throughout.
  Works in 1:1, in mesh group calls, and on the LiveKit path — which now
  publishes the *processed* mic and camera, so the gate and the background
  effects apply in group calls too.
- **Screen share up to 4K at 120 fps**, with the encoder budget pushed onto the
  sender (the old ~2.5 Mbps cap made 4K unusable), stereo tab/system audio, a
  share-audio mute that silences the captured sound without stopping the video,
  and `Ctrl+Shift+M` / `Ctrl+Shift+D` mute/deafen hotkeys.
- **Completed calls appear in the timeline**, with talk duration — until now the
  history showed only missed ones. Exactly one event per call, whoever hangs up
  first.
- **A mid-call page reload redials.** Instead of a dead call, the app reopens the
  chat and rings again once the socket is back; the peer just sees a fresh ring.
- **Guest links — let someone in without an account.** Opt-in via
  `FEATURE_GUESTS` (**default off**; nothing changes on an existing install
  until an operator turns it on). Two flavours:
  - **Meeting guests.** Mint a link, a stranger opens it, picks a name and
    knocks; you approve each one personally and they land in the call with a
    short-lived LiveKit token. **No account row is ever created.** Links carry
    *seats*, so one link can admit a whole meeting; a `/meet/<room>` page lets
    the host into their own standalone meeting. Guests are badged on the call
    tile and in the participants panel — from the server-issued token, so nobody
    can badge or un-badge themselves by renaming — and the host can remove one.
  - **Temporary chats.** A one-seat link opens an E2EE chat with an ephemeral
    guest whose keys live only in that browser tab: close it and there is no way
    back. The guest is badged in the chat header too, the host can end the chat
    at any time, and account plus conversation are purged together — on leave,
    on kick, after an offline grace period, or at the hard TTL.

    Every API route is deny-by-default for a guest session: a new route is
    closed to guests until someone adds it to the allowlist by hand.
- **Channels have a face.** A channel can now be renamed (the name used to be
  write-once), described, given a picture, and kept out of the public catalog
  while staying joinable by link. All of it shows where a channel is actually
  met — the chat list, the chat header, discovery, and the profile card — and a
  channel is no longer indistinguishable from a group: it gets a megaphone and
  counts subscribers.
- **You can post in a channel.** Channels shipped as "implemented" while the
  composer was disabled for everyone including the owner. Posting works, and
  subscriber/editor roles and the discussion-group link have the routes the
  client had been calling into a 404.
- **A personal channel on your profile** — pin one of your channels as a wall,
  Telegram-style; visitors get a channel card with a join handle.
- **`FEATURE_OPEN_REGISTRATION`** (default on) closes self-registration, so guest
  links can be the only door for strangers.
- **A first admin without psql.** `ADMIN_BOOTSTRAP_USERNAME` promotes a
  registered handle to the instance owner on boot — once, while there is no
  owner yet, so the variable is inert afterwards and never creates an account.
  The Lite installer (CLI and GUI) asks for it. Until now the only documented
  path was an UPDATE inside the database container, and one of the four guides
  spelled it wrong: `role='admin'` without `user_group='creator'` yields an
  admin who can open the panel and is refused by half of it.
- **Instance settings you can change without a redeploy** — `/admin` -> CONFIG.
  Open registration, guest-link TTL, meeting seats, temp-chat TTL, the per-user
  link cap and the server-wide guest cap are read per request as
  *DB override ?? env ?? default*; "Сбросить" deletes the override and hands the
  knob back to `.env`. Writes are creator-only and audited. Feature flags stay
  environment-only on purpose — they decide whether route groups exist at all.
  The same tab answers "what am I running": live build, Node version, uptime,
  whether Postgres/Redis/LiveKit actually respond, live guests and links.
- **A closed instance says so on the sign-in screen** instead of failing at the
  end of registration with `REGISTRATION_DISABLED`.
- **The guest screens speak English too.** `/guest/call/*`, `/guest/chat/*` and
  the shared room card were hardcoded Russian — the one surface reached by people
  who have no account, no settings screen and no way to know a language switch
  exists. They now follow the browser's language, but only when this browser has
  never made a choice (an existing user's preference is never overridden), and
  every guest card carries an EN/RU toggle in the same corner.
- **A backup for Lite.** `npm run lite:backup` / `lite:restore` — the production
  scripts resolve a different compose file and project, and Lite's MinIO is
  profile-gated, which they treat as fatal rather than as "this install has no
  object store". The archive deliberately includes `.env.lite`: a dump without
  the JWT secret and the TOTP wrap key restores into a database nobody can read.
- **Prometheus metrics at `GET /metrics`** — opt-in through `METRICS_TOKEN`, and
  absent (404, not 401) when it is unset, so a wrong guess cannot even confirm
  the endpoint exists. Deliberately narrow: build, uptime, memory, live socket
  counts, and the warn/error tally — no per-user series, because a scrape must
  not become a way to enumerate who is online, and no queries, because
  monitoring must not add load to the database it is being asked about.
- **Warnings and errors are counted, and the admin panel shows the tally.** The
  guest sweeper once failed on every tick for five days and the only trace was a
  log line nobody read. A healthy instance sits near zero; a job failing on a
  timer climbs where an operator can see it.
- **Guest links gained the controls the API already had**: seats on a meeting
  link, "quiet guest" (joins with no mic or camera), how long each link has
  left, and **Revoke all** — promised since the first draft of the guest
  concept. Revoking closes the door to new guests; a meeting already running
  keeps running. A knock now also makes a sound, since the host is usually in
  another app when it arrives and the knock expires in five minutes. At most
  three knock cards are on screen at once — a ten-seat meeting filling up used to
  bury the app under them, pushing the oldest (nearest to expiry) off the top.

### Changed
- `/api/admin/instance` runs its five health probes together instead of one
  after another — it is the card an operator opens *because* something is wrong,
  and a hung Redis used to spend its whole 1.5s budget before the counts were
  even issued. Its guest count now uses the same predicate the capacity limiter
  enforces, and its build/commit come from the same resolution `/api/version`
  and `/metrics` use rather than a weaker copy that reported `null`.
- `openRegistration` is gone from the boot-time `FeatureFlags` snapshot. Every
  consumer reads it per request from the instance settings, and leaving a typed,
  autocompleting copy behind was an invitation to silently read a value the
  admin panel had since changed.
- The guest language rule moved from a hook call copied into each page to a
  `/guest` layout, so a new guest route inherits it by existing; the shared
  guest card moved out of the call-stage module into a leaf component, so the
  temp-chat screens stop importing the whole call pipeline to render a card.
- One place now owns the `user_group` → `role` mapping, instead of three writers
  computing it inline behind a comment; the meeting-seat ceiling comes from the
  settings registry instead of a third hardcoded `50`.
- **`SECURITY.md` covers guest links, the runtime settings, and key rotation** —
  including the one that must never be rotated in place (`TOTP_WRAP_KEY`, which
  wraps every stored TOTP secret). Two stale claims were corrected: 1:1 chats DO
  have forward secrecy (Double Ratchet v2 + X3DH; groups with a shared sector key
  do not), and the JTI denylist is Redis-backed, not memory-only.
- **macOS desktop bundles can be signed and notarised** by setting the `APPLE_*`
  secrets; with them unset the build is byte-for-byte what it was. Windows
  Authenticode is deliberately still unwired rather than half-wired.
- The workspace `package.json` versions (`client`, `server`, `mobile/capacitor`)
  now match `VERSION` instead of sitting at `0.1.0`.
- **Every image moves off Node 20, which reached end of life in April.** The
  api, web, db-migrate and dev images — and the throwaway container `deploy.sh`
  runs the pre-deploy suite in, which has to be the same major or "the tests
  passed" is a statement about a runtime nothing ships — are on `node:22-alpine`,
  matching CI.
- The guest name and message inputs carry a `name` attribute. They had none,
  which is odd for a text input to begin with, and it left the live guest
  harness pinning the whole flow on a Russian placeholder — a selector that
  broke the moment those screens learned to speak English.
- `docs/BUILD_MACOS_IOS.md` opens with the truth: the macOS app is built in CI,
  the iOS app does not exist and that half of the document is a runbook for
  adding it.
  *no-domain / this machine* (HTTP on `localhost`, everything works incl. media),
  *no-domain / LAN* (self-signed HTTPS via Caddy's internal CA so E2EE works off the
  local machine — Web Crypto needs a secure context, which plain HTTP over a LAN IP
  can't provide), and *domain* (Let's Encrypt). Fixes the prior footgun where a LAN
  IP over plain HTTP produced a crypto-less, broken instance. `docker-compose.lite.yml`
  gains `OT_HTTPS_CONTAINER_PORT` so LAN mode publishes its HTTPS port 1:1.
- **Release notes** now clearly separate **client apps** (download & connect to the
  hosted service) from **self-hosting** (`npm run lite`, not a download).
- **Your display name is real.** Setting one used to change nothing anybody could
  see — it never left the profile modal. The chat list and chat header now prefer
  it over the immutable `@handle`.
- **Finding your own profile takes one click.** Your avatar sits at the top of
  the rail with a small menu; the dock profile on wide screens carries the same
  bio, status, links and channel card the modal always had; and browsing the
  public catalog moved next to the peer search, because finding someone else's
  room is not creating one.
- **Guest rate limits are sized per meeting, not per person.** Guests share an
  address constantly — one office, one flat, one conference room — and the
  original budget locked the sixth guest of a ten-seat meeting out for a quarter
  of an hour holding a link that was still perfectly valid.
- **Android push has instructions.** `google-services.json` is per-project and
  gitignored, so a clean checkout built an APK that looked healthy and simply
  never received a notification. That is now a loud warning at build time, and
  both halves of the FCM setup (app and server) are written down.
- **Deploys refuse to race each other.** Two `docker compose up --build` runs
  reaching the container-swap phase together left the API removed and not
  restarted — production down until a human noticed. A deploy now declines to
  start while another is in flight.
- Dropped the dead Discord-era `groups` / `channels` / `group_messages` /
  `message_threads` models and their 72 orphaned locale keys. (The physical
  tables are left alone — dropping those is a separate, irreversible decision.)

### Fixed
- **The Lite CLI installer crashed on success.** It referenced an
  `adminUsername` that was never declared, so the run ended in a `ReferenceError`
  immediately after `docker compose up` reported the stack healthy — and it
  never asked for the handle, so the first-admin variable was always blank from
  the CLI path. `scripts/` had no lint at all, which is why a `no-undef` shipped;
  it does now (`npm run lint:scripts`, wired into `npm run lint`).
- **The Lite restore could report success over a database it never replaced.**
  psql exits 0 after a flood of failed statements, and nothing was reading the
  errors; a failed `stop api web` also let the replay run underneath a live API.
  The dump is now taken with `--clean --if-exists`, the stop is checked, and the
  replay's stderr is inspected — tolerating only the `DROP ROLE` of the
  connected role, which every same-cluster `pg_dumpall` restore emits.
- **The first-admin variable could promote a squatted handle.** It matches on
  the handle, so naming one that nobody has registered on an open-registration
  instance left it claimable. The ordering requirement is now stated in the code,
  the installer prompt, DEPLOY, LITE and SECURITY, and the every-boot warning
  spells out the exposure.
- **Environment integers were silently clamped** to the new settings-registry
  maxima, so an install running `GUEST_LINK_TTL_HOURS=8760` would quietly drop
  to 30 days — and the panel would show the clamped value as if `.env` said it.
  The ceilings are now generous enough not to touch realistic configs, and a
  clamp warns once, naming both numbers.
- **A `METRICS_TOKEN` under 16 characters disabled `/metrics` with no
  diagnostic**, which is the same silent-misconfiguration shape the endpoint was
  written to avoid. It says so now.
- **Guest link TTLs rendered in Russian on an English screen** ("40 мин" amid
  English UI — the common case now that guests follow their browser), and a link
  with seconds left rounded to "0 мин", indistinguishable from a dead one.
- **The local Playwright suite could not start on Windows.** Its Node-side
  probes fetched `localhost`, which resolves to `::1` while Docker publishes on
  IPv4 only, so global setup aborted the whole run with "API not reachable"
  against a perfectly healthy stack — the same trap the Chromium flag in
  `playwright.config.ts` already worked around.
- **The production web image was built from a lockfile nobody had updated in a
  very long time.** `npm audit` at the repository root reported 0 vulnerabilities
  and was telling the truth about a file that image never reads: `web` builds
  with `context: ./client`, so `npm ci` runs against `client/package-lock.json`,
  which npm stopped maintaining the day this repo became a workspace (an install
  inside `client/` walks up and writes the root lock instead). Five packages with
  open advisories — three rated high — shipped in the served image, plus a
  `fast-uri` the current tree does not even require. Regenerated outside the
  workspace and verified by building the image before swapping any container.
- **`npm run test:all` could not pass on Windows.** The `env_value` suite spawned
  `bash` from PATH, which on Windows is the WSL relay — with no distribution
  installed it answers `execvpe(/bin/bash) failed` and a non-zero status, so ten
  tests failed for the interpreter rather than the code. Its neighbour survived
  the same hazard only by skipping all 28 of its own tests. Both now resolve a
  real shell (Git Bash) through one helper and skip honestly when there is none.
- **The first message from a new contact was lost.** On a cold load, opening a
  direct chat reached history decryption before the vault finished installing the
  Double Ratchet identity. Losing that race rendered `[DECRYPT_FAIL]` and nothing
  ever retried it — so the single most visible message there is, the first one
  somebody ever sends you, was the one that broke.
- **A message could show as undecryptable while decrypting perfectly well.**
  Opening a chat can put the history load, the realtime pull and the pending sync
  on the same envelope in one tick; the ratchet serialises them, and the losers
  failed against a message key that no longer existed. They now share one
  decrypt.
- **Group messages could be stranded behind the sender's own re-key.** The client
  that performed a rotation kept its superseded key and sealed everything it sent
  next with a key no other member would ever hold — unreadable for the whole
  group, forever, and silent, because the sender reads its own copy back from its
  own ring. Group creation also kicked off two rotations in a row.
- **Decrypt failures say what went wrong.** Every failing branch used to be
  silent: single rows swallowed the reason, batched group/sector rows swallowed
  the whole epoch ring, and a chat with no key ring at all rendered every bubble
  *empty* — which reads as a rendering glitch rather than a key problem. Reasons
  are now logged (never key material, never plaintext).
- **A guest's messages reached nobody.** The route allowlist named a URL
  parameter `:id` where the real route registers `:userId`, so the guest's device
  lookup 403'd, the fan-out went out to an empty device list, and the host simply
  never saw the message. Parameter names can no longer matter, and every
  allowlist entry is now pinned against the live route table.
- **The guest sweeper had been failing on every tick in production** since the
  feature shipped: only the hard-expiry pass ever ran, so guests who just closed
  the tab were never reclaimed and expired invite rows accumulated forever.
- **Call UI**: the control bar sat under the browser chrome with its buttons
  looking cut off; call events rendered their raw JSON in a bubble when read from
  the local cache; and a replacement background image silently never loaded under
  the production CSP, falling back to blur.

## [0.10.0] — 2026-07-03 — OneToThree **Lite**: one-click self-host + feature flags

Stand up your **own** end-to-end-encrypted instance anywhere, with only the
features you want. The full edition (default `main`) is unchanged — every feature
flag defaults ON — so this release adds a configuration + packaging layer plus
capability gating, without altering existing behaviour.

### Added
- **Guided one-command installer** (`npm run lite` → `scripts/lite/install.mjs`,
  plus `install.sh` / `install.ps1`). Asks for **local** (plain HTTP on
  localhost/LAN) or **domain** (automatic HTTPS via Let's Encrypt) mode, the
  host/port or domain + ACME email, and a **checkbox** feature set; then generates
  secrets, writes `.env.lite` + a valid `infra/lite/Caddyfile`, selects the compose
  profiles and launches. Guide: `docs/guides/LITE.md` (EN + RU).
- **Single-origin stack** `docker-compose.lite.yml` — web + `/api` + `/api/ws` all
  behind one Caddy, so Lite needs **one** hostname (or just `localhost`), not five.
  MinIO is pulled in only by the `media` profile; a small Postgres + Redis complete
  the core. `db → migrate → api → web → caddy` health-gated startup.
- **Feature flags** (`FEATURE_MEDIA/CALLS/STICKERS/GIF/PUSH/2FA/ADMIN/GROUPS`, all
  default ON) exposed via `GET /capabilities` (root **and** `/api/capabilities`).
- **Capability-aware UI** — a `CapabilitiesProvider` fetches `/api/capabilities`
  once (fail-open to all-on) and hides surfaces a disabled instance doesn't run:
  call button + incoming/active/group call UI, media attach/record (and drag/paste),
  GIF & sticker tabs, sticker/push/2FA settings, admin link. No dead buttons.
- **Server-side enforcement** — disabled features are removed from the API too, not
  just the UI: their route groups aren't registered (→ 404), the shared storage
  module 403s chat-media endpoints while `/avatar-url` stays open, and the WS layer
  rejects call/WebRTC signaling on a calls-off instance.

### Notes
- **Calls** aren't bundled (a LiveKit SFU needs coturn + open UDP): the installer
  asks for an **external** LiveKit URL/key/secret and wires them to the API
  (`OT_LIVEKIT_*`) — no web rebuild. A bundled LiveKit is on the roadmap.
- Roadmap for later sprints (local-FS media without MinIO, bundled LiveKit+coturn,
  Android `build:selfhost`, GUI installer): `docs/project/ROADMAP_SELFHOST_LITE.md`.

## [0.9.3] — 2026-07-03 — Stickers: create-your-own packs + audit backlog

Second pass on the sticker/GIF/search audit — the create-your-own-pack feature
plus the remaining verified backlog.

### Added
- **Create your own sticker packs — no Telegram needed.** Settings → Stickers has
  a "Create your own pack" box (name → Create) and a ＋ button on each of your
  packs to upload image stickers (WEBP/PNG/JPG/GIF, ≤512 KB, ≤120/pack). New
  server routes: `POST /packs`, `POST /packs/:id/stickers`, `DELETE
  /packs/:id/stickers/:sid` (all owner-only). Your packs show up in the composer
  picker like any imported pack.

### Fixed
- **Animated (tgs/lottie) stickers now render on desktop & Android.** They were
  `fetch()`-ing a `blob:` URL, which the Tauri/Capacitor CSP `connect-src`
  doesn't allow; they now read the cached Blob directly. StickerBubble also
  passes the media key so a mislabeled pack-level format is corrected per-sticker.
- **Sticker access is now consistent.** `/asset-url` and `/media` honor the same
  implicit shared-chat access that pack detail/clone already granted, so a
  legitimate recipient no longer gets a 403 fetching the image.
- **Clones are self-owning.** Cloning copies each object to the clone's own key
  (server-side S3 copy) instead of reusing the source key — so per-pack object GC
  is correct and a clone survives the source owner deleting their pack.
- **Grant consent.** Only a pack owner can mint durable shares of a *private*
  pack; a non-owner with mere shared-chat read access can no longer spread it.
- Sticker blob: object-URL cache is now LRU-bounded (was leaking one per sticker
  for the whole session); pack thumbnails resolve concurrently (no serial N+1);
  chat-search debounce actually debounces the message scan (and collapses IME
  keystrokes); the sticker-add page validates a real UUID.

### Backend / hygiene
- `mimeForExt` covers jpg/gif; native pack + sticker upload caps
  (50 packs/user, 120 stickers/pack, 512 KB/image).

## [0.9.2] — 2026-07-03 — Stickers, GIFs & search polish

Audit + fixes across the sticker-pack, GIF, and search subsystems (web, Android, desktop).

### Fixed
- **Desktop emoji picker was blank.** The picker rendered Google-style emoji as
  PNGs from `cdn.jsdelivr.net`, which the Tauri desktop CSP (`img-src`) blocks →
  a grid of broken tiles. Switched to native system-font emoji (`EmojiStyle.NATIVE`):
  works on web/Android/desktop, no CDN, offline-friendly, no third-party requests.
- **GIF search flashed a spinner on every keystroke.** The busy state now flips
  only when a request actually fires (after the debounce); prior results stay
  visible while typing/re-searching.
- **GIF provider-down was invisible.** When Tenor/Giphy is unreachable the picker
  now shows a small "provider unavailable — showing suggestions" banner instead
  of silently presenting fallback GIFs as if they were real results (the client
  `degraded` flag was also mislabeled on the network-error path).
- **Recent-GIF tiles** now fall back to the direct provider URL if the server
  proxy 404s/rate-limits, matching the search/favorites grids.
- **Recent/favorite sticker tiles** now (a) surface a toast if a send fails
  (previously swallowed — looked like success) and (b) re-resolve their image
  after a reload (persisted `blob:` URLs die across sessions and showed broken).
- **Message search** no longer silently blanks a query for the literal words
  "undefined"/"null" (an ID-input guard was wrongly applied to free-text search).

### Added
- **Per-pack sticker filter** — large packs get a filter box (matches the
  sticker's emoji tag) instead of only a flat scroll grid.

### Backend / hygiene
- **Sticker MinIO objects are now garbage-collected** on pack delete and on
  Telegram refresh (previously every delete/refresh orphaned blobs forever).
  Clone-safe: an object is removed only when no `stickers` row (in any pack,
  including clones that reuse the key) still references it.
- **GIF favorites are capped per user** (evict-oldest beyond 200) so a client
  can't grow the table unbounded.

## [0.9.1] — 2026-07-03 — Media delivery fix (DIRECT chats)

### Fixed
- **Media in DIRECT chats was undecryptable for recipients.** Attachments
  (image/voice/video/file + albums) were encrypted with the legacy v1
  `encryptOutboundText` path, so they went out as `protocol_version=1`
  per-device fan-out. DIRECT is strictly Double-Ratchet v2 on receive, which
  rejects v1 (`ERR_DIRECT_V1_REJECTED`) — every media message in a direct chat
  showed as "message could not be decrypted" on the other side. Media now uses
  the same DR-v2 path as text (`encryptOutboundTextV2` → `dr_slots`).
  SECTOR/PUBLIC keep the legacy single-key path; SELF is unchanged.
- **Second attachment dropped mid-upload.** Attaching a file while a previous
  one was still uploading dropped the new file: the post-upload queue drain used
  a positional `slice(1)` that removed whichever file was now at index 0 (the
  freshly attached one). Removal is now by identity.
- **Decrypt result could regress to a failure placeholder.** On a cold chat
  open, concurrent receiver paths (history load, realtime backlog, delivery
  sync) each ratchet-decrypt the same rows; the loser re-derives a consumed
  one-time key and yields `[DECRYPT_FAIL]`, which a blind `setMessages` replace
  could write over an already-good plaintext. Plaintext is now monotonic in the
  chat store (a decrypted message never regresses; failed placeholders upgrade
  to a clean decrypt). `[KEY_CHANGE_DETECTED]` still surfaces.

### Tests
- Repaired the media e2e specs (they never reached the receiver assertions, so
  they masked the bug above): decodable 16×16 PNG fixture, locale-independent
  `data-testid="media-preview-caption"`, race-safe send click, and a
  toast-based oversized-rejection assertion.

## [0.9.0] — 2026-07-02 — Hardening, device-link, media lifecycle & bug hunt

### Security & bug-hunt fixes (2026-06/07)
- **WS resilience**: connect/disconnect chains no longer turn a transient
  DB/Redis error into an unhandledRejection that shut the whole server down;
  `maxPayload` capped so oversized frames can't buffer ~100 MiB; the block check
  on high-frequency group-call relay frames is cached (per-connection TTL).
- **Double Ratchet**: `loadSession` fails closed on an unreadable-but-present
  session record, so a re-bootstrap can't silently adopt a server-supplied peer
  identity (TOFU / identity-change bypass).
- **Device linking**: rendezvous `/deposit` now requires a dedicated
  `deposit_secret` — a leaked (path-visible) rendezvous id can no longer inject a
  vault-handoff blob. Android gains a **Keystore vault-PIN bridge** (silent
  unlock, no PIN re-entry).
- **Authz/privacy**: `GET /users/:id/devices` is gated to self or a shared chat
  (no cross-user device enumeration); device-list queries are bounded.
- **Chat**: SELF (Saved Messages) edits propagate across your own devices; a
  stale fan-out pending-pull no longer injects another chat's messages on
  chat-switch; reactions survive reload (history now returns them); channel
  ownership transfer moves `channel_role`.
- **Calls**: audio-relay fallback no longer re-sends `call_invite` (which made
  the callee busy-auto-reject and kill the call).
- **Data integrity**: `ON DELETE SET NULL` FKs for `reply_to_id` +
  `login_events.device_id`; single-choice poll double-vote race serialized.
- **TOTP/2FA**: verification accepts ±1 step (RFC 6238) — tolerant of client
  clock drift.
- **Outbox**: queued sends past a 24h absolute age are dropped (poison-entry bound).
- **Admin**: account groups/tiers (creator/admin/premium/regular/test) + bulk
  assignment; prod `/admin` 429 fixed (edge rate-limit zone).

### Added (media + release hygiene)
- **Media lifecycle** (WhatsApp-style): server LRU eviction + 30-day retention
  purge + orphan cleanup + per-user quota, with a client IndexedDB cache and
  eviction→restore (re-encrypt from local cache). Now covered by an
  evict→restore integration test.
- **Repo privacy pass**: personal paths/host scrubbed from tracked files.

### Added
- **Release pipeline**: `.github/workflows/release.yml` builds a signed
  Android APK + Tauri desktop bundles (Linux/Win/macOS) on any `v*` tag
  and opens a draft GitHub Release. See `docs/RELEASE.md`.
- **Desktop client scaffold**: Tauri 2.x shell at `desktop/tauri/` with
  OS keychain bridge (`keychain_get`/`_set`/`_delete`). On the client
  the new `lib/native-keychain.ts` no-ops on web and routes to
  `invoke()` on Tauri; vault-modal silently unlocks via the stashed
  PIN on next launch.
- **Privacy + Terms pages** at `/legal/privacy` and `/legal/terms`,
  reachable without auth. Linked from the login footer alongside the
  source-code link.
- **Per-username login lockout** (`server/src/lib/auth-lockout.ts`)
  after 5 failed `/auth/verify` attempts in 15 min; backed by Redis
  with in-memory fallback. `/auth/challenge` refuses to issue nonces
  while locked.
- **`/auth/challenge` per-IP throttle** (20/min) layered on top of
  the existing 5/15min budget.
- **S3 cleanup on chat/message delete** —
  `server/src/lib/media-cleanup.ts` frees MinIO blobs immediately
  rather than waiting for the 30-day retention sweep.
- **Service worker cache wipe + keychain scrub on logout** —
  `wipeAllClientLocalState()` now drops every Cache Storage entry and
  removes Tauri keychain slots.
- **Operations runbook** (`docs/OPS.md`) covering backups, restore
  drill, uptime monitoring, incident response, rollback.
- **Backup + uptime systemd units** (`infra/systemd/`) — user-level
  timers (no sudo). Backup at 03:17 UTC with GFS retention (7d / 4w /
  6m), optional off-site rsync, optional Healthchecks.io heartbeat.
  Restore drill: `scripts/backup-restore.sh`.
- **`/version` endpoint** + client banner that nudges users to reload
  after a deploy (`client/src/components/version-update-banner.tsx`).
- **`TENOR_DEMO_API_KEY` env override** for the GIF demo key.
- **`TOTP_WRAP_KEY` startup warning** when missing in dev.

### Changed
- **Server layout migrated** to `~/sites/onetothree.ru/` matching the
  rest of the host. `docker compose name: forestmessenger` keeps the
  named volumes intact across the move.
- **Ratchet state at rest**: clarified that AES-GCM wrapping under
  `sessionWrapKey` is already enforced (stale doc fixed); signed
  prekey id now uses `crypto.getRandomValues` instead of
  `Math.random`.
- **Tauri CI workflow** (`tauri-build.yml`) builds desktop bundles
  on every push touching `desktop/tauri/**` or `client/**`.

### Fixed
- Static-export build of `/_not-found` failed because the root layout
  awaited `headers()` even in `NEXT_EXPORT=1` mode; skipped now.
- ECDSA verify accepts hex and base64url encodings, not just standard
  base64.
- Hardcoded `text-white` in mobile bottom nav replaced with a CSS token.
- `gradlew.bat` wrapper now resolves with an absolute path so msys
  invocations stop falling back to PATH lookup.

### Security
- Privacy policy now factually enumerates every server-side record and
  third-party (Tenor / Cloudflare TURN / push providers).
- Auth lockout closes a brute-force window in the original shared
  5/15min rate limit.
- Logout now reaches all four storage tiers (IndexedDB, localStorage,
  Cache Storage, OS keychain).

### Repo hygiene
- History rewritten with `git filter-repo` to drop committed build
  artifacts (`client/.next/**`, `artifacts/android/**`, etc). Repo
  shrank from 56 MB → 24 MB. Force-pushed once.

---

## [0.8.0] — 2026-05-07 — Calls Sprint (C1–C3)

### Added
- Group call rooms backed by Redis (`call_sessions` table, multi-participant support)
- Screen share indicator in call UI
- Push notification on call invite
- Missed call system message via Redis TTL expiry
- Call reject WebSocket event type (`call_reject`)
- DND (Do Not Disturb) mode with auto-reject incoming calls
- Multi-device call cancel — rejecting on one device cancels on all

### Fixed
- Font-mono scoped to terminal shell in call components (no cross-shell leakage)
- Deduplicated TURN URL helpers into `ice-servers.ts`

---

## [0.7.0] — 2026-05-07 — Polls, Channels, Waveform & Audit Fixes

### Added
- Polls (create, vote, results display)
- Channels — Telegram-style broadcast with subscriber gating and read-only input bar
- Audio waveform visualizer for voice messages
- Docker-based Android APK builder (works on any Docker host, no local SDK required)

### Changed
- Burn-after-read: timer now starts at read time, not send time

### Fixed
- Missing braces in `app.ts` and `schema.ts` (`poll_votes` table)
- TypeScript errors and middleware conflict breaking Docker builds
- Restored 3 truncated/corrupted files

---

## [0.6.0] — 2026-05-07 — Message Features Batch

### Added
- Message editing (edit history tracked)
- @mentions with notification highlighting
- Draft messages (per-chat auto-saved drafts)
- Spoiler text (hidden until tapped)

### Security
- HKDF-derived per-device keys for fan-out encryption (audit finding H-03)
- Trust store with ECDH key fingerprint pinning and change warnings (audit finding H-04)
- Fixed C-03: additional security hardening per audit report

### Fixed
- Mobile touch-target sizes for retro/terminal theme
- GIF preview: accept WebP previews in proxy, add direct-URL fallback
- Terminal shell force-activated when retro theme is selected
- iOS PWA: safe area / viewport fixes for notch, home indicator, landscape mode
- CORS CSP: enumerate `connect-src` instead of wildcards
- Link preview CSP and TURN fallback

---

## [0.5.0] — 2026-04-28 — Double Ratchet & Multi-Device

### Added
- Double Ratchet v2 (X3DH + Signal DR) — always-on for 1:1 chats
- Identity key directory: `identity_keys`, `signed_prekeys`, `one_time_prekeys` tables
- X3DH session establishment (`GET /api/keys/bundle/:userId`)
- One-time prekey replenishment (server replenishes when < 5 remain)
- Safety numbers: Signal-compatible 60-digit fingerprint for out-of-band verification
- WebAuthn vault unlock as alternative to vault passphrase
- Device history sync (`POST /api/users/me/devices/:deviceId/history-sync`)
- QR device linking (`link/init` + `link/confirm`)

### Changed
- Vault upgraded to v4: Argon2id (t=3, m=64 MiB, p=1) + AES-256-GCM
- Legacy vault blobs (v1–v3, PBKDF2) auto-upgraded on unlock

### Fixed
- Device relink flow and message delivery schema
- Gate Double Ratchet to single-device chats via `getDrFanoutSafety`
- Media picker previews rendering

---

## [0.4.0] — 2026-04-22 — Production Stack & E2EE Fan-out

### Added
- Fan-out per-device E2EE: each message encrypted per recipient device
- `message_deliveries` table (per-device ciphertext + iv slots)
- ECDSA P-256 challenge-response authentication (no passwords)
- TOTP 2FA (RFC 6238) with Redis-backed replay guard
- TOTP step-up enforcement on sensitive routes (`X-TOTP-Code` header)
- JWT denylist in Redis for logout and session revocation
- Recovery key setup and verification
- Rate limiting per route handler
- SSRF guard on link preview (`/api/link-preview`)
- Background Sync API outbox (IndexedDB `p13-outbox`) for failed send retry
- GIF proxy and search endpoint
- Admin panel (`/admin`)

### Infrastructure
- Full Docker Compose production stack (7 containers)
- Caddy reverse proxy with automatic Let's Encrypt TLS
- coturn TURN/STUN server with host networking
- MinIO S3-compatible media storage
- Presigned PUT URL flow (server never touches plaintext media bytes)
- Media served from isolated `s3.` subdomain (XSS prevention)
- Docker secrets for all credentials
- `startup.sh` one-command deploy with internal secret generation
- `db-migrate` one-shot container for Drizzle ORM migrations
- Automated backup script with optional AES-256-CBC encryption

### Security
- Files uploaded to MinIO via presigned PUT — server never handles plaintext bytes
- `TRUST_PROXY=1` support for Cloudflare/reverse proxy IP forwarding

---

## [0.3.0] — 2026-04-17 — WebRTC Calls & Groups

### Added
- Voice/video calls via WebRTC (DTLS-SRTP, TURN relay required)
- coturn integration and ICE configuration
- Group chats (SECTOR mode) with AES group key wrapped per member
- Group roles: admin, owner, kick, promote, transfer ownership
- Open groups and public discovery (`ExploreModal`, `discoverChats` API)
- File/media sharing: image, video, audio, document (client-side encrypted)
- Media albums and attachment envelope markers
- Reaction system
- Reply-to (threaded replies)
- Pin messages
- Read receipts
- Presence (online / last seen) via WebSocket + Redis

---

## [0.2.0] — 2026-04-15 — Core Messaging & PWA

### Added
- End-to-end encrypted 1:1 messaging with AES-GCM-256
- ECDH P-256 key exchange
- Browser vault: Argon2id KDF + AES-GCM-256 key storage
- Zustand state management (chat, call, session, theme stores)
- PWA support: installable, service worker, offline cache
- Web Push notifications (VAPID)
- Android APK via Capacitor
- Drizzle ORM schema: users, devices, chats, messages, chat_members
- WebSocket relay for real-time message delivery
- i18n infrastructure (EN + RU)
- Two UI shells: MD3 (Material Design 3) and Cyberpunk/Terminal

---

## [0.1.0] — 2026-04-01 — Initial Release (Phase 1)

### Added
- Project scaffolding: Next.js 16 + Fastify 5 monorepo
- Basic chat UI with cyberpunk theme
- PostgreSQL with Drizzle ORM
- Docker Compose development setup
- Initial user authentication flow
- CI/CD workflows (GitHub Actions)

---

[Unreleased]: https://github.com/therudywolf/OneToThree/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/therudywolf/OneToThree/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/therudywolf/OneToThree/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/therudywolf/OneToThree/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/therudywolf/OneToThree/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/therudywolf/OneToThree/compare/v0.5.0-alpha.1...v0.9.0
