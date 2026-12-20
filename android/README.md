# QUNDA native Android app

The Android app in this repository is a native application. It does not use a WebView, Capacitor, or Cordova. The native UI is defined in `app/src/main/res/layout/activity_main.xml`, and `app/src/main/java/com/masiyatunda/qunda/MainActivity.java` handles the launcher activity.

The Android source of truth is `capacitor.config.json`, the QUNDA app shell under `milkyway/`, and the native overrides under `android/native-src/`. `npm.cmd run android:sync` stages the web shell into the generated `android/capacitor-web/` directory (excluding APK downloads), runs Capacitor sync into `android/capacitor/`, then applies the native overrides. Do not edit the generated staging directory or generated Capacitor project as a source.

The app's native display name and application ID are `QUNDA` and `com.masiyatunda.qunda`. This is a separate Android app: it cannot update or replace installations using `com.masiyatunda.milkyway`. The app continues to load `https://www.masiyatunda.com/milkyway/` so its WebView origin and existing user storage remain unchanged. The existing Supabase OAuth callback scheme remains `com.masiyatunda.milkyway://auth/callback`; changing it requires updating the protected Supabase Auth allow-list. The protected Google Play verifier also still targets the legacy package, so Play purchases require a separate backend configuration change before they can work in this new package.

The root website has its own `manifest.webmanifest` and MASIYATUNDA icons. The app's `milkyway/manifest.json`, QUNDA native icons, and QUNDA splash are separate. The WebView keeps a branded retry screen visible until the app shell initializes; the service worker cache identifier is explicitly versioned as `milkyway-v273-qunda-brand`.

## Background playback and calls

The app keeps active HTML media and LiveKit rooms registered while Android backgrounds the WebView. `MilkyWayAudioService` runs as a foreground service with `mediaPlayback` and `microphone` types only while tracked playback or a call is active; it releases its microphone wake lock when no active call needs it. The manifest declares the matching foreground-service and wake-lock permissions. This supports normal backgrounding and screen lock, but cannot guarantee continuity after a force-stop or OS process termination.

Sync the native project and build a debug APK from the repository root in PowerShell:

```powershell
npm.cmd run android:sync
.\android\capacitor\gradlew.bat -p .\android\capacitor assembleDebug
```

The APK is written to `android\capacitor\app\build\outputs\apk\debug\app-debug.apk`. A compatible JDK and Android SDK must be installed and configured to build it.

## Production release build

Use the QUNDA release keystore at `%USERPROFILE%\.android\qunda-release.jks`. Keep the keystore and its user-scoped `ANDROID_RELEASE_*` environment variables outside source control and back up the keystore securely. Losing this key prevents updates to the QUNDA package. The release version code must be greater than the currently published version (`34` in this checkout). This build uses version `35`.

