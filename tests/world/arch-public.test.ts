import { afterEach, expect, it, vi } from 'vitest'
import { PUBLIC_EMPTY_MS, type PublicRoomSummary } from '../../shared/publicRooms'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { ArchPreviews } from '../../src/world/arch/archPreviews'
import type { ArchDestination } from '../../src/world/arch/contract'

afterEach(() => { vi.useRealTimers() })

it('shows the public planet just left, refreshes on a later approach and ignores an answer during the drive', async () => {
  vi.useFakeTimers()
  const home = { seed: 100, nameSeed: 200 }, next = { seed: 300, nameSeed: 400 }
  const previews = new PublicPreviews(() => ({ ...next }))
  const until = Date.now() + PUBLIC_EMPTY_MS
  previews.show('public-ice', home, until)
  const shown: ArchDestination[] = []
  const answers: ((summary: PublicRoomSummary) => void)[] = []
  const view = new ArchPreviews(previews, planet => shown.push(planet),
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
