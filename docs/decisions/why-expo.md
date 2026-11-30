# ADR-001: Use Expo for the mobile app

| | |
| --- | --- |
| Status | Accepted |
| Date | 28 Nov 2026 |
| Applies to | `apps/android` |

## Context

Finobix Stage 1 needs an Android app that reads bank / card SMS on the device, logs in with device biometrics, and connects the user's Gmail. iOS is a likely later target. The rest of the monorepo is TypeScript: Node.js server, React web app, and shared packages (`contracts`, `parsers`, `constants`).

We compared:

| Option | Shares TS packages | iOS from same code | Custom native code |
| --- | --- | --- | --- |
| **Expo (React Native)** | Yes | Yes | Yes, via Expo Modules API + development / release builds |
| React Native CLI | Yes | Yes | Yes, classic native modules |
| Flutter | No (Dart) | Yes | Yes, platform channels |
| Kotlin Multiplatform | No (Kotlin) | Yes | Native |
| Native Kotlin + Swift | No | No (two apps) | Native |

React Native wins because it is the only option that can import `@finobix/parsers` and `@finobix/contracts` directly, so the SMS parser runs the same code on the phone and on the server. Between the two React Native options, the React Native docs now recommend starting with a framework, and Expo is that framework.

## Decision

Build the mobile app with **Expo** (SDK 58, React Native 0.88).

- Custom native code (the SMS reader) is a **local Expo module** in `apps/android/modules/sms-reader`, written in Kotlin.
- The `android/` native project is **generated** by `expo prebuild` and not committed. Native configuration lives in `app.json`, config plugins and local modules.
- The app never runs in Expo Go, because Expo Go cannot load our SMS module. We use development builds and release APKs.

## Why Expo over the React Native CLI

1. **Less native code to own.** The Expo Modules API makes the SMS module a single short Kotlin file, with no manual package registration.
2. **Ready-made modules we need next:** `expo-local-authentication` (biometric login), `expo-secure-store` (tokens), `expo-auth-session` (Gmail OAuth).
3. **Upgrades.** Because `android/` is regenerated, upgrading React Native is a version bump and a re-run of prebuild, not a manual diff of native files.
4. **iOS later without a Mac.** EAS Build can produce iOS builds in the cloud.
5. **Optional cloud builds and OTA updates** (EAS Build, EAS Update) if the team wants them. Local builds keep working without an Expo account.

## Consequences

- Native changes go through `app.json`, config plugins or `modules/`, never by hand-editing the generated `android/` folder.
- We depend on Expo's SDK release cycle; SDK upgrades should be planned roughly twice a year.
- EAS cloud builds have a free tier and paid plans; local Gradle builds are free.
- **Platform limits are the same whichever framework we use:** iOS has no SMS API, and Google Play only allows `READ_SMS` for apps approved through the Permissions Declaration Form.
