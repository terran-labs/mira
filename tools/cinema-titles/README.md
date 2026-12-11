# Titles for Mira's weekly video

The words on screen in each weekly episode: the opening line, a line for each feature, and the
end card written as the end of a letter. No name on screen (the owner, 10 December 2026). Written in the owner's voice (VOICE.md), in the playful
register he chose (COPY.md Set 3, the default in copy/set3.json), planned in PROPOSAL.md.

Titles are made in code from one JSON file of words and beat times. A small page in the game's
own type (Barlow and Barlow Condensed from `public/fonts`) and the Mira wordmark (read from
`src/ui/brand/wordmarkPath.ts`) poses every element as a pure function of time. Chrome takes each
frame as a transparent picture, and ffmpeg lays it over the week's footage or writes it out with
its alpha channel for the edit to lay on. No clock but the frame number is involved, so a frame
renders the same however busy the machine is. No media is kept in git: everything rendered goes
to the media folder (`weeks/<week>/titles/`).

## Setup

    cd tools/cinema-titles && npm install     # playwright-core; Google Chrome and Homebrew ffmpeg on the machine

(In a worktree of this repository the root's `node_modules` is enough.)

## Rendering

    node render.mjs --spec samples/a.json --week <media>/weeks/2026-W50 --out <media>/weeks/2026-W50/titles/A-letter \
      [--system A|B|C] [--size 1280x720] [--fps 30] [--alpha] [--no-video] [--stills 2,6,10] [--at 2,6,10]

- default: `<out>.mp4`, the titles over the spec's background segments, H.264 with faststart.
- `--alpha`: also `<out>-alpha.mov`, the titles alone in ProRes 4444 with alpha, for the edit.
  With `--no-video` and no `background`, this is the overlay and nothing else.
- `--stills`: PNG stills of the composite at those seconds.
- `--at`: render only those moments, each over its background frame (used for 9:16 stills).

## The JSON

```json
{
  "system": "A",
  "width": 3840, "height": 2160, "fps": 60, "duration": 11.25,
  "bpm": 128, "beatOffset": 0,
  "beats": [0.08, 0.7, 1.64],
  "items": [
    { "kind": "opening", "text": "I shipped a lot this week.\nHere are the parts you can drive into.",
      "marker": "Episode 1 · 2 to 9 December 2026", "in": 0, "out": 3.75 },
    { "kind": "label", "text": "Caverns under the hills. Bring headlights.", "index": "01", "in": 3.75, "out": 7.5 },
    { "kind": "label", "feature": "mars", "in": 7.5, "out": 11.25 },
    { "kind": "end", "close": "That is the week. Thanks for playing.",
      "small": "mira.cc · Free in your browser · No install · Captured in-engine", "in": 11.25, "out": 15 }
  ],
  "background": [ { "clip": "masters/w50-01-cold-open-master-20261210-061533-blur16.mov", "in": 1.5, "length": 3.75 } ]
}
```

- `system`: A (Letter), B (Instrument) or C (Signal), below.
- Times are seconds of the finished cut. `beats` are the track's beat times from the edit's music
  analysis (`work/analysis-*-beat_this.json`, offset by the cut's music start); without them,
  `bpm` and `beatOffset` make a regular grid. Put each item's `in` on a downbeat and its `out` on
  a bar line: the systems pace their entrances from the beat.
- `text` takes `\n` for a deliberate line break.
- Words left out come from the chosen copy, `copy/set3.json` (or the file `copy` names): an
  opening without `text`, an end card without `close` or `small`, and a label that names a
  `feature` (caverns, vegetation, ramp-bots, hovercraft, new-vehicles, mars, high-orbit,
  auroras-wildflowers) instead of giving `text`. Check each line against its clip every week:
  a line promises only what its picture shows.
- `background` (optional): segments of the week's masters, played one after another. Leave it
  out to make an overlay only.
- Portrait (9:16): give `width` and `height` the other way round. Every system keeps inside the
  phone safe area (12% clear at the top, 19% at the bottom) and sets type larger.

## The three systems

- **A, Letter.** Sentence case, Barlow. Words come into focus one after another, a half beat
  apart, and leave by going soft. The end card draws the wordmark, then the closing line, then mira.cc.
- **B, Instrument.** The game interface's voice: a condensed kicker types on, a hairline draws, the
  line lights up word by word; the kicker's light breathes on every beat.
- **C, Signal.** For fast electronic music: big condensed capitals cut in on the beat with a short
  punch of scale and light that decays before the next beat; the wordmark draws in half a beat and
  lands on the downbeat.

None of them slides anything across the screen (the owner's rule): motion is opacity, focus,
scale about a word's own centre, light and strokes drawing on. Each has a soft shade behind its
words so they read over snow or cloud; it travels with the overlay.
