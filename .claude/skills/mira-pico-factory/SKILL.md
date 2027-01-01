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

1. Review unaccepted `built-unshipped` work ahead of live beta.
2. Fix player-facing bugs.
3. Pull performance, interface, graphics, physics and feature work.
4. Pull remaining `factory:ready` issues and tooling debt.

## Required reading by task

- [Designated roles](roles.md) before assigning or switching lanes.
- [Quota stewardship](quota.md) before dispatch or reset. Keep Codex 1, Claude and Antigravity Gemini on the seven-day glide. Only Codex 2, Codex 3 Chr and future additional Codex accounts can sprint below 75% and then glide to 93% by reset. Raise quota and hardware efficiency ideas on Global Question Cards (`update_questions`, `audience: "owner"`).
- [Moonshot balance and overnight planning](planning.md) when choosing work or handling the nightly prompt.
- [Handoff and verification](handoff.md) before dispatch, review or acceptance.
- [Release and single preview](release.md) before staging, updating the preview or shipping.
- [Factory rule evolution](rule-evolution.md) before changing how the factory works.
