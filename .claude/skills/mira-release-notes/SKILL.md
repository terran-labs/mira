---
name: mira-release-notes
description: Write and validate Mira player release digests, daily release summaries, GitHub release bodies, and Wednesday weekly executive progress updates in the Terran Labs and Freed voice.
---

# Mira Release Notes & Weekly Executive Updates

Canonical references: [release-notes/README.md](../../../release-notes/README.md), [ops/RELEASE.md](../../../ops/RELEASE.md), and [ops/PROTOCOL.md](../../../ops/PROTOCOL.md) (Section 7).

## Universal Copy Rules

- **Never prefix release notes or release descriptions with `(AI Generated)`.** (Only agent-written GitHub issues, comments, and PRs carry `(AI Generated)`.)
- **Zero banned words** from `tools/lib/public-words.mjs`.
- **Zero em dashes, en dashes, or double hyphens** in prose.
- **Factuality first:** every claim must correspond to code that actually shipped in that release or day. Read the day's digests and git log before writing; never invent features, numbers, reactions, or jokes at a real person's expense.
- **Delta scope only:** a release's change list covers only what changed since the immediately preceding release or beta, never a running total since the last production release.

## Player Digests (`release-notes/player/v*.md`)

- First line: single-line summary strictly under **70 characters**.
- Body: **2 to 5** `- ` bullets focused on what changes when a player drives, flies, dives, or explores.
- Validate every digest before committing:

```sh
node tools/release-notes.mjs check <version>
```

## Release-Day Summaries (`release-notes/days/YYYY-MM-DD.md`)

Write or update in the same change as that day's release:

- **Format:** 1 to 3 plain paragraphs (ideally 1 paragraph for most days). No headings and no bullet lists.
- **Voice:** Terran Labs and Freed. Human first, dry, lightly snarky, declarative. No hype, no corporate filler, and no rendering or programming jargon.
- **Player impact:** describe what feels different in play. Summarize a day of performance engineering in one or two plain sentences about the game running smoother, never an internal list of shader or pipeline optimizations.

## GitHub Release Rendering and Verification

- Follow [release-notes/README.md](../../../release-notes/README.md) for `draft`, `render`, and `publish` commands (`node tools/release-notes.mjs render <version>` strips comments and rejects TODOs, forbidden words, and invalid dashes).
- For paired performance tables under `### Performance`, follow [ops/RELEASE-PERFORMANCE.md](../../../ops/RELEASE-PERFORMANCE.md) (`node tools/release-notes.mjs set-performance <version> <frame-cost.md>`). If no quiet measurement ran, write `Frame cost: not measured for <version>`.

## Weekly Executive Progress Update

Runs Wednesdays at **8:00 AM PST** for the owner's CTOx peer community (~450 to 500 words, half-length executive format).

- **Window format:** `"Wednesday, <Month> <Day>, 8:00 AM PST to Wednesday, <Month> <Day>, 8:00 AM PST"`.
- **Exact four-part order:**
  1. Accessible executive opening paragraph (shipping pace, marquee features, performance breakthroughs).
  2. Single paragraph on performance, memory, and build-size gains with verified device and date measurements.
  3. Compact audited scorecard table counted directly from local authoritative sources (`release-notes/betas.tsv`, `release-notes/history.tsv`, git `main`, unit test suite, local Vorteo owner evidence and answered Open Question cards). No daily breakdown table.
  4. Concise grouped feature highlights separating public beta/production from admin-only work in progress.
- Never include a "Verification Gaps" section.
