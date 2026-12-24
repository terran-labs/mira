#!/usr/bin/env node
// Finds work that exists only on this Mac: commits on no remote branch, and files nobody committed,
// in every worktree of the repository and every local branch (#1063). One disk failure loses these.
//
//   node tools/local-rescue.mjs                  list, and update the ledger's record. Changes nothing else
//   node tools/local-rescue.mjs --quick          the same for an hourly job: see quickList()
//   node tools/local-rescue.mjs --push           push the branches marked ready, each under its own name
//   node tools/local-rescue.mjs --push --all     the same, not only those committed to in the last 7 days
//   node tools/local-rescue.mjs --backup         copy those commits and files to the private folder on Nexus
//   node tools/local-rescue.mjs --load <n>       a backup stops above this load of the Mac, 12 if not given
//   node tools/local-rescue.mjs --only <text>    only the branch or worktree path that is exactly <text>
//   node tools/local-rescue.mjs --counts         print the counts without the rows
//   node tools/local-rescue.mjs --out <file>     another record than .runtime/ledger/local-rescue.json
//
// PUSH never forces, never touches main or a release branch, and sends the commit it inspected, not
// whatever the branch holds by then. The repository is public, so a branch is HELD, with the reason,
// when its unpushed commits add pictures, video, sound, meshes, archives or any other binary, a file or
// a message that looks like it holds a secret, a file over 50 MB, more than 20 MB in all or anything
// under .runtime/, or when its name carries no issue number. It asks origin itself what is there now. A
// branch that somebody deleted there is held too: that was a decision. So is any other branch with a
// commit that only the deleted one had there. What could not be checked or asked is held as well, and a
// held branch has a `pushCommand` only when nothing but its age holds it.
// That command is this tool again: a plain `git push`, pasted an hour later, would skip every check.
//
// BACKUP goes to ~/mira-rescue/<date>/<worktree>/ on Nexus and never to GitHub. It overwrites and
// deletes nothing there.
//   Commits: one git bundle with every commit of the branch or worktree that origin lacks, beside a
//   manifest with its `head` and the `base` commits it needs. To restore, in a clone that has those:
//   git fetch <file>.bundle rescued:refs/heads/<name>. A bundle carries whole commits, so when one of
//   them holds what looks like a secret there is no bundle: the row says so, and the run ends 1.
//   Files: one tar of those that are new or changed since the last copy, beside a manifest that says
//   which tar holds every file. To restore, check out the manifest's `head`, unpack the tars it names
//   from oldest to newest, then remove the files under `deleted`.
// Files that git ignores are listed and not copied. Files named like secrets are listed and never
// opened. A file whose text holds something shaped like a key or token is left out too, and only its
// name is ever shown.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { getPriority, loadavg, setPriority, tmpdir } from 'node:os'
import { dirname, extname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ledgerFolder, mainCheckout, option, readRecord, run, SSH, writeWhole } from './lib/lost-work.mjs'
import { issueOf } from './unshipped-report.mjs'

const DAYS = 7
const MB = 1024 * 1024
const TOO_LARGE = 50 * MB
const TOO_MUCH = 20 * MB // that one branch adds. Source never comes near it
const PER_RUN = 200 * MB // of one worktree in one run, newest first. The next run takes the rest
const AT_ONCE = 4 // git processes side by side while it looks; a backup runs one
const BUSY = 12 // the load above which a backup stops: this Mac has 12 cores, and the owner comes first
const OLDEST = 100 // worktrees a quick run reads again although nothing points at them, longest unread first

const MEDIA = new Set(('.png .jpg .jpeg .webp .gif .avif .heic .tif .tiff .bmp .psd .ico .ppm .rgb .rgba .exr .hdr .ktx2 '
  + '.mp4 .mov .webm .avi .mkv .m4v .h264 .wav .mp3 .m4a .ogg .flac .aac .aif .aiff '
  + '.glb .gltf .fbx .blend .obj .usdz .stl .zip .tgz .tar .gz .bz2 .xz .7z .bundle .pack .dmg .pkg .ipa .apk').split(' '))
// What a push holds besides: meshes that may be plain text, and data. Any other binary is found by its content.
const DATA = new Set(('.ply .dae .3ds .usd .usda .usdc .abc .step .stp .iges .igs .x3d .wrl .vox .max .ma .mb .c4d .lwo .skp '
  + '.bin .pdf .sqlite .sqlite3 .db .wasm .ttf .otf .woff .woff2 .dds .tga .basis .ktx').split(' '))
const BUILD = new Set(['node_modules', 'dist', '.wrangler', '__pycache__', '.DS_Store', '.vite', 'coverage', 'playwright-report', 'test-results', 'DerivedData'])

const SECRET_FILE = /^\.env|\.env(\.|$)|^\.dev\.vars|^creator-links|^\.(netrc|npmrc|pypirc|pgpass|htpasswd|git-credentials|dockercfg)$|^service[-_]?account.*\.json$|^id_(rsa|dsa|ecdsa|ed25519)|^authkey_|\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|mobileprovision|cer|crt|asc|gpg)$/i
const SECRET_WORD = new Set(['secret', 'secrets', 'credential', 'credentials', 'token', 'tokens', 'password', 'passwords', 'passwd', 'passphrase', 'apikey', 'apikeys', 'keychain'])
const KEY_HOLDER = new Set(['', '.txt', '.json', '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.plist', '.csv', '.log', '.xml'])