```powershell
$env:ANDROID_RELEASE_VERSION_CODE = '35'
$env:ANDROID_RELEASE_VERSION_NAME = '35.0.0'
$env:ANDROID_RELEASE_KEYSTORE_PATH = Join-Path $env:USERPROFILE '.android\qunda-release.jks'
$env:ANDROID_RELEASE_KEY_ALIAS = 'qunda-release'
# Load the passwords from the current user's secure environment; never put them in source control.
$env:ANDROID_RELEASE_STORE_PASSWORD = [Environment]::GetEnvironmentVariable('ANDROID_RELEASE_STORE_PASSWORD', 'User')
$env:ANDROID_RELEASE_KEY_PASSWORD = [Environment]::GetEnvironmentVariable('ANDROID_RELEASE_KEY_PASSWORD', 'User')

npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
npm.cmd run android:sync
if ($LASTEXITCODE -ne 0) { throw 'Capacitor sync failed.' }
.\android\capacitor\gradlew.bat -p .\android\capacitor clean assembleRelease
if ($LASTEXITCODE -ne 0) { throw 'Release APK assembly/signing failed.' }

$releaseApk = Resolve-Path '.\android\capacitor\app\build\outputs\apk\release\app-release.apk'
$releaseHash = (Get-FileHash $releaseApk -Algorithm SHA256).Hash
"Signed release SHA-256: $releaseHash"
$androidSdk = if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { $env:ANDROID_HOME }
if (-not $androidSdk) { throw 'Set ANDROID_SDK_ROOT or ANDROID_HOME to the Android SDK directory.' }
$buildTools = Get-ChildItem (Join-Path $androidSdk 'build-tools') -Directory |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
$aapt = Join-Path $buildTools.FullName 'aapt.exe'
$apksigner = Join-Path $buildTools.FullName 'apksigner.bat'

& $apksigner verify --verbose $releaseApk
if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed.' }
$badging = & $aapt dump badging $releaseApk
$badging | Select-String 'package:|application-label:|application-icon'
if (($badging -join "`n") -notmatch "package: name='com\.masiyatunda\.qunda' versionCode='$env:ANDROID_RELEASE_VERSION_CODE'") {
  throw 'APK package ID or version code does not match the QUNDA release identity.'
}
if (($badging -join "`n") -notmatch "application-label:'QUNDA'") { throw 'APK label is not QUNDA.' }
if (($badging -join "`n") -notmatch "application-icon-\d+:'res/mipmap-[^']*ic_launcher") { throw 'APK launcher icon is missing.' }

$entries = & jar tf $releaseApk
$entries | Select-String 'assets/public/(index.html|manifest.json|app/main.js)|res/mipmap-.*/ic_launcher|res/drawable/qunda_(icon|splash)'
if (($entries -join "`n") -notmatch 'res/mipmap-[^/]+/ic_launcher\.webp') { throw 'QUNDA launcher mipmap is missing.' }
if (($entries -join "`n") -notmatch 'res/drawable[^/]*/qunda_splash\.webp') { throw 'QUNDA splash asset is missing.' }
foreach ($required in @('assets/public/index.html', 'assets/public/manifest.json', 'assets/public/app/main.js')) {
  if ($entries -notcontains $required) { throw "APK is missing $required." }
}

npm.cmd run android:package
if ($LASTEXITCODE -ne 0) { throw 'Publishing the signed QUNDA APK failed.' }
npm.cmd run release:check
if ($LASTEXITCODE -ne 0) { throw 'Release readiness checks failed.' }
npm.cmd run build:cloudflare
if ($LASTEXITCODE -ne 0) { throw 'Cloudflare Pages build failed.' }

$pagesApk = Resolve-Path '.\dist\milkyway\download\QUNDA.apk'
$pagesHash = (Get-FileHash $pagesApk -Algorithm SHA256).Hash
"Cloudflare output SHA-256: $pagesHash"
if ($pagesHash -ne $releaseHash) { throw 'Cloudflare output APK differs from the signed release APK.' }

