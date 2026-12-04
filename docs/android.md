# Android app

[← README](../README.md)

A native Android app is available as an APK (built with Capacitor).

## Install a pre-built APK

Pre-built debug APKs are in [`releases/android/`](../releases/android/).

1. Enable "Install from unknown sources" on your Android device.
2. Transfer and install the `.apk` file.
3. Set the server URL when prompted on first launch.

## Build from source

Prerequisites: Docker. A local Java/Android SDK is optional; if `ANDROID_HOME` is not set, the build runs in the Docker Android builder image.

```bash
./startup.sh build-apk             # debug APK  (reads .env.prod for server URL)
./startup.sh build-apk-release <keystore>  # signed release APK
```

On Windows, use the quick wrapper:

```powershell
.\apkbuild.ps1
.\apkbuild.ps1 -Release -KeystorePath C:\keys\onetothree.jks
```

The APK is placed in `releases/android/` as a stable filename plus a timestamped GitHub release artifact, each with a `.sha256` file.
