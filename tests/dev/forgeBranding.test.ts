import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { sunPortal } from '../../shared/params'
import { buildManifest } from '../../src/dev/theLab/buildManifest'
import { allMarkdown, loadFeedback, saveFeedback, setNote } from '../../src/dev/theLab/sunFeedback'

it('names the destination of the lobby Sun in the page title, masthead and showcase eyebrow', () => {
  const html = readFileSync(new URL('../../lab.html', import.meta.url), 'utf8')
  expect(sunPortal.def.label).toBe('SolarForge')
  expect(html).toContain('<title>SolarForge · Mira</title>')
  expect(html).toMatch(/<h1[^>]*aria-label="SolarForge"[^>]*>\s*<span class="forge-logo"[^>]*><\/span>\s*<span class="sun-mark"[^>]*><\/span>\s*<span>Forge<\/span>\s*<\/h1>/)
  expect(html).toMatch(/<div class="showcase-head">\s*<p>SolarForge<\/p>/)
})

it('reads pre-Forge verdicts and notes and keeps them when a new note is saved', () => {
  const key = 'mira.sunFeedback.v1'
  const legacy = { 'hover-sub': { verdict: 'Approve', note: 'Keep the fins.' }, 'underwater-caustics': { verdict: 'Approve' }, 'volumetric-clouds': { note: 'Archived idea' } }
  const values = new Map([[key, JSON.stringify(legacy)]])
  const store = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v) } }
  const feedback = loadFeedback(store)
  expect(allMarkdown(buildManifest, feedback)).toContain('Keep the fins.')
  setNote(feedback, 'buggy-headlights', 'Try the wider beam.')
  expect(saveFeedback(store, feedback)).toBe(true)
  expect([...values.keys()]).toEqual([key])
  expect(JSON.parse(values.get(key)!)).toEqual({ ...legacy, 'buggy-headlights': { note: 'Try the wider beam.' } })
})
