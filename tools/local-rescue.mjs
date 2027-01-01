#!/usr/bin/env node
// Finds work that exists only on this Mac: commits on no remote branch, and files nobody committed, in
// every worktree and local branch, and commits that only a stash entry, a tag or another ref holds
// (#1063). One disk failure loses these.
//
//   node tools/local-rescue.mjs                  list, and update the ledger's record. Changes nothing else
//   node tools/local-rescue.mjs --quick          the same for an hourly job: see quickList()
//   node tools/local-rescue.mjs --push           push the branches marked ready, each under its own name
//   node tools/local-rescue.mjs --push --all     the same, not only those committed to in the last 7 days
//   node tools/local-rescue.mjs --backup         copy those commits and files to the private folder on Nexus
//   node tools/local-rescue.mjs --backup --commits   the commits only: reads no worktree's files and leaves the record as it is
//   node tools/local-rescue.mjs --backup --files     the files only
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
// BACKUP goes to ~/mira-rescue/<date>/<worktree>/ on Nexus and never to GitHub. That folder is open to
// our own user only, or nothing is sent. It overwrites and deletes nothing there. It runs one git, or two
// that feed each other, and one transfer at a time, and stops when a release holds this Mac or its load is too high. What it did not
// save it names, with the reason, and then it ends 1. The record is `ok` all the same: that says whether
// the list is good.
//   Commits: one git bundle with every commit of the branch or worktree that origin lacks, beside a
//   manifest with its `head`, its `sha256` and the `base` commits it needs. To restore, compare the
//   sha256 first, then in a clone that has the base: git fetch <file>.bundle rescued:refs/heads/<name>.
//   A bundle carries whole commits, so when one of them holds what looks like a secret, or a binary
//   nobody can search for one, there is no bundle. What the same file on origin's main says already is no
//   secret, and neither are two names in two files (HARMLESS). The output counts what passed for such a reason.
//   Files: one tar of those that are new or changed since the last copy, beside a manifest that says
//   which tar holds every file. A file that is byte for byte on main or a release branch is not sent:
//   the manifest names its `blob`. To restore, check out the manifest's `head`, unpack the tars it names
//   from oldest to newest, git cat-file blob <blob> for the others, then remove the files under `deleted`.
// Files that git ignores are listed and not copied; build output and caches are only counted. What a browser
// test left under output/playwright/ is build output too, unless it is a script, a note or a patch, and
// each such folder is named with its count and size. Files named like secrets are listed and never opened.
// A file that holds something shaped like a key or token, or a binary nobody can search, is left out too,
// and only its name is ever shown.
// In some places this tool opens no file, not even to search it, and shows only how many there are, their
// size and the newest date: every folder whose name starts with .runtime, which holds private notes, and
// each path in local-rescue-skip.txt beside the record, one on a line. A repository inside such a place
// counts as one file. `git status` may still read a tracked file there whose date has changed; that stays on
// this Mac, and no name from there is shown.
// A worktree on that list or inside a .runtime folder is closed with every unpushed commit its reflog says
// it stood on, and with every stash entry made on a commit it stood on: they are counted, and never
// searched, bundled or pushed. So is every branch, worktree, stash entry or tag that stands on one of them
// or on a copy of one, with all its commits and files. Such a row is `closed` in the record. A copy is a
// commit with the same patch id as one of all these, or with a file just as one of them left it and origin
// never had it. The ids are made by git alone and stay in memory. A backup also leaves out an uncommitted
// file that is such a copy. What this cannot recognise, the output says each time. When a closed worktree
// is removed with git, git forgets where it stood, and its commits are open again.
// The list is private like the record. When it is missing or wrong, or the copies cannot be looked for, this
// tool searches and sends nothing, in every mode, keeps the last good record and ends 1.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { accessSync, constants, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { getPriority, loadavg, setPriority, tmpdir, homedir } from 'node:os'
import { dirname, extname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ledgerFolder, mainCheckout, option, placeOf, placesToSkip, readRecord, run, SSH, writeWhole } from './lib/lost-work.mjs'
import { issueOf } from './unshipped-report.mjs'

const DAYS = 7
const MB = 1024 * 1024
const TOO_LARGE = 50 * MB
const TOO_MUCH = 20 * MB // that one branch adds. Source never comes near it
const PER_RUN = 200 * MB // of one worktree in one run, newest first. The next run takes the rest
const BACKUP = process.argv.includes('--backup')
const AT_ONCE = BACKUP ? 1 : 4 // git processes side by side
const BUSY = 12 // the load above which a backup stops: this Mac has 12 cores, and the owner comes first
const OLDEST = 100 // worktrees a quick run reads again although nothing points at them, longest unread first
const REST = [3, 5.5].map((h) => h * 3_600_000) // how long a quick run leaves a saved and quiet worktree alone, at least and at most: with an hourly job, every third to sixth hour

const MEDIA = new Set(('.png .jpg .jpeg .webp .gif .avif .heic .tif .tiff .bmp .psd .ico .ppm .rgb .rgba .exr .hdr .ktx2 '
  + '.mp4 .mov .webm .avi .mkv .m4v .h264 .wav .mp3 .m4a .ogg .flac .aac .aif .aiff '
  + '.glb .gltf .fbx .blend .obj .usdz .stl .zip .tgz .tar .gz .bz2 .xz .7z .bundle .pack .dmg .pkg .ipa .apk').split(' '))
// What a push holds besides: meshes that may be plain text, and data. Any other binary is found by its content.
const DATA = new Set(('.ply .dae .3ds .usd .usda .usdc .abc .step .stp .iges .igs .x3d .wrl .vox .max .ma .mb .c4d .lwo .skp '
  + '.bin .pdf .sqlite .sqlite3 .db .wasm .ttf .otf .woff .woff2 .dds .tga .basis .ktx').split(' '))
const BUILD = new Set(['node_modules', 'dist', '.wrangler', '__pycache__', '.DS_Store', '.vite', 'coverage', 'playwright-report', 'test-results', 'DerivedData'])
/** Build output or a cache: a source map, a name in BUILD, or a folder like dist-build1/ or .vite-glass-cache/. A file may be called dist-fade.ts. */
const isJunk = (path) => /\.(js|mjs|css)\.map$/.test(path) || path.split('/').some((part, i, all) => BUILD.has(part) || (i < all.length - 1 && /^dist[-_.]|^\.[\w.-]*cache$/i.test(part)))

/** A path up to the first name in it that starts with .runtime: private working files, which this tool never opens. */
const PRIVATE = /^\/?(?:[^/]+\/)*?\.runtime[^/]*/i
/** The folder of browser test output that a new file lies in, or null. A script, a note or a patch there is somebody's work, so it is kept like any other file. */
const testOutput = (path) => (/\.([cm]?[jt]s|[jt]sx|py|sh|md|patch|diff)$/i.test(path) ? null : /^(?:.*?\/)?output\/playwright(?=\/)/.exec(path)?.[0] ?? null)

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
 * Everything in this text that looks like a secret, each with its name and its whole value. A pattern stops
 * after as many characters as it needs, so by its match alone two keys that begin alike would be the same.
 */
