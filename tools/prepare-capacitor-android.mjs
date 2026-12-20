import { copyFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const androidRoot = path.resolve('android/capacitor');
const appRoot = path.join(androidRoot, 'app');
const javaRoot = path.join(appRoot, 'src/main/java/com/masiyatunda/qunda');
const legacyJavaRoot = path.join(appRoot, 'src/main/java/com/masiyatunda/milkyway');
const buildFile = path.join(appRoot, 'build.gradle');
const config = JSON.parse(readFileSync('capacitor.config.json', 'utf8'));
const version = JSON.parse(readFileSync('milkyway/download/version.json', 'utf8'));
const configuredVersionCode = process.env.ANDROID_RELEASE_VERSION_CODE;
const buildVersionCode = configuredVersionCode ? Number(configuredVersionCode) : version.versionCode;
const buildVersionName = process.env.ANDROID_RELEASE_VERSION_NAME || version.versionName;
const signingEnvironment = [
  'ANDROID_RELEASE_KEYSTORE_PATH',
  'ANDROID_RELEASE_STORE_PASSWORD',
  'ANDROID_RELEASE_KEY_ALIAS',
  'ANDROID_RELEASE_KEY_PASSWORD',
];
const signingConfigured = signingEnvironment.some(name => process.env[name]);

if (config.android?.path !== 'android/capacitor'
  || config.webDir !== 'android/capacitor-web'
  || config.appName !== 'QUNDA'
  || config.appId !== 'com.masiyatunda.qunda') {
  throw new Error('Capacitor paths, app name, or QUNDA application ID are misconfigured.');
}
if (!Number.isInteger(buildVersionCode) || buildVersionCode <= 0
  || typeof buildVersionName !== 'string'
  || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$/.test(buildVersionName)) {
  throw new Error('Android app version must be a positive version code and a non-empty version name.');
}
if (configuredVersionCode && buildVersionCode <= version.versionCode) {
  throw new Error('Android release version must be newer than the currently published APK.');
}
if (signingConfigured && signingEnvironment.some(name => !process.env[name])) {
  throw new Error('All Android release signing environment variables must be configured.');
}

const gradle = readFileSync(buildFile, 'utf8');
if (!gradle.includes('defaultConfig {') || !gradle.includes('buildTypes {')) {
  throw new Error('Generated Android app Gradle file has an unsupported structure.');
}

let updatedGradle = gradle
  .replace(/versionCode\s+\d+/, `versionCode ${buildVersionCode}`)
  .replace(/versionName\s+["'][^"']*["']/, `versionName "${buildVersionName}"`);
if (!/versionCode\s+\d+/.test(updatedGradle) || !/versionName\s+["'][^"']*["']/.test(updatedGradle)) {
  throw new Error('Could not set the Android app version in Gradle.');
}

if (!updatedGradle.includes('androidx.activity:activity')) {
  const dependenciesIndex = updatedGradle.indexOf('dependencies {');
  if (dependenciesIndex < 0) throw new Error('Generated Android app has no dependencies block.');
  const insertionPoint = dependenciesIndex + 'dependencies {'.length;
  updatedGradle = `${updatedGradle.slice(0, insertionPoint)}\n    implementation 'androidx.activity:activity:1.10.1'${updatedGradle.slice(insertionPoint)}`;
}
if (!updatedGradle.includes('androidx.browser:browser:')) {
  const dependenciesIndex = updatedGradle.indexOf('dependencies {');
  if (dependenciesIndex < 0) throw new Error('Generated Android app has no dependencies block.');
  const insertionPoint = dependenciesIndex + 'dependencies {'.length;
  updatedGradle = `${updatedGradle.slice(0, insertionPoint)}\n    implementation 'androidx.browser:browser:1.8.0'${updatedGradle.slice(insertionPoint)}`;
}
if (!updatedGradle.includes('com.google.firebase:firebase-messaging')) {
  const dependenciesIndex = updatedGradle.indexOf('dependencies {');
  if (dependenciesIndex < 0) throw new Error('Generated Android app has no dependencies block.');
  const insertionPoint = dependenciesIndex + 'dependencies {'.length;
  updatedGradle = `${updatedGradle.slice(0, insertionPoint)}\n    implementation 'com.google.firebase:firebase-messaging:25.0.1'${updatedGradle.slice(insertionPoint)}`;
}
if (signingConfigured) {
  const buildTypesIndex = updatedGradle.indexOf('    buildTypes {');
  if (buildTypesIndex < 0) throw new Error('Generated Android app has no buildTypes block.');
  updatedGradle = `${updatedGradle.slice(0, buildTypesIndex)}    signingConfigs {
        release {
            storeFile file(System.getenv('ANDROID_RELEASE_KEYSTORE_PATH'))
            storePassword System.getenv('ANDROID_RELEASE_STORE_PASSWORD')
            keyAlias System.getenv('ANDROID_RELEASE_KEY_ALIAS')
            keyPassword System.getenv('ANDROID_RELEASE_KEY_PASSWORD')
        }
    }

${updatedGradle.slice(buildTypesIndex)}`;
  const updatedBuildTypesIndex = updatedGradle.indexOf('    buildTypes {');
  const releaseBuildType = updatedGradle.indexOf('        release {', updatedBuildTypesIndex);
  if (releaseBuildType < 0) throw new Error('Generated Android app has no release build type.');
  const releaseConfigStart = releaseBuildType + '        release {'.length;
  updatedGradle = `${updatedGradle.slice(0, releaseConfigStart)}
            signingConfig signingConfigs.release${updatedGradle.slice(releaseConfigStart)}`;
}
writeFileSync(buildFile, updatedGradle);

for (const file of ['MainActivity.java', 'MilkyWayNativePlugin.java', 'MilkyWayAudioService.java']) {
  copyFileSync(
    path.join('android/native-src/com/masiyatunda/qunda', file),
    path.join(javaRoot, file),
  );
}
if (existsSync(legacyJavaRoot)) rmSync(legacyJavaRoot, { recursive: true, force: true });

// MilkyWay launcher icons replace the default Capacitor ones.
cpSync('android/native-src/res', path.join(appRoot, 'src/main/res'), { recursive: true, force: true });
const legacyForegroundIcon = path.join(appRoot, 'src/main/res/drawable-v24/ic_launcher_foreground.xml');
if (existsSync(legacyForegroundIcon)) rmSync(legacyForegroundIcon);

const manifestPath = path.join(appRoot, 'src/main/AndroidManifest.xml');
let manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('android.support.customtabs.action.CustomTabsService')) {
  const customTabsQuery = `    <queries>
        <intent>
            <action android:name="android.support.customtabs.action.CustomTabsService" />
        </intent>
    </queries>

`;
  if (!manifest.includes('    <application')) {
    throw new Error('Generated Android manifest has an unsupported structure.');
  }
  manifest = manifest.replace('    <application', `${customTabsQuery}    <application`);
  writeFileSync(manifestPath, manifest);
}
if (!/android\.permission\.INTERNET/.test(manifest)) {
  throw new Error('Generated Android manifest is missing Internet access permission.');
}
if (!manifest.includes('android:autoVerify="true"')
  || !manifest.includes('android:host="www.masiyatunda.com"')
  || !manifest.includes('android:pathPrefix="/milkyway/"')) {
  const appLinkFilter = `            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data
                    android:scheme="https"
                    android:host="www.masiyatunda.com"
                    android:pathPrefix="/milkyway/" />
            </intent-filter>

`;
  if (!manifest.includes('        </activity>')) {
    throw new Error('Generated Android manifest has no activity closing tag.');
  }
  manifest = manifest.replace('        </activity>', `${appLinkFilter}        </activity>`);
  writeFileSync(manifestPath, manifest);
}
const legacyOAuthScheme = 'com.masiyatunda.milkyway';
if (!manifest.includes(`android:scheme="${legacyOAuthScheme}"`)) {
  const legacyOAuthFilter = `            <intent-filter android:label="QUNDA OAuth callback">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data
                    android:scheme="${legacyOAuthScheme}"
                    android:host="auth"
                    android:path="/callback" />
            </intent-filter>

`;
  if (!manifest.includes('        </activity>')) {
    throw new Error('Generated Android manifest has no activity closing tag.');
  }
  manifest = manifest.replace('        </activity>', `${legacyOAuthFilter}        </activity>`);
  writeFileSync(manifestPath, manifest);
}
if (/android:usesCleartextTraffic\s*=\s*"true"/.test(manifest)) {
  throw new Error('Cleartext HTTP traffic must remain disabled.');
}
// LIVE and Play Billing permissions must survive regeneration of the Capacitor Android project.
const neededPermissions = [
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
  'android.permission.WAKE_LOCK',
  'com.android.vending.BILLING',
];
const missingPermissions = neededPermissions.filter(name => !manifest.includes(`android:name="${name}"`));
if (missingPermissions.length) {
  manifest = manifest.replace('</manifest>', `${missingPermissions.map(name => `    <uses-permission android:name="${name}" />\n`).join('')}</manifest>`);
  writeFileSync(manifestPath, manifest);
}
if (!manifest.includes('android:name=".MilkyWayAudioService"')) {
  const serviceDeclaration = `        <service
            android:name=".MilkyWayAudioService"
            android:exported="false"
            android:foregroundServiceType="mediaPlayback|microphone" />
`;
  if (!manifest.includes('    </application>')) {
    throw new Error('Generated Android manifest has no application closing tag.');
  }
  manifest = manifest.replace('    </application>', `${serviceDeclaration}    </application>`);
  writeFileSync(manifestPath, manifest);
}
if (!manifest.includes('android:name="android.permission.WRITE_EXTERNAL_STORAGE"')) {
  manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n</manifest>');
  writeFileSync(manifestPath, manifest);
}
