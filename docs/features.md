# Features

[← README](../README.md)

- **E2EE messaging** — 1:1 chats use the **Double Ratchet (v2) + X3DH** (forward
  secrecy, per-device sessions); groups use a shared sector key. The server only
  ever sees ciphertext.
- **Voice & video calls** — WebRTC with TURN relay + optional LiveKit SFU,
  DTLS-SRTP, connection-quality monitoring, origin-safe call mode.
- **Media** — encrypted image/voice/video/file + album upload to MinIO/S3,
  client-side decryption, WhatsApp-style local cache with LRU eviction.
- **Stickers & GIFs** — import Telegram packs, **create your own packs** (upload
  your own images), animated (tgs/lottie) stickers, GIF search (Tenor/Giphy) +
  favorites, native-emoji picker.
- **Groups & channels** — encrypted group key distribution per member; polls,
  reactions, replies, in-chat message search (runs locally over decrypted text).
- **Multi-device** — QR-based device linking, phrase-based recovery, device
  revocation.
- **2FA** — optional TOTP (RFC 6238).
- **Guest links** (opt-in, `FEATURE_GUESTS`) — invite someone without an
  account: a **meeting link** seats several guests who knock and are let in
  one by one (no account is ever created for them), or a **temporary chat**
  that lives only until the guest closes the tab. See
  [GUEST_MODE_CONCEPT.ru.md](./project/GUEST_MODE_CONCEPT.ru.md).
- **Clients** — installable PWA (web) with Web Push (VAPID), native **Android**
  app (Capacitor), and **desktop** app (Tauri — Windows/macOS/Linux), all from
  one Next.js bundle.
- **Self-hosted** — single `./startup.sh` command, automatic TLS via Let's
  Encrypt. Build your own desktop/Android app pointed at your server
  ([Desktop app](desktop.md)).
