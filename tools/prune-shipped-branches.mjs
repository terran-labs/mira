#!/usr/bin/env node
// Deletes remote work branches that have shipped, so the branch list is the list of open work.
// Nothing deleted a branch when it shipped: on 23 December 2026 the remote held 1,918 branches, and
// 729 work branches whose tips were already in the live beta sat beside 98 that were really unshipped.
//
//   node tools/prune-shipped-branches.mjs                         dry run: what would go, what is refused
//   node tools/prune-shipped-branches.mjs --delete --beta v26.12.2312   delete, after that beta is verified live
//   node tools/prune-shipped-branches.mjs --pins                  also list old release/beta-N pins
//
// A branch goes only when its tip is an ancestor of the live beta's commit: every commit it has is
// in the beta, so deleting the name loses nothing. Changes that are merely equal by patch are never
// grounds. Never touched: main, issue-media, film, study and experiment lanes, and release branches
// (old pins only with --pins, keeping the newest KEEP_PINS and the pin production was built from).
// Refused, and said so: a branch whose worktree holds uncommitted or untracked work, and a branch
// whose local copy has commits the remote does not (someone is still building on it).
//
// Run from the main checkout, which sees every worktree. Each deletion is written to
// <git dir>/pruned-branches.tsv (time, beta, branch, sha) before the push, and the push deletes a
// branch only while its remote tip is still the sha that was checked. To restore one:
//   git push origin <sha>:refs/heads/<branch>
import { execFileSync } from 'node:child_process'
import { appendFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isLaneRef, resolveLiveBeta } from './unshipped-report.mjs'

export const KEEP_PINS = 20
const NEVER = /^(?:main|HEAD|issue-media)$/
const PIN = /^release\/beta-(\d+)$/

/**
 * What may be deleted and what is refused. Pure, for the test.
 * `refs` are remote branches `{ branch, sha, shipped }`, shipped meaning the tip is an ancestor of
 * the live beta; `worktrees` are `{ branch, path, dirty, ahead }`; `productionPin` is the release
 * branch production was built from.
 */
