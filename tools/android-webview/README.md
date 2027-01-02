# Mira on Android

Mira (`cc.mira.app`) opens https://mira.cc/. Mira Beta (`cc.mira.beta`) opens https://beta.mira.cc/. Both require a network connection and install side by side. The beta launcher mark has two additional stripes, including in themed icons. Regenerate icons with `npx tsx tools/android-webview/make-icon.ts`.

The hardware-accelerated fullscreen WebView uses the installed Android System WebView for WebGL, WebGPU and audio. It requests the display's fastest mode and exposes thermal readings to the game's governor. The app asks for the microphone the first time a player turns voice chat on, and only Mira's own sites may use it. Back follows page history and then exits. External web links and popup windows hand off to the system browser via `ACTION_VIEW` (and `MiraNative.openExternal`), HTML file inputs open Android's file picker through `onShowFileChooser`, and screenshots save directly into `Pictures/Mira` via `MediaStore` (`MiraNative.saveImage`).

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

One key signs both apps. Make it once, on a trusted machine. In a terminal, from the repository root:

    tools/android-webview/make-signing-key.sh ~/mira-android-key

The folder must be new or empty, and outside every git checkout. The script asks nothing and needs only openssl. The folder then holds the key (`mira-release.p12`, a PKCS12 store), its public certificate and one file for each of the four values the workflow reads. The passwords are generated and never shown. The script prints the certificate's SHA-256 fingerprint and the file names. Record the fingerprint, because every later release must verify with the same one.

These cannot change once somebody has installed an app signed with the key:

- RSA, 4096 bits. Google Play accepts RSA of 2048 bits or more for an app signing key.
- Valid for 30 years (10,958 days). Android recommends 25 or more, and an expired key ends seamless updates.
- The certificate name `O=Terran Labs, CN=Mira`, which anyone can read inside every APK. The alias `mira` is only a label inside the store.

Back up the whole folder in two places before the first signed release. Android accepts an update only from the key that signed the installed app, so losing it means every player uninstalls to get the next version. To keep sideloaded installs upgradeable when enrolling in Play App Signing, give Play this same key. A Play upload key serves a different purpose.

Then give GitHub Actions the four values:

    tools/android-webview/set-signing-secrets.sh ~/mira-android-key

It checks that the store opens with its password and sets `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` and `ANDROID_KEYSTORE_BASE64`, each read from its file. It refuses if the repository already has a key.

`make-signing-key.sh` has not run yet, so two things are unproven: that the Mac's LibreSSL 3.3.6 takes AES-256-CBC for both `-keypbe` and `-certpbe` (if it does not, the script stops and keeps no key), and that Java 21 on the runner opens the store it writes. The second shows only in the first signed run, a manual one for the beta channel made before anybody installs an app signed with the key, so a key that does not open can still be made again then.

To start over in that one case, correct the script's encryption options, remove the four secrets by hand (`gh secret delete NAME --repo terran-labs/mira`), because the upload script rightly refuses to replace them, and make the new key in a new folder. Take this note out once the run has passed.

Publishing a GitHub Release with a Mira version tag builds both flavors, verifies their signatures and uploads both APKs to that release. Manual runs take a version and channel and store the signed APKs as workflow artifacts. CI requires the distribution key. If a release's app build fails, the workflow adds a line with the build log to that release's page, and removes it when a rerun succeeds. The release itself is already public and is not affected.

## Validation

On the development Mac, both flavor builds reached the Gradle wrapper and stopped because it could not find Java. The calendar mapping, flavor declarations and workflow structure have local tests. CI checks the packaged application IDs, versions and signatures and prints the byte sizes. Fullscreen, cutout layout, graphics, audio and back navigation still need a device run.