// Written so that git grep -P, git grep -E and JavaScript all read it, so upper and lower case are spelled out.
const anyCase = (words) => words.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)
const NAMED = `(${anyCase('token|secret|api[_-]?key|passw(or)?d|passphrase|credential|private[_-]?key|access[_-]?key')})[A-Za-z0-9_]{0,20}["']?[ \t]*[:=][ \t]*`
const SECRET_TEXT = [
  'creator=[A-Za-z0-9_-]{32}', '-----BEGIN [A-Z ]*PRIVATE KEY', 'gh[pousr]_[A-Za-z0-9]{36}', 'github_pat_[A-Za-z0-9_]{60}', 'glpat-[A-Za-z0-9_-]{20}',
  'sk-(ant|proj)-[A-Za-z0-9_-]{20}', 'sk-[A-Za-z0-9]{32}', '[rs]k_(live|test)_[A-Za-z0-9]{10}', 'whsec_[A-Za-z0-9]{20}', 'npm_[A-Za-z0-9]{30}', 'hf_[A-Za-z0-9]{30}',
  'AKIA[0-9A-Z]{16}', 'xox[baprs]-[A-Za-z0-9-]{20}', 'AIza[0-9A-Za-z_-]{35}', 'ya29[.][A-Za-z0-9_-]{20}', 'sbp_[a-f0-9]{40}', 'tskey-[a-z]+-[A-Za-z0-9]{10}',
  'eyJ[A-Za-z0-9_-]{10,}[.][A-Za-z0-9_-]{10,}', // a signed web token
  '[Bb]earer +[A-Za-z0-9._~+/-]{20}', '://[^ /:@"\']+:[^ /:@"\'$<{]{4,}@', 'hooks[.]slack[.]com/services/T', 'discord(app)?[.]com/api/webhooks/[0-9]',
  // A name and its value: in quotes, 32 characters or more, or 9 and more with a digit among them. `token = readToken()` is none of these.
  `${NAMED}["'][^"' $<{}()]{6,}["']`, `${NAMED}[A-Za-z0-9_+/=-]{32}`, `${NAMED}([A-Za-z_+/-]{8,}[0-9]|[A-Za-z_+/-]{0,8}[0-9][A-Za-z0-9_+/-]{7})`,
].join('|')
/** A file in UTF-16 has a zero byte beside every letter. */
export const holdsSecret = (text) => new RegExp(SECRET_TEXT).test(text.replaceAll('\0', ''))

/**
 * Does any part of this path look like a secret? By name alone: the file is never opened. A path that
 * is `known`, already in git or on the public release line, may use the words: spring-cave-secrets.test.ts
 * is a test about caves.
 */
export function looksSecret(path, known = false) {
  return path.split('/').some((part, i, all) => {
    if (SECRET_FILE.test(part) || /^\.(ssh|aws|gnupg)$/.test(part)) return true
    if (known) return false
    const words = part.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z\d]+/)
    if (words.some((w) => SECRET_WORD.has(w))) return true
    // "key" is a common word in a game's own source, so it counts only on a file that could hold one.
    return i === all.length - 1 && KEY_HOLDER.has(extname(part).toLowerCase()) && words.some((w) => w === 'key' || w === 'keys')
  })
}

/** What the backup does with one uncommitted file. `known` is true for a file git already tracks. */
export function sortFile({ path, size, known }) {
  if (!known && path.split('/').some((part) => BUILD.has(part))) return 'buildOutput'
  if (looksSecret(path, known)) return 'secretLike'
  // Nearly all of it came from Nexus: 48 GB in the main checkout alone on 24 December 2026.
  if (!known && path.startsWith('.runtime/') && MEDIA.has(extname(path).toLowerCase())) return 'evidence'
  return size > TOO_LARGE ? 'tooLarge' : 'keep'
}

export function parseWorktrees(text) {
  return text.split('\n\n').filter((b) => /^worktree /.test(b)).map((b) => ({
    path: /^worktree (.*)$/m.exec(b)[1], head: /^HEAD (\w+)$/m.exec(b)?.[1] ?? null,
    branch: /^branch refs\/heads\/(.*)$/m.exec(b)?.[1] ?? null,
  }))
}

/** `git status --porcelain -z --no-renames --ignored`: tracked files with edits, deleted ones, files nobody added and what git ignores. */
export function parseStatus(text) {
  const found = { changed: [], deleted: [], untracked: [], ignored: [] }
  for (const entry of text.split('\0').filter(Boolean)) {
    const code = entry.slice(0, 2), path = entry.slice(3)
    if (code === '??') found.untracked.push(path)
    else if (code === '!!') found.ignored.push(path)
    else if (code[1] === 'D' || code === 'D ') found.deleted.push(path)
    else found.changed.push(path)
  }
  return found
}

/** `git log --format=%x01%H %ct %P --raw -c --no-abbrev`: each commit's parents, date and the blobs it adds. */
export function parseCommits(text) {
  const commits = new Map()
  let now = null
  for (const line of text.split('\n')) {
    if (line[0] === '\x01') {
      const [hash, date, ...parents] = line.slice(1).split(' ')
      commits.set(hash, now = { date: Number(date), parents: parents.filter(Boolean), adds: [] })
    } else if (line[0] === ':') {
      const [meta, path] = line.split('\t')
      const fields = meta.split(' ')
      const blob = fields.at(-2) // the last hash before the status is the result, for a merge too
      const mode = fields[/^:+/.exec(meta)[0].length] // one mode for each parent, then the result's
      if (!/^0+$/.test(blob)) now.adds.push({ blob, path: path.replace(/^"|"$/g, ''), ...(mode === '160000' && { repository: true }) }) // git quotes odd names
    }
  }
  return commits
}

/** The commits on no remote that `tip` stands on. `commits` holds nothing else, so the walk ends by itself. */
export function unpushedFrom(tip, commits) {
  const found = new Set(), next = [tip]
  while (next.length) {
    const hash = next.pop()
    if (found.has(hash) || !commits.has(hash)) continue
    found.add(hash)
    next.push(...commits.get(hash).parents)
  }
  return found
}

/** The files among `adds` that `test` picks, as a reason, or null. */
function adding(adds, test, what) {
  const paths = [...new Set(adds.filter(test).map((a) => a.path))]
  return paths.length ? `its unpushed commits add ${what}: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}` : null
}

const UNCHECKED = 'its unpushed files could not be checked for secrets'

/**
 * Why these unpushed commits may not leave this Mac at all, not even for the private folder, or null.
 * `adds` are the files they add, `sizes` their bytes by blob, `published` the paths already on the public
 * release line. `checked` holds the blobs with a secret in them, the blobs that are text, and whether a
 * message holds a secret. It is null when the search did not finish.
 */
