#!/usr/bin/env node
// Calendar versions, release notes and GitHub releases for Mira. See release-notes/README.md.
//
//   node tools/release-notes.mjs next [--date <ISO time>]
//   node tools/release-notes.mjs check <version>
//   node tools/release-notes.mjs versions
//   node tools/release-notes.mjs draft <version> <from-tag> <to-tag> [--force]
//   node tools/release-notes.mjs render <version> [--assets <dir>]
//   node tools/release-notes.mjs publish <version> [--assets <dir>] [--latest] --dry-run
//   node tools/release-notes.mjs publish <version> [--assets <dir>] [--latest] --yes-publish
//
// `publish` is the only subcommand that changes anything outside this checkout. It refuses
// to run without --yes-publish, and --dry-run prints every command it would run instead.

import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { bannedWords, PLAYER_WORDS } from './lib/public-words.mjs'
import { parseDigest, readWeeklyVideos, requireDaySummary } from './release-feed.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareVersions, isVersion, kindLine, matchReleases, nextVersion, parseHistory, parseVersion, releasesFromTsv } from './lib/release-version.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_NOTES_ROOT = join(REPO, 'release-notes')
// MIRA_RELEASE_NOTES_DIR: another release-notes folder, for tests.
const NOTES_ROOT = process.env.MIRA_RELEASE_NOTES_DIR || REPO_NOTES_ROOT
const NOTES_DIR = join(NOTES_ROOT, 'releases')
const PLAYER_DIR = join(NOTES_ROOT, 'player')
const HISTORY = join(NOTES_ROOT, 'history.tsv')
// Betas (ops/RELEASE.md): one row per beta shipped to beta.mira.cc, written by release.sh --beta.
// A beta's version is used even if it is never promoted: it is never given to other bytes.
const BETAS = join(NOTES_ROOT, 'betas.tsv')
const GITHUB_REPO = process.env.MIRA_GITHUB_REPO || 'terran-labs/mira'
const PLAY_URL = 'https://mira.cc/'
/**
 * Versions up to this one were live at the old address, and their release line says so; later
 * versions say mira.cc (docs/MIRA-CUTOVER.md). rename-keep
 */
export const LAST_OLD_ADDRESS_VERSION = 'v26.11.2204'
const OLD_PLAY_URL = 'https://www.syn3h.com/' // rename-keep
/** Where a version was live when it was released. */
export const playUrl = (tag) => (compareVersions(tag, LAST_OLD_ADDRESS_VERSION) <= 0 ? OLD_PLAY_URL : PLAY_URL)

/**
 * The game was called Syn3h through this version and Mira after it (docs/NAMES.md). Notes of
 * those versions keep their "## Syn3h vX" heading and GitHub title; every later version must
 * use "## Mira vX". `node tools/rename-to-mira.mjs --check` fails if a published notes file
 * newer than this still says Syn3h, which is the cue to move this line. rename-keep
 */
export const LAST_SYN3H_VERSION = 'v26.11.2206'
const LEGACY_NAME = 'Syn3h' // rename-keep
/** The game's name as published for `tag`. */
export const productName = (tag) => (compareVersions(tag, LAST_SYN3H_VERSION) <= 0 ? LEGACY_NAME : 'Mira')
/** Mira is always accepted; the old name only for versions that shipped under it. */
const isHeading = (line, tag) => line === `## Mira ${tag}` || (productName(tag) === LEGACY_NAME && line === `## ${LEGACY_NAME} ${tag}`)
/** The address that serves one frozen release for good (tools/frozen-versions.mjs). */
export function frozenUrl(version) {
  return `${PLAY_URL}?v=${String(version).replace(/^v/, '')}`
}
const MANIFEST = 'manifest.json'

/** Sections in the order a notes file has them. */
export const SECTIONS = ['The story so far', 'Features', 'Fixes', 'Handling', 'Play', 'Performance', 'Known issues']
/**
 * Releases up to this version shipped before release.sh began requiring the full section set
 * (17 November 2026). Historical notes up to this cutoff keep the minimal set; every later
 * release uses REQUIRED_SECTIONS in both check and renderNotes.
 */
