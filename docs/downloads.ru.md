# Загрузки

[← README](../README.ru.md)

Состояние на v0.11.1 (проверено через `gh release view`): в релизе только `OneToThree-0.11.1-android.apk` и его `.sha256`. Строки про Windows и Linux ниже описывают то, что умеет собрать десктопный workflow; к этому релизу они не приложены.

Готовые клиенты для каждого релиза — на **[GitHub Releases](https://github.com/therudywolf/OneToThree/releases/latest)**:

| Платформа | Файл |
| --- | --- |
| Android | `OneToThree-<ver>-android.apk` |
| Windows | `OneToThree_<ver>_x64-setup.exe` |
| Linux (Debian/Ubuntu) | `OneToThree_<ver>_amd64.deb` |
| Linux (портативный) | `OneToThree_<ver>_amd64.AppImage` |
| macOS | пока не выпускался — ни в одном релизе `.dmg` не было; собирается самостоятельно на Mac (`docs/BUILD_MACOS_IOS.md`) |

К каждому — `.sha256`. **Десктопные сборки не подписаны**, поэтому Windows
SmartScreen и macOS Gatekeeper при первом запуске предупредят — сверь
контрольную сумму и открой всё равно, либо собери сам (ниже). Либо просто открой веб-приложение (устанавливаемая PWA). Все
готовые клиенты смотрят на хостинг **onetothree.ru**; собрать под свой Lite-сервер —
через `build:selfhost` (см. [десктоп](desktop.ru.md) / заметки роадмапа).
