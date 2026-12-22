// Where things live. Code, presets and brand references are in the repository
// (tools/cinema-edit/); every clip, track, working file and export is under MIRA_CINEMA_DIR, by
// default Mira-media beside the main checkout (else its captures/weekly).
//
//   $MIRA_CINEMA_DIR/
//     look/                     generated show LUTs (mira-look-v<N>.cube) and reference stills per look version
//     weeks/<ISO week>/
//       shots.yaml | shots.json the edit description
//       titles.json             optional title copy overrides
//       clips/                  captured clips for the week (the capture tool writes here or anywhere the shots file points)
//       music/                  track.wav or a dropped WAV/MP3, brief.json, archive/
//       work/                   intermediates (segments, analysis, title PNGs); safe to delete
//       out/                    finished exports, archive masters and qc.json
import { execFileSync } from 'node:child_process'
import { basename, dirname, join, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, existsSync } from 'node:fs'

export const TOOL = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const REPO = resolve(TOOL, '../..')
export const FFMPEG = process.env.MIRA_FFMPEG || '/opt/homebrew/bin/ffmpeg'
export const FFPROBE = process.env.MIRA_FFPROBE || '/opt/homebrew/bin/ffprobe'
export const PYTHON = join(TOOL, '.venv/bin/python')

/**
 * The main checkout (the trunk), found from git's common directory so a worktree resolves to the same
 * place. Falls back to this checkout when git is unavailable.
 */
export function trunkDir() {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: TOOL, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return basename(common) === '.git' ? dirname(common) : REPO
  } catch {
    return REPO
  }
}

/**
 * All weekly media: MIRA_CINEMA_DIR, else Mira-media beside the main checkout (the owner's folder since
 * 10 December 2026), else <trunk>/captures/weekly (git-ignored by the captures/ rule).
 */
export function cinemaDir() {
  if (process.env.MIRA_CINEMA_DIR) return resolve(process.env.MIRA_CINEMA_DIR)
  const sibling = join(dirname(trunkDir()), 'Mira-media')
  return existsSync(sibling) ? sibling : join(trunkDir(), 'captures/weekly')
}

/** ISO 8601 week of a date, as "2026-W50". */
export function isoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const year = d.getUTCFullYear()
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7)
  return `${year}-W${String(week).padStart(2, '0')}`
}

/** Monday and Sunday (UTC dates) of an ISO week such as "2026-W50". */
export function weekRange(week) {
  const m = /^(\d{4})-W(\d{2})$/.exec(week)
  if (!m) throw new Error(`Not an ISO week: ${week} (expected e.g. 2026-W50)`)
  const year = +m[1], n = +m[2]
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const monday = new Date(jan4)
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + (n - 1) * 7)
  const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6)
  return { year, number: n, monday, sunday }
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "8 to 14 December 2026", "29 December 2026 to 4 January 2027". */
export function rangeText(week) {
  const { monday: a, sunday: b } = weekRange(week)
  const d = x => `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]}`
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return `${d(a)} ${a.getUTCFullYear()} to ${d(b)} ${b.getUTCFullYear()}`
  if (a.getUTCMonth() !== b.getUTCMonth()) return `${d(a)} to ${d(b)} ${b.getUTCFullYear()}`
  return `${a.getUTCDate()} to ${d(b)} ${b.getUTCFullYear()}`
}

export function weekPaths(week) {
  const root = join(cinemaDir(), 'weeks', week)
  return {
    root,
    clips: join(root, 'clips'),
    music: join(root, 'music'),
    musicArchive: join(root, 'music/archive'),
    work: join(root, 'work'),
    out: join(root, 'out'),
    titles: join(root, 'titles.json'),
    look: join(cinemaDir(), 'look'),
  }
}

export function ensureDirs(paths) {
  for (const key of ['clips', 'music', 'work', 'out', 'look']) mkdirSync(paths[key], { recursive: true })
}

/** Resolve a path from an edit description: absolute, else relative to the week folder, else MIRA_CINEMA_DIR. */
export function resolveMedia(p, weekRoot) {
  if (isAbsolute(p)) return p
  return resolve(weekRoot, p)
}
