import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { createDayPause } from '../../src/ui/inspector/dayLength'
import { ORBIT_DEFAULT, bindDayClock, currentHour, effectiveDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'

const lengthId = sunDayLength.def.id
let now: number
let unbind: () => void
let room: { room: string; actualRoomName: string | null; canEditWorld: boolean }

beforeEach(() => {
  now = 1_800_000_000
  room = { room: 'world', actualRoomName: 'world', canEditWorld: true }
  vi.stubGlobal('window', { miraNet: room })
  params.set(worldSeed.def.id, worldSeed.def.default, 'remote')
  params.set(lengthId, ORBIT_DEFAULT, 'remote')
  params.set(sunTimeOfDay.def.id, 9, 'remote')
  params.set(sunDayEpoch.def.id, now, 'remote')
  setDayClock(() => now)
  unbind = bindDayClock()
})

afterEach(() => {
  unbind()
  setDayClock(() => Date.now() / 1000)
  vi.unstubAllGlobals()
})

describe('Pause time', () => {
  it('freezes the live hour, allows scrubbing, and resumes at the exact custom rate', () => {
    const pause = createDayPause()
    params.set(lengthId, 347)
    now += 20
    const hour = currentHour()
    pause.set(true)
    now += 200
    expect(pause.sync()).toBe(true)
    expect(currentHour()).toBeCloseTo(hour, 6)

    params.set(sunTimeOfDay.def.id, 4.5)
    now += 200
    expect(currentHour()).toBeCloseTo(4.5, 6)
    pause.set(false)
    expect(sunDayLength.value).toBe(347)
    expect(currentHour()).toBeCloseTo(4.5, 6)
    now += 347 / 4
    expect(currentHour()).toBeCloseTo(10.5, 6)
  })

  it('tracks a stop from Day length and clears the pause on reset', () => {
    const pause = createDayPause()
    const orbitDay = effectiveDayLength()
    pause.set(true)
    pause.set(false)
    expect(effectiveDayLength()).toBe(orbitDay)

    params.set(lengthId, 283)
    expect(pause.sync()).toBe(false)
    params.set(lengthId, 0)
    expect(pause.sync()).toBe(true)
    pause.set(false)
    expect(sunDayLength.value).toBe(283)

    pause.set(true)
    params.set(lengthId, sunDayLength.def.default)
    expect(pause.sync()).toBe(false)
    pause.set(true)
    pause.set(false)
    expect(effectiveDayLength()).toBe(orbitDay)
  })

  it('reflects the host clock without allowing a locked guest to change it', () => {
    const pause = createDayPause()
    room.canEditWorld = false
    pause.set(true)
    expect(pause.sync()).toBe(false)
    params.set(lengthId, 0, 'remote')
    pause.set(false)
    expect(pause.sync()).toBe(true)
  })

  it('does not carry a custom rate into another room or terrain seed', () => {
    const pause = createDayPause()
    const orbitDay = effectiveDayLength()
    params.set(lengthId, 283)
    pause.set(true)
    room.actualRoomName = 'world#2'
    pause.set(false)
    expect(effectiveDayLength()).toBe(orbitDay)

    params.set(lengthId, 283)
    pause.set(true)
    params.set(worldSeed.def.id, worldSeed.def.default + 1, 'remote')
    pause.set(false)
    expect(effectiveDayLength()).toBe(orbitDay)
  })
})
