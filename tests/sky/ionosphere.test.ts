/**
 * The aurora's shell round the planet (sky.ionosphereAurora, issue #345). What must stay true:
 * a ray's stretches lie inside the shell and never beyond the planet, a step gathers every
 * sheet it crosses, nothing is evaluated on a night without an aurora, and climbing through
 * the shell's lower edge does not pop.
 */
import { describe, expect, it } from 'vitest'
import {
  IONO_FLAT_STEP, IONO_HEM, IONO_HIGH_FROM, IONO_HIGH_GAIN, IONO_HIGH_TO, IONO_LAYER_LIMIT, IONO_MAX_LAYERS, IONO_ORBIT_LAYERS, IONO_SHOULDER, IONO_SWELL, IONO_WARP, createIonoState, ionoBoundaries, ionoInside, ionoLayers, ionoLevel, ionoMarch, ionoTone, ionoWarp,
  curvedMoments, ionoProfile, ionoShell, sheetMoments, sheetPulse, stepCurve, updateIonoState, type IonoState,
} from '../../src/world/sky/ionosphere'

const R = 770, BASE = 450, TOP = 830
const dirAt = (pitchDegrees: number, bearing = 0): [number, number, number] => {
  const p = pitchDegrees * Math.PI / 180
  return [Math.cos(p) * Math.cos(bearing), Math.sin(p), Math.cos(p) * Math.sin(bearing)]
}
const heightAt = (pitch: number, altitude: number, t: number) => {
  const mu = Math.sin(pitch * Math.PI / 180), rc = R + altitude
  return Math.sqrt(rc * rc + 2 * rc * mu * t + t * t) - R
}
const stateFor = (style = 0, layers = 8, gate = 1): IonoState =>
  updateIonoState(createIonoState(), style, gate, 1, layers, R, BASE, TOP, 0, -1, 0.37, 120, -340)

/** The stretches of a ray inside the shell, from the boundaries the march steps between. */
const stretches = (pitch: number, altitude: number, layers = 4) => {
  const list: { t0: number; t1: number; x0: number; x1: number; back: boolean; steps: number }[] = []
  const count = ionoBoundaries(Math.sin(pitch * Math.PI / 180), altitude, R, BASE, TOP, layers, (t, x, start, back) => {
    if (start) list.push({ t0: t, t1: t, x0: x, x1: x, back, steps: 0 })
    else { const last = list[list.length - 1]; expect(t).toBeGreaterThanOrEqual(last.t1); last.t1 = t; last.x1 = x; last.steps++; expect(back).toBe(last.back) }
    // Every boundary is where it says it is.
    expect((heightAt(pitch, altitude, t) - BASE) / (TOP - BASE)).toBeCloseTo(x, 5)
  })
  return { list, count }
}

