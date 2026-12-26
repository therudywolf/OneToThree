# OneToThree

**English** · [Русский](README.ru.md)

<p align="center">
  <img src="docs/readme/cover.en.webp" width="720" alt="OneToThree · messenger for families and small teams, official V2 logo">
</p>

[![Release](https://img.shields.io/github/v/release/therudywolf/OneToThree?color=4c8bf5)](https://github.com/therudywolf/OneToThree/releases/latest)
[![Licence](https://img.shields.io/badge/licence-PolyForm%20Noncommercial%201.0.0-4c8bf5)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-web%20·%20Android%20·%20desktop-8b5cf6)

A self-hosted messenger with end-to-end encryption for you, your family or a small team. You run the server. It stores ciphertext, public keys and chat metadata, and the private keys never leave the browser or the app.

> **Status:** beta (v0.11.1). Web and Android are the working platforms, and the Android APK is the only published build. Desktop builds for Windows and Linux are not published; build them from source.

![Desktop client: chat list with a group and two direct chats, a conversation between two people](docs/img/chat.png)

## Use it

| Where | What to do |
| --- | --- |
| Android | Download `OneToThree-0.11.1-android.apk` and its `.sha256` from the [latest release](https://github.com/therudywolf/OneToThree/releases/latest). The APK is built for the project's hosted instance, `api.onetothree.ru`. For your own server, build the app yourself: [docs/android.md](docs/android.md). |
| Web | Open your instance in a browser; it installs as a PWA. The project's hosted instance is `onetothree.ru`. |
| Windows, Linux | Tauri desktop build, not attached to v0.11.1 (the release holds only the APK). Build it from source: [docs/desktop.md](docs/desktop.md). Bundles are not code-signed. |

## Host it

You need Docker with Compose v2 and Node.js 18 or newer.

```bash
git clone https://github.com/therudywolf/OneToThree.git
cd OneToThree
npm run lite
```

The installer asks one thing at a time: this computer only (plain HTTP on `localhost`), other devices on your network (self-signed HTTPS), or a public domain (Let's Encrypt). It generates the secrets, writes `.env.lite` and `infra/lite/Caddyfile`, and starts the stack. Web, API and WebSocket sit behind Caddy on one address. The first build takes several minutes. A feature you switch off (media, calls, stickers, GIF, push, 2FA, guest links) has no UI, no API route and no container.

A graphical version of the installer: `npm run lite:gui`. All options and the safe way to update: [docs/guides/LITE.md](docs/guides/LITE.md). The full multi-subdomain edition (own TURN, LiveKit, `./startup.sh`) is in [docs/production.md](docs/production.md).

## What it does

- **End-to-end encryption.** 1:1 chats use X3DH and the Double Ratchet, one session per device; groups use a shared key wrapped for each member. The server never sees their plaintext. Public chats (`public_open`) are not encrypted by design.
- **Groups and channels.** Polls, reactions, replies, search in the chat (it runs in the client over decrypted text).
- **Media.** Photos, voice notes, video and files are encrypted before upload; the client decrypts them.
- **Stickers and GIFs.** Telegram sticker packs import, you can make your own, GIF search goes through Tenor or Giphy.
- **Calls.** 1:1 calls over WebRTC with a per-peer key; group calls through a LiveKit server you can add. On the LiveKit path the server can derive the key, so group calls are not end-to-end encrypted against your own server ([why](docs/project/N11_GROUP_CALL_E2EE.md)).
- **Several devices.** Link one with a QR code, recover the account with a phrase, revoke a device.
- **Sign-in.** ECDSA challenge-response, no password goes to the server; optional TOTP second factor.
- **Guest links** (off by default). A meeting link or a temporary chat for someone without an account.

All of it in more detail: [docs/features.md](docs/features.md).

## Architecture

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

What is encrypted where, and what the server can still see: [docs/architecture.md](docs/architecture.md).

## Documentation

- [Features](docs/features.md), [architecture and stack](docs/architecture.md), [security model](docs/security-model.md)
- [Lite self-host guide](docs/guides/LITE.md), [full production deployment](docs/production.md), [operations: updating, backup, troubleshooting](docs/operations.md)
- [Android](docs/android.md), [desktop](docs/desktop.md), [downloads](docs/downloads.md)
- [Roadmap](docs/roadmap.md), [licence details](docs/license.md), [all documents](docs/README.md)
- [CHANGELOG](CHANGELOG.md), [CONTRIBUTING](CONTRIBUTING.md), [FOSS](FOSS.md)

## Licence and security

[PolyForm Noncommercial 1.0.0](LICENSE): source-available. You can read, run, self-host, fork and change it for non-commercial use with the credit kept ([NOTICE](NOTICE)); commercial use is not allowed. Versions up to v0.11.1 stay under AGPL-3.0 for whoever holds them. Details: [docs/license.md](docs/license.md).

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).
