// The unshipped-work report's state of a branch (AGENTS.md, "Nothing built is left unshipped in silence").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareBetaVersion, isBetaLedgerRef, issueOf, parseLatestBetaRow, pickLatestLiveBeta, stateOf } from './unshipped-report.mjs'

const open = (...labels) => ({ state: 'OPEN', labels })
const closed = (...labels) => ({ state: 'CLOSED', labels })

// Bug: a closed issue that kept a state label hid an unmerged branch (#284 with needs-owner, issue 635).
test('a closed issue never accounts for a branch, whatever labels it kept', () => {
  assert.deepEqual(stateOf(284, closed('needs-owner'), null), { state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false })
  assert.equal(stateOf(20, open('built-unshipped'), null).tracked, true)
  assert.deepEqual(stateOf(21, open('parked'), null), { state: 'parked', tracked: true })
  assert.deepEqual(stateOf(21, closed('parked'), null), { state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false })
  assert.equal(stateOf(20, open('graphics'), null).state, 'OPEN, NO STATE LABEL')
})

// Bug: since betas ship from release branches, work in the live beta showed as untracked or unshipped.
test('a branch in the live beta is accounted for, and a stale built-unshipped issue is flagged', () => {
  assert.deepEqual(stateOf(646, open('graphics'), 'v26.12.1204'), { state: 'ON BETA v26.12.1204', tracked: true })
  assert.equal(stateOf(613, open('built-unshipped'), 'v26.12.1204').state, 'ON BETA v26.12.1204, ISSUE SAYS BUILT-UNSHIPPED')
  assert.equal(stateOf(614, open('parked'), 'v26.12.1204').state, 'ON BETA v26.12.1204')
  assert.equal(stateOf(632, open('ready-to-merge'), 'v26.12.1204').state, 'ON BETA v26.12.1204')
  assert.equal(stateOf(null, null, 'v26.12.1204').tracked, true)
})

// Bug: branches named without a number showed as untracked though their issues are labelled.
test('a branch named without a number finds its issue in the map; numbered names still parse', () => {
  assert.equal(issueOf('origin/fix/canvas-dvh'), 19)
  assert.equal(issueOf('origin/pico/spherical-atmo-284'), 151)
  assert.equal(issueOf('origin/fix/642-omega-steep-drive'), 642)
  assert.equal(issueOf('origin/pico/brake-steer-550'), 550)
  assert.equal(issueOf('origin/perf/wave-819'), null)
  assert.equal(issueOf('origin/preview/1224-everything-3'), null)
  assert.equal(issueOf('origin/preview/1065-light-on-44'), 1065)
  assert.equal(issueOf('origin/fix/water-unified-air'), 631)
  assert.equal(issueOf('origin/some/unnamed-branch'), null)
})

// Bug: single-digit issue branches (like fix/4-buggy-real-ground-stability) showed NO ISSUE IN NAME,
// while trailing single-digit part suffixes (like fix/foo-part-2) must not false-match an issue.
test('single-digit leading issue numbers parse cleanly without false-matching trailing part numbers', () => {
  assert.equal(issueOf('origin/fix/4-buggy-real-ground-stability'), 4)
  assert.equal(issueOf('origin/fix/6-straight-line-bump'), 6)
  assert.equal(issueOf('origin/fix/foo-part-2'), null)
  assert.equal(issueOf('origin/fix/0-not-an-issue'), null)
})

