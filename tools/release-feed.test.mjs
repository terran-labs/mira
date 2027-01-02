// The in-game Updates feed never shows players a banned or hidden word, and its Changes list
// keeps only changes to the game. Bug caught (25 Nov 2026): beta v26.11.2503's Changes showed
// "Dimensional portal: the creator's sign-in, revealed by five taps on the version label", a
// commit subject, and about half the list was tooling and checks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFeed, buildFeeds, feedInputs, forPlayers, parseDaySummary, parseWeeklyVideos, requireDaySummary, requireDigest, weekKey } from './release-feed.mjs'
import { bannedWords } from './lib/public-words.mjs'

const LEAK = "Dimensional portal: the creator's sign-in, revealed by five taps on the version label"

test('the Changes list drops hidden-sign-in subjects, tools and checks, and keeps game changes', () => {
  for (const title of [
    LEAK,
    'Version label: Updates opens at once on every tap; the hidden gesture counts over the open sheet',
    "release.sh: a beta warns about production's secrets, a promote requires them",
    "creator-key: mark the owner's local config path as kept",
    'about-updates: check the Updates view by day, and wait on the sheet, not a delay',
    'Lobby sheets check waits for the settled ring',
    'Dev server: answer the analytics reports at /e',
    'Release feed: one git log per build, and a dev server builds it once',
    'Record v26.11.2502 beta (m-welcome-2502, 20261125-184635-7dceeaff)',
    'Measure the gear list\'s circles once the drum has stopped turning',
    'Ask what gear-wired sees while driving once the captured-cursor fade ends',
    'Lobby pictures in one command: tools/lobby-captures.mjs',
    'Water tools: window.mira, not the old window.syn3h name', // rename-keep: a subject the feed must drop
    'Updates feed: players see only game changes, never a banned or hidden word',
    'Version label gesture: a tap inside the label counts whatever is under it, links included',
    'Share card built, not tracked: the build renders it into dist/brand/share-<hash>.png',
    'Ship the physics engine\'s WebAssembly as its own file',
  ]) assert.equal(forPlayers(title), false, title)
  for (const title of [
    'Skip vehicles across water, and make the wake behind them easy to see',
    'Drop the dark halo under the minimap\'s arrows',
    'During a move the veil says only the move\'s own lines',
    'Fireworks seen by day and across the map',
  ]) assert.equal(forPlayers(title), true, title)
})

test('banned words are found in any text, the notes words and the hidden ones', () => {
  assert.deepEqual(bannedWords(LEAK), ['portal', 'sign-in', 'revealed', 'five taps'])
  assert.deepEqual(bannedWords('Skip vehicles across water'), [])
  assert.deepEqual(bannedWords('Weapons and CREATOR_KEY_SHA256'), ['weapons', 'creator_key_sha256'])
})

/** A repository with two production releases; the second's train has the leaking commit. */
function fixture(secondNotes, firstNotes = 'The first.') {
  const repo = mkdtempSync(join(tmpdir(), 'feed-'))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T')
  const commit = (subject) => { git('commit', '-q', '--allow-empty', '-m', subject); return git('rev-parse', '--short=8', 'HEAD') }
  const first = commit('First release')
  commit(LEAK)
  commit('Skip vehicles across water, and make the wake behind them easy to see')
  commit('release.sh: the fingerprint and the secrets, before any deploy')
  const second = commit('Drop the dark halo under the minimap\'s arrows')
  mkdirSync(join(repo, 'release-notes', 'releases'), { recursive: true })
  writeFileSync(join(repo, 'release-notes', 'history.tsv'),
    `v26.11.2401\tm-a\t${first}\t2026-11-24 10:00 PST\tproduction\nv26.11.2402\tm-b\t${second}\t2026-11-24 12:00 PST\tproduction\n`)
  writeFileSync(join(repo, 'release-notes', 'releases', 'v26.11.2401.md'), `## Mira v26.11.2401\n\n${firstNotes}\n`)
  writeFileSync(join(repo, 'release-notes', 'releases', 'v26.11.2402.md'), `## Mira v26.11.2402\n\n${secondNotes}\n`)
  return repo
}

