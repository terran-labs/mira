// The notes ship as the version release.sh is about to use, or the release stops before
// anything is built. On 22 November notes renamed from v26.11.2121 to v26.11.2200 (the Pacific
// date rolled over) kept the old heading and frozen link; only publishing, after the release
// went live, refused them. Run: node --test.
import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LAST_SYN3H_VERSION, REQUIRED_SECTIONS, linkedVersions, missingSections, renameNotes, renderNotes, unshippedNotes, versionProblems } from './release-notes.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoNotesRoot = join(here, '..', 'release-notes')
const notesFor = (v, link = v, { omit = [] } = {}) => {
  const sections = [
    ['The story so far', 'The release came together cleanly.'],
    ['Features', '- A new island path.'],
    ['Fixes', '- Smoother steering on slopes.'],
    ['Handling', '- Vehicles drive as before.'],
    ['Play', `This exact version stays playable at https://mira.cc/?v=${link}, whatever ships after it.\nSee https://github.com/terran-labs/mira/releases/tag/v${link}.`],
    ['Performance', '- Steady frame cost at medium graphics.'],
    ['Known issues', '- A player on a version before v26.11.2118 is treated as hidden.'],
  ].filter(([name]) => !omit.includes(name))
  return `## Mira v${v}\n\nA deck line.\n\nReleased at 6:00am Pacific.\n\n${sections.map(([name, body]) => `### ${name}\n\n${body}`).join('\n\n')}\n`
}
const digestFor = () => 'A deck\n\n- A point.\n- Another point.\n'

test('versions released as Syn3h keep their heading; later versions must say Mira', () => { // rename-keep
  const old = LAST_SYN3H_VERSION.slice(1), legacy = (v) => notesFor(v).replace('## Mira', '## Syn3h') // rename-keep
  assert.deepEqual(versionProblems(old, legacy(old), digestFor()), [])
  assert.deepEqual(versionProblems(old, notesFor(old), digestFor()), [])
  assert.equal(versionProblems('27.1.100', legacy('27.1.100'), digestFor()).length, 1)
})

test('heading, every version-bearing link and the player digest must name the version', () => {
  assert.deepEqual(versionProblems('v26.11.2200', notesFor('26.11.2200'), digestFor()), [])
  // Prose naming an older version is fine: only the heading and links must be this release's.
  assert.deepEqual(linkedVersions(notesFor('26.11.2200')), ['26.11.2200', '26.11.2200'])
  // The 22 November file: renamed, heading and link left behind.
  const stale = versionProblems('v26.11.2200', notesFor('26.11.2121'), digestFor())
  assert.ok(stale.some((p) => p.includes('heading is "## Mira v26.11.2121"')), stale.join('; '))
  assert.equal(stale.filter((p) => p.includes('link version 26.11.2121')).length, 2)
  const heading = notesFor('26.11.2200').replace('## Mira v26.11.2200', '## Mira v26.11.2121')
  assert.deepEqual(versionProblems('26.11.2200', heading, digestFor()), ['the notes\' heading is "## Mira v26.11.2121", not "## Mira v26.11.2200"'])
  assert.deepEqual(versionProblems('v26.11.2200', notesFor('26.11.2200', '26.11.2121').replace('releases/tag/v26.11.2121', 'releases/tag/v26.11.2200'), digestFor()), ['the notes link version 26.11.2121, not 26.11.2200'])
  assert.deepEqual(versionProblems('v26.11.2200', notesFor('26.11.2200'), null), ['no player digest at release-notes/player/v26.11.2200.md'])
  assert.deepEqual(versionProblems('v26.11.2200', null, 'A deck\n\n- One.\n- See https://mira.cc/?v=26.11.2121\n'), ['no release notes at release-notes/releases/v26.11.2200.md', 'the player digest links version 26.11.2121, not 26.11.2200'])
  // Player digest rules (under 70 char summary, 2 to 5 bullets, no banned words) fail check immediately.
  assert.ok(versionProblems('v26.11.2200', notesFor('26.11.2200'), `${'a'.repeat(70)}\n\n- One.\n- Two.\n`).some((p) => p.includes('under 70 characters')))
  assert.ok(versionProblems('v26.11.2200', notesFor('26.11.2200'), 'Short deck\n\n- Only one.\n').some((p) => p.includes('two to five')))
  assert.ok(versionProblems('v26.11.2200', notesFor('26.11.2200'), 'Short deck\n\n- 1.\n- 2.\n- 3.\n- 4.\n- 5.\n- 6.\n').some((p) => p.includes('two to five')))
  assert.ok(versionProblems('v26.11.2200', notesFor('26.11.2200'), 'Short deck\n\n- Fires lasers.\n- Two.\n').some((p) => p.includes('wording rule')))
  // An "(AI Generated)" line before the heading is allowed, as for publishing.
  assert.deepEqual(versionProblems('v26.11.2200', '(AI Generated)\n\n' + notesFor('26.11.2200'), digestFor()), [])
})

