import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./preview-nonregression.mjs', import.meta.url))

function createRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-preview-nonreg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'beta')

  let counter = 0
  function commit(subject, file = null) {
    counter += 1
    const name = file ?? `file-${counter}.txt`
    writeFileSync(join(dir, name), `${counter}: ${subject}\n`, 'utf8')
    git('add', name)
    git(
      '-c', 'user.name=Preview Test',
      '-c', 'user.email=preview-test@example.invalid',
      '-c', 'commit.gpgSign=false',
      'commit', '-q', '-m', subject,
    )
    return git('rev-parse', 'HEAD')
  }

  function runGate(...args) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' })
  }

  function writeJson(relPath, data) {
    writeFileSync(join(dir, relPath), JSON.stringify(data, null, 2) + '\n', 'utf8')
    return join(dir, relPath)
  }

  return { dir, git, commit, runGate, writeJson }
}

test('clean carry-forward passes when every commit in prev is an ancestor of next', (t) => {
  const { git, commit, runGate } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'feat/1801-foam', base)
  const c1801 = commit('Fix #1801 shoreline foam')

  git('checkout', '-q', '-b', 'feat/1802-lamps', base)
  const c1802 = commit('Fix #1802 rover lamps')

  git('checkout', '-q', '-b', 'preview-prev', base)
  git('-c', 'user.name=Preview Test', '-c', 'user.email=preview-test@example.invalid', 'merge', '-q', '--no-ff', 'feat/1801-foam', '-m', 'Merge #1801')
  const prevSha = git('rev-parse', 'HEAD')

  // Advance beta, then build preview-next carrying forward #1801 and adding #1802.
  git('checkout', '-q', 'beta')
  const betaNext = commit('Beta cut v27.1.103')

  git('checkout', '-q', '-b', 'preview-next', betaNext)
  git('-c', 'user.name=Preview Test', '-c', 'user.email=preview-test@example.invalid', 'merge', '-q', '--no-ff', 'feat/1801-foam', '-m', 'Carry #1801')
  git('-c', 'user.name=Preview Test', '-c', 'user.email=preview-test@example.invalid', 'merge', '-q', '--no-ff', 'feat/1802-lamps', '-m', 'Add #1802')
  const nextSha = git('rev-parse', 'HEAD')

  const result = runGate('--prev', prevSha, '--next', nextSha)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /PREVIEW NON-REGRESSION PASS/)
  assert.ok(c1801 && c1802)
})

test('silent drop hard-fails with exit code 1 and names the dropped issue and commit', (t) => {
  const { dir, git, commit, runGate } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  commit('Fix #1801 shoreline foam')
  const droppedSha = commit('Fix #1807 rover beacon glow')
  const prevSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'preview-next', base)
  commit('Add #2099 new desert canyon')
  const nextSha = git('rev-parse', 'HEAD')

  const result = runGate('--prev', prevSha, '--next', nextSha, '--write-manifest', '.runtime/mira-live-manifest.json')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /PREVIEW NON-REGRESSION GATE FAILED/)
  assert.match(result.stderr, /#1807/)
  assert.match(result.stderr, new RegExp(droppedSha.slice(0, 9)))
  assert.match(result.stderr, /Fix #1807 rover beacon glow/)
  // Manifest must NOT be written when the gate fails.
  assert.equal(existsSync(join(dir, '.runtime/mira-live-manifest.json')), false)
})

test('explicit --allow-drop <id>:<reason> passes, logs the reason, and rejects missing reasons', (t) => {
  const { git, commit, runGate } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  const oldSha = commit('Fix #1807 legacy lens flare')
  const prevSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'preview-next', base)
  commit('Feat #2086 unified lens optics')
  const nextSha = git('rev-parse', 'HEAD')

  // Missing reason must hard-fail.
  assert.equal(runGate('--prev', prevSha, '--next', nextSha, '--allow-drop', '1807:').status, 1)
  assert.equal(runGate('--prev', prevSha, '--next', nextSha, '--allow-drop', '1807').status, 1)

  // Explicit reason passes and logs the reason.
  const okByIssue = runGate('--prev', prevSha, '--next', nextSha, '--allow-drop', '1807:replaced-by-2086')
  assert.equal(okByIssue.status, 0, okByIssue.stderr)
  assert.match(okByIssue.stdout, /ALLOWED DROP/)
  assert.match(okByIssue.stdout, /#1807/)
  assert.match(okByIssue.stdout, /replaced-by-2086/)

  // Explicit SHA prefix allow-drop also passes.
  const okBySha = runGate('--prev', prevSha, '--next', nextSha, '--allow-drop', `${oldSha.slice(0, 9)}:superseded-by-2086`)
  assert.equal(okBySha.status, 0, okBySha.stderr)
  assert.match(okBySha.stdout, /superseded-by-2086/)
})