export const LAST_LEGACY_SECTIONS_VERSION = 'v26.11.1609'
/** Single list of required sections for releases after LAST_LEGACY_SECTIONS_VERSION. */
export const REQUIRED_SECTIONS = [...SECTIONS]
/** Channels whose notes include `### Play` (public production releases and betas). */
const PLAY_CHANNELS = new Set(['production', 'beta'])

/** Strip an old attribution preface, HTML comments and trailing whitespace before checking notes. */
function cleanNotes(text) {
  return text.replace(/\r\n/g, '\n').replace(/^\(AI Generated\)\n\n/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/[ \t]+$/gm, '')
}

/**
 * Sections required for `version` and `channel`, shared by `check` (`versionProblems`) and
 * `renderNotes`. Production and beta releases share the same required sections, including Play;
 * non-public historical channels (`milestone`, `withdrawn`) omit Play.
 */
export function requiredSections(version, channel = 'production') {
  const hasPlay = PLAY_CHANNELS.has(channel)
  if (version && compareVersions(version, LAST_LEGACY_SECTIONS_VERSION) <= 0) {
    return hasPlay ? ['The story so far', 'Features', 'Play'] : ['The story so far', 'Features']
  }
  return hasPlay ? REQUIRED_SECTIONS : REQUIRED_SECTIONS.filter((name) => name !== 'Play')
}

/** Required `### <section>` headings missing from `text`, in canonical order. */
export function missingSections(text, version, channel = 'production') {
  const found = cleanNotes(text).split('\n').filter((l) => l.startsWith('### ')).map((l) => l.slice(4))
  return requiredSections(version, channel).filter((name) => !found.includes(name))
}

export function assetUrl(tag, name, repo = GITHUB_REPO) {
  return `https://github.com/${repo}/releases/download/${tag}/${name}`
}

/**
 * Read an assets directory's manifest.json, written by the capture worker:
 * {"images":[{"file":"01-lobby.png","caption":"..."}], "gif":"mira-showcase.gif" or null}.
 * No directory, or no manifest, means no screenshots.
 */
export function readManifest(dir) {
  if (!dir) return { images: [], gif: null }
  const path = join(dir, MANIFEST)
  if (!existsSync(path)) throw new Error(`no ${MANIFEST} in ${dir}`)
  return parseManifest(readFileSync(path, 'utf8'))
}

export function parseManifest(text) {
  let data
  try { data = JSON.parse(text) } catch (error) { throw new Error(`${MANIFEST} is not JSON: ${error.message}`) }
  const images = data?.images ?? []
  if (!Array.isArray(images)) throw new Error(`${MANIFEST}: images must be a list`)
  const safe = (name) => typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) && name !== MANIFEST
  for (const [i, image] of images.entries()) {
    if (!safe(image?.file)) throw new Error(`${MANIFEST}: images[${i}].file must be a plain file name`)
    if (typeof image.caption !== 'string' || !image.caption.trim()) throw new Error(`${MANIFEST}: images[${i}] has no caption`)
    if (/[\[\]\n]/.test(image.caption)) throw new Error(`${MANIFEST}: images[${i}].caption may not contain brackets or line breaks`)
  }
  const gif = data?.gif ?? null
  if (gif !== null && !safe(gif)) throw new Error(`${MANIFEST}: gif must be a plain file name or null`)
  return { images: images.map((i) => ({ file: i.file, caption: i.caption.trim() })), gif }
}

/** The ### Screenshots section from a manifest, or '' when it has nothing to show. */
export function screenshotSection(tag, manifest, repo = GITHUB_REPO) {
  if (!manifest.gif && manifest.images.length === 0) return ''
  const lines = ['### Screenshots', '']
  if (manifest.gif) lines.push(`![Mira showcase](${assetUrl(tag, manifest.gif, repo)})`, '')
  for (const { file, caption } of manifest.images) lines.push(`![${caption}](${assetUrl(tag, file, repo)})`, `_${caption}_`, '')
  return lines.join('\n').trimEnd()
}

/** Commit subjects between two refs, oldest first, merges left out. */
function commitSubjects(from, to) {
  const out = execFileSync('git', ['log', '--reverse', '--no-merges', '--format=%h %s', `${from}..${to}`], { cwd: REPO, encoding: 'utf8' })
  return out.split('\n').filter(Boolean)
}

