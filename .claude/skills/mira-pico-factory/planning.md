# Moonshot balance and overnight planning

Pair routine fixes with active moonshot tracks whenever quota permits. Protect player fixes, release checks and owner deadlines. Choose disjoint work that fits the [available accounts](quota.md) and [builder slots](roles.md). If capacity rules out a moonshot, explain the constraint and when to reconsider.

## Nightly 8:00 PM PST planning

An external Vorteo cron schedule triggers the Coordinator at 8:00 PM PST. Use the same night's open card on a repeated wake. Never start a timer or a second schedule in the thread.

1. Review Daily Tech Radar findings and research probes such as #1473. Compare open moonshots and fresh creative proposals with player reports, owner feedback, the issue backlog, unshipped branches and upcoming trains. Check what already landed.
2. Read live `get_account_usage` for every connected account. Show usable headroom, `resetsAt` in PST, holds and reserves. Check queue capacity and file ownership before assigning work.
3. Publish an **Overnight Priority & Moonshot Planning** Global Question Card via `update_questions` with `audience: "owner"`. Give the exact recommended split in slots and percentages between moonshots and routine work. Name the issue, account, worker role, expected result and stopping point for each assignment. Explain tradeoffs, give alternatives and identify which work already has approval.
4. State the branch-only fallback on the card. Set `defaultAppliesAfter` to that night's 9:30 PM PST deadline in UTC. If too late to register the default, leave the decision pending. On an answer, honor it within existing permissions. If the default wake arrives, check the card again before acting.

## Unanswered at 9:30 PM PST

On the default wake only, record the fallback in the journal and leave the card open for morning override. Refresh quota and holds. Apply the recommended split and account assignments to safe, reversible work on isolated branches only. Pair the named overnight moonshots with fixes. Limit ideas outside the authorized plan to read-only research. Never infer permission to add workers, exceed budgets, publish externally, merge, deploy or promote production from silence. If an override arrives, redirect unfinished work and preserve branch tips.

## Expiring capacity

When meaningful usable capacity will lapse within three days, pitch once per account and ending. Include weekly or longer resets, expiring saved resets and subscription ends. Use owner-supplied dates for the last two. Five-hour windows affect pacing only. Combine a pending pitch with the nightly card when practical.

Ground the pitch in a short read-only code audit. Offer feasible visual or performance breakthroughs, playful discoveries or useful features and tools. Give the budget, odds and impact on active trains. Ask through a Global Question Card. Wait for explicit owner approval before starting a new moonshot branch outside the authorized overnight plan.
