# Эксплуатация: обновление, бэкап, неполадки

[← README](../README.ru.md)

## Обновление

```bash
./startup.sh update
./startup.sh update --full          # полный rebuild
./startup.sh update --no-cache      # пересборка затронутых образов без cache
./startup.sh update --skip-smoke    # пропустить HTTP smoke checks
```

Эта команда:
1. Загружает последний код из git (`git pull origin main`)
2. Пересобирает Docker-образы
3. Перезапускает контейнеры с `--remove-orphans`
4. Миграции базы данных выполняются автоматически через контейнер `db-migrate` при старте

**Ваши данные в безопасности.** Базы данных, медиафайлы и TLS-сертификаты хранятся в именованных Docker-томах (`pgdata`, `minio_data`, `caddy_data`) и не затрагиваются при пересборке образов.

> **Предупреждение:** Никогда не запускайте `docker compose down -v` — флаг `-v` удаляет все тома и данные.

Подробные инструкции по обновлению, откату и предварительным проверкам см. в [docs/guides/UPDATE.ru.md](./guides/UPDATE.ru.md).

## Резервное копирование и восстановление

### Создание резервной копии

```bash
./startup.sh backup
```

Создаёт сжатый дамп PostgreSQL в файле `backups/db_YYYYMMDD_HHMMSS.sql.gz`.

#### Зашифрованные бэкапы

Задайте переменную окружения `BACKUP_PASSPHRASE`, чтобы включить AES-256-CBC-шифрование архивов бэкапа:

```bash
export BACKUP_PASSPHRASE="ваша-надёжная-фраза"
./startup.sh backup
```

Когда она задана, скрипт прогоняет архив через `openssl enc -aes-256-cbc -pbkdf2`, создавая файл `.tar.gz.enc`. Расшифровать:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -in backups/backup-*.tar.gz.enc -out backup.tar.gz -pass pass:"ваша-надёжная-фраза"
```

Если `BACKUP_PASSPHRASE` не задана, выводится предупреждение и бэкап создаётся незашифрованным.

### Восстановление из резервной копии

```bash
gunzip -c backups/db_20260101_120000.sql.gz | \
  docker compose -f docker-compose.prod.yml --env-file .env.prod \
  exec -T db psql -U forest -d forest
```

> **Примечание:** Медиафайлы хранятся в отдельном томе MinIO. Полная стратегия резервного копирования должна включать и том MinIO:
> ```bash
> docker run --rm -v forestmessenger_minio_data:/data -v $(pwd)/backups:/backup \
>   alpine tar czf /backup/minio_YYYYMMDD.tar.gz -C /data .
> ```

## Устранение неполадок

| Симптом | Решение |
|---------|---------|
| Caddy не получает TLS-сертификат | Убедитесь, что DNS A-записи указывают на этот сервер. Проверьте, что порты 80 и 443 открыты. Смотрите логи: `./startup.sh logs`, ищите ошибки Caddy. |
| WebRTC-звонки не подключаются | В режиме по умолчанию `CALL_MEDIA_MODE=origin_safe` 1:1-звонки могут откатываться с P2P/видео на зашифрованный аудио-релей по WebSocket, когда NAT блокирует прямое медиа. В режиме `CALL_MEDIA_MODE=self_hosted` убедитесь, что DNS `turn.*` — **«Только DNS»**, а порты 3478 и диапазон relay UDP (49152–65535) открыты. |
| Цикл редиректа на `/login` | Проверьте, что `COOKIE_DOMAIN` установлен как `.ваш-домен.ru` (с точкой в начале) в `.env.prod`. Пересоберите контейнер API после изменений. |
| `relation "users" does not exist` | Ошибка миграции БД. Проверьте: `docker compose -f docker-compose.prod.yml logs db-migrate` |
| Медиа показывает «Файл истёк» | Объект был удалён политикой хранения, либо отправителю нужно переотправить файл. |
| Неверные IP клиентов в логах | Установите `TRUST_PROXY=1` в `.env.prod`, чтобы Fastify читал заголовок `X-Forwarded-For` от Caddy. |
| Контейнеры постоянно перезапускаются | Проверьте лимиты ресурсов. Стеку нужно минимум 4 ГБ RAM. Запустите `./startup.sh logs` для поиска падающего сервиса. |
| `./startup.sh` говорит, что секреты не инициализированы | Удалите `./secrets/` и перезапустите `./startup.sh` для повторной генерации. |
