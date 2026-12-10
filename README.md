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

Or copy the APK to the phone and open it using your file manager. Android may ask you to allow APK installation from that app.

### Signed Android release

Set `EXPO_PUBLIC_API_URL` in `apps/android/.env` to the production HTTPS origin. Supply the owner’s keystore by absolute path in `FINOBIX_ANDROID_RELEASE_KEYSTORE`. Set `FINOBIX_ANDROID_RELEASE_KEY_ALIAS`, `FINOBIX_ANDROID_RELEASE_STORE_PASSWORD`, and `FINOBIX_ANDROID_RELEASE_KEY_PASSWORD` in the build environment.

## Admin usage dashboard

Set the server's `ADMIN_EMAILS` to a comma-separated list of Finobix sign-in emails. Open `/admin` on the API host (`http://localhost:4000/admin` for local development) and sign in with an allowlisted account.

Signed-in users have at least one unexpired Finobix session. The dashboard shows saved Gmail connections, retained mailbox copies, and retained financial email records. One message can be present in both stores. The date range uses the oldest and newest retained message dates, displayed in UTC.

Select **Measure** next to a user to see tenant file bytes and logical MongoDB document bytes for their mailbox copies and financial email records. R2 credentials must support listing objects in the files bucket. The dashboard uses existing records and requires no migration.

The JSON endpoints are documented in [the Finobix OpenAPI contract](docs/api/finobix.openapi.yaml).

### Read-only access to a Finobix account

To enroll an existing admin, keep their email in `ADMIN_EMAILS` and get their account ID from the admin overview API. Generate a unique 32-character Base32 secret and save `ADMIN_ACCOUNT_ACCESS` as `<account-id>:<secret>` in the API service's secret store. Add the secret to the admin's authenticator as a time-based entry with six digits and a 30-second period. Set `WEB_APP_URL` to the Finobix dashboard, with its origin in `WEB_APP_ORIGINS`.

Open the API service's `/admin` page in Chrome or Edge. Select **Open account** beside the user, then confirm with your own admin password. The default also asks for an authenticator code and a reason. Set `ADMIN_ACCOUNT_ACCESS_PASSWORD_ONLY=true` to ask only for the password in the admin panel. The dashboard opens in an isolated frame. **Start Gmail sync** schedules that user's connected mailboxes when a worker slot is available. **Resume mail AI** requeues up to 100 failed messages and starts an on-demand pass if the scheduled worker isn't running. Both actions are recorded in `admin_account_work_audit`.

For terminal access, run this from a checkout with dependencies installed and Google Chrome available:

```sh
pnpm --filter @finobix/server admin:open-account https://<finobix-api-host> <target-finobix-email>
```

The command prompts for the admin's own Finobix credentials, reason, and authenticator code. It opens a separate Chrome window. The session can read the selected account's dashboard data for up to 15 minutes. Closing that window, signing out, or removing the enrollment ends access. Each grant records the admin user ID, target user ID, reason, and time in MongoDB's `admin_account_access_audit` collection.


Run `pnpm --filter @finobix/android build:release` to put the signed Play bundle and universal APK in `dist/`. The `pnpm android:apk` command uses debug signing when owner credentials are absent.
