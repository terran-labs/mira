// The organic Milky Way (#510, sky.milkyWayLook). Bugs these catch: a band bright enough to
// outshine the stars it is made of; a seam where the noise wraps; a negative or non-finite sky
// pixel; a shader that builds as a node graph and is rejected by the device.
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { galacticSkyNode, heroPeak, organicBandRGB, organicBandSample, MILKY_WAY_DEFAULTS } from '../../src/world/sky/galacticSky'
import { skyOrbitalStarBoost } from '../../shared/previewParams'
import { milkyWayGlow } from '../../src/world/sky/milkyWayParams'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const lum = (c: readonly number[]) => .2126 * c[0] + .7152 * c[1] + .0722 * c[2]
const sphere = (n: number) => Array.from({ length: n }, (_, i) => {
  const y = 2 * (i + .5) / n - 1, t = i * Math.PI * (3 - Math.sqrt(5)), r = Math.sqrt(1 - y * y)
  return [r * Math.cos(t), y, r * Math.sin(t)] as [number, number, number]
})

it('never outshines its brightest stars, at any clarity or glow up to the default', () => {
  const dirs = sphere(6000)
  for (const clarity of [0, .3, .6, 1]) {
    const hero = heroPeak(1, clarity, skyOrbitalStarBoost.def.default)
    let peak = 0
    for (const d of dirs) peak = Math.max(peak, lum(organicBandRGB(d, clarity, 1, { ...MILKY_WAY_DEFAULTS, glow: milkyWayGlow.def.default })))
    expect(peak).toBeGreaterThan(0)
    // The brightest patch of band is a tenth of the brightest star's peak at most.
    expect(peak).toBeLessThan(hero * .1)
  }
})

it('is finite, non-negative and seamless across the whole sky and every slider extreme', () => {
  const extremes = [MILKY_WAY_DEFAULTS, { glow: 3, width: 2, wander: 3, dust: 1.2, tint: 1 }, { glow: 0, width: .4, wander: 0, dust: 0, tint: 0 }]
  for (const t of extremes) for (const d of sphere(3000)) {
    const rgb = organicBandRGB(d, 1, 1, t), s = organicBandSample(d, t)
    for (const v of [...rgb, s.mask, s.dust]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
    expect(s.mask).toBeLessThanOrEqual(1)
  }
  // Either side of the point where a longitude-based pattern would wrap.
  const a = organicBandSample([-1, 0, -.00001]), b = organicBandSample([-1, 0, .00001])
  expect(a.lum).toBeCloseTo(b.lum, 3)
})

it.each([['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const)('builds both bands into one %s sky shader that names only identifiers in scope', (lang, Builder) => {
  const material = new T.MeshBasicNodeMaterial(), geometry = new T.SphereGeometry()
  try {
    material.colorNode = galacticSkyNode({
      skyDir: uniform(new T.Vector3(0, 1, 0)), pixelAngle: uniform(.001), starSize: uniform(1.8),
      radius: uniform(.24), twinkle: uniform(0), clarity: uniform(1), gain: uniform(1),
      orbitalStars: uniform(1), milkyWay: uniform(1), boost: uniform(2.2), exposure: uniform(.3),
    })
    const { vertex, fragment } = buildStages(new T.Mesh(geometry, material), Builder)
    expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
  } finally { material.dispose(); geometry.dispose() }
})
