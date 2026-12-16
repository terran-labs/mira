import { expect, it } from 'vitest'
import { rankSpotlightResults } from '../../src/ui/galaxy/LobbySpotlight'

it('keeps exact labels and label words ahead of twelve earlier incidental matches', () => {
  const incidental = Array.from({ length: 12 }, (_, i) => ({
    label: `Other setting ${i}`, detail: 'Graphics', keywords: 'Frame rate cap',
  }))
  const partial = { label: 'Frame rates cap', detail: 'Graphics' }
  const words = { label: 'Desktop frame rate cap', detail: 'Graphics' }
  const exact = { label: 'Frame rate cap', detail: 'Graphics' }
  const results = rankSpotlightResults([...incidental, partial, words, exact], '  FRAME rate cap ')
  expect(results).toHaveLength(12)
  expect(results.slice(0, 3)).toEqual([exact, words, partial])
})

it('ignores the selector used to locate a setting', () => {
  const setting = { id: '.wi-framecap-select', label: 'Frame rate cap', detail: 'Graphics' }
  expect(rankSpotlightResults([setting], 'select')).toEqual([])
})
