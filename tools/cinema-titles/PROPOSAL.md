# Making the titles excellent, for 52 episodes

**What changes.** The words become yours: first person, a note from you to the people who play, in the playful register you chose.
They sit over the footage, never on black, in the game's own type with the Mira wordmark.

**Chosen (11 December 2026):** style C, Signal, for the opening and the feature or sung lines,
and style A's quieter Letter treatment for the closing card. Built as `episode.mjs` (README.md).

**The tool.** Titles in code beside the capture tool: a small web page in the game's fonts, played
frame by frame in Chrome, saved as a transparent overlay, driven by one JSON file of words and
beat times per episode. The samples are made this way. The alternatives:

- **DaVinci Resolve and Fusion**: the best compositing, free, but every title is hand work each
  week and nothing ties it to the game's fonts or the music analysis. Good for a special episode.
- **Final Cut and Motion**: good templates, also by hand each week.
- **Remotion**: my approach plus a timeline preview, in React. Free for individuals and small
  companies; check its licence. Adopt it if you want an editor; the designs carry over.
- **Motion Canvas**: code-first, with an editor and an audio waveform for timing; open source,
  younger. A fair alternative to Remotion.
- **Blender**: real lit 3D lettering. Slow to render and to iterate. The right tool for lettering
  in the world, not for 52 weeks of feature lines.

**Your name: none on screen.** You chose on 10 December 2026: no signature and no typed name.
The first person voice carries it alone, so the signing page is out of scope.

**Words in the world.** The strongest version puts a feature's name into the scene: lettering on
the ridge as the jets pass, lit by the sun, hidden by a passing vehicle. The capture tool knows the camera on every frame. The engine would need a filming-only way to place lit lettering
(loaded only when filming), scene file entries for it, and art review. About two days of work;
I would use it for one line per episode, not every line.

**Music.** The edit already finds each track's beats and bar lines. Lines appear on a downbeat and
leave on a bar line, and the light across the letters pulses on the beat. Nothing slides: motion is
brightness, focus, letter spacing and strokes drawing on.

**Constant across the series**: the opening pattern, the episode marker, the end card as the end
of a letter with the wordmark, mira.cc and "free in your browser", with the owner's credit and falcon quiet
in its lower corners and his name nowhere else (his choice, 10 December 2026), type sizes and positions in
16:9 and 9:16, and the voice. Weekly: the feature lines, perhaps an accent colour from the footage.

**Costs and risks.** The chosen sample as the series renderer, with 9:16 and 4K alpha export:
about a day. Lettering in the world: two days plus review. Small type over busy footage needs a
soft shadow, checked at phone size. You approve each week's lines: a minute a week.
