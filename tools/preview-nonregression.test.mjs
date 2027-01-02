import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./preview-nonregression.mjs', import.meta.url))

function createRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-preview-nonreg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const git = (args, env = {}) => execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  }).trim()
  git(['init', '-q', '-b', 'beta'])

  let counter = 0
  function commit(subject, opts = {}) {
    counter += 1
    const relPath = opts.file ?? `file-${counter}.txt`
    const fullPath = join(dir, relPath)
    mkdirSync(dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, opts.content ?? `${counter}: ${subject}\n`, 'utf8')
    git(['add', relPath])
    const env = {}
    if (opts.date) {
      env.GIT_AUTHOR_DATE = opts.date
      env.GIT_COMMITTER_DATE = opts.date
    }
    git([
      '-c', 'user.name=Preview Test',
      '-c', 'user.email=preview-test@example.invalid',
      '-c', 'commit.gpgSign=false',
      'commit', '-q', '-m', subject,
    ], env)
    return git(['rev-parse', 'HEAD'])
  }

  function mergeNoFf(branch, message) {
    git([
      '-c', 'user.name=Preview Test',
      '-c', 'user.email=preview-test@example.invalid',
      '-c', 'commit.gpgSign=false',
      'merge', '-q', '--no-ff', branch, '-m', message,
    ])
    return git(['rev-parse', 'HEAD'])
  }

  function runGate(...args) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' })
  }

  function writeJson(relPath, data) {
    writeFileSync(join(dir, relPath), JSON.stringify(data, null, 2) + '\n', 'utf8')
    return join(dir, relPath)
  }

  return { dir, git: (...args) => git(args), commit, mergeNoFf, runGate, writeJson }
}

test('clean carry-forward passes when every commit in prev is an ancestor of next', (t) => {
  const { git, commit, mergeNoFf, runGate } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'feat/1801-foam', base)
  const c1801 = commit('Fix #1801 shoreline foam')

  git('checkout', '-q', '-b', 'feat/1802-lamps', base)
  const c1802 = commit('Fix #1802 rover lamps')

  git('checkout', '-q', '-b', 'preview-prev', base)
  const prevSha = mergeNoFf('feat/1801-foam', 'Merge #1801')

  // Advance beta, then build preview-next carrying forward #1801 and adding #1802.
  git('checkout', '-q', 'beta')
  const betaNext = commit('Beta cut v27.1.103')

  git('checkout', '-q', '-b', 'preview-next', betaNext)
  mergeNoFf('feat/1801-foam', 'Carry #1801')
  const nextSha = mergeNoFf('feat/1802-lamps', 'Add #1802')

  const result = runGate('--prev', prevSha, '--next', nextSha)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Unpushed Local Work Audit/)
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

