# Multi-account quota stewardship

The Coordinator reads `get_account_usage` for every connected provider before dispatch, shift handoffs, releases and [nightly planning](planning.md). Check weekly usage, remaining headroom, five-hour windows, `resetsAt`, model caps, credits and status. Use PST for owner-facing clocks.

## Pace work across accounts

- Follow the [weekly quota pacing rules](../../../ops/PROTOCOL.md#weekly-quota-pacing). Keep Codex 1, Claude 1 and Antigravity Gemini on the seven-day glide. Stop non-critical routing at 85% and preserve 15%. Gemini workers may run within that budget.
- Codex 2, Codex 3 Chr and future additional Codex accounts can sprint below 75%, then glide to 93% by reset. Claude 2 and Claude 3 keep the full-week glide. All workhorses stop new work at 93% and never exceed 95%, preserving 5%. For Opus, try Claude 3 first, then 2, then 1, skipping ineligible accounts.
- With one usable Claude account, keep its hourly burn below its usable headroom divided by hours to the next Claude reset. Batch routine work and shift execution to eligible Codex workhorses or Gemini. Reserve capacity for Triage and Release Operator turns.
- Raise new quota or hardware efficiency ideas on a Global Question Card via `update_questions` with `audience: "owner"`.
- Match profiles to capability, remaining daily allowance and reset urgency. Respect owner limits and [role boundaries](roles.md). Exclude unknown capacity. Check holds even when a weekly balance looks healthy.
- Never retry an exhausted account or bypass a hold. Reassign permitted work to an available qualified account and preserve its handoff. If none qualifies, record the blocker.

## Pre-reset surge

Check the remaining window and headroom together.

- Weekly window of 36 hours or less with at least 15% left, or 18 hours or less with at least 8% left.
- Five-hour window of 90 minutes or less with at least 25% left and usable weekly headroom.

Pull the highest-priority authorized fixes, owner requests, approved Radar work and moonshots that fit before reset. Respect pacing, routing stops, reserves, disjoint ownership, machine limits and release priority. A short reset alone never triggers the three-day moonshot pitch.

## Windfalls and unexpected changes

Compare each read with the last per-account snapshot in the private `.runtime/quota-ledger.json`. Store only the status, window times, usage, allowances and caps needed for comparison. Initialize missing baselines without inventing a change. Keep the ledger out of git.

Immediately send a Global Question Card via `update_questions` with `audience: "owner"` for any of these events.

- An unexpected weekly utilization drop of at least 15 percentage points, an early five-hour reset, a changed reset clock or early recovery from exhaustion.
- Increased credits or plan allowance, or unexpected relief from a model cap.
- Recovery from a sign-out or usage hold, or a new sign-out that requires the owner.

Name the account and provider, show previous and current values and reset times, and recommend two to four high-value issues when capacity permits. Offer the recommended plan, redirection or normal pacing. For sign-out, identify the account needing attention without exposing credentials. Record the event and update the baseline immediately so the next read cannot repeat the alert.
