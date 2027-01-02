/**
 * The hovercraft pilot under water (issue 455), what must stay true:
 *
 *  - A bot cruising under never runs into the bed: it holds its depth only where there is
 *    water for it, and climbs for a reef before it arrives.
 *  - Told to dive it goes under where the water is deep and stays under; told to breach it
 *    drives up through the surface at full thrust; in the air it lets go of the dive planes.
 *  - The pilot alone toggles the craft's submarine latch.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { hoverSubMode } from '../../../shared/previewParams'
import { params } from '../../../shared/params'
import type { InputState } from '../../../src/core/Input'
import { createHovercraftPilot, hovercraftPilotTuning as tune, subCruiseDepth } from '../../../src/bots/pilot/hovercraft'
import type { DriveGoal } from '../../../src/bots/pilot/types'
import type { Vehicle } from '../../../src/vehicles/Vehicle'
import type { Terrain } from '../../../src/world/Terrain'

afterEach(() => params.set(hoverSubMode.def.id, hoverSubMode.def.default))

const SEA = 20
/** A sea whose bed is `bed(x, z)` metres under the surface. */
function world(bed: (x: number, z: number) => number, sub: boolean) {
  const input = { x: 0, y: 0, z: 0, w: 0, brakes: false, fire: false, special: sub } as unknown as InputState
  const vehicle = {
    wingsOpen: sub, botDriven: true, isLocal: false, wheelsGrounded: 0, mass: 900, worldGravityY: -9.81, canEnterSub: true, input,
    body: { angvel: () => ({ x: 0, y: 0, z: 0 }) },
  } as unknown as Vehicle
  const terrain = {
    heightAt: (x: number, z: number) => SEA - bed(x, z), liquidKindAt: () => 'water', liquidHeightAt: () => SEA,
    normalAt: (_x: number, _z: number, out: { set(x: number, y: number, z: number): unknown }) => { out.set(0, 1, 0); return out },
  } as unknown as Terrain
  const pilot = createHovercraftPilot(vehicle, terrain)
  /** One step with the craft `depth` metres under the surface, heading along -z at `speed`, climbing at `vy`. */
  const drive = (goal: Partial<DriveGoal>, depth: number, speed = 10, vy = 0) => {
    const out = { x: 0, y: 0, z: 0, w: 0, brakes: false, fire: false, special: false } as unknown as InputState
    pilot.drive({ x: 0, z: -400, speed: 14, ...goal, pose: { pos: { x: 0, y: SEA - depth, z: 0 }, linvel: { x: 0, y: vy, z: -speed }, rot: { x: 0, y: 0, z: 0, w: 1 } } }, out, 1 / 60)
    return out
  }
  return { vehicle, input, drive }
}

describe('the depth a bot cruises at', () => {
  it('is the depth wanted where the water is deep', () => {
    expect(subCruiseDepth(3, 30)).toBe(3)
    expect(subCruiseDepth(4.5, 12)).toBe(4.5)
  })

  it('is never nearer the bed than its clearance, and never shallower than the hull needs', () => {
    for (let bottom = 0; bottom < 40; bottom += 0.25) for (const wanted of [1, 3, 4.5, 9]) {
      const depth = subCruiseDepth(wanted, bottom)
      expect(depth).toBeLessThanOrEqual(wanted)
      // Either it keeps its clearance, or the water is too shallow for that and it rides as high as it can.
      if (bottom >= tune.subShallowest + tune.seabedClearance) expect(bottom - depth, `bed ${bottom}, wanted ${wanted}`).toBeGreaterThanOrEqual(tune.seabedClearance - 1e-9)
      else expect(depth).toBeLessThanOrEqual(tune.subShallowest)
      expect(depth).toBeGreaterThanOrEqual(0)
    }
    expect(subCruiseDepth(4.5, 5)).toBe(2.5)
    expect(subCruiseDepth(4.5, -Infinity)).toBe(0)
    expect(subCruiseDepth(4.5, Number.NaN)).toBe(0)
  })
})

describe('a bot under water', () => {
  it('stays on top in deep water and surfaces for a new rider', () => {
    params.set(hoverSubMode.def.id, 1)
    const surface = world(() => 30, false)
    expect(surface.drive({ tow: true }, 0).special).toBe(false)
    expect(world(() => 30, true).drive({ tow: true }, 4).z).toBeGreaterThan(0)
  })

  it('climbs for a reef ahead before it arrives', () => {
    params.set(hoverSubMode.def.id, 1)
    // Deep here, a reef 5 m under the surface starting 6 m ahead: at 10 m/s that is inside its look ahead.
    const reef = world((_x, z) => z < -6 ? 5 : 30, true)
    const open = world(() => 30, true)
    const depth = 4.4
    expect(open.drive({ subMode: 'dive', subDepth: 4.5 }, depth).z).toBeLessThan(0.2)
    // Over the reef it may only be 2.5 m down: it rises.
    expect(reef.drive({ subMode: 'dive', subDepth: 4.5 }, depth).z).toBeGreaterThan(0.5)
  })

  it('told to dive, goes under in deep water and not in shallow, and stays under', () => {
    params.set(hoverSubMode.def.id, 1)
    const deep = world(() => 30, false), shallow = world(() => 4, false)
    expect(deep.drive({ subMode: 'dive' }, 0).special).toBe(true)
    expect(shallow.drive({ subMode: 'dive' }, 0).special).toBe(false)
    // Under, with the hint: it holds its latch whatever its own rules about goals say.
    const under = world(() => 30, true)
    for (let i = 0; i < 5; i++) expect(under.drive({ subMode: 'dive', subDepth: 4.5 }, 4.5).special).toBe(true)
  })

  it('told to breach, drives up at full thrust; in the air it lets go of the planes', () => {
    params.set(hoverSubMode.def.id, 1)
    const bot = world(() => 30, true)
    const up = bot.drive({ subMode: 'breach' }, 4, 20)
    expect(up.z).toBe(1); expect(up.y).toBe(1); expect(up.brakes).toBe(false); expect(up.special).toBe(true)
    // Two metres over the surface, still in submarine mode: the planes are level, the latch held.
    const air = bot.drive({ subMode: 'breach' }, -2, 20, 6)
    expect(air.z).toBe(0); expect(air.special).toBe(true)
    expect(bot.drive({ subMode: 'dive' }, -2, 20, -6).z).toBe(0)
  })

  it('surfaces by itself when the water under a pod turns shallow', () => {
    params.set(hoverSubMode.def.id, 1)
    const bot = world(() => 3, true)
    const out = bot.drive({ subMode: 'dive', subDepth: 4.5 }, 2.5)
    expect(out.z).toBeGreaterThan(0)
  })

  it('does nothing with the submarine mode off', () => {
    params.set(hoverSubMode.def.id, 0)
    const bot = world(() => 30, false)
    const out = bot.drive({ subMode: 'dive' }, 0)
    expect(out.special).toBe(false); expect(out.z).toBe(0)
  })
})
