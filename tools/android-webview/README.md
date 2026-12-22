# Mira on Android

Mira (`cc.mira.app`) opens https://mira.cc/. Mira Beta (`cc.mira.beta`) opens https://beta.mira.cc/. Both require a network connection and install side by side. The beta launcher mark has two additional stripes, including in themed icons. Regenerate icons with `npx tsx tools/android-webview/make-icon.ts`.

The hardware-accelerated fullscreen WebView uses the installed Android System WebView for WebGL, WebGPU and audio. It requests the display's fastest mode and exposes thermal readings to the game's governor. Back follows page history and then exits. External web links and popup windows hand off to the system browser via `ACTION_VIEW` (and `MiraNative.openExternal`), HTML file inputs open Android's file picker through `onShowFileChooser`, and screenshots save directly into `Pictures/Mira` via `MediaStore` (`MiraNative.saveImage`).

On Android 12 and newer, a supported performance hint session reports the host UI thread’s measured input, animation, layout and draw time against the window frame deadline. Android schedules Chromium renderer and GPU work separately. Battery Game Mode lets automatic quality recover to its preset and holds further climbs. Performance Game Mode gives the lower presets the same frame-time target as Medium, subject to the player’s frame cap and display rate.

## Local build

Install Node, JDK 21 and Android SDK platform 37. Set `ANDROID_HOME` to the SDK directory. From the repository root run:

    tools/android-webview/build.sh all v26.12.426

Choose `prod`, `beta` or `all`. Without a version the script uses the nearest reachable version tag. The APKs appear under `tools/android-webview/build/apks/`. The example yields versionName 26.12.426 and versionCode 26120426.

To build a self-contained Mira Beta debug APK carrying this checkout's web build (for benchmarking one exact commit without `adb reverse` or for offline play):

    tools/android-webview/build.sh --bundled v26.12.2210

`--bundled` runs `vite build` into `app/src/main/assets` (stripping `.map` files and cleaning up the temporary assets directory afterward) and builds with `-PmiraBundled=true`. `MainActivity.openBundledAsset` serves packaged GET requests under `https://beta.mira.cc/` so storage, workers, audio worklets and same-origin `wss://beta.mira.cc/ws` sockets work identically to the web, while live builds (`BUNDLED = false`) package zero assets and intercept nothing. Set `MIRA_ANDROID_APP_ID_SUFFIX=.dev` to install side by side with the signed `cc.mira.beta` app.

Local release variants use the local debug certificate unless you export `MIRA_ANDROID_KEYSTORE_PATH` (absolute path), `MIRA_ANDROID_KEYSTORE_PASSWORD`, `MIRA_ANDROID_KEY_ALIAS` and `MIRA_ANDROID_KEY_PASSWORD`. Android requires the same certificate for an in-place upgrade. Replacing a debug installation with the distributed APK requires uninstalling it and loses its app data.

## Debug benchmark APK

Signed release APKs (`cc.mira.app` and `cc.mira.beta`) disable WebView debugging and block all cleartext traffic. To benchmark a controlled web build over `adb reverse` with `tools/device-bench.mjs --target android-webview` without replacing the signed player apps, install a side-by-side debug build using `miraAppIdSuffix`:

    cd tools/android-webview
    ./gradlew -PmiraVersion=26.12.2008 -PmiraVersionCode=26122008 -PmiraAppIdSuffix=.dev assembleBetaDebug
    adb install -r app/build/outputs/apk/beta/debug/app-beta-debug.apk

This installs `cc.mira.beta.dev` ("Mira Beta (Dev)"), enables `WebView.setWebContentsDebuggingEnabled(true)`, and merges `app/src/debug/res/xml/network_security_config.xml` to permit cleartext HTTP for `localhost` and `127.0.0.1` only while keeping every other host HTTPS-only. `tools/device-bench.mjs` selects `cc.mira.beta.dev` automatically when installed and verifies the loaded origin and exact build ID before recording frames.

## Release signing

Generate the key once on a trusted machine outside the repository. Keytool prompts for passwords.

    keytool -genkeypair -keystore mira-release.jks -storetype JKS -alias mira -keyalg RSA -keysize 4096 -validity 10000
    keytool -list -v -keystore mira-release.jks -alias mira

Back up the key and passwords securely. Record the certificate SHA-256 fingerprint. To preserve sideload upgrade compatibility when enrolling in Play App Signing, arrange to use the same app signing certificate. A Play upload key serves a different purpose.

Under GitHub repository Settings, Secrets and variables, Actions, set:

- `ANDROID_KEYSTORE_BASE64` to the single-line base64 encoding of the keystore (for example pipe `base64 < mira-release.jks | tr -d '\n'` directly into `gh secret set ANDROID_KEYSTORE_BASE64`).
- `ANDROID_KEYSTORE_PASSWORD` to the store password.
- `ANDROID_KEY_ALIAS` to the key alias (here `mira`).
- `ANDROID_KEY_PASSWORD` to the private key password.

Publishing a GitHub Release with a Mira version tag builds both flavors, verifies their signatures and uploads both APKs to that release. Manual runs take a version and channel and store the signed APKs as workflow artifacts. CI requires the distribution key.

## Validation

On the development Mac, both flavor builds reached the Gradle wrapper and stopped because it could not find Java. The calendar mapping, flavor declarations and workflow structure have local tests. CI checks the packaged application IDs, versions and signatures and prints the byte sizes. Fullscreen, cutout layout, graphics, audio and back navigation still need a device run.