Remove-Item Env:ANDROID_RELEASE_STORE_PASSWORD, Env:ANDROID_RELEASE_KEY_PASSWORD -ErrorAction SilentlyContinue
```

The canonical downloadable artifact is `milkyway\download\QUNDA.apk`; the Cloudflare Pages build output is `dist\milkyway\download\QUNDA.apk`. The build refuses to clear or generate `dist` unless the signed QUNDA source APK and release metadata are present, excludes other APK inputs from the copied app tree, and verifies the output SHA-256 against the source. It also emits the versioned download at `dist\milkyway\download\QUNDA-<versionCode>.apk`. The Android application ID is `com.masiyatunda.qunda`; it is intentionally distinct from the existing MilkyWay installation identity.

To purge the cached website identity and APK after deployment, set `CLOUDFLARE_ZONE_ID` and `CLOUDFLARE_API_TOKEN` in the current PowerShell session, then run:

```powershell
$zoneId = $env:CLOUDFLARE_ZONE_ID
$urls = @(
  'https://masiyatunda.com/',
  'https://www.masiyatunda.com/',
  'https://masiyatunda.com/manifest.webmanifest',
  'https://www.masiyatunda.com/manifest.webmanifest',
  'https://masiyatunda.com/img/masiyatunda-logo-192.webp',
  'https://www.masiyatunda.com/img/masiyatunda-logo-192.webp',
  'https://masiyatunda.com/milkyway-apk.html',
  'https://www.masiyatunda.com/milkyway-apk.html',
  'https://masiyatunda.com/.well-known/assetlinks.json',
  'https://www.masiyatunda.com/.well-known/assetlinks.json',
  'https://masiyatunda.com/milkyway/download/QUNDA.apk',
  'https://www.masiyatunda.com/milkyway/download/QUNDA.apk',
  "https://masiyatunda.com/milkyway/download/QUNDA-$($env:ANDROID_RELEASE_VERSION_CODE).apk",
  "https://www.masiyatunda.com/milkyway/download/QUNDA-$($env:ANDROID_RELEASE_VERSION_CODE).apk"
)
$body = @{ files = $urls } | ConvertTo-Json -Depth 3
Invoke-RestMethod -Method Post `
  -Uri "https://api.cloudflare.com/client/v4/zones/$zoneId/purge_cache" `
  -Headers @{ Authorization = "Bearer $env:CLOUDFLARE_API_TOKEN" } `
  -ContentType 'application/json' `
  -Body $body
```

Password-reset links use Android verified HTTPS App Links. The host serves `/.well-known/assetlinks.json`; its fingerprint must include the release signing certificate used by Google Play (and any locally installed debug certificate used for testing). The checked-in association currently includes the debug APK fingerprint only, so add the Play App Signing SHA-256 fingerprint before publishing a release that should open directly in the app.

## Google sign-in

The APK opens the Supabase Google authorization URL in a browser-provided Custom Tab over the app. It does not send the URL to a generic external-browser `ACTION_VIEW` intent. The legacy `com.masiyatunda.milkyway://auth/callback` deep link returns the authorization response to `MainActivity`, which passes it into the existing WebView session exchange and storage flow. It remains unchanged because Supabase configuration is protected. A Custom Tabs-capable browser is required; if none is available, sign-in reports an in-app error instead of falling back to an external browser.

Keep the existing Google provider configuration in Supabase. The Google OAuth client's authorized redirect URI is `https://vdyjrnkhdegvcgjzvvdk.supabase.co/auth/v1/callback`; add `com.masiyatunda.milkyway://auth/callback` to Supabase Auth's allowed redirect URLs. No Android-specific Google ID client or Credential Manager setup is needed for this Custom Tab approach. `tools/prepare-capacitor-android.mjs` preserves the AndroidX Browser dependency and Custom Tabs package-visibility query when regenerating the native project.

## Creator service portfolio schema

If Creator Studio reports that `mw_creator_services` is missing from the Supabase schema cache, apply `supabase/migrations/20261127_milkyway_creator_services_schema_cache.sql` in the Supabase SQL editor. It repairs the table and grants `public` schema access before notifying PostgREST to reload. Alternatively, regenerate and run `supabase/milkyway-schema-repair.sql` for a full repair.

## DM room cleanup RPC

If calls report that `mw_room_cleanup_enqueue(text)` is missing from the PostgREST schema cache, apply `supabase/migrations/20261127_milkyway_room_cleanup_enqueue_schema_cache.sql`, which recreates the authenticated RPC and its queue table and reloads the schema cache. The call-token endpoint does not drain room-cleanup jobs; this keeps LiveKit management API usage out of call initialization.

## Push notifications and background calls

The Android app uses Firebase Cloud Messaging (FCM); installed web apps use Web Push through the service worker. Apply the `supabase/migrations/20261127_milkyway_push_delivery.sql` migration (or regenerate and apply `supabase/milkyway-schema-repair.sql`) before enabling delivery. Configure these private Render environment variables:

