# PR pipeline

Use [the shared stage rules](../../../ops/PROTOCOL.md#3-unshipped-work-tracking). Fetch origin and work from rolling `origin/beta`. Submit a thin PR to `beta` for every train tip, including peer lanes. For a stack target the parent branch and put `Depends-On: #<pr>` on its own line. Use `Closes #<n>` only for completed issues.

1. On push reset stale approval and suite labels. Set `stage:built` or `stage:needs-owner`. Mark a queued suite `stage:suite-running`.
2. Run `node tools/sync-nexus-pr-status.mjs -n` for the last 48 hours or `node tools/sync-nexus-pr-status.mjs -s <full-sha> -r <result>` for one job. Review the dry run. Add `-a` to apply when authorized. The receipt sets `stage:suite-failed` or `stage:suite-passed`. Only a pass with `coordinator:accepted` grants automatic `ready-to-merge`. Review docs and tests exemptions manually.
3. Run `node tools/pr-pipeline-audit.mjs -s -n` on each sweep. Strict mode exits nonzero for leaks. Without Nexus the audit has no suite evidence. To replay a snapshot use `-f <file>` in place of `-n`. JSON arrays `waiting` and `running` hold jobs with `id` and full `sha`. Each entry in `results` has `id`, numeric finish time `at` and receipt `text`.
4. Generate the train manifest with `node tools/pr-pipeline-audit.mjs -t -j`. It reads Nexus unless given a snapshot. Resolve missing receipts, conflicts and unfulfilled dependencies before assembly. Compare each tip with the accepted register.
5. Follow [release instructions](../../../ops/RELEASE.md#assemble-the-beta-train). After the Release Operator verifies and advances beta, review `node tools/reconcile-beta-shipped.mjs -v <version>`. Add `-a` only when authorized. Close shipped PRs first, then retarget remaining children. Remove fulfilled dependency lines. Verify each `stage:on-beta` issue before closing it explicitly.

Branch cleanup is separate. Review the pruning plan with `-p -b <new-backup-file>`. Applying it saves every remote head and SHA before deleting merged feature branches with closed issues and no open PR. Keep the backup outside the repository.
