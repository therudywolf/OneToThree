# Android-приложение

[← README](../README.ru.md)

Нативное Android-приложение доступно в виде APK (собрано с Capacitor).

## Установить готовый APK

Готовые debug-APK находятся в [`releases/android/`](../releases/android/).

1. Включите «Установку из неизвестных источников» на устройстве.
2. Перенесите и установите `.apk`.
3. При первом запуске укажите адрес вашего сервера.

## Собрать из исходников

Требование: Docker. Локальные Java/Android SDK опциональны; если `ANDROID_HOME` не задан, сборка идёт в Docker Android builder image.

```bash
./startup.sh build-apk                       # debug APK  (берёт URL сервера из .env.prod)
./startup.sh build-apk-release <keystore>    # подписанный release APK
```

На Windows используйте быструю обёртку:

```powershell
.\apkbuild.ps1
.\apkbuild.ps1 -Release -KeystorePath C:\keys\onetothree.jks
```

APK сохраняется в `releases/android/`: стабильное имя плюс timestamped-артефакт для GitHub Release, рядом создаётся `.sha256`.