/**
 * A notes file skeleton. The commit list sits in an HTML comment, which `render` strips, so
 * an unedited draft cannot publish commit subjects as release notes by accident.
 */
export function draftNotes(row, from, to, commits) {
  const hasPlay = PLAY_CHANNELS.has(row.channel)
  return [
    `## Mira ${row.version}`,
    '',
    'TODO: one line deck, the most meaningful outcomes, as "X, Y and Z"',
    '',
    kindLine(row, playUrl(row.version)),
    '',
    `<!-- Draft from git log ${from}..${to}, ${commits.length} commits. Rewrite these as shipped`,
    'behaviour for players, merge related lines, and delete this comment. Wording rule: tag',
    'beams, never lasers or weapons; vehicles get stuck in lava, never destroyed.',
    '',
    ...commits.map((c) => `- ${c.replace(/--/g, '- -')}`),
    '-->',
    '',
    '### The story so far',
    '',
    'TODO: three to six plain sentences on what happened in this stretch: what was decided, what went wrong, what changed direction',
    '',
    '### Features',
    '',
    '- TODO',
    '',
    '### Fixes',
    '',
    '- TODO',
    '',
    '### Handling',
    '',
    '- TODO',
    '',
    ...(hasPlay ? ['### Play', '', `Open ${PLAY_URL} in a browser, choose a vehicle and press Play.`, '', `This exact version stays playable at ${frozenUrl(row.version)}, whatever ships after it.`, '', '- TODO: the controls that matter for this release', ''] : []),
    '### Performance',
    '',
    `- TODO: run tools/perf-baseline.mjs and insert with node tools/release-notes.mjs set-performance ${row.version} <frame-cost.md>`,
    '',
    '### Known issues',
    '',
    '- TODO: from ops/KNOWN-ISSUES.md as it stood when this was built',
    '',
  ].join('\n')
}

/**
 * The GitHub release body: the notes file with HTML comments removed and blank runs
 * collapsed, then the Screenshots section built from the manifest. Throws if the notes are
 * not in the agreed shape for the version's history row, or still hold a TODO.
 */
export function renderNotes(text, row, manifest = { images: [], gif: null }) {
  const tag = row.version
  const notes = cleanNotes(text).replace(/\n{3,}/g, '\n\n').trim()
  const lines = notes.split('\n')
  const problems = []
  // Accept historical heading-first sources; all rendered external bodies carry attribution.
  if (!isHeading(lines[0], tag)) problems.push(`the first line must be the heading "## Mira ${tag}"`)
  if (lines[1] !== '' || !lines[2] || lines[2].startsWith('#')) problems.push('a one line deck must follow the heading after a blank line')
  if (row.channel !== 'beta') {
    const kind = kindLine(row, playUrl(tag))
    if (lines[4] !== kind) problems.push(`the line under the deck must be "${kind}"`)
  }
  const found = lines.filter((l) => l.startsWith('### ')).map((l) => l.slice(4))
  for (const name of found) if (!SECTIONS.includes(name)) problems.push(`unexpected section "### ${name}"${name === 'Screenshots' ? ' (it is built from the assets manifest)' : ''}`)
  for (const name of missingSections(notes, tag, row.channel)) problems.push(`missing "### ${name}"`)
  const order = found.filter((n) => SECTIONS.includes(n))
  if (order.join() !== SECTIONS.filter((n) => order.includes(n)).join()) problems.push(`sections must run in the order ${SECTIONS.join(', ')}`)
  if (found[0] !== 'The story so far') problems.push('"### The story so far" must be the first section')
  if (!PLAY_CHANNELS.has(row.channel) && found.includes('Play')) problems.push('"### Play" belongs only in production or beta notes')
  if (/\bTODO\b/.test(notes)) problems.push('the notes still contain TODO')
  if (/[–—]/.test(notes)) problems.push('the notes contain an en or em dash')
  const banned = bannedWords(notes, PLAYER_WORDS)
  if (banned.length) problems.push(`wording rule: ${banned.join(', ')}`)
  if (problems.length) throw new Error(`Notes for ${tag} are not ready:\n  ${problems.join('\n  ')}`)
  const shots = screenshotSection(tag, manifest)
  // No "(AI Generated)" line on published releases: the owner's exception for release notes
  // (ops/DECISIONS.md). An old line in a source file is stripped above.
  return `${notes}\n${shots ? `\n${shots}\n` : ''}`
}

