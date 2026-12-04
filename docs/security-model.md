# Security model

[← README](../README.md)

![Safety number of a conversation (Security info in the chat header), from a local test instance with invented users.](img/verify.png)

OneToThree uses a **zero-trust server model**:

- **Private keys never leave the browser.** The key vault is encrypted locally with Argon2id (t=3, m=64 MiB) + AES-GCM-256; legacy vaults are auto-upgraded on unlock.
- **Server stores only ciphertext.** Messages, media, and group keys are opaque encrypted blobs.
- **Authentication via ECDSA challenge-response.** No passwords are ever sent to the server.
- **Media is encrypted before upload** to MinIO with per-file unique keys.
- **WebRTC signaling is relayed as opaque payloads** — the server does not parse SDP.
- **Infrastructure secrets use Docker secrets** — credentials are mounted at `/run/secrets/*`, not stored as plaintext environment variables.

For the full threat model, cryptographic details, and security audit findings, see [SECURITY.md](../SECURITY.md).