function secretsIn(text) {
  const found = new Map(), next = new RegExp(SECRET_TEXT, 'g')
  for (let m; (m = next.exec(text)); next.lastIndex = m.index + 1) {
    let from = m.index, to = from + m[0].length
    while (from > 0 && /[\w$-]/.test(text[from - 1])) from--
    const [, opened, closed] = /(["'])[^"']*(["'])$/.exec(m[0]) ?? []
    if (!opened) while (to < text.length && /[^\s"'`]/.test(text[to])) to++
    else if (opened !== closed) while (to < text.length && text[to] !== opened && text[to] !== '\n') to++ // a pattern takes either quote for the end
    found.set(from, text.slice(from, to))
  }
  return [...found.values()]
}

/** Names that look like a secret's and are none: each in its one file, and only with a value of this kind (the coordinator, 24 December 2026). */
const HARMLESS = [
  { path: 'dashboard/stats.json', is: /^tokens"[ \t]*:[ \t]*\d{1,12}[,}\]]*$/, why: '"tokens" counts usage there' },
  { path: 'src/ui/galaxy/presence.ts', is: /^credentials[ \t]*:[ \t]*'(omit|same-origin|include)'$/, why: '"credentials" is an option of fetch there' },
]

/**
 * Why everything in this file that looks like a secret is none, one reason for each, or null when only one
 * of them has no reason. `onMain` is the text of the same file on origin's main, which everybody can read.
 */
export function harmless(path, text, onMain) {
  if (/\0|-----BEGIN/.test(text)) return null // a pattern sees no more of such a key than its first line
  const known = new Set(secretsIn(onMain))
  const why = secretsIn(text).map((s) => (known.has(s) ? "the same file on origin's main has it too" : HARMLESS.find((h) => h.path === path && h.is.test(s))?.why))
  return why.length && why.every(Boolean) ? why : null
}

// Binaries in which a search of the bytes finds text that was put there: pictures, sound, film, glTF meshes, and text in UTF-16.
const OPEN = /^(?:\x89PNG|\xff\xd8\xff|GIF8|glTF|RIFF|OggS|fLaC|ID3|\x1aE\xdf\xa3|....ftyp|\xff\xfe|\xfe\xff)/s
const SEALED = /\.(?:zip|tgz|tar|gz|bz2|xz|7z|zst|br|bundle|pack|dmg|pkg|ipa|apk|pdf|sqlite3?|db|bin)$/i // packed, or data of any kind

/**
 * What a search of this file finds, given its bytes as latin1: 'secret', 'sealed' for a binary that may
 * hide one from a search, or null when it may go to the private folder.
 */
export function searched(path, bytes) {
  if (holdsSecret(bytes)) return 'secret'
  return SEALED.test(path) || (bytes.includes('\0') && !OPEN.test(bytes)) ? 'sealed' : null
}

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
  if (!known && (isJunk(path) || testOutput(path))) return 'buildOutput'
  if (looksSecret(path, known)) return 'secretLike'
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
 * release line. `checked` holds the blobs with a secret in them, the blobs that are text, the `sealed`
 * ones that may hide a secret from a search, the `excused` files in which it is none, by blob and path, and
 * whether a message holds one. It is null when the search did not finish.
 */
export function mustStay({ adds, sizes, published, checked }) {
  if (!checked) return UNCHECKED
  return adding(adds, (a) => looksSecret(a.path, published.has(a.path)) || (checked.secret.has(a.blob) && !checked.excused?.has(`${a.blob} ${a.path}`)), 'what looks like a secret')
    ?? (checked.message ? 'the message of an unpushed commit holds what looks like a secret' : null)
    ?? adding(adds, (a) => !a.repository && !(sizes.get(a.blob) <= TOO_LARGE), 'a file over 50 MB') // or one whose size nobody could read
    ?? adding(adds, (a) => !a.repository && (SEALED.test(a.path) || checked.sealed.has(a.blob)), 'packed or binary files that cannot be searched for secrets')
}

/** Why they may not be published under any name, or null. */
function unfit({ adds, sizes, published, checked }) {
  const some = (test, what) => adding(adds, test, what)
  const typed = (a, set) => set.has(extname(a.path).toLowerCase()), total = [...new Set(adds.map((a) => a.blob))].reduce((n, b) => n + (sizes.get(b) ?? 0), 0)
  return mustStay({ adds, sizes, published, checked })
    ?? some((a) => a.repository, 'another repository')
    ?? some((a) => PRIVATE.test(a.path), 'private working files')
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

/** Is this file held elsewhere just as it is now: in a tar on Nexus, or as a blob of the release line? `there`, when given, are the tars and blobs that really are. */
const isHeld = (f, held, there) => !!held && held.size === f.size && held.mtime === f.mtime && (!there || there.has(held.blob ?? held.in))

/** The files to copy: those held nowhere in their present state, newest first. */
export const dueFiles = (files, index, there) => files.filter((f) => !isHeld(f, index[f.path], there)).sort((a, b) => b.mtime - a.mtime)

/** A folder name that is safe in a shell and different for every worktree. */
export function folderFor(path, main) {
  const name = relative(dirname(main), path).replace(/^(\.\.\/)+/, '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '').slice(-80)
  return `${name}-${createHash('sha1').update(path).digest('hex').slice(0, 6)}`
}

/**
 * Which worktrees a quick run reads: those that held something last time, those where git did
 * anything since they were last read, and the OLDEST longest unread. So an edit that no git command
 * has noticed is still found within a day, and an idle worktree is not read every hour. One in `resting`
 * holds something, but all of it is saved and old, so it waits for a part of REST; see mayRest(). How long
 * goes by its path, or all that were read in one run would come due in one run again.
 */
export function quickList(worktrees, { readAt, held, touched, resting = new Set(), now = Date.now() }) {
  const share = (path) => parseInt(createHash('sha1').update(path).digest('hex').slice(0, 8), 16) / 2 ** 32
  const waits = (path) => resting.has(path) && now - readAt[path] < REST[0] + (REST[1] - REST[0]) * share(path)
  const sure = worktrees.filter((w) => !readAt[w.path] || (touched.get(w.path) ?? Infinity) > readAt[w.path] || (held.has(w.path) && !waits(w.path)))
  const rest = worktrees.filter((w) => !sure.includes(w) && !held.has(w.path)).sort((a, b) => readAt[a.path] - readAt[b.path])
  return [...sure, ...rest.slice(0, OLDEST)]
}

/** Whether what a worktree holds is all saved, with nothing left out that somebody may miss, and no edit in DAYS. */
function mayRest({ files, deleted, skipped, newest, closed }, copy) {
  const { ignored, buildOutput, testOutput, ...missed } = skipped
  return !closed && files.length + deleted.length > 0 && !!copy?.at && newest < Date.now() - DAYS * 86_400_000 && files.every((f) => isHeld(f, copy.files[f.path]))
    && Object.values(missed).every((m) => !(typeof m === 'number' ? m : Object.keys(m).length))
}

/**
 * What decides which places are closed: the list beside the record, and this tool. After a change of either,
 * what was read before may say too much, so nothing rests on it.
 */
function rulesFor(record) {
  const list = join(dirname(record), 'local-rescue-skip.txt'), hash = createHash('sha1')
  try {
    for (const f of [fileURLToPath(import.meta.url), fileURLToPath(new URL('./lib/lost-work.mjs', import.meta.url)), list]) hash.update(readFileSync(f))
    return hash.update(String(statSync(list).ctimeMs)).digest('hex')
  } catch { return null }
}

/** Where git keeps each worktree's own HEAD, index and reflog: its path to that folder. */
function gitFolders(main) {
  const all = join(main, '.git', 'worktrees'), found = new Map([[main, join(main, '.git')]])
  for (const name of existsSync(all) ? readdirSync(all) : []) {
    try { found.set(dirname(readFileSync(join(all, name, 'gitdir'), 'utf8').trim()), join(all, name)) } catch { /* being added or removed */ }
  }
  return found
}

/** When git last wrote to each worktree's own index or HEAD: its path to a time in ms. */
function lastTouched(main) {
  const at = (folder) => Math.max(0, ...['index', 'HEAD', 'logs/HEAD'].map((f) => { try { return lstatSync(join(folder, f)).mtimeMs } catch { return 0 } }))
  return new Map([...gitFolders(main)].map(([path, folder]) => [path, at(folder)]))
}

/** Like run(), but never more than AT_ONCE side by side. Everything but the transfer goes through here. */
let running = 0
const waiting = []
async function local(...args) {
  if (running >= AT_ONCE) await new Promise((go) => waiting.push(go))
  else running++
  try { return await run(...args) } finally { if (waiting.length) waiting.shift()(); else running-- }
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
 * branch, what its tags point at, when a branch was deleted there in the last year, and which commit each
 * deletion took down.
 * Null when a question had no answer.
 */
async function askOrigin(main) {
  const lines = (r) => r.out.split('\n').filter(Boolean).map((l) => l.split('\t')), name = (ref) => ref.replace(/^refs\/heads\//, '')
  const [there, gone] = await Promise.all([
    local('git', ['-C', main, 'ls-remote', 'origin', 'refs/heads/*', 'refs/tags/*'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }),
    local('gh', ['api', '--paginate', 'repos/{owner}/{repo}/activity?activity_type=branch_deletion&time_period=year&per_page=100', '--jq', '.[] | [.ref, .timestamp, .before] | @tsv'], { cwd: main }),
  ])
  if (there.code || !there.out || gone.code) return null
  const isTag = ([, ref]) => ref.startsWith('refs/tags/')
  return { tips: new Map(lines(there).filter((l) => !isTag(l)).map(([tip, ref]) => [name(ref), tip])), tags: new Set(lines(there).filter(isTag).map(([to]) => to)),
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
    const r = await local('git', ['-C', main, 'grep', '-l', '-I', ...(BACKUP ? ['--threads=1'] : []), ...args, ...blobs.slice(i, i + 5000)], { limitMs: 180_000 })
    if (![0, 1].includes(r.code) || r.err) throw new Error(r.err.split('\n')[0] || `git grep ended with ${r.code}`)
    for (const blob of r.out.split('\n').filter(Boolean)) found.add(blob)
  }
  return found
}

const git = async (cwd, args, more) => {
  // No optional locks: this must never make another builder's git command fail on index.lock.
  const r = await local('git', ['--no-optional-locks', '-C', cwd, ...args], { limitMs: 300_000, ...more }) // slow, on a Mac that is busy
  if (r.code) throw new Error(`git ${args.find((a) => /^[a-z]+(-[a-z]+)*$/.test(a))} in ${cwd}: ${r.err.split('\n')[0]}`)
  return r.out
}

/**
 * Every commit that a stash entry, a tag or another ref of this repository points at, by name. Only read:
 * the reflog lists the stash entries, and `git stash` is never run, because all worktrees share it.
 */
async function otherRefs(main) {
  const refs = (await git(main, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(objecttype)%09%(*objectname)%09%(*objecttype)'])).split('\n').map((l) => l.split('\t'))
    .filter(([ref, , type, , inside]) => (inside || type) === 'commit' && !/^refs\/(heads|remotes)\//.test(ref)).map(([ref, at, , inside]) => [ref, inside || at])
  const entries = refs.some(([ref]) => ref === 'refs/stash') ? (await git(main, ['log', '-g', '--format=%H', 'refs/stash'])).split('\n').filter(Boolean) : []
  return new Map([...entries.map((at, i) => [`stash@{${i}}`, at]), ...refs.filter(([ref]) => ref !== 'refs/stash')])
}

/**
 * The uncommitted files of one worktree, sorted into what the backup keeps and what it leaves out. A list
 * opens none of them, so it takes from `leftOut` what the last backup held back after a look inside. What
 * lies in one of `places` is only counted.
 */
async function readFiles(path, worktrees, places, leftOut = {}) {
  const status = parseStatus(await git(path, ['-c', 'core.preloadIndex=false', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching']))
  const real = realpathSync.native(path), closed = (name) => placeOf(join(real, name), places) ?? (PRIVATE.test(name) ? join(path, PRIVATE.exec(name)[0]) : undefined)
  // What git ignores is not copied, only named. A folder that is ignored whole is one name, and so is a closed place.
  const files = [], skipped = { ignored: [...new Set(status.ignored.filter((p) => !p.startsWith('.runtime/ledger/') && !isJunk(p)).map((p) => closed(p) ?? p))], places: {}, secretLike: [], sealed: [], tooLarge: [], otherRepositories: [], unreadable: [], closedCopies: 0, buildOutput: status.ignored.filter(isJunk).length, testOutput: {} }
  let newest = 0
  for (const [list, known] of [[status.changed, true], [status.untracked, false]]) {
    for (const name of list) {
      let s
      try { s = lstatSync(join(path, name)) } catch { continue } // gone since git looked
      if (worktrees.has(join(path, name))) continue // one of ours, with a row of its own
      const place = closed(name)
      if (place) {
        const count = skipped.places[place] ??= { files: 0, bytes: 0, newestEdit: '' }, edited = new Date(s.mtimeMs).toISOString()
        count.files++
        count.bytes += s.size
        if (edited > count.newestEdit) count.newestEdit = edited
        continue
      }
      if (name.endsWith('/')) { skipped.otherRepositories.push(name); continue } // a repository inside this one
      const file = { path: name, size: s.size, mtime: Math.floor(s.mtimeMs), known, link: s.isSymbolicLink() }
      const before = leftOut[name], kind = before?.size === file.size && before.mtime === file.mtime ? before.why : sortFile(file)
      if (kind === 'keep') files.push(file)
      else if (Array.isArray(skipped[kind])) skipped[kind].push(name)
      else {
        skipped[kind]++
        const folder = testOutput(name)
        if (folder) {
          const count = skipped.testOutput[join(path, folder)] ??= { files: 0, bytes: 0 }
          count.files++
          count.bytes += file.size
        }
      }
      if (kind === 'keep') newest = Math.max(newest, file.mtime) // what is left out is listed under `skipped`
    }
  }
  return { ...status, files, skipped, newest, closed: !!placeOf(real, places) }
}

/**
 * git's own patch id of each of these commits: a copy under another id has the same one. The diff goes from one
 * git straight to the other and never comes in here, so nothing we print or store can hold a part of it, and
 * neither may say why it failed. Throws unless both ended well: a diff that was cut off reads like a whole one.
 */
async function patchIds(main, hashes) {
  const limit = { cwd: main, timeout: 600_000 }, how = ['--no-optional-locks', 'diff-tree', '--stdin', '-r', '-p', '--root', '--full-index', '--no-ext-diff', '--no-textconv'] // a binary file counts by the ids on its index line
  const diff = spawn('git', how, { ...limit, stdio: ['pipe', 'pipe', 'ignore'] }), ids = spawn('git', ['patch-id', '--stable'], { ...limit, stdio: [diff.stdout, 'pipe', 'ignore'] })
  let text = ''
  diff.stdout.destroy() // the other git has its own end of this pipe
  ids.stdout.setEncoding('utf8').on('data', (d) => { text += d })
  diff.stdin.on('error', () => {})
  diff.stdin.end(hashes.join('\n') + '\n')
  await Promise.all([[diff, 'git diff-tree'], [ids, 'git patch-id']].map(([child, name]) => new Promise((done, fail) => {
    child.on('error', () => fail(new Error(`${name} did not start`)))
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${name} did not finish`))))
  })))
  return new Map(text.split('\n').filter(Boolean).map((l) => l.split(' ').reverse()))
}

/** The ids of all files that these commits brought, whatever they are called, without those in what `without` holds. Its error names no id. */
async function filesOf(main, commits, without) {
  const r = await local('git', ['--no-optional-locks', '-C', main, 'rev-list', '--objects', '--filter=object:type=blob', '--no-object-names', '--stdin'], { input: [...commits, ...without].join('\n') + '\n', limitMs: 600_000 })
  if (r.code) throw new Error('git rev-list did not finish')
  return new Set(r.out.split('\n').filter(Boolean))
}

const EMPTY = '4b825dc642cb6eb9a060e54bf8d69288fbee4904' // git's tree without a file

/**
 * Which of the `open` commits are copies of `closed` ones: git's patch ids agree, or one brings a file just as
 * a closed commit left it. A version that `origin` has counts for nothing. Nor does one that a held branch only
 * took in from an open one, whose commits are `within`. One round only: the other files of a copy are not
 * looked for elsewhere. Also returns those file ids, and how many closed commits have no patch id.
 */
async function copiesOf(main, closed, open, within, origin) {
  const parents = (c) => open.get(c)?.parents ?? closed.get(c), ids = await patchIds(main, [...closed.keys(), ...open.keys()])
  // A merge has no patch of its own, nor has a commit that changes nothing: `git stash -u` without a new file
  // makes one with no parent. Any other without an id was not compared.
  const none = [...closed.keys(), ...open.keys()].filter((c) => !ids.has(c)), single = none.filter((c) => parents(c).length < 2)
  const trees = (await git(main, ['cat-file', '--batch-check=%(objectname)'], { input: single.flatMap((c) => [`${c}^{tree}`, parents(c).length ? `${c}^^{tree}` : EMPTY]).join('\n') + '\n' })).split('\n')
  const lost = single.find((c, i) => trees[2 * i] !== trees[2 * i + 1])
  if (lost) throw new Error(`git patch-id left ${open.has(lost) ? lost.slice(0, 9) : 'a closed commit'} out`)
  const patches = new Set([...closed.keys()].filter((c) => ids.has(c)).map((c) => ids.get(c)))
  // Git lists all that a commit's folder holds. So the open commits are taken off only for those that took them
  // in: off all, they would hide a closed file that one of them has a copy of.
  const lines = new Map([...closed].map(([c, from]) => [c, { parents: from }])), not = (commits) => [...commits].map((c) => `^${c}`)
  const took = new Set([...closed.keys()].filter((c) => within.size && [...unpushedFrom(c, lines)].some((k) => closed.get(k).some((p) => within.has(p)))))
  let files = await filesOf(main, [...closed.keys()].filter((c) => !took.has(c)), not(origin))
  if (took.size) for (const f of await filesOf(main, took, not([...origin, ...within]))) files.add(f)
  // That leaves out what origin's newest trees hold. All it ever held takes long, so only when something would match.
  if (BACKUP || [...open.values()].some((c) => c.adds.some((a) => files.has(a.blob)))) {
    const there = origin.length ? await filesOf(main, origin, []) : new Set()
    files = new Set([...files].filter((f) => !there.has(f)))
  }
  return { files, copies: [...open].filter(([c, { adds }]) => patches.has(ids.get(c)) || adds.some((a) => files.has(a.blob))).map(([c]) => c), without: none.filter((c) => closed.has(c)).length }
}

const CLOSED = 'a closed place, so they are only counted', ON_CLOSED = 'it stands on commits of a closed place or on copies of them, so its own are only counted too'

/** Everything the listing knows, from git alone. `places` is what placesToSkip() read. */
async function survey(main, only, index, save, places) {
  const all = parseWorktrees(await git(main, ['worktree', 'list', '--porcelain'])), listed = all.filter((w) => existsSync(w.path))
  const worktrees = listed.filter((w) => existsSync(join(w.path, '.git')))
  const notWorktrees = listed.filter((w) => !worktrees.includes(w)).map((w) => w.path) // a folder whose .git is gone: nothing to compare it with
  const refs = async (where, strip) => new Map((await git(main, ['for-each-ref', `--format=%(refname:lstrip=${strip})%09%(objectname)`, where])).split('\n').filter(Boolean).map((l) => l.split('\t')))
  const heads = await refs('refs/heads', 2), others = await otherRefs(main), loose = [...new Set(worktrees.filter((w) => !w.branch && w.head).map((w) => w.head))]
  // What is on origin is what origin says. This Mac's memory of it keeps branches that were deleted there, so
  // commits that are gone would count as public. It serves only when origin does not answer, and then all is held.
  const origin = await askOrigin(main), remote = origin?.tips ?? await refs('refs/remotes/origin', 3), onOrigin = await known(main, [...remote.values()])
  // A tag that origin has too is safe there. Without its answer nobody knows which are, so none is listed.
  for (const [ref, at] of others) if (origin ? origin.tags.has(at) : ref.startsWith('refs/tags/')) others.delete(ref)
  const notThere = [...onOrigin].map((t) => `^${t}`)
  // From the tips that were taken down to every commit that went with them. A tip this Mac never had cannot be followed.
  const gone = origin ? await known(main, [...origin.takenDown.keys()]) : new Set()
  const unseen = (origin?.takenDown.size ?? 0) - gone.size
  if (gone.size) for (const l of (await git(main, ['log', '--format=%H %S', '--stdin'], { input: [...gone, ...notThere].join('\n') + '\n' })).split('\n').filter(Boolean)) {
    const [commit, tip] = l.split(' ')
    if (!origin.takenDown.has(commit)) origin.takenDown.set(commit, origin.takenDown.get(tip))
  }
  // The closed commits come first, before anything reads one: all that a closed worktree stood on, and the
  // stash entries made on one of those. This walks from commit to commit and looks into none. `shut` has
  // every tip that stands on one, with all its unpushed commits. A worktree that lost its .git is in no list
  // below, but git still knows where it stood.
  const real = (path) => (existsSync(path) ? realpathSync.native(path) : path), tips = [...heads.values(), ...loose, ...others.values()], shut = new Map(), never = new Set()
  // Git's own path counts as well as the real one: a private folder may have become a link to another place.
  const privately = (w) => [w.path, real(w.path)].map((p) => PRIVATE.exec(p)?.[0]).filter(Boolean).map(real), onList = (w) => placeOf(real(w.path), places)
  const theirs = all.filter((w) => onList(w) || privately(w).length), folders = gitFolders(main), stood = new Set(theirs.map((w) => heads.get(w.branch) ?? w.head).filter(Boolean))
  const graph = new Map(), shutAll = () => {
    for (const tip of new Set([...tips, ...stood])) {
      const reached = unpushedFrom(tip, graph)
      if ([...reached].some((c) => never.has(c))) shut.set(tip, reached)
    }
    return new Set([...shut.values()].flatMap((s) => [...s]))
  }
  const byList = new Set(theirs.filter(onList).map((w) => heads.get(w.branch) ?? w.head).filter(Boolean))
  if (theirs.length) try {
    for (const w of theirs) {
      const own = `${folders.get(w.path)}`, reflog = join(own, 'logs', 'HEAD')
      if (existsSync(reflog)) accessSync(reflog, constants.R_OK) // git takes one it cannot read for an empty one
      for (const c of (await git(main, [`--git-dir=${own}`, 'log', '-g', '--format=%H', 'HEAD'])).split('\n').filter(Boolean)) { stood.add(c); if (onList(w)) byList.add(c) }
    }
    const lines = (await git(main, ['rev-list', '--parents', '--stdin'], { input: [...tips, ...stood, ...notThere].join('\n') + '\n' })).split('\n').filter(Boolean)
    for (const [hash, ...parents] of lines.map((l) => l.split(' '))) graph.set(hash, { parents })
    const made = [...others].filter(([ref, at]) => ref.startsWith('stash@') && stood.has(graph.get(at)?.parents[0])).map(([, at]) => at)
    for (const at of made) if (byList.has(graph.get(at).parents[0])) byList.add(at)
    for (const tip of [...stood, ...made]) for (const c of unpushedFrom(tip, graph)) never.add(c)
  } catch { throw new Error('nothing was searched or sent, because the commits of a closed place could not be listed') } // git's own words may name it
  const first = shutAll()
  // Agents make scratch worktrees in private folders all the time, and one that stood on a work branch closes it everywhere.
  const forList = new Set([...byList].flatMap((tip) => [...unpushedFrom(tip, graph)])), ofList = (tip) => [...shut.get(tip)].some((c) => forList.has(c))
  // The tips by name, not --branches: a builder may commit between two of these commands.
  const log = (...how) => git(main, ['-c', 'core.quotePath=false', '-c', 'log.showRoot=true', 'log', ...how, '--stdin'], { input: [...tips.filter((t) => !shut.has(t)), ...notThere].join('\n') + '\n' })
  const commits = parseCommits(await log('--format=%x01%H %ct %P', '--raw', '-c', '--no-abbrev', '--no-renames'))
  // Then the copies among the others, by ids alone, before anything searches a file or reads a message.
  // Compared with every commit the rule keeps here, also those on top of a closed one. A held branch may have
  // taken in an open one, whose commits are its own and may go.
  const kept = new Map([...first].filter((c) => !commits.has(c)).map((c) => [c, graph.get(c).parents]))
  let copied = { files: new Set(), copies: [], without: 0 }
  if (kept.size) try {
    const within = new Set([...first].filter((c) => commits.has(c)))
    copied = await copiesOf(main, kept, commits, within, [...onOrigin])
    // Which of the copies are there for the list's sake? Asked only when a scratch worktree closed something.
    const listed = new Set([...shut.keys()].filter(ofList).flatMap((tip) => [...shut.get(tip)])), some = new Map([...kept].filter(([c]) => listed.has(c)))
    if (some.size && some.size < kept.size) for (const c of (await copiesOf(main, some, commits, within, [...onOrigin])).copies) forList.add(c)
    else if (some.size) for (const c of copied.copies) forList.add(c)
  } catch (e) {
    throw new Error(`nothing was searched or sent, because copies of closed commits could not be looked for: ${e.message}`)
  }
  for (const c of copied.copies) never.add(c)
  const second = shutAll(), scratched = [...heads].filter(([, tip]) => shut.has(tip) && !ofList(tip)).map(([branch]) => branch), open = new Set(tips.filter((t) => !shut.has(t)).flatMap((t) => [...unpushedFrom(t, commits)]))
  for (const c of commits.keys()) if (!open.has(c)) commits.delete(c)
  const stands = (w) => shut.has(heads.get(w.branch) ?? w.head) // an edited file there is a closed one with a change in it
  const closed = [...new Set([join(real(main), '.runtime'), ...worktrees.flatMap(privately), ...places, ...worktrees.filter((w) => stands(w) && !theirs.includes(w)).map((w) => real(w.path))])]
  const messages = await log('--format=%x01%H%n%B'), telling = new Set(messages.split('\x01').filter(holdsSecret).map((m) => m.split('\n')[0]))
  const blobs = [...new Set([...commits.values()].flatMap((c) => c.adds.filter((a) => !a.repository).map((a) => a.blob)))]
  const sizes = new Map((await git(main, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], { input: blobs.join('\n') + '\n' })).split('\n').filter((l) => /^\w+ \d+$/.test(l)).map((l) => l.split(' ')).map(([b, n]) => [b, Number(n)]))
  const line = [...remote].filter(([r, tip]) => /^(main|release\/beta-\d+)$/.test(r) && onOrigin.has(tip)).sort(([a], [b]) => (b.split('-')[1] ?? 0) - (a.split('-')[1] ?? 0))[0]?.[1]
  const published = new Set(line ? (await git(main, ['ls-tree', '-r', '--name-only', '-z', line])).split('\0') : [])

  const paths = new Set(worktrees.map((w) => w.path + '/')), read = new Map(), problems = [], unreadable = []
  // A backup leaves none out. Nor does one rest that another version of this tool has read since, or that is closed by now.
  const quick = process.argv.includes('--quick') && !process.argv.includes('--commits') && !only
  const resting = new Set(BACKUP || !quick ? [] : worktrees.filter((w) => index.resting[w.path] && index.resting[w.path].at === index.readAt[w.path] && !placeOf(real(w.path), closed)).map((w) => w.path))
  const wanted = process.argv.includes('--commits') ? [] : only ? worktrees.filter((w) => w.path === only || w.branch === only)
    : process.argv.includes('--quick') ? quickList(worktrees, { readAt: index.readAt, held: new Set(index.held), touched: lastTouched(main), resting }) : worktrees
  for (const w of wanted) resting.delete(w.path)
  // Kept as it goes, so a run that is stopped does not leave the next one to read everything again.
  const held = new Set(index.held.filter((p) => paths.has(p + '/'))), keep = () => { index.held = [...held]; save() }
  await pool(wanted, async (w) => {
    const why = BACKUP ? await mustStop() : null
    if (why) throw new Stopped(why)
    const startedAt = Date.now() // before the files are read, so an edit made meanwhile counts as newer than the copy
    try {
      const own = await readFiles(w.path, paths, closed, BACKUP ? {} : index.leftOut[w.path]) // a backup looks inside again
      read.set(w.path, { startedAt, ...own })
      index.readAt[w.path] = startedAt
      // Never on the word of a backup: it has yet to ask what Nexus really holds, and may leave a file out after that.
      if (!BACKUP && mayRest(own, index.copies[w.path])) index.resting[w.path] = { at: startedAt, files: own.changed.length + own.deleted.length, untracked: own.untracked.length, newest: own.newest, skipped: own.skipped }
      else delete index.resting[w.path]
      held[own.changed.length || own.untracked.length || own.deleted.length ? 'add' : 'delete'](w.path)
      if (read.size % 25 === 0) keep()
    } catch (e) { if (existsSync(join(w.path, '.git'))) unreadable.push({ path: w.path, why: e.message.slice(0, 300) }) } // else a builder removed it just now
  })
  for (const p of Object.keys(index.readAt)) if (!paths.has(p + '/')) { delete index.readAt[p]; delete index.leftOut[p]; delete index.resting[p] }
  keep()
  // Without origin's word this list rests on what this Mac remembers, so it is not a good one.
  if (!origin) problems.push('origin could not be asked which branches it has and which were deleted there, so every branch is held')
  // A broken worktree is named, and the rest of the list is good. When most are broken, something else is
  // wrong. And a backup that had to leave one out is no good one.
  if (BACKUP) problems.push(...unreadable.map((u) => `${u.path} was not copied, because it could not be read: ${u.why}`))
  else if (unreadable.length > read.size) problems.push(`${unreadable.length} worktrees could not be read, the first: ${unreadable[0].why}`)

  // Only the names of blobs that match come back, never their text.
  let secret = null, text = null
  const sealed = new Set(), excused = new Set(), allowed = new Map()
  try {
    // 6 s against 33 for -E over 3,436 files, but not every git is built with it.
    const secrets = async () => { try { return await matching(main, blobs, ['-P', '-e', SECRET_TEXT]) } catch { return matching(main, blobs, ['-E', '-e', SECRET_TEXT]) } }
    ;[secret, text] = await Promise.all([secrets(), matching(main, blobs, ['-e', ''])]) // every file has a line, unless it is binary or empty
    // git grep passes over a binary without a word, so those are read here.
    for (const blob of blobs.filter((b) => !text.has(b) && sizes.get(b) > 0 && sizes.get(b) <= TOO_LARGE)) {
      const said = searched('', await git(main, ['cat-file', 'blob', blob], { encoding: 'latin1' }))
      if (said) ({ secret, sealed })[said].add(blob)
    }
    // Without origin's main, or for a large file, there is no excuse.
    const tip = origin?.tips.get('main'), judged = new Set()
    if (onOrigin.has(tip)) for (const { path, blob } of [...commits.values()].flatMap((c) => c.adds)) {
      const file = `${blob} ${path}`
      if (!secret.has(blob) || !text.has(blob) || !(sizes.get(blob) <= MB) || judged.has(file)) continue
      judged.add(file)
      const there = await local('git', ['--no-optional-locks', '-C', main, 'cat-file', 'blob', `${tip}:${path}`], { encoding: 'latin1' })
      const reasons = harmless(path, await git(main, ['cat-file', 'blob', blob], { encoding: 'latin1' }), there.code ? '' : there.out)
      if (!reasons) continue
      excused.add(file)
      for (const why of reasons) {
        const count = allowed.get(`${path} ${why}`) ?? { path, why, times: 0, versions: new Set() }
        count.times++
        count.versions.add(blob)
        allowed.set(`${path} ${why}`, count)
      }
    }
  } catch (e) {
    secret = null
    problems.push(`the unpushed files could not be checked for secrets, so every branch is held: ${e.message}`)
  }
  const options = { now: Date.now() / 1000, all: process.argv.includes('--all') }
  const rows = []
  const spots = [...worktrees.map((w) => ({ ...w, head: heads.get(w.branch) ?? w.head })), ...[...heads].filter(([b]) => !worktrees.some((w) => w.branch === b)).map(([branch, head]) => ({ path: null, branch, head }))]
  const reach = new Map([...heads].filter(([, tip]) => commits.has(tip)).map(([b, tip]) => [b, unpushedFrom(tip, commits)]))
  // A commit that a branch or worktree stands on has a row already.
  const listedAlready = new Set([...[...reach.values()].flatMap((r) => [...r]), ...loose.flatMap((h) => [...unpushedFrom(h, commits)]), ...[...heads.values(), ...loose].flatMap((h) => [...shut.get(h) ?? []])])
  for (const [ref, head] of others) if ((commits.has(head) || shut.has(head)) && !listedAlready.has(head)) spots.push({ path: null, branch: null, ref, head })
  for (const { path, branch, ref = null, head } of spots) {
    const itself = theirs.some((w) => w.path === path), shutHere = shut.get(head)?.size ?? 0
    if (only && ![path, branch, ref].includes(only)) continue
    const own = read.get(path), unpushed = reach.get(branch) ?? unpushedFrom(head, commits)
    // One that rests keeps what its last reading said.
    const said = own ? { files: own.changed.length + own.deleted.length, untracked: own.untracked.length, newest: own.newest, skipped: own.skipped } : resting.has(path) ? index.resting[path] : null
    if (!unpushed.size && !shutHere && !said?.files && !said?.untracked) continue
    const copy = index.copies[path], still = own?.files.filter((f) => !isHeld(f, copy?.files[f.path])).length ?? 0
    const checked = secret && text && { secret, text, sealed, excused, message: [...unpushed].some((h) => telling.has(h)) }
    const given = { adds: [...unpushed].flatMap((h) => commits.get(h).adds), sizes, published, checked }
    let held = null, command = null
    if (shutHere) held = itself ? CLOSED : ON_CLOSED
    else if (unpushed.size && branch) {
      const tip = origin?.tips.get(branch)
      const follows = tip ? (await local('git', ['-C', main, 'merge-base', '--is-ancestor', tip, head])).code === 0 : true
      const why = (all) => heldBecause({ branch, lastCommit: commits.get(head).date, origin, follows, unpushed, ...given }, { ...options, all })
      held = why(options.all)
      if (!why(true) && /^[\w./+=@-]+$/.test(branch)) command = `node ${fileURLToPath(import.meta.url)} --push --only ${branch}${why(false) ? ' --all' : ''}`
    } else if (ref) held = `only ${ref} holds these commits, and this tool pushes branches only`
    else if (unpushed.size) {
      const on = [...reach].find(([, set]) => set.has(head))?.[0]
      held = unfit(given) ?? (on ? `no branch checked out; the local branch ${on} holds the same commits` : `no branch holds these commits: git branch fix/<issue>-<name> ${head.slice(0, 9)}`)
    }
    // What the commits stand on, which is on origin. If a branch that held it goes from there, this row has more to save than its bundle holds.
    const base = [...new Set([...unpushed].flatMap((h) => commits.get(h).parents))].filter((h) => !commits.has(h)), kept = unpushed.size ? index.bundles[head] : null
    rows.push({
      path, branch: itself ? null : branch, ref, head, base, closed: itself || shutHere > 0, unpushed: unpushed.size || shutHere, lastCommitAt: unpushed.size ? new Date(commits.get(head).date * 1000).toISOString() : null,
      push: !unpushed.size && !shutHere ? 'none' : held ? 'held' : 'ready', heldBecause: held, pushCommand: command,
      pushedTo: !unpushed.size && !shutHere && !itself && remote.get(branch) ? branch : null,
      bundledTo: kept?.to ?? null, bundledAt: kept?.base.every((h) => !unpushed.has(h)) ? kept.at : null, bundleHeld: shutHere ? held : unpushed.size ? mustStay(given) : null,
      files: said?.files ?? 0, untracked: said?.untracked ?? 0,
      newestEdit: said?.newest ? new Date(said.newest).toISOString() : null, copiedTo: copy?.to ?? null, copiedAt: still || itself || shutHere ? null : copy?.at ?? null, stillToCopy: still,
      skipped: said?.skipped ?? null, own,
    })
  }
  const lasting = [...origin?.tips ?? []].filter(([r]) => /^(main|release\/.+)$/.test(r)).map(([, tip]) => tip)
  // What the rule keeps on this disk only, each commit once: those of the listed places and of what stands on them.
  const counted = rows.filter((r) => r.closed).flatMap((r) => Object.values(r.skipped?.places ?? {})), sum = (what) => counted.reduce((n, k) => n + k[what], 0)
  // `copies` are the commits that match a closed one, `withCopies` all that stay here because of them.
  const byRule = { places: places.length, worktrees: theirs.length, commits: kept.size, files: sum('files'), bytes: sum('bytes'), copies: copied.copies.length, withCopies: [...second].filter((c) => !open.has(c) && !kept.has(c)).length, without: copied.without, scratched }
  return { rows, byRule, problems, allowed: [...allowed.values()].map((a) => ({ ...a, versions: a.versions.size })), notWorktrees, unreadable, total: worktrees.length, read: read.size, rested: resting.size, origin, looked: reach, unseen, closed, closedFiles: copied.files, lasting: lasting.filter((tip) => onOrigin.has(tip)), lastingWhole: lasting.length > 0 && lasting.every((tip) => onOrigin.has(tip)) }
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
    const r = await local('git', ['-C', main, 'push', '--porcelain', 'origin', `${row.head}:refs/heads/${row.branch}`], { limitMs: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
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

/** What a row is called: its worktree, its branch, or the stash entry, tag or other ref that holds it. */
const named = (row) => row.path ?? row.branch ?? row.ref

/** A backup that had to end while it was still looking. The list is not good or bad then, only not made. */
class Stopped extends Error {}

let holdFile = null
/** Why a backup may not go on now, or null: a release has this Mac, or it is too busy. */
async function mustStop() {
  if (!holdFile || existsSync(holdFile)) { // asked again only when there is a hold to ask about
    const { out } = await local('python3', [fileURLToPath(new URL('./heavy.py', import.meta.url)), 'status'])
    const hold = /release hold: (.+)/.exec(out)?.[1], root = /^heavy: .* under (.+)$/m.exec(out)?.[1]
    if (!hold || !root) return 'nobody could say whether a release holds this Mac'
    holdFile = join(root, 'hold')
    if (hold !== 'none') return `a release holds this Mac (${hold})`
  }
  const load = loadavg()[0], limit = Number(option('--load', BUSY))
  return load > limit ? `the load of this Mac is ${load.toFixed(1)}, above ${limit}` : null
}

/** The time in a name on Nexus, to the millisecond: nothing is ever replaced there, so of two with the same name the second never arrives. */
const clock = (d) => `${d.toLocaleTimeString('sv').replaceAll(':', '')}-${`${d.getMilliseconds()}`.padStart(3, '0')}`

/**
 * Saves the commits that origin lacks: one bundle for each commit that a branch, worktree or other ref
 * stands at. They are made here one after the other and sent together, because a connection takes longer
 * than a bundle. `told` takes what went wrong and what was left out.
 */
async function saveCommits({ rows, origin }, main, index, save, archives, told) {
  if (rows.some((r) => r.bundleHeld === UNCHECKED)) return told.problems.push('no commits were saved, because they could not be checked for secrets')
  if (!origin) return told.problems.push('no commits were saved, because origin could not be asked which ones it has')
  told.leftOut.push(...rows.filter((r) => r.bundleHeld).map((r) => `the ${r.unpushed} commits of ${named(r)}: ${r.bundleHeld}`))
  const due = new Map(), made = []
  for (const r of rows.filter((r) => r.unpushed && !r.bundleHeld)) {
    if (!r.bundledAt) due.set(r.head, [...(due.get(r.head) ?? []), r])
  }
  if (!due.size) return
  const now = new Date(), day = now.toLocaleDateString('sv'), time = clock(now), scratch = mkdtempSync(join(tmpdir(), 'mira-bundles-'))
  try {
    // A bundle can only name a ref. This empty repository reads the same objects, so none of ours is touched,
    // and the bundle holds the commit that was looked at, whatever its branch holds by now.
    const own = join(scratch, 'git'), out = join(scratch, 'out')
    await git(main, ['init', '-q', '--bare', own])
    writeFileSync(join(own, 'objects', 'info', 'alternates'), (await git(main, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])))
    let left = due.size
    for (const [head, [row, ...others]] of due) {
      const why = await mustStop()
      if (why) { told.leftOut.push(`${left} of ${due.size} bundles left to do. The backup stopped, because ${why}`); break }
      left--
      const file = `${day}/${folderFor(row.path ?? join(main, row.branch ? 'branch' : 'ref', named(row)), main)}/${time}-${head.slice(0, 9)}.bundle`, to = join(out, file)
      try {
        mkdirSync(dirname(to), { recursive: true })
        await git(own, ['update-ref', 'refs/heads/rescued', head])
        await git(own, ['-c', 'pack.threads=1', 'bundle', 'create', '-q', to, 'refs/heads/rescued', ...row.base.map((h) => `^${h}`)])
        const sha256 = createHash('sha256').update(readFileSync(to)).digest('hex')
        writeFileSync(`${to}.json`, JSON.stringify({ worktree: row.path, branch: row.branch, ref: row.ref, alsoAt: others.map(named), head, base: row.base, commits: row.unpushed, at: now.toISOString(), sha256 }, null, 1) + '\n')
        made.push({ head, file, sha256 })
      } catch (e) { told.problems.push(`the commits of ${named(row)} could not be saved: ${e.message}`) }
    }
    if (!made.length) return
    const tar = `mira-rescue/${day}/commits-${time}.tgz`, sent = await sendTar(out, made.flatMap(({ file }) => [file, `${file}.json`]), tar)
    // Unpacked only when it has arrived whole, and over nothing that is there. Then every bundle is read back. The tar was this run's own.
    const saved = sent.ok && sent.here === sent.there
      ? await run('ssh', [...SSH, `umask 077 && tar -xzkf ${tar}.part -C mira-rescue && (cd mira-rescue && shasum -a 256 -c -) && rm ${tar}.part`], { input: made.map((m) => `${m.sha256}  ${m.file}\n`).join('') })
      : { code: 1, err: sent.why || 'the copy on Nexus differs from what was sent' }
    if (saved.code) return told.problems.push(`${made.length} bundles were not saved: ${saved.err.split('\n')[0]}`)
    for (const { head, file, sha256 } of made) {
      index.archives[file] = sha256
      index.bundles[head] = { to: `mira-rescue/${file}`, at: now.toISOString(), base: due.get(head)[0].base }
      for (const r of due.get(head)) Object.assign(r, { bundledTo: index.bundles[head].to, bundledAt: index.bundles[head].at })
    }
    save()
    console.log(`saved ${made.length} bundles with the commits of ${made.reduce((n, { head }) => n + due.get(head).length, 0)} rows`)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}

/**
 * Saves uncommitted files, one worktree after the other. Each file is read once, and those very bytes are
 * searched and put into a scratch folder, from which the tar is made. So nothing goes out that was
 * written after the search.
 */
async function saveFiles({ rows, lasting, lastingWhole, closed: places, closedFiles }, main, index, save, archives, told) {
  const closed = {}
  for (const [place, n] of rows.flatMap((r) => Object.entries(r.skipped?.places ?? {}))) closed[place] = { files: (closed[place]?.files ?? 0) + n.files, bytes: (closed[place]?.bytes ?? 0) + n.bytes }
  for (const place of places.filter((p) => !closed[p])) console.log(`closed  ${place}  no uncommitted files seen in it`) // a wrong path that happens to exist shows here
  for (const [place, n] of Object.entries(closed)) told.leftOut.push(`${n.files} files, ${Math.ceil(n.bytes / MB)} MB, in ${place}: skipped by rule and never opened`)
  const todo = rows.filter((r) => r.path && r.own && !r.own.closed && (r.own.files.length || r.own.deleted.length))
  if (!todo.length) return
  const blobs = lasting.length ? await git(main, ['rev-list', '--objects', '--filter=object:type=blob', '--no-object-names', '--stdin'], { input: lasting.map((t) => `${t}\n`).join('') }) : ''
  const published = new Set(blobs.split('\n').filter(Boolean)), there = new Set(published)
  for (const a of archives) there.add(a)
  // A file may also have been on a release branch that is gone. Only a whole answer from origin can tell.
  if (!lastingWhole) for (const copy of Object.values(index.copies)) for (const f of Object.values(copy.files)) if (f.blob) there.add(f.blob)
  tellGone(told, forgetGone(index, (f) => there.has(f.blob ?? f.in)))
  for (const row of rows) if (row.path) claim(row, index.copies[row.path])
  save()
  for (const [i, row] of todo.entries()) {
    const stop = await mustStop()
    if (stop) { told.leftOut.push(`the files of ${todo.length - i} of ${todo.length} worktrees left to do. The backup stopped, because ${stop}`); break }
    const { deleted, skipped, startedAt } = row.own, known = index.copies[row.path]?.files ?? {}, name = folderFor(row.path, main), when = new Date(startedAt)
    const archive = `${when.toLocaleDateString('sv')}/${name}/${clock(when)}.tgz`, scratch = mkdtempSync(join(tmpdir(), 'mira-files-'))
    // An older copy stays in the manifest until a newer one is held.
    const due = dueFiles(row.own.files, known, there), take = [], out = {}, holds = Object.fromEntries(row.own.files.filter(({ path }) => known[path] && there.has(known[path].blob ?? known[path].in)).map(({ path }) => [path, known[path]]))
    let bytes = 0, left = 0, news = String(deleted) !== String(index.copies[row.path]?.deleted ?? '') || index.copies[row.path]?.at === null
    try {
      for (const f of due) {
        if (bytes && bytes + f.size > PER_RUN) { left++; continue }
        const from = join(row.path, f.path), to = join(scratch, f.path)
        try {
          const text = f.link ? Buffer.from(readlinkSync(from)) : readFileSync(from), blob = createHash('sha1').update(`blob ${text.length}\0`).update(text).digest('hex')
          if (closedFiles.has(blob)) {
            skipped.closedCopies++
            out[f.path] = { size: f.size, mtime: f.mtime, why: 'closedCopies' }
            continue
          }
          if (f.link) { mkdirSync(dirname(to), { recursive: true }); symlinkSync(readlinkSync(from), to) } else {
            if (published.has(blob)) { holds[f.path] = { size: f.size, mtime: f.mtime, blob }; news = true; continue }
            const said = searched(f.path, text.toString('latin1'))
            if (said) {
              const why = said === 'secret' ? 'secretLike' : 'sealed'
              skipped[why].push(f.path)
              out[f.path] = { size: f.size, mtime: f.mtime, why }
              continue
            }
            mkdirSync(dirname(to), { recursive: true })
            writeFileSync(to, text, { mode: lstatSync(from).mode & 0o700 })
            utimesSync(to, f.mtime / 1000, f.mtime / 1000)
          }
        } catch { skipped.unreadable.push(f.path); continue }
        bytes += f.size
        take.push(f)
        holds[f.path] = { size: f.size, mtime: f.mtime, in: archive }
      }
      index.leftOut[row.path] = out
      for (const [why, paths] of [['look like secrets', skipped.secretLike], ['are packed or binary and cannot be searched for secrets', skipped.sealed], ['are over 50 MB', skipped.tooLarge], ['could not be read', skipped.unreadable]]) {
        if (paths.length) told.leftOut.push(`${paths.length} files in ${row.path} that ${why}: ${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more, all named in the record` : ''}`)
      }
      if (skipped.closedCopies) told.leftOut.push(`${skipped.closedCopies} files in ${row.path} that are copies of files of a closed place, so they are only counted`)
      if (left) told.leftOut.push(`${left} files in ${row.path} left to do, because one run takes ${PER_RUN / MB} MB of a worktree`)
      if (take.length || news) {
        // Without a new file there is no tar, but the manifest still has to say what was deleted and which blob each file is.
        const sent = take.length ? await sendTar(scratch, take.map((f) => f.path), `mira-rescue/${archive}`) : { ok: true }
        if (!sent.ok || sent.here !== sent.there) { told.problems.push(`${row.path} was not copied: ${sent.why || 'the copy on Nexus differs from what was sent'}`); continue }
        const manifest = { worktree: row.path, branch: row.branch, head: row.head, at: when.toISOString(), archive: take.length ? archive : null, sha256: sent.here ?? null, files: holds, notYetCopied: left, deleted, skipped }, base = `mira-rescue/${archive}`
        // `mv -n` says nothing when the name is taken, so what is left behind tells.
        const written = await run('ssh', [...SSH, `umask 077 && mkdir -p ${dirname(base)} && cat > ${base}.json.part ${take.length ? `&& mv -n ${base}.part ${base} ` : ''}&& mv -n ${base}.json.part ${base}.json && [ ! -e ${base}.part ] && [ ! -e ${base}.json.part ]`], { input: JSON.stringify(manifest, null, 1) + '\n' })
        if (written.code) { told.problems.push(`${row.path} was sent but not named on Nexus: ${written.err.split('\n')[0] || 'the name is taken there already'}`); continue }
        console.log(`copied  ${row.path}  ${take.length} files${left ? `, ${left} left for the next run` : ''}`)
        if (take.length) index.archives[archive] = sent.here
        index.copies[row.path] = { to: `mira-rescue/${name}`, at: left ? null : when.toISOString(), files: holds, deleted }
        save()
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
      claim(row, index.copies[row.path], out)
    }
  }
}

/** Takes every file out of the index that is held nowhere any more, by `there`, and names those worktrees. What is left of one is no whole copy. */
function forgetGone(index, there) {
  const gone = []
  for (const [path, copy] of Object.entries(index.copies)) {
    const all = Object.entries(copy.files), held = all.filter(([, f]) => there(f))
    if (held.length === all.length) continue
    Object.assign(copy, { at: null, files: Object.fromEntries(held) })
    gone.push(`${all.length - held.length} files of ${path}, saved in ${copy.to}`)
  }
  return gone
}

/** Says it before the index is saved: a backup that is killed later would leave nobody who knows. */
function tellGone(told, gone) {
  for (const g of gone) console.error(`GONE  ${g}, is not there any more. What it held is sent again only if this Mac still has it`)
  told.gone += gone.length
}

/** What a row says of its files: saved only when every one it keeps is held in its present state. `out` is what a look inside left out. */
function claim(row, copy, out = {}) {
  const still = (row.own?.files ?? []).filter((f) => !out[f.path] && !isHeld(f, copy?.files[f.path])).length
  Object.assign(row, { stillToCopy: still, copiedTo: copy?.to ?? null, copiedAt: still || row.closed ? null : copy?.at ?? null })
}

/** What --forget leaves in the index: that archive is not looked at any more, and holds nothing. */
const FORGOTTEN = 'forgotten'

/** The names this tool gives, and those from before they had milliseconds. */
const OURS = /\/\d{6}(-\d{3})?(\.tgz|-[0-9a-f]{9}\.bundle)$/

async function backup(found, main, index, save, told) {
  const there = await run('ssh', [...SSH, 'umask 077 && mkdir -p mira-rescue && chmod 700 mira-rescue && ls -ld mira-rescue && cd mira-rescue && find . -type f \\( -name "*.tgz" -o -name "*.bundle" \\) && echo SUMS && { find . -type f \\( -name "*.tgz" -o -name "*.bundle" \\) -exec shasum -a 256 {} + ; find . -type f -name "*.json" -exec grep -HEo "\\"sha256\\": ?\\"[0-9a-f]{64}\\"" {} + ; echo END; }'])
  const [folder = '', ...lines] = there.out.split('\n').filter(Boolean), sums = new Map(), beside = new Map()
  if (there.code || lines.at(-1) !== 'END') return told.problems.push(`Nexus could not be reached, so nothing was copied: ${there.err.split('\n').at(-1)}`)
  if (!/^drwx------[ @.]/.test(folder)) return told.problems.push(`nothing was copied, because others could read the folder on Nexus: ${folder}`) // a plus sign there is one more rule about who may
  for (const l of lines) {
    const sum = /^(\w{64}) [ *]\.\/(.+)$/.exec(l), written = /^\.\/(.+)\.json:"sha256": ?"(\w{64})"$/.exec(l)
    if (sum) sums.set(sum[2], sum[1])
    if (written) beside.set(written[1], written[2])
  }
  const unread = lines.slice(0, lines.indexOf('SUMS')).find((l) => !sums.has(l.slice(2)))
  if (unread) return told.problems.push(`nothing was copied, because ${unread.slice(2)} on Nexus could not be read`)
  // Each archive has to be what it was when it was sent, or first seen beside its own checksum. An older one may be the
  // only copy of a file that is gone from this Mac, and one put there by hand of a deleted branch, and no row would miss either.
  const pointed = new Set([...Object.values(index.copies).flatMap((c) => Object.values(c.files).map((f) => f.in)), ...Object.values(index.bundles).map((b) => b.to.replace('mira-rescue/', ''))].filter(Boolean)), trouble = [], gone = []
  for (const path of new Set([...Object.keys(index.archives), ...pointed, ...sums.keys()])) {
    const was = index.archives[path], now = sums.get(path)
    if (now && now === (was ?? beside.get(path))) { index.archives[path] = now; continue }
    sums.delete(path) // what is not whole holds nothing
    if (was === FORGOTTEN) continue
    trouble.push(path)
    if (!now && OURS.test(path)) {
      delete index.archives[path]
      if (!path.endsWith('.bundle') || !pointed.has(path)) gone.push(`the archive ${path}`) // the commits of any other bundle are named below
    } else told.problems.push(`${path} on Nexus ${!now ? 'is gone. It was put there by hand and may have been the only copy' : was ? 'has changed since it was saved' : 'does not match the checksum beside it, or has none'}. If that is meant: --forget ${path}`)
  }
  // One put there by hand has a second copy on this Mac, under the same name. Either side may go bad.
  for (const [path, sha] of Object.entries(index.archives)) {
    if (OURS.test(path) || sha === FORGOTTEN) continue
    let here = null
    try { here = createHash('sha256').update(readFileSync(join(homedir(), 'mira-rescue', path))).digest('hex') } catch { /* gone, or never copied */ }
    if (here === sha) continue
    if (!trouble.includes(path)) trouble.push(path)
    told.problems.push(`the copy of ${path} in ~/mira-rescue on this Mac ${here ? 'is not the same as when it was saved' : 'is not there'}. If that is meant: --forget ${path}`)
  }
  const archives = new Set(sums.keys()), byHand = [...archives].filter((p) => !OURS.test(p))
  index.nexus = { at: new Date().toISOString(), archives: archives.size, byHand: byHand.length, trouble }
  console.log(`on Nexus: ${archives.size} archives, each as it was when saved${byHand.length ? `, ${byHand.length} of them put there by hand: ${byHand.join(', ')}` : ''}`)
  tellGone(told, gone)
  // First of all, so that nothing which fails after this can leave the old word standing.
  // They are named, because this is the last that anyone hears of them if the worktree or branch has gone from this Mac too.
  tellGone(told, forgetGone(index, (f) => f.blob || archives.has(f.in)))
  const bundles = Object.keys(index.bundles).filter((h) => !archives.has(index.bundles[h].to.replace('mira-rescue/', '')))
  tellGone(told, bundles.map((head) => `the commits up to ${head.slice(0, 9)}, saved in ${index.bundles[head].to}`))
  for (const head of bundles) delete index.bundles[head]
  for (const row of found.rows) {
    if (row.path) claim(row, index.copies[row.path])
    if (row.bundledTo && !index.bundles[row.head]) Object.assign(row, { bundledTo: null, bundledAt: null })
  }
  save()
  for (const [other, what, work] of [['--files', 'commits', saveCommits], ['--commits', 'files', saveFiles]]) {
    if (!process.argv.includes(other)) try { await work(found, main, index, save, archives, told) } catch (e) { told.problems.push(`the ${what} were not all saved: ${e.message}`) }
  }
}

async function main() {
  // Behind everything the owner is doing; git, tar and ssh inherit it. A scheduled job may start lower already, and going up is refused.
  if (getPriority() < 10) setPriority(10)
  const flag = (f) => process.argv.includes(f), main = await mainCheckout(), folder = ledgerFolder(main), only = option('--only')
  const file = option('--out') ?? join(folder, 'local-rescue.json'), previous = readRecord(file), at = new Date().toISOString()
  // What this tool remembers between runs: when it read each worktree, which held something, and what Nexus has.
  const indexFile = file.replace(/(\.json)?$/, '-index.json'), index = { readAt: {}, held: [], copies: {}, bundles: {}, leftOut: {}, resting: {}, archives: {}, ...readRecord(indexFile) }
  const save = () => writeWhole(indexFile, index), busy = busyWith(`${indexFile}.lock`)
  if (busy) { console.error(`another run, process ${busy}, is at work on this record, so this one did nothing`); process.exitCode = 75; return }
  if (flag('--commits') && flag('--files')) { console.error('--commits and --files each leave the other out: give one, or neither for both'); process.exitCode = 2; return }
  const forget = option('--forget')
  if (forget) {
    if (!(forget in index.archives) && !index.nexus?.trouble.includes(forget)) { console.error(`${forget} is no archive that this tool knows`); process.exitCode = 2; return }
    index.archives[forget] = FORGOTTEN
    if (index.nexus) index.nexus.trouble = index.nexus.trouble.filter((p) => p !== forget)
    save()
    console.log(`${forget} is not looked at any more, and nothing counts as saved in it`)
    return
  }
  // Nothing is above what is not a number, so such a limit would never stop it.
  if (Number.isNaN(Number(option('--load', BUSY)))) { console.error(`--load takes a number, not ${option('--load')}`); process.exitCode = 2; return }
  // Before it reads anything: the look itself is work for this Mac too.
  const stop = BACKUP ? await mustStop() : null
  if (stop) { console.error(`NOT SAVED  everything is left to do. The backup did not start, because ${stop}`); process.exitCode = 1; return }
  const rules = rulesFor(file) // before the list is read, so a change made meanwhile counts next time
  if (!rules || index.rules !== rules) Object.assign(index, { rules, resting: {} })
  let found
  try { found = await survey(main, only, index, save, placesToSkip(file)) } catch (e) {
    if (e instanceof Stopped) { console.error(`NOT SAVED  everything is left to do. The backup stopped while it was still looking, because ${e.message}`); process.exitCode = 1; return }
    // Say so and keep what is known: no record at all reads as nothing to rescue.
    if (!flag('--commits')) writeWhole(file, { version: 1, source: 'local-rescue', goodAt: null, rows: [], ...previous, at, ok: false, problem: e.message })
    console.error(`PROBLEM  ${e.message}`)
    process.exitCode = 1
    return
  }
  const { rows, byRule, problems, allowed, notWorktrees, unreadable, total, read, rested, unseen } = found, told = { problems, leftOut: [], gone: 0 }
  if (flag('--push') && found.origin) try { problems.push(...await push(rows, main, found)) } catch (e) { problems.push(`pushing stopped: ${e.message}`) }
  if (BACKUP) await backup(found, main, index, save, told)
  // A listing never asks Nexus. It repeats what the last backup found, or a loss would be forgotten within the hour.
  else if (index.nexus?.trouble.length) console.error(`KNOWN  the backup of ${index.nexus.at} found ${index.nexus.trouble.length} archives gone or changed: ${index.nexus.trouble.join(', ')}`)
  save()

  const sum = (f) => rows.reduce((n, r) => n + f(r), 0)
  // What a row says about files is as old as its reading. This is the oldest one shown.
  const oldest = rows.filter((r) => r.path && (r.files || r.untracked) && index.readAt[r.path]).reduce((t, r) => Math.min(t, index.readAt[r.path]), Infinity), oldestReadAt = Number.isFinite(oldest) ? new Date(oldest).toISOString() : null
  if (!flag('--counts')) {
    for (const r of rows) {
      console.log(`\n${r.path ?? '(no worktree)'}  ${r.branch ?? r.ref ?? '(no branch)'}  ${r.head.slice(0, 9)}`)
      if (r.unpushed) console.log(`  ${r.unpushed} commits on no remote, ${r.push}${r.heldBecause ? `: ${r.heldBecause}` : ''}${r.pushCommand ? `\n  ${r.pushCommand}` : ''}`)
      if (r.unpushed) console.log(`  ${r.bundleHeld ? `never saved elsewhere: ${r.bundleHeld}` : r.bundledAt ? `commits saved ${r.bundledAt}` : 'commits not saved'}`)
      if (r.files || r.untracked) console.log(`  ${r.files} changed files, ${r.untracked} new, last edit ${r.newestEdit ?? 'unknown'}, ${r.copiedAt ? `copied ${r.copiedAt}` : 'not copied'}`)
      for (const [place, n] of Object.entries(r.skipped?.places ?? {})) console.log(`  never opened and not copied: ${n.files} files, ${Math.ceil(n.bytes / MB)} MB, in ${place}`)
      if (r.skipped?.secretLike.length) console.log(`  looks like a secret, not copied: ${r.skipped.secretLike.join(', ')}`)
      if (r.skipped?.sealed.length) console.log(`  cannot be searched for secrets, not copied: ${r.skipped.sealed.join(', ')}`)
      if (r.skipped?.tooLarge.length) console.log(`  over 50 MB, not copied: ${r.skipped.tooLarge.join(', ')}`)
      if (r.skipped?.ignored.length) console.log(`  ignored by git, not copied: ${r.skipped.ignored.slice(0, 10).join(', ')}${r.skipped.ignored.length > 10 ? ` and ${r.skipped.ignored.length - 10} more` : ''}`)
      if (r.skipped?.otherRepositories.length) console.log(`  another repository, not copied: ${r.skipped.otherRepositories.join(', ')}`)
    }
    console.log('')
  }
  const reasons = {}
  for (const r of rows) if (r.push === 'held') { const why = r.heldBecause.split(/[:;]/)[0].replace(r.branch, 'branch').replace(r.ref, 'a stash entry, tag or other ref').replace(/ on \d{4}-\d\d-\d\d$/, ''); reasons[why] = (reasons[why] ?? 0) + 1 }
  if (!flag('--commits')) console.log(`read the files of ${read} of ${total} worktrees${notWorktrees.length ? `, and ${notWorktrees.length} folders have lost their .git, so nobody can say what changed there: ${notWorktrees.join(', ')}` : ''}`)
  if (rested) console.log(`  not read again: ${rested} worktrees whose files are all saved and older than ${DAYS} days. What they show is from ${oldestReadAt} or later`)
  console.log(`commits on no remote: ${rows.filter((r) => r.unpushed).length} branches or worktrees, ${rows.filter((r) => r.push === 'ready').length} ready to push, ${rows.filter((r) => r.push === 'held').length} held`)
  for (const [why, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`  held ${String(n).padStart(4)}  ${why}`)
  if (unseen) console.log(`  not compared: ${unseen} branches deleted on origin whose last commit was never on this Mac. A part of one of them would not be noticed`)
  for (const a of allowed) console.log(`  allowed: ${a.times} in ${a.versions} versions of ${a.path} that look like a secret and are none: ${a.why}`)
  console.log(`  ${rows.filter((r) => r.bundledAt).length} have their commits saved on Nexus, ${rows.filter((r) => r.unpushed && !r.bundledAt && !r.bundleHeld).length} have not, ${rows.filter((r) => r.bundleHeld).length} must stay on this Mac`)
  byRule.fileCopies = sum((r) => r.skipped?.closedCopies ?? 0)
  console.log(`  closed places: ${byRule.places}, with ${byRule.worktrees} worktrees, ${byRule.commits} commits${flag('--commits') ? '' : ` and ${byRule.files} files, ${Math.ceil(byRule.bytes / MB)} MB,`} that stay on this Mac only`)
  if (byRule.scratched.length) console.log(`    ${byRule.scratched.length} work branches are closed only because a worktree in a .runtime folder stood on them, so nobody saves them: ${byRule.scratched.join(', ')}`)
  console.log(`  copies elsewhere: ${byRule.copies} commits, which keep ${byRule.withCopies} here${flag('--commits') ? '' : `, and ${byRule.fileCopies} uncommitted files`}`)
  if (byRule.places) console.log(`    not recognised: a copy that was changed in every file it took, or of a file that was never committed there${byRule.without ? `. ${byRule.without} of these commits are merges or change nothing, so a copy of one shows by its files alone` : ''}. An uncommitted copy is found by a backup only`)
  if (rows.some((r) => r.ref)) console.log(`  ${rows.filter((r) => r.ref).length} of them are no branch: ${rows.filter((r) => r.ref).map((r) => r.ref).join(', ')}`)
  if (!flag('--commits')) {
    console.log(`uncommitted files: ${rows.filter((r) => r.files || r.untracked).length} worktrees, ${sum((r) => r.files)} changed, ${sum((r) => r.untracked)} new`)
    console.log(`  a backup would keep ${sum((r) => r.own?.files.length ?? 0)} files, ${Math.round(sum((r) => (r.own?.files ?? []).reduce((n, f) => n + f.size, 0)) / MB)} MB${rested ? ', of the worktrees read now' : ''}`)
    console.log(`  left out: ${sum((r) => r.skipped?.secretLike.length ?? 0)} that look like secrets, ${sum((r) => r.skipped?.sealed.length ?? 0)} that cannot be searched, ${sum((r) => r.skipped?.tooLarge.length ?? 0)} over 50 MB, ${sum((r) => Object.values(r.skipped?.places ?? {}).reduce((n, p) => n + p.files, 0))} in places that are never opened, ${sum((r) => r.skipped?.buildOutput ?? 0)} build files, ${sum((r) => r.skipped?.ignored.length ?? 0)} files or folders that git ignores, ${sum((r) => r.skipped?.otherRepositories.length ?? 0)} other repositories`)
    for (const [folder, n] of rows.flatMap((r) => Object.entries(r.skipped?.testOutput ?? {}))) console.log(`    browser test output, not copied: ${n.files} files, ${(n.bytes / MB).toFixed(1)} MB, in ${folder}`)
  }
  for (const u of unreadable) console.error(`NOT READ  ${u.path}: ${u.why}`)
  for (const l of told.leftOut) console.error(`NOT SAVED  ${l}`)
  for (const p of problems) console.error(`PROBLEM  ${p}`)

  for (const r of rows) {
    delete r.own; delete r.base
    if (r.heldBecause === CLOSED) r.heldBecause = r.bundleHeld = null // `closed` and the counts say it all
  }
  const ok = !problems.length
  // A look at one worktree must not replace the record of all of them.
  if ((!only || option('--out')) && !flag('--commits')) writeWhole(file, { version: 1, source: 'local-rescue', at, goodAt: ok ? at : previous?.goodAt ?? null, ok, problem: ok ? null : `${problems.length} problems, the first: ${problems[0]}`, worktrees: total, read, oldestReadAt, notWorktrees, unreadable, closed: byRule, allowed, nexus: index.nexus ?? null, rows })
  if (!ok || told.leftOut.length || told.gone) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
