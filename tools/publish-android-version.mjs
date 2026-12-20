import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';

const versionPath = 'milkyway/download/version.json';
const metadata = JSON.parse(readFileSync(versionPath, 'utf8'));
const versionCode = Number(process.env.ANDROID_RELEASE_VERSION_CODE);
const versionName = process.env.ANDROID_RELEASE_VERSION_NAME;
const releaseApk = 'android/capacitor/app/build/outputs/apk/release/app-release.apk';

if (!Number.isInteger(versionCode) || versionCode <= metadata.versionCode
  || typeof versionName !== 'string'
  || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(versionName)) {
  throw new Error('Published Android version must increase the currently available APK version.');
}
if (!existsSync(releaseApk)) throw new Error(`Signed release APK is missing: ${releaseApk}`);

const apkHeader = readFileSync(releaseApk).subarray(0, 2);
if (statSync(releaseApk).size < 1024 * 1024 || apkHeader[0] !== 0x50 || apkHeader[1] !== 0x4b) {
  throw new Error('Release APK is missing, truncated, or not a ZIP-based APK.');
}

metadata.versionCode = versionCode;
metadata.versionName = versionName;
metadata.url = `/milkyway/download/QUNDA-${versionCode}.apk`;
metadata.apk = metadata.url;
metadata.notes = 'QUNDA Android release with canonical HTTPS loading and Back/Exit controls.';
copyFileSync(releaseApk, 'milkyway/download/QUNDA.apk');
copyFileSync(releaseApk, 'milkyway/download/MilkyWay.apk');
writeFileSync(versionPath, `${JSON.stringify(metadata, null, 2)}\n`);