test('the feed built from a train with the leaking commit lists only the game changes', () => {
  const repo = fixture('Vehicles skip across water.')
  try {
    const feed = buildFeed(repo, 60, '')
    const latest = feed.releases.find(r => r.version === '26.11.2402')
    assert.deepEqual(latest.changes.map(c => c.title), [
      'Skip vehicles across water, and make the wake behind them easy to see',
      'Drop the dark halo under the minimap\'s arrows',
    ])
    assert.deepEqual(bannedWords(JSON.stringify(feed)), [])
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('a banned word anywhere in the finished feed fails the build', () => {
  const repo = fixture('Tap the version label five times to open the portal.')
  try {
    assert.throws(() => buildFeed(repo, 60, ''), /banned words: portal/)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('older releases go to their own file, named by the recent one only when it exists', () => {
  const repo = fixture('Vehicles skip across water.')
  try {
    const split = buildFeeds(repo, 1, '')
    assert.deepEqual(split.recent.releases.map(r => r.version), ['26.11.2402'])
    assert.equal(split.recent.older, '/releases-older.json')
    assert.deepEqual(split.older.releases.map(r => r.version), ['26.11.2401'])
    const whole = buildFeeds(repo, 60, '')
    assert.equal(whole.older, null)
    assert.equal('older' in whole.recent, false)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('a banned word in the older history fails the build too', () => {
  const repo = fixture('Vehicles skip across water.', 'Back buttons are easier to hit.')
  try {
    assert.throws(() => buildFeeds(repo, 1, ''), /releases-older\.json\) would show players banned words: hit/)
  } finally { rmSync(repo, { recursive: true, force: true }) }
})

test('day summaries keep up to three paragraphs and reject unfinished or non-public copy', () => {
  assert.deepEqual(parseDaySummary('  Big dunes\r\n ahead.\r\n \r\nClimb them.\n\nThen coast.'), {
    summary: 'Big dunes ahead.\n\nClimb them.\n\nThen coast.', problems: [],
  })
  for (const text of ['', 'a\n\nb\n\nc\n\nd', 'Sky\n===', '## Sand', '- Sand', '* Sand', '2. Sand',
    'TODO', 'fixme', 'a portal', 'sand\u2014sea', 'sand\u2013sea', 'sand--sea']) {
    assert.ok(parseDaySummary(text).problems.length, JSON.stringify(text))
  }
})

test('a release requires its own Pacific version-day and day edits invalidate the cached feed', t => {
  const repo = fixture('Vehicles skip across water.')
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const notes = join(repo, 'release-notes')
  mkdirSync(join(notes, 'player'))
  writeFileSync(join(notes, 'player', 'v26.11.2402.md'), 'A smoother ride\n- Take a bend.\n- Coast downhill.')
  mkdirSync(join(notes, 'days'))
  writeFileSync(join(notes, 'days', '2026-02-31.md'), 'Impossible date.')
  assert.throws(() => requireDaySummary('v26.2.3101', notes), /Cannot determine release day/)
  const { older } = buildFeeds(repo, 1, '26.2.3101')
  assert.ok(older.releases.some(release => release.version === '26.2.3101'))
  assert.deepEqual(older.days, {})
  writeFileSync(join(notes, 'days', '2028-02-29.md'), 'Leap day.')
  assert.equal(requireDaySummary('v28.2.2901', notes), 'Leap day.')
  writeFileSync(join(notes, 'days', '2026-11-25.md'), 'A new ride.')
  assert.throws(() => requireDigest('26.11.2402', repo), /No day summary for 2026-11-24/)
  assert.deepEqual(buildFeed(repo, 1, '').days, {})
  const file = join(notes, 'days', '2026-11-24.md')
  const before = feedInputs(repo)
  writeFileSync(file, '# Draft')
  const added = feedInputs(repo)
  assert.notEqual(added, before)
  assert.throws(() => requireDaySummary('v26.11.2402', notes), /Day summary .* is not ready/)
  writeFileSync(file, 'Take the\nscenic route.')
  assert.notEqual(feedInputs(repo), added)
  assert.doesNotThrow(() => requireDigest('26.11.2402', repo))
  assert.deepEqual(buildFeed(repo, 1, '').days, { '2026-11-24': 'Take the scenic route.' })
  rmSync(file)
  assert.equal(feedInputs(repo), before)
})

test('each release owns only its new changes, even when a branch is merged again or a beta rebuilt', t => {
  const repo = fixture('Vehicles skip across water.')
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const notes = join(repo, 'release-notes')
  const old = git('rev-parse', 'HEAD')
  const tree = git('rev-parse', 'HEAD^{tree}')
  const beta1 = git('commit-tree', tree, '-p', old, '-m', 'Amber dunes')
  const beta2 = git('commit-tree', tree, '-p', beta1, '-m', 'Silver lakes')
  const remerge = git('commit-tree', tree, '-p', beta2, '-p', beta1, '-m', 'Merge earlier dunes')
  const live = git('commit-tree', tree, '-p', remerge, '-m', 'Longer wakes')
  git('checkout', '--quiet', '--detach', live)
  git('commit', '--quiet', '--allow-empty', '-m', 'Brighter shores')
  writeFileSync(join(notes, 'betas.tsv'), [
    ['v26.11.2501', beta1], ['v26.11.2502', beta2], ['v26.11.2601', live],
  ].map(([v, hash]) => [v, 'm', hash, '2026-11-27 00:01 PST'].join('\t')).join('\n'))
  mkdirSync(join(notes, 'days'))
  for (const day of [24, 25, 26, 27]) writeFileSync(join(notes, 'days', `2026-11-${day}.md`), `Day ${day}.`)
  const { recent, older } = buildFeeds(repo, 1, '26.11.2601')
  assert.equal(recent.build, '26.11.2601')
  const release = recent.releases[0]
  assert.deepEqual(release.changes.map(c => c.title), ['Longer wakes'])
  assert.deepEqual(release.betas.map(b => b.changes.map(c => c.title)), [['Amber dunes'], ['Silver lakes']])
  assert.deepEqual(recent.days, { '2026-11-26': 'Day 26.', '2026-11-25': 'Day 25.' })
  assert.deepEqual(older.days, { '2026-11-24': 'Day 24.' })
  const next = buildFeed(repo, 1, '26.11.2701')
  assert.deepEqual(next.releases[0].changes.map(c => c.title), ['Brighter shores'])
})

test('one missing beta withholds the whole day from both chunks until that beta is visible', t => {
  const repo = fixture('Vehicles skip across water.')
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const notes = join(repo, 'release-notes')
  mkdirSync(join(notes, 'days'))
  const copy = 'Try the new reef.'
  writeFileSync(join(notes, 'days', '2026-11-24.md'), copy)
  writeFileSync(join(notes, 'betas.tsv'), 'v26.11.2403\tm\t\t2026-11-25 00:01 PST\n')
  for (const version of ['', '26.11.2402']) {
    const feed = buildFeeds(repo, 1, version)
    for (const chunk of [feed.recent, feed.older]) {
      assert.deepEqual(chunk.days, {})
      assert.ok(!JSON.stringify(chunk).includes(copy))
    }
  }
  for (const version of ['26.11.2403', '26.11.2404']) {
    const feed = buildFeeds(repo, 1, version)
    for (const chunk of [feed.recent, feed.older]) assert.equal(chunk.days['2026-11-24'], copy)
  }
})

test('the recorded production 315 and beta 805 histories expose only their complete days', t => {
  const repo = mkdtempSync(join(tmpdir(), 'feed-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const notes = join(repo, 'release-notes')
  mkdirSync(join(notes, 'days'), { recursive: true })
  const source = fileURLToPath(new URL('../release-notes/', import.meta.url))
  symlinkSync(join(source, 'releases'), join(notes, 'releases'), 'dir')
  // Replay the actual ledgers at those releases even after later betas ship.
  for (const [file, last] of [['history.tsv', '315'], ['betas.tsv', '805']]) {
    const rows = readFileSync(join(source, file), 'utf8').split('\n')
    const end = rows.findIndex(row => row.startsWith(`v26.12.${last}\t`))
    assert.ok(end >= 0)
    writeFileSync(join(notes, file), rows.slice(0, end + 1).join('\n'))
  }
  const dates = Array.from({ length: 25 }, (_, i) => new Date(Date.UTC(2026, 10, 14 + i)).toISOString().slice(0, 10))
  for (const day of dates) writeFileSync(join(notes, 'days', day + '.md'), `On the coast, ${day}.`)
  for (const version of ['', '26.12.315', '26.12.805', '26.12.806']) {
    const { recent, older } = buildFeeds(repo, 60, version)
    const summaries = { ...older.days, ...recent.days }
    const beta = version === '26.12.805' || version === '26.12.806'
    assert.deepEqual(Object.keys(summaries).sort(), beta ? dates : dates.filter(day => day <= '2026-12-03'))
    assert.equal(JSON.stringify([recent, older]).includes('On the coast, 2026-12-04.'), beta)
  }
})

test('weekly videos validate Monday keys, strict YouTube IDs, public copy and attach only to matching feed chunks', t => {
  assert.equal(weekKey('2026-11-24'), '2026-11-23')
  assert.equal(weekKey('2026-11-23'), '2026-11-23')
  assert.equal(weekKey('2026-11-29'), '2026-11-23')

  const parsed = parseWeeklyVideos('# Weekly recap videos\n\n2026-11-23\tM7lc1UVf-VE\tWater wakes and dunes\n2026-11-16\taB3_dE6-gH9\n')
  assert.deepEqual(parsed.problems, [])
  assert.deepEqual(parsed.videos, {
    '2026-11-23': { id: 'M7lc1UVf-VE', title: 'Water wakes and dunes' },
    '2026-11-16': { id: 'aB3_dE6-gH9' },
  })

  for (const bad of [
    '2026-11-24\tM7lc1UVf-VE\n', // Tuesday, not a Monday
    '2026-02-31\tM7lc1UVf-VE\n', // Impossible calendar date
    '2026-11-23\thttps://youtu.be/M7lc1UVf-VE\n', // Full URL instead of strict ID
    '2026-11-23\tshort\n', // Wrong ID length
    '2026-11-23\tM7lc1UVf-VE\tFirst\n2026-11-23\taB3_dE6-gH9\tDuplicate\n',
    '2026-11-23\tM7lc1UVf-VE\tWater\u2014dunes\n', // Em dash
    '2026-11-23\tM7lc1UVf-VE\tTODO recap\n',
    '2026-11-23\tM7lc1UVf-VE\tWeapon demo\n', // Banned word
  ]) {
    assert.ok(parseWeeklyVideos(bad).problems.length > 0, JSON.stringify(bad))
  }

  const repo = fixture('Vehicles skip across water.')
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const weeksFile = join(repo, 'release-notes', 'weeks.tsv')

  // Without weeks.tsv, feeds omit videos completely.
  assert.equal('videos' in buildFeed(repo, 60, ''), false)

  // Adding weeks.tsv invalidates feedInputs and attaches only matching weeks to each chunk.
  const before = feedInputs(repo)
  writeFileSync(weeksFile, '2026-11-23\tM7lc1UVf-VE\tWater wakes\n2026-11-09\taB3_dE6-gH9\tUnmatched older week\n')
  assert.notEqual(feedInputs(repo), before)

  const built = buildFeeds(repo, 1, '')
  assert.deepEqual(built.recent.videos, { '2026-11-23': { id: 'M7lc1UVf-VE', title: 'Water wakes' } })
  assert.deepEqual(built.older.videos, { '2026-11-23': { id: 'M7lc1UVf-VE', title: 'Water wakes' } })
  assert.equal(JSON.stringify(built).includes('aB3_dE6-gH9'), false)

  // Invalid weeks.tsv fails the build loudly.
  writeFileSync(weeksFile, '2026-11-24\tM7lc1UVf-VE\n')
  assert.throws(() => buildFeeds(repo, 1, ''), /weeks\.tsv is not ready/)
})

test('historical promoted releases trim redundant hourly betas while preserving beta-only day anchors', t => {
  const repo = fixture('Vehicles skip across water.')
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const notes = join(repo, 'release-notes')
  const head = git('rev-parse', 'HEAD')
  const tree = git('rev-parse', 'HEAD^{tree}')
  const bSameDay = git('commit-tree', tree, '-p', head, '-m', 'Same day beta')
  const bBetaDay1 = git('commit-tree', tree, '-p', bSameDay, '-m', 'Beta day morning')
  const bBetaDay2 = git('commit-tree', tree, '-p', bBetaDay1, '-m', 'Beta day evening')
  const prod = git('commit-tree', tree, '-p', bBetaDay2, '-m', 'Next promoted release')
  writeFileSync(join(notes, 'history.tsv'),
    readFileSync(join(notes, 'history.tsv'), 'utf8') + `v26.11.2601\tm-c\t${prod}\t2026-11-26 12:00 PST\tproduction\n`)
  writeFileSync(join(notes, 'releases', 'v26.11.2601.md'), '## Mira v26.11.2601\n\nPromoted release.\n')
  writeFileSync(join(notes, 'betas.tsv'), [
    ['v26.11.2403', bSameDay, '2026-11-24 14:00 PST'],
    ['v26.11.2501', bBetaDay1, '2026-11-25 10:00 PST'],
    ['v26.11.2502', bBetaDay2, '2026-11-25 18:00 PST'],
  ].map(([v, h, d]) => [v, 'm', h, d].join('\t')).join('\n') + '\n')
  mkdirSync(join(notes, 'days'))
  writeFileSync(join(notes, 'days', '2026-11-25.md'), 'Quiet beta-only day.')
  const feed = buildFeed(repo, 60, '')
  const promoted = feed.releases.find(r => r.version === '26.11.2601')
  assert.deepEqual(promoted.betas.map(b => b.version), ['26.11.2502'])
  assert.equal('changes' in promoted.betas[0], false)
  assert.equal(feed.days['2026-11-25'], 'Quiet beta-only day.')
})
