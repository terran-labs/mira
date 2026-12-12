# Titles for Mira's weekly video

The words on screen in each weekly episode, made from one JSON file per episode. The owner's
choices (10 and 11 December 2026): the most playful copy (COPY.md Set 3, the default in
`copy/set3.json`), his name only in the closing card's credit, the opening line and feature lines in style C (Signal:
condensed capitals that cut in on the beat with a short punch of scale and light), and the
closing card in style A (Letter: the wordmark fades in and the words come into focus). Nothing
slides. The voice is in VOICE.md; the plan is PROPOSAL.md.

## The command

    node episode.mjs --episode <media>/weeks/2026-W50/titles/episode.json
      [--media <media folder>]     default $MIRA_MEDIA, else ~/dev/Mira-media
      [--out <dir>]                default <week>/titles/final
      [--formats 16x9,9x16]
      [--preview-only] [--no-preview] [--range 12,16]

It writes, for each format, into the out folder:

- `<name>-16x9-alpha.mov` (3840x2160) and `<name>-9x16-alpha.mov` (2160x3840): ProRes 4444 with
  alpha, 60 fps (or the episode's `fps`), the titles alone, covering the whole cut from 0 to its
  `duration`. Frames with nothing on screen are empty.
- `<name>-16x9-preview.mp4` (1280x720) and `<name>-9x16-preview.mp4` (720x1280): the titles over the
  episode's preview footage, H.264 with faststart, for a quick look.

Setup: `npm install` here (playwright-core), with Google Chrome and Homebrew ffmpeg on the machine.
In a worktree of this repository the root's `node_modules` is enough. Run it as one heavy job.

## Segments: the fast route

Built on 11 December 2026, when a full overlay took the best part of an hour. For titling a cut:

    node episode.mjs --episode <week>/titles/<name>/episode.json --segments --size 1920x1080
      [--out <dir>]              default <week>/titles/final
      [--jobs 4] [--tiles 8]     browsers at once; frames per screenshot
      [--codec prores|qtrle]     ProRes 4444 with alpha (default) or QuickTime Animation
      [--force]                  render even where a segment is on disk
    node apply.mjs --base cut.mp4 --manifest <out>/<name>-1920x1080-titles.json --out titled.mp4
      [--crf 16] [--preset medium] [--range 100,111] [--print]

`--size` is the cut's own size (1920x1080, 1080x1920, 3840x2160, 2160x3840; any size lays out the
same, a frame at least as wide as tall taking the 16:9 placements). Without it, each of
`--formats` is rendered at its delivery size.

It writes `<out>/<name>-<W>x<H>-titles.json` and, in `<out>/segments/`, the parts it lists. A
**segment** is one stretch of the cut with titles on screen (the opening, each sung or feature
line, the closing card); nothing is made for the stretches between. Each segment is cut into
**parts**, cropped to where its titles sit: a clip with alpha where the picture changes, and a
still (a PNG, `still: true`) where it holds. The closing card has two layers, because its domain's
colours never stop drifting: `base`, everything else, which is one still once the card has
settled, and `live`, the domain's small strip over it. Each part in the manifest has `file`
(relative to the manifest), `start` and `duration` in seconds of the cut, `frames`, `x`, `y`,
`width`, `height` in pixels of the manifest's size, `layer`, and its segment's `hash`. Lay the
parts in the manifest's order; `apply.mjs` does, with ffmpeg, onto any finished picture (a base of
another size takes them scaled), and `--print` shows its command for anyone mirroring it.

**The cache**: a segment's `hash` is its key: its words, their times from the segment's start,
placement, style, logo, the size and rate, and the renderer's version (a hash of the page's
script and style, the renderer's own files, the fonts and the wordmark). A segment whose record
(`segments/<stem>.json`) and parts are on disk is not rendered again, so changing only the closing
card renders only the closing card, and a line that only moves in the cut is not rendered at all.
Old parts are never deleted; clear `segments/` when it grows.

