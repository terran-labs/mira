import { afterEach, expect, it, vi } from 'vitest'
import { PUBLIC_EMPTY_MS, type PublicRoomAvailability, type PublicRoomSummary } from '../../shared/publicRooms'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { roomWsUrl } from '../../src/net'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { ArchSeats } from '../../src/world/arch/archSeats'
import { ArchPreviews } from '../../src/world/arch/archPreviews'
import type { ArchDestination } from '../../src/world/arch/contract'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function tropic() {
  vi.stubGlobal('location', new URL('https://mira.cc/'))
  vi.stubGlobal('fetch', async () => { throw new Error('offline directory') })
  const home = { seed: 21, nameSeed: 22 }
  const seats = new ArchSeats(new PublicPreviews(() => ({ seed: 11, nameSeed: 12 })), () => null)
  seats.remember('alpine', 'public-alpine#2', home, 1)
  const view = () => ({ setDestination() {} })
  const ring = Object.assign(Object.create(WorldArch.prototype), {
    arch: {}, front: false, options: { publicPreviews: () => seats, world: () => ({ recipe: 'archipelago' }) },
    publicViews: new Map(), view: view(), other: view(),
  })
  ring.setNeighbours()
  ring.showDestination()
  return ring
}

it('keeps the warm seat in Alpine 2 when a dig rebuilds the Tropic ring', () => {
  const ring = tropic()
  ring.reserve(ring.destination(true))
  ring.setNeighbours()
  ring.showDestination()
  expect(ring.destination(true)).toEqual({ recipe: 'alpine', seed: 21, nameSeed: 22, preferredRoom: 'public-alpine#2' })
  ring.closePreviews()
})

it('returns to friends in Alpine 2 while the camera still sees the back of the Tropic ring', () => {
  const ring = tropic()
  expect(ring.destination(false).recipe).toBe('swamp')
  expect(ring.destination(true)).toEqual({ recipe: 'alpine', seed: 21, nameSeed: 22, preferredRoom: 'public-alpine#2' })
  ring.closePreviews()
})

it('shows and requests the same numbered public planet on a return, including a hand-picked seat', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('https://mira.cc/'))
  const base = 'public-ice', second = base + '#2'
  const first = { seed: 11, nameSeed: 12 }, home = { seed: 21, nameSeed: 22 }
  for (const manual of [false, true]) {
    let saved: string | null = manual ? null : second
    const previews = new PublicPreviews(() => ({ ...first }))
    const seats = new ArchSeats(previews, () => saved)
    if (manual) seats.remember('ice', second, home, 1)
    const shown: ArchDestination[] = []
    const view = new ArchPreviews(seats, planet => shown.push(planet), async (_signal, recipe, seat): Promise<PublicRoomAvailability> => ({
      version: 1, kind: 'availability', recipeId: 'ice', generatedAt: Date.now(), ttlMs: 1000,
      addresses: [seat!, base + '#1'],
      rows: [first, home].map((pair, i) => ({
        ...pair, recipeId: 'ice' as const, room: i ? seat! : 'public-' + recipe, slot: i + 1, players: 1,
        active: 1, held: 0, capacity: 8, availableSeats: 7, joinable: true,
      })),
    }))
    view.select('ice')
    if (manual) expect(shown.at(-1)?.seed).toBe(home.seed)
    await vi.advanceTimersByTimeAsync(0)
    saved = base
    view.approach(true)
    const pictured = shown.at(-1)!
    expect(pictured).toEqual({ recipe: 'ice', ...home, preferredRoom: second })
    expect(new URL(roomWsUrl(base, pictured.preferredRoom)).searchParams.get('prefer')).toBe(second)
    view.close()
  }
})

it('shows and requests the first planet immediately when the last driver leaves room two', () => {
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('https://mira.cc/'))
  const base = 'public-ice', second = base + '#2'
  const first = { seed: 11, nameSeed: 12 }, home = { seed: 21, nameSeed: 22 }
  let saved: string | null = second
  const seats = new ArchSeats(new PublicPreviews(), () => saved, () => { saved = null })
  seats.remember('ice', base, first, 0)
  seats.remember('ice', second, home, 0)
  const shown: ArchDestination[] = []
  // The driver turns back before a directory answer can arrive.
  const view = new ArchPreviews(seats, planet => shown.push(planet), () => new Promise<PublicRoomSummary>(() => {}))
  view.select('ice')
  const pictured = shown.at(-1)!
  expect(pictured).toEqual({ recipe: 'ice', ...first, preferredRoom: base })
  expect(new URL(roomWsUrl(base, pictured.preferredRoom)).searchParams.get('prefer')).toBe(base)
  view.close()
  vi.setSystemTime(Date.now() + PUBLIC_EMPTY_MS + 1)
  expect(seats.pick(base).room).toBe(null)
})

