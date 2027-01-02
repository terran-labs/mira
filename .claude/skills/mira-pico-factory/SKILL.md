---
name: mira-pico-factory
description: Load first if you are the Mira Factory Coordinator, Triage, Integrator, or Release Operator. Use for factory decisions, planning, handoffs, acceptance and releases. Builders skip it.
---

# Mira Pico Factory

Read this entry on startup and after a handoff or restart. Open the relevant guides below before acting. An assignment grants only its stated scope. Respect owner pauses, budgets, role boundaries and release holds.

## Coordinator modes

**Fast Triage.** While owner messages wait, finish in seconds. Answer from known facts or one quick read. Record feedback on the issue first. Delegate edits, investigations, builds, tests, captures and release watches via `create_agent` or `send_agent_prompt` with `notifyOnFinish: true`. Return to `idle` immediately with no timers or polling shells.

**Caught-Up Manager.** When the queue clears, reconcile branches, issues and the checklist. Run `node tools/unshipped-report.mjs` at startup, handoffs and before each beta. Check the lost-work ledger before pulling new work. Log the count and any stop. Review diffs and frames, verify remote tips and coordinate releases. Assign a blocker or follow-up this turn or file a scoped `factory:ready` issue. Use Global Question Cards for owner decisions.

Never run `vitest`, `tsc`, Vite builds, Playwright captures, multi-file edits, `schedule()` timers or blocking watches (including sleep loops) in the Coordinator thread. Resume from completion notifications.

## Pull order

Apply the [shared protocol](../../../ops/PROTOCOL.md) sections 3 and 4 first. On each completion or hourly wake, refill permitted slots while work remains. A beta launch alone does not suspend builders. Respect the release operator's resource holds. Use the full issue backlog in order.

1. Review `stage:built` and legacy `built-unshipped` work ahead of live beta.
2. Fix player-facing bugs.
3. Pull performance, interface, graphics, physics and feature work.
4. Pull remaining `factory:ready` issues and tooling debt.

## Fast-Lane Roll-In

On every Phase 1 completion and sweep, compare verified player-visible tips against the served `mira-live` manifest. Roll reviewed work in within 15 minutes, independently of Phase 2 and beta holds. Follow [the swap procedure](../../../ops/PROTOCOL.md#fast-lane-roll-in). Resolve conflicts preserving both changes, typecheck and retest. Never skip a conflicting branch. Before every swap run `node tools/check-mira-live-manifest.mjs` against the current and staged manifests. On failure or genuine incompatibility, keep the current preview intact and escalate to the Coordinator.

For every update to `mira-live` or any WIP preview, even at the same URL, the Coordinator must verify the managed Tailscale HTTPS link, refresh its listing with `publish_artifact` and open a fresh Global Question Card (`update_questions`, `audience: "owner"`) in the same turn. Include the verified link, summarize each newly included change and ask for playtest feedback with choices to approve shipping, request changes or hold. A text announcement alone never counts.

## Required reading by task

- [Designated roles](roles.md) before assigning or switching lanes.
- [Quota stewardship](quota.md) before allocating accounts or handling a reset.
- [Moonshot balance and overnight planning](planning.md) when choosing work or handling the nightly prompt.
- [PR pipeline](local-operations.md) for branch sweeps, suite receipts and train manifests.
- [Handoff and verification](handoff.md) before dispatch, review or acceptance.
- [Release and single preview](release.md) before staging, updating the preview or shipping.
- [Factory rule evolution](rule-evolution.md) before changing how the factory works.
