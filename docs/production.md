# Production deployment (full edition)

[← README](../README.md)

## Requirements

| Resource | Minimum |
|----------|---------|
| OS | Linux (Ubuntu 22.04+ recommended) |
| CPU | 2 vCPU (4+ recommended) |
| RAM | 4 GB |
| Disk | 20 GB SSD |
| Docker | Docker Engine 24+ with Compose v2 |
| Domain | 1 domain with 5 DNS records (see below) |
| Ports | 80/tcp, 443/tcp, 3478/tcp+udp, 5349/tcp, 49152–65535/udp |

## Quick Deploy (5 minutes)

### 1. Clone the repository

```bash
git clone https://github.com/therudywolf/OneToThree.git
cd OneToThree
```

### 2. Set up DNS

Create five A records pointing to your server IP:

| Record | Type | Value | Cloudflare proxy |
|--------|------|-------|------------------|
| `example.com` | A | `YOUR_SERVER_IP` | Orange cloud (proxied) OK |
| `api.example.com` | A | `YOUR_SERVER_IP` | Orange cloud (proxied) OK |
| `s3.example.com` | A | `YOUR_SERVER_IP` | Orange cloud (proxied) OK |
| `turn.example.com` | A | `YOUR_SERVER_IP` | **Gray cloud (DNS only) — REQUIRED** |
| `lk.example.com` | A | `YOUR_SERVER_IP` | **Gray cloud (DNS only) — REQUIRED** |

> **Default call mode:** production uses `CALL_MEDIA_MODE=origin_safe`. In this mode `turn.*` and `lk.*` are not advertised to browsers: 1:1 calls try encrypted direct P2P first and fall back to encrypted WebSocket audio relay; group calls use encrypted WebSocket audio relay. The origin IP stays behind orange-cloud.
>
> **Legacy self-hosted media:** if you explicitly set `CALL_MEDIA_MODE=self_hosted`, then `turn.*` and `lk.*` records **must not** be proxied. Cloudflare blocks UDP — TURN relay and LiveKit media will not work behind the proxy, and the media host IP will be visible.

### 3. Open firewall ports

```bash
# Web (Caddy — HTTP challenge + HTTPS)
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp

# TURN / STUN relay (coturn — WebRTC NAT traversal)
sudo ufw allow 3478/tcp
sudo ufw allow 3478/udp
sudo ufw allow 5349/tcp
sudo ufw allow 49152:65535/udp

# LiveKit SFU — media and ICE/TCP fallback (if using SFU for calls)
sudo ufw allow 7881/tcp
sudo ufw allow 50000:50100/udp
```

> **`lk.*`** DNS record must also be **Gray cloud (DNS only)** in Cloudflare — same reason as `turn.*`. UDP media ports cannot pass through Cloudflare's proxy.

### 4. Launch

```bash
chmod +x ./startup.sh
./startup.sh
```

On **first run**, the script automatically:
1. Generates all secrets — DB password, MinIO password, JWT secret, TURN password, VAPID keys, LiveKit keys
2. Asks for your domain, ACME email, server IP, and VAPID contact email
3. Displays all credentials **once** — save them immediately!
4. Stores secrets in `./secrets/` (chmod 700, never committed to git)
5. Writes `.env.prod` with all required values
6. Builds and starts all 7 containers
7. Waits for health checks to pass

TLS certificates are obtained automatically from Let's Encrypt. First run takes 2–5 minutes.

### 5. Save your credentials

The credentials are shown **only once** during the first run. Copy them to a secure password manager immediately. If you lose them, delete `./secrets/` and re-run `./startup.sh` to regenerate (existing data will be inaccessible with new DB passwords).

### 6. Register and become admin

1. Open `https://your-domain.com` in a browser
2. Register a new account — the promotion below never creates one
3. Name that account in the API environment and restart the API:

```bash
# .env.prod
ADMIN_BOOTSTRAP_USERNAME=yourusername
```

On boot the API promotes it to the `creator` group, but only while the instance
has no creator yet — after that the variable is inert, so it is safe to leave.

Equivalent by hand (set **both** columns — `role` opens the panel, `user_group`
is what every privileged action checks):

```bash
docker exec -it forestmessenger-db-1 psql -U forest -d forest \
  -c "UPDATE users SET user_group = 'creator', role = 'admin' WHERE username = 'yourusername';"
```

4. Open `/admin` while logged in. The **CONFIG** tab there shows the live build,
   the health of Postgres/Redis/LiveKit, and the runtime knobs (open
   registration, guest-link TTL, meeting seats, guest caps) — each one an
   override on top of the matching environment variable, changeable without a
   restart.

## startup.sh Commands

| Command | Description |
|---------|-------------|
| `./startup.sh` | Start the stack (builds images if needed) |
| `./startup.sh stop` | Stop all containers |
| `./startup.sh restart` | Restart containers without rebuilding |
| `./startup.sh logs` | Tail live logs from all services |
| `./startup.sh status` | Show container status |
| `./startup.sh update` | Pull latest code, rebuild images, restart (data preserved) |
| `./startup.sh update --full` | Force a full safe rebuild of core services |
| `./startup.sh update --no-pull` | Rebuild/restart the current checkout without pulling git |
| `./startup.sh doctor` | Diagnose Docker, git, env, compose config, and disk space |
| `./startup.sh migrate` | Start infrastructure and run database migrations only |
| `./startup.sh rebuild [service...]` | Rebuild/restart selected services, or core services if omitted |
| `./startup.sh prune` | Remove unused Docker images/build cache without touching volumes |
| `./startup.sh backup` | Dump database to `backups/db_TIMESTAMP.sql.gz` |
| `./startup.sh build-apk` | Build Android debug APK through Docker when no local Android SDK is present |
| `./startup.sh build-apk-release <keystore>` | Build signed release APK |

## First Run Walkthrough

When you run `./startup.sh` for the first time, here is what happens step by step:

1. **Dependency check** — verifies Docker, Docker Compose, openssl, and curl are installed
2. **Volume check** — reports whether existing data volumes are found (they won't exist on first run)
3. **Secret generation**:
   - Auto-generates: `POSTGRES_PASSWORD`, `MINIO_ROOT_PASSWORD`, `JWT_SECRET`, `WEBHOOK_SECRET`, `TURN_AUTH_SECRET`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
   - Prompts you for: domain, ACME email, TURN external IP, VAPID contact email
   - Generates VAPID key pair (via Docker — requires pulling `node:20-alpine`)
   - Writes all secrets to `./secrets/` as individual files (Docker secrets format)
   - Displays credentials in a bordered box — **save them now**
4. **Env file sync** — creates `.env.prod` with all required values
5. **Validation** — checks all required fields are populated
6. **TURN check** — warns if TURN and API share the same hostname (Cloudflare conflict)
7. **Build & start** — runs `docker compose up -d --build`
8. **Health check** — waits for PostgreSQL, MinIO, API, and Next.js to report healthy
9. **Status** — prints container status, site URL, and helpful commands

> For a detailed beginner guide including VPS setup and Docker installation, see [docs/guides/FIRST_START.md](./guides/FIRST_START.md).