export function mustStay({ adds, sizes, published, checked }) {
  if (!checked) return UNCHECKED
  return adding(adds, (a) => looksSecret(a.path, published.has(a.path)) || checked.secret.has(a.blob), 'what looks like a secret')
    ?? (checked.message ? 'the message of an unpushed commit holds what looks like a secret' : null)
    ?? adding(adds, (a) => !a.repository && !(sizes.get(a.blob) <= TOO_LARGE), 'a file over 50 MB') // or one whose size nobody could read
}

/** Why they may not be published under any name, or null. */
function unfit({ adds, sizes, published, checked }) {
  const some = (test, what) => adding(adds, test, what)
  const typed = (a, set) => set.has(extname(a.path).toLowerCase()), total = [...new Set(adds.map((a) => a.blob))].reduce((n, b) => n + (sizes.get(b) ?? 0), 0)
  return mustStay({ adds, sizes, published, checked })
    ?? some((a) => a.repository, 'another repository')
    ?? some((a) => a.path.startsWith('.runtime/'), 'private working files')
    ?? some((a) => typed(a, MEDIA) || typed(a, DATA), 'media, meshes, data or archives')
    ?? some((a) => sizes.get(a.blob) > 0 && !checked.text.has(a.blob), 'binary files')
    ?? (total > TOO_MUCH ? `its unpushed commits add ${Math.round(total / MB)} MB in all, over ${TOO_MUCH / MB}` : null)
}

/**
 * May this branch be pushed? Returns the reason it is held, or null. `origin` is what askOrigin() says,
 * `unpushed` the commits it would add there, `follows` whether the local branch only adds commits to the
 * one there. The rest is for unfit().
 */
export function heldBecause({ branch, lastCommit, origin, follows, unpushed, ...commits }, { now, all }) {
  if (/^(main|master|HEAD)$|^release\//.test(branch)) return 'main and release branches are never pushed by this tool'
  if (!origin) return 'origin could not be asked which branches it has and which were deleted there'
  if (origin.tips.has(branch) && !follows) return `origin has a different ${branch}: compare the two by hand, this tool never forces`
  if (!origin.tips.has(branch) && origin.deleted.has(branch)) return `${branch} was deleted on origin on ${origin.deleted.get(branch).slice(0, 10)}: ask before bringing it back`
  const old = origin.takenDown.get([...unpushed].find((c) => origin.takenDown.has(c))) // the same work under another name
  if (old) return `it holds ${old}, which was deleted on origin on ${origin.deleted.get(old).slice(0, 10)}: ask before bringing it back`
  const issue = issueOf(branch)
  if (!issue || !new RegExp(`(^|\\D)${issue}(\\D|$)`).test(branch)) {
    const [kind, ...rest] = branch.includes('/') ? branch.split('/') : ['fix', branch]
    return `no issue number in the name: git branch -m ${branch} ${kind}/${issue ?? '<issue>'}-${rest.join('-')}`
  }
  return unfit(commits) ?? (all || lastCommit > now - DAYS * 86400 ? null : `last commit is over ${DAYS} days old: --all includes it`)
}

/** Is this file held on Nexus just as it is now? `archives`, when given, are the tars that are really there. */
const isHeld = (f, held, archives) => !!held && held.size === f.size && held.mtime === f.mtime && (!archives || archives.has(held.in))

/** The files to copy now: those no archive on Nexus holds in their present state, newest first, up to `most` bytes. */
export function dueFiles(files, index, archives, most = PER_RUN) {
  const due = files.filter((f) => !isHeld(f, index[f.path], archives)).sort((a, b) => b.mtime - a.mtime)
  let bytes = 0
  const take = due.filter((f, i) => (bytes += f.size) <= most || i === 0)
  return { take, left: due.length - take.length }
}

/** A folder name that is safe in a shell and different for every worktree. */
export function folderFor(path, main) {
  const name = relative(dirname(main), path).replace(/^(\.\.\/)+/, '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-80)
  return `${name}-${createHash('sha1').update(path).digest('hex').slice(0, 6)}`
}

/**
 * Which worktrees a quick run reads: those that held something last time, those where git did
 * anything since they were last read, and the OLDEST longest unread. So an edit that no git command
 * has noticed is still found within a day, and an idle worktree is not read every hour.
 */
export function quickList(worktrees, { readAt, held, touched }) {
  const sure = worktrees.filter((w) => held.has(w.path) || !readAt[w.path] || (touched.get(w.path) ?? Infinity) > readAt[w.path])
  const rest = worktrees.filter((w) => !sure.includes(w)).sort((a, b) => readAt[a.path] - readAt[b.path])
  return [...sure, ...rest.slice(0, OLDEST)]
}

/** When git last wrote to each worktree's own index or HEAD: its path to a time in ms. */
function lastTouched(main) {
  const at = (folder) => Math.max(0, ...['index', 'HEAD', 'logs/HEAD'].map((f) => { try { return lstatSync(join(folder, f)).mtimeMs } catch { return 0 } }))
  const all = join(main, '.git', 'worktrees'), found = new Map([[main, at(join(main, '.git'))]])
  for (const name of existsSync(all) ? readdirSync(all) : []) {
    try { found.set(dirname(readFileSync(join(all, name, 'gitdir'), 'utf8').trim()), at(join(all, name))) } catch { /* being added or removed */ }
  }
  return found
}

async function pool(items, work) {
  const queue = items.entries()
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (const [i, item] of queue) await work(item, i) }))
}

/**
 * One run at a time for one record: two would overwrite each other's index. Returns the process that is
 * busy, or null when this one may go on. A lock left by a run that was killed is taken over.
 */
function busyWith(file) {
  for (;;) {
    const mine = `${file}.${process.pid}`
    try {
      writeFileSync(mine, String(process.pid), { mode: 0o600 })
      linkSync(mine, file) // so the lock is never there without its owner
      process.on('exit', () => rmSync(file, { force: true }))
      return null
    } catch (e) { if (e.code !== 'EEXIST') throw e } finally { rmSync(mine, { force: true }) }
    try {
      const pid = Number(readFileSync(file, 'utf8'))
      if (pid > 0 && Date.now() - lstatSync(file).mtimeMs < 3 * 3600_000) { process.kill(pid, 0); return pid }
    } catch { /* that process is gone */ }
    rmSync(file, { force: true })
  }
}

/**
 * What origin has now, asked afresh, because git here only remembers the last fetch: the tip of every
 * branch, when a branch was deleted there in the last year, and which commit each deletion took down.
 * Null when a question had no answer.
 */