Measured on this machine on 11 December 2026, 1920x1080 at 30 fps, at load 95 to 150: the 111 s
episode `review-a3` (23 segments, 3008 frames on screen) in 83 to 160 s; its closing card alone in
29 to 35 s; nothing changed, 2 s. The frame-by-frame overlay below spends about 1.4 s a frame at
that size on its screenshot alone. The pixels are the overlay's (the same page, and Chrome's quick
PNG was byte for byte Playwright's on a test frame); the look was checked against the 4K overlay
scaled down at three moments.

## Lining overlays up with a cut

Every time in the JSON is a time in the finished cut, from its first frame. Lay each overlay over
its delivery at 0, with no offset, the same length as the cut: in ffmpeg,
`[cut][overlay]overlay=format=auto`. If the cut changes length or its music moves, render the
overlays again; the beat grid comes from the same analysis the edit uses, so titles land on the
same downbeats as the cuts.

## The episode JSON

```json
{
  "name": "w50-long",
  "week": "weeks/2026-W50",
  "mode": "sung",
  "duration": 66.4,
  "fps": 60,
  "music": { "analysis": "work/analysis-1df9db8fbf-beat_this.json", "musicIn": 8.04 },
  "opening": { "in": { "bar": 7 }, "out": { "bar": 9 }, "anchor": "top",
               "avoid": { "16x9": [0.18, 0.42, 0.36, 0.26], "9x16": [0.0, 0.42, 0.62, 0.22] } },
  "lines": [
    { "feature": "caverns", "in": { "bar": 9 }, "out": { "bar": 11 }, "anchor": "bottom-left",
      "avoid": { "16x9": [0.33, 0.55, 0.34, 0.42], "9x16": [0.2, 0.5, 0.6, 0.38] } }
  ],
  "lyrics": { "text": "music/candidates-lyrics/r2-reference-set1.lyrics.txt",
              "timings": "music/archive/20261211-004941-elevenlabs-65a49d73/response.json",
              "offset": 0,
              "place": { "default": { "anchor": "bottom-left" },
                         "drift": { "anchor": "top-left", "avoid": { "16x9": [0.33, 0.55, 0.34, 0.42] } } } },
  "end": { "in": { "bar": 28 } },
  "preview": { "16x9": [ { "clip": "drafts/...mp4", "in": 0, "length": 4.29 } ], "9x16": [ ] }
}
```

- **Paths** are relative to the week folder (`week`, under the media folder).
- **Times** are seconds of the cut, or `{ "bar": n }` (the n-th downbeat of the cut, from 0), or
  `{ "beat": n }`, each with an optional `"plus"` in seconds. Put an item's `in` and `out` on bars.
- **music**: the editor's music analysis (`work/analysis-*-beat_this.json`: `beats` and
  `downbeats` in track seconds) and `musicIn`, where the cut starts in the track (the plan's
  `musicIn`). Without an analysis, `"beats"` and `"downbeats"` lists, or a steady `"bpm"`,
  `"beatsPerBar"` and `"offset"`.
