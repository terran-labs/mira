# Mira weekly edit

Turns a week's captured clips and one music track into two finished videos with the same look every
week: a 15 second 9:16 teaser (1080x1920 and 2160x3840) and a two to three minute 16:9 piece
(3840x2160 at 60 fps). Scripted and unattended: one command from the edit description to the exports
and a QC report. Issue #535, branch 3.

This folder has its own `package.json`, so the game's dependencies and bundle do not change. Nothing
rendered goes into the repository: clips, music, working files and exports all live under
`MIRA_CINEMA_DIR`, by default `Mira-media/` beside the main checkout (`/Users/vtn/dev/Mira-media`), else
the main checkout's `captures/weekly/`; a worktree finds the main checkout from git's common directory.

## Setup, once

```sh
cd tools/cinema-edit
npm run setup        # npm packages here, plus a Python 3.13 venv in .venv (librosa, Beat This!, torch)
```

Needs ffmpeg at `/opt/homebrew/bin/ffmpeg` (or `MIRA_FFMPEG`) and, for the `mira` music source, the
game's own `node_modules` at the repository root and Google Chrome. The first beat analysis downloads
the Beat This! checkpoint (about 78 MB) into `.cache/torch`.

## Each week

1. **Clips.** The capture tool writes ProRes 422 HQ clips (3840x2160 or 2160x3840, BT.709 limited
   range). Put them in `weeks/<ISO week>/clips/` or point the shot list at them.
2. **Music.** Pick a source in `shots.yaml`:
   - `file`: drop a WAV or MP3 into `weeks/<week>/music/` (a hand-made track arrives this way).
   - `mira`: the game's own score, rendered offline from `src/audio/score` (the placeholder and the
     raw sawtooth option).
   - `elevenlabs`: an instrumental from Eleven Music, generated from `music/brief.json`
     (`{ "template": "upbeat-edm.v1", ...overrides }`). Templates per lane are in `briefs/`, and the
     owner's verdicts on every lane tried so far are in `briefs/LANES.md`: start there (the home sound
     is dreamy indie-electronic and moody alternative electronic; synth-pop is out for good). Describe styles by their traits; never name an artist, song or label (the service's music
     terms forbid it). The key is read at run time from the macOS Keychain
     (`security add-generic-password -s mira-elevenlabs -a mira -w`) or `ELEVENLABS_API_KEY`, and is
     never printed or stored. `--music-dry-run` writes the exact request to `music/` without sending it.
3. **Edit description.** Write `weeks/<week>/shots.yaml` (see below), and optionally `titles.json`.
4. **Run.** On the shared machine, as one heavy job:
   ```sh
   MIRA_HEAVY_TIMEOUT_S=5400 /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema-edit/bin/week.mjs 2026-W50
   ```
   Add `--draft` first for a quarter-size, 30 fps pass in minutes; `--plan-only` to see the cuts.
5. **Check.** Watch `out/*-review-*.mp4`, read `out/qc.json` (the run fails if any preset is out of
   spec), and look at `out/look-v<N>-<hash>-contact.png` to compare the look with earlier weeks.

## The week folder

```
$MIRA_CINEMA_DIR/
  look/                          generated LUTs (mira-look-v1.cube) and reference stills per look version
  look/reference/*.png           optional: your own reference frames, added to every contact sheet
  weeks/2026-W50/
    shots.yaml                   the edit description (or shots.json)
    titles.json                  optional copy: { "weekLabel", "dateText", "endLine", "url" }
    clips/                       the week's clips
    music/                       dropped tracks, brief.json, track.wav (the prepared track)
    music/archive/<date>-<source>-<hash>/   per track: original audio, track.wav, stems, brief,
                                 request, response metadata and date, kept for an album later
    work/                        plans, analysis, title PNGs, intermediates (safe to delete)
    out/                         exports, archive/ masters without titles, qc.json
```

## The edit description

