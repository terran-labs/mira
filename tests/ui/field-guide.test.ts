/**
 * Blocking invariants for the Field guide (#885). Each names the bug a player would meet:
 *   - Off means off: with the setting off nothing is read, stored or asked of the registry.
 *   - Meeting a species opens its page once, however long the player stays beside it.
 *   - The guide survives a reload (storage round trip), and corrupt storage does not break it.
 *   - An animal a family registered with no written page gets a plain page instead of a crash.
 *   - Every written page can be drawn (its outline exists) and reads cleanly.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { clearWildlifeSources, registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { fieldGuideBodyHtml } from '../../src/ui/fieldGuide/FieldGuideCard'
import { GUIDE_GROUPS, GUIDE_PAGE_COUNT, guideKeyFor, pageFor, type GuidePage } from '../../src/ui/fieldGuide/pages'
import { fieldGuideOn, fieldGuideRange } from '../../src/ui/fieldGuide/setting'
import { SILHOUETTE_SHAPES, silhouetteSvg } from '../../src/ui/fieldGuide/silhouettes'
import { FieldGuideStore, GUIDE_STORAGE_KEY, type GuideStorageLike } from '../../src/ui/fieldGuide/store'
import { FieldGuideWatch, WATCH_INTERVAL_MS } from '../../src/ui/fieldGuide/watch'
// @ts-expect-error plain module shared with the release tools
import { bannedWords } from '../../tools/lib/public-words.mjs'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const storage: GuideStorageLike = {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { data.set(key, value) }),
  }
  return { storage, data }
}

interface Animal { x: number; y: number; z: number; id: string; label: string }

/** Register animals with the real wildlife registry, as a family does; returns how often it was asked. */
function family(animals: readonly Animal[]) {
  const asked = vi.fn()
  registerWildlifeSource(visit => {
    asked()
    for (const a of animals) visit(a.x, a.y, a.z, 0.5, 3.4, a.id, a.label, true)
  })
  return asked
}

function watching(storage: GuideStorageLike) {
  const met: GuidePage[] = []
  const store = new FieldGuideStore(storage)
  const watch = new FieldGuideWatch(store, page => met.push(page), () => 1_700_000_000_000)
  return { met, store, watch }
}

afterEach(() => {
  clearWildlifeSources()
  params.set(fieldGuideOn.def.id, fieldGuideOn.def.default)
  params.set(fieldGuideRange.def.id, fieldGuideRange.def.default)
})

