import { expect, it, vi } from 'vitest'
import { Color, GLSLNodeBuilder, Matrix4, PerspectiveCamera, QuadMesh, Scene, Vector3, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { float } from 'three/tsl'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import { FroxelSun, froxelTurnCut, keptGlow, edgeShade, weatherExtinctionSlope, type FroxelSunInputs } from '../../src/fx/post/froxelSun'
import { cloudShade } from '../../src/world/weather/cloudShadow'
import { henyeyGreenstein, FOG_HAZE_GLOW, fogSunShaftShare } from '../../src/fx/post/volumetricFog'
import { SHAFT_LOOKS } from '../../src/world/weather/shaftLooks'
import { postVolumetricFogLook } from '../../src/fx/post/params'
import type { SkyShade } from '../../src/world/weather/skyShade'
import type { TerrainShade } from '../../src/world/weather/terrainShade'

function sunlight(): FroxelSunInputs {
  return {
    source: { sunDirection: new Vector3(0, 1, 0), sunColor: new Color(1, 0.8, 0.5), horizonColor: new Color(0.6, 0.7, 1) },
    light: () => null, shadowsEnabled: () => false, reversedDepth: false, cloudVisibility: cloudShade,
  }
}

it('recovers the scene weather optical depth from the local extinction in successive slabs', () => {
  for (const density of [0, 0.0003, 0.005]) {
    let depth = 0, previous = 0
    for (const end of [0.6, 3, 22, 107, 468, 600]) {
      depth += weatherExtinctionSlope(density) * (previous + end) / 2 * (end - previous)
      expect(Math.exp(-depth)).toBeCloseTo(Math.exp(-((density * end) ** 2)), 12)
      previous = end
    }
  }
})

it('retains registered history on translation and rejects it across fast camera turns', () => {
  const old = new Matrix4().makeRotationY(1.8)
  const view = old.clone().invert()
  expect(froxelTurnCut(old.clone().setPosition(3, 5, 7), view)).toBe(false)
  for (const angle of [-0.5, 0.5]) expect(froxelTurnCut(old.clone().multiply(new Matrix4().makeRotationX(angle)), view)).toBe(true)
})

it('matches fogSunShaftShare across night, twilight and daylight while preserving night mist and vacuum suppression', () => {
  const inputs = sunlight(), refresh = vi.fn(), moon = new Vector3(0.5, 0.8, 0)
  const skyShade = { wanted: false } as unknown as SkyShade
  inputs.source = { ...inputs.source, lightDirection: moon, terrainShade: { refresh } as unknown as TerrainShade, skyShade }
  const model = new FroxelSun(inputs)
  try {
    // Deep night (#603): directional shafts drop to exact 0 even when lightDirection is high
    // (starlightNight NIGHT_SKY_DIR or overhead moon), while mist stays active for headlights.
    for (const sunY of [-1, -0.787, -0.2]) {
      inputs.source.sunDirection.y = sunY
      model.update(1)
      expect(fogSunShaftShare(sunY, moon.y)).toBe(0)
      expect(model['sunlight'].value.length()).toBe(0)
      expect(model.mist.value).toBeGreaterThan(0)
      expect(model['sky'].value.length()).toBeGreaterThan(0)
    }
    expect(refresh).not.toHaveBeenCalled()
    expect(skyShade.wanted).toBe(false)

    // Twilight (-0.1): smooth non-zero shaft share refreshes terrain visibility.
    inputs.source.sunDirection.y = -0.1
    model.update(1)
    const twilightShare = fogSunShaftShare(-0.1, moon.y)
    expect(twilightShare).toBeGreaterThan(0)
    expect(twilightShare).toBeLessThan(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith(moon)
    expect(skyShade.wanted).toBe(true)
    const twilightLen = model['sunlight'].value.length()
    expect(twilightLen).toBeGreaterThan(0)

    // Daylight: full strength (1.0), strictly brighter than twilight.
    inputs.source.sunDirection.set(0, 0.5, 0)
    moon.set(0, 0.5, 0)
    model.update(1)
    expect(fogSunShaftShare(0.5, 0.5)).toBe(1)
    expect(model['sunlight'].value.length()).toBeCloseTo(twilightLen / twilightShare, 6)
    expect(refresh).toHaveBeenCalledTimes(2)

    // Vacuum: zero mist, zero weather slope, no terrain shade refresh.
    model.update(0)
    expect(model.mist.value).toBe(0)
    expect(model.weatherSlope.value).toBe(0)
    expect(refresh).toHaveBeenCalledTimes(2)
  } finally { model.dispose() }
})

it('veils open sunlit air no more than the look in force allows, as the march does (#890)', () => {
  const model = new FroxelSun(sunlight()), before = postVolumetricFogLook.value
  try {
    SHAFT_LOOKS.forEach((look, i) => {
      postVolumetricFogLook.value = i
      model.update(1)
      expect(model['open'].value).toBe(look.open)
    })
  } finally { postVolumetricFogLook.value = before; model.dispose() }
})

it('keeps a beam whole and thins an open view, also one that ends on a peak in its own shade (#890)', () => {
  const air = { lit: 1, shade: 0 }, dark = { lit: 0, shade: 1 }, open = 0.4
  expect(keptGlow([air, air, air, air], open)).toBeCloseTo(4 * open, 9) // open sky
  expect(keptGlow([air, air, dark, air], open)).toBeGreaterThan(3 * open) // a shaft past a ridge
  expect(keptGlow([dark, dark, air, air], open)).toBeCloseTo(2, 9) // out of a valley's shade into the sun
  expect(keptGlow([air, air, dark, dark], open)).toBeCloseTo(2 * open, 9) // onto the shaded face of a peak
  expect(keptGlow([dark, dark], open)).toBe(0)
  expect(keptGlow([], open)).toBe(0)
  for (const slabs of [[air, dark, air], [{ lit: 0.3, shade: 0.7 }, air], [dark, { lit: 0.5, shade: 0.5 }]]) {
    const lit = slabs.reduce((sum, slab) => sum + slab.lit, 0), kept = keptGlow(slabs, open)
    expect(kept).toBeGreaterThanOrEqual(lit * open - 1e-9)
    expect(kept).toBeLessThanOrEqual(lit + 1e-9)
  }
})

it('never draws a small shadow brighter than the open air round it, and keeps a wide one\'s beams (#890)', () => {
  const air = { lit: 1, shade: 0 }, dark = { lit: 0, shade: 1 }, open = 0.1
  // The mean over a patch of which `part` crosses a shadow in the third of four slabs.
  const patch = (part: number) => [air, air, { lit: 1 - part, shade: part }, air]
  const sky = keptGlow([air, air, air, air], open, patch(5 / 100)), small = keptGlow([air, air, dark, air], open, patch(5 / 100))
  expect(small).toBeLessThan(sky) // a pale disc on a crag and a smear in the sky, before
  expect(sky).toBeLessThan(4 * open * 1.2) // and the haze it brings back round it stays slight
  expect(keptGlow([air, air, air, air], open, patch(1))).toBeGreaterThan(3) // the lit side of a ridge's wide shadow
})

it('counts a tree\'s shade as a beam\'s edge down to the ground, and the ground\'s own only clear of it (#890)', () => {
  expect(edgeShade(1, 0, 0)).toBe(1) // behind a trunk at a driver's height: these shafts went flat, before
  expect(edgeShade(0, 0, 0)).toBe(0) // the floor of a valley in shadow, trees on it or not
  expect(edgeShade(0, 1, 0)).toBe(0)
  expect(edgeShade(0, 1, 1)).toBe(1) // the same shadow, high over the valley
  expect(edgeShade(1, 1, 0)).toBe(0) // sunlit air
  for (const land of [0, 0.3, 1]) for (const object of [0, 0.6, 1]) for (const over of [0, 0.5, 1]) {
    expect(edgeShade(land, object, over)).toBeLessThanOrEqual(1 - land * object + 1e-9) // never more than the shade there is
  }
})

it('keeps sun, diffuse fill and headlights distinct in the slab transfer equation', () => {
  const model = new FroxelSun(sunlight())
  try {
    model.update(1)
    // CPU reference for a homogeneous slab in the red channel, using the live shader
    // uniforms. The renderer checks generate both material graphs below.
    const slab = (carrier: number, extra: number, lamp: number, cosine: number, visibility: number) => {
      const sigma = carrier + extra
      const phase = Math.min(model['phaseCap'].value, henyeyGreenstein(cosine, model['anisotropy'].value))
      const sky = model['sky'].value.x * extra + model['carrierSky'].value.x * carrier
      const direct = model['sunlight'].value.x * phase * visibility * (extra * model['shafts'].value + carrier * FOG_HAZE_GLOW)
      const length = sigma > 0 ? -Math.expm1(-sigma * 80) / sigma : 80
      return { light: (lamp * sigma + sky + direct) * length, opacity: -Math.expm1(-extra * 80) }
    }
    const bank = 0.01, clear = slab(0, 0, 10, 1, 1)
    expect(clear.light).toBe(0)
    const shade = slab(bank, 0, 0, 1, 0), sun = slab(bank, 0, 0, 1, 1)
    expect(shade.light).toBeGreaterThan(0)
    expect(shade.light).toBeLessThan(0.08)
    expect(shade.opacity).toBe(0)
    expect(sun.light).toBeGreaterThan(slab(bank, 0, 0, -1, 1).light)
    expect(slab(bank, 0, 0, 1, 0.5).light).toBeCloseTo((shade.light + sun.light) / 2, 10)
    for (const [carrier, extra] of [[0, bank], [weatherExtinctionSlope(0.002) * 80, 0]]) {
      const dark = slab(carrier, extra, 0, 0, 0), lamp = slab(carrier, extra, 1, 0, 0)
      expect(lamp.light).toBeGreaterThan(dark.light)
      expect(lamp.opacity).toBeCloseTo(1 - Math.exp(-extra * 80), 12)
    }
  } finally { model.dispose() }
})

it.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)(
  'generates the lit atlas shader in %s with cascade and cloud visibility confined to injection', (lang, Builder) => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    renderer.hasCompatibility = () => false
    const camera = new PerspectiveCamera(), inputs = sunlight()
    const air = vi.fn(() => float(5))
    inputs.source = { ...inputs.source, terrainShade: { ceiling: () => float(5) } as unknown as TerrainShade, skyShade: { ceiling: air, land: () => float(0) } as unknown as SkyShade }
    const fog = new FroxelFogNode(froxelGrid(48)!, camera, undefined, inputs)
    const shaders = (['injectMaterial', 'gatherMaterial'] as const).map(key => {
      const builder = new Builder(new QuadMesh(fog[key]), renderer) as unknown as {
        scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string
      }
      builder.scene = new Scene(); builder.camera = camera
      builder.build()
      return builder.fragmentShader
    })
    try {
      const shadow = lang === 'WGSL' ? /:\s*texture_depth_2d/ : /uniform\s+(?:highp\s+)?sampler2DShadow/
      const clouds = lang === 'WGSL' ? /:\s*texture_3d/ : /uniform\s+(?:highp\s+)?sampler3D/
      expect(air).toHaveBeenCalled() // the mist takes its land shade from the drawn sky's map (#890)
      expect(shaders[0]).toMatch(shadow)
      expect(shaders[0]).toMatch(clouds)
      expect(shaders[1]).not.toMatch(shadow)
      expect(shaders[1]).not.toMatch(clouds)
      // The sun's glow leaves injection beside the lamps' light, never mixed into it: only the glow is
      // thinned in open air, so headlight beams keep their strength.
      expect(shaders[0]).toMatch(lang === 'WGSL' ? /@location\( ?1 ?\)\s*m1\s*:\s*vec[24]/ : /layout\( ?location ?= ?1 ?\)\s*out/)
    } finally { fog.dispose() }
  },
)