```yaml
version: 1
music: { source: mira, mira: { scene: "Flat out", seed: 50, seconds: 170 }, tracker: beat_this }
gameAudio: { enabled: true, gainDb: -12, duck: 0.6 }     # duck 0..1: how far the music dips under game sound
look: { version: 1 }                                      # per-stage overrides: { grain: { strength: 0.2 } }
shots:
  - id: dive
    clip: clips/dive.mov
    in: 0.5            # seconds into the clip (out: optional)
    speed: 0.5         # slow motion; interpolate: blend for frame blending instead of repeats
    transition: cut    # into this shot: cut, dissolve or dip (to black). No slides.
    crop: 0.5          # 9:16 crop centre across the 16:9 frame, 0 left to 1 right; [0.3, 0.6] pans
    vertical: clips/dive-vertical.mov   # a native 9:16 capture, used by the teaser instead of a crop
    chapter: Into the deep             # two to four words, long cut only
    lower: Lagoon dive                 # lower third; lowerSub adds a second line
    note: free text for the editor
cuts:
  long:   { duration: 150, shots: [dive, jet, ...] }     # also: endCard, coldOpen, titleSeconds, minShot
  teaser: { duration: 15, shots: [jet, { id: dive, crop: 0.6 }] }   # also: hitAt (default 5.5 s)
```

## Cutting by hand on the music

When beat snapping is not what you want (a score whose tempo drifts, or a cut that must land a
particular image on a particular hit), give a cut a `timeline` instead of `shots`. Each entry starts at
a music time (`at`, seconds into the track) or right after the one before; `in` is the source time
shown at the cut. Week 50 (`$MIRA_CINEMA_DIR/weeks/2026-W50/shots.yaml`) is the worked example.

```yaml
cuts:
  long:
    musicIn: 236.80          # the music time where the cut starts
    until: 300.50            # where it ends
    musicFadeIn: 2.5
    musicFadeOut: 2.0
    posterAt: 40.86          # timeline seconds of the poster frame
    copy: { weekLabel: "This week in Mira", dateText: "Week 50 · 2 to 9 December 2026", endLine: "...", endSmall: "..." }
    timeline:
      - { shot: cold-open, in: 1.5, at: 236.80 }
      - { card: opening, at: 243.80 }                                   # title on black
      - { shot: cave, in: 0.4, at: 247.15, transition: dip, chapter: "New ground", lower: "Hillside caves" }
      - { card: chapter, text: "Make a splash", at: 264.25, transition: dip }   # chapter on a black hold
      - { card: end, at: 294.00, transition: dip }
  teaser:
    texts: [{ text: "New this week in Mira", start: 1.0, end: 9.0 }]    # burned-in line
    timeline:
      - { card: end, at: 287.66, background: { clip: masters/....mov, at: 0.5, blur: 0.015, dim: 0.5 } }
```

Shots may carry a grade trim applied before the look, to match cuts within a chapter:
`trim: { exposure: -0.35, warmth: -0.025, tint: 0, saturation: 1.1 }`. The plan refuses a timeline
whose transitions need footage a clip does not have. The `mira` music source writes
`<track>.wav.arc.json` beside the render: the score's section (theme, still, build, climb, release,
afterglow) for every second, to find the rise, the peak and a resolved ending.

## What it does, in order

1. **Music** to `music/track.wav` (48 kHz, 24-bit) and its archive.
2. **Beat analysis** (`py/beats.py`): Beat This! (CPJKU, ISMIR 2024) for beats and downbeats, librosa
   for sections, per-beat energy and hits (downbeats where the next bar jumps in loudness). Set
   `music.tracker: librosa` to skip torch; it is also the fallback.
3. **Plan** (`lib/plan.mjs`): the long cut starts on a downbeat and ends on the downbeat nearest its
   length; the teaser is placed so the track's biggest hit lands `hitAt` seconds in. The opening title
   lands on the biggest hit (after a cold open, in the first 40% of the long cut) with a cut forced on
   it. Each shot asks for its share of the time left, longer in quiet passages and shorter as the
   energy builds, and snaps to the nearest downbeat its footage can reach. `work/<cut>-plan.json`.
4. **Conform and grade** (`lib/render.mjs`, `lib/look.mjs`): each segment is cut, speed changed,
   reframed (16:9 to 9:16 by a crop centre, or the native vertical clip), graded and written as ProRes
   422 HQ; then joined with cuts, dissolves and dips. ProRes is intra-frame, so shot bodies are
   joined by stream copy and only each transition's overlap is re-encoded; the joined frame count is
   checked against the plan. Unchanged segments are reused, so a stopped run resumes.
