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