// Bug: unshipped-report only read legacy `*-ledger` refs (stuck at beta-3463 / v26.12.1800) and
// ignored newer `origin/release/beta-*` branches (v26.12.2000), dumping hundreds of shipped branches.
test('live beta resolution picks the newest origin/release/beta-* ledger over stale trunk and legacy -ledger refs', () => {
  assert.equal(isBetaLedgerRef('origin/release/beta-3471'), true)
  assert.equal(isBetaLedgerRef('origin/release/beta-3463-ledger'), true)
  assert.equal(isBetaLedgerRef('release/beta-3471'), true)
  assert.equal(isBetaLedgerRef('origin/release/notes'), false)

  assert.ok(compareBetaVersion('v26.12.2000', 'v26.12.1904') > 0)
  assert.ok(compareBetaVersion('v26.12.1904', 'v26.12.1800') > 0)

  const staleTrunk = [
    'v26.12.1314\tm-beta-train-v26.12.1314\tcd8ba35dc\t2026-12-13 21:13 PST',
    'v26.12.1315\tm-beta-train-v26.12.1315\t3e7069616\t2026-12-13 22:43 PST',
  ].join('\n')
  const legacyLedger = [
    'v26.12.1601\tm-beta-train-v26.12.1601\tb9a08913a\t2026-12-16 03:53 PST',
    'v26.12.1800\tm-beta-train-v26.12.1800-r2\t08827a5a0\t2026-12-18 08:09 PST',
  ].join('\n')
  const modernBeta = [
    'v26.12.1904\tm-beta-train-v26.12.1904\t50a7fe5f7\t2026-12-19 23:24 PST',
    'v26.12.2000\tm-beta-train-v26.12.2000\t439f3ffe5\t2026-12-20 03:14 PST',
  ].join('\n')

  assert.deepEqual(parseLatestBetaRow(modernBeta), {
    version: 'v26.12.2000',
    tag: 'm-beta-train-v26.12.2000',
    commit: '439f3ffe5',
    date: '2026-12-20 03:14 PST',
  })

  const picked = pickLatestLiveBeta([
    { ref: 'origin/main', tsv: staleTrunk, committerDate: '2026-12-13T22:43:00Z' },
    { ref: 'origin/release/beta-3463-ledger', tsv: legacyLedger, committerDate: '2026-12-18T16:10:00Z' },
    { ref: 'release/beta-3471', tsv: modernBeta, committerDate: '2026-12-20T11:15:00Z' },
    { ref: 'origin/release/beta-3471', tsv: modernBeta, committerDate: '2026-12-20T11:14:00Z' },
  ])
  assert.deepEqual(picked, {
    version: 'v26.12.2000',
    commit: '439f3ffe5',
    ref: 'origin/release/beta-3471',
    ledger: 'origin/release/beta-3471',
  })
})

