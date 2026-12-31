/**
 * #631: one atmosphere for land and every kind of water. A failure here means land and water at the
 * same distance and height no longer take the same air, or land's Balanced horizon changed.
 */
import { describe, expect, it } from 'vitest'
import { MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import { Fn, positionWorld, uniform, vec3 } from 'three/tsl'
import { applyChannelDefaults } from '../../shared/params'
import { AIR_UNDO_MIN_TRANSMIT, airTo, airUndo, applyAir, composeAirCpu, noAir, type AirTerms } from '../../src/world/weather/atmosphere'
import { heightFog, weatherFog } from '../../src/world/weather/fog'

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

describe('one atmosphere for land and water (#631)', () => {
  it('composes exactly the land fog it replaces: haze, then the horizon veil, then the banks', () => {
    // The land path before #631: mix(mix(mix(rgb, haze, a), sky, veil), bank, b), with a = hazeFactor * (1 - lowDamp).
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let n = 0; n < 500; n++) {
      const t: AirTerms = {
        hazeFactor: [rnd(), rnd(), rnd()], hazeColor: [rnd() * 2, rnd() * 2, rnd() * 2], lowDamp: rnd() * 0.5,
        veil: rnd() * 0.72, skyHorizon: [rnd() * 3, rnd() * 3, rnd() * 3], bank: rnd() * 0.8, bankColor: [rnd(), rnd(), rnd()],
      }
      const rgb = [rnd() * 4, rnd() * 4, rnd() * 4]
      const air = composeAirCpu(t)
      for (let i = 0; i < 3; i++) {
        const a = Math.min(1, t.hazeFactor[i] * (1 - t.lowDamp))
        const legacy = lerp(lerp(lerp(rgb[i], t.hazeColor[i], a), t.skyHorizon[i], t.veil), t.bankColor[i], t.bank)
        expect(rgb[i] * air.transmit[i] + air.inscatter[i]).toBeCloseTo(legacy, 10)
      }
    }
  })

  it('takes the air back out of a surface that already carries it', () => {
    const t: AirTerms = { hazeFactor: [0.3, 0.35, 0.4], hazeColor: [0.6, 0.7, 0.9], lowDamp: 0.35, veil: 0.2, skyHorizon: [0.8, 0.85, 0.95], bank: 0.1, bankColor: [0.9, 0.9, 0.85] }
    const air = composeAirCpu(t)
    const bed = [0.12, 0.2, 0.25]
    for (let i = 0; i < 3; i++) {
      const seen = bed[i] * air.transmit[i] + air.inscatter[i]
      expect((seen - air.inscatter[i]) / Math.max(air.transmit[i], AIR_UNDO_MIN_TRANSMIT)).toBeCloseTo(bed[i], 10)
    }
  })

  it('builds the shared air for this fragment, for another point and with no fog at all', () => {
    applyChannelDefaults('beta')
    const fogNode = weatherFog(heightFog(vec3(0.55, 0.65, 0.78), uniform(0.0002)))
    const bed = uniform(new Vector3(10, -3, 20))
    const graph = Fn(() => {
      const here = airTo(fogNode)
      const there = airTo(fogNode, bed, uniform(250))
      const plain = airTo(null, positionWorld, uniform(250))
      return applyAir(airUndo(applyAir(vec3(0.2), there), there), here).add(applyAir(vec3(0.1), plain))
    })()
    expect(graph.isNode).toBe(true)
    const none = noAir()
    expect(none.transmit.isNode && none.inscatter.isNode).toBe(true)
    const material = new MeshStandardNodeMaterial()
    expect(material).toBeTruthy()
  })
})

