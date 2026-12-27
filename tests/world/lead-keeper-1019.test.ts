/**
 * When the open leads are planned (#1019). Bug caught: moving the sea level on the Glacial world planned the
 * leads, the ice and the shelf again on every physics step of the 1.5 second glide, about 90 times, which
 * stopped the game for everyone in the room.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { seaLeadWidth } from '../../shared/seaLeadParams'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { seaLeadEdgeFromSlots, updateSeaLeadSlots } from '../../src/world/terrain/seaIce'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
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
