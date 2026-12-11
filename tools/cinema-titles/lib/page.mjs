// The titles page (page/episode.html is written fresh for each run): the game's fonts from public/fonts,
// the Mira wordmark from src/ui/brand/wordmarkPath.ts, the page's style and script. Shared by
// episode.mjs and the layout test.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(here, '../..')
const FONTS = [['barlow-400-latin', 'Barlow', 400], ['barlow-500-latin', 'Barlow', 500], ['barlow-600-latin', 'Barlow', 600],
  ['barlow-condensed-500-latin', 'Barlow Condensed', 500], ['barlow-condensed-600-latin', 'Barlow Condensed', 600]]

function wordmark() {
  const src = readFileSync(join(repo, 'src/ui/brand/wordmarkPath.ts'), 'utf8')
  const num = (n) => +new RegExp(`export const ${n} = ([\\d.]+)`).exec(src)[1]
  return { width: num('WORDMARK_WIDTH'), height: num('WORDMARK_HEIGHT'), path: /export const WORDMARK_PATH = '([^']+)'/.exec(src)[1] }
}

/** Write the page into a fresh temporary folder; returns its file URL. */
export function writePage() {
  const dir = mkdtempSync(join(tmpdir(), 'mira-episode-'))
  const faces = FONTS.map(([f, fam, w]) => `@font-face { font-family: '${fam}'; font-weight: ${w}; src: url('${pathToFileURL(join(repo, 'public/fonts', `${f}.woff2`)).href}') format('woff2'); }`).join('\n')
  writeFileSync(join(dir, 'episode.html'), `<!doctype html><html><head><meta charset="utf-8"><style>${faces}</style>
<link rel="stylesheet" href="${pathToFileURL(join(here, 'page/episode.css')).href}"></head>
<body><div id="stage"></div><script>window.WORDMARK = ${JSON.stringify(wordmark())}</script>
<script src="${pathToFileURL(join(here, 'page/episode.js')).href}"></script></body></html>`)
  return pathToFileURL(join(dir, 'episode.html')).href
}

/**
 * A page of `count` panes, one above the other, each a window onto its own copy of the episode
 * page laid out at `width` by `height`: one screenshot of it holds `count` frames of the cut
 * (lib/fast.mjs poses each pane at its own time). `window.crop(x, y, w, h, n)` makes the first `n`
 * panes show that rectangle of their page and closes the rest.
 */
export function writeTilePage(count, width, height) {
  const inner = writePage()
  const file = join(dirname(fileURLToPath(inner)), 'tiles.html')
  writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><style>html, body { margin: 0; background: transparent; overflow: hidden; }
.pane { overflow: hidden; width: ${width}px; height: ${height}px; }
iframe { display: block; position: relative; border: 0; width: ${width}px; height: ${height}px; background: transparent; }</style></head>
<body>${Array.from({ length: count }, () => `<div class="pane"><iframe src="episode.html"></iframe></div>`).join('')}
<script>window.crop = (x, y, w, h, n) => { document.querySelectorAll('.pane').forEach((p, i) => {
  p.style.width = w + 'px'; p.style.height = (i < n ? h : 0) + 'px'
  p.firstChild.style.left = -x + 'px'; p.firstChild.style.top = -y + 'px' }) }</script></body></html>`)
  return pathToFileURL(file).href
}

/** The renderer's version: a hash of everything here that decides a title's pixels or how a segment is cut into parts (script, style, the renderer's own files, fonts, wordmark). */
export function rendererVersion() {
  const h = createHash('sha256')
  for (const f of [join(here, 'page/episode.js'), join(here, 'page/episode.css'), join(here, 'lib/page.mjs'), join(here, 'lib/fast.mjs'), join(here, 'lib/segments.mjs'), join(repo, 'src/ui/brand/wordmarkPath.ts'),
    ...FONTS.map(([f]) => join(repo, 'public/fonts', `${f}.woff2`))]) h.update(readFileSync(f))
  return h.digest('hex').slice(0, 12)
}
