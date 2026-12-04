# Desktop app

[← README](../README.md)

A native desktop app (Windows / macOS / Linux) built with **Tauri** wraps the
same Next.js bundle as the web/Android clients.

## Install a pre-built build

Installers the desktop workflow builds are meant for [GitHub Releases](https://github.com/therudywolf/OneToThree/releases) (e.g. `OneToThree_x.y.z_x64-setup.exe` for Windows), each with a `.sha256`. They are not code-signed, and v0.11.1 carries none of them: build from source (below).

## Build for your own server (self-host)

The desktop build defaults to the public instance. To point it at **your** server with a correct Content-Security-Policy, no code edits needed:

```bash
cd desktop/tauri
cp .env.example .env          # set OT_API_URL / OT_APP_URL / OT_S3_URL / OT_LIVEKIT_URL
npm install
npm run build:selfhost -- --bundles nsis    # or deb / appimage / dmg for your OS
```

`build:selfhost` reads your hosts + feature toggles (`OT_ENABLE_CALLS`, `OT_ENABLE_GIF`) from `.env`, regenerates the CSP allow-list from them, and produces an installer under `desktop/tauri/src-tauri/target/release/bundle/`.

## Build for the public instance

```bash
cd desktop/tauri && npm install && npm run build          # or build:bundles
```