test('unpushed local branch sweep catches missing recent feat/fix branches unless merged, held, or ignoredLocal', (t) => {
  const { git, commit, mergeNoFf, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release')

  // Simulate an old unpushed branch (>48h old): must NOT block.
  git('checkout', '-q', '-b', 'feat/1001-ancient-experiment', base)
  commit('Ancient #1001 experiment', { date: '2025-01-01T00:00:00Z' })

  // Simulate a recent unpushed local branch like NYE13's #2002 miss.
  git('checkout', '-q', '-b', 'feat/2002-rey-dune-ceramic-suit', base)
  const sha2002 = commit('Feat #2002 Dune Ceramic suit', {
    file: 'src/vehicles/rey/suitColors.ts',
    content: 'export const SUIT_THEME = "DUNE_CERAMIC"\n',
  })

  // Simulate a recent fix branch that IS pushed to origin/fix/... with 0 commits ahead: must NOT block.
  git('checkout', '-q', '-b', 'fix/1999-already-pushed', base)
  const pushedSha = commit('Fix #1999 already pushed')
  git('update-ref', 'refs/remotes/origin/fix/1999-already-pushed', pushedSha)

  // Simulate a recent fix branch that IS ahead of origin/fix/... by 1 commit: MUST block unless accounted for.
  git('checkout', '-q', '-b', 'fix/2010-ahead-of-origin', base)
  const originTip = commit('Fix #2010 initial')
  git('update-ref', 'refs/remotes/origin/fix/2010-ahead-of-origin', originTip)
  const aheadTip = commit('Fix #2010 unpushed polish')

  git('checkout', '-q', '-b', 'preview-prev', base)
  const prevSha = commit('Fix #1801 baseline')

  git('checkout', '-q', '-b', 'preview-next', prevSha)
  const nextSha = commit('Feat #2088 desert dust')

  // Without accounting for feat/2002 and fix/2010, gate MUST hard-fail and print the audit section.
  const fail = runGate('--prev', prevSha, '--next', nextSha)
  assert.equal(fail.status, 1)
  assert.match(fail.stdout, /=== Unpushed Local Work Audit \(last 48h\) ===/)
  assert.match(fail.stdout, /feat\/2002-rey-dune-ceramic-suit/)
  assert.match(fail.stdout, new RegExp(sha2002.slice(0, 9)))
  assert.match(fail.stdout, /fix\/2010-ahead-of-origin/)
  assert.match(fail.stdout, new RegExp(aheadTip.slice(0, 9)))
  assert.doesNotMatch(fail.stdout, /feat\/1001-ancient-experiment/)
  assert.doesNotMatch(fail.stdout, /fix\/1999-already-pushed/)
  assert.match(fail.stderr, /UNPUSHED LOCAL WORK GATE FAILED/)

  // Accounting for them in manifest.held and manifest.ignoredLocal passes cleanly.
  const accountedManifest = writeJson('accounted.json', {
    name: 'NYE14',
    sha: nextSha,
    baseSha: base,
    features: [],
    held: [
      { issue: 2002, branch: 'feat/2002-rey-dune-ceramic-suit', reason: 'awaiting final frame check' },
    ],
    ignoredLocal: [
      { branch: 'fix/2010-ahead-of-origin', reason: 'local scratch polish not ready for preview' },
    ],
  })
  const okAccounted = runGate('--prev', prevSha, '--next', nextSha, '--manifest', accountedManifest)
  assert.equal(okAccounted.status, 0, okAccounted.stderr)
  assert.match(okAccounted.stdout, /HELD\s+feat\/2002-rey-dune-ceramic-suit/)
  assert.match(okAccounted.stdout, /IGNORED\s+fix\/2010-ahead-of-origin/)

  // Merging feat/2002 into preview-next clears it as MERGED even without held.
  git('checkout', '-q', 'preview-next')
  const mergedNext = mergeNoFf('feat/2002-rey-dune-ceramic-suit', 'Merge #2002 Dune Ceramic suit')
  const onlyIgnore2010 = writeJson('ignore-2010.json', {
    name: 'NYE14',
    sha: mergedNext,
    baseSha: base,
    features: [],
    ignoredLocal: ['fix/2010-ahead-of-origin'],
  })
  const okMerged = runGate('--prev', prevSha, '--next', mergedNext, '--manifest', onlyIgnore2010)
  assert.equal(okMerged.status, 0, okMerged.stderr)
  assert.match(okMerged.stdout, /MERGED\s+feat\/2002-rey-dune-ceramic-suit/)
})

test('manifest verifyFiles and verifyPatterns enforce key visual/symbol replacements in --next tree', (t) => {
  const { git, commit, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release', {
    file: 'src/vehicles/rey/suitColors.ts',
    content: 'export const SUIT_THEME = "DARK_CHUNKY_ARMOR"\n',
  })

  git('checkout', '-q', '-b', 'preview-prev', base)
  const prevSha = commit('Fix #1795 dark chunky armor', {
    file: 'src/vehicles/rey/suitColors.ts',
    content: 'export const SUIT_THEME = "DARK_CHUNKY_ARMOR"\n',
  })

  git('checkout', '-q', '-b', 'preview-next', prevSha)
  const sha2002 = commit('Feat #2002 Dune Ceramic suit', {
    file: 'src/vehicles/rey/suitColors.ts',
    content: 'export const SUIT_THEME = "DUNE_CERAMIC"\n',
  })
  const nextSha = git('rev-parse', 'HEAD')

  // Valid assertions pass against preview-next.
  const goodManifest = writeJson('good-assertions.json', {
    name: 'NYE14',
    sha: nextSha,
    baseSha: base,
    features: [
      {
        issue: 2002,
        pr: 2101,
        branch: 'feat/2002-rey-dune-ceramic-suit',
        sha: sha2002,
        status: 'added',
        verifyFiles: ['src/vehicles/rey/suitColors.ts'],
        verifyPatterns: [
          {
            file: 'src/vehicles/rey/suitColors.ts',
            pattern: 'DUNE_CERAMIC',
            regex: 'SUIT_THEME\\s*=\\s*"DUNE_CERAMIC"',
            notPattern: 'DARK_CHUNKY_ARMOR',
            notRegex: 'CHUNKY_ARMOR',
          },
        ],
      },
    ],
  })
  const ok = runGate('--prev', prevSha, '--next', nextSha, '--manifest', goodManifest)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, /MANIFEST ASSERTIONS PASS: 2 check\(s\)/)

  // Missing file assertion hard-fails.
  const missingFileManifest = writeJson('missing-file.json', {
    name: 'NYE14',
    sha: nextSha,
    baseSha: base,
    features: [
      {
        issue: 2002,
        sha: sha2002,
        verifyFiles: ['src/vehicles/rey/nonexistent.ts'],
      },
    ],
  })
  const failFile = runGate('--prev', prevSha, '--next', nextSha, '--manifest', missingFileManifest)
  assert.equal(failFile.status, 1)
  assert.match(failFile.stderr, /MANIFEST TREE ASSERTION GATE FAILED/)
  assert.match(failFile.stderr, /nonexistent\.ts/)

  // Broken replacement (old symbol still present or new symbol missing) hard-fails.
  git('checkout', '-q', '-b', 'preview-regressed', nextSha)
  commit('Accidentally clobber suitColors during merge', {
    file: 'src/vehicles/rey/suitColors.ts',
    content: 'export const SUIT_THEME = "DARK_CHUNKY_ARMOR"\n',
  })
  const regressedSha = git('rev-parse', 'HEAD')

  const failPattern = runGate('--prev', prevSha, '--next', regressedSha, '--manifest', goodManifest)
  assert.equal(failPattern.status, 1)
  assert.match(failPattern.stderr, /MANIFEST TREE ASSERTION GATE FAILED/)
  assert.match(failPattern.stderr, /missing required pattern "DUNE_CERAMIC"/)
  assert.match(failPattern.stderr, /forbidden pattern still present "DARK_CHUNKY_ARMOR"/)
})

