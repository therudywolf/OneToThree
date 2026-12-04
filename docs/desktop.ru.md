# Десктоп-приложение

[← README](../README.ru.md)

Нативное десктоп-приложение (Windows / macOS / Linux) на **Tauri** оборачивает
тот же Next.js-бандл, что и веб/Android.

## Готовая сборка

Установщики, которые собирает десктопный workflow, предназначены для [GitHub Releases](https://github.com/therudywolf/OneToThree/releases) (например `OneToThree_x.y.z_x64-setup.exe` для Windows), рядом `.sha256`. Они не подписаны, а в v0.11.1 их нет: собирайте из исходников (ниже).

## Сборка под свой сервер (самохостинг)

По умолчанию сборка смотрит на публичный инстанс. Чтобы нацелить её на **свой**
сервер с корректным CSP — без правок кода:

```bash
cd desktop/tauri
cp .env.example .env          # задай OT_API_URL / OT_APP_URL / OT_S3_URL / OT_LIVEKIT_URL
npm install
npm run build:selfhost -- --bundles nsis    # или deb / appimage / dmg под свою ОС
```

`build:selfhost` читает твои хосты и флаги (`OT_ENABLE_CALLS`, `OT_ENABLE_GIF`) из `.env`, пересобирает из них CSP-разрешения и кладёт установщик в `desktop/tauri/src-tauri/target/release/bundle/`.

## Сборка под публичный инстанс

```bash
cd desktop/tauri && npm install && npm run build          # или build:bundles
```