describe('where a sky ray is inside the shell', () => {
  it('from the ground looking up: one stretch from the lower edge to the top, behind the clouds', () => {
    const { list, count } = stretches(90, 10)
    expect(list).toHaveLength(1)
    expect(count).toBe(5)
    expect(list[0].t0).toBeCloseTo(BASE - 10, 6)
    expect(list[0].t1).toBeCloseTo(TOP - 10, 6)
    expect(list[0].back).toBe(true)
    // The ground itself, and anything below level from it, has none.
    expect(stretches(-20, 10).count).toBe(0)
  })

  it('from inside the shell: up to the top, level out through the top, down to the lower edge', () => {
    const up = stretches(90, 620).list
    expect(up).toHaveLength(1)
    expect(up[0].t0).toBe(0)
    expect(up[0].t1).toBeCloseTo(TOP - 620, 6)
    const level = stretches(0, 620).list
    expect(level).toHaveLength(1)
    expect(level[0].t0).toBe(0)
    expect(level[0].x1).toBe(1)
    expect(level[0].back).toBe(false)
    const down = stretches(-90, 620).list
    expect(down).toHaveLength(1)
    expect(down[0].t0).toBe(0)
    expect(down[0].t1).toBeCloseTo(620 - BASE, 6)
    expect(down[0].x1).toBe(0)
    expect(down[0].back).toBe(false)
  })

  it('from inside the shell, past the planet\'s edge: the near stretch, the hollow, then the shell beyond', () => {
    // The lower edge's horizon is 28.6 degrees down from 620 m and the planet's 56.4.
    const { list } = stretches(-40, 620)
    expect(list).toHaveLength(2)
    expect([list[0].t0, list[0].x1, list[0].back]).toEqual([0, 0, false])
    expect(list[1].t0).toBeGreaterThan(list[0].t1)
    expect([list[1].x0, list[1].x1, list[1].back]).toEqual([0, 1, true])
  })

  it('from above: down onto the planet, through the edge of the shell, and past the top into space', () => {
    const down = stretches(-90, 1250).list
    expect(down).toHaveLength(1)
    expect(down[0].t0).toBeCloseTo(1250 - TOP, 6)
    expect(down[0].t1).toBeCloseTo(1250 - BASE, 6)
    expect(down[0].back).toBe(false)
    // From 1,250 m the top is 37.6 degrees down, the lower edge 52.8 and the planet 67.6.
    expect(stretches(-30, 1250).count).toBe(0)
    const limb = stretches(-45, 1250).list
    expect(limb).toHaveLength(1)
    expect([limb[0].x0, limb[0].x1]).toEqual([1, 1])
    expect(stretches(-60, 1250).list).toHaveLength(2)
    expect(stretches(-70, 1250).list).toHaveLength(1)
    expect(stretches(20, 1250).count).toBe(0)
  })

  it('never reaches beyond the planet, and never takes more steps than its layers allow', () => {
    for (const layers of [2, 4, IONO_MAX_LAYERS]) for (const altitude of [0.5, 10, 300, BASE, BASE + 0.01, 620, TOP, TOP + 0.01, 1250, 5000]) {
      for (let pitch = -90; pitch <= 90; pitch += 0.5) {
        const { list, count } = stretches(pitch, altitude, layers)
        const mu = Math.sin(pitch * Math.PI / 180), rc = R + altitude, impact = rc * Math.sqrt(1 - mu * mu)
        const ground = mu < 0 && impact < R ? -rc * mu - Math.sqrt(R * R - impact * impact) : Infinity
        expect(count).toBeLessThanOrEqual(2 * layers + 3)
        expect(list.length).toBeLessThanOrEqual(2)
        for (const stretch of list) {
          expect(stretch.t0).toBeGreaterThanOrEqual(0)
          expect(stretch.t1).toBeLessThanOrEqual(ground + 1e-6)
        }
      }
    }
  })

  it('puts its levels in order from the lower edge to the top, the hem first', () => {
    for (const layers of [2, 3, 4, IONO_MAX_LAYERS]) {
      expect(ionoLevel(0, layers)).toBe(0)
      expect(ionoLevel(1, layers)).toBe(IONO_HEM)
      expect(ionoLevel(layers, layers)).toBe(1)
      for (let k = 1; k <= layers; k++) expect(ionoLevel(k, layers)).toBeGreaterThan(ionoLevel(k - 1, layers))
    }
  })

  it('cuts the shell finer from above it, by one count for the whole sky, and never past the shader\'s loop', () => {
    for (const own of [4, 6, 8]) {
      for (const altitude of [0.5, 10, 620, TOP]) expect(ionoLayers(own, altitude, TOP)).toBe(own)
      expect(ionoLayers(own, TOP + 1, TOP)).toBe(own + 1)
      expect(ionoLayers(own, 1250, TOP)).toBe(Math.ceil(own * IONO_ORBIT_LAYERS))
      expect(ionoLayers(own, 40000, TOP)).toBeLessThanOrEqual(IONO_LAYER_LIMIT)
    }
    expect(ionoLayers(0, 1250, TOP)).toBe(0)
    // The camera's height reaches the march: a ray down from above takes more steps than its level's own.
    const above = updateIonoState(createIonoState(), 0, 1, 1, 6, R, BASE, TOP, 0, -1, 0.37, 120, -340, 1250)
    expect(above.layers).toBe(15)
    expect(ionoMarch(dirAt(-60), 1250, above).evaluations).toBe(32)
  })

  it('keeps the shell in order whatever the sliders say', () => {
    expect(ionoShell(900, 500)).toEqual({ base: 900, top: 910 })
    expect(ionoShell(Number.NaN, Number.NaN)).toEqual({ base: 450, top: 830 })
  })
})

