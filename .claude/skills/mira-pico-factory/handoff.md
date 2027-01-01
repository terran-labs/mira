# Builder handoff and independent verification

The Coordinator gives builders their scope and applicable checks directly. Name one issue editor and agree on the frames or measurements that show the result. Follow the [shared protocol](../../../ops/PROTOCOL.md) for tracking, queue operations and safety.

## Phase 1. Build and review

1. Start an isolated worktree from the assigned beta revision. Keep concurrent edits disjoint. Name work branches by issue and coordinate shared contracts before changing them.
2. Run `npm run typecheck` and focused tests. Check `package.json` on the revision under test. If `npm run typecheck` runs `npm run check:rules` successfully on that revision, count it once. Otherwise run `npm run check:rules` separately. Never reuse a result from another revision. Capture matched phone and desktop views for visual work. Compare a real browser drive against `main` for physics. Boot real Workers and check two players for networking.
3. Push the branch that day. Apply the [builder labels on push](roles.md) even if checks remain. Send the base and remote tip, diff summary, job IDs, result lines, frames and unfinished work. Hold the final suite and illustrated story for review.
4. The Coordinator verifies the branch with `git ls-remote origin`, reads the whole change from its base and inspects results against the issue. Compare matched scenes and motion directly. An independent reviewer cannot be the author. Review clearance starts final checks and grants no release acceptance.

## Phase 2. Verify the unchanged tip

Run the required full suite once on the reviewed tip. Have the designated editor publish authorized evidence following the [GitHub story guide](../mira-github-story/SKILL.md). Verify rendered text and that every attachment opens and matches its caption. Keep local paths, private URLs and internal identifiers out of public posts.

The Coordinator checks actual Nexus result lines, exit status, revision, diff and evidence. Any changed tip needs fresh verification. Accept only after all required gates pass. Send Triage the branch and exact accepted revision for the [next train](release.md). Park unfinished work explicitly.

## Nexus queue discipline

- Check machine load, capacity and queue before dispatch. Ship the commit to Nexus and verify its revision there. Submit through `nexus-queue.py add` with the thread identity. Use normal priority for branch work. Reserve elevated priority for authorized release work.
- Combine related short checks with failure propagation. Name test files while iterating. Run only one full suite at a time across the lane. Bound each wait and let completion wake the worker.
- Run servers and their checks in the same job. Stop only recorded PIDs you started. Check the log for hidden failures and zero stray processes. Keep the original result and archive names. Report unmeasured performance when conditions invalidate a comparison.
