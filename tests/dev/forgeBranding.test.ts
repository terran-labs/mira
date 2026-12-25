import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { sunPortal } from '../../shared/params'
import { buildManifest } from '../../src/dev/theLab/buildManifest'
import { allMarkdown, loadFeedback, saveFeedback, setNote } from '../../src/dev/theLab/sunFeedback'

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
