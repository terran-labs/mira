# App Privacy answers for Mira

Draft, 23 December 2026 (issue #299). These are proposed answers to App Store Connect's App
Privacy questions, derived from the published policy (`server/legalPages.ts`) and the code that
sends data (`src/net/analytics.ts`, `server/analytics.ts`, `server/room.ts`). The account
holder makes the declaration: read each line against the policy before entering it.

Apple counts data as "collected" when it leaves the device and is kept longer than it takes to
serve the request. Data relayed live and not stored is not collected.

## Tracking

**No.** Mira has no ads, no advertising identifier, no data broker and no third-party
analytics SDK. Nothing is linked with other companies' data.

## Data collected, none of it linked to the player's identity

Mira has no accounts, so nothing can be tied to a named person.

| Apple's data type | What Mira sends | Purpose |
|---|---|---|
| Identifiers: Device ID | A random analytics identifier made on the device. Clearing the app's data makes a new one. | Analytics |
| Usage Data: Product Interaction | Session length, world and vehicle types. | Analytics |
| Diagnostics: Crash Data | Crash reports. | App Functionality |
| Diagnostics: Performance Data | Device and graphics capabilities, frame timing. | App Functionality, Analytics |
| Location: Coarse Location | Country and continent, and an approximate state or country shown beside the player's name unless they turn it off under Me. Derived by the network from the connection, never from the device's location services. | App Functionality, Analytics |
| User Content: Other User Content | The display name the player chooses, kept by a room so people can reconnect, and with a ban if a moderator banishes them. A report a player files about another player. | App Functionality |

## Not collected

- **Text chat.** Filtered and relayed to the room. Messages are counted; no transcript is kept.
- **Voice.** Carried live by Cloudflare Realtime to listeners in the same voice channel. Not
  recorded or stored.
- **Photos.** The app only adds screenshots to the library (add-only access). It cannot read
  the library.
- **Contacts, precise location, health, financial, browsing or search history.** Never asked
  for.

## Permissions the app asks for

| Permission | When | Text shown |
|---|---|---|
| Microphone | The first time the player turns voice on. | Mira uses the microphone for voice in a shared world, and only while you turn voice on. |
| Add to Photos | The first time the player saves a screenshot. | Mira saves the screenshots you take to your photo library. |

## Encryption

`ITSAppUsesNonExemptEncryption` is `false` in `native/apple/Info.plist`: Mira uses only the
system's HTTPS and secure WebSocket, which Apple exempts.

## To confirm before submitting

- Whether the country shown beside a name counts as "linked". The proposal above says no,
  because there is no account and a display name is not an identity. If in doubt, declare it
  linked: over-declaring is safe, under-declaring is a rejection.
- That the player report path (`PLAYER_REPORT_EMAIL`) is enabled in production, since the
  review notes cite it.
