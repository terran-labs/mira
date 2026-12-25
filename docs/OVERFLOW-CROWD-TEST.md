# Overflow rooms: staging crowd test plan

Public room overflow (`server/registry.ts` `PublicSeats`) ships **ON by default** at a soft cap of 12 players across all worlds (`PUBLIC_OVERFLOW = "runtime"` defaults to enabled on cold boot unless explicitly toggled off in Durable Object storage via the `POST /overflow {"on": false}` emergency kill switch, authorized by `OVERFLOW_TOKEN`). An explicitly persisted `false` in Durable Object storage overrides the default until cleared or toggled back to `true` with `POST /overflow {"on": true}`. This staging crowd test remains an opt-in staging stress check that requires owner authorization before running and generates no production traffic.

## Setup

- Staging Worker with this branch, `PUBLIC_OVERFLOW = "runtime"` (enabled by default unless explicitly toggled off), and `OVERFLOW_TOKEN` set so the emergency kill switch can be verified.
- The real opting-in client (`assign=1`, `prefer`, one retry), not only scripted sockets.
- Load generators on a different machine from the Worker's host.

## Waves

Run 50, then 100, then 200 arrivals within ten seconds. Every wave keeps sustained state at 20 Hz, four host bots, and churn (leaves, reloads, drops). Go to 500 only if the 200 wave recovers every arrival within the agreed join-time budget.

## Measure per wave

- Time to welcome per arrival (p50, p90, p99, max), and how many arrivals never get a welcome.
- Outcomes: seated first time, seated after one retry (4001, 4005, failed upgrade or 1006 before welcome), and fell back to a parallel universe.
- `assign_slow` lines by outcome (ok over 250 ms, late, timeout, error, nonsense).
- Largest room (`lobby` / `lobby#2` and `public-<planet>` / `public-<planet>#2`, must stay at 12 or fewer) and rooms of one.
- Incoming messages per room against the 1,000 a second soft limit.

## Registry capacity

The registry is one object shared by every room, so measure its load directly:

- Active-only presence deliveries: up to R/10 a second across R rooms (`ACTIVE_REPORT_MS`).
- Aligned reporters: rooms created together by a wave report together. Watch for bursts at the 10 s and 30 s marks.
- Unchanged 30 s refreshes: each one rewrites the full counts map to storage. Measure writes a second and the size of the counts map at R rooms.
- Assignment latency while those reports are arriving, compared with a quiet registry.
