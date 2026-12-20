---
name: mira-github-story
description: Enforce Mira's GitHub storytelling standard, issue history hygiene, media attachment rules, standalone PR quality, and unshipped-work tracking across coordinators, builders, and reviewers.
---

# Mira GitHub Storytelling & Issue Hygiene

Canonical operational playbook: [ops/PROTOCOL.md](../../../ops/PROTOCOL.md) (Sections 2 and 3). Reference quality bars: [the four original space bases](https://github.com/terran-labs/mira/issues/542#issuecomment-7605034622) and [the ramp cross section](https://github.com/terran-labs/mira/issues/552#issuecomment-7602967199).

## Authorship and Formatting Rules

- Begin every agent-written GitHub issue, comment, and pull request body with the exact first line `(AI Generated)` followed by a blank line.
- Never use em dashes, en dashes, or double hyphens in prose.
- Lead with the point and state plainly whether work is proposed, built, tested, accepted, on beta, or live. Count results from actual result lines.

## Issue Narrative Standard

1. **Owner feedback goes first, untouched.** Quote the owner's exact words and attach every supplied screenshot or clip in the opening comment (naming scene, take, and build when known) before starting implementation. Preserve originals as designs evolve.
2. **Write chapters worth reading.** Start with what someone saw or tried, show the moment that explained the problem, explain the choice it led to, and show how the experience changed. Include informative dead ends when they clarify the design.
3. **Skip routine chatter.** Post on discoveries, meaningful design changes, decisions, or releases. Keep branch moves, queue checks, handoffs, retries, and routine test runs in work journals and CI. Include a failed check only when it reveals something a reader needs to know.
4. **Visual evidence:** lead with a carefully composed frame of the actual work (surroundings first, then detail). Match pose, scene, seed, time, and quality across before/after pairs at desktop and phone sizes where relevant, with clear captions. Show motion in short clips. Label sketches, diagrams, older frames, and proposals accurately. Wait for real pictures before posting; never promise screenshots later.
5. **Non-visual evidence:** explain the player or maintainer consequence with a concrete example, measured comparison (with test conditions), or diagram. Tuck revision, branch, device, result lines, and reproduction steps into one compact collapsed `<details>` block when needed. Verify every number against git and actual output.
6. **Direct GitHub attachments only:** upload evidence via `gh issue comment <n> --body-file <file> --attach './frame.png#Alt text'` (and inline GitHub attachments in PRs) with descriptive alt text. Never link local paths or commit evidence images to git without explicit owner approval.
7. **One editor per change:** the coordinator names the issue, editor, and illustration expectations in the first assignment. Workers send findings, evidence, and media to that editor rather than posting duplicate updates. Keep branch status and acceptance evidence current by editing the relevant chapter.

## Standalone Pull Requests

- Use a descriptive title and open with what players or maintainers will notice and why it matters.
- Place the strongest visual or comparison near the top, explain key tradeoffs, and tell reviewers how to try it.
- Link the issue for full history and update the PR body whenever the design shifts.
- Repeat `Closes #<n>` for every resolved issue (for example `Closes #190, Closes #209`; bare `(#190 #209)` does not auto-close on GitHub).
- When filing a scoped issue ready for Lean Factory pickup, apply `--label factory:ready` at creation time.

## Unshipped-Work Tracking & Acceptance Gate

- Every work branch carries its issue number (`fix/586-polar-marker`) and is pushed the day it is created.
- Every unmerged remote branch sits in one of five explicit states visible on its issue: `ready-to-merge` (accepted tip named), active worker on coordinator checklist, `needs-owner` (with open Question Card), `built-unshipped` (parked with remaining work noted), or dropped/superseded (noted on issue and branch deleted).
- Builders pushing a tested revision label the issue `built-unshipped`, remove `factory:ready`, and message the coordinator with the tip.
- Coordinators sweep `node tools/unshipped-report.mjs` at session start, handoff, and before every beta train.
- **Read rendered output before acceptance:** open the rendered issue and PR, verify the story reads cleanly without chat, confirm images/clips load and captions match evidence, and verify the accepted tip on the remote directly.
