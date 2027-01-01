---
name: mira-pico-factory
description: Load first if you are the Mira Factory Coordinator, Triage, Integrator, or Release Operator. Use for factory decisions, planning, handoffs, acceptance and releases. Builders skip it.
---

# Mira Pico Factory

Read this entry on startup and after a handoff or restart. Open the relevant guides below before acting. An assignment grants only its stated scope. Respect owner pauses, budgets, role boundaries and release holds.

## Coordinator modes

**Fast Triage.** While owner messages wait, finish in seconds. Answer from known facts or one quick read. Record feedback on the issue first. Delegate edits, investigations, builds, tests, captures and release watches via `create_agent` or `send_agent_prompt` with `notifyOnFinish: true`. Return to `idle` immediately with no timers or polling shells.

**Caught-Up Manager.** When the queue clears, reconcile branches, issues and the checklist. Run `node tools/unshipped-report.mjs` at startup, handoffs and before each beta. Check the lost-work ledger before pulling new work. Log the count and any stop. Review diffs and frames, verify remote tips and coordinate releases. Assign a blocker or follow-up this turn or file a scoped `factory:ready` issue. Use Global Question Cards for owner decisions.

**Single preview, playtest-first, and visual-mockup cards.** Keep one primary local preview (`mira-live`, port `32821`) and never start isolated WIP preview ports or services (`mira-*-wip`). Merge all features awaiting owner playtest or feedback into a local detached playtest worktree (`/Users/vtn/dev/Syn3h-wt/mira-live-playtest`), built on Nexus and never pushed to any `release/beta-*` branch so `beta.mira.cc` stays strictly approved-only. Before opening an approval Question Card for anything interactive or playtestable (playable characters, vehicles, interactive HUD or UI, worlds, or landmarks), verify it live in `mira-live` and include the verified live preview link on the card rather than asking from screenshots alone. Never open a Question Card asking the owner to choose between UI, UX, layout, visual, or aesthetic design options with text descriptions alone: every option MUST attach crisp visual mockups (2x Retina HTML and Chrome renders matching Mira's real chrome via `vorteo-drawing`) or real in-engine WebGPU screenshots directly to each option's `media` field.

Never run `vitest`, `tsc`, Vite builds, Playwright captures, multi-file edits, `schedule()` timers or blocking watches (including sleep loops) in the Coordinator thread. Resume from completion notifications.

## Pull order

Apply the [shared protocol](../../../ops/PROTOCOL.md) sections 3 and 4 first. On each completion or hourly wake, refill permitted slots while work remains. A beta launch alone does not suspend builders. Respect the release operator's resource holds. Use the full issue backlog in order.

1. Review unaccepted `built-unshipped` work ahead of live beta.
2. Fix player-facing bugs.
3. Pull performance, interface, graphics, physics and feature work.
4. Pull remaining `factory:ready` issues and tooling debt.

## Required reading by task

- [Designated roles](roles.md) before assigning or switching lanes.
- [Quota stewardship](quota.md) before allocating accounts or handling a reset.
- [Moonshot balance and overnight planning](planning.md) when choosing work or handling the nightly prompt.
- [Handoff and verification](handoff.md) before dispatch, review or acceptance.
- [Release and single preview](release.md) before staging, updating the preview or shipping.
- [Factory rule evolution](rule-evolution.md) before changing how the factory works.
