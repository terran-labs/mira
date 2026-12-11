// The titles page (page/episode.html is written fresh for each run): the game's fonts from public/fonts,
// the Mira wordmark from src/ui/brand/wordmarkPath.ts, the page's style and script. Shared by
// episode.mjs and the layout test.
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