5. **The look** (`presets/look.v1.json`): a generated 33-point `.cube` LUT applied with tetrahedral
   interpolation (contrast about a pivot, soft highlight roll-off, a little split toning, warmth and
   saturation), warm halation, wide bloom and a subtle vignette, each with a strength (0 is off). The
   game already tone maps with AgX and adds its own vignette and grain, so it starts nearly neutral.
   Grain is added per delivery after scaling. Fixed reference stills (ramps, colour swatches, a
   highlight test, plus anything in `look/reference/`) are rendered through the look every run.
   To change the look, copy it to `look.v2.json`, change it, and set `look: { version: 2 }`.
6. **Mix** (`lib/audio.mjs`): the music window with a fade over the end card, game sound with the
   music ducked under it, two-pass loudness to -14 LUFS integrated and a -1.5 dBTP ceiling at 48 kHz.
7. **Archive master**: `out/archive/<cut>-master-notitles-*.mov`, ProRes 422 HQ, graded, final mix,
   no titles or grain, for re-cutting a year-end film.
8. **Titles** (`lib/titles.mjs`): the opening card (wordmark, week number, date range), chapter cards,
   lower thirds and the end card with `mira.cc`, drawn as SVG from the game's wordmark path
   (`src/ui/brand/wordmarkPath.ts`), Barlow and Barlow Condensed (`public/fonts`, SIL OFL) and the
   interface's ink, rendered to transparent PNGs at each delivery's size and faded in and out by
   ffmpeg. Each card is measured and kept inside the 9:16 safe area (clear of the top 210 px, bottom
   320 px and right 120 px at 1080x1920) and a 6% margin at 16:9.
9. **Exports** (`presets/export.json`): YouTube 3840x2160p60 HEVC 10-bit at 60 Mbps, vertical
   1080x1920p60 H.264 and 2160x3840p60 HEVC, review proxies, poster frames. All tagged BT.709.
10. **QC** (`out/qc.json`): per output, resolution, frame rate, duration, BT.709 tags, sample rate,
    integrated loudness, true peak, and black or silent stretches outside the planned fade in and end
    card. Any miss fails the run with a non-zero exit.

## Songs with vocals: checks and edits

A sung track is checked by measurement, never by description of how it sounds.

- **Word timings.** Eleven Music returns word timings on `/v1/music/detailed`; `py/lyrics_align.py`
  matches them to the lyric sheet and reports the match rate, words listed but not sung (no
  duration), and the gap at every join (sections at least 0.5 s apart, no overlaps).
- **Editing one line of a take.** `bin/inpaint.mjs` uploads a take once and sends a plan that keeps
  time ranges of it and generates new chunks only where the spec says. The service re-renders the
  kept audio (it sounds the same: log-mel correlation 0.93 to 0.97 against the take, against 0.45
  to 0.57 for a different take), so the deliverable is made with `py/splice.py`: the take
  everywhere, the edited span spliced in with 30 ms crossfades, and an identity check on both sides.
  `py/inpaint_check.py` and `py/kept_similarity.py` measure kept spans and seams.
- **Pitch.** `py/sep.py` separates the vocal (Demucs), and `py/pitch.py` tracks each word's pitch
  with pYIN in semitones, against the word before. Pitch on the full mix is unreliable. pYIN can
  slip an octave, so confirm a surprising reading with the vocal stem's spectrum.
- **Setup for separation (optional).** After the main setup:
  `tools/cinema-edit/.venv/bin/python -m pip install -r tools/cinema-edit/requirements-separation.txt`
  (Demucs 4.0.1; its model is fetched once into `.cache`). The local pitch edit also needs
  `brew install rubberband` (formant-preserving shift, `rubberband -3 -F --pitchmap`).

## Choices

- **Titles: SVG rendered by resvg, laid over by ffmpeg.** This machine's ffmpeg (Homebrew 9.0.2) is
  built without libass, drawtext and subtitles, and installing another ffmpeg system-wide is out of
  bounds, so "ffmpeg with libass" is not available. Remotion was weighed: it is free for individuals
  and companies of up to three people (its licence, `remotion.dev/docs/license`), but brings React, a
  bundler and its own Chromium for what are four still cards with fades. SVG from code keeps the cards
  exact to the brand, renders in milliseconds, and needs nothing but npm packages in this folder. If
  animated motion graphics are wanted later, Remotion is the step up.
- **Beat tracking: Beat This! with librosa.** Both install today on Python 3.13 (numba has no 3.15
  wheel yet). Beat This! tracks beats and downbeats on real music far better than librosa's
  dynamic-programming tracker, which has no downbeats at all. librosa supplies sections and energy and
  is the fallback.