describe('Field guide (#885)', () => {
  it('is off by default, and off reads, stores and computes nothing', () => {
    expect(fieldGuideOn.def.default).toBe(false)
    const { storage } = memoryStorage()
    const asked = family([{ x: 2, y: 0, z: 2, id: 'sierra-deer', label: 'mule deer' }])
    const { met, watch } = watching(storage)
    for (let t = 0; t < 10; t++) watch.update(t * WATCH_INTERVAL_MS, 0, 0, 0)
    expect(asked).not.toHaveBeenCalled()
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(met).toEqual([])
  })

  it('opens a page the first time a species comes within the meeting distance, and only once', () => {
    params.set(fieldGuideOn.def.id, true)
    const { storage } = memoryStorage()
    const range = fieldGuideRange.value
    const animals: Animal[] = [
      { x: range * 4, y: 0, z: 0, id: 'sierra-deer', label: 'mule deer' },
      { x: range * 4 + 3, y: 0, z: 0, id: 'sierra-deer', label: 'mule deer' },
      { x: 0, y: range * 4, z: 0, id: 'Golden eagle mate', label: 'Golden eagle mate' },
    ]
    family(animals)
    const { met, store, watch } = watching(storage)

    // Far off, and an eagle high overhead: nobody is met.
    watch.update(0, 0, 0, 0)
    expect(met).toEqual([])

    // Driving up to the herd meets the deer once, though two deer are in reach for many looks.
    const beside = range * 4 - range / 2
    for (let t = 1; t <= 6; t++) watch.update(t * WATCH_INTERVAL_MS, beside, 0, 0)
    expect(met.map(page => page.key)).toEqual(['mule-deer'])
    expect(store.has('mule-deer')).toBe(true)
    expect(storage.setItem).toHaveBeenCalledTimes(1)

    // The eagle's mate opens the golden eagle's page: both birds are one species.
    watch.update(7 * WATCH_INTERVAL_MS, 0, range * 4 - 1, 0)
    expect(met.map(page => page.name)).toEqual(['Mule deer', 'Golden eagle'])
  })

  it('keeps the guide across a reload, and does not announce a met species again', () => {
    params.set(fieldGuideOn.def.id, true)
    const { storage } = memoryStorage()
    family([{ x: 1, y: 0, z: 1, id: 'spinner-dolphins', label: 'spinner dolphins' }])
    const first = watching(storage)
    first.watch.update(0, 0, 0, 0)
    expect(first.met).toHaveLength(1)

    const reloaded = watching(storage)
    expect(reloaded.store.has('spinner-dolphin')).toBe(true)
    expect(reloaded.store.get('spinner-dolphin')?.at).toBe(1_700_000_000_000)
    reloaded.watch.update(0, 0, 0, 0)
    expect(reloaded.met).toEqual([])
    expect(fieldGuideBodyHtml(reloaded.store).html).toContain('Spinner dolphin')
  })

  it('starts an empty guide from corrupt or missing storage', () => {
    for (const storage of [memoryStorage({ [GUIDE_STORAGE_KEY]: '{not json' }).storage, memoryStorage({ [GUIDE_STORAGE_KEY]: '{"seen":[1,2]}' }).storage, null]) {
      const store = new FieldGuideStore(storage)
      expect(store.count).toBeLessThanOrEqual(2)
      expect(store.add('elk', 5)).toBe(true)
      expect(store.has('elk')).toBe(true)
      expect(() => fieldGuideBodyHtml(store)).not.toThrow()
    }
  })

  it('gives a registered animal with no written page a plain page of its own', () => {
    params.set(fieldGuideOn.def.id, true)
    const { storage } = memoryStorage()
    family([
      { x: 1, y: 0, z: 0, id: 'moon-hare:4', label: 'a moon hare <b>' },
      { x: 2, y: 0, z: 0, id: 'moon-hare:9', label: 'a moon hare <b>' },
    ])
    const { met, watch } = watching(storage)
    watch.update(0, 0, 0, 0)
    expect(met).toHaveLength(1)
    expect(met[0].name).toBe('Moon hare <b>')
    expect(met[0].fact.length).toBeGreaterThan(0)

    // After a reload the plain page is still in the card, under the registry's name, safely escaped.
    const body = fieldGuideBodyHtml(new FieldGuideStore(storage))
    expect(body.html).toContain('Moon hare &#60;b&#62;')
    expect(body.html).not.toContain('<b>')
    expect(body.met).toBe(0)
    expect(silhouetteSvg('no-such-shape')).toBe(silhouetteSvg('unknown'))
  })

  it('has a drawable, clean page for every written species', () => {
    const keys = new Set<string>()
    const ids = new Set<string>()
    for (const group of GUIDE_GROUPS) {
      for (const page of group.pages) {
        expect(keys.has(page.key), page.key).toBe(false)
        keys.add(page.key)
        expect(SILHOUETTE_SHAPES, page.key).toContain(page.shape)
        expect(pageFor(page.key)).toBe(page)
        for (const id of page.ids) {
          expect(ids.has(id), id).toBe(false)
          ids.add(id)
          expect(guideKeyFor(id)).toBe(page.key)
        }
        const copy = `${page.name} ${page.doing} ${page.fact}`
        expect(copy, page.key).not.toMatch(/[\u2012-\u2015]|--/)
        expect(bannedWords(copy), page.key).toEqual([])
        expect(page.fact.trim().endsWith('.'), page.key).toBe(true)
      }
    }
    expect(keys.size).toBe(GUIDE_PAGE_COUNT)
    // A per-animal suffix still finds its species.
    expect(guideKeyFor('space-crab:7')).toBe('beach-crab')
    expect(guideKeyFor('sierra-small:1')).toBe('chipmunk')

    // An empty guide draws every species as an unnamed outline and names none of them.
    const empty = fieldGuideBodyHtml(new FieldGuideStore(null))
    expect(empty.met).toBe(0)
    expect(empty.html).not.toContain('fg-page')
    expect(empty.html.match(/fg-tile/g)).toHaveLength(GUIDE_PAGE_COUNT)
  })
})