function notesDir() {
  const root = mkdtempSync(join(tmpdir(), 'mira-notes-'))
  mkdirSync(join(root, 'releases')); mkdirSync(join(root, 'player'))
  writeFileSync(join(root, 'history.tsv'), '')
  return root
}

function checkNotes(root, version) {
  return spawnSync(process.execPath, [join(here, 'release-notes.mjs'), 'check', version], {
    encoding: 'utf8', env: { ...process.env, MIRA_RELEASE_NOTES_DIR: root },
  })
}

test('a train\'s notes are unused versions newer than every used one; an old stray is not', () => {
  const root = notesDir()
  try {
    for (const v of ['26.11.1907', '26.11.2121']) writeFileSync(join(root, 'releases', `v${v}.md`), notesFor(v))
    assert.deepEqual(unshippedNotes(['v26.11.2120', 'v26.11.2000'], join(root, 'releases')), ['v26.11.2121'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('rename moves both files and rewrites the heading and links in one step, and refuses used versions', () => {
  const root = notesDir(), releases = join(root, 'releases'), player = join(root, 'player')
  try {
    writeFileSync(join(releases, 'v26.11.2121.md'), notesFor('26.11.2121') + '\nTrain 26.11.2121 notes.\n')
    writeFileSync(join(player, 'v26.11.2121.md'), digestFor())
    const leftover = renameNotes('v26.11.2121', 'v26.11.2200', { known: ['v26.11.2120'], releases, player })
    assert.ok(!existsSync(join(releases, 'v26.11.2121.md')) && !existsSync(join(player, 'v26.11.2121.md')))
    const notes = readFileSync(join(releases, 'v26.11.2200.md'), 'utf8')
    assert.deepEqual(versionProblems('v26.11.2200', notes, readFileSync(join(player, 'v26.11.2200.md'), 'utf8')), [])
    assert.match(notes, /before v26\.11\.2118/, 'prose naming another version is left as written')
    assert.equal(leftover.length, 1, 'a prose mention of the old number is reported, not rewritten')
    assert.match(leftover[0], /Train 26\.11\.2121 notes/)
    // A version already used is never renamed to or from.
    writeFileSync(join(releases, 'v26.11.2300.md'), notesFor('26.11.2300')); writeFileSync(join(player, 'v26.11.2300.md'), digestFor())
    assert.throws(() => renameNotes('v26.11.2300', 'v26.11.2301', { known: ['v26.11.2300'], releases, player }), /already used/)
    assert.throws(() => renameNotes('v26.11.2300', 'v26.11.2120', { known: ['v26.11.2120'], releases, player }), /already used/)
    assert.throws(() => renameNotes('v26.11.2300', 'v26.11.2200', { known: [], releases, player }), /already exists/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the check command fails with the fix named: rename a train\'s notes to the version shipping', () => {
  const root = notesDir()
  try {
    // A train's notes, far newer than any real tag, written for the day before.
    writeFileSync(join(root, 'releases', 'v27.1.121.md'), notesFor('27.1.121'))
    writeFileSync(join(root, 'player', 'v27.1.121.md'), digestFor())
    const missing = checkNotes(root, 'v27.1.201')
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /Fix: node tools\/release-notes\.mjs rename v27\.1\.121 v27\.1\.201/)
    // Renamed by hand, contents left: the heading and link are named, before anything is built.
    writeFileSync(join(root, 'releases', 'v27.1.201.md'), notesFor('27.1.121'))
    writeFileSync(join(root, 'player', 'v27.1.201.md'), digestFor())
    const stale = checkNotes(root, 'v27.1.201')
    assert.equal(stale.status, 1)
    assert.match(stale.stderr, /heading is "## Mira v27\.1\.121"/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the check command requires a valid daily summary for the version\'s Pacific date', () => {
  const root = notesDir()
  try {
    const version = '27.1.201'
    writeFileSync(join(root, 'releases', `v${version}.md`), notesFor(version))
    writeFileSync(join(root, 'player', `v${version}.md`), digestFor())

    const legacy = checkNotes(root, `v${version}`)
    assert.equal(legacy.status, 0, legacy.stderr)
    assert.equal(legacy.stdout.trim(), `Notes and player digest name v${version}`)

    const days = join(root, 'days')
    mkdirSync(days)
    const empty = checkNotes(root, `v${version}`)
    assert.equal(empty.status, 1)
    assert.match(empty.stderr, /No day summary for 2027-01-02/)

    const summary = 'Your tyres hold the sand on tight turns.\n'
    writeFileSync(join(days, '2027-01-01.md'), summary)

    const missing = checkNotes(root, `v${version}`)
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /No day summary for 2027-01-02/)

    const path = join(days, '2027-01-02.md')
    writeFileSync(path, '')
    const malformed = checkNotes(root, `v${version}`)
    assert.equal(malformed.status, 1)
    assert.match(malformed.stderr, /Day summary .*2027-01-02\.md is not ready/)

    writeFileSync(path, summary)
    const valid = checkNotes(root, `v${version}`)
    assert.equal(valid.status, 0, valid.stderr)
    assert.match(valid.stdout, /daily summary is ready/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('missing required sections fail check and renderNotes together, naming every missing section at once', () => {
  const version = '26.12.2311'
  const omit = ['Features', 'Handling', 'Play', 'Performance']
  const incomplete = notesFor(version, version, { omit })
  assert.deepEqual(missingSections(incomplete, `v${version}`), omit)

  const problems = versionProblems(`v${version}`, incomplete, digestFor())
  assert.deepEqual(problems, omit.map((name) => `the notes are missing "### ${name}"`))

  const root = notesDir()
  try {
    writeFileSync(join(root, 'releases', `v${version}.md`), incomplete)
    writeFileSync(join(root, 'player', `v${version}.md`), digestFor())
    const run = checkNotes(root, `v${version}`)
    assert.equal(run.status, 1)
    for (const name of omit) assert.match(run.stderr, new RegExp(`missing "### ${name}"`))
  } finally { rmSync(root, { recursive: true, force: true }) }

  // A commented-out heading does not count as present.
  const commented = notesFor(version, version, { omit: ['Features'] }) + '\n<!-- ### Features -->\n'
  assert.deepEqual(missingSections(commented, `v${version}`), ['Features'])

  // Beta and production agree with check on Play and every other required section.
  const prodRow = { version: `v${version}`, milestone: 'm-2311', commit: 'abc1234', time: '2026-12-23 06:00 PST', channel: 'production' }
  const betaRow = { version: `v${version}`, milestone: 'm-2311', commit: 'abc1234', time: '2026-12-23 06:00 PST', channel: 'beta' }
  const prodText = notesFor(version).replace('Released at 6:00am Pacific.', 'Public release at 6:00am Pacific on 23 December 2026, live at https://mira.cc/.')
  const betaText = notesFor(version).replace('Released at 6:00am Pacific.\n\n', '')
  assert.equal(renderNotes(prodText, prodRow).includes('### Play'), true)
  assert.equal(renderNotes(betaText, betaRow).includes('### Play'), true)
  for (const [text, row] of [[prodText, prodRow], [betaText, betaRow]]) {
    const stripped = text.replace(/### Features[\s\S]*?(?=### Fixes)/, '').replace(/### Play[\s\S]*?(?=### Performance)/, '')
    assert.throws(() => renderNotes(stripped, row), (err) => {
      assert.match(err.message, /missing "### Features"/)
      assert.match(err.message, /missing "### Play"/)
      return true
    })
  }
})

test('the newest beta notes pass check and renderNotes consistently', () => {
  const betas = readFileSync(join(repoNotesRoot, 'betas.tsv'), 'utf8')
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('\t')[0])
  const newestBeta = betas.at(-1)
  assert.ok(newestBeta, 'betas.tsv has at least one beta')

  const run = spawnSync(process.execPath, [join(here, 'release-notes.mjs'), 'check', newestBeta], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)

  const betaText = readFileSync(join(repoNotesRoot, 'releases', `${newestBeta}.md`), 'utf8')
  assert.deepEqual(missingSections(betaText, newestBeta, 'beta'), [])
  const rendered = renderNotes(betaText, { version: newestBeta, channel: 'beta' })
  for (const name of REQUIRED_SECTIONS) assert.ok(rendered.includes(`### ${name}`), `rendered ${newestBeta} includes ### ${name}`)
})

test('release.sh prints its version and checks the notes first, in every mode, before anything is built', () => {
  const source = readFileSync(join(here, 'release.sh'), 'utf8')
  const lines = source.split('\n')
  const at = (needle) => lines.findIndex((l) => l.includes(needle))
  const check = at('node tools/release-notes.mjs check "$CALVER"')
  assert.ok(check > 0)
  assert.ok(!lines[check].startsWith(' '), 'the check is not inside a dry-run or release-only branch')
  assert.ok(at('echo "Version: $CALVER"') < check)
  assert.equal(at('for _section in'), -1, 'release.sh delegates required section checks to release-notes.mjs check')
  for (const later of ['"$WRANGLER" whoami', 'r2-preflight', '# --- Freeze', 'tools/promote-stable.sh "release-$N: $NOTE"']) assert.ok(check < at(later), `the notes check runs before ${later}`)
})
