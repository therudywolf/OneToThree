# OneToThree

[English](README.md) · **Русский**

<p align="center">
  <img src="docs/readme/cover.ru.webp" width="720" alt="OneToThree · мессенджер для семьи и небольших команд, фирменный знак V2">
</p>

[![Релиз](https://img.shields.io/github/v/release/therudywolf/OneToThree?color=4c8bf5)](https://github.com/therudywolf/OneToThree/releases/latest)
[![Лицензия](https://img.shields.io/badge/лицензия-PolyForm%20Noncommercial%201.0.0-4c8bf5)](LICENSE)
![Платформы](https://img.shields.io/badge/платформы-web%20·%20Android%20·%20desktop-8b5cf6)

Мессенджер со сквозным шифрованием, который вы поднимаете у себя: для себя, семьи или небольшой команды. Сервер хранит шифртекст, публичные ключи и метаданные чатов, а приватные ключи не покидают браузер и приложение.

> **Статус:** бета (v0.11.1). Рабочие платформы: web и Android, опубликована только сборка Android APK. Десктопные сборки для Windows и Linux не публикуются, собирайте их из исходников.

![Десктопный клиент: список чатов с группой и двумя личными, переписка двух человек](docs/img/chat.png)

## Как пользоваться

| Где | Что делать |
| --- | --- |
| Android | Скачайте `OneToThree-0.11.1-android.apk` и `.sha256` к нему со [страницы последнего релиза](https://github.com/therudywolf/OneToThree/releases/latest). APK собран под хостинг проекта, `api.onetothree.ru`. Для своего сервера приложение собирают сами: [docs/android.ru.md](docs/android.ru.md). |
| Web | Откройте свой инстанс в браузере, он ставится как PWA. Инстанс проекта: `onetothree.ru`. |
| Windows, Linux | Десктопная сборка на Tauri. К v0.11.1 она не приложена (в релизе только APK), собирается из исходников: [docs/desktop.ru.md](docs/desktop.ru.md). Сборки не подписаны. |

## Свой сервер

Нужны Docker с Compose v2 и Node.js 18 или новее.

```bash
git clone https://github.com/therudywolf/OneToThree.git
cd OneToThree
npm run lite
```

Установщик задаёт вопросы по одному: только этот компьютер (обычный HTTP на `localhost`), другие устройства в вашей сети (самоподписанный HTTPS) или публичный домен (Let's Encrypt). Он сам генерирует секреты, пишет `.env.lite` и `infra/lite/Caddyfile` и запускает стек. Веб, API и WebSocket отдаются с одного адреса за Caddy. Первая сборка занимает несколько минут. Отключённая функция (медиа, звонки, стикеры, GIF, push, 2FA, гостевые ссылки) пропадает целиком: ни интерфейса, ни маршрутов API, ни контейнера.

То же в окне: `npm run lite:gui`. Все параметры и безопасное обновление: [docs/guides/LITE.md](docs/guides/LITE.md). Полная редакция с несколькими поддоменами (свой TURN, LiveKit, `./startup.sh`): [docs/production.ru.md](docs/production.ru.md).

## Что умеет

- **Сквозное шифрование.** Личные чаты: X3DH и Double Ratchet, отдельная сессия на каждое устройство. Группы: общий ключ, зашифрованный для каждого участника. Открытый текст таких чатов сервер не видит. Публичные чаты (`public_open`) устроены без шифрования.
- **Группы и каналы.** Опросы, реакции, ответы, поиск по чату (идёт в клиенте по расшифрованному тексту).
- **Медиа.** Фото, голосовые, видео и файлы шифруются до загрузки, расшифровывает клиент.
- **Стикеры и GIF.** Наборы из Telegram импортируются, свои можно сделать самому, GIF ищутся через Tenor или Giphy.
- **Звонки.** Личные: WebRTC, ключ на пару собеседников. Групповые: через LiveKit, который можно добавить. На пути через LiveKit ключ может вывести сервер, поэтому групповые звонки не защищены сквозным шифрованием от вашего же сервера ([подробнее](docs/project/N11_GROUP_CALL_E2EE.md)).
- **Несколько устройств.** Привязка по QR, восстановление аккаунта по фразе, отзыв устройства.
- **Вход.** ECDSA challenge-response: пароль на сервер не уходит. Второй фактор TOTP по желанию.
- **Гостевые ссылки** (по умолчанию выключены). Ссылка на встречу или временный чат для человека без аккаунта.

Подробнее: [docs/features.ru.md](docs/features.ru.md).

## Архитектура

```mermaid
flowchart LR
  subgraph Clients["Клиенты: ключи и открытый текст остаются здесь"]
    Web["Web / PWA"]
    App["Android, desktop"]
  end
  Edge["Caddy: TLS и один origin"]
  Next["Next.js"]
  API["Fastify API + WebSocket"]
  PG[("Postgres: шифртекст, публичные ключи")]
  RD[("Redis: сессии, challenge, состояние звонков")]
  FS[("Медиа: том API или MinIO, шифртекст")]
  LK["LiveKit SFU (групповые звонки)"]
  Web & App -->|"HTTPS, WSS"| Edge
  Edge --> Next
  Edge --> API
  API --> PG
  API --> RD
  API --> FS
  Web & App -.->|"медиа, SRTP"| LK
  API -.->|"токен комнаты"| LK
```

Что шифруется где и что сервер всё же видит: [docs/architecture.ru.md](docs/architecture.ru.md).

## Документация

- [Возможности](docs/features.ru.md), [архитектура и стек](docs/architecture.ru.md), [модель безопасности](docs/security-model.ru.md)
- [Lite: установка в одну команду](docs/guides/LITE.md), [полное развёртывание](docs/production.ru.md), [эксплуатация: обновление, бэкап, неполадки](docs/operations.ru.md)
- [Android](docs/android.ru.md), [десктоп](docs/desktop.ru.md), [загрузки](docs/downloads.ru.md)
- [Дорожная карта](docs/roadmap.ru.md), [лицензия подробно](docs/license.ru.md), [все документы](docs/README.md)
- [CHANGELOG](CHANGELOG.md), [CONTRIBUTING](CONTRIBUTING.md), [FOSS](FOSS.ru.md)

## Лицензия и безопасность

[PolyForm Noncommercial 1.0.0](LICENSE): исходники открыты для чтения. Читать, запускать, хостить у себя, форкать и менять можно в некоммерческих целях, с сохранением указания автора ([NOTICE](NOTICE)); коммерческое использование нельзя. Версии до v0.11.1 включительно остаются под AGPL-3.0 у тех, кто их получил. Подробности: [docs/license.ru.md](docs/license.ru.md).

О найденных уязвимостях сообщайте лично: см. [SECURITY.md](SECURITY.md).
