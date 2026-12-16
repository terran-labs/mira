import { describe, expect, it } from 'vitest'
import { readDesertStudy } from '../../src/core/desertStudy'

const origin = 'https://offline-study.example.test'
const ordinary = 'https://ordinary-preview.example.test'
const capability = { dev: true, secure: true, origin }
const query = '?desertStudy=v1&seed=746031'
const visit = new URL(query, origin)

describe('offline Desert study entry', () => {
  it('uses the explicit seed on each load of the dedicated preview', () => {
    expect(readDesertStudy(visit, capability)).toEqual({ seed: 746031 })
    expect(readDesertStudy(new URL(visit.href), capability)).toEqual({ seed: 746031 })
  })

  it.each(['/', '/?world=desert.746031', '/?world=ares.746031', '/?planet=ares&room=public-ares'])(
    'leaves the ordinary entry untouched (%s)', path => {
      const url = new URL(path, ordinary)
      expect(readDesertStudy(url, capability)).toBeNull()
      expect(url.href).toBe(new URL(path, ordinary).href)
    },
  )

  it('rejects the study query without a dedicated secure dev capability', () => {
    expect(() => readDesertStudy(new URL(query, ordinary), capability)).toThrow()
    expect(() => readDesertStudy(visit, { dev: true, secure: true })).toThrow()
    expect(() => readDesertStudy(visit, { ...capability, dev: false })).toThrow()
    expect(() => readDesertStudy(visit, { ...capability, secure: false })).toThrow()
  })

  it.each(['/', '/?seed=746031', '/?desertStudy=v2&seed=746031', '/?desertStudy=v1', '/?desertStudy=v1&seed=0',
    '/?desertStudy=v1&seed=1000000', '/?desertStudy=v1&seed=1.5', '/?desertStudy=v1&seed=1&seed=2',
    '/?desertStudy=v1&desertStudy=v1&seed=746031',
  ])('rejects missing or ambiguous identity on the dedicated origin (%s)', path => {
    expect(() => readDesertStudy(new URL(path, origin), capability)).toThrow()
  })

  it.each(['room=public-ares', 'room=private-example', 'room=', 'world=ares.746031', 'planet=desert', 'forge=planets', 'v=26.12.1601'])(
    'rejects an ordinary-room or navigation selector (%s)', selector => {
      expect(() => readDesertStudy(new URL(`${query}&${selector}`, origin), capability)).toThrow()
    },
  )
})