test('--write-manifest emits clean .runtime/mira-live-manifest.json schema on pass', (t) => {
  const { dir, git, commit, runGate, writeJson } = createRepo(t)
  const base = commit('base beta release')

  git('checkout', '-q', '-b', 'preview-prev', base)
  commit('Fix #1801 foam')
  commit('Fix #1807 legacy optics')
  const prevSha = git('rev-parse', 'HEAD')

  git('checkout', '-q', '-b', 'preview-next', base)
  const updated1801 = commit('Fix #1801 foam v2', { file: 'src/water/foam.ts', content: 'export const FOAM = 2\n' })
  const added2086 = commit('Feat #2086 unified optics')
  const nextSha = git('rev-parse', 'HEAD')

  const inputManifest = writeJson('input-manifest.json', {
    name: 'NYE13',
    baseSha: base,
    features: [
      {
        issue: 1801,
        pr: 2080,
        branch: 'fix/1801-foam',
        sha: updated1801,
        status: 'updated',
        verifyFiles: ['src/water/foam.ts'],
        verifyPatterns: [{ file: 'src/water/foam.ts', pattern: 'FOAM = 2' }],
      },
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
    {
      issue: 1801,
      pr: 2080,
      branch: 'fix/1801-foam',
      sha: updated1801,
      status: 'updated',
      verifyFiles: ['src/water/foam.ts'],
      verifyPatterns: [{ file: 'src/water/foam.ts', pattern: 'FOAM = 2' }],
    },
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