export function selectPrunable({ refs, worktrees = [], pins = false, keepPins = KEEP_PINS, productionPin = null }) {
  const numbered = refs.map((r) => ({ r, n: PIN.exec(r.branch) })).filter((x) => x.n).map((x) => ({ branch: x.r.branch, n: Number(x.n[1]) }))
  const keptPins = new Set(numbered.sort((a, b) => b.n - a.n).slice(0, keepPins).map((p) => p.branch))
  if (productionPin) keptPins.add(productionPin)
  const tree = new Map(worktrees.map((w) => [w.branch, w]))
  const prune = []
  const refused = []
  for (const r of refs) {
    if (!r.shipped || NEVER.test(r.branch)) continue
    if (PIN.test(r.branch)) {
      if (!pins || keptPins.has(r.branch)) continue
    } else if (isLaneRef(r.branch)) continue
    const w = tree.get(r.branch)
    if (w?.dirty) { refused.push({ branch: r.branch, sha: r.sha, why: `its worktree holds uncommitted or untracked work (${w.path})` }); continue }
    if (w?.ahead) { refused.push({ branch: r.branch, sha: r.sha, why: `its local branch has ${w.ahead} commit${w.ahead === 1 ? '' : 's'} the remote does not (${w.path})` }); continue }
    prune.push({ branch: r.branch, sha: r.sha, worktree: w?.path ?? null })
  }
  return { prune, refused }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()

function main() {
  const argv = process.argv.slice(2)
  const has = (flag) => argv.includes(flag)
  const run = (cmd, args, cwd) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  const fail = (message) => { console.error(`prune-shipped-branches: FAILED, nothing was deleted. ${message}`); process.exit(2) }

  const live = resolveLiveBeta(run)
  if (!live) fail('No live beta found on origin/release/beta-*; run git fetch origin --prune first.')
  const named = has('--beta') ? argv[argv.indexOf('--beta') + 1] : null
  if (has('--delete') && named !== live.version) fail(`--delete needs --beta ${live.version}, the beta you verified live${named ? ` (got ${named})` : ''}.`)

  const shipped = new Set(run('git', ['for-each-ref', '--merged', live.commit, '--format=%(refname:short)', 'refs/remotes/origin']).trim().split('\n'))
  const refs = run('git', ['for-each-ref', '--format=%(refname:short)\t%(objectname)', 'refs/remotes/origin']).trim().split('\n').filter(Boolean).map((line) => {
    const [ref, sha] = line.split('\t')
    return { branch: ref.replace(/^origin\//, ''), sha, shipped: shipped.has(ref) }
  }).filter((r) => r.branch !== 'HEAD' && r.branch !== 'origin')

  // Production was built from the newest pin that main already contains.
  let productionPin = null
  try {
    const onMain = run('git', ['for-each-ref', '--merged', 'origin/main', '--format=%(refname:short)', 'refs/remotes/origin/release']).trim().split('\n')
      .map((ref) => ref.replace(/^origin\//, '')).filter((b) => PIN.test(b)).sort((a, b) => Number(PIN.exec(b)[1]) - Number(PIN.exec(a)[1]))
    productionPin = onMain[0] ?? null
  } catch { /* no main: keep only the newest pins */ }

  // Worktrees on a candidate branch: is there work in them the remote does not have?
  const candidates = new Set(refs.filter((r) => r.shipped).map((r) => r.branch))
  const worktrees = []
  let path = null
  for (const line of run('git', ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9)
    const branch = line.startsWith('branch refs/heads/') ? line.slice(18) : null
    if (!branch || !candidates.has(branch)) continue
    let dirty = true
    let ahead = 0
    try {
      dirty = run('git', ['status', '--porcelain'], path).trim() !== ''
      ahead = Number(run('git', ['rev-list', '--count', `origin/${branch}..${branch}`]).trim())
    } catch { /* a worktree that cannot be read is treated as holding work */ }
    worktrees.push({ branch, path, dirty, ahead })
  }

  const { prune, refused } = selectPrunable({ refs, worktrees, pins: has('--pins'), productionPin })
  for (const r of refused) console.log(`REFUSED  ${r.branch}  ${r.sha}  ${r.why}`)
  if (!has('--delete')) {
    for (const p of prune) console.log(`would delete  ${p.branch}  ${p.sha}${p.worktree ? `  and its clean worktree ${p.worktree}` : ''}`)
    console.log(`\nDry run against live beta ${live.version} (${live.commit}): ${prune.length} shipped branches would be deleted, ${refused.length} refused. Nothing was changed. To delete: --delete --beta ${live.version}`)
    return
  }

  const log = join(run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(), 'pruned-branches.tsv')
  const when = new Date().toISOString()
  let deleted = 0
  const failed = []
  const push = (batch) => run('git', ['push', '--quiet', 'origin', ...batch.map((p) => `--force-with-lease=refs/heads/${p.branch}:${p.sha}`), ...batch.map((p) => `:refs/heads/${p.branch}`)])
  for (let i = 0; i < prune.length; i += 25) {
    const batch = prune.slice(i, i + 25)
    // The record is written first: a name with its sha can always be pushed back.
    appendFileSync(log, batch.map((p) => `${when}\t${live.version}\t${p.branch}\t${p.sha}\n`).join(''))
    let gone = batch
    try { push(batch) } catch {
      // One branch moved or was already gone: find which, one at a time.
      gone = []
      for (const p of batch) { try { push([p]); gone.push(p) } catch (error) { failed.push({ ...p, why: String(error.stderr ?? error.message).trim().split('\n').pop() }) } }
    }
    for (const p of gone) {
      deleted++
      console.log(`deleted  ${p.branch}  ${p.sha}`)
      try {
        if (p.worktree) run('git', ['worktree', 'remove', p.worktree])
        // The local branch goes only when it is exactly the tip that shipped.
        const local = run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${p.branch}`]).trim()
        if (local === p.sha) run('git', ['branch', '-D', p.branch])
      } catch { /* no local copy, or the worktree changed since the check: leave it */ }
    }
  }
  for (const f of failed) console.log(`NOT DELETED  ${f.branch}  ${f.sha}  ${f.why}`)
  console.log(`\n${deleted} shipped branches deleted for live beta ${live.version}; ${refused.length} refused; ${failed.length} not deleted. Names and shas are in ${log}.`)
  if (failed.length) process.exit(1)
}