test('superseded tip for same issue in manifest passes and forged unmerged manifest fails', (t) => {
  const { git, commit, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  commit('Fix #1807 shoreline foam v1')
  const prevSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'preview-next', base)
  const updatedSha = commit('Fix #1807 shoreline foam v2')
  const nextSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'unmerged-other', base)
  const unmergedSha = commit('Unmerged #1807 draft')

  const validManifest = writeJson('candidate-manifest.json', {
    name: 'NYE12',
    sha: nextSha,
    baseSha: base,
    builtAt: '2027-01-01T20:15:00.000Z',
    features: [
      { issue: 1807, pr: 2091, branch: 'fix/1807-shoreline-foam', sha: updatedSha, status: 'updated' },
    ],
    dropped: [],
  })

  const ok = runGate('--prev', prevSha, '--next', nextSha, '--manifest', validManifest)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /SUPERSEDED/)
  assert.match(ok.stdout, /#1807/)
  assert.match(ok.stdout, new RegExp(updatedSha.slice(0, 9)))

  // Manifest pointing to an unmerged SHA must fail loudly.
  const bogusManifest = writeJson('bogus-manifest.json', {
    name: 'NYE12',
    sha: nextSha,
    baseSha: base,
    builtAt: '2027-01-01T20:15:00.000Z',
    features: [
      { issue: 1807, pr: 2091, branch: 'fix/1807-shoreline-foam', sha: unmergedSha, status: 'updated' },
    ],
    dropped: [],
  })
  const bad = runGate('--prev', prevSha, '--next', nextSha, '--manifest', bogusManifest)
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /not an ancestor of --next/)
})

test('--write-manifest emits clean .runtime/mira-live-manifest.json schema on pass', (t) => {
  const { dir, git, commit, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  commit('Fix #1801 foam')
  commit('Fix #1807 legacy optics')
  const prevSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'preview-next', base)
  const updated1801 = commit('Fix #1801 foam v2')
  const added2086 = commit('Feat #2086 unified optics')
  const nextSha = git('rev-parse', 'HEAD')

  const inputManifest = writeJson('input-manifest.json', {
    name: 'NYE13',
    baseSha: base,
    features: [
      { issue: 1801, pr: 2080, branch: 'fix/1801-foam', sha: updated1801, status: 'updated' },
      { issue: 2086, pr: 2086, branch: 'feat/2086-optics', sha: added2086, status: 'added' },
    ],
  })

  const outRel = '.runtime/mira-live-manifest.json'
  const result = runGate(
    '--prev', prevSha,
    '--next', nextSha,
    '--base', base,
    '--name', 'NYE13',
    '--manifest', inputManifest,
    '--allow-drop', '1807:replaced-by-2086',
    '--write-manifest', outRel,
  )
  assert.equal(result.status, 0, result.stderr)

  const written = JSON.parse(readFileSync(join(dir, outRel), 'utf8'))
  assert.equal(written.name, 'NYE13')
  assert.equal(written.sha, nextSha)
  assert.equal(written.baseSha, base)
  assert.match(written.builtAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(written.features, [
    { issue: 1801, pr: 2080, branch: 'fix/1801-foam', sha: updated1801, status: 'updated' },
    { issue: 2086, pr: 2086, branch: 'feat/2086-optics', sha: added2086, status: 'added' },
  ])
  assert.deepEqual(written.dropped, [
    { issue: 1807, reason: 'replaced-by-2086' },
  ])
})

test('previous-roll manifest enriches commits lacking #issue in subject and standalone --write-manifest derives range features', (t) => {
  const { dir, git, commit, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  const untaggedSha = commit('refine rim glow falloff')
  const prevSha = git('rev-parse', 'HEAD')

  const prevManifest = writeJson('prev-manifest.json', {
    name: 'NYE11',
    sha: prevSha,
    baseSha: base,
    builtAt: '2027-01-01T19:00:00.000Z',
    features: [
      { issue: 1912, pr: 2070, branch: 'fix/1912-rim-glow', sha: untaggedSha, status: 'added' },
    ],
    dropped: [],
  })

  git('checkout', '-q', '-b', 'preview-next', base)
  const nextFeature = commit('Feat #2095 night fog pass')
  const nextSha = git('rev-parse', 'HEAD')

  // Silent drop of untagged commit is identified as #1912 via previous manifest.
  const fail = runGate('--prev', prevSha, '--next', nextSha, '--manifest', prevManifest)
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /#1912/)
  assert.match(fail.stderr, new RegExp(untaggedSha.slice(0, 9)))

  // Allowing drop by #1912 succeeds and writes derived features for base..next.
  const outRel = '.runtime/derived-manifest.json'
  const pass = runGate(
    '--prev', prevSha,
    '--next', nextSha,
    '--base', base,
    '--name', 'NYE14',
    '--manifest', prevManifest,
    '--allow-drop', '1912:reverted-pending-shader-fix',
    '--write-manifest', outRel,
  )
  assert.equal(pass.status, 0, pass.stderr)
  const written = JSON.parse(readFileSync(join(dir, outRel), 'utf8'))
  assert.equal(written.name, 'NYE14')
  assert.equal(written.sha, nextSha)
  assert.equal(written.baseSha, base)
  assert.deepEqual(written.features, [
    { issue: 2095, pr: null, branch: null, sha: nextFeature, status: 'added' },
  ])
  assert.deepEqual(written.dropped, [
    { issue: 1912, reason: 'reverted-pending-shader-fix' },
  ])
})
