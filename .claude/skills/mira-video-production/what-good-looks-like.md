# What Good Looks Like: Mira Cinema Benchmarks and Red Lines

Excellence in Mira videos is not abstract. Every rule below comes from real owner reviews across Episode 1 ("Four weeks in"), Episode 2 ("Whale Sharks of Archipelago"), and the Christmas 2026 Vertical Social Reel.

## Gold-Standard Benchmarks

Study these real approved Mira deliverables before composing any new shot or cut.

| Reference | Local Media Location | What Made It Work | Carry Forward |
|---|---|---|---|
| **Episode 1 Cold Open (`18Z11`)** | `$MIRA_MEDIA/weeks/2026-W50/out-final-4k-deliverables/` | Rich golden-hour clouds and blue atmosphere visible from frame 1 (never empty black space), sun kept in frame 9+ s, slow-then-fast throttle push-in timed to the beat, zero-overshoot C2 180-degree roll, smooth barrel-roll exit pulling level across the Space Base. | Give every flight/action shot atmospheric foreground + background depth from frame 1, smooth C2 easing, and deliberate reveal timing. |
| **Episode 1 Closing Card** | `$MIRA_MEDIA/weeks/2026-W50/out-final-4k-deliverables/final-4k-wide-endcard.png` | Crisp white `MIRA` vector wordmark, short warm closing line, `FREE · IN YOUR BROWSER · NO INSTALL · CAPTURED IN-ENGINE`, drifting pastel chain-link `Mira.cc`, and quiet `AF` falcon monogram + `An Aubrey Falconer project` (lowered cleanly on portrait at `y = 0.94`). | Use `tools/cinema-titles` (`origin/fix/589-4k-title-flash`) over serene live world footage on every flagship video. |
| **Episode 2 v2 (`ep2-rough-cut-v2-music.mp4`)** | `$MIRA_MEDIA/weeks/2026-W51/rough/ep2-rough-cut-v2-music.mp4` | Open high-noon social circling around Cyber Leviathan -> tether release -> aerial crane lift peel-out (`s1`), 3 colorful Hovercrafts porpoising across waves (`s2`), immediate shallow kelp dive with 120-deg orbital camera (`s3`), misty deep-blue whale shark silhouette crystallizing (`s4`), live `#1150` curious pod nodding and flicking tail (`s5`), full airborne arched whale shark breach launching the Hovercraft (`s6`), and a whale shark gliding behind Episode 1 closing titles over sunlit `#785` ripples (`s7`). | Social warmth over cramped idling; immediate rich environments; sweeping orbital nature-doc arcs; real in-game animal interactions; poetic live closing backdrop. |
| **Christmas 2026 Vertical Reel** | `$MIRA_MEDIA/social/christmas-2026-reel/mira-christmas-2026-reel-4k-vertical.mp4` | 15.0 s native `2160x3840` 30 fps slow 40-deg orbital campfire with flickering firelight, animated dancing baby Yetis, cozy parents, Rey, and pulsing aurora, topped by crisp RGB screen-blended `G2` Glass-Gold sparkler `Merry Christmas / MIRA.cc` and a custom crackling campfire + celesta stereo bed. | Native vertical framing, 2x jittered AA, slow confident orbital motion, RGB `gbrp` light blending, and bespoke ambient+music sound design. |

## Viral Social Reel Craft (15 to 45 s, 9:16)

1. **The 0 to 2 second rule:** Open on Peak Visual Intrigue, never setup. Start mid-motion: a Hovercraft bursting out of turquoise waves, a snow ridge parting onto a firelit Yeti camp under aurora, or a 15-metre whale shark materializing out of blue mist.
2. **Compose for vertical phones, do not just crop wide:** Keep the primary subject large enough to read effortlessly on a 6-inch screen (usually 20 to 35% closer than a wide 16:9 shot). Keep action clear of the top 11% (status bar), bottom 20% (social captions/buttons), and right 11% (like/share rail).
3. **One clear emotional arc:** Wonder -> Personality/Humor -> Spectacle -> Warm Sign-off. Every cut must escalate visual interest or reveal a new layer of the world.
4. **Cut on motion and sound:** Let splashes, firelight crackles, vehicle surges, or musical downbeats motivate cuts. Prefer crisp cuts or short 0.4 to 0.5 s dissolves; never use cheesy slide or wipe transitions.

## Nature Documentary Craft (60 to 120 s)

1. **Long orbital and crane moves:** Let the camera orbit smoothly 60 to 120 degrees around moving subjects (vehicles gliding through kelp, Yetis around a campfire, a pod circling underwater) or crane majestically upward to reveal geography. Avoid static tripods and jerky chase-cam corrections.
2. **Earned suspense and breathing room:** Build quiet anticipation before the hero reveal (drop percussion, slow the camera, reveal a distant silhouette in fog/mist/snow before cutting close). Leave 2 to 5 s pauses between narrated lines so the viewer can absorb the world and sound design.
3. **Voice and humor:** Warm, unhurried, straight-faced Cousteau/Attenborough delivery paired with dry expedition deadpan and affectionate winks (for example: *"Hovercrafts were never strictly meant to be submarines. Fortunately, nobody told the hovercrafts."*). Never over-explain what the picture already shows.
4. **Real social energy:** When filming multiple vehicles or creatures, give them coherent, natural group choreography (circling, wedge peel-outs, staggered porpoising, curious nods, shared campfires), never cramped single-file queues or nervous back-and-forth micro-oscillations.

## What Must Never Ship (Hard-Won Hall of Shame)

Every item below caused an actual rework in earlier Mira shoots. Reject any take that exhibits even one:

- **Beta version watermarks** (`V26.12.xxxx BETA` in the corner) on any preview cut or master. Always capture cleanly with `?capture=1` and check every tile of the 12-tile storyboard.
- **Flat solid-color closing slates** instead of live, serene in-engine world footage beneath Episode 1-style vector titles.
- **Cramped, awkward idling** (such as vehicles jittering under a bridge or bouncing against walls).
- **Empty-void openings** (pitch-black space with no atmosphere/horizon, or diving into empty featureless blue water with no kelp, reef, creatures, or light shafts).
- **Collision/physics goofs** (Hovercrafts ramming crystal spires, landing gear popping out mid-dive, materialize beams flashing on frame 30, or nose-vertical dive pitches).
- **Frame-by-frame title flashing at 4K** caused by multi-pane browser screenshots (`K > 1` at `>= 2160px`). Always use `origin/fix/589-4k-title-flash` (`K = 1` + iframe 2x rAF) and run a flash check.
- **Neon magenta color tint on screen blends** caused by running `ffmpeg blend=all_mode=screen` in YUV pixel format instead of `format=gbrp`.
- **Accidental night/twilight when noon was intended** because longitude offset was forgotten (`localHour = wrapHour(timeOfDay + 24 * x / 2048)`).
- **High-floating portrait credits** colliding with subjects in 9:16; keep the `AF` monogram and `An Aubrey Falconer project` cleanly anchored low (`y = 0.94`).
- **Banned music styles:** synth-pop, glossy 80s synth anthems, big-room EDM, euphoric trance, or raw sawtooth synths (`LANES.md`).
- **Robotic scratch TTS (`macOS say` or synthetic placeholder voices) over music in first-draft previews:** ruins the emotional impact of great soundtracks. Always deliver first-draft narrated previews with 100% pure unducked music (`-14 LUFS`) and crisp smoked-glass burned-in `.ass` closed captions of the proposed lines until the owner's real Voice Memo arrives.
