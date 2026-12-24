# Mira for Apple devices

Open `Mira.xcodeproj` in Xcode and select a scheme and destination. Mira (`cc.mira.app`) opens https://mira.cc/. Mira Beta (`cc.mira.beta`) opens https://beta.mira.cc/. You can install both on the same device. Install the iOS and visionOS platforms in Xcode Settings to build for those devices.

On Vision Pro the app opens in a standard spatial window with a requested size of 1440 × 900 points. The system controls presentation and refresh. Curvature and sustained 90 Hz gameplay have not been verified on a headset.

## What the app adds to the game

The app loads the live game, so every release reaches it at once. What makes it an app is in `Shared/MiraHost.swift`, which implements `window.MiraNative`, the same contract the Android host speaks (`src/core/thermal.ts`, `src/ui/screenshot.ts`):

- **Heat and power.** The device's thermal state and Low Power Mode reach the quality governor, which holds or lowers picture quality before the device throttles. Apple's states map to the game's scale as fair 1, serious 3, critical 4. The mapping was chosen by reasoning and has not been tuned on a phone.
- **Screenshots** save to Photos with add-only access, copy to the pasteboard, and on the Mac save where the player chooses.
- **One microphone prompt.** The system asks once; the app answers WebKit's second prompt for the game's own page only.
- **Full screen on iPhone.** The home indicator hides, system edge gestures need a second swipe, and the screen stays awake during play.
- **Recovery.** When iOS ends the page's process to reclaim memory, the app reloads once and the game resumes the saved pose.
- **Invitations.** `mira://?room=...` (`mirabeta://` for the beta app) opens that room. A tapped `https://mira.cc/?room=...` does the same once the site vouches for the app: set the Worker variable `APPLE_TEAM_ID` to the Developer Program Team ID and the site serves `/.well-known/apple-app-site-association` (`server/worker.ts`). Without it, links open in the browser as before.
- **Haptics** (iPhone, #874). `MiraNative.haptic(strength)` plays one impact, harder for a harder landing. The game asks for it only with its experimental setting on (`audio.nativeHaptics`, off by default), and never felt on a phone yet.
- **Arrival alerts** (iPhone, #900). `MiraNative.bell()` asks for notification permission and resolves to this device's push address for the room server (`{ device, app, sandbox }`), or null. The game calls it only when the player taps the bell in a world; the app never asks at launch and keeps nothing. A tap on an alert opens that world by the same path as an invitation link. Needs the Push Notifications capability on the App ID and Apple's push key on the room server; it builds, and has not run on a device.
- **Measuring.** The beta app can be inspected from Safari on a Mac (Develop menu) with the phone on USB. Production cannot.

None of this has run on a physical iPhone yet. Store copy, privacy answers and review notes are drafted in `store/`.

## macOS disk images

From the repository root, run `native/apple/scripts/build-macos-dmg.sh "Mira Beta"` or use `Mira` for production. The script writes the app and universal disk image to `native/apple/build/`. Set `APPLE_OUTPUT_DIR` to choose another directory. A local build uses ad hoc signing by default.

To notarize a disk image, import your Developer ID Application certificate and private key into your keychain. Set `DEVELOPER_ID_APPLICATION` to the full signing identity and set `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` below. The script submits the signed disk image to Apple and staples the accepted ticket.

## Apple Developer setup

1. Enroll in the Apple Developer Program. Register explicit App IDs for `cc.mira.app` and `cc.mira.beta`. Create one App Store Connect record per ID, with iOS, macOS and visionOS platforms.
2. In App Store Connect, open **Users and Access → Integrations** and create a team API key with access to build uploads, automatic provisioning and cloud-managed distribution signing. Keep the downloaded private key outside the repository. [Apple’s signing documentation](https://developer.apple.com/help/account/certificates/cloud-managed-certificates/)
3. Configure the GitHub Actions secrets below. On your Mac, export the same team and key identifiers, and set `ASC_KEY_PATH` to the downloaded `.p8` file.

| GitHub secret | Value |
| --- | --- |
| `APPLE_TEAM_ID` | Developer Program Team ID |
| `ASC_PRIVATE_KEY` | Full multiline contents of the team API key’s `.p8` file |
| `ASC_KEY_ID` | API key ID |
| `ASC_ISSUER_ID` | Team API key issuer UUID |
| `DEVELOPER_ID_APPLICATION` | Full Developer ID Application signing identity, including team ID |
| `DEVELOPER_ID_P12_BASE64` | Base64-encoded PKCS#12 export of that certificate and its private key |
| `DEVELOPER_ID_P12_PASSWORD` | Password protecting the PKCS#12 export |

The first four secrets enable App Store Connect uploads. The last three enable Developer ID signing on CI and use the same API key for notarization. Leave the last three unset for ad hoc disk images. Each published GitHub Release builds and attaches universal macOS DMGs for both schemes (`mira-<version>-macos-universal.dmg` and `mira-beta-<version>-macos-universal.dmg`).

## TestFlight and the App Store

Run `native/apple/scripts/upload-appstore.sh "Mira Beta" iOS` to archive and upload one build. Use `macOS` or `visionOS` for another platform. To upload all three, run **Actions → Apple apps → Run workflow**, choose the approved source ref and scheme, and select **Upload builds to App Store Connect**. Xcode manages build numbers on export.

After processing, open the app’s TestFlight tab, create an internal group and an external group, add the build to the external group, and provide beta review information. Once Apple approves external testing, enable **Create Public Link** for that group and share it. Testers join through TestFlight without registering a UDID. [Apple’s external testing instructions](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)

For App Store distribution, select the processed build in its platform version, complete the listing and submit it for App Review after owner approval.
