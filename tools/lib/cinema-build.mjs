/**
 * What a capture films (issue 535; the owner, 10 December 2026: "you need to film this episode from
 * the absolute latest beta code"). Every render states the game version, the source commit and the
 * channel, and refuses to start when it cannot; a draft wears them in a corner so a stale build is
 * visible at a glance. Masters never carry the stamp.
 */
import { execFileSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The newest shipped version whose commit `isAncestor` of the filmed commit, from release ledgers
 * (release-notes/betas.tsv and history.tsv text: version, tag, commit, ... per line, oldest first).
 * Returns { version, commit, ledger } or null.
 */
export function shippedVersion(ledgers, isAncestor) {
  const rows = []
  for (const { name, text } of ledgers) {
    for (const line of String(text).split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue
      const [version, , commit] = line.split('\t')
      if (/^v\d+\.\d+\.\d+$/.test(version ?? '') && /^[0-9a-f]{7,40}$/.test(commit ?? '')) rows.push({ version, commit, ledger: name })
    }
  }
  const order = (v) => v.slice(1).split('.').map(Number)
  rows.sort((a, b) => { const x = order(a.version), y = order(b.version); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] })
  const seen = new Set()
  for (const row of rows) {
    if (seen.has(row.commit)) continue
    seen.add(row.commit)
    if (isAncestor(row.commit)) return row
  }
  return null
}

/** What the game is built from: a change anywhere else (scenes, notes, tools) does not change the film. */
export const GAME_SOURCE = [ // exported for issue 619 (cinema-parts.mjs)
  'src', 'shared', 'server', 'index.html', 'vite.config.ts', 'public', 'package.json', 'package-lock.json']

/**
 * Pick the newest `origin/release/beta-<N>` ledger ref from `git for-each-ref` lines so filming
 * against a beta newer than `origin/main` credits the true beta version (#619).
 */
export function latestBetaLedgerRef(refs) {
  let best = null, bestNum = -1
  for (const raw of refs) {
    const ref = String(raw).trim()
    const m = /^origin\/release\/beta-(\d+)$/.exec(ref)
    if (!m) continue
    const num = Number(m[1])
    if (num > bestNum) { bestNum = num; best = ref }
  }
  return best
}

const git = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

/**
 * The build a checkout's dist/ serves: its commit (HEAD, with nothing uncommitted under the game's
 * source), proof that dist/ was built from that commit or one with the same game source (the commit
 * the build bakes in, vite.config.ts __MIRA_COMMIT__), and the newest shipped version it contains, read from origin/main's
 * ledgers and the checkout's own. Throws, naming what is missing, when any of them cannot be stated.
 */
export async function servedBuild(dir) {
  const commit = git(dir, ['rev-parse', 'HEAD']).trim()
  const dirty = git(dir, ['status', '--porcelain', '--', ...GAME_SOURCE]).trim()
  if (dirty) throw new Error(`Refusing to film: uncommitted changes in the game's source, so no commit describes what is served:\n${dirty.slice(0, 600)}`)
  // The commit the build baked in (vite.config.ts __MIRA_COMMIT__). A later commit is fine as long
  // as nothing the game is built from changed since (a scene file or a note, say).
  const assets = join(dir, 'dist', 'assets')
  const baked = new Set()
  for (const f of (await readdir(assets).catch(() => [])).filter((n) => n.endsWith('.js'))) {
    for (const m of (await readFile(join(assets, f), 'utf8')).matchAll(/["'`]([0-9a-f]{40})["'`]/g)) baked.add(m[1])
  }
  let builtFrom = null
  for (const c of baked) {
    if (c === commit) { builtFrom = c; break }
    try { git(dir, ['merge-base', '--is-ancestor', c, commit]) } catch { continue }
    try { git(dir, ['diff', '--quiet', c, commit, '--', ...GAME_SOURCE]); builtFrom = c; break } catch { /* the game changed since */ }
  }
  if (!builtFrom) throw new Error(`Refusing to film: ${join(dir, 'dist')} was not built from ${commit.slice(0, 9)} (HEAD) or from a commit with the same game source. Run npm run build first.`)
  const ledgers = []
  const refs = ['origin/main', 'HEAD']
  try {
    const betaRefs = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin/release/beta-*']).split('\n')
    const newestBeta = latestBetaLedgerRef(betaRefs)
    if (newestBeta) refs.unshift(newestBeta)
  } catch { /* no remote beta refs */ }
  for (const name of ['release-notes/betas.tsv', 'release-notes/history.tsv']) {
    for (const ref of refs) {
      try { ledgers.push({ name: `${ref}:${name}`, text: git(dir, ['show', `${ref}:${name}`]) }) } catch { /* not there */ }
    }
  }
  const isAncestor = (c) => { try { git(dir, ['merge-base', '--is-ancestor', c, commit]); return true } catch { return false } }
  const shipped = shippedVersion(ledgers, isAncestor)
  if (!shipped) throw new Error(`Refusing to film: no shipped version in the release ledgers is an ancestor of ${commit.slice(0, 9)}`)
  const exact = git(dir, ['rev-parse', shipped.commit]).trim() === commit
  return { version: shipped.version, versionCommit: git(dir, ['rev-parse', shipped.commit]).trim(), commit, builtFrom, overlay: !exact, ledger: shipped.ledger }
}
// Each glyph is seven rows of five bits, top row first, most significant bit on the left.
const GLYPHS = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0, 4],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '+': [0, 4, 4, 31, 4, 4, 0],
  ':': [0, 4, 0, 0, 0, 4, 0],
  '/': [1, 1, 2, 4, 8, 16, 16],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
}

/**
 * The stamp's text: version (with + when capture changes sit on top of it), the filmed commit and the
 * channel, in the glyphs above (lower case is raised).
 */
export function stampText({ version, overlay, commit, channel }) {
  return `${version}${overlay ? '+' : ''} ${String(commit).slice(0, 9)} ${channel}`.toUpperCase().replace(/[^ .+\-:/()0-9A-Z]/g, '-')
}

/**
 * Write `text` into an rgb24 frame (`pixels`, `width` x `height`) at its lower-left corner: white
 * glyphs on a dark plate, `scale` pixels a font pixel (by default a 1080-line draft gets 3).
 * Returns the frame for chaining. Pixels outside the frame are never written.
 */
export function stampFrame(pixels, width, height, text, scale = Math.max(1, Math.round(Math.min(width, height) / 360))) {
  const pad = 2 * scale, advance = 6 * scale
  const plateW = text.length * advance + 2 * pad - scale, plateH = 7 * scale + 2 * pad
  const x0 = 4 * scale, y0 = height - plateH - 4 * scale
  const put = (x, y, v) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const i = (y * width + x) * 3
    if (v < 0) { pixels[i] >>= 2; pixels[i + 1] >>= 2; pixels[i + 2] >>= 2 } else { pixels[i] = v; pixels[i + 1] = v; pixels[i + 2] = v }
  }
  for (let y = 0; y < plateH; y++) for (let x = 0; x < plateW; x++) put(x0 + x, y0 + y, -1)
  for (let c = 0; c < text.length; c++) {
    const rows = GLYPHS[text[c]] ?? GLYPHS['-']
    for (let r = 0; r < 7; r++) for (let b = 0; b < 5; b++) {
      if (!(rows[r] & (16 >> b))) continue
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(x0 + pad + c * advance + b * scale + sx, y0 + pad + r * scale + sy, 235)
    }
  }
  return pixels
}