describe('a step through the sheets', () => {
  /** The means of pulse(f), pulse(f) s and pulse(f) s squared over a step, by brute force. */
  const reference = (f0: number, f1: number, width: number) => {
    const n = 40000, sum = [0, 0, 0]
    for (let i = 0; i < n; i++) {
      const v = (i + 0.5) / n, f = f0 + (f1 - f0) * v, g = sheetPulse(f - Math.floor(f + 0.5), width)
      sum[0] += g; sum[1] += g * v; sum[2] += g * v * v
    }
    return sum.map(x => x / n)
  }

  it('gathers every sheet it crosses, in either direction, at any width', () => {
    const cases: [number, number, number][] = [
      [0.2, 0.9, 0.055], [0.9, 0.2, 0.055], [-3.3, 4.6, 0.045], [7.25, -2.5, 0.03], [0.48, 0.52, 0.055], [0.02, 0.03, 0.055],
      [1.4, 1.6, 0.5], [-0.3, 12.9, 0.5], [5, 5.004, 0.045], [2.9999, 3.0001 + IONO_FLAT_STEP, 0.03], [41.2, 41.9, 0.035],
    ]
    for (const [f0, f1, width] of cases) {
      const got = sheetMoments(f0, f1, width), want = reference(f0, f1, width)
      for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(want[i], 4)
    }
  })

  it('reads the sheet at the step\'s middle where the fold barely changes, without a jump', () => {
    const width = 0.045
    for (const f of [0, 0.01, 0.03, 0.5, 2.97]) {
      const flat = sheetMoments(f, f + IONO_FLAT_STEP * 0.99, width), exact = sheetMoments(f, f + IONO_FLAT_STEP * 1.01, width)
      for (let i = 0; i < 3; i++) expect(flat[i]).toBeCloseTo(exact[i], 2)
      expect(flat[0]).toBeCloseTo(sheetPulse(f - Math.round(f), width), 1)
    }
  })

  it('integrates one sheet along a curved fold exactly, through a turn inside the piece too', () => {
    // u0, slope, curve: across the sheet, a glancing turn at it, a turn inside it, along it, clear of it.
    const cases: [number, number, number][] = [
      [-0.2, 0.4, 0], [0.2, -0.4, 0], [-0.1, 0.5, -0.45], [0.1, -0.35, 0.4], [-0.03, 0.2, -0.2], [0.02, -0.004, 0.003],
      [0.012, 0, 0], [-0.3, 0.1, 0.05], [0.06, -0.3, 0.3], [-0.045, 0.09, 0], [0, 0.3, -0.3], [0.2, -0.45, 0.2],
    ]
    for (const width of [0.045, 0.065]) for (const [u0, b, c] of cases) {
      const got = curvedMoments(u0, b, c, width)
      const n = 40000, want = [0, 0, 0]
      for (let i = 0; i < n; i++) {
        const v = (i + 0.5) / n, g = sheetPulse(u0 + (b + c * v) * v, width)
        want[0] += g / n; want[1] += g * v / n; want[2] += g * v * v / n
      }
      for (let i = 0; i < 3; i++) expect(got[i]).toBeCloseTo(want[i], 4)
    }
    // A straight fold is the same either way.
    const straight = sheetMoments(2.8, 3.15, 0.045), curved = curvedMoments(-0.2, 0.35, 0, 0.045)
    for (let i = 0; i < 3; i++) expect(curved[i]).toBeCloseTo(straight[i], 6)
  })

  it('carries the light by height evenly far from a ray\'s lowest point and on its curve beside it', () => {
    expect(stepCurve(5000, 5100)).toBeCloseTo(1, 1)
    expect(stepCurve(0, 190)).toBe(0)
    expect(stepCurve(-190, 0)).toBe(2)
    expect(stepCurve(0, 0)).toBe(1)
  })
})

