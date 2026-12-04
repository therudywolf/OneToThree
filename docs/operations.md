# Operations: updating, backup, troubleshooting

[← README](../README.md)

## Updating

```bash
./startup.sh update
./startup.sh update --full          # force full rebuild
./startup.sh update --no-cache      # rebuild affected images without cache
./startup.sh update --skip-smoke    # skip HTTP smoke checks
```

This command:
1. Pulls the latest code from git (`git pull origin main`)
2. Rebuilds Docker images
3. Restarts containers with `--remove-orphans`
4. Database migrations run automatically via the `db-migrate` container on startup

**Your data is safe.** Databases, media files, and TLS certificates live in Docker named volumes (`pgdata`, `minio_data`, `caddy_data`) and are never touched by image rebuilds.

> **Warning:** Never run `docker compose down -v` — the `-v` flag deletes all volumes and data.

For detailed update procedures, rollback instructions, and pre-update checklists, see [docs/guides/UPDATE.md](./guides/UPDATE.md).

## Backup & Restore

### Create a backup

```bash
./startup.sh backup
```

This creates a compressed PostgreSQL dump at `backups/db_YYYYMMDD_HHMMSS.sql.gz`.

#### Encrypted backups

Set the `BACKUP_PASSPHRASE` environment variable to enable AES-256-CBC encryption of backup archives:

```bash
export BACKUP_PASSPHRASE="your-strong-passphrase"
./startup.sh backup
```

When set, the backup script pipes the archive through `openssl enc -aes-256-cbc -pbkdf2` producing a `.tar.gz.enc` file. To decrypt:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -in backups/backup-*.tar.gz.enc -out backup.tar.gz -pass pass:"your-strong-passphrase"
```

If `BACKUP_PASSPHRASE` is not set, a warning is printed and the backup is created unencrypted.

### Restore from backup

```bash
gunzip -c backups/db_20260101_120000.sql.gz | \
  docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec -T db psql -U forest -d forest
```

> **Note:** Media files are stored in the MinIO volume separately. A full backup strategy should also include the MinIO data volume. You can export it with:
> ```bash
> docker run --rm -v forestmessenger_minio_data:/data -v $(pwd)/backups:/backup \
>   alpine tar czf /backup/minio_YYYYMMDD.tar.gz -C /data .
> ```

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Caddy fails to get TLS certificate | Confirm DNS A records resolve to this server. Ensure ports 80 and 443 are open. Check logs: `./startup.sh logs` and look for Caddy errors. |
| WebRTC calls don't connect | In default `CALL_MEDIA_MODE=origin_safe`, 1:1 calls may fall back from P2P/video to encrypted WebSocket audio relay when NAT blocks direct media. In `CALL_MEDIA_MODE=self_hosted`, ensure `turn.*` DNS is **DNS only** and ports 3478 + relay UDP range are open. |
| Login redirect loop on `/login` | Verify `COOKIE_DOMAIN` is set to `.your-domain.com` (with leading dot) in `.env.prod`. Rebuild the API container after changes. |
| `relation "users" does not exist` | Database migration failed. Check: `docker compose -f docker-compose.prod.yml logs db-migrate` |
| Media shows "File expired" | The object was purged by the retention policy, or the peer needs to re-send the file. |
| Wrong client IPs in logs | Set `TRUST_PROXY=1` in `.env.prod` so Fastify reads the `X-Forwarded-For` header from Caddy. |
| Containers keep restarting | Check resource limits. The stack needs at least 4 GB RAM. Run `./startup.sh logs` to find the failing service. |
| `./startup.sh` says secrets not initialized | Delete `./secrets/` and re-run `./startup.sh` to regenerate all secrets. |
