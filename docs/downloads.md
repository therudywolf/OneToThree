# Downloads

[← README](../README.md)

Status at v0.11.1 (checked with `gh release view`): the release carries only `OneToThree-0.11.1-android.apk` and its `.sha256`. The Windows and Linux rows below are what the desktop workflow can produce; they are not attached to that release.

Prebuilt clients for each release are on **[GitHub Releases](https://github.com/therudywolf/OneToThree/releases/latest)**:

| Platform | Asset |
| --- | --- |
| Android | `OneToThree-<ver>-android.apk` |
| Windows | `OneToThree_<ver>_x64-setup.exe` |
| Linux (Debian/Ubuntu) | `OneToThree_<ver>_amd64.deb` |
| Linux (portable) | `OneToThree_<ver>_amd64.AppImage` |
| macOS | not shipped yet — no release has carried a `.dmg` so far; build it yourself on a Mac (`docs/BUILD_MACOS_IOS.md`) |

Each ships a `.sha256` sidecar. **Desktop bundles are not code-signed**, so
Windows SmartScreen and macOS Gatekeeper will warn on first launch — verify
the checksum and open it anyway, or build your own (below). Or just open the web app (installable PWA). All
prebuilt clients target the hosted **onetothree.ru**; point a build at your own
Lite server with `build:selfhost` (see the [desktop](desktop.md) / roadmap notes).