- **opening**: words default to the chosen copy's opening; `marker` defaults to the episode marker
  in `copy/set3.json` (change it each week: it counts weeks since 14 November 2026, "Four weeks
  in", "Five weeks in"). `text` takes `\n` for a deliberate break, or ` | ` marks for the only
  places it may break when it needs more than one row ("This week I built caverns, | a submarine |
  and Mars."); the words between marks stay on one row.
  `sentence: false` leaves the sentence off for this episode (the copy keeps it): the wordmark and
  the marker alone. The wordmark is large (18% of a 16:9 frame's width, 20% without the sentence)
  and arrives over about a second by focus, a slight settle of scale and a band of light that
  crosses it past the star; nothing slides (the owner, 11 December 2026).
- **lines** (title mode): a feature line each, by `feature` (caverns, vegetation, ramp-bots,
  hovercraft, new-vehicles, mars, high-orbit, auroras-wildflowers) or by `text`. A line promises
  only what its clip shows: check every week.
- **end**: the closing card, as the owner revised it on 11 December 2026: the wordmark, "That is the
  week. Thanks for playing.", directly beneath it the small line "Free · In your browser · No
  install · Captured in-engine", then the domain, "Mira.cc", with a small globe so it reads as an
  address. The copy's `small` holds the domain first and then the small line. It lasts to the end
  of the cut. It is centred unless `anchor` says otherwise, and takes `avoid` like a line: on a
  closing clip whose subject sits in the middle or lower middle, give its rectangle and the card
  moves clear, trying above and below the subject before any corner (placed once, so nothing moves
  on screen).
  **Raise**: a centred card sits above the middle, in the sky and clear of a horizon: up by
  `end.raise` heights of its wordmark, 1 by default, `0` for dead centre, per format
  (`{ "16x9": 1, "9x16": 0.5 }`) or one number for both. It never leaves the safe area.
  **Band**: `end.band: [top, bottom]`, as shares of the frame's height, centres the card in that
  band instead: give the sky of the closing shot, from the top of the frame to its horizon
  (`[0, 0.74]` where the meadow line is 74% of the way down), since every shot puts its horizon
  somewhere else. Per format (`{ "16x9": [0, 0.74] }`) or one for both; `raise` applies only without it.
  **Credits' place**: `end.credits: { "y": 0.89, "layout": "left" }` moves the mark and the credit:
  `y` is the height of their foot as a share of the frame's (it may be below the safe area, on the
  grass under a horizon), `layout` is `corners`, `left`, `right` (both at one side, where a subject
  fills the other corner), `stacked`, or `centre` (the mark and the credit on one small centred line,
  part of the card's stack: the owner's choice for 9:16 on 11 December 2026, "Into the stack, clear of
  controls", at `y` 0.64, just above the platforms' bottom-controls line at 0.65). Band and credits are both set per format when the wide and
  tall crops of a shot differ, as they do: `"band": { "16x9": [0, 0.74], "9x16": [0, 0.84] }`,
  `"credits": { "9x16": { "y": 0.89 } }`.
  **Domain**: `end.domainStyle` dresses the domain. All take their colours from the lobby's planet
  card (`src/ui/galaxy/planet-tooltip.css`) and the planets' swatches (`src/world/planetRecipes.ts`),
  and the colours drift slowly: `pastel` (the owner's choice, 11 December 2026, and the default: no
  pill, the lettering in a pale run of the colours), `underline` (no pill, a thin spectral line
  beneath), `globe` (no pill, only the icon coloured), `glass-glow` and `glass-hairline` (smoked
  glass pills, which he rejected), `rainbow` (the first version, a pill filled with the whole run,
  which he found too much).
  **Icon**: `end.domainIcon` is the mark that says the domain is an address, drawn as paths in
  `page/episode.js`, one capital tall on the baseline with strokes about as heavy as the
  lettering's stems: `link` (a chain link, the owner's choice and the default), `globe`,
  `external` (an arrow leaving a rounded square), `arrow` (a plain up-right arrow after the name),
  `cursor` (a mouse pointer after the name), `window` (a browser window), `none`.
  `end.domainIconInk` is `white` or `pastel` (one run of colour through the icon and the lettering,
  whichever comes first starting it); the link and the two that follow the name are pastel unless
  it says otherwise, the rest white.
  **Shadow**: every element of the card's centre carries one shadow, `CARD_SHADOW` in
  `page/episode.js`, scaled to the element's size; nothing there sets another. The mark and the
  credit at the foot carry none (the owner, 11 December 2026).
  **Credits**: the owner's falcon with the AF letters lower left and "An Aubrey Falconer project"
  (`copy.credit`) lower right, quiet, on one baseline at the foot of the safe area, fading in after
  the centre has settled, both in one gray (`--credit-ink` in `page/episode.css`): the mark is
  painted in it through the owner's file as a mask, so its shapes are his and its colour is the
  credit's. The logo is read from the media folder's `brand/cutline-vantage-closer-snow.svg` (where
  it came from is in `brand/SOURCE.txt`; it is never committed here); `end.logo` names another SVG
  there, or `false`. If the file is absent the command warns and the card goes without it.
  `end.credit: false` drops the words. If the two will not fit on one row, or would touch the
  centre, they stack centred; the command prints which.
- **No lone words**: no row of the opening, a feature line or a sung line holds one word by itself.
  After sizing, the renderer reads where each word landed; if a row is orphaned, it narrows the line
  so the rows rebalance, and only if that fails sets the type a little smaller (to 82%). The opening
  keeps to three rows, lines to two. The closing card's small line breaks only at its dots, and no row ends on one.
  `node --test lib/layout.test.mjs` (needs Chrome) checks every opening of the three copy sets and
  every feature line at 3840x2160, 1280x720, 960x540 and their 9:16 counterparts.
- **Size**: each feature or sung line sets at the largest size that keeps it on two rows, so a short
  line fills more of the frame, up to 1.6 times its base size in 9:16 and 1.2 times in 16:9; a long
  line sets smaller, down to three quarters.
- **Placement**: `anchor` is one of top-left, top, top-right, left, center, right, bottom-left,
  bottom, bottom-right, inside the safe area (6% at 16:9; at 9:16 clear of the top 210 px, bottom
  fifth and right 120 px of 1080x1920, where a phone's own buttons and captions sit). `avoid` is a rectangle
  `[x, y, width, height]` as a share of the frame (0 to 1) that the words must keep off, per
  format or one for both: take it from the clip manifest's subject position, or around the 9:16
  crop centre. If the asked anchor covers it, the words go to the first anchor that keeps clear
  (or the one that covers least). Placement is decided once per line, so nothing moves on screen.

## The two modes

**Title mode** (`"mode": "titles"`): the opening, a feature line for each clip, the closing card.
Each word cuts in on a half beat (quarter beats when a long line would not fit), with a punch.

**Sung mode** (`"mode": "sung"`), for episodes whose song sings the lines: no feature lines (they
would repeat the song). The sung lines appear as kinetic captions in style C: one line at a time,
each word arriving as it is sung, never more than two rows (a long line is set smaller to fit),
placed off the subject, readable with the sound off. The punchline's key word, the last word of
each couplet's second line, lands larger and holds its light for a beat; mark a different word in
the lyrics file with `*asterisks*`.

- `lyrics.text`: the editor's lyrics file. `[name] A to B s` opens a section; the lines under it,
  up to a blank line or a `facts:` note, are sung there. `lyrics.sections` limits it to named
  sections; `lyrics.offset` moves song seconds onto the cut (cut time = song time + offset).
- `lyrics.timings`: the word timings the music service returns: Eleven Music's `response.json` in
  the song's archive folder (`metadata.words_timestamps`) works as it is. Also read:
  `{ "words": [...] }` or a list, each word with `text` or `word` and its start
  and end in seconds (`start`, `end`) or milliseconds (`start_ms`, `end_ms`). Words are matched to
  the lyric lines in order; a few missing words on either side are filled between neighbours.
- **Missing or partial timings**: a line with fewer than 60% of its words matched (or no file)
  falls back to line-level timing: the section's lines share its length from its start, words on
  the half beat. The command prints how many lines had timings.
- `lyrics.place`: per section name (or `default`), an `anchor` and `avoid` as above.
- A sung line is shown without an ellipsis: the lyrics may write a held pause as "all... slow",
  which the singer needs and the caption does not.
- In 9:16 a sung line of more than `lyrics.splitOver` words (default 7) is shown in two halves, one
  after the other, split after a comma within two words of its middle or else at the middle, so each
  half sets larger in the narrow frame. 16:9 keeps whole lines.

The opening and the closing card are the same in both modes.

## Checks

`node --test lib/segments.test.mjs` checks that segments cover only what is on screen, that a
segment's key changes with its own picture and nothing else, and that a held picture is one still.

`node --test lib/timeline.test.mjs` checks the beat grid, the lyric alignment and its fallback, one
sung line at a time, that the copy's break marks hold, and that a name appears only in the
closing card's credit.
