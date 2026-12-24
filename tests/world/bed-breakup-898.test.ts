/**
 * Bed breakup (issue 898, src/world/terrain/bedBreakup.ts).
 *
 * What must stay true for a player: with the setting's numbers at zero the ground is untouched;
 * the height offset never steps (a step would shimmer as the camera moves); no fault block is so
 * narrow or so wide that the faults read as a ruled grid; and a joint's darkness is a finite
 * share. Beds count upwards without a gap, and no parting runs open from end to end. How strong
 * any of it looks is tuned on the registry and is not pinned here.
 *
 * And the switch has to reach the ground: three.js files a compiled program under the material's
 * key string, not its node graph. The first build of this left the switch out of that string, so
 * on and off drew the same shader and every before and after pair was the same picture twice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainBedBreakup } from '../../shared/previewParams'
import { BED_BREAK, bedJoint, bedShift, bedState, blockAt, cellHash, dipSlope, packBeds, partingOpen, type BedBreakStyle } from '../../src/world/terrain/bedBreakup'
import { GEOLOGY_STYLES } from '../../src/world/terrain/cliffGeology'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { createTerrainMaterial, terrainCliffGeologyDetail } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const styleOf = (look: number): BedBreakStyle => {
  const rock = GEOLOGY_STYLES[look]
  return { slope: dipSlope(rock.dip), throwMetres: rock.throw, joints: rock.joints, seed: look * 7.31 + 1.7, block: rock.block }
}

describe('bed breakup (#898)', () => {
  it('moves nothing when its numbers are zero', () => {
    const off: BedBreakStyle = { slope: 0, throwMetres: 0, joints: 0, seed: 3 }
    for (let i = 0; i < 200; i++) {
      const x = i * 37.3 - 3000, z = i * -19.1 + 800
      // Math.abs: a negative number times zero is -0, which toBe tells apart from 0. The ground cannot.
      expect(Math.abs(bedShift(x, z, off))).toBe(0)
      expect(Math.abs(bedJoint(x, i * 0.7, z, off))).toBe(0)
    }
  })

  it('never steps: the offset is continuous across every fault, on every planet', () => {
    const step = 0.05
    for (let look = 0; look < GEOLOGY_STYLES.length; look++) {
      const style = styleOf(look)
      // The steepest a sharp fault's ramp can be, metres of offset per metre of ground.
      const steepest = 1.5 * 2 * style.throwMetres * (1 + BED_BREAK.tilt) / (BED_BREAK.rampSharp * GEOLOGY_STYLES[look].block) + style.slope + 1
      for (const [dx, dz] of [[1, 0], [0, 1], [0.6, 0.8]] as const) {
        let last = bedShift(-900 * dx, -900 * dz, style)
        for (let d = -900 + step; d < 900; d += step) {
          const now = bedShift(d * dx, d * dz, style)
          expect(Number.isFinite(now)).toBe(true)
          expect(Math.abs(now - last)).toBeLessThanOrEqual(steepest * step)
          last = now
        }
      }
    }
  })

  it('cuts blocks of uneven width, none narrower than 0.6 of a cell or wider than 1.4', () => {
    const B = BED_BREAK, seed = 9.01
    const widths: number[] = []
    let lastFault = Number.NaN, wasPast = false, lastCell = Number.NaN
    // Walk straight along the strike, so the distance walked is the distance across the blocks.
    for (let d = -2000; d < 2000; d += 0.05) {
      const k = blockAt(d * B.strikeX, d * B.strikeZ, seed)
      if (k.cell !== lastCell) { lastCell = k.cell; wasPast = false }
      const past = k.into >= k.fault
      if (past && !wasPast) {
        if (Number.isFinite(lastFault)) widths.push(d - lastFault)
        lastFault = d
      }
      wasPast = past
    }
    expect(widths.length).toBeGreaterThan(60)
    for (const w of widths) {
      expect(w).toBeGreaterThanOrEqual(B.cell * 0.6 - 0.1)
      expect(w).toBeLessThanOrEqual(B.cell * 1.4 + 0.1)
    }
    // Uneven: the widths are not all alike.
    expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(B.cell * 0.3)
  })

  it('keeps joint darkness a finite share, and leaves some blocks without a second joint', () => {
    const style = styleOf(0)
    let withSecond = 0, cells = 0
    for (let c = 0; c < 400; c++) {
      const x = c * 13.7 - 2700, z = c * 5.3
      const j = bedJoint(x, c * 0.31, z, style, 0.2)
      expect(j).toBeGreaterThanOrEqual(0)
      expect(j).toBeLessThanOrEqual(1)
    }
    for (let cell = -200; cell < 200; cell++) {
      cells++
      if (cellHash(cell, style.seed) > BED_BREAK.secondFrom) withSecond++
    }
    expect(withSecond).toBeGreaterThan(cells * 0.1)
    expect(withSecond).toBeLessThan(cells * 0.9)
  })

  it('counts beds upwards without a gap, a thick one and then thin ones', () => {
    for (const [x, z] of [[0, 0], [-310, 640], [905, -120]] as const) {
      const seen = new Set<number>()
      let last = packBeds(-30, x, z, 9.01)
      for (let b = -30; b < 30; b += 0.005) {
        const now = packBeds(b, x, z, 9.01)
        expect(now).toBeGreaterThanOrEqual(last)
        seen.add(Math.floor(now))
        last = now
      }
      const ids = [...seen].sort((a, b) => a - b)
      expect(ids).toEqual(ids.map((_, i) => ids[0] + i))
      const beds = ids.map((id) => bedState(id + 0.5, x, z, 9.01))
      const thick = beds.filter((b) => b.massive).map((b) => b.thick), thin = beds.filter((b) => !b.massive).map((b) => b.thick)
      expect(Math.min(...thick)).toBeGreaterThan(Math.max(...thin))
    }
  })

  it('leaves no parting open from end to end, nor healed throughout', () => {
    for (let line = -20; line < 20; line++) {
      let open = 0, healed = 0
      for (let d = 0; d < 2000; d += 0.5) {
        const w = partingOpen(line, d, d * 0.7, 1)
        if (w > 0.9) open++
        else if (w < 0.1) healed++
      }
      expect(open).toBeGreaterThan(0)
      expect(healed).toBeGreaterThan(0)
    }
  })
})

describe('the bed breakup switch reaches the drawn ground (#898)', () => {
  const detail = terrainCliffGeologyDetail.value
  afterEach(() => {
    params.set(terrainBedBreakup.def.id, terrainBedBreakup.def.default)
    params.set(terrainCliffGeologyDetail.def.id, detail)
  })
  const turn = (on: number): void => { params.set(terrainBedBreakup.def.id, on) }

  // Fire; then an Alpine ascent world, whose surface once shared the switch's bit and so came back unchanged.
  for (const [name, look, ascent, relief] of [['Fire', 0, false, 0], ['an Alpine ascent', 2, true, 1]] as const) {
    it(`files the ground of ${name} under another program key, with other nodes, when switched on`, () => {
      turn(0)
      const ground = createTerrainMaterial()
      try {
        ground.setLook(look, look === 0, false, look === 2 ? 95 : 1e6, false, ascent, relief)
        const material = ground.material
        const offKey = material.customProgramCacheKey(), offColour = material.colorNode, offNormal = material.normalNode
        turn(1)
        expect(material.customProgramCacheKey()).not.toBe(offKey)
        expect(material.colorNode).not.toBe(offColour)
        expect(material.normalNode).not.toBe(offNormal)
        // Off again is the ground as it was, exactly.
        turn(0)
        expect(material.customProgramCacheKey()).toBe(offKey)
        expect(material.colorNode).toBe(offColour)
        expect(material.normalNode).toBe(offNormal)
      } finally { ground.dispose() }
    })
  }

  it('leaves Mars, which has its own strata, alone', () => {
    turn(0)
    const ground = createTerrainMaterial()
    try {
      ground.setLook(LOOK_MARS, false, false, 1e6)
      const offKey = ground.material.customProgramCacheKey(), offColour = ground.material.colorNode
      turn(1)
      expect(ground.material.customProgramCacheKey()).toBe(offKey)
      expect(ground.material.colorNode).toBe(offColour)
    } finally { ground.dispose() }
  })

  it('compiles to a different, valid shader at the beds-only and the full geology tier', () => {
    for (const tier of [1, 2]) {
      turn(0)
      params.set(terrainCliffGeologyDetail.def.id, tier)
      const ground = createTerrainMaterial(), geo = new T.PlaneGeometry(4, 4, 2, 2)
      try {
        ground.setLook(0, true, false, 1e6)
        ground.setRoads([], 2048, [{ x: 0, z: 0 }])
        const n = geo.getAttribute('position').count
        geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
        geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
        const mesh = new T.Mesh(geo, ground.material)
        const off = buildStages(mesh, T.WGSLNodeBuilder)
        turn(1)
        const on = buildStages(mesh, T.WGSLNodeBuilder)
        expect(on.fragment).not.toBe(off.fragment)
        expect(shaderScopeErrors(on.vertex, on.fragment, 'wgsl')).toEqual([])
      } finally { geo.dispose(); ground.dispose() }
    }
  })
})
