// What the lost work tools share (#1063): the ledger's private folder, whole-file writes, and the
// one way a script on this Mac reaches Nexus. Agents have a node tool for that; a script has not,
// so it uses the SSH alias already configured here. It never asks for a password, never accepts a
// new host key, and sends no credential.
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { constants } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

const NEXUS = process.env.MIRA_NEXUS_HOST || 'nexus'
export const SSH = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', NEXUS]

/**
 * Run one program without a shell. Never throws: { code, out, err }. At the limit it stops its own child
 * only. A child ended by a signal gives 128 and the signal's number, as a shell does: never 0 or 1, which
 * grep and git use for an answer.
 */
export function run(cmd, args, { input, cwd, env, limitMs = 60_000, encoding = 'utf8' } = {}) {
  return new Promise((done) => {
    const out = [], err = []
    const child = spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const clock = setTimeout(() => { err.push(Buffer.from(`stopped after ${limitMs / 1000} s`)); child.kill('SIGTERM') }, limitMs)
    const end = (code) => { clearTimeout(clock); done({ code, out: Buffer.concat(out).toString(encoding), err: Buffer.concat(err).toString('utf8').trim() }) }
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => err.push(d))
    child.on('error', (e) => { err.push(Buffer.from(e.message)); end(127) })
    child.on('close', (code, signal) => end(code ?? 128 + (constants.signals[signal] ?? 0)))
    child.stdin.on('error', () => {}) // the program ended before it read everything
    child.stdin.end(input)
  })
}

/** The main checkout, whichever worktree the script runs from. */
export async function mainCheckout(cwd = process.cwd()) {
  const r = await run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd })
  if (r.code) throw new Error(`${cwd} is not a git checkout`)
  return dirname(r.out.trim())
}

/** <main checkout>/.runtime/ledger: private, so owner-only, and it ignores itself in git. */
export function ledgerFolder(main) {
  const folder = join(main, '.runtime', 'ledger')
  if (!existsSync(folder)) { mkdirSync(folder, { recursive: true, mode: 0o700 }); chmodSync(folder, 0o700) }
  if (!existsSync(join(folder, '.gitignore'))) writeFileSync(join(folder, '.gitignore'), '*\n')
  return folder
}

/** A reader of `file` sees the old text or the new one, never half of either. */
export function writeWhole(file, value) {
  const draft = `${file}.${process.pid}.part`
  writeFileSync(draft, JSON.stringify(value, null, 1) + '\n', { mode: 0o600 })
  renameSync(draft, file)
}

/** The last record, or null when there is none or it cannot be read. */
export function readRecord(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

/**
 * The closed places: the paths in local-rescue-skip.txt beside the record, one on a line. Nobody opens a
 * file there or a commit of a worktree there. Throws when the list is missing, empty or names a path that is
 * not there: a mistake must not open what it was meant to close. A list with only a # line closes nothing.
 * This disk ignores upper and lower case, so every path is given as the disk itself spells it.
 */
export function placesToSkip(record) {
  try {
    const lines = readFileSync(join(dirname(record), 'local-rescue-skip.txt'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    if (!lines.length) throw new Error('it is empty')
    return lines.filter((l) => !l.startsWith('#')).map((path) => {
      if (!isAbsolute(path)) throw new Error(`${path} is not a whole path`)
      return realpathSync.native(path)
    })
  } catch (e) { throw new Error(`nothing was read or sent, because the list of closed places could not be used: ${e.message}`) }
}

/** The one of `places` that `path` lies in. Give the path as realpathSync.native() spells it. */
export const placeOf = (path, places) => places.find((p) => path === p || path.startsWith(`${p}/`))

/** `--name value` from the command line. */
export function option(name, fallback = null, argv = process.argv) {
  const i = argv.indexOf(name)
  return i > 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
