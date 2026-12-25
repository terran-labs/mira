# Release protocol: beta first, production on the owner's approval

Set by the owner on 25 November 2026: "We should also now introduce beta versus production
releases for Mira. The next release after this one should be a beta and should not go prod until
I physically approve it for production release. You should add beta.mira.cc for testing beta
builds." It applies to every release after v26.11.2500.

**There is no standing approval.** The owner once pre-authorized a single production release;
it was used by v26.11.2606 on 26 November 2026. Every later version needs the owner's own
words again, for that version.

## Checks by stage

Agreed with the owner on 26 November 2026, after measuring that browser checks and the
shared heavy slots, not the unit suite, were what made releases slow.

- **Branch:** typecheck, the unit tests for what changed, frames reviewed.
- **Beta:** typecheck, the unit suite, a short works-at-all check on the beta address (loads,
  enter a world, drive, two players), and the new feature's own checks.
- **Production:** all of that plus the core browser checks (`ops/browser-core.json`, run by
  `node tools/browser-checks.mjs`), the nothing-built-in-play probe (and a report of the same probe at Ultra with a second world, about three minutes), the GL error probe on WebGL 2, the per-frame
  cost probe, the latency smoke, the runtime assets check and the reconnect check. Run once,
  on the exact beta build. When those pass it also reads the cave drive sweep
  (`tools/cave-drive-report.ts`: every wheeled vehicle into every cave mouth on 14 worlds, #720)
  of the frozen release's commit and prints the result under the tier summary. The sweep is
  minutes of physics and runs on Nexus, never on the release Mac (#1050): queue it before the
  promotion with `python3 ~/mira-runner/nexus-queue.py add run <commit> cave-drive-report
  --limit 1200 -- 'bash "$HOME/mira-runner/nexus-cave.sh"'`, then pull
  `~/mira-queue/suites/cave-drive-report-<commit>.json` to `../Syn3h-stable/nexus-suites/` (or
  name the file with `--nexus-cave` or `MIRA_NEXUS_CAVE_REPORT`). The tier prints these lines
  itself when it finds no report. The line is a report: `NOTE` means every drive got in, and it
  names the Nexus job. `LOOK` means somebody should read it before promoting: a vehicle stopped
  short of a mouth, or there is no report for this exact commit. It never fails the tier, the
  tier's receipt is written before it is read, and it is skipped when the tier is run with
  `--only`. `MIRA_CAVE_REPORT_ON_MAC=<reason>` runs the sweep on the Mac instead, with a
  warning in the record (limit 900 s, `MIRA_CAVE_REPORT_TIMEOUT_S`); a tier stopped during such
  a run can leave a checkout under `/tmp` listed by `git worktree list`, which the next run or
  `git worktree prune` clears.

**The beta's typecheck, unit suite and tool tests run on Nexus, not on the release Mac** (`#1050`,
the owner, 24 December 2026: "This box needs to be responsive at all times."). Before `--beta`, the
operator queues the suite on Nexus for the exact commit to be frozen and pulls its result back:

    python3 ~/mira-runner/nexus-queue.py add suite <commit>        # on Nexus, after shipping the commit there
    python3 ~/mira-runner/nexus-queue.py release <the id it prints>   # a release needs it: 15 minutes at the gate at most
    python3 ~/mira-runner/nexus-queue.py wait <the id it prints>
    # then copy ~/mira-queue/suites/suite-<commit>.json from Nexus to ../Syn3h-stable/nexus-suites/
    # on the Mac, or name the pulled file in MIRA_NEXUS_SUITE_RESULT

`tools/release.sh --beta` reads that file, checks that it names the commit and tree it is about to
freeze, counts the results again from the log lines it carries, and **stops before freezing when
there is no pass for that exact commit**. `tools/ship.sh --beta` asks the same question first, before
the gap, the dry run and the load gate, so queue the suite before you start it. A commit added after the suite ran needs a new suite.
`MIRA_BETA_SUITE_ON_MAC=<reason>` runs the suite on the Mac instead; use it only when Nexus is
down and the coordinator has said so. The build, the deploy, the public address checks and the
rollback stay on the Mac.

- `release <id>` on a suite that has started or ended already is not a mistake. It says so and ends 0;
  on a quiet Nexus a suite starts within seconds of `add`. Go on with `wait <id>`.
- When a beta is refused because there is no pass, the lines it prints are these same steps for that
  exact commit, `release <id>` included. Without that one the suite waits for as long as Nexus is
  busy, and `wait` ends after 15 minutes with exit 3 and the reason.

**Rolling production back by hand.** From the main checkout, whose neighbour is `../Syn3h-stable`:

    tools/rollback.sh                # to the release before the newest one
    tools/rollback.sh release-<n>    # to that release

Run it directly. It waits for no slot, no load gate and no hold, and behind `tools/heavy.sh` it is not
refused and does not wait either (`tools/heavy.test.py` runs these two lines).

A long production-tier job sets its own heavy time limit, and its report counts result lines.
`tools/release-tiers.mjs` runs these tiers directly, refuses short heavy timeouts on
production, and fails on any short result-line count. `tools/release.sh --beta` runs the
beta tier before freezing and summarizes live staging/beta result counts; `--promote` runs
the production tier once on the exact frozen beta copy before deploying (recording verified
receipts beside `../Syn3h-stable/tiers/<id>.json` keyed by fingerprint so promoted bytes
never change).

## The two steps

1. **Beta.** The Orchestrator assembles the train on the Foreman's word, runs the train's checks,
   then `tools/ship.sh <n> "note" --beta` (Nexus pass, gap, load gate, dry run, load gate again, then `tools/release.sh <n>
   "note" --beta`). That freezes the build, deploys the frozen copy unedited to the staging
   Worker, checks it there (settle, frozen versions, full two-player smoke) and at
   https://beta.mira.cc/ (certificate, socket, short public check), and records it in
   `release-notes/betas.tsv` (version, milestone, commit, time, frozen id; commit it with the
   beta's record). Each two-player smoke waits up to ten minutes for half the processor to be idle
   (on staging, before the deploy), then goes on; `ship.sh` ends with how busy the machine was, and
   the operator passes those lines on (`tools/smoke-busy.py`, #920). Last, it checks room voice
   between two players on the live beta. A failure there prints `VOICE CHECK FAILED` and leaves the
   beta up: pass it on with the version. Production is
   not touched and no production tag is made. The Orchestrator tells the Foreman the version and
   the frozen id; the Foreman tells the owner.
2. **Promote.** Before asking for the owner's words, the coordinator runs
   `node tools/living-docs.mjs report` and reads each listed living document against the code
   (`AGENTS.md`, Living documents), updating it or stating that nothing it says has changed.
   Then, only when the Foreman relays the owner's approval of that version in their own
   words: `tools/ship.sh <n> "note" --promote <frozen-id> --approved <version> --approval "<the
   owner's words>"` (gap and load gate, no dry run, no build). release.sh refuses unless the
   version named is the version inside that frozen copy, the copy shipped as a beta, and
   production has not moved on since the beta was built. It deploys that same frozen copy to
   production, runs the public checks on both addresses, rolls back by itself on any failure,
   and records the owner's words beside the version in `../Syn3h-stable/approvals.tsv`. Then the
   usual record steps (notes time, STATE.md, push main and the three tags, the hosted check,
   publish the notes).

No rebuild between beta and production: the bytes the owner approved are the bytes that ship.

## Rules

- **Versions** are v26.11.DDnn, fixed when the beta is built and promoted unchanged, even on a
  later day. A beta that fails the owner's test is superseded by the next beta number; a
  version number is never reused for different bytes.
- **The beta is the build itself.** The page and the Worker tell beta from production by the
  hostname they are served on (robots and noindex, the beta mark by the version, invites and the
  share card on beta.mira.cc, an Updates notice that never sends testers to production). Nothing
  in the frozen copy is edited for beta. `--staging` (a check-only deploy) still marks its copy
  "[staging]" with a robots file; a beta never does.
- **Never hold back a beta deploy for active players.** Owner standing order (20 December 2026):
  never hold back a public beta deploy to `beta.mira.cc` because a player is in it. Keep
  active-player caution for production (`mira.cc`) deploys only. Automated checks still use
  private room names; a check that fills the public room (the full-room look) runs on a local
  Worker only, never on `beta.mira.cc`.
- **Close fully implemented issues on beta.** Owner standing direction (22 December 2026): once a
  GitHub issue is fully implemented and verified live on public beta (`https://beta.mira.cc/`),
  close it on GitHub immediately with a concise `(AI Generated)` closing comment naming the live
  beta version and commit, and strip stale workflow labels (`ready-to-merge`, `built-unshipped`,
  `factory:ready`, `factory:running`). Do not close issues that are only partially implemented,
  waiting on owner input (`needs-owner`), or parked on unshipped branches (`built-unshipped`).
- **The fingerprint.** A beta records a sha256 over everything its frozen copy would deploy: each
  file under dist/, both wrangler configs, and the Worker script wrangler bundles from the copy's
  own server code (which takes in the dependencies and bundler too, since a frozen copy links the
  checkout's node_modules). Promote recomputes it and refuses on any difference, so nothing can
  change between the owner's test and production without the tool noticing. Promote deploys
  from the frozen copy itself (its wrangler.toml, server/ and shared/), never from the checkout.
- **Secrets.** A Worker secret is declared in the config's `[secrets] required = [...]` (wrangler
  supports it). Setting a secret (`wrangler secret put`) deploys a new version of that Worker, so
  occupied rooms reset as in a release: set each one only where a deploy is about to reset them
  anyway. New bindings and vars are in the frozen copy's config and travel with it; a new resource
  such as an Analytics Engine dataset is created by Cloudflare on first write.
  - `--beta` requires every declared secret on the staging Worker (set it right before the beta's
    deploy) and only warns about production: "promote will need: <name> on syn3h". <!-- rename-keep -->
  - `--promote` (and any release to production) refuses, before deploying, if production lacks one.
  - The promote step, by hand, in one minute: wait until the load is under the gate, set the
    secret on syn3h from its private file (`wrangler secret put <name> --name syn3h < <!-- rename-keep -->
    <file>`, the value never printed), confirm it by name with `wrangler secret list --name
    syn3h`, then run `tools/release.sh <n> "note" --promote ...` at once (no ship.sh gap or <!-- rename-keep -->
    gate in between, so production's rooms reset once). Delete the private file after.
  - The creator key's hash waits in `~/.config/syn3h/creator-hash.pending` (mode 600) from the <!-- rename-keep -->
    key tool's run (tools/creator-key.mjs) until production has it. The key itself is only in the
    owner's `~/.config/syn3h/creator-links.txt`, which nobody else opens. A rotation reruns the <!-- rename-keep -->
    tool and repeats both steps.
- **Beta hosts are checked as they serve.** The beta Worker rewrites https://mira.cc/ in HTML and
  plain text to its own origin and marks HTML noindex, on beta.* and every workers.dev address
  (production's own workers.dev name included). The checkers (tools/lib/served.mjs) compare what a
  host serves against the frozen bytes with that same rewrite on beta hosts, and require noindex;
  production hosts stay byte for byte.
- **Resume, never redeploy.** If a beta's staging deploy happened but its checks or record did not,
  `tools/release.sh <n> "note" --beta --resume <frozen-id> --fingerprint <hash>` (the id and hash
  printed by the failed run) runs only the missing steps against that same copy. It refuses unless
  staging serves exactly that id and the copy still fingerprints to that hash. No second deploy,
  no second room reset, the same version for the same bytes.
- **No direct production release.** A plain `tools/release.sh <n> "note"` (or `--immediate`)
  builds and ships straight to production; it is refused unless `MIRA_DIRECT_RELEASE=<reason>`
  is set, and that is set only on the Foreman's explicit word. The reason is recorded beside the
  release in `../Syn3h-stable/approvals.tsv` as "DIRECT: <reason>".
- **Hotfix.** A fault that breaks production still goes through beta: ship the fix as a beta,
  and the owner may approve it in minutes. The Foreman relays the approval in the owner's own
  words as usual.

## Addresses

- Production: https://mira.cc/ (Worker `syn3h`). <!-- rename-keep: the Worker name -->
- Beta: https://beta.mira.cc/ (Worker `syn3h-staging`, its own rooms; Custom Domain attached on
  25 November 2026 with `MIRA_DOMAIN_WORKER=syn3h-staging tools/domain.sh attach beta.mira.cc
  --owner-approved --zone mira.cc`; rollback from the zone export
  `../Syn3h-stable/dns/20261125-133916-mira.cc`).
