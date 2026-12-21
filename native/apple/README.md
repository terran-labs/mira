# Mira for Apple devices

Open `Mira.xcodeproj` in Xcode and select a scheme and destination. Mira (`cc.mira.app`) opens https://mira.cc/. Mira Beta (`cc.mira.beta`) opens https://beta.mira.cc/. You can install both on the same device. Install the iOS and visionOS platforms in Xcode Settings to build for those devices.

On Vision Pro the app opens in a standard spatial window with a requested size of 1440 × 900 points. The system controls presentation and refresh. Curvature and sustained 90 Hz gameplay have not been verified on a headset.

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
