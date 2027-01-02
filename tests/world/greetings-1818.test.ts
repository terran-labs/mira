import { expect, it, vi } from 'vitest'
import { onWildlifeHorn, wildlifeHorn, wildlifeWave } from '../../src/world/creatureSounds'
import { GreetingReply, greetingProfiles } from '../../src/world/creatures/greeting'
import { Flight, Errand, STEP_SECONDS } from '../../src/world/murmur/flight'

const here = Object.freeze({ x: 499, y: 4, z: 0 })
const species = Object.keys(greetingProfiles) as (keyof typeof greetingProfiles)[]

it.each(species)('%s answers one nearby greeting, yields to a richer encounter and settles', kind => {
  const reply = new GreetingReply(kind, 2)
  const sample = (t: number, busy = false) => reply.sample(t, here, 1000, busy)
  const driver = { x: -498, y: 5, z: 3 }
  wildlifeHorn({ ...here, y: 500 })
  wildlifeHorn({ ...here, x: NaN })
  expect(sample(0)).toBe(0)
  expect(reply.began).toBe(false)
  wildlifeHorn(driver)
  sample(1, true)
  expect(sample(2)).toBe(0)
  expect(reply.began).toBe(false)
  wildlifeWave(driver, true, false)
  driver.x = 0
  wildlifeHorn(driver)
  sample(3)
  expect(reply.began).toBe(true)
  expect(reply.x).toBe(502)
  let previous = 0, falling = false
  const duration = greetingProfiles[kind][1]
  for (let i = 1; i <= (duration + 2) * 20; i++) {
    const t = 3 + i/20
    wildlifeHorn(here)
    const weight = sample(t)
    expect(reply.began).toBe(false)
    expect(weight >= 0 && weight <= 1).toBe(true)
    if (weight < previous) falling = true
    if (falling) expect(weight).toBeLessThanOrEqual(previous)
    previous = weight
    expect(sample(t)).toBe(weight)
  }
  expect(falling).toBe(true)
  expect(previous).toBe(0)
  expect(sample(30)).toBe(0)
  wildlifeHorn(here)
  sample(31)
  expect(reply.began).toBe(true)
  expect(sample(32)).toBeGreaterThan(0)
  expect(sample(32, true)).toBe(0)
  expect(sample(32.1)).toBe(0)
})

it('a held hand sends one silent edge to existing wildlife listeners', () => {
  const heard = vi.fn()
  const dispose = onWildlifeHorn(heard)
  try {
    let waving = false
    for (const state of [false, true, true, true, false]) waving = wildlifeWave(here, state, waving)
    expect(heard).toHaveBeenCalledExactlyOnceWith(here)
    wildlifeWave(here, true, waving)
    expect(heard).toHaveBeenCalledTimes(2)
  } finally { dispose() }
})

it('a late or newly built resident never plays a stale greeting', () => {
  const reply = new GreetingReply('yeti')
  const clock = vi.spyOn(performance, 'now').mockReturnValue(100)
  try {
    wildlifeHorn(here)
    const late = new GreetingReply('yeti')
    late.sample(0, here, 1000, false)
    expect(late.began).toBe(false)
    clock.mockReturnValue(5000)
    reply.sample(0, here, 1000, false)
    expect(reply.began).toBe(false)
  } finally { clock.mockRestore() }
})

it('the Murmur answers on its next leg without disturbing the three points in flight', () => {
  const flight = new Flight({ x: 0, y: 50, z: 0, seed: 43 }, 256, 0, () => 0)
  const before = flight.controls.map(c => c.slice())
  flight.greet()
  const changed = flight.advance(STEP_SECONDS, STEP_SECONDS, () => undefined, () => null, 12)
  expect(flight.errand.some(v => v === Errand.Wave)).toBe(true)
  for (let i = 0; i < 4; i++) if (i !== changed) expect(flight.controls[i]).toEqual(before[i])
})
