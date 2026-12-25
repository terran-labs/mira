import { expect, it, vi } from 'vitest'
import { Color, DataTexture, GLSLNodeBuilder, Matrix4, PerspectiveCamera, QuadMesh, Scene, Vector2, Vector3, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { float, texture, uniform } from 'three/tsl'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import { FroxelSun, froxelTurnCut, sunGreenFloor, sunGreenShare, weatherExtinctionSlope, type FroxelSunInputs } from '../../src/fx/post/froxelSun'
import { cloudShade } from '../../src/world/weather/cloudShadow'
import { henyeyGreenstein, FOG_HAZE_GLOW, fogSunShaftShare } from '../../src/fx/post/volumetricFog'
import type { TerrainShade } from '../../src/world/weather/terrainShade'
import { terrainLook } from '../../src/world/terrain/settings'
import { RECIPE_IDS } from '../../shared/recipes'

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

// A player would see mauve cloud banks round a sun with no green in it, or another world's sunset recoloured.
it('fills only a sun with less green than both its red and its blue (#860)', () => {
  const mire = [1, 0.24, 0.8], noon = [1, 0.95, 0.85], dusk = [1, 0.45, 0.15], cold = [0.4, 0.7, 1]
  for (const sun of [mire, noon, dusk, cold]) expect(sunGreenFloor(new Vector3(...sun), 0).toArray()).toEqual(sun)
  for (const sun of [noon, dusk, cold]) expect(sunGreenFloor(new Vector3(...sun), 1).toArray()).toEqual(sun)
  expect(sunGreenFloor(new Vector3(...mire), 1).toArray()).toEqual([1, 0.8, 0.8])
  const half = sunGreenFloor(new Vector3(...mire), 0.5)
  expect(half.y).toBeGreaterThan(0.24)
  expect(half.y).toBeLessThan(0.8)
})

// The low suns of Volcanic and the Badlands dip in green as well. The owner chose the Mire's fog, not theirs.
it('recolours the sun of the Mire and of no other world (#860)', () => {
  for (const look of [-1, Number.NaN, RECIPE_IDS.length]) expect(sunGreenShare(1, look)).toBe(0)
  const inputs = sunlight(), look = terrainLook.value, model = new FroxelSun({ ...inputs, source: { ...inputs.source, sunColor: new Color(1, 0.5, 0.8) } })
  try {
    for (const [index, world] of RECIPE_IDS.entries()) {
      terrainLook.value = index
      model.update(1)
      const { x, y, z } = model['sunlight'].value
      if (world === 'swamp') expect(y / Math.min(x, z), world).toBeCloseTo(1, 6)
      else expect(y / x, world).toBeCloseTo(0.5, 6)
    }
  } finally { terrainLook.value = look }
})

it('matches fogSunShaftShare across night, twilight and daylight while preserving night mist and vacuum suppression', () => {
  const inputs = sunlight(), refresh = vi.fn(), moon = new Vector3(0.5, 0.8, 0)
  inputs.source = { ...inputs.source, lightDirection: moon, terrainShade: { refresh } as unknown as TerrainShade }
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

    // Twilight (-0.1): smooth non-zero shaft share refreshes terrain visibility.
    inputs.source.sunDirection.y = -0.1
    model.update(1)
    const twilightShare = fogSunShaftShare(-0.1, moon.y)
    expect(twilightShare).toBeGreaterThan(0)
    expect(twilightShare).toBeLessThan(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith(moon)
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

// Bug this catches: a valley that goes dark at night, or on a world with no air, for shade from a sun that lights nothing (#860).
it('lets shaded haze darken the view only while the sun lights the haze, and never all of it', () => {
  const inputs = sunlight(), model = new FroxelSun(inputs)
  // What FroxelSun.darkening makes of `depth` of shaded haze, looking straight at the sun, from the live numbers.
  const darkens = (depth: number) => {
    const t = model['trough'].value
    return Math.min(t.y, -Math.expm1(-depth * t.x) * t.w)
  }
  try {
    model.update(1)
    expect(darkens(0)).toBe(0)
    expect(darkens(0.5)).toBeGreaterThan(0)
    expect(darkens(1e6)).toBeLessThan(1)
    model.update(0)
    expect(darkens(1e6)).toBe(0)
    inputs.source.sunDirection.y = -0.5
    model.update(1)
    expect(darkens(1e6)).toBe(0)
  } finally { model.dispose() }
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

it.each([['WGSL', 0, WGSLNodeBuilder], ['GLSL', 0, GLSLNodeBuilder], ['WGSL', 1, WGSLNodeBuilder], ['GLSL', 1, GLSLNodeBuilder], ['WGSL', 2, WGSLNodeBuilder], ['GLSL', 2, GLSLNodeBuilder]] as const)(
  'generates the lit atlas shader in %s with cascade and cloud visibility confined to injection (post.fogShade %s)', (lang, fogShade, Builder) => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    Object.assign(renderer.backend, { renderer })
    renderer.hasFeature = () => false
    renderer.hasCompatibility = () => false
    const camera = new PerspectiveCamera(), inputs = { ...sunlight(), fogShade }
    inputs.source = { ...inputs.source, terrainShade: { ceiling: () => float(5) } as unknown as TerrainShade }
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
      expect(shaders[0]).toMatch(shadow)
      expect(shaders[0]).toMatch(clouds)
      expect(shaders[1]).not.toMatch(shadow)
      expect(shaders[1]).not.toMatch(clouds)
    } finally { fog.dispose() }
  },
)

// Bug this catches: the volume failing to build, and so the picture stopping, once the scene draws the mist (#954).
it.each([
  ['WGSL', 1, 0, WGSLNodeBuilder], ['WGSL', 2, 0, WGSLNodeBuilder], ['GLSL', 1, 0, GLSLNodeBuilder], ['GLSL', 2, 0, GLSLNodeBuilder],
  ['WGSL', 0, 1, WGSLNodeBuilder], ['WGSL', 2, 1, WGSLNodeBuilder], ['GLSL', 0, 2, GLSLNodeBuilder], ['GLSL', 2, 2, GLSLNodeBuilder], ['WGSL', 1, 2, WGSLNodeBuilder],
] as const)('builds the atlas shaders in %s over fog banks with post.mistMatch %s and post.fogShade %s', (_lang, mistMatch, fogShade, Builder) => {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  const camera = new PerspectiveCamera(), map = new DataTexture(new Uint8Array(4), 1, 1)
  const banks = {
    map: texture(map), weights: uniform(new Vector2(0.01, 0.01)), invSize: uniform(1 / 2048), height: uniform(25), detail: uniform(2),
    atCamera: uniform(new Vector3()), glow: uniform(1), bridge: uniform(0.005), invBridgeReach: uniform(0.01), bridgeAtCamera: uniform(0),
  }
  const fog = new FroxelFogNode(froxelGrid(32)!, camera, banks, { ...sunlight(), mistMatch, fogShade })
  try {
    for (const key of ['injectMaterial', 'gatherMaterial'] as const) {
      const builder = new Builder(new QuadMesh(fog[key]), renderer) as unknown as { scene: Scene; camera: PerspectiveCamera; build(): void; fragmentShader: string }
      builder.scene = new Scene(); builder.camera = camera
      expect(() => builder.build()).not.toThrow()
      expect(builder.fragmentShader.length).toBeGreaterThan(0)
    }
  } finally { fog.dispose(); map.dispose() }
})

// WebGPU gathers the light in a compute pass, not in the material the test above builds. Bug this catches: that
// pass failing to build, which leaves Cinematic and Ultra with no fog volume on every WebGPU device (#954).
it.each([[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]] as const)('builds the WebGPU gather pass with post.mistMatch %s and post.fogShade %s', (mistMatch, fogShade) => {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  const camera = new PerspectiveCamera()
  const fog = new FroxelFogNode(froxelGrid(32)!, camera, undefined, { ...sunlight(), mistMatch, fogShade })
  try {
    // Three builds a compute node with no object and hands it over as `compute` (NodeManager getForCompute).
    const builder = new WGSLNodeBuilder(null as never, renderer) as unknown as { scene: Scene; camera: PerspectiveCamera; compute: unknown; build(): void; computeShader: string }
    builder.scene = new Scene(); builder.camera = camera
    builder.compute = fog['gatherCompute']
    expect(() => builder.build()).not.toThrow()
    expect(builder.computeShader).toContain('textureStore')
  } finally { fog.dispose() }
})