- `SUPABASE_SERVICE_ROLE_KEY`: the Supabase service-role/secret key, server-side only.
- `FIREBASE_SERVICE_ACCOUNT_JSON`: Firebase service-account JSON with Firebase Cloud Messaging API enabled.
- `FIREBASE_WEB_CONFIG`: the Firebase project's public web-app config JSON (`apiKey`, `appId`, `projectId`, `messagingSenderId`).
- `FCM_WEBHOOK_SECRET`: a newly generated random secret; store the exact same value in Supabase Vault under the name `FCM_WEBHOOK_SECRET`.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`: Web Push VAPID key pair and a contact URI such as `mailto:admin@example.com`.

Store the webhook secret in Supabase Vault (do not put it in a migration or source control), for example:

```sql
select vault.create_secret('<same-random-value-as-FCM_WEBHOOK_SECRET>', 'FCM_WEBHOOK_SECRET');
```

The migration relays published-post and incoming-call events through `pg_net`. Delivery is best-effort: if provider credentials or a user's push permission/device token are missing, the database write and call setup still succeed. Browsers must allow notifications; iOS web push requires an installed home-screen web app on supported iOS versions. Incoming call push alerts open the authorized call screen; native/OS background policies may require the user to tap the alert before microphone or camera access can start.

The Cloudflare Pages build does not require an APK. Without release artifacts or `QUNDA_RELEASE_BASE_URL`, it builds the web site and omits the APK files; the download page reports that no release is published. To include a release, set the Pages build environment variable `QUNDA_RELEASE_BASE_URL` to a public directory containing `QUNDA.apk` and `version.json`. For example, after publishing with the workflow below, use `https://github.com/masiyatunda1/tedy/releases/latest/download`. The build downloads and validates both files before clearing `dist`, then publishes the stable APK URL and the immutable versioned URL. Byte-range requests remain enabled for interrupted downloads, and legacy APK paths are aliases of the current QUNDA release.

## GitHub Actions release workflow

The Android source and Gradle wrapper are checked in, but the release keystore is not. Configure these GitHub Actions repository secrets before running **Build and publish QUNDA APK** from the Actions tab:

- `ANDROID_RELEASE_KEYSTORE_BASE64`: base64-encoded QUNDA release `.jks` keystore.
- `ANDROID_RELEASE_STORE_PASSWORD`
- `ANDROID_RELEASE_KEY_ALIAS`
- `ANDROID_RELEASE_KEY_PASSWORD`

Provide a version code greater than the latest published value and a matching version name in the workflow inputs. The workflow synchronizes the Android project, builds and verifies a signed APK with application ID `com.masiyatunda.qunda`, then publishes `QUNDA.apk` and `version.json` as assets on a versioned GitHub Release. Never commit the keystore or signing passwords.

## Google Play coin purchases

The Android app uses `@capgo/native-purchases` with Google Play Billing. Create these one-time in-app products in Play Console and configure their localized prices:

| Product ID | Coins |
| --- | ---: |
| `mw_coins_10` | 10 |
| `mw_coins_50` | 50 |
| `mw_coins_100` | 100 |
| `mw_coins_500` | 500 |
| `mw_coins_1000` | 1,000 |

These are consumable products. Upload an internal-testing build, add license testers, and ensure the Google Play Developer API is enabled and its service account can view and manage orders for this app. The Android package name is now `com.masiyatunda.qunda`; the protected verifier configuration still names the former package, so purchases remain unavailable until that backend is updated.

Apply `supabase/migrations/20261121_milkyway_google_play_billing.sql` after the wallet schema migration, deploy `google-play-verify` with `supabase functions deploy google-play-verify`, and configure the private `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret with the service-account JSON key contents. Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions.

Never put the service-account key or service-role key in the app, client configuration, or source control. The Edge Function verifies each token with Google Play before crediting coins, binds it to the account identifier supplied in the native billing request, and consumes the purchase only after the wallet transaction succeeds. Coin package quantities are controlled by the server, not by client-submitted values.

After adding or updating the plugin, run `npm ci` and `npx cap sync android` before building the APK. The release preparation step preserves the Play Billing manifest permission.