// Bug (#953): ten branches kept on purpose after #884 and #802 closed were counted as lost at every sweep.
test('a Parked line on a closed issue takes that branch at that tip out of the count, for 14 days', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-unshipped-'))
  try {
    const bin = join(dir, 'bin'), repo = join(dir, 'repo'), day = (n) => new Date(Date.now() - n * 86_400_000).toISOString()
    mkdirSync(bin); mkdirSync(repo)
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
    const push = (branch) => { git('commit', '-q', '--allow-empty', '-m', branch); const sha = git('rev-parse', 'HEAD'); git('update-ref', `refs/remotes/origin/${branch}`, sha); return sha }
    git('init', '-q'); push('main')
    const kept = push('feat/21-kept'), before = push('feat/21-moved'), old = push('feat/22-old'), outside = push('feat/22-outside'), open = push('feat/23-open')
    push('feat/21-moved')
    const comment = (at, authorAssociation, ...lines) => ({ body: ['Kept for later.', '', ...lines].join('\n'), createdAt: at, authorAssociation, author: { login: 't' } })
    const line = (sha, branch) => `Parked: \`${sha.slice(0, 9)}\` on \`${branch}\` (kept for a second attempt)`
    const on = (...nodes) => ({ comments: { nodes } })
    writeFileSync(join(dir, 'issues'), JSON.stringify([[21, 'CLOSED'], [22, 'CLOSED'], [23, 'OPEN']].map(([number, state]) => ({ number, state, title: '', labels: [] }))))
    writeFileSync(join(dir, 'comments'), JSON.stringify({ data: { repository: {
      i21: on(comment(day(1), 'MEMBER', line(kept, 'feat/21-kept'), line(before, 'feat/21-moved'), line(open, 'feat/23-open'))),
      i22: on(comment(day(15), 'MEMBER', line(old, 'feat/22-old')), comment(day(1), 'NONE', line(outside, 'feat/22-outside'))),
    } } }))
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nif [ "$1" = api ]; then cat '${join(dir, 'comments')}'; else cat '${join(dir, 'issues')}'; fi\n`, { mode: 0o755 })
    const report = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('./unshipped-report.mjs', import.meta.url)), ...args], { cwd: repo, env, encoding: 'utf8' })
    // Only the line that names the branch's own tip, by somebody of the repository, less than 14 days ago.
    assert.deepEqual(JSON.parse(report('--untracked', '--json')).map((r) => r.branch).sort(), ['origin/feat/21-moved', 'origin/feat/22-old', 'origin/feat/22-outside', 'origin/feat/23-open'])
    const [counted, group] = report().split('1 parked by a line on a closed issue, not counted below.')
    assert.doesNotMatch(counted, /feat\/21-kept/)
    assert.match(group, new RegExp(`ISSUE CLOSED, PARKED ${new Date(day(1)).toLocaleDateString('sv-SE')} +feat/21-kept\n`))
    assert.match(group, /; 4 not accounted for/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Bug: a new release branch still carries the last beta's record, so work merged to it for the next
// beta was reported as already live (release/beta-3527, #832).
test('work merged for the next beta is accounted for but not called live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-unshipped-'))
  try {
    const bin = join(dir, 'bin'), repo = join(dir, 'repo')
    mkdirSync(bin); mkdirSync(join(repo, 'release-notes'), { recursive: true })
    const issue = (number) => ({ number, state: 'OPEN', title: '', labels: [{ name: 'graphics' }] })
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify([11, 12, 13, 14, 15, 16, 17, 18, 19].map(issue))}'\n`, { mode: 0o755 })
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
    const commit = (file, text) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
    const remote = (branch, at) => git('update-ref', `refs/remotes/origin/${branch}`, at)
    git('init', '-q')
    const base = commit('game', 'base'); remote('main', base)
    const picked = commit('picked', 'first piece'); remote('fix/15-picked', picked)
    remote('fix/17-half', commit('half', 'second piece, never taken'))
    git('checkout', '-q', '--detach', picked); git('commit', '-q', '--allow-empty', '-m', 'changes nothing'); remote('fix/18-empty', git('rev-parse', 'HEAD'))
    git('checkout', '-q', '--detach', base); remote('fix/19-picture', commit('picture', Buffer.from([0, 1, 2])))
    git('checkout', '-q', '--detach', base); commit('picture', Buffer.from([0, 1, 3]))
    const undone = commit('undone', 'taken out again'); git('revert', '--no-edit', undone)
    git('cherry-pick', picked)
    const shipped = commit('live', 'in the beta'); remote('fix/11-live', shipped)
    const recorded = commit('release-notes/betas.tsv', `v26.12.2308\ttag\t${shipped}\t2026-12-23 14:07 PST\n`)
    remote('release/beta-3526', recorded); remote('feat/12-just-cut', recorded)
    const next = commit('next', 'merged for the next beta'); remote('fix/13-next', next); remote('release/beta-3527', next)
    remote('fix/14-unmerged', commit('later', 'on no release branch'))
    git('checkout', '-q', '--detach', next); git('cherry-pick', undone); remote('fix/16-put-back', git('rev-parse', 'HEAD'))
    // Somebody fetches a new tip of the release branch while the report reads.
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
    git('checkout', '-q', '--detach', next)
    const fetched = commit('fetched', 'while the report was reading')
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = patch-id ] && '${real}' update-ref refs/remotes/origin/release/beta-3527 ${fetched}\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const rows = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./unshipped-report.mjs', import.meta.url)), '--all', '--json'], { cwd: repo, env, encoding: 'utf8' }))
    const state = (branch) => { const { state, tracked } = rows.find((r) => r.branch === `origin/${branch}`); return { state, tracked } }
    assert.deepEqual(state('fix/11-live'), { state: 'ON BETA v26.12.2308', tracked: true })
    assert.deepEqual(state('feat/12-just-cut'), { state: 'ON BETA v26.12.2308', tracked: true })
    assert.deepEqual(state('fix/13-next'), { state: 'ON release/beta-3527, NOT LIVE YET', tracked: true })
    assert.deepEqual(state('fix/14-unmerged'), { state: 'OPEN, NO STATE LABEL', tracked: false })
    // Work counts as taken by its patch, under any id, but only when all of it was, and not when it was
    // taken out again before the branch put it back.
    assert.deepEqual(state('fix/15-picked'), { state: 'ON BETA v26.12.2308', tracked: true })
    assert.equal(git('rev-parse', 'refs/remotes/origin/release/beta-3527'), fetched)
    for (const [branch, ahead] of [['fix/14-unmerged', 1], ['fix/16-put-back', 1], ['fix/17-half', 2], ['fix/18-empty', 2], ['fix/19-picture', 1]]) {
      assert.deepEqual(state(branch), { state: 'OPEN, NO STATE LABEL', tracked: false })
      assert.equal(rows.find((r) => r.branch === `origin/${branch}`).ahead, ahead, branch)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Bug (#832): a copy run from /tmp, a link on macOS, printed nothing and exited 0, which reads as a clean sweep.
test('the report never ends in silence: by a linked path, outside the repository or with nothing fetched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-unshipped-'))
  try {
    const real = join(dir, 'real'), link = join(dir, 'link'), repo = join(dir, 'repo')
    mkdirSync(real); mkdirSync(repo); symlinkSync(real, link)
    copyFileSync(new URL('./unshipped-report.mjs', import.meta.url), join(real, 'unshipped-report.mjs'))
    execFileSync('git', ['init', '-q'], { cwd: repo })
    for (const cwd of [dir, repo]) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(link, 'unshipped-report.mjs')], { cwd, encoding: 'utf8' })
      assert.equal(status, 2, `${cwd}: ${stdout}${stderr}`)
      assert.match(stderr, /FAILED, nothing was checked/)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