- **Mira's score as placeholder.** It glides between 60 and 100 BPM by design, so no tracker finds a
  rigid grid in it. A steady track (any EDM brief, most dropped tracks) gives cleaner cuts.

## Subjects: automatic portrait crops and caption places

A take captured with `"matte": true` (cinema/tools-lens, #619) writes `<name>-boxes.json` beside it: every
subject's box per frame, in the master and in each recorded crop. `lib/subjects.mjs` uses them:

- **Automatic portrait crop.** In 9:16 and 4:5, a shot with no `crop` in the edit (or `crop: auto`) whose
  clip has boxes follows its main subject (the one on screen in the most frames): the crop centre aims at
  the subject plus a lead along its motion, eased with a zero-lag Gaussian, holds still through small
  drift, always keeps the subject's box inside with a margin where it fits, and never pans faster than
  0.2 of the source width per second. Without boxes it falls back to the recorded 9:16 rectangle as
  before; a `crop` the edit gives always wins. The track is part of each segment's cache key.
- **Caption places.** `node bin/subjects.mjs place <week> --episode <ep.json> --wide <shots.yaml> --tall
  <shots-v.yaml>` finds, for each sung line and shape, centred bottom or else centred top (captions
  are always centred, the owner, 11 December 2026), whichever caption stays clear of every subject,
  grown by `--margin` (0.02), for the line's whole span, inside the title renderer's safe area (9:16
  keeps out of the phone's bottom fifth). It writes no `avoid`, since the renderer answers one by moving
  a caption to a corner. It writes `<ep>-auto.json` with the lyrics split one
  section per line (`aurora~1`, ... keeping the renderer's stress on each second line) and a place for
  each line. A centred place the episode already gives for the section or the line wins, shape by
  shape; a corner is dropped. Where neither centred place is clear it prints FRAMING FAULT and exits 1:
  the shot is reframed rather than a caption put on a subject or in a corner.
- **Check.** `node bin/subjects.mjs check <week> --wide <shots.yaml> --manifest <...-1920x1080-titles.json>
  [--tall <shots-v.yaml> --tall-manifest <...-1080x1920-titles.json>]` measures each caption's lettering
  from the titles overlay (opaque pixels of its last frame) and prints, per shot and shape, whether every
  caption stays clear of every subject for its whole span and is centred; exit 1 when one is not. With `--episode`
  instead of a manifest it uses the placement and the size estimate `place` uses. Seconds, no render.
- `node bin/subjects.mjs track <clip> --shape 9x16` prints a clip's automatic crop track.

A worked demo on the #619 matte take: `weeks/2026-W50/work/tools-demos/subjects-demo/`.

## Render time

Measured 9 December 2026 on the shared Apple M2 Max (64 GB) under heavy load from other jobs (load
average 50 to 120), for the placeholder week: a 130.8 s long cut of 25 segments and a 15 s teaser.

| Stage, long cut at 3840x2160p60 | Time |
|---|---|
| 25 graded segments, three at a time | about 44 min |
| Join, old single filter graph (now replaced) | about 42 min |

Week 50, 10 December 2026, same machine at load 15 to 48: the 63.7 s long cut rendered in 1127 s
(segments 798 s, join by copy 47 s, exports 195 s) and the 15 s teaser in 258 s; 1389 s in all.
| YouTube HEVC 60 Mbps encode with grain and titles | 570 s |
| Review proxy | 268 s |

The join that replaced the single graph copies shot bodies: on the quarter-size draft it took 12.5 s
for the long cut. On an idle machine expect every stage to be several times faster. Disk: about
1.7 Gb/s of ProRes 422 HQ at 4K60, so the 130.8 s archive master is 25 GB, and the segments take as
much again until a good run deletes them.

## Tests

`node --test tools/cinema-edit/cinema-edit.test.mjs` (part of the root `npm run test:tools`): the plan
tiles the timeline frame-exactly, the title lands on the hit, edit errors are all listed, every
Eleven Music request stays inside the documented limits and is instrumental, private text is refused
before sending, multipart replies decode byte for byte, the automatic portrait crop holds a crossing
subject without jitter or a pan faster than its limit, a crop the edit gives wins, the crop track ffmpeg
evaluates matches the planned one, caption bands stay clear of subjects or report a fault, and sung lines
split one per section keep their stress.