async function askOrigin(main) {
  const lines = (r) => r.out.split('\n').filter(Boolean).map((l) => l.split('\t')), name = (ref) => ref.replace(/^refs\/heads\//, '')
  const [there, gone] = await Promise.all([
    run('git', ['-C', main, 'ls-remote', 'origin', 'refs/heads/*'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }),
    run('gh', ['api', '--paginate', 'repos/{owner}/{repo}/activity?activity_type=branch_deletion&time_period=year&per_page=100', '--jq', '.[] | [.ref, .timestamp, .before] | @tsv'], { cwd: main }),
  ])
  if (there.code || !there.out || gone.code) return null
  return { tips: new Map(lines(there).map(([tip, ref]) => [name(ref), tip])),
    deleted: new Map(lines(gone).reverse().map(([ref, at]) => [name(ref), at])), // newest first, so the last deletion stays
    takenDown: new Map(lines(gone).map(([ref, , tip]) => [tip, name(ref)])) }
}

/** Those of these commits that this repository holds. */
const known = async (main, tips) => new Set((await git(main, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: tips.join('\n') + '\n' })).split('\n').filter((l) => l.endsWith(' commit')).map((l) => l.split(' ')[0]))

/**
 * The blobs that git grep finds something in; binary ones are never among them. Throws unless all were
 * read: a search that was stopped half way must not say "nothing found".
 */
async function matching(main, blobs, args) {
  const found = new Set()
  for (let i = 0; i < blobs.length; i += 5000) { // more would not fit on one command line
    const r = await run('git', ['-C', main, 'grep', '-l', '-I', ...args, ...blobs.slice(i, i + 5000)], { limitMs: 180_000 })
    if (![0, 1].includes(r.code) || r.err) throw new Error(r.err.split('\n')[0] || `git grep ended with ${r.code}`)
    for (const blob of r.out.split('\n').filter(Boolean)) found.add(blob)
  }
  return found
}

const git = async (cwd, args, more) => {
  // No optional locks: this must never make another builder's git command fail on index.lock.
  const r = await run('git', ['--no-optional-locks', '-C', cwd, ...args], { limitMs: 300_000, ...more }) // slow, on a Mac that is busy
  if (r.code) throw new Error(`git ${args.find((a) => /^[a-z]+(-[a-z]+)*$/.test(a))} in ${cwd}: ${r.err.split('\n')[0]}`)
  return r.out
}