describe('the light a sky ray gathers', () => {
  const total = (dir: [number, number, number], altitude: number, s: IonoState) => {
    const l = ionoMarch(dir, altitude, s)
    return l.near[0] + l.near[1] + l.far[0] + l.far[1]
  }

  it('evaluates nothing with no aurora, no layers, or a ray that misses the shell', () => {
    expect(ionoMarch(dirAt(60), 10, stateFor(0, 8, 0)).evaluations).toBe(0)
    expect(total(dirAt(60), 10, stateFor(0, 8, 0))).toBe(0)
    expect(ionoMarch(dirAt(60), 10, stateFor(0, 0, 1)).evaluations).toBe(0)
    expect(ionoMarch(dirAt(20), 1250, stateFor()).evaluations).toBe(0)
    expect(ionoMarch(dirAt(-20), 10, stateFor()).evaluations).toBe(0)
    // From the ground a boundary a level; the most is a ray down through the shell, the hollow and the shell again.
    expect(ionoMarch(dirAt(60), 10, stateFor()).evaluations).toBe(9)
    expect(ionoMarch(dirAt(-60), 1250, stateFor()).evaluations).toBe(18)
  })

  it('is there from the ground, from inside looking every way, and from above round the planet\'s edge', () => {
    for (const style of [0, 1, 2, 3]) {
      const s = stateFor(style)
      // Over a sweep of bearings, so a gap between sheets in one direction does not decide it.
      const swept = (pitch: number, altitude: number, part: 'near' | 'far' | 'both' = 'both') => {
        let sum = 0
        for (let i = 0; i < 48; i++) {
          const l = ionoMarch(dirAt(pitch, i * Math.PI / 24), altitude, s)
          sum += (part !== 'far' ? l.near[0] + l.near[1] : 0) + (part !== 'near' ? l.far[0] + l.far[1] : 0)
        }
        return sum
      }
      expect(swept(35, 10)).toBeGreaterThan(0)
      expect(swept(80, 620)).toBeGreaterThan(0)
      expect(swept(0, 620)).toBeGreaterThan(0)
      expect(swept(-80, 620)).toBeGreaterThan(0)
      expect(swept(-45, 1250)).toBeGreaterThan(0)
      // Beyond the planet's edge from above: the shell in front of the hollow and the shell behind it.
      expect(swept(-60, 1250, 'near')).toBeGreaterThan(0)
      expect(swept(-60, 1250, 'far')).toBeGreaterThan(0)
      // Onto the planet: only what is in front of it.
      expect(swept(-80, 1250, 'far')).toBe(0)
      expect(swept(-80, 1250, 'near')).toBeGreaterThan(0)
    }
  })

  it('is finite everywhere, straight up and down and on the shell\'s own edges', () => {
    for (const style of [0, 1, 2, 3]) for (const layers of [2, 4, IONO_MAX_LAYERS]) {
      const s = stateFor(style, layers)
      for (const altitude of [0.5, BASE, 620, TOP, 1250, 40000]) for (let pitch = -90; pitch <= 90; pitch += 7.5) for (const bearing of [0, 1.3, 4]) {
        const l = ionoTone(ionoMarch(dirAt(pitch, bearing), altitude, s))
        for (const v of [...l.near, ...l.far]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(-1e-9) }
        expect(l.near[0] + l.near[1] + l.far[0] + l.far[1]).toBeLessThan(IONO_SHOULDER)
      }
    }
  })

  it('gathers the light of every sheet a ray crosses: none is lost between two samples', () => {
    // The ray's whole light by brute force over the same sheets (straight ones, no rays) at the
    // ray's true height all the way along, with the light by height drawn straight between the
    // levels and its swell along the sheets read at every point.
    const brute = (dir: [number, number, number], altitude: number, s: IonoState) => {
      const h = Math.hypot(dir[0], dir[2]), rc = R + altitude, fade = 1 / s.fadeInverse
      const high = (x: number) => { const v = Math.min(1, Math.max(0, (x - IONO_HIGH_FROM) / (IONO_HIGH_TO - IONO_HIGH_FROM))); return v * v * (3 - 2 * v) }
      const node = (x: number) => ionoProfile(x, fade) * (1 + (IONO_HIGH_GAIN - 1) * high(x))
      const weightAt = (x: number) => {
        for (let k = 1; k <= s.layers; k++) {
          const lo = ionoLevel(k - 1, s.layers), hi = ionoLevel(k, s.layers)
          if (x <= hi) return node(lo) + (node(hi) - node(lo)) * Math.max(0, x - lo) / (hi - lo)
        }
        return 0
      }
      let sum = 0, t0 = 0
      ionoBoundaries(dir[1], altitude, R, BASE, TOP, s.layers, (t1, _x, start) => {
        const n = start ? 0 : 6000, dt = (t1 - t0) / n
        for (let i = 0; i < n; i++) {
          const t = t0 + (i + 0.5) * dt
          const x = (Math.sqrt(rc * rc + 2 * rc * dir[1] * t + t * t) - R - BASE) / (TOP - BASE)
          const rho = R * Math.atan2(h * t, rc + dir[1] * t)
          const wx = s.origin[0] + dir[0] / h * rho, wz = s.origin[1] + dir[2] / h * rho
          const wave = ionoWarp(wx, wz, s.clock)
          const f1 = s.fold1[0] * wx + s.fold1[1] * wz + s.warp * (IONO_WARP[0] * wave[0] + IONO_WARP[1] * wave[2])
          const f2 = s.fold2[0] * wx + s.fold2[1] * wz + s.warp * (IONO_WARP[0] * wave[1] - IONO_WARP[1] * wave[2]) - s.clock * 0.0095
          const pulse = sheetPulse(f1 - Math.floor(f1 + 0.5), s.width) + s.second * sheetPulse(f2 - Math.floor(f2 + 0.5), s.width2) + s.diffuse
          sum += pulse * weightAt(x) * (1 - IONO_SWELL * (0.5 + 0.3 * wave[1] - 0.2 * wave[0])) * dt / (TOP - BASE)
        }
        t0 = t1
      })
      return sum * s.gain
    }
    for (const [layers, warp, within] of [[4, 0, 0.2], [8, 0, 0.06], [8, 1, 0.08]]) {
      const s = stateFor(0, layers)
      s.rays = 0; s.warp = warp
      for (const [pitch, altitude] of [[8, 10], [25, 10], [60, 10], [5, 620], [-20, 620], [-45, 1250], [-53, 1250], [-58, 1250]]) for (const bearing of [0.3, 2.1, 4.4]) {
        const dir = dirAt(pitch, bearing), want = brute(dir, altitude, s)
        expect(want).toBeGreaterThan(0)
        // A point sample a step would be out by the whole of a sheet here. What is left is the
        // curve of the ground under a long step, and of a curled sheet inside one.
        expect(Math.abs(total(dir, altitude, s) - want) / want).toBeLessThan(within)
      }
    }
  })

  it('is one light where a ray\'s single stretch becomes two at the edge of the hollow', () => {
    // From 1,250 m the shell's lower edge is 52.8 degrees down: a ray just above it grazes the
    // shell once, a ray just below dips into the hollow and comes back.
    const s = stateFor(0, 4)
    const edge = -Math.acos((R + BASE) / (R + 1250)) * 180 / Math.PI
    for (const bearing of [0.3, 2.1, 4.4]) {
      // A hundredth of a pixel apart: the light's own slope across the sky is not what is measured.
      const over = total(dirAt(edge + 0.0005, bearing), 1250, s), under = total(dirAt(edge - 0.0005, bearing), 1250, s)
      expect(over).toBeGreaterThan(0)
      expect(Math.abs(over - under) / over).toBeLessThan(0.01)
    }
  })

  it('does not pop as the camera climbs through the shell\'s lower edge or its top', () => {
    const s = stateFor(2)
    for (const pitch of [-30, 0, 20, 70]) for (const bearing of [0.2, 1.9, 3.7]) for (const edge of [BASE, TOP]) {
      const dir = dirAt(pitch, bearing)
      const under = total(dir, edge - 0.25, s), over = total(dir, edge + 0.25, s)
      const scale = Math.max(total(dir, edge - 30, s), total(dir, edge + 30, s), under, over, 1e-6)
      expect(Math.abs(over - under) / scale).toBeLessThan(0.05)
    }
  })

  it('counts the camera as inside only within the shell', () => {
    const s = stateFor()
    expect(ionoInside(10, s)).toBe(0)
    expect(ionoInside(1250, s)).toBe(0)
    expect(ionoInside(BASE + 0.04 * (TOP - BASE), s)).toBeCloseTo(1, 6)
    expect(ionoInside(620, s)).toBeGreaterThan(0)
    expect(ionoInside(620, s)).toBeLessThan(1)
  })
})