describe('the open-water horizon melt, read from the sight line (#631)', () => {
  it('gives a sea point the grazing its own surface gives, so the open-water horizon is unchanged', async () => {
    const { seaMeltGrazingCpu } = await import('../../src/world/weather/atmosphere')
    for (const R of [770, 2000]) for (const h of [2, 4.7, 30, 150]) {
      const horizonAngle = Math.acos(R / (R + h))
      for (const u of [0.5, 0.75, 0.9, 0.98]) {
        // Exact geometry: the sea point a share u of the way round to the camera's true horizon.
        const a = u * horizonAngle
        const px = R * Math.sin(a), py = R * Math.cos(a) - R
        const vx = px, vy = py - h, len = Math.hypot(vx, vy)
        const drop = -vy / len
        // The sea's grazing sine at the point: the line to the camera against the surface normal there.
        const grazing = (-vx * Math.sin(a) + -vy * Math.cos(a)) / len
        expect(seaMeltGrazingCpu(drop, h, 1 / R, len)).toBeCloseTo(grazing, 3)
      }
    }
  })

  it('keeps the sea tangent off a nearer Mire cliff on the same ray (#1728)', async () => {
    const { seaMeltGrazingCpu } = await import('../../src/world/weather/atmosphere')
    const R = 770.3068, h = 6.3
    const tangent = Math.sqrt(h * (2 * R + h)), drop = tangent / (R + h)
    const cliff = tangent / 2
    expect(seaMeltGrazingCpu(drop, h, 1 / R, tangent)).toBeLessThan(1e-6)
    expect(seaMeltGrazingCpu(drop, h, 1 / R, cliff)).toBeCloseTo((tangent ** 2 - cliff ** 2) / (2 * R * cliff), 8)
    expect(seaMeltGrazingCpu(0, h, 0, cliff)).toBeCloseTo(h / cliff, 8)
  })

  it('melts a ray just above the horizon line as the matching ray just below it, and only near the line', async () => {
    const { seaMeltGrazingCpu } = await import('../../src/world/weather/atmosphere')
    const R = 770, h = 4.7, dip = Math.acos(R / (R + h))
    for (const e of [0.001, 0.003, 0.01]) expect(seaMeltGrazingCpu(Math.sin(dip - e), h, 1 / R)).toBeCloseTo(seaMeltGrazingCpu(Math.sin(dip + e), h, 1 / R), 9)
    expect(seaMeltGrazingCpu(Math.sin(dip), h, 1 / R)).toBeLessThan(1e-6)
    // Looking well up (a peak against the sky) or well down (the near sea) is far from the horizon.
    expect(seaMeltGrazingCpu(-0.3, h, 1 / R)).toBeGreaterThan(0.3)
    expect(seaMeltGrazingCpu(0.5, h, 1 / R)).toBeGreaterThan(0.4)
    // A flat world: the plain sine of the ray, as the sea's flat rule.
    expect(seaMeltGrazingCpu(0.2, 10, 0)).toBeCloseTo(0.2, 12)
    expect(seaMeltGrazingCpu(-0.2, 10, 0)).toBeCloseTo(0.2, 12)
  })
})

describe('the horizon melt only adds air (#631)', () => {
  it('never thins the Balanced veil: whatever stands at the waterline is at least as hazed as without the melt', async () => {
    const { composeAirCpu } = await import('../../src/world/weather/atmosphere')
    // The island's foot read as a dark strip when the melt replaced the composed air, veil included.
    let seed = 11
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let n = 0; n < 500; n++) {
      const base = {
        hazeFactor: [rnd(), rnd(), rnd()] as [number, number, number], hazeColor: [0.6, 0.6, 0.65] as [number, number, number], lowDamp: 0.35,
        veil: rnd() * 0.72, skyHorizon: [0.8, 0.8, 0.85] as [number, number, number], bank: rnd() * 0.5, bankColor: [0.7, 0.7, 0.7] as [number, number, number],
        meltTarget: [0.8, 0.8, 0.85] as [number, number, number]
      }
      const without = composeAirCpu({ ...base, melt: 0 })
      const melted = composeAirCpu({ ...base, melt: rnd(), bank: 0 })
      const plain = composeAirCpu({ ...base, melt: 0, bank: 0 })
      for (let i = 0; i < 3; i++) {
        // The melt only raises the haze share (hF >= hF * (1 - lowDamp)), so less of the surface comes through.
        expect(melted.transmit[i]).toBeLessThanOrEqual(plain.transmit[i] + 1e-12)
      }
      expect(without.transmit.every((v) => v >= 0 && v <= 1)).toBe(true)
    }
  })
})

describe('fog banks under the horizon melt (#631)', () => {
  it('lay the same bank over what stands at the waterline, melted or not', async () => {
    const { composeAirCpu } = await import('../../src/world/weather/atmosphere')
    // Easing the bank out under the melt left a dark band along the island's waterline.
    const t = { hazeFactor: [0.3, 0.3, 0.3] as [number, number, number], hazeColor: [0.5, 0.5, 0.55] as [number, number, number], lowDamp: 0.35,
      veil: 0.1, skyHorizon: [0.7, 0.7, 0.75] as [number, number, number], bank: 0.4, bankColor: [0.8, 0.8, 0.8] as [number, number, number],
      meltTarget: [0.7, 0.7, 0.75] as [number, number, number] }
    const noBank = (m: number) => composeAirCpu({ ...t, bank: 0, melt: m }), withBank = (m: number) => composeAirCpu({ ...t, melt: m })
    for (const m of [0, 0.5, 1]) for (let i = 0; i < 3; i++) expect(withBank(m).transmit[i] / noBank(m).transmit[i]).toBeCloseTo(1 - t.bank, 12)
  })
})
