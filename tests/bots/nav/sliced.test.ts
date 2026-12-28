import { describe, expect, it } from 'vitest'
import { createNavigator, MAX_EXPANSIONS } from '../../../src/bots/nav/grid'
import { AIR, GROUND, HOVER, synthetic } from './fixtures'

const from = { x: -150, z: -100 }
const to = { x: 150, z: 100 }
const flat = () => 0
const wall = (_x: number, z: number) => Math.abs(z) < 6 ? 20 : 0

describe('one route budget per rendered frame', () => {
  for (const [name, shape, profile, reached] of [
    ['flat', flat, GROUND, true],
    ['wall', wall, GROUND, false],
    ['gap', (x: number, z: number) => x > 90 ? 0 : wall(x, z), GROUND, true],
    ['lake', (x: number, z: number) => x * x + z * z < 6400 ? -2 : 1, HOVER, true],
    ['flight', wall, AIR, true],
  ] as const) {
    it('matches every point, cost and result on ' + name, () => {
      const terrain = synthetic(512, shape, name === 'lake' ? { liquid: flat } : {})
      const sync = createNavigator(terrain)
      const sliced = createNavigator(terrain, { sliced: true })
      const expected = sync.route(from, to, profile)
      expect(expected?.reached).toBe(reached)
      const target = { ...to }
      const plan = sliced.plan!(from, target, profile)
      let step = plan.next()
      target.x = -100
      let frames = 0
      while (!step.done && frames++ < 2000) {
        sliced.advanceRoutes(1, 2, flat)
        sliced.passable(0, 0, profile === GROUND ? HOVER : GROUND)
        step = plan.next()
      }
      expect(frames).toBeGreaterThan(1)
      expect(step.value).toEqual(expected)
      expect(sliced.lastQuery).toEqual(sync.lastQuery)
      sync.dispose()
      sliced.dispose()
    })
  }

  it.each([4, 11])('shares both the deadline and the work cap across %i bots', count => {
    const nav = createNavigator(synthetic(512, flat), { sliced: true })
    const plans = Array.from({ length: count }, () => nav.plan!(from, from, GROUND))
    for (const p of plans) expect(p.next().done).toBe(false)
    let clock = 0
    expect(nav.advanceRoutes(1, 100, () => clock += 0.25)).toBe(3)
    expect(nav.advanceRoutes(1, 2, flat)).toBe(2)
    nav.advanceRoutes(1, 100, flat)
    for (const p of plans) expect(p.next().value).toMatchObject({ reached: true })
    nav.dispose()
  })

  it('bounds even a full flood and restarts safely when the ground changes', () => {
    const terrain = synthetic(2048, wall)
    const nav = createNavigator(terrain, { sliced: true })
    const plan = nav.plan!(from, to, GROUND)
    let step = plan.next()
    nav.advanceRoutes(1, 10, flat)
    terrain.regenerate()
    let frames = 0
    while (!step.done && frames++ < 500) {
      expect(nav.advanceRoutes(1, 32, flat)).toBeLessThanOrEqual(32)
      step = plan.next()
    }
    expect(frames * 32 * 16).toBeGreaterThanOrEqual(MAX_EXPANSIONS)
    expect(step.value).toMatchObject({ reached: false })
    expect(nav.lastQuery.capped).toBe(true)
    nav.dispose()
  })

  it('finds its way round a house a player sets down while it is still looking', () => {
    const houses: { x: number; z: number; radius: number; topY: number }[] = [], told: (() => void)[] = []
    const terrain = Object.assign(synthetic(512, flat), {
      staticObstacles: () => houses, onBuilt: (listener: () => void) => { told.push(listener); return () => {} },
    })
    const nav = createNavigator(terrain, { sliced: true }), fresh = createNavigator(terrain)
    const plan = nav.plan!(from, to, GROUND)
    let step = plan.next()
    nav.advanceRoutes(1, 10, flat)
    houses.push({ x: 0, z: 0, radius: 30, topY: 8 })
    for (const listener of told) listener()
    for (let frames = 0; !step.done && frames < 2000; frames++) { nav.advanceRoutes(1, 32, flat); step = plan.next() }
    expect(step.value).toMatchObject({ reached: true })
    expect(step.value).toEqual(fresh.route(from, to, GROUND))
    nav.dispose()
    fresh.dispose()
  })
})
