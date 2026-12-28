/**
 * When the open leads are planned (#1019). Bug caught: moving the sea level on the Glacial world planned the
 * leads, the ice and the shelf again on every physics step of the 1.5 second glide, about 90 times, which
 * stopped the game for everyone in the room.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { seaLeadWidth } from '../../shared/seaLeadParams'
import type { ArchSite } from '../../src/world/arch/contract'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { seaLeadEdgeFromSlots, updateSeaLeadSlots } from '../../src/world/terrain/seaIce'
import { generateTerrain, type GenerateOptions } from '../../src/world/terrain/generate'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { iceTopGrid, leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const SEED = 373048
let now = 0
beforeEach(() => { now = 0; setSeaClock(() => now); applyPlanet('ice', SEED); snapSeaLevel() })
afterEach(() => { applyPlanet('volcanic', 1); setSeaClock(); snapSeaLevel() })

describe('the leads while the sea moves', () => {
  it('are planned once a move, after it, and carried with the sea until then', () => {
    const data = sharedTerrain(SEED, currentTerrainSettings()), keeper = new LeadKeeper()
    expect(keeper.sync(data, 1, true)).toBe(true)
    expect(keeper.plan.count).toBeGreaterThan(0)
    expect(keeper.sync(data, 1, true)).toBe(false)
    const first = keeper.plan, from = seaLevel(), to = from + 3
    params.set(worldLavaAltitude.def.id, to)
    let plans = 0, moved = 0
    for (let k = 1; k <= Math.ceil(GLIDE_SECONDS * 60) + 6; k++) {
      now = k / 60
      if (keeper.sync(data, 1, true)) plans++
      // The ice stands at the sea's level at every step, whichever plan it is from.
      expect(keeper.plan.sea + keeper.lift).toBeCloseTo(seaLevel(), 9)
      if (keeper.plan === first && keeper.lift > 0.1 && keeper.lift < 2.9) moved++
    }
    expect(moved).toBeGreaterThan(10)
    expect(plans).toBe(1)
    expect(seaSettled()).toBe(true)
    expect(keeper.plan.sea).toBe(to)
    expect(keeper.lift).toBe(0)
  })

  it('leave the same solid ice under a moved arch for a driver here and one arriving', () => {
    const site = (x: number, z: number): ArchSite => ({ pose: { p: [x, 12, z], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false })
    const made = { ...sharedTerrain(SEED, currentTerrainSettings()), worldArch: site(0, 0) }
    const here = new LeadKeeper(), arriving = new LeadKeeper()
    here.sync({ ...made, made }, 1, true)
    const [x, z] = here.plan.caps
    expect(leadEdgeAt(here.plan, x, z)).toBeLessThan(0)
    // The terrain reuses the unshaped ground and writes the new site onto it.
    made.worldArch = site(x, z)
    const next = { ...made, made }
    here.sync(next, 2, true)
    arriving.sync(next, 2, true)
    expect(leadEdgeAt(here.plan, x, z)).toBeGreaterThan(0)
    expect(here.plan.caps).toEqual(arriving.plan.caps)
    expect(Buffer.from(here.tops!.buffer).equals(Buffer.from(arriving.tops!.buffer))).toBe(true)
  })

  it('are planned at once for a new world or a new shape', () => {
    const data = sharedTerrain(SEED, currentTerrainSettings()), keeper = new LeadKeeper()
    keeper.sync(data, 1, true)
    expect(keeper.sync(data, 2, true)).toBe(true)
    params.set(seaLeadWidth.def.id, seaLeadWidth.value + 4)
    expect(keeper.sync(data, 2, true)).toBe(true)
    expect(keeper.sync(data, 2, true)).toBe(false)
  })

  it('leave a finite level behind on a world whose sea is not frozen: the ice shader compares heights with it', () => {
    const data = sharedTerrain(SEED, currentTerrainSettings()), keeper = new LeadKeeper()
    keeper.sync(data, 1, true)
    expect(keeper.sync(data, 1, false)).toBe(true)
    expect(keeper.plan.count).toBe(0)
    expect(Number.isFinite(keeper.plan.sea)).toBe(true)
    expect(keeper.lift).toBe(0)
  })
})

describe('the leads while somebody shapes the world (#542)', () => {
  // Bug caught: every stroke of a brush, anywhere on Glacial, laid the leads out again from the shaped ground. They moved
  // under whoever stood on the ice, and the animals beside them with them.
  it('stay where the world as it was made has them, and only the ice over shaped ground is cut again', () => {
    const settings = currentTerrainSettings(), plain = sharedTerrain(SEED, settings), keeper = new LeadKeeper()
    keeper.sync(plain, 1, true)
    const { plan, tops } = keeper, cut = tops!, half = plain.size / 2
    let open = { x: 0, z: 0, edge: Infinity }, solid = { x: 0, z: 0, edge: -Infinity }
    for (let x = -half + 100; x < half - 100; x += 8) for (let z = -half + 100; z < half - 100; z += 8) {
      const edge = leadEdgeAt(plan, x, z)
      if (edge < open.edge) open = { x, z, edge }
      if (edge > solid.edge) solid = { x, z, edge }
    }
    const raised = (at: { x: number; z: number }) => generateTerrain(SEED, settings, { made: true, sculpt: [{ t: SCULPT.raise, x: at.x, z: at.z, r: 24, a: 9 }] } as unknown as GenerateOptions)
    expect(solid.edge, 'metres from the hill to the nearest lead').toBeGreaterThan(40)
    const far = raised(solid)
    expect(far.heights.some((h, i) => h !== plain.heights[i]), 'a hill to speak of').toBe(true)
    expect(keeper.sync(far, 2, true), 'a hill far from every lead').toBe(false)
    expect(keeper.plan).toBe(plan)
    expect(keeper.tops).toBe(tops)
    const near = raised(open)
    expect(keeper.sync(near, 3, true), 'a hill in a lead').toBe(true)
    expect(keeper.plan).toBe(plan)
    expect(keeper.tops).not.toBe(tops)
    expect(Buffer.from(keeper.tops!.buffer).equals(Buffer.from(iceTopGrid(near, plan).buffer)), 'the ice as a fresh cut has it').toBe(true)
    expect(keeper.sync(near, 3, true)).toBe(false)
    // Its last stroke taken back, a world is the one that was made, though a new copy of it.
    expect(keeper.sync(structuredClone(plain), 4, true)).toBe(true)
    expect(keeper.plan).toBe(plan)
    expect(Buffer.from(keeper.tops!.buffer).equals(Buffer.from(cut.buffer)), 'the ice as it was').toBe(true)
  })
})

describe('the first test the ice makes for a lead', () => {
  it('skips only ice that no lead reaches, over the whole tile and across its seam', () => {
    // Bug caught: a square of the tile wrongly marked empty draws solid ice over open water.
    const data = sharedTerrain(SEED, currentTerrainSettings()), keeper = new LeadKeeper()
    keeper.sync(data, 1, true)
    const { plan } = keeper, half = data.size / 2
    let near = 0
    for (let i = 0; i < 160; i++) for (let j = 0; j < 160; j++) {
      const x = -half - 40 + (i + 0.37) * (data.size + 80) / 160, z = -half - 40 + (j + 0.61) * (data.size + 80) / 160
      const edge = leadEdgeAt(plan, x, z)
      if (!(edge < 8)) continue
      updateSeaLeadSlots(plan.caps, plan.shapes, plan.shelf, data.size, x, z, plan.sea, plan)
      expect(seaLeadEdgeFromSlots(x, z)).toBeCloseTo(edge, 3)
      near++
    }
    expect(near).toBeGreaterThan(300)
  })
})