/** Every release-download URL the body links for this tag, by file name. */
export function referencedAssets(body, tag, repo = GITHUB_REPO) {
  const prefix = `https://github.com/${repo}/releases/download/${tag}/`
  const names = new Set()
  for (const match of body.matchAll(/\]\((https:\/\/github\.com\/[^)\s]+)\)/g)) {
    if (match[1].startsWith(prefix)) names.add(match[1].slice(prefix.length))
  }
  return [...names]
}

/**
 * Where a version can stand in a notes file and must be the release's own: the heading, the
 * frozen link (`?v=`) and GitHub release links (`/releases/tag/` and `/releases/download/`).
 * Prose may name other versions ("before v26.11.2118"); links and the heading may not.
 */
const LINKED_VERSION = [/[?&]v=v?(\d+\.\d+\.\d+)/g, /\/releases\/(?:tag|download)\/v?(\d+\.\d+\.\d+)/g]
export function linkedVersions(text) {
  return LINKED_VERSION.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]))
}

/**
 * What stops these notes from shipping as `version`: the heading, every version-bearing link
 * and the player digest must all name it. `notes` or `digest` null: the file is missing. An
 * empty list is a pass. On 22 November a file renamed from v26.11.2121 to v26.11.2200 kept the
 * old heading and frozen link, and only the publish step, after the release, noticed.
 */
export function versionProblems(version, notes, digest) {
  const tag = parseVersion(version).tag, bare = tag.slice(1), problems = []
  if (notes === null) problems.push(`no release notes at release-notes/releases/${tag}.md`)
  else {
    const clean = cleanNotes(notes)
    const heading = clean.split('\n')[0]
    if (!isHeading(heading, tag)) problems.push(`the notes' heading is "${heading}", not "## Mira ${tag}"`)
    for (const name of missingSections(notes, tag)) problems.push(`the notes are missing "### ${name}"`)
    for (const v of linkedVersions(notes)) if (v !== bare) problems.push(`the notes link version ${v}, not ${bare}`)
    const notesBanned = bannedWords(clean, PLAYER_WORDS)
    if (notesBanned.length) problems.push(`the notes wording rule: ${notesBanned.join(', ')}`)
  }
  if (digest === null) problems.push(`no player digest at release-notes/player/${tag}.md`)
  else {
    for (const v of linkedVersions(digest)) if (v !== bare) problems.push(`the player digest links version ${v}, not ${bare}`)
    for (const p of parseDigest(digest).problems) problems.push(`the player digest: ${p}`)
    const digestBanned = bannedWords(digest)
    if (digestBanned.length) problems.push(`the player digest wording rule: ${digestBanned.join(', ')}`)
  }
  return problems
}

/**
 * A train's notes: files for versions not yet used (not in history.tsv or a tag) and newer than
 * every version that is, so an old file that never shipped is not taken for one.
 */
export function unshippedNotes(known, dir = NOTES_DIR) {
  const used = new Set(known), newest = [...known].sort(compareVersions).at(-1)
  return existsSync(dir) ? readdirSync(dir).map((f) => f.replace(/\.md$/, '')).filter((v) => isVersion(v))
    .map((v) => parseVersion(v).tag).filter((v) => !used.has(v) && (!newest || compareVersions(v, newest) > 0)).sort(compareVersions) : []
}

/**
 * Move a train's notes to another version: both files renamed, and the heading and every
 * version-bearing link rewritten. For a train prepared before midnight Pacific that ships with
 * the next day's number. Refuses a version already used, or a target that exists. Returns the
 * lines still naming the old version (in prose), for the caller to read.
 */
