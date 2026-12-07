import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const credentials = [
  'FINOBIX_ANDROID_RELEASE_KEYSTORE',
  'FINOBIX_ANDROID_RELEASE_STORE_PASSWORD',
  'FINOBIX_ANDROID_RELEASE_KEY_ALIAS',
  'FINOBIX_ANDROID_RELEASE_KEY_PASSWORD',
];
for (const name of credentials) {
  if (!process.env[name]) throw new Error(`Set ${name} before building a signed release.`);
}
if (!isAbsolute(process.env.FINOBIX_ANDROID_RELEASE_KEYSTORE)) {
  throw new Error('Use an absolute path to the owner’s Android release keystore.');
}
if (new URL(process.env.EXPO_PUBLIC_API_URL ?? 'about:blank').protocol !== 'https:') {
  throw new Error('Set EXPO_PUBLIC_API_URL to the HTTPS API origin.');
}

const app = new URL('../', import.meta.url);
const android = new URL('android/', app);
const dist = new URL('../../../dist/', import.meta.url);
const { default: config } = await import('../app.json', { with: { type: 'json' } });
const filename = `finobix-v${config.expo.version}`;

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd: fileURLToPath(cwd), stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('expo', ['prebuild', '--platform', 'android', '--clean', '--no-install'], app);
run('./gradlew', ['bundleRelease', 'assembleRelease', '-PreactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64'], android);
mkdirSync(dist, { recursive: true });
copyFileSync(new URL('app/build/outputs/bundle/release/app-release.aab', android), new URL(filename + '.aab', dist));
copyFileSync(new URL('app/build/outputs/apk/release/app-release.apk', android), new URL(filename + '-universal.apk', dist));
rmSync(new URL('finobix-sms-v0.1.1-universal.apk', dist), { force: true });
