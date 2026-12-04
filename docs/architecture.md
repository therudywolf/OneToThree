# Architecture and stack

[← README](../README.md)

## Who talks to whom

```mermaid
flowchart LR
  subgraph Clients["Clients: keys and plaintext stay here"]
    Web["Web / PWA"]
    App["Android, desktop"]
  end
  Edge["Caddy: TLS and one origin"]
  Next["Next.js"]
  API["Fastify API + WebSocket"]
  PG[("Postgres: ciphertext, public keys")]
  RD[("Redis: sessions, challenges, call state")]
  FS[("Media: API volume or MinIO, ciphertext")]
  LK["LiveKit SFU (group calls)"]
  Web & App -->|"HTTPS, WSS"| Edge
  Edge --> Next
  Edge --> API
  API --> PG
  API --> RD
  API --> FS
  Web & App -.->|"media, SRTP"| LK
  API -.->|"room token"| LK
```

Lite puts web, API and WebSocket behind one Caddy address. The full production edition (see [production.md](production.md)) splits them over `api.`, `s3.`, `turn.` and `lk.` subdomains and adds coturn. MinIO is optional in Lite (`OT_MEDIA_DRIVER=fs` keeps media as files in an API volume); LiveKit is optional in both.

## What is encrypted where

| Place | What it holds | Can the server read it |
| --- | --- | --- |
| Client (browser, app) | Private keys in a local vault (Argon2id + AES-GCM-256; older vaults use PBKDF2 and are upgraded on unlock), plaintext, the local search index | not applicable: it never leaves the client |
| Postgres | Per-device ciphertext of direct messages, group messages, public keys, wrapped group keys, chat metadata (members, times) | ciphertext only; metadata yes |
| Media storage | Files, photos, voice notes, encrypted in the client before upload | no |
| Redis | Session denylist, sign-in challenges, TOTP replay guard, call session and ring state | no message content |
| 1:1 calls | Key from ECDH between the two peers | no |
| Group calls, LiveKit path | Frame key derived from `LIVEKIT_API_SECRET` | yes: it can derive the key; this protects against a passive observer of the SFU only |
| Group calls, WebSocket relay (`origin_safe`) | Pairwise ECDH between participants | no |
| Public chats (`public_open`) | Base64 plaintext | yes |

Sources: `docs/project/ARCHITECTURE.md`, `docs/project/N11_GROUP_CALL_E2EE.md`, `server/src/lib/call-e2ee-session.ts`.

The text diagram further down is the older production layout; it predates Redis and LiveKit, which the production compose file also runs.

## Stack

| Component | Technology |
|-----------|-----------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS |
| Backend | Fastify 5, Node.js |
| Database | PostgreSQL (Drizzle ORM) |
| Media storage | MinIO (S3-compatible) |
| Reverse proxy | Caddy 2 (automatic TLS via Let's Encrypt) |
| TURN server | coturn (WebRTC relay for NAT traversal) |
| SFU (optional) | LiveKit (server-side media routing for group calls) |
| Orchestration | Docker Compose |
| Cryptography | Web Crypto API — AES-GCM-256, ECDH P-256, ECDSA, Argon2id |
| Mobile | Capacitor (Android APK) |

## Architecture

The stack consists of 7 Docker containers:

```
                    ┌─────────┐
                    │  Caddy   │ :80, :443
                    │ (reverse │ automatic TLS
                    │  proxy)  │
                    └────┬─────┘
           ┌─────────────┼─────────────┐
           │             │             │
      ┌────▼───┐   ┌────▼───┐   ┌────▼───┐
      │ Next.js│   │ Fastify│   │  MinIO  │
      │  :3000 │   │  :8080 │   │  :9000  │
      └────────┘   └───┬────┘   └─────────┘
                       │
                  ┌────▼────┐
                  │ Postgres│
                  │  :5432  │
                  └─────────┘

      ┌──────────┐
      │  coturn   │ :3478 (host network)
      │ TURN/STUN │ :49152–65535/udp
      └──────────┘
```

- **Caddy** — reverse proxy, automatic HTTPS certificates from Let's Encrypt
- **Next.js** — frontend PWA (SSR, static assets, service worker)
- **Fastify** — API server, WebSocket relay, push notification dispatch
- **PostgreSQL** — user accounts, chat metadata, encrypted message storage
- **MinIO** — S3-compatible object storage for encrypted media
- **db-migrate** — one-shot container that runs Drizzle ORM migrations on startup
- **coturn** — TURN/STUN server for WebRTC NAT traversal (host networking for UDP)

For full architecture details, see [docs/project/ARCHITECTURE.md](./project/ARCHITECTURE.md).
