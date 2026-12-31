/**
 * Bed breakup (issue 898, src/world/terrain/bedBreakup.ts).
 *
 * What must stay true for a player: with the setting's numbers at zero the ground is untouched;
 * the height offset never steps (a step would shimmer as the camera moves); no fault block is so
 * narrow or so wide that the faults read as a ruled grid; and a joint's darkness is a finite
 * share. Beds count upwards without a gap, and no parting runs open from end to end. No wide band
 * runs from one end of a cliff to the other either, and the Moon's cracks are not level. How
 * strong any of it looks is tuned on the registry and is not pinned here.
 *
 * And the switch has to reach the ground: three.js files a compiled program under the material's
 * key string, not its node graph. The first build of this left the switch out of that string, so
 * on and off drew the same shader and every before and after pair was the same picture twice.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { Fn, float, normalGeometry, positionWorld } from 'three/tsl'
import { params } from '../../shared/params'
import { terrainBedBreakup } from '../../shared/previewParams'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { BED_BREAK, BED_LOOKS, FAULT_CRACK, bandPhase, bandRun, bedJoint, bedLedgeHeight, bedMove, bedShift, bedState, bedWide, blockAt, cellHash, dipSlope, packBeds, partingOpen, rockBlocks, type BedBreakStyle } from '../../src/world/terrain/bedBreakup'
import { GEOLOGY_STYLES } from '../../src/world/terrain/cliffGeology'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { createTerrainMaterial, terrainCliffGeologyDetail } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const styleOf = (look: number): BedBreakStyle => {
  const rock = GEOLOGY_STYLES[look]
  return { slope: dipSlope(rock.dip), throwMetres: rock.throw, joints: rock.joints, seed: look * 7.31 + 1.7, block: rock.block }
}

describe('bed breakup (#898)', () => {
  // Keep the original fault geometry independent of Fire's current surface.
  // With no displacement the crack never opens, so the seam and width checks need a displaced bed.
  const fault: BedBreakStyle = { slope: dipSlope(4), throwMetres: 5, joints: 0.8, seed: 1.7, block: 40 }

  it('folds the beds under soil without cutting a bright line through the grass (#1686)', () => {
    // A fault can cross a bank squarely even though the cliff mask there is zero.
    // Its narrow cut once interrupted the raised ribs but had no dark rock to hide it.
    const bank = [-0.32, Math.sqrt(1 - 0.32 ** 2), 0] as const
    const cases = BED_LOOKS.near.map(look => ({ name: `look ${look}`, style: styleOf(look) }))
    cases.push({ name: 'original volcanic fault', style: fault })
    for (const { name, style } of cases) {
      let open = 0, buried = 0, steepest = 0, last = 0
      const step = 0.05
      for (let i = 0; i < 8000; i++) {
        const x = -770 + i * step
        const rock = bedMove(x, -342, style, 16, 0.12, bank)
        const soil = bedMove(x, -342, style, 16, 0.12, bank, 0)
        open = Math.max(open, rock.crack)
        buried = Math.max(buried, soil.crack)
        if (i) steepest = Math.max(steepest, Math.abs(soil.shift - last) / step)
        last = soil.shift
      }
      if (style.throwMetres === 0) expect(open, name).toBe(0)
      else expect(open, `${name} must cross a fault`).toBeGreaterThan(0)
      expect(buried).toBe(0)
      // A fold spreads the throw across half a block. Even two opposing throws
      // and the dip must stay within the slope of that broad ramp.
      const span = BED_BREAK.rampFold * (style.block ?? BED_BREAK.cell)
      expect(steepest).toBeLessThan(1.5 * 2 * style.throwMetres * (1 + BED_BREAK.tilt) / span + style.slope)
    }
  })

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
        let last = bedShift(-900 * dx, -900 * dz, style), worst = 0
        for (let d = -900 + step; d < 900; d += step) {
          const now = bedShift(d * dx, d * dz, style)
          // Math.max keeps a NaN, so a height that is not a number fails too.
          worst = Math.max(worst, Math.abs(now - last))
          last = now
        }
        expect(worst, `look ${look}`).toBeLessThanOrEqual(steepest * step)
      }
    }
  })

  // Beds once faded out for metres on both sides of a fault, which read as a bald smear down the cliff.
  it('cuts a fault as a crack a metre or two wide, with whole beds right up to it', () => {
    const B = BED_BREAK, style = fault, step = 0.05, widths: number[] = []
    let steepOutside = 0, torn = 0, n = 0, least = 1, most = 0
    for (let row = 0; row < 40; row++) {
      let run = 0, last = Number.NaN
      // Straight along the strike, so the distance walked is the distance across the crack.
      for (let d = -300; d < 300; d += step) {
        const x = d * B.strikeX - row * 47 * B.strikeZ, z = d * B.strikeZ + row * 47 * B.strikeX
        const { shift, crack } = bedMove(x, z, style, row * 2.3)
        least = Math.min(least, crack); most = Math.max(most, crack)
        if (crack > 0.01) { run += step; torn++ } else { if (run) widths.push(run); run = 0 }
        // Beds dragged steeper than this read as a zipper, so the crack's walls must have hidden them by then.
        const shown = 1 - Math.min(1, Math.max(0, (crack - FAULT_CRACK.bedsTo) / (FAULT_CRACK.bedsGone - FAULT_CRACK.bedsTo)))
        if (Number.isFinite(last)) steepOutside = Math.max(steepOutside, Math.abs(shift - last) / step * shown)
        last = shift; n++
      }
    }
    expect(least).toBeGreaterThanOrEqual(0)
    expect(most).toBeLessThanOrEqual(1)
    expect(widths.length).toBeGreaterThan(50)
    expect(Math.max(...widths)).toBeLessThan(2.6)
    expect(torn / n).toBeLessThan(0.05)
    expect(steepOutside).toBeLessThan(4)
  })

  // The width was once measured along the strike alone, and a hillside lying along the fault showed the crack as a dark
  // smear tens of metres across.
  it('never smears a crack, whichever way the ground faces', () => {
    const B = BED_BREAK, style = fault, step = 0.1
    let widest = 0, seen = 0
    for (const steep of [30, 45, 60, 75, 90]) for (let face = 0; face <= 90; face += 15) for (let row = 0; row < 8; row++) {
      const a = steep * Math.PI / 180, f = face * Math.PI / 180, along = Math.sin(a) * Math.cos(f), aside = Math.sin(a) * Math.sin(f)
      const n = [along * B.strikeX - aside * B.strikeZ, Math.cos(a), along * B.strikeZ + aside * B.strikeX] as const
      // Over the ground straight across the crack: the fault plane's own direction, laid into the ground.
      const out = n[0] * B.strikeX + n[2] * B.strikeZ + n[1] * B.lean, way = [B.strikeX - n[0] * out, B.lean - n[1] * out, B.strikeZ - n[2] * out], long = Math.hypot(...way)
      if (long < 0.05) continue
      let run = 0
      for (let d = 0; d < 120; d += step) {
        const go = d / long, { crack } = bedMove(row * 83 + way[0] * go, row * 57 + way[2] * go, style, 60 + way[1] * go, 0, n)
        if (crack > 0.3) { run += step; seen++ } else run = 0
        widest = Math.max(widest, run)
      }
    }
    expect(seen).toBeGreaterThan(0)
    expect(widest).toBeLessThan(4)
  })

  // On the Desert two neighbouring cracks once ran side by side from the foot of a mountain to its top, drawn alike.
  it('ends every crack within a cliff a hundred metres high', () => {
    const B = BED_BREAK, cracked = new Map<number, number>(), rows = 50
    for (const look of [0, 1, 2, 3, 6, 8]) {
      const style = styleOf(look), at = new Map<number, number>()
      for (let row = 0; row < rows; row++) {
        const y = row * 2, here = new Set<number>()
        for (let d = -200; d < 200; d += 0.4) {
          const x = d * B.strikeX, z = d * B.strikeZ
          if (bedMove(x, z, style, y).crack > 0.3) here.add(blockAt(x, z, style.seed, y).cell)
        }
        for (const cell of here) at.set(cell, (at.get(cell) ?? 0) + 1)
      }
      cracked.set(look, Math.max(0, ...at.values()))
    }
    expect(Math.max(...cracked.values())).toBeGreaterThan(0)
    expect(Math.max(...cracked.values())).toBeLessThan(rows)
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

  // The far view once drew its bands from even waves of height: the same bands, evenly spaced, right round a headland.
  it('ends every wide band along the face, and spaces the bands unevenly', () => {
    const seed = 9.01, strong = (b: number, d: number): boolean => Math.abs(bedWide(b, d * 0.8, d * 0.6, seed, 1.8).tone - 0.5) > 0.2
    const starts: number[] = []
    let bands = 0
    for (let b = -200; b < 200; b += 0.5) {
      let shown = 0
      for (let d = 0; d < 1200; d += 6) if (strong(b, d)) shown++
      expect(shown).toBeLessThan(200 * 0.75)
      if (shown) bands++
      if (strong(b, 300) && !strong(b - 0.5, 300)) starts.push(b)
    }
    expect(bands).toBeGreaterThan(100)
    const gaps = starts.slice(1).map((b, i) => b - starts[i])
    expect(gaps.length).toBeGreaterThan(5)
    expect(Math.max(...gaps)).toBeGreaterThan(Math.min(...gaps) * 2)
  })

  it('never steps in the wide ledges or the broken blocks, and keeps both finite', () => {
    const step = 0.02
    let lastNose = 0, lastBlock = 0
    for (let i = 0; i < 40000; i++) {
      const d = i * step - 400, x = d * 0.6, y = d * 0.5, z = d * 0.62
      const ledge = bedWide(y / 1.8, x, z, 9.01, 1.8), block = rockBlocks(x, y, z, 52.87, 14)
      for (const v of [ledge.tone, ledge.nose, block.tone, block.crack, block.nose]) expect(Number.isFinite(v)).toBe(true)
      expect(block.crack).toBeGreaterThanOrEqual(0)
      expect(block.crack).toBeLessThanOrEqual(1)
      if (i) {
        // One metre up per metre along is three times the steepest ledge or block drawn; a step would be far past it.
        expect(Math.abs(ledge.nose - lastNose)).toBeLessThan(step)
        expect(Math.abs(block.nose - lastBlock)).toBeLessThan(step)
      }
      lastNose = ledge.nose; lastBlock = block.nose
    }
  })

  it("ends each of Badlands' painted bands along the face, spaces them unevenly, and never steps", () => {
    const wave = (even: number, x: number, z: number): number => {
      const phase = bandPhase(even)
      return Math.max(0, Math.sin(phase) * 0.5 + 0.5 - (1 - bandRun(phase, x, z, 0)) * 0.85 - 0.15)
    }
    const crests: number[] = []
    let last = -Infinity, steepest = 0
    for (let even = 0; even < 160; even += 0.01) {
      const phase = bandPhase(even)
      expect(phase, 'a band folds back on itself').toBeGreaterThan(last)
      if (Math.floor(phase / (Math.PI * 2) - 0.25) > Math.floor(last / (Math.PI * 2) - 0.25)) crests.push(even)
      last = phase
      steepest = Math.max(steepest, Math.abs(wave(even + 0.01, 300, -700) - wave(even, 300, -700)))
    }
    expect(steepest).toBeLessThan(0.04)
    const gaps = crests.slice(2).map((c, i) => c - crests[i + 1])
    expect(Math.max(...gaps) / Math.min(...gaps)).toBeGreaterThan(1.5)
    for (const even of crests.slice(1)) {
      let most = 0, least = 1
      for (let s = 0; s < 400; s += 2) {
        const run = bandRun(bandPhase(even), s * 0.8, -s * 0.6, 0)
        most = Math.max(most, run); least = Math.min(least, run)
      }
      expect(least, 'a band that never ends').toBeLessThan(0.05)
      expect(most, 'a band that never shows').toBeGreaterThan(0.5)
    }
  })

  it('draws no level line on the Moon: no height is cracked all the way along', () => {
    for (let y = 0; y < 60; y += 0.1) {
      let cracked = 0
      for (let d = 0; d < 150; d += 0.5) if (rockBlocks(d * 0.8, y, d * 0.6, 52.87, 14).crack > 0.3) cracked++
      expect(cracked).toBeLessThan(300 * 0.4)
    }
  })

  it('meets an open parting with the same tangent on both sides', () => {
    // Matching heights alone still let alternating pixel pairs light the sandstone lip.
    const step = 1e-5
    let open = 0
    for (let b = -20; b <= 20; b++) {
      if (partingOpen(b, 52, -77, 1.7, 1) < 0.9) continue
      open++
      for (const filled of [false, true]) {
        const h = (at: number) => bedLedgeHeight(at, 52, -77, 1.7, 2.6, 0.08, 1, 1, 0, false, filled)
        const left = (h(b) - h(b - step)) / step
        const right = (h(b + step) - h(b)) / step
        expect(Math.abs(left - right)).toBeLessThan(0.001)
      }
    }
    expect(open).toBeGreaterThan(0)
  })

  // Close-up Fire banks once showed 1-pixel dotted lines along healed partings because ledge relief multiplied a
  // non-zero healed plateau by discontinuous per-bed rib exposure, per-bed pixel fades, and massive-bed joint steps.
  it('never steps ledge relief across bed boundaries, soil, pixel fades, or massive-bed joints', () => {
    const bedWidth = 1.8, seed = 1.7, db = 0.002
    // Bound for smooth ledge variation across db=0.002 beds; a boundary step jump was > 0.025 m (> 20x higher).
    const maxStep = 0.004
    for (const [cliff, foot, jointRaw] of [
      [0, 0.01, 0],            // Fire bank under the soil
      [0.95, 0.015, 0],        // blend into exposed rock
      [1, 0.02, 0.9],          // vertical joints crossing massive and thin beds
      [1, 0.35, 0.8],          // medium range where thin beds fade first
      [1, 0.75, 0],            // pixel fade crossover
    ] as const) {
      for (const glass of [false, true]) for (const [x, z] of [[200, -305], [-140, 220], [52, -77]] as const) {
        let last = bedLedgeHeight(0, x, z, seed, bedWidth, foot, cliff, 1, jointRaw, glass)
        let worst = 0
        for (let b = db; b <= 30; b += db) {
          const now = bedLedgeHeight(b, x, z, seed, bedWidth, foot, cliff, 1, jointRaw, glass)
          expect(Number.isFinite(now)).toBe(true)
          worst = Math.max(worst, Math.abs(now - last))
          last = now
        }
        expect(worst, `cliff=${cliff} foot=${foot} joint=${jointRaw} glass=${glass} at (${x},${z})`).toBeLessThan(maxStep)
      }
    }
  })
})

describe('the bed breakup switch reaches the drawn ground (#898)', () => {
  const detail = terrainCliffGeologyDetail.value
  afterEach(() => {
    params.set(terrainBedBreakup.def.id, terrainBedBreakup.def.default)
    params.set(terrainCliffGeologyDetail.def.id, detail)
  })
  // 2 is every world, signed off or not.
  const turn = (on: number): void => { params.set(terrainBedBreakup.def.id, on) }

  // Fire; then an Alpine ascent world, whose surface once shared the switch's bit and so came back unchanged.
  for (const [name, look, ascent, relief] of [['Fire', 0, false, 0], ['an Alpine ascent', 2, true, 1], ['the Moon', 7, false, 0]] as const) {
    it(`files the ground of ${name} under another program key, with other nodes, when switched on`, () => {
      turn(0)
      const ground = createTerrainMaterial()
      try {
        ground.setLook(look, look === 0, false, look === 2 ? 95 : 1e6, false, ascent, relief)
        const material = ground.material
        const offKey = material.customProgramCacheKey(), offColour = material.colorNode, offNormal = material.normalNode
        turn(2)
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

  // Building the ground's shader mid-drive froze phones for over a second (#408).
  it('sheds the broken beds on a level drop without building the ground again, and leaves them out of the next world', () => {
    const saved = params.snapshot('all')
    const level = (n: 3 | 4): void => {
      params.set(qualityLevel.def.id, n)
      for (const [id, value] of Object.entries(presetFor(n, 'mobile'))) if (params.get(id)) params.set(id, value)
    }
    params.set(qualityProfile.def.id, 1)
    level(4)
    const ground = createTerrainMaterial(), key = (): string => ground.material.customProgramCacheKey()
    /** The key with the beds switched by hand: another one from now shows which way the ground is built now. */
    const other = (on: number): string => { const was = terrainBedBreakup.value; turn(on); try { return key() } finally { turn(was) } }
    try {
      ground.setLook(1, false, false, 1e6)
      const broken = key()
      expect(other(0), 'Cinematic breaks the beds').not.toBe(broken)
      const { version, colorNode, normalNode } = ground.material
      for (const n of [3, 4, 3] as const) {
        level(n)
        expect([key(), ground.material.version, ground.material.colorNode === colorNode, ground.material.normalNode === normalNode]).toEqual([broken, version, true, true])
      }
      ground.setLook(3, false, false, 1e6)
      const whole = key()
      expect(other(1), 'the next world is built without them').not.toBe(whole)
    } finally { ground.dispose(); params.applySnapshot(saved) }
  })

  it('leaves Mars, which has its own strata, alone', () => {
    turn(0)
    const ground = createTerrainMaterial()
    try {
      ground.setLook(LOOK_MARS, false, false, 1e6)
      const offKey = ground.material.customProgramCacheKey(), offColour = ground.material.colorNode
      turn(2)
      expect(ground.material.customProgramCacheKey()).toBe(offKey)
      expect(ground.material.colorNode).toBe(offColour)
    } finally { ground.dispose() }
  })

  // Caves and springs keep one program from world to world, so a setting only some worlds have must not reach them.
  it("leaves the caves' and springs' rock alone, which borrow the ground's colour", () => {
    const geo = new T.PlaneGeometry(4, 4, 2, 2), shaders: string[] = []
    for (const on of [0, 2]) {
      turn(on)
      const ground = createTerrainMaterial(), rock = new T.MeshStandardNodeMaterial()
      try {
        ground.setLook(0, true, false, 1e6)
        const steep = normalGeometry.y, always = float(1).greaterThan(0)
        rock.colorNode = Fn(() => {
          const pair = ground.groundColourPair(positionWorld, steep, float(0), float(0), always, always)
          return ground.groundColour(positionWorld, steep, float(0)).add(pair.rockBase).add(pair.groundCol)
        })()
        shaders.push(buildStages(new T.Mesh(geo, rock), T.WGSLNodeBuilder).fragment)
      } finally { rock.dispose(); ground.dispose() }
    }
    geo.dispose()
    expect(shaders[1] === shaders[0]).toBe(true)
  })

  // Tier 0 is a phone at Medium, which draws no near beds. A world ships broken only at the sizes it was signed off at.
  it('breaks the beds of the signed-off worlds and leaves every other as it was', () => {
    for (const [tier, looks] of [[0, BED_LOOKS.phone], [1, BED_LOOKS.near]] as const) {
      params.set(terrainCliffGeologyDetail.def.id, tier)
      const ground = createTerrainMaterial()
      try {
        for (let look = 0; look < GEOLOGY_STYLES.length; look++) {
          turn(0)
          ground.setLook(look, false, false, 1e6)
          const key = ground.material.customProgramCacheKey()
          turn(1)
          expect(ground.material.customProgramCacheKey() !== key, `look ${look} at tier ${tier}`).toBe(looks.includes(look))
        }
      } finally { ground.dispose() }
    }
  })

  for (const [name, look] of [['Fire', 0], ['the Moon', 7], ['Badlands', 6]] as const) for (const tier of [0, 1, 2]) {
    it(`compiles the ground of ${name} to a different, valid shader at geology tier ${tier}`, () => {
      turn(0)
      params.set(terrainCliffGeologyDetail.def.id, tier)
      const ground = createTerrainMaterial(), geo = new T.PlaneGeometry(4, 4, 2, 2)
      try {
        ground.setLook(look, look === 0, false, 1e6)
        ground.setRoads([], 2048, [{ x: 0, z: 0 }])
        const n = geo.getAttribute('position').count
        geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
        geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
        const mesh = new T.Mesh(geo, ground.material)
        const off = buildStages(mesh, T.WGSLNodeBuilder)
        turn(2)
        const on = buildStages(mesh, T.WGSLNodeBuilder)
        expect(on.fragment).not.toBe(off.fragment)
        expect(shaderScopeErrors(on.vertex, on.fragment, 'wgsl')).toEqual([])
      } finally { geo.dispose(); ground.dispose() }
    })
  }

  // The bug this catches: glass mirrors its relief, and lumps read in half precision step wider than a pixel up close, so
  // Fire's slopes shone with rows of white dots. Other worlds keep the cheaper noise for the same lumps.
  it('reads the lumps of the glass worlds in full precision where the device draws in half', () => {
    const ground = createTerrainMaterial(), geo = new T.PlaneGeometry(4, 4, 2, 2)
    try {
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
      for (const [look, glass] of [[0, true], [5, true], [3, false]] as const) {
        ground.setLook(look, look === 0, false, 1e6)
        const { vertex, fragment } = buildStages(new T.Mesh(geo, ground.material), T.WGSLNodeBuilder, [], ['shader-f16'])
        expect(fragment.includes('fn simplex3F32'), `look ${look}`).toBe(glass)
        expect(shaderScopeErrors(vertex, fragment, 'wgsl'), `look ${look}`).toEqual([])
      }
    } finally { geo.dispose(); ground.dispose() }
  })
})