export function renameNotes(from, to, { known = [], releases = NOTES_DIR, player = PLAYER_DIR } = {}) {
  const a = parseVersion(from).tag, b = parseVersion(to).tag
  if (a === b) throw new Error(`${a} is already the version`)
  if (known.includes(a)) throw new Error(`${a} is a version already used (history.tsv or a tag); notes for it are not a train's to rename`)
  if (known.includes(b)) throw new Error(`${b} is a version already used; pick the version release.sh will ship (node tools/release-notes.mjs next)`)
  const moves = [[join(releases, `${a}.md`), join(releases, `${b}.md`)], [join(player, `${a}.md`), join(player, `${b}.md`)]]
  for (const [src, dst] of moves) {
    if (!existsSync(src)) throw new Error(`${src} does not exist`)
    if (existsSync(dst)) throw new Error(`${dst} already exists`)
  }
  const swap = (text) => text
    .replace(new RegExp(`^## (Mira|${LEGACY_NAME}) ${a.replace(/\./g, '\\.')}$`, 'm'), `## Mira ${b}`)
    .replace(/([?&]v=v?)(\d+\.\d+\.\d+)/g, (m, pre, v) => (v === a.slice(1) ? pre + b.slice(1) : m))
    .replace(/(\/releases\/(?:tag|download)\/v?)(\d+\.\d+\.\d+)/g, (m, pre, v) => (v === a.slice(1) ? pre + b.slice(1) : m))
  const leftover = []
  for (const [src, dst] of moves) {
    const text = swap(readFileSync(src, 'utf8'))
    writeFileSync(src, text)
    renameSync(src, dst)
    text.split('\n').forEach((line, i) => { if (line.includes(a.slice(1))) leftover.push(`${dst}:${i + 1}: ${line.trim()}`) })
  }
  return leftover
}

function notesPath(tag) {
  return join(NOTES_DIR, `${tag}.md`)
}

/** Versions betas took (betas.tsv): never reused, so production may skip them. */
function betaVersions() {
  return existsSync(BETAS) ? readFileSync(BETAS, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')[0]) : []
}

function history() {
  return existsSync(HISTORY) ? parseHistory(readFileSync(HISTORY, 'utf8'), betaVersions()) : []
}

function historyRow(tag) {
  const row = history().find((r) => r.version === tag)
  if (!row) throw new Error(`${tag} is not in release-notes/history.tsv; add its row first`)
  return row
}

function releasesTsvPath() {
  return process.env.MIRA_RELEASES_TSV || resolve(REPO, '..', 'Syn3h-stable', 'releases.tsv')
}

/** releases.tsv rows, or null if this checkout has no record beside it. */
function recordedReleases() {
  const path = releasesTsvPath()
  return existsSync(path) ? releasesFromTsv(readFileSync(path, 'utf8')) : null
}

/**
 * Every version used: history.tsv and local v tags, oldest first. Notes files do not count:
 * a release's notes are written before it is tagged, and must not take its number.
 */
function knownVersions() {
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: REPO, encoding: 'utf8' }).split('\n')
  const betas = betaVersions()
  const all = new Set([...history().map((r) => r.version), ...tags, ...betas].filter(isVersion).map((v) => parseVersion(v).tag))
  return [...all].sort(compareVersions)
}

