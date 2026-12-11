# Cinema previs

Watch a scene's camera move and action live, at real time, against the song, before rendering
anything (issue 619 item 6). A local dev tool: nothing here is part of the game, its build or
its first bundle, and it adds no game code.

```sh
node tools/cinema-previs/server.mjs \
  --dist /private/tmp/mira-535-film1100 \
  --scenes /private/tmp/mira-535-film1100/tools/scenes/cinema \
  --week /Users/vtn/dev/Mira-media/weeks/2026-W50 \
  --song /Users/vtn/dev/Mira-media/weeks/2026-W50/music/candidates-final/final-dreamy-341-edit-a5-spliced.mp3 \
  --words /Users/vtn/dev/Mira-media/weeks/2026-W50/music/candidates-final/final-dreamy-341-edit-a5-words.json
```

Then open `http://beta.localhost:5461/__previs/` in Chrome. Stop it with Ctrl-C; it stops the
game server it started.

- `--dist`: a checkout with a built `dist/` that has the capture hooks (`camera.playPath`,
  `bots.choreo`): a filming build, as tools/cinema.mjs films. Served by tools/serve-stable.mjs on
  the next port up.
- `--scenes`: the scene folder to list, play and edit. Dragging a key **writes these files**.
- `--week`: its `shots*.yaml` files are offered as films.
- `--song`, `--words`: the song and its word timings (Eleven Music's words JSON, or
  `{ lines: [{ text, start, end }] }`). Without `--song`, a film's own music file is used.
