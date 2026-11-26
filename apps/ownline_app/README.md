# OwnLine Android app (Flutter)

Design: the approved prototype `D:/工作文档/ownline/app原型/2026-11-21/ownline-app-原型-v2.html` ("实体卡", Logo A).
Same backend and login as `apps/ownline-web` (session cookie, site Origin header).

## Layout

```
lib/
  main.dart            app root: ambient glow, login ↔ shell, island overlay, splash
  core/                api (dio + cookie jar), models, app state (polling, skins), theme/motion, areas, sender labels
  ui/                  splash, login, shell (tabs), inbox (card stack + code flip), packs (pack opening), skins sheet
  ui/paint/            CustomPainters: card skins, city skylines, logo
```

`core/sender.dart` is a port of `packages/contracts/src/ownline-service.ts`. Planned: the messages API returns
`service` itself and this copy goes away (see 架构/网页与App共用后端.md).

## Build (Windows)

Flutter SDK at `D:/flutter` (3.50.1 stable). Gradle downloads go through the proxy in `~/.gradle/gradle.properties`.

```bash
export PATH="/d/flutter/bin:$PATH"
flutter pub get
flutter analyze
flutter build apk --debug                       # API defaults to https://www.mime.monster
flutter build apk --release --dart-define=API_BASE=https://www.mime.monster
```

Release builds require the OwnLine signing configuration in `android/key.properties`. Keep the keystore and its configuration outside version control. A debug-signed APK cannot update over a release-signed APK.

To publish the APK, bump the version in `pubspec.yaml`, build the release APK, then run `bash deploy/ownline-app-release.sh <notes-file>` from the repository root. Each build has its own download URL. The fixed first-install URL is `https://www.mime.monster/download/android/OwnLine-latest.apk`.

## Buyer features

- Sign in and register, view numbers and SMS, copy codes, choose card skins, and sign out.
- Open a number, renew it, add wallet balance via USDT, view the ledger, and invite friends.
- Foreground SMS polling and in-app APK updates. Background push is a separate feature.
