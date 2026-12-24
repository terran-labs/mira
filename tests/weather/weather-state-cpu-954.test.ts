/**
 * The weather answer without a renderer (#954), what must stay true:
 *
 *  - Anything can ask it: a bot, the sound or the room must not have to load three to know it is raining.
 *  - The cloud body is the one a shader holds: another would part the picture and the numbers for good. One that
 *    comes too late is no reason to lose the world.
 */
import { expect, it, vi } from 'vitest'

// Mocks are lifted over everything else in the file, so what they call has to be too.
const { refuse } = vi.hoisted(() => ({ refuse: (name: string) => () => { throw new Error(`weatherState.ts loaded ${name}`) } }))
vi.mock('three', refuse('three'))
vi.mock('three/webgpu', refuse('three/webgpu'))
vi.mock('three/tsl', refuse('three/tsl'))

it('answers with no renderer loaded', async () => {
  const { weatherAt } = await import('../../src/world/weather/weatherState')
  const w = weatherAt({
    map: { data: new Uint8Array([230, 220, 200, 0]), cells: 1, size: 2000 }, fog: null, air: 1,
    deck: { cover: 0.6, planetCover: 0.6, landShare: 0.6, local: 0, amount: 1, usualKind: 0.5, spread: 1, base: 300, thickness: 160 },
    wind: { seed: 1, wrap: 2000, sea: 0, top: 180, storminess: 0.5, speed: 16, gustiness: 0.5, direction: 0, atmosphere: 1 },
    banks: { strength: 0, coast: 0, valley: 0, allDay: 0 }, hourAt: () => 12,
  }, 10, 20, 1.79e9)
  expect(w.rain).toBeGreaterThan(0)
  expect(w.top).toBeGreaterThan(w.base)
})

it('takes another cloud body until a shader is built with one, and never after', async () => {
  const { cloudBodyForGraph, setCloudBody } = await import('../../src/world/weather/weatherState')
  const half = { number: (cover: number) => cover / 2, node: (cover: unknown) => cover }
  setCloudBody(half)
  expect(cloudBodyForGraph()).toBe(half)
  const said = vi.spyOn(console, 'error').mockImplementation(() => {})
  setCloudBody({ number: () => 1, node: () => 1 })
  expect(cloudBodyForGraph()).toBe(half)
  expect(said).toHaveBeenCalledOnce()
})
