// The unshipped-work report's state of a branch (AGENTS.md, "Nothing built is left unshipped in silence").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareBetaVersion, isBetaLedgerRef, issueOf, parseLatestBetaRow, pickLatestLiveBeta, piles, stateOf } from './unshipped-report.mjs'

const open = (...labels) => ({ state: 'OPEN', labels })
const closed = (...labels) => ({ state: 'CLOSED', labels })

// Bug: a closed issue that kept a state label hid an unmerged branch (#284 with needs-owner, issue 635).
test('a closed issue never accounts for a branch, whatever labels it kept', () => {
  assert.deepEqual(stateOf(284, closed('needs-owner'), null), { state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false })
  assert.equal(stateOf(20, open('built-unshipped'), null).tracked, true)
  assert.equal(stateOf(20, open('graphics'), null).state, 'OPEN, NO STATE LABEL')
})

// Bug: since betas ship from release branches, work in the live beta showed as untracked or unshipped.
test('a branch in the live beta is accounted for, and a stale built-unshipped issue is flagged', () => {
  assert.deepEqual(stateOf(646, open('graphics'), 'v26.12.1204'), { state: 'ON BETA v26.12.1204', tracked: true })
  assert.equal(stateOf(613, open('built-unshipped'), 'v26.12.1204').state, 'ON BETA v26.12.1204, ISSUE SAYS BUILT-UNSHIPPED')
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

// Bug: a new release branch still carries the last beta's record, so work merged to it for the next
// beta was reported as already live (release/beta-3527, #832).
test('work merged for the next beta is accounted for but not called live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-unshipped-'))
  try {
    const bin = join(dir, 'bin'), repo = join(dir, 'repo')
    mkdirSync(bin); mkdirSync(join(repo, 'release-notes'), { recursive: true })
    const issue = (number) => ({ number, state: 'OPEN', title: '', labels: [{ name: 'graphics' }] })
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify([11, 12, 13, 14].map(issue))}'\n`, { mode: 0o755 })
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
    const commit = (file, text) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
    const remote = (branch, at) => git('update-ref', `refs/remotes/origin/${branch}`, at)
    git('init', '-q')
    remote('main', commit('game', 'base'))
    const shipped = commit('live', 'in the beta'); remote('fix/11-live', shipped)
    const recorded = commit('release-notes/betas.tsv', `v26.12.2308\ttag\t${shipped}\t2026-12-23 14:07 PST\n`)
    remote('release/beta-3526', recorded); remote('feat/12-just-cut', recorded)
    const next = commit('next', 'merged for the next beta'); remote('fix/13-next', next); remote('release/beta-3527', next)
    remote('fix/14-unmerged', commit('later', 'on no release branch'))
    const rows = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./unshipped-report.mjs', import.meta.url)), '--all', '--json'], { cwd: repo, env, encoding: 'utf8' }))
    const state = (branch) => { const { state, tracked } = rows.find((r) => r.branch === `origin/${branch}`); return { state, tracked } }
    assert.deepEqual(state('fix/11-live'), { state: 'ON BETA v26.12.2308', tracked: true })
    assert.deepEqual(state('feat/12-just-cut'), { state: 'ON BETA v26.12.2308', tracked: true })
    assert.deepEqual(state('fix/13-next'), { state: 'ON release/beta-3527, NOT LIVE YET', tracked: true })
    assert.deepEqual(state('fix/14-unmerged'), { state: 'OPEN, NO STATE LABEL', tracked: false })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Bug (23 December 2026): issue 863 had 19 unshipped branches and nothing said so.
test('an issue with a pile of branches ahead of the trunk is named, shipped ones not counted', () => {
  const row = (issue, extra = {}) => ({ issue, beta: null, next: null, ...extra })
  const rows = [...Array(5).fill(row(863)), ...Array(4).fill(row(542)), ...Array(3).fill(row(820)), ...Array(9).fill(row(747, { beta: 'v26.12.2312' })), row(null)]
  assert.deepEqual(piles(rows), [{ issue: 863, count: 5 }, { issue: 542, count: 4 }])
})

// Bug (23 December 2026): measured against main the sweep showed 1,114 unmerged branches when 98 were
// unshipped; shipped branches were never listed for deletion; a preview branch was the only place 34
// branches met; and a sweep with unaccounted branches still exited 0.
test('the sweep measures against the trunk, lists shipped branches, names a preview that holds work, and fails only on unaccounted branches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-unshipped-'))
  try {
    const bin = join(dir, 'bin'), repo = join(dir, 'repo')
    mkdirSync(bin); mkdirSync(join(repo, 'release-notes'), { recursive: true })
    const issue = (number, label) => ({ number, state: 'OPEN', title: '', labels: [{ name: label }] })
    const gh = (...issues) => writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify(issues)}'\n`, { mode: 0o755 })
    const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
    const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim()
    const commit = (file, text) => { writeFileSync(join(repo, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD') }
    const remote = (branch, at) => git('update-ref', `refs/remotes/origin/${branch}`, at)
    git('init', '-q')
    remote('main', commit('game', 'base'))
    const shipped = commit('live', 'in the beta'); remote('fix/11-live', shipped)
    remote('release/beta-3531', commit('release-notes/betas.tsv', `v26.12.2312\ttag\t${shipped}\t2026-12-23 20:34 PST\n`))
    const slices = ['a', 'b', 'c', 'd'].map((s) => { const at = commit(`slice-${s}`, s); remote(`feat/20-${s}`, at); return at })
    remote('fix/14-unlabelled', commit('later', 'no state label'))
    git('checkout', '-q', slices[0])
    remote('preview/1223-everything', commit('only-here', 'a commit on no other branch'))
    const report = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./unshipped-report.mjs', import.meta.url)), ...args], { cwd: repo, env, encoding: 'utf8' })

    gh(issue(11, 'graphics'), issue(14, 'graphics'), issue(20, 'built-unshipped'))
    const sweep = report('--check')
    assert.match(sweep.stdout, /origin\/main is 2 commits behind release\/beta-3531/)
    assert.match(sweep.stdout, /1 shipped branches are still on the remote/)
    assert.match(sweep.stdout, /one collector branch each: #20 \(4\)/)
    assert.match(sweep.stdout, /preview\/1223-everything is not a home for work: it joins 1 unshipped branch \(feat\/20-a\) and holds 1 commit found on no other branch\./)
    assert.equal(sweep.status, 1)
    assert.match(sweep.stderr, /FAILED, 2 branches ahead of the trunk with no issue number or no state label: /)
    assert.match(sweep.stderr, /fix\/14-unlabelled/)
    assert.match(sweep.stderr, /preview\/1223-everything/)
    assert.doesNotMatch(sweep.stderr, /feat\/20-|fix\/11-live/)
    assert.equal(report('--shipped').stdout, `fix/11-live\t${shipped}\n`)

    // Labelled, and the preview reduced to a view of other branches: the sweep passes, shipped pile and all.
    gh(issue(11, 'graphics'), issue(14, 'built-unshipped'), issue(20, 'built-unshipped'))
    remote('preview/1223-everything', slices[1])
    const clean = report('--check')
    assert.equal(clean.status, 0, clean.stderr)
    assert.match(clean.stdout, /1 shipped branches are still on the remote/)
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