function run(cmd, args) {
  return execFileSync(cmd, args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function shellQuote(arg) {
  return /^[A-Za-z0-9_./:=@+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`
}

/** Resolve a ref to its full commit, or null. */
function commitOf(ref) {
  try { return run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim() } catch { return null }
}

async function headStatus(url) {
  const response = await fetch(url, { method: 'HEAD', redirect: 'follow' })
  return response.status
}

async function publish(tag, { assetsDir, dryRun, yes, latest }) {
  if (!dryRun && !yes) {
    throw new Error('publish creates a public GitHub release. Pass --dry-run to see the plan, or --yes-publish to do it.')
  }
  const row = historyRow(tag)
  const dir = assetsDir ? resolve(assetsDir) : null
  if (dir && (!existsSync(dir) || !statSync(dir).isDirectory())) throw new Error(`no assets directory at ${dir}`)
  const manifest = readManifest(dir)
  const body = renderNotes(readFileSync(notesPath(tag), 'utf8'), row, manifest)
  const assets = [...(manifest.gif ? [manifest.gif] : []), ...manifest.images.map((i) => i.file)]

  const problems = []
  for (const name of assets) {
    const path = join(dir, name)
    if (!existsSync(path)) problems.push(`${MANIFEST} lists ${name}, which is not in ${dir}`)
    else if (statSync(path).size === 0) problems.push(`${name} is empty`)
  }
  for (const name of referencedAssets(body, tag)) if (!assets.includes(name)) problems.push(`the body links ${name}, which is not uploaded`)
  if (dir) {
    const extra = readdirSync(dir).filter((f) => !f.startsWith('.') && f !== MANIFEST && !assets.includes(f))
    if (extra.length) problems.push(`not in ${MANIFEST}, so not uploaded: ${extra.join(', ')}`)
  }

  // The commit comes from history.tsv. An existing tag must already point at it.
  const commit = commitOf(row.commit)
  const tagCommit = commitOf(`refs/tags/${tag}`)
  if (!commit) problems.push(`history.tsv says ${tag} is ${row.commit}, which is not in this repository`)
  if (tagCommit && commit && tagCommit !== commit) {
    problems.push(`tag ${tag} points at ${tagCommit.slice(0, 7)} but history.tsv says ${row.commit}; delete the old tag and release first (release-notes/README.md)`)
  }
  let release = null
  if (row.channel === 'production') {
    const releases = recordedReleases()
    if (!releases) problems.push(`production, but there is no releases.tsv at ${releasesTsvPath()} to check it against`)
    else {
      const { pairs, problems: mismatches } = matchReleases(history(), releases)
      release = pairs.find((p) => p.version === tag) ?? null
      problems.push(...mismatches.filter((m) => m.startsWith(tag)))
    }
  }

  const notesFile = dryRun ? '<temporary file holding the body below>' : join(mkdtempSync(join(tmpdir(), 'mira-notes-')), 'body.md')
  const steps = []
  if (!tagCommit && commit) {
    const message = `${productName(tag)} ${tag} (${row.milestone}${release ? `, ${release.release}` : ''})`
    steps.push(['git', 'tag', '-a', tag, commit, '-m', message])
  }
  steps.push(['git', 'push', 'origin', `refs/tags/${tag}`])
  steps.push(['gh', 'release', 'create', tag, '--repo', GITHUB_REPO, '--verify-tag', '--title', `${productName(tag)} ${tag}`,
    '--notes-file', notesFile, latest ? '--latest' : '--latest=false', ...assets.map((name) => join(dir, name))])

  const print = (line) => process.stdout.write(`${line}\n`)
  print(`${dryRun ? 'DRY RUN: ' : ''}publish ${productName(tag)} ${tag} to https://github.com/${GITHUB_REPO}/releases/tag/${tag}`)
  print(`Commit: ${commit ?? row.commit} (${row.milestone}, ${row.channel}, ${row.time}${release ? `, ${release.release}` : ''})`)
  print(`Marked Latest: ${latest ? 'yes' : 'no'}`)
  print(`Notes: ${notesPath(tag)}`)
  print(assets.length ? `Assets (${assets.length}) from ${dir}:` : 'Assets: none, so no Screenshots section')
  for (const name of assets) print(`  ${name}  ${existsSync(join(dir, name)) ? statSync(join(dir, name)).size : 'missing'} bytes`)
  if (problems.length) {
    print('Problems:')
    for (const p of problems) print(`  ${p}`)
  }
  print('Commands:')
  for (const step of steps) print(`  ${step.map(shellQuote).join(' ')}`)
  if (assets.length) {
    print('Then check that each of these answers 200:')
    for (const name of assets) print(`  ${assetUrl(tag, name)}`)
  }
  if (dryRun) {
    print('Release body:')
    print('-----')
    process.stdout.write(body)
    print('-----')
    print(problems.length ? `DRY RUN: ${problems.length} problem(s); a real publish would stop before any command.` : 'DRY RUN: nothing was tagged, pushed or published.')
    return problems.length ? 1 : 0
  }
  if (problems.length) throw new Error('publish stopped before any command; see Problems above')

  let exists = false
  try { run('gh', ['release', 'view', tag, '--repo', GITHUB_REPO, '--json', 'tagName']); exists = true } catch { /* not there: good */ }
  if (exists) throw new Error(`a GitHub release for ${tag} already exists`)
  writeFileSync(notesFile, body)
  for (const step of steps) {
    print(`$ ${step.map(shellQuote).join(' ')}`)
    execFileSync(step[0], step.slice(1), { cwd: REPO, stdio: 'inherit' })
  }
  let failed = 0
  for (const name of assets) {
    const url = assetUrl(tag, name)
    const status = await headStatus(url).catch((error) => `error ${error.message}`)
    print(`${status === 200 ? 'OK  ' : 'FAIL'} ${status} ${url}`)
    if (status !== 200) failed++
  }
  if (failed) throw new Error(`${failed} asset URL(s) did not answer 200`)
  print(`PUBLISHED: https://github.com/${GITHUB_REPO}/releases/tag/${tag}`)
  return 0
}

/**
 * Insert or replace the frame-cost table inside `### Performance` while preserving canonical section
 * ordering (`The story so far, Features, Fixes, Handling, Play, Performance, Known issues`) and checking
 * release-note wording rules.
 */
export function upsertPerformanceSection(notesText, frameCostMarkdown) {
  const block = String(frameCostMarkdown ?? '').trim()
  if (!block) throw new Error('frame-cost markdown is empty')
  if (/[–—]/.test(block)) throw new Error('frame-cost markdown contains an en or em dash')
  const banned = bannedWords(block, PLAYER_WORDS)
  if (banned.length) throw new Error(`wording rule in frame-cost markdown: ${banned.join(', ')}`)

  const perfMatch = /^### Performance[ \t]*$/m.exec(notesText)
  if (perfMatch) {
    const bodyStart = perfMatch.index + perfMatch[0].length
    const tail = notesText.slice(bodyStart)
    const nextSec = /\n### [^\n]+/.exec(tail)
    const sectionEnd = nextSec ? bodyStart + nextSec.index : notesText.length
    const sectionBody = notesText.slice(bodyStart, sectionEnd)
    const frameMatch = /^#### Frame cost\b/m.exec(sectionBody)
    let updatedBody
    if (frameMatch) {
      const afterFrame = sectionBody.slice(frameMatch.index + frameMatch[0].length)
      const nextSub = /\n#### [^\n]+/.exec(afterFrame)
      const replaceEnd = nextSub ? frameMatch.index + frameMatch[0].length + nextSub.index : sectionBody.length
      updatedBody = `${sectionBody.slice(0, frameMatch.index).trimEnd()}\n\n${block}${sectionBody.slice(replaceEnd)}`
    } else {
      const trimmedBody = sectionBody.trim()
      updatedBody = trimmedBody ? `\n\n${trimmedBody}\n\n${block}` : `\n\n${block}`
    }
    const after = nextSec ? `\n${notesText.slice(sectionEnd).replace(/^\n+/, '\n')}` : '\n'
    return `${notesText.slice(0, bodyStart)}${updatedBody}${after}`
  }

  const knownMatch = /^### Known issues[ \t]*$/m.exec(notesText)
  if (knownMatch) {
    const before = notesText.slice(0, knownMatch.index).trimEnd()
    const rest = notesText.slice(knownMatch.index)
    return `${before}\n\n### Performance\n\n${block}\n\n${rest}`
  }
  return `${notesText.trimEnd()}\n\n### Performance\n\n${block}\n`
}

function option(args, name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

async function main(argv) {
  const [command, ...args] = argv
  const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--assets', '--date', '--file'].includes(args[i - 1])))
  switch (command) {
    case 'next': {
      const when = option(args, '--date')
      console.log(nextVersion(when ? new Date(when) : new Date(), knownVersions()))
      return 0
    }
    case 'check': {
      // Before building, check the versioned notes and the summary for its Pacific date.
      const tag = parseVersion(positional[0] ?? '').tag
      const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null)
      const problems = versionProblems(tag, read(notesPath(tag)), read(join(PLAYER_DIR, `${tag}.md`)))
      if (!problems.length) {
        // Older test fixtures can omit days altogether. The real notes tree is always strict.
        const legacyFixture = process.env.MIRA_RELEASE_NOTES_DIR && !existsSync(join(NOTES_ROOT, 'days'))
          && realpathSync(NOTES_ROOT) !== realpathSync(REPO_NOTES_ROOT)
        if (!legacyFixture) requireDaySummary(tag, NOTES_ROOT)
        readWeeklyVideos(NOTES_ROOT)
        console.log(`Notes and player digest name ${tag}${legacyFixture ? '' : '; daily summary is ready'}`)
        return 0
      }
      for (const p of problems) console.error(`  ${p}`)
      const other = unshippedNotes(knownVersions()).filter((v) => v !== tag)
      if (other.length === 1 && !existsSync(notesPath(tag))) {
        console.error(`The notes were written for ${other[0]}, but this release ships as ${tag} (versions are named by the Pacific date). Fix: node tools/release-notes.mjs rename ${other[0]} ${tag}, then commit.`)
      } else if (!existsSync(notesPath(tag))) console.error(`Write and commit release-notes/releases/${tag}.md and release-notes/player/${tag}.md (this release ships as ${tag}).`)
      else console.error(`Fix the notes so the heading, required sections, every ?v= and release link, and the player digest are ready for ${tag}, then commit.`)
      return 1
    }
    case 'rename': {
      const [from, to] = positional
      if (!from || !to) throw new Error('usage: rename <from-version> <to-version>')
      const leftover = renameNotes(from, to, { known: knownVersions() })
      console.log(`Renamed the notes and player digest from ${parseVersion(from).tag} to ${parseVersion(to).tag}; heading and links rewritten. Review and commit.`)
      for (const line of leftover) console.log(`  still names the old version (prose, left as written): ${line}`)
      return 0
    }
    case 'versions': {
      const releases = recordedReleases()
      const pairs = releases ? matchReleases(history(), releases) : { pairs: [], problems: [] }
      for (const r of history()) {
        const p = pairs.pairs.find((x) => x.version === r.version)
        console.log([r.version, r.milestone, r.commit, r.time, r.channel, p?.release ?? ''].join('\t').trimEnd())
      }
      for (const problem of pairs.problems) console.error(`warning: ${problem}`)
      return 0
    }
    case 'draft': {
      const [version, from, to] = positional
      if (!version || !from || !to) throw new Error('usage: draft <version> <from-tag> <to-tag> [--force]')
      const row = historyRow(parseVersion(version).tag)
      const path = notesPath(row.version)
      if (existsSync(path) && !args.includes('--force')) throw new Error(`${path} exists; pass --force to replace it`)
      writeFileSync(path, draftNotes(row, from, to, commitSubjects(from, to)))
      console.log(`Wrote ${path}`)
      return 0
    }
    case 'render': {
      const [version] = positional
      if (!version) throw new Error('usage: render <version> [--assets <dir>]')
      const row = historyRow(parseVersion(version).tag)
      const assets = option(args, '--assets')
      process.stdout.write(renderNotes(readFileSync(notesPath(row.version), 'utf8'), row, readManifest(assets && resolve(assets))))
      return 0
    }
    case 'publish': {
      const [version] = positional
      if (!version) throw new Error('usage: publish <version> [--assets <dir>] [--latest] (--dry-run | --yes-publish)')
      return publish(parseVersion(version).tag, {
        assetsDir: option(args, '--assets'), dryRun: args.includes('--dry-run'), yes: args.includes('--yes-publish'), latest: args.includes('--latest'),
      })
    }
    case 'set-performance': {
      const [version, frameFile] = positional
      if (!version || !frameFile) throw new Error('usage: set-performance <version> <frame-cost.md> [--file <notes.md>]')
      const tag = parseVersion(version).tag
      const target = resolve(option(args, '--file') ?? notesPath(tag))
      if (!existsSync(target)) throw new Error(`notes file not found: ${target}`)
      const updated = upsertPerformanceSection(readFileSync(target, 'utf8'), readFileSync(resolve(frameFile), 'utf8'))
      writeFileSync(target, updated)
      console.log(`Updated ### Performance in ${target}`)
      return 0
    }
    default:
      console.error('usage: node tools/release-notes.mjs <next | check | rename | versions | draft | render | publish | set-performance> ...')
      return 2
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => {
    console.error(`release-notes: ${error.message}`)
    process.exitCode = 1
  })
}
