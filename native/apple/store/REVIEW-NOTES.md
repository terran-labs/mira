# Notes for App Review

Draft, 23 December 2026 (issue #299). Paste into "App Review Information > Notes" and adjust
to the build being submitted. Written for a reviewer with two minutes.

---

Mira is a multiplayer driving, flying and exploration game set on small procedurally generated
planets. It is made by Terran Labs.

**No account is needed.** There are no accounts, no purchases and no ads. Launch the app, tap
any planet in the galaxy, and you are driving. Tap the panels button for vehicles, world
settings and players.

**To try multiplayer,** open the invite card (Players, then Invite) and open the link on a
second device, or in any desktop browser. Both players appear in the same world. Computer
drivers are also present in every world, so the game is never empty.

**What the app does natively**

- Reads the device's thermal state and Low Power Mode and lowers or holds picture quality
  before the device throttles.
- Runs edge to edge, hides the home indicator and defers system edge gestures so they do not
  interrupt play, and keeps the screen awake during a drive.
- Saves screenshots to Photos with add-only access, and copies them to the pasteboard.
- Handles the microphone permission for optional voice chat.
- Recovers the player to where they were if iOS reclaims memory.

**Game content.** The game is written in JavaScript and rendered with WebGPU in WKWebView, as
the Developer Program License Agreement section 3.3.1 B allows for interpreted code. Updates
add worlds and tune vehicles; they never change the app's purpose, which is the game described
on its store page.

**Player safety (guideline 1.2).** Text chat is filtered on the server. Any player can mute
another. A room's host and moderators can mute, eject or banish a player. Players can report
another player from the Players panel. Conduct rules are at https://mira.cc/conduct/ and the
contact address is on every policy page. Voice chat is off until the player turns it on.

**Microphone.** Used only for voice chat, only after the player enables voice. Audio is relayed
live and is not recorded.

**History.** This app continues Mars Explorer, published by the same developer on the App Store
in 2009. [Keep this line only when submitting as an update to that record.]

---

## Before pasting

- Replace the invite steps with the exact control names in the submitted build.
- Remove the History line if this is a new record.
- If the reviewer's network blocks WebSockets, multiplayer shows the player alone with the
  computer drivers; say so if a rejection mentions an empty world.
