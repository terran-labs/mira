// Bug caught: a title line that leaves one word on a row by itself ("HERE ARE THE PARTS YOU CAN
// DRIVE / INTO."), or an opening over three rows or a line over two. Lays out every opening of the
// three copy sets and every feature line in headless Chrome at the delivery and preview sizes of
// both formats; nothing is rendered. Needs Google Chrome; run with node --test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { writePage } from './page.mjs'
import { beatGrid, wordsOf } from './timeline.mjs'

const copy = JSON.parse(readFileSync(new URL('../copy/set3.json', import.meta.url), 'utf8'))
const OPENINGS = [
  'What I shipped this week.',
  'A note from me to everyone who plays Mira. Here is what I made this week.',
  'A note from me to everyone who plays Mira.\nHere is what I made this week.',
  'I shipped a lot this week. Here are the parts you can drive into.',
  copy.opening,
]
const LINES = Object.values(copy.features)
const SIZES = [[3840, 2160], [1280, 720], [960, 540], [2160, 3840], [720, 1280], [540, 960]]

test('no title line leaves a word on its own, and every line keeps to its rows', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const url = writePage()
  const grid = beatGrid({ bpm: 112 }, null, 120)
  const problems = []
  try {
    for (const [width, height] of SIZES) {
      const page = await (await browser.newContext({ viewport: { width, height } })).newPage()
      await page.goto(url)
      await page.evaluate(() => window.loadFonts())
      // Each item on its own stretch of time, so they lay out independently.
      const items = [
        ...OPENINGS.map((text, i) => ({ kind: 'opening', in: i * 4, out: i * 4 + 3, words: wordsOf(text).map((w) => ({ ...w, at: i * 4 })), marker: copy.marker })),
        ...LINES.map((text, i) => ({ kind: 'label', in: 100 + i * 4, out: 103 + i * 4, words: wordsOf(text).map((w) => ({ ...w, at: 100 + i * 4 })) })),
      ]
      const placed = await page.evaluate((m) => window.buildEpisode(m), { width, height, fps: 30, beat: grid.beat, beats: grid.beats, items })
      placed.forEach((p, i) => {
        const limit = items[i].kind === 'opening' ? 3 : 2
        const words = items[i].words.filter((w) => !w.br).length
        const lone = p.rows.some((row) => row.length === 1) && words >= 3 && !items[i].words.some((w) => w.br)
        if (p.rows.length > limit || !p.orphanFree || lone) problems.push(`${width}x${height} ${items[i].kind}: ${p.rows.map((r) => r.join(' ')).join(' / ')}`)
        // The chosen opening breaks where it reads naturally (the owner, 10 December 2026): after
        // "caverns," or before "and Mars".
        if (i === OPENINGS.length - 1 && p.rows.length > 1) {
          const ends = p.rows.slice(0, -1).map((r) => r.at(-1).toLowerCase())
          if (!ends.every((w) => w === 'caverns,' || w === 'submarine')) problems.push(`${width}x${height} chosen opening breaks badly: ${p.rows.map((r) => r.join(' ')).join(' / ')}`)
          else console.log(`${width}x${height} chosen opening: ${p.rows.map((r) => r.join(' ')).join(' / ')}`)
        }
      })
      await page.context().close()
    }
  } finally { await browser.close() }
  assert.deepEqual(problems, [])
})
