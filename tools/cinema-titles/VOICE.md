# Voice for on-screen text in the weekly videos

The weekly video is the owner's note to the people who play Mira: what he made this week and is
sharing with them. Every line on screen is him, speaking in the first person singular, directly
to the viewer. This page describes that voice from his own published writing. Lines here that
are not quoted are proposals for his approval, never words put in his mouth.

## His choices, 10 December 2026

- **The most playful register** (COPY.md Set 3). Write every future week that way: still dry,
  still true, with the joke in the plain fact ("The hovercraft is also a submarine.", "Bots jump
  the ramps in pairs, which is as good as it sounds.").
- **No name in the titles.** No signature and no typed name in the opening, the feature lines or
  the sung captions. The first person voice carries it alone. (For the closing card this was
  replaced the same day; see below.)

## His choices, 10 December 2026 (later)

- **A credit on the closing card only.** "An Aubrey Falconer project" in small letters, lower
  right, and his falcon silhouette (his own file from his site, kept in the media folder's
  `brand/`), lower left: quiet, on one baseline, after the centre has settled. This replaces "no
  name on screen" for the closing card and nowhere else.
- **A concrete, deadpan opening that names what was built**, over a line about shipping. His
  choice for this episode: "This week I built caverns, a submarine and Mars." He called the
  earlier "I shipped a lot this week. Here are the parts you can drive into." super weak. Each
  week, name two or three things that were built, flatly, in one sentence.
- **Markers count weeks since 14 November 2026**, the day the series counts from: "Four weeks
  in" for the week to 9 December 2026, then "Five weeks in". Words, not digits, and no dates.

## Sources

- terranlabs.com (home page and /freed/manifesto, read 10 December 2026)
- release-notes/README.md, "Writing for players" (his direction of 8 December 2026)
- release-notes/days/2026-12-02.md to 2026-12-09.md
- In-game copy: src/ui/welcome/welcome.ts (Welcome and About), src/ui/Shell.ts (lobby)

## What he sounds like

**Short, declarative, often fragments.** Most sentences run three to eight words; a list of them
lands like footsteps.
> "Explore, with your friends." (terranlabs.com)
> "Not a waitlist. Not a tier. If you have a device, you have a seat." (terranlabs.com)
> "Fork it. Audit it. Share it." (terranlabs.com)

**Dry, understated humour, aimed at the situation, never at a person.**
> "The machine is working perfectly. It's just not working for you." (Freed manifesto)
> "Read the script first if you like; it is in the repository. That is rather the point." (terranlabs.com)
> "Nothing in them looks different, which is the entire achievement." (days/2026-12-05)
> "Your frame rate is meant to notice. You are not." (days/2026-12-07)
> "Mira has privacy, terms and conduct pages, like a grown-up." (days/2026-12-03)

**Concrete, physical, about what you can do or see.** He names the thing a player can point at.
> "Grips rough ground and climbs anything sensible." (Welcome, the Buggy)
> "Lifts off on its own thrust and climbs until the whole planet curls up beneath you." (Welcome, the Jet)
> "The shortest way across a lagoon." (Welcome, the Hovercraft)
> "Find a route, try the absurd jump, park on a ridge and watch the weather." (Welcome, Explore)
> "The hovercraft learned to be a submarine." (days/2026-12-05)

**Generous and plain about why he does it.** Free, open, for everyone, without a pitch.
> "Released free, to play with friends in a browser" (terranlabs.com)
> "The frontier has room for all of us." (terranlabs.com)
> "We won't pretend. Every claim on this site says whether it exists yet." (terranlabs.com)
> "Now go outside." / "No landlords. Bring your friends." (terranlabs.com)
> "Mira is free and Mira will stay free." (his words to the coordinator, 10 December 2026)

**Honest about its history and its people.**
> "Mars Explorer came out in 2008 and grew into Mira. Its legacy is the people who grew up in it." (terranlabs.com)

## The one change for video: "I", not "we"

The site speaks as "we" and to "you"; it has no first person singular. For these videos he asked
for "the active first-person single developer who cares tone throughout": I built, I shipped,
I'm sharing. Keep the site's rhythm and dryness, and change only the person. "I dug caverns
under the hills" is in voice; "We're excited to bring you caverns" is not.

## Rules for every on-screen line

- First person singular, active verbs, present or simple past: "I made", "I shipped", "Here is".
- One idea per line. Under about 8 words for a feature line, so it reads in a second on a phone.
- Say what a player can do or see, in the words he would use. His own labels win: underground
  caverns to explore; reactive vegetation native to each world; experimental new vehicles.
- Every claim is true of what shipped that week (the day files are the check).
- Sentence case. Full stops, commas and colons. A middle dot (·) only as a separator in quiet
  metadata such as the episode marker.

## What he never says

- Hype or trailer phrases: epic, stunning, insane, next level, game-changer, "experience",
  "in a world where", "coming soon", "this changes everything", "like never before".
- Corporate filler: "we're excited to announce", "new and improved", "content", "users",
  "solution", "leverage", "seamless".
- Exclamation marks. Em dashes, en dashes or double hyphens.
- Technical terms a player cannot point at: shaders, passes, frame times, buffers, rendering.
- Internal names: Daydream, the Forge as a codename, lanes, issue numbers.
- Words banned in player text (tools/lib/public-words.mjs): shot, shoot, fire, firing, hit,
  weapons, kill, destroy, death, and the hidden sign-in words. Even his own site line "Fire,
  minus the rock." cannot go on screen. Write "Captured in-engine", never "every shot".
- Feelings or reactions he has not stated ("I've always wanted...", "players love...").
