# Finobix

Personal finance app: balances and categorized expenses built from bank SMS (Android) and bill / transaction emails. Stage 1 scope is in [`docs/SOW/sow.md`](docs/SOW/sow.md).

## Layout

```
apps/
  android/      Expo (React Native) app — reads bank SMS on the device
  server/       Express + MongoDB API (auth, SMS, manual, captures, Gmail) — see apps/server/README.md
  web/          React dashboard (not started)
packages/
  contracts/    Zod schemas and types shared by all apps (Transaction, AccountBalance)
  constants/    Starter categories, bank sender ids
  parsers/      SMS + bank email parser, rule-based categorization, de-duplication
infra/docker/   Local MongoDB (docker compose)
docs/           Requirements, SOW, decisions (ADRs)
```

## Setup

Requirements: Node 22+, pnpm (via `corepack`), JDK 17, Android SDK (`ANDROID_HOME` set).

```bash
corepack enable          # or prefix commands with `corepack pnpm`
pnpm install
pnpm test                # parser tests
pnpm typecheck
```

## Run the server

```bash
pnpm db:up && cp .env.example .env
pnpm server:dev          # http://127.0.0.1:4000
```

## Run the Android app

The app needs its native SMS module, so it does **not** work in Expo Go.

**On a phone over USB (dev build, hot reload):**

1. On the phone: Settings → About phone → tap *Build number* 7 times → Developer options → enable *USB debugging*.
2. Connect the phone and accept the prompt. `adb devices` should list it.
3. `pnpm android`

**Installable APK (no computer needed after install):**

```bash
pnpm android:apk
# -> apps/android/android/app/build/outputs/apk/release/app-release.apk
adb install -r apps/android/android/app/build/outputs/apk/release/app-release.apk
```

Or copy the APK to the phone and open it (allow "Install unknown apps" for your file manager). The release APK is signed with the debug key and is for testing only.