it('shows the planet just left when its empty room is the first with a free place', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('https://mira.cc/'))
  const base = 'public-ice', home = { seed: 21, nameSeed: 22 }
  const seats = new ArchSeats(new PublicPreviews(() => ({ seed: 91, nameSeed: 92 })), () => null)
  seats.remember('ice', base + '#2', home, 0)
  const shown: ArchDestination[] = []
  // The first room is full, and the directory leaves out the room that has just emptied.
  const view = new ArchPreviews(seats, planet => shown.push(planet), async (): Promise<PublicRoomSummary> => ({
    version: 1, generatedAt: Date.now(), ttlMs: 1000,
    byRecipe: [{ recipeId: 'ice', total: 1, sample: [{
      recipeId: 'ice', room: base, slot: 1, players: 8, active: 8, held: 0, capacity: 8, joinable: false, seed: 11, nameSeed: 12,
    }] }],
  }))
  view.select('ice')
  await vi.advanceTimersByTimeAsync(0)
  expect(shown.at(-1)).toMatchObject({ recipe: 'ice', ...home, preferredRoom: base + '#2' })
  view.close()
})

it('shows and asks for the first free public slot when a seat is full or has emptied', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('https://mira.cc/'))
  const base = 'public-ice', second = base + '#2'
  for (const [preferred, counts, wanted] of [
    [null, [8, 3], 2], [second, [8, 8, 4], 3], [second, [1, 8], 1], [second, [1], 1],
  ] as const) {
    const previews = new PublicPreviews(() => ({ seed: 91, nameSeed: 92 }))
    const seats = new ArchSeats(previews, () => null)
    if (preferred) seats.remember('ice', preferred, { seed: 21, nameSeed: 22 }, 1)
    const shown: ArchDestination[] = []
    const view = new ArchPreviews(seats, p => shown.push(p), async (): Promise<PublicRoomSummary> => ({
      version: 1, generatedAt: Date.now(), ttlMs: 1000,
      byRecipe: [{ recipeId: 'ice', total: counts.length, sample: counts.map((players, i) => ({
        recipeId: 'ice' as const, room: i ? base + '#' + (i + 1) : base, slot: i + 1, players,
        active: players, held: 0, capacity: 8, joinable: players < 8, seed: 10 + i, nameSeed: 20 + i,
      })) }],
    }))
    view.select('ice')
    const holding = preferred === second && counts[1] === 8 && wanted === 1
    if (holding) view.reserve(true)
    await vi.advanceTimersByTimeAsync(0)
    if (holding) {
      expect(shown.at(-1)).toMatchObject({ preferredRoom: second, seed: 21 })
      view.reserve(false)
    }
    const pictured = shown.at(-1)!, room = wanted === 1 ? base : base + '#' + wanted
    expect(pictured).toEqual({ recipe: 'ice', seed: 9 + wanted, nameSeed: 19 + wanted, preferredRoom: room })
    expect(new URL(roomWsUrl(base, pictured.preferredRoom)).searchParams.get('prefer')).toBe(room)
    view.close()
  }
})

it('shows the public planet just left, refreshes on a later approach and ignores an answer during the drive', async () => {
  vi.useFakeTimers()
  const home = { seed: 100, nameSeed: 200 }, next = { seed: 300, nameSeed: 400 }
  const previews = new PublicPreviews(() => ({ ...next }))
  const until = Date.now() + PUBLIC_EMPTY_MS
  previews.show('public-ice', home, until)
  const shown: ArchDestination[] = []
  const answers: ((summary: PublicRoomSummary) => void)[] = []
  const view = new ArchPreviews(new ArchSeats(previews, () => null), planet => shown.push(planet),
    () => new Promise<PublicRoomSummary>(resolve => answers.push(resolve)))
  const answer = async (pair: typeof home) => {
    answers.shift()!({ version: 1, generatedAt: Date.now(), ttlMs: PUBLIC_EMPTY_MS, byRecipe: [],
      returning: [{ recipeId: 'ice', ...pair, until: Date.now() + PUBLIC_EMPTY_MS }] })
    await vi.advanceTimersByTimeAsync(0)
  }
  view.select('ice')
  await answer(home)
  view.approach(true)
  expect(shown.at(-1)).toEqual({ recipe: 'ice', ...home })
  vi.setSystemTime(until + 1)
  view.approach(true)
  expect(answers).toHaveLength(0)
  expect(shown.at(-1)).toEqual({ recipe: 'ice', ...home })
  view.approach(false)
  view.approach(true)
  expect(shown.at(-1)).toEqual({ recipe: 'ice', ...next })
  const live = { seed: 500, nameSeed: 600 }
  await answer(live)
  expect(shown.at(-1)).toEqual({ recipe: 'ice', ...live })
  view.approach(false)
  vi.setSystemTime(Date.now() + PUBLIC_EMPTY_MS + 1)
  view.approach(true)
  const crossing = shown.at(-1)
  view.close()
  await answer(home)
  expect(shown.at(-1)).toBe(crossing)
})