- `--port` (5461), `--host` (`beta.localhost`, the beta channel's defaults; `127.0.0.1` for
  production's).

Page switches: `?scene=w50/10d-jets-sunny.json`, `?film=shots-review-wide-3.yaml`, `?mode=film`,
`?quality=2`, `?guides=16x9,9x16,safe,captions,shade`.

## The scene view

The game plays in the page at the master's shape: 4:3 for an open-gate scene, with the composed
frame's horizontal field of view held, as the capture does. **Open gate 4:3** (on by default) shows
every scene that way, as `tools/cinema.mjs --open-gate` films it, since the W50 scene files leave
it to the command line. Over it:

- **Frame guides**: the 16:9, 9:16 and 4:5 crops (`crops` in tools/lib/cinema-scene.mjs, the
  same function the edit cuts with). "Shade outside" darkens all but the first guide shown.
- **Phone safe**: in the 9:16 crop, the top 10%, bottom 20% and right 11%.
- **Captions**: a band in each crop where the sung line sits, the line shown as it is sung
  (words still to come dimmed). Plain text; the titles renderer sets the real thing.

**Play** runs the timeline from 0, exactly as filmed: the player is set down where the scene
says (or where it entered), the camera path and bot timeline start together, and scene `input`
and `axes` are sent on the same clock. The song plays from where the shot sits in the film, so
the run-up before the in point plays the song before the cut. Outside the in and out the
picture is dimmed. **From in**, a click on the timeline or the scrub bar jumps; a jump is
approximate (the camera is exact, but every bot cue before the jump fires at once).

**Slow motion and speed ramps** play as filmed: the simulation (physics, bots, the camera path)
runs at the scene's `timeScale` times the shot's edit `speed`, while the song plays at its own
pace, so the two keep time. It is done from outside the game: before each of the game's frames
the page shortens the frame time `Game.step` measures. Water, clouds and the sky animate on the
wall clock and keep real time.

**Still** (or S) saves the frame on screen with its guides, caption and a line saying which scene,
timeline and song time, as an 8-bit PNG in the week's `work/previs-stills/`, for sending a
framing to the owner.

## The timeline

Song waveform with the sung lines and word ticks, the shot's in and out, the time scale as a
curve (log scale, 0.05 to 4, with a line at real time) and one row each of time scale keys, camera
keys, bot cues, `input` keys and `axes` keys. A camera rig shot (`"type": "rig"`, branch cinema/tools-rig) has no keys of its own: each of
its curves (`crane`, `follow.offset`, `orbit.angle`, `focal` and the rest, written
`[[t, value], ...]`) gets a lane of its own in the camera row, named, with a sketch of a number's
course between its keys (straight lines; the rig's own curve is smooth through them). Its places
(`path`, `look.path`) are not curves and are not shown. Playing a rig shot needs a build with the
rig in it.

Drag a key to move it: snapped to the
nearest sung word within 6 pixels (hold Alt to place it freely), clamped so camera keys stay in
order. On release the scene is checked by `readScene`, written to its file (2-space JSON) and
replayed. **Undo** puts back the file as it was before the last write.

Dragging the in or out writes the shots yaml of the open film when the scene stands for one of its
shots (opened from the shot list, or the first shot filmed from it): the in is the shot's `in`, the
out is the next entry's `at`, edited in place so comments and layout stay; Undo puts the file
back. A cut planned by beats, or a scene with no film shot, keeps the change on the page only.

The placement comes from the open film when a shot in it was filmed from this scene, or from
the side panel. Timeline time T plays at song time `songAt + (T - lead - clipIn) / speed`.

## The film view

Plays a film's cut back to back: a hand-cut timeline (`cuts.<cut>.timeline`), or a cut planned by
beats through the plan the edit wrote (`work/<cut>-plan.json`, read only), against the song, from
the top or from a clicked shot. Each shot is tied to its scene through the capture record beside
its clip (`<clip>.json`): first a scene in `--scenes` with the record's scene name, else the
record's file, else the scene inside the record (played, not editable). Cards show as black with
their name. **Wait for loads** (on by default) holds the song at a shot's run-up until its world
has loaded, so the film plays back to back with pauses only for loading. Two games alternate: while one shot plays, the next shot's world loads in the other
and starts its timeline early by its run-up, so its action is where the film shows it at the cut.

## Limits

- Slow motion slows the simulation only: water, clouds and sky keep real time.
- A world takes 10 to 40 s to load (measured on this machine under load, 11 December 2026). With
  Wait for loads off, a shot whose world is not ready at its cut shows a card, then joins late
  (approximately). Shots in the same world reuse the loaded page.
- A cut planned by beats is read only, and only once the edit has written its plan.
- YAML is read by a small reader (lib/yaml-lite.mjs): no anchors or block scalars.
- Two games at once in the film view: keep the quality low.

## Stills without a window

For an agent with no Chrome window to drive: `stills.mjs` starts the server and a headed Chrome,
plays the scene from 0 and saves stills at the timeline times given (default the in, middle and
out), then stops both. Through heavy.sh, as any browser job:

```sh
/Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema-previs/stills.mjs --scene w50/10d-jets-sunny.json \
  --at 3,5.5,8 --film shots-review-wide-3.yaml --dist <filming checkout> --scenes <its tools/scenes/cinema> \
  --week /Users/vtn/dev/Mira-media/weeks/2026-W50 --song <song> --words <words>
```

It prints each still's path. Port 5471 (and 5472) unless `--port` says otherwise.

## Files

- `server.mjs`: serves the page and proxies the game (its room WebSocket too) on one origin, so
  the page drives the game in an iframe through `window.mira`.
- `lib/adapter.mjs`: **the only reader and writer of scene keys.** The camera path format is
  being rewritten (cinema/tools-rig); when it lands, update this file.
- `lib/song.mjs`: sung lines from word timings, and the scene-to-song placement.
- `lib/film.mjs`, `lib/yaml-lite.mjs`: films from an edit description, and the in-place yaml edit.
- `stills.mjs`: stills from the command line.
- `ui/`: the page. `ui/drive.mjs` makes the same calls tools/cinema.mjs makes, on the real-time loop.

`node --test tools/cinema-previs/previs.test.mjs` (also in `npm run test:tools`).
