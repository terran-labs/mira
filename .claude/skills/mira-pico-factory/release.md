# Release choreography and single live preview

Follow the [release protocol](../../../ops/RELEASE.md) for checks by stage, live verification, recovery and promotion. Keep feature defaults identical on both channels.

## Assemble and verify

1. Triage reconciles the accepted register with every candidate, performs a private trial merge and gives the Integrator the order, exact tree and approval to assemble. Account for every accepted tip. Freeze the register during launch.
2. The Integrator assembles from the live beta record, compares the tree and pushes a new integration branch. Use a fresh branch for reassembly. Never rewrite a pushed train. Retain the Nexus build and send Pixel QA the locked bundle and SHA-256 digest.
3. Run parallel checks. Triage verifies the remote integration tip and WebGPU frames. The Integrator runs focused checks, real Workers boot and two-player smoke with `daydream=0` unless explicitly overridden. Pixel QA reports Glacial first, then the other worlds. The Release Operator prepares only release notes on top, checks the actual diff, and verifies a fresh exact-commit Nexus suite, Workers dry run, shipped size and accepted coverage.
4. Tie each result to the candidate it covers. Recheck changes to the candidate. Get final Pixel clearance, verify the remote release tip and check the shared preview before launch.

## One managed live preview

Keep one managed Tailscale HTTPS preview throughout Mira work. Track reviewed, Phase 1 verified player-visible tips on top of live beta under [Fast-Lane Roll-In](../../../ops/PROTOCOL.md#fast-lane-roll-in). Never put unreviewed work on it. Keep it through handoffs. Use matched captures for design alternatives.

Read the `paseo-preview` skill first. Reuse the managed service. Stop superseded Mira previews through the broker and retire their entries with `remove_artifact` before switching. Use `paseo-preview.mjs stop` for obsolete services. If the service uses a target file, store the absolute worktree path as plain text locally, never a symlink. Preserve other projects' services and owner holds.

Verify all six routes over the broker URL before sharing. Expect HTTP 200 unless noted. Reject HTML in place of JSON.

1. `GET /` renders the lobby in a browser.
2. `GET /build.json` identifies the expected build.
3. `GET /status` returns room and player counts.
4. `GET /presence` returns population and recipe data.
5. `GET /public-rooms?recipe=alpine` returns a JSON directory with rows.
6. `POST /public-worlds` with JSON fields `recipeId`, `seed`, `nameSeed` and a fresh `attempt` returns a JSON reservation for the requested world with HTTP 200 or 201.

Register the verified URL with `publish_artifact`, `kind: "url"` and `lineage: "mira-live-preview"`. Use a descriptive Title Case name identifying the build. On failure, report the broker or route error and withhold the link until it works.

## Launch and promote

The Coordinator authorizes one public beta launch by exact revision after the gates pass. Pause phone work and yield conflicting captures. Active beta players alone never delay launch. On failure, stop, verify rollback and follow the documented recovery path. Never retry automatically.

After beta succeeds, verify both public build identities, update the preview and journal, release the register freeze and resume the live Pixel check. Triage closes only fully verified beta issues with the version and commit and clears workflow labels. Leave partial or parked issues open. Queue the beta's long sweeps and save the required Nexus Chrome production verification results and receipt for promotion.

Production requires fresh approval in the owner's words naming the exact beta version. Check for regressions against owner intent, active players and holds. Hold promotion on any known regression against owner intent. Report blockers on the owner card. Require every production gate and verify the frozen fingerprint. Promote those exact bytes only. Neither a schedule, a silent card, a previous approval nor a beta launch authorizes production.