/** The uncommitted files of one worktree, sorted into what the backup keeps and what it leaves out. */
async function readFiles(path, worktrees) {
  const status = parseStatus(await git(path, ['-c', 'core.preloadIndex=false', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching']))
  // What git ignores is not copied, only named. A folder that is ignored whole is one name.
  const files = [], skipped = { ignored: status.ignored.filter((p) => !p.startsWith('.runtime/ledger/') && !p.split('/').some((part) => BUILD.has(part))), secretLike: [], tooLarge: [], otherRepositories: [], unreadable: [], evidence: 0, buildOutput: 0 }
  let newest = 0
  for (const [list, known] of [[status.changed, true], [status.untracked, false]]) {
    for (const name of list) {
      if (name.endsWith('/')) { // a repository inside this one; a worktree of ours has a row of its own
        if (!worktrees.has(join(path, name))) skipped.otherRepositories.push(name)
        continue
      }
      let s
      try { s = lstatSync(join(path, name)) } catch { continue } // gone since git looked
      const file = { path: name, size: s.size, mtime: Math.floor(s.mtimeMs), known, link: s.isSymbolicLink() }
      const kind = sortFile(file)
      if (kind === 'keep') files.push(file)
      else if (Array.isArray(skipped[kind])) skipped[kind].push(name)
      else skipped[kind]++
      if (kind === 'keep') newest = Math.max(newest, file.mtime) // what is left out is listed under `skipped`
    }
  }
  return { ...status, files, skipped, newest }
}

/** Everything the listing knows, from git alone. */
async function survey(main, only, index, save) {
  const listed = parseWorktrees(await git(main, ['worktree', 'list', '--porcelain'])).filter((w) => existsSync(w.path))
  const worktrees = listed.filter((w) => existsSync(join(w.path, '.git')))
  const notWorktrees = listed.filter((w) => !worktrees.includes(w)).map((w) => w.path) // a folder whose .git is gone: nothing to compare it with
  const refs = async (where, strip) => new Map((await git(main, ['for-each-ref', `--format=%(refname:lstrip=${strip})%09%(objectname)`, where])).split('\n').filter(Boolean).map((l) => l.split('\t')))
  const heads = await refs('refs/heads', 2), loose = [...new Set(worktrees.filter((w) => !w.branch && w.head).map((w) => w.head))]
  // What is on origin is what origin says. This Mac's memory of it keeps branches that were deleted there, so
  // commits that are gone would count as public. It serves only when origin does not answer, and then all is held.
  const origin = await askOrigin(main), remote = origin?.tips ?? await refs('refs/remotes/origin', 3), onOrigin = await known(main, [...remote.values()])
  const notThere = [...onOrigin].map((t) => `^${t}`)
  // From the tips that were taken down to every commit that went with them. A tip this Mac never had cannot be followed.
  const gone = origin ? await known(main, [...origin.takenDown.keys()]) : new Set()
  const unseen = (origin?.takenDown.size ?? 0) - gone.size
  if (gone.size) for (const l of (await git(main, ['log', '--format=%H %S', '--stdin'], { input: [...gone, ...notThere].join('\n') + '\n' })).split('\n').filter(Boolean)) {
    const [commit, tip] = l.split(' ')
    if (!origin.takenDown.has(commit)) origin.takenDown.set(commit, origin.takenDown.get(tip))
  }
  // The tips by name, not --branches: a builder may commit between two of these commands.
  const log = (...how) => git(main, ['-c', 'core.quotePath=false', 'log', ...how, '--stdin'], { input: [...heads.values(), ...loose, ...notThere].join('\n') + '\n' })
  const [raw, messages] = await Promise.all([log('--format=%x01%H %ct %P', '--raw', '-c', '--no-abbrev', '--no-renames'), log('--format=%x01%H%n%B')])
  const commits = parseCommits(raw), telling = new Set(messages.split('\x01').filter(holdsSecret).map((m) => m.split('\n')[0]))
  const blobs = [...new Set([...commits.values()].flatMap((c) => c.adds.filter((a) => !a.repository).map((a) => a.blob)))]
  const sizes = new Map((await git(main, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], { input: blobs.join('\n') + '\n' })).split('\n').filter((l) => /^\w+ \d+$/.test(l)).map((l) => l.split(' ')).map(([b, n]) => [b, Number(n)]))
  const line = [...remote].filter(([r, tip]) => /^(main|release\/beta-\d+)$/.test(r) && onOrigin.has(tip)).sort(([a], [b]) => (b.split('-')[1] ?? 0) - (a.split('-')[1] ?? 0))[0]?.[1]
  const published = new Set(line ? (await git(main, ['ls-tree', '-r', '--name-only', '-z', line])).split('\0') : [])

  const paths = new Set(worktrees.map((w) => w.path + '/')), read = new Map(), problems = [], unreadable = []
  const wanted = only ? worktrees.filter((w) => w.path === only || w.branch === only)
    : process.argv.includes('--quick') ? quickList(worktrees, { readAt: index.readAt, held: new Set(index.held), touched: lastTouched(main) }) : worktrees
  // Kept as it goes, so a run that is stopped does not leave the next one to read everything again.
  const held = new Set(index.held.filter((p) => paths.has(p + '/'))), keep = () => { index.held = [...held]; save() }
  await pool(wanted, async (w) => {
    const startedAt = Date.now() // before the files are read, so an edit made meanwhile counts as newer than the copy
    try {
      const own = await readFiles(w.path, paths)
      read.set(w.path, { startedAt, ...own })
      index.readAt[w.path] = startedAt
      held[own.changed.length || own.untracked.length || own.deleted.length ? 'add' : 'delete'](w.path)
      if (read.size % 25 === 0) keep()
    } catch (e) { if (existsSync(join(w.path, '.git'))) unreadable.push({ path: w.path, why: e.message.slice(0, 300) }) } // else a builder removed it just now
  })
  for (const p of Object.keys(index.readAt)) if (!paths.has(p + '/')) delete index.readAt[p]
  keep()
  // Without origin's word this list rests on what this Mac remembers, so it is not a good one.
  if (!origin) problems.push('origin could not be asked which branches it has and which were deleted there, so every branch is held')
  // A broken worktree is named, and the rest of the list is good. When most are broken, something else is
  // wrong. And a backup that had to leave one out is no good one.
  if (process.argv.includes('--backup')) problems.push(...unreadable.map((u) => `${u.path} was not copied, because it could not be read: ${u.why}`))
  else if (unreadable.length > read.size) problems.push(`${unreadable.length} worktrees could not be read, the first: ${unreadable[0].why}`)

  // Only the names of blobs that match come back, never their text.
  let secret = null, text = null
  try {
    // 6 s against 33 for -E over 3,436 files, but not every git is built with it.
    const secrets = async () => { try { return await matching(main, blobs, ['-P', '-e', SECRET_TEXT]) } catch { return matching(main, blobs, ['-E', '-e', SECRET_TEXT]) } }
    ;[secret, text] = await Promise.all([secrets(), matching(main, blobs, ['-e', ''])]) // every file has a line, unless it is binary or empty
  } catch (e) {
    secret = null
    problems.push(`the unpushed files could not be checked for secrets, so every branch is held: ${e.message}`)
  }
  const options = { now: Date.now() / 1000, all: process.argv.includes('--all') }
  const rows = []
  const places = [...worktrees.map((w) => ({ ...w, head: heads.get(w.branch) ?? w.head })), ...[...heads].filter(([b]) => !worktrees.some((w) => w.branch === b)).map(([branch, head]) => ({ path: null, branch, head }))]
  const reach = new Map([...heads].filter(([, tip]) => commits.has(tip)).map(([b, tip]) => [b, unpushedFrom(tip, commits)]))
  for (const { path, branch, head } of places) {
    if (only && only !== path && only !== branch) continue
    const own = read.get(path), unpushed = reach.get(branch) ?? unpushedFrom(head, commits)
    if (!unpushed.size && !own?.changed.length && !own?.untracked.length && !own?.deleted.length) continue
    const copy = index.copies[path], still = own?.files.filter((f) => !isHeld(f, copy?.files[f.path])).length ?? 0
    const checked = secret && text && { secret, text, message: [...unpushed].some((h) => telling.has(h)) }
    const given = { adds: [...unpushed].flatMap((h) => commits.get(h).adds), sizes, published, checked }
    let held = null, command = null
    if (unpushed.size && branch) {
      const tip = origin?.tips.get(branch)
      const follows = tip ? (await run('git', ['-C', main, 'merge-base', '--is-ancestor', tip, head])).code === 0 : true
      const why = (all) => heldBecause({ branch, lastCommit: commits.get(head).date, origin, follows, unpushed, ...given }, { ...options, all })
      held = why(options.all)
      if (!why(true) && /^[\w./+=@-]+$/.test(branch)) command = `node ${fileURLToPath(import.meta.url)} --push --only ${branch}${why(false) ? ' --all' : ''}`
    } else if (unpushed.size) {
      const on = [...reach].find(([, set]) => set.has(head))?.[0]
      held = unfit(given) ?? (on ? `no branch checked out; the local branch ${on} holds the same commits` : `no branch holds these commits: git branch fix/<issue>-<name> ${head.slice(0, 9)}`)
    }
    // What the commits stand on, which is on origin. If a branch that held it goes from there, this row has more to save than its bundle holds.
    const base = [...new Set([...unpushed].flatMap((h) => commits.get(h).parents))].filter((h) => !commits.has(h)), kept = unpushed.size ? index.bundles[head] : null
    rows.push({
      path, branch, head, base, unpushed: unpushed.size, lastCommitAt: unpushed.size ? new Date(commits.get(head).date * 1000).toISOString() : null,
      push: !unpushed.size ? 'none' : held ? 'held' : 'ready', heldBecause: held, pushCommand: command,
      pushedTo: !unpushed.size && remote.get(branch) ? branch : null,
      bundledTo: kept?.to ?? null, bundledAt: kept?.base.every((h) => !unpushed.has(h)) ? kept.at : null, bundleHeld: unpushed.size ? mustStay(given) : null,
      files: (own?.changed.length ?? 0) + (own?.deleted.length ?? 0), untracked: own?.untracked.length ?? 0,
      newestEdit: own?.newest ? new Date(own.newest).toISOString() : null, copiedTo: copy?.to ?? null, copiedAt: still ? null : copy?.at ?? null, stillToCopy: still,
      skipped: own?.skipped ?? null, own,
    })
  }
  return { rows, problems, notWorktrees, unreadable, total: worktrees.length, read: read.size, origin, looked: reach, unseen }
}

/** Pushes the ready rows. `origin` is what the survey saw there, `looked` the commits it looked at, by branch. */
async function push(rows, main, { origin, looked }) {
  const problems = []
  let refused = 0
  for (const row of rows.filter((r) => r.push === 'ready')) {
    // Others push and delete meanwhile. What git sends is all that origin lacks now, and every commit of it must have been looked at.
    const now = await askOrigin(main)
    if (!now) { problems.push(`${row.branch} was not pushed, nor any after it: origin could not be asked again`); break }
    const sends = (await git(main, ['rev-list', '--stdin'], { input: [row.head, ...[...await known(main, [...now.tips.values()])].map((t) => `^${t}`)].join('\n') + '\n' })).split('\n').filter(Boolean)
    if (now.tips.get(row.branch) !== origin.tips.get(row.branch) || now.deleted.get(row.branch) !== origin.deleted.get(row.branch) || !sends.every((c) => looked.get(row.branch).has(c) && !now.takenDown.has(c))) {
      problems.push(`${row.branch} was not pushed: origin has changed since its commits were looked at. Run this again`)
      continue
    }
    // The inspected commit under the branch's own name. Without a plus sign the remote refuses anything but new commits on top.
    const r = await run('git', ['-C', main, 'push', '--porcelain', 'origin', `${row.head}:refs/heads/${row.branch}`], { limitMs: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
    console.log(`${r.code ? 'NOT PUSHED' : 'pushed'}  ${row.branch}  ${row.head.slice(0, 9)}  ${row.unpushed} commits${r.code ? `  ${r.err.split('\n')[0]}` : ''}`)
    refused = r.code ? refused + 1 : 0
    if (r.code) problems.push(`${row.branch} was not pushed`)
    else Object.assign(row, { push: 'none', unpushed: 0, pushedTo: row.branch, pushCommand: null })
    if (refused === 3) { problems.push('three pushes in a row failed, so the rest were not tried'); break }
  }
  return problems
}

/** Streams one tar to Nexus and returns its SHA-256 as read here and as written there. */
function sendTar(cwd, names, remote) {
  return new Promise((done) => {
    const hash = createHash('sha256'), said = [], wrong = []
    const tar = spawn('tar', ['--null', '-T', '-', '-czf', '-'], { cwd, env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
    const clock = setTimeout(() => { wrong.unshift(Buffer.from('stopped after 15 minutes\n')); tar.kill(); ssh.kill() }, 15 * 60_000) // its own two children
    const ssh = spawn('ssh', [...SSH, `umask 077 && mkdir -p ${dirname(remote)} && cat > ${remote}.part && shasum -a 256 < ${remote}.part`], { stdio: ['pipe', 'pipe', 'pipe'] })
    const codes = {}
    const end = (who) => (code) => { codes[who] = code ?? 1; if ('tar' in codes && 'ssh' in codes) { clearTimeout(clock); done({ ok: !codes.tar && !codes.ssh, here: hash.digest('hex'), there: Buffer.concat(said).toString().split(' ')[0], why: Buffer.concat(wrong).toString().trim().split('\n')[0] }) } }
    tar.on('error', (e) => wrong.push(Buffer.from(e.message))).on('close', end('tar'))
    ssh.on('error', (e) => wrong.push(Buffer.from(e.message))).on('close', end('ssh'))
    tar.stdout.on('data', (d) => hash.update(d))
    for (const s of [tar.stdin, ssh.stdin]) s.on('error', () => {})
    for (const s of [tar.stderr, ssh.stderr]) s.on('data', (d) => wrong.push(d))
    ssh.stdout.on('data', (d) => said.push(d))
    tar.stdout.pipe(ssh.stdin)
    tar.stdin.end(names.join('\0') + '\0')
  })
}

/** Says that this Mac is too busy for a backup to go on, or null. What is left waits for the next run. */
const tooBusy = (left) => (loadavg()[0] > Number(option('--load', BUSY)) ? `the backup stopped, because the load of this Mac is ${loadavg()[0].toFixed(1)}: ${left} left for the next run` : null)

/**
 * Saves the commits that origin lacks: one bundle for each commit that a branch or worktree stands at. They
 * are made here one after the other and sent together, because a connection takes longer than a bundle.
 */
async function bundle(rows, main, index, save, archives, unreadable) {
  if (rows.some((r) => r.bundleHeld === UNCHECKED)) return ['no commits were saved, because they could not be checked for secrets']
  const problems = rows.filter((r) => r.bundleHeld).map((r) => `the commits of ${r.path ?? r.branch} were not saved: ${r.bundleHeld}`), due = new Map(), made = []
  for (const r of rows.filter((r) => r.unpushed && !r.bundleHeld)) {
    if (r.bundledTo && !archives.has(r.bundledTo.replace('mira-rescue/', ''))) Object.assign(r, { bundledTo: null, bundledAt: null })
    if (!r.bundledAt) due.set(r.head, [...(due.get(r.head) ?? []), r])
  }
  if (!due.size) return problems
  const now = new Date(), day = now.toLocaleDateString('sv'), time = now.toLocaleTimeString('sv').replaceAll(':', ''), scratch = mkdtempSync(join(tmpdir(), 'mira-bundles-'))
  try {
    // A bundle can only name a ref. This empty repository reads the same objects, so none of ours is touched,
    // and the bundle holds the commit that was looked at, whatever its branch holds by now.
    const own = join(scratch, 'git'), out = join(scratch, 'out')
    await git(main, ['init', '-q', '--bare', own])
    writeFileSync(join(own, 'objects', 'info', 'alternates'), (await git(main, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])))
    let left = due.size
    for (const [head, [row, ...others]] of due) {
      const busy = tooBusy(`the commits of ${left} branches or worktrees are`)
      if (busy) { problems.push(busy); break }
      left--
      const file = `${day}/${folderFor(row.path ?? join(main, 'branch', row.branch), main)}/${time}-${head.slice(0, 9)}.bundle`, to = join(out, file)
      try {
        mkdirSync(dirname(to), { recursive: true })
        await git(own, ['update-ref', 'refs/heads/rescued', head])
        await git(own, ['-c', 'pack.threads=1', 'bundle', 'create', '-q', to, 'refs/heads/rescued', ...row.base.map((h) => `^${h}`)])
        const sha256 = createHash('sha256').update(readFileSync(to)).digest('hex')
        writeFileSync(`${to}.json`, JSON.stringify({ worktree: row.path, branch: row.branch, alsoAt: others.map((r) => r.path ?? r.branch), head, base: row.base, commits: row.unpushed, at: now.toISOString(), sha256 }, null, 1) + '\n')
        made.push({ head, file, sha256 })
      } catch (e) {
        const path = row.path ?? row.branch, why = `its commits could not be saved: ${e.message}`
        unreadable.push({ path, why })
        problems.push(`${path}: ${why}`)
      }
    }
    if (!made.length) return problems
    const tar = `mira-rescue/${day}/commits-${time}.tgz`, sent = await sendTar(out, made.flatMap(({ file }) => [file, `${file}.json`]), tar)
    // Unpacked only when it has arrived whole, and over nothing that is there. Then every bundle is read back. The tar was this run's own.
    const saved = sent.ok && sent.here === sent.there
      ? await run('ssh', [...SSH, `umask 077 && tar -xzkf ${tar}.part -C mira-rescue && (cd mira-rescue && shasum -a 256 -c -) && rm ${tar}.part`], { input: made.map((m) => `${m.sha256}  ${m.file}\n`).join('') })
      : { code: 1, err: sent.why || 'the copy on Nexus differs from what was sent' }
    if (saved.code) return [...problems, `the commits of ${made.length} branches or worktrees were not saved: ${saved.err.split('\n')[0]}`]
    for (const { head, file } of made) {
      index.bundles[head] = { to: `mira-rescue/${file}`, at: now.toISOString(), base: due.get(head)[0].base }
      for (const r of due.get(head)) Object.assign(r, { bundledTo: index.bundles[head].to, bundledAt: index.bundles[head].at })
    }
    save()
    console.log(`saved the commits of ${made.reduce((n, { head }) => n + due.get(head).length, 0)} branches or worktrees in ${made.length} bundles`)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
  return problems
}

async function backup(rows, main, index, save, unreadable) {
  const there = await run('ssh', [...SSH, 'test ! -d mira-rescue || find mira-rescue -name "*.tgz" -o -name "*.bundle"'])
  if (there.code) return [`Nexus could not be reached, so nothing was copied: ${there.err.split('\n').at(-1)}`]
  const archives = new Set(there.out.split('\n').filter(Boolean).map((l) => l.replace(/^mira-rescue\//, '')))
  const problems = [], more = rows.filter((r) => r.path && r.own && (r.own.files.length || r.own.deleted.length))
  try { problems.push(...await bundle(rows, main, index, save, archives, unreadable)) } catch (e) { problems.push(`no commits were saved: ${e.message}`) }
  for (const [i, row] of more.entries()) {
    const busy = tooBusy(`the files of ${more.length - i} worktrees are`)
    if (busy) { problems.push(busy); break }
    const { deleted, skipped, startedAt } = row.own
    const known = index.copies[row.path]?.files ?? {}, name = folderFor(row.path, main), when = new Date(startedAt)
    const files = row.own.files.filter((f) => {
      if (f.link || isHeld(f, known[f.path], archives)) return true // tar keeps a link as a link; a held file was looked at before
      let text
      try { text = readFileSync(join(row.path, f.path), 'latin1') } catch { skipped.unreadable.push(f.path); return false }
      if (holdsSecret(text)) { skipped.secretLike.push(f.path); return false }
      return true
    })
    const day = when.toLocaleDateString('sv'), time = when.toLocaleTimeString('sv').replaceAll(':', '')
    const { take, left } = dueFiles(files, known, archives)
    if (take.length) {
      const archive = `${day}/${name}/${time}.tgz`
      const sent = await sendTar(row.path, take.map((f) => f.path), `mira-rescue/${archive}`)
      if (!sent.ok || sent.here !== sent.there) { problems.push(`${row.path} was not copied: ${sent.why || 'the copy on Nexus differs from what was sent'}`); continue }
      const holds = Object.fromEntries(files.flatMap((f) => (take.includes(f) ? [[f.path, { size: f.size, mtime: f.mtime, in: archive }]] : known[f.path] ? [[f.path, known[f.path]]] : [])))
      const manifest = { worktree: row.path, branch: row.branch, head: row.head, at: when.toISOString(), archive, sha256: sent.here, files: holds, notYetCopied: left, deleted, skipped }
      const base = `mira-rescue/${archive}`
      const named = await run('ssh', [...SSH, `umask 077 && cat > ${base}.json.part && mv -n ${base}.part ${base} && mv -n ${base}.json.part ${base}.json`], { input: JSON.stringify(manifest, null, 1) + '\n' })
      if (named.code) { problems.push(`${row.path} was sent but not named on Nexus: ${named.err.split('\n')[0]}`); continue }
      index.copies[row.path] = { to: `mira-rescue/${name}`, at: left ? null : when.toISOString(), files: holds }
      save()
      console.log(`copied  ${row.path}  ${take.length} files${left ? `, ${left} left for the next run` : ''}`)
    }
    // `copiedAt` is set only when every file it keeps is held there.
    Object.assign(row, { stillToCopy: left, copiedTo: index.copies[row.path]?.to ?? null, copiedAt: left ? null : index.copies[row.path]?.at ?? null })
  }
  return problems
}

async function main() {
  // Behind everything the owner is doing; git, tar and ssh inherit it. A scheduled job may start lower already, and going up is refused.
  if (getPriority() < 10) setPriority(10)
  const flag = (f) => process.argv.includes(f), main = await mainCheckout(), folder = ledgerFolder(main), only = option('--only')
  const file = option('--out') ?? join(folder, 'local-rescue.json'), previous = readRecord(file), at = new Date().toISOString()
  // What this tool remembers between runs: when it read each worktree, which held something, and what Nexus has.
  const indexFile = file.replace(/(\.json)?$/, '-index.json'), index = { readAt: {}, held: [], copies: {}, bundles: {}, ...readRecord(indexFile) }
  const save = () => writeWhole(indexFile, index), busy = busyWith(`${indexFile}.lock`)
  if (busy) { console.error(`another run, process ${busy}, is at work on this record, so this one did nothing`); process.exitCode = 75; return }
  let found
  try { found = await survey(main, only, index, save) } catch (e) {
    // Say so and keep what is known: no record at all reads as nothing to rescue.
    writeWhole(file, { version: 1, source: 'local-rescue', goodAt: null, rows: [], ...previous, at, ok: false, problem: e.message })
    console.error(`PROBLEM  ${e.message}`)
    process.exitCode = 1
    return
  }
  const { rows, problems, notWorktrees, unreadable, total, read, unseen } = found
  if (flag('--push') && found.origin) try { problems.push(...await push(rows, main, found)) } catch (e) { problems.push(`pushing stopped: ${e.message}`) }
  if (flag('--backup')) problems.push(...await backup(rows, main, index, save, unreadable))
  save()

  const sum = (f) => rows.reduce((n, r) => n + f(r), 0)
  if (!flag('--counts')) {
    for (const r of rows) {
      console.log(`\n${r.path ?? '(no worktree)'}  ${r.branch ?? '(no branch)'}  ${r.head.slice(0, 9)}`)
      if (r.unpushed) console.log(`  ${r.unpushed} commits on no remote, ${r.push}${r.heldBecause ? `: ${r.heldBecause}` : ''}${r.pushCommand ? `\n  ${r.pushCommand}` : ''}`)
      if (r.unpushed) console.log(`  ${r.bundleHeld ? `never saved elsewhere: ${r.bundleHeld}` : r.bundledAt ? `commits saved ${r.bundledAt}` : 'commits not saved'}`)
      if (r.files || r.untracked) console.log(`  ${r.files} changed files, ${r.untracked} new, last edit ${r.newestEdit ?? 'unknown'}, ${r.copiedAt ? `copied ${r.copiedAt}` : 'not copied'}`)
      if (r.skipped?.secretLike.length) console.log(`  looks like a secret, not opened and not copied: ${r.skipped.secretLike.join(', ')}`)
      if (r.skipped?.tooLarge.length) console.log(`  over 50 MB, not copied: ${r.skipped.tooLarge.join(', ')}`)
      if (r.skipped?.ignored.length) console.log(`  ignored by git, not copied: ${r.skipped.ignored.slice(0, 10).join(', ')}${r.skipped.ignored.length > 10 ? ` and ${r.skipped.ignored.length - 10} more` : ''}`)
      if (r.skipped?.otherRepositories.length) console.log(`  another repository, not copied: ${r.skipped.otherRepositories.join(', ')}`)
    }
    console.log('')
  }
  const reasons = {}
  for (const r of rows) if (r.push === 'held') { const why = r.heldBecause.split(/[:;]/)[0].replace(r.branch, 'branch').replace(/ on \d{4}-\d\d-\d\d$/, ''); reasons[why] = (reasons[why] ?? 0) + 1 }
  console.log(`read the files of ${read} of ${total} worktrees${notWorktrees.length ? `, and ${notWorktrees.length} folders have lost their .git, so nobody can say what changed there: ${notWorktrees.join(', ')}` : ''}`)
  console.log(`commits on no remote: ${rows.filter((r) => r.unpushed).length} branches or worktrees, ${rows.filter((r) => r.push === 'ready').length} ready to push, ${rows.filter((r) => r.push === 'held').length} held`)
  for (const [why, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`  held ${String(n).padStart(4)}  ${why}`)
  if (unseen) console.log(`  not compared: ${unseen} branches deleted on origin whose last commit was never on this Mac. A part of one of them would not be noticed`)
  console.log(`  ${rows.filter((r) => r.bundledAt).length} have their commits saved on Nexus, ${rows.filter((r) => r.unpushed && !r.bundledAt && !r.bundleHeld).length} have not, ${rows.filter((r) => r.bundleHeld).length} must stay on this Mac`)
  console.log(`uncommitted files: ${rows.filter((r) => r.files || r.untracked).length} worktrees, ${sum((r) => r.files)} changed, ${sum((r) => r.untracked)} new`)
  console.log(`  a backup would keep ${sum((r) => r.own?.files.length ?? 0)} files, ${Math.round(sum((r) => (r.own?.files ?? []).reduce((n, f) => n + f.size, 0)) / MB)} MB`)
  console.log(`  left out: ${sum((r) => r.skipped?.secretLike.length ?? 0)} that look like secrets, ${sum((r) => r.skipped?.tooLarge.length ?? 0)} over 50 MB, ${sum((r) => r.skipped?.evidence ?? 0)} pictures and archives under .runtime, ${sum((r) => r.skipped?.buildOutput ?? 0)} build files, ${sum((r) => r.skipped?.ignored.length ?? 0)} files or folders that git ignores, ${sum((r) => r.skipped?.otherRepositories.length ?? 0)} other repositories`)
  for (const u of unreadable) console.error(`NOT READ  ${u.path}: ${u.why}`)
  for (const p of problems) console.error(`PROBLEM  ${p}`)

  for (const r of rows) { delete r.own; delete r.base }
  const ok = !problems.length
  // A look at one worktree must not replace the record of all of them.
  if (!only || option('--out')) writeWhole(file, { version: 1, source: 'local-rescue', at, goodAt: ok ? at : previous?.goodAt ?? null, ok, problem: ok ? null : `${problems.length} problems, the first: ${problems[0]}`, worktrees: total, read, notWorktrees, unreadable, rows })
  if (!ok) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
