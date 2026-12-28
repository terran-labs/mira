/**
 * The traced caustic map (#1469): sunlight followed through the waves, redrawn every frame.
 *
 * A grid of the water surface is drawn with every vertex moved to where its refracted ray lands on
 * the bed. Each pixel the moved grid covers is given the light of the rays that reach it,
 * 1 / |det| of the map from surface to bed (causticOptics.ts). Where the grid folds over itself two
 * or three sheets cover the same pixel and their light adds, which is what makes the crossing
 * filaments and bright cusps of real water; the per-pixel form in underwater.ts follows one ray to
 * each point and cannot do that. Red, green and blue focus at slightly different depths, so a
 * fold's edge carries a faint colour fringe at real water's strength.
 *
 * One texture, two copies side by side: the left half drawn for CAUSTIC_MAP_SHALLOW metres of
 * water, the right for CAUSTIC_MAP_DEEP. A pixel blends them by its own depth. Each half repeats
 * every CAUSTIC_MAP_TILE metres; the waves fit the tile, so there is no seam.
 *
 * What it costs a lit shader: one sampled texture and no sampler. The texture is read texel by
 * texel (four reads make one filtered read, at one or two sizes of the map), because the ground at
 * Ultra already stands at 16 samplers of 16 (core/sharedSampler.ts, #1262). Nearest filtering is
 * what tells three to bind it without a sampler; the map's smaller sizes are still made after each
 * draw and chosen by the pixel's size on the bed, so nothing shimmers far away.
 *
 * Who draws it: a desktop at High and above (`water.causticMap`, a PRESET_TABLE row), on WebGPU, on
 * a device that granted one texture more than the ground's richest shader needs
 * (core/textureBudget.ts causticMapFits). Every sun shadow cascade is kept. Everything else, and
 * every shader built before the device was known, uses the per-pixel form: the choice between them
 * is a uniform, so a change of level builds nothing.
 */
import * as T from 'three/webgpu'
import {
  Discard, Fn, If, cos, exp2, float, floor, fract, instanceIndex, int, inverseSqrt, ivec2, log, log2, max, min, mix, mod, positionGeometry,
  renderGroup, sin, smoothstep, texture, uniform, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { causticMapFits } from '../../core/textureBudget'
import { resolvedQualityProfile } from '../../core/quality'
import {
  CAUSTIC_LOOP_SECONDS, CAUSTIC_MAP_BLUR, CAUSTIC_MAP_DEEP, CAUSTIC_MAP_SHALLOW, CAUSTIC_MAP_SOFT, CAUSTIC_MAP_TILE, CAUSTIC_MAP_WAVES, CAUSTIC_PEAK,
  WATER_BEND, WATER_DISPERSION, causticFilter,
} from './causticOptics'

type N = any // TSL node

/** The traced map on a device that can carry it: 1 draws it, 0 keeps the per-pixel form. A level sets it (core/quality.ts). */
export const waterCausticMap = defineParam({ id: 'water.causticMap', label: 'Traced caustic map (desktop, WebGPU)', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 1 })

/** Texels across one copy of the map: 1.6 cm each over the 12 m tile. */
export const CAUSTIC_MAP_TEXELS = 768
/** Cells across the surface grid. About 330,000 triangles a frame for the two copies. */
export const CAUSTIC_MAP_GRID = 288
/** Metres the grid reaches past the tile on every side, so rays bent in from a neighbouring copy are drawn too. */
const MARGIN = 1.25
/** The smallest size of the map a pixel may read: 24 texels a tile, where a copy still fills whole texels. */
const MOST_LEVEL = 5

let target: T.RenderTarget | null = null
function mapTarget(): T.RenderTarget {
  if (target) return target
  target = new T.RenderTarget(CAUSTIC_MAP_TEXELS * 2, CAUSTIC_MAP_TEXELS, {
    type: T.HalfFloatType, format: T.RGBAFormat, minFilter: T.NearestFilter, magFilter: T.NearestFilter,
    depthBuffer: false, generateMipmaps: true, colorSpace: T.NoColorSpace,
  })
  target.texture.name = 'Caustic map'
  return target
}

/** 1 while this frame's map is drawn and the level asks for it. Shaders built without the map never read it. */
const onValue = { value: 0 }
const mapOn: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => onValue.value)

/**
 * Whether the shader being built may read the map: WebGPU, a desktop, and a device with a texture to
 * spare beside the ground's richest shader and all its sun cascades. Fixed for the visit.
 */
export function causticMapCompiled(builder: N): boolean {
  return builder?.renderer?.backend?.isWebGPUBackend === true && causticMapDevice()
}
/** The same, for the code that draws the map: no renderer, no map. */
export function causticMapDevice(webgpu = true): boolean {
  return webgpu && causticMapFits() && resolvedQualityProfile() === 'desktop'
}

/**
 * The light at a point of the bed from the map, red, green and blue, as multiples of the unfocused
 * light. `at` is where the point's sunlight entered the water (metres), `depth` the metres of water
 * along its ray, `footprint` half the width of the pixel on the bed, `distance` metres from the lens.
 */
export function causticMapLight(at: N, depth: N, footprint: N, distance: N): N {
  const map: N = texture(mapTarget().texture)
  /** One filtered read of one copy at one size: four texels, wrapped inside the copy by hand. */
  const tap = (uv: N, layer: N, level: N): N => {
    const size = float(CAUSTIC_MAP_TEXELS).mul(exp2(level.negate())).toVar()
    const c: N = fract(uv).mul(size).sub(0.5).toVar()
    const i0: N = floor(c).toVar(), f: N = c.sub(i0).toVar()
    const x0 = mod(i0.x.add(size), size).add(layer.mul(size)).toVar(), x1 = mod(i0.x.add(size).add(1), size).add(layer.mul(size)).toVar()
    const y0 = mod(i0.y.add(size), size).toVar(), y1 = mod(i0.y.add(size).add(1), size).toVar()
    const at4 = (x: N, y: N): N => map.load(ivec2(int(x), int(y))).level(int(level)).rgb
    return mix(mix(at4(x0, y0), at4(x1, y0), f.x), mix(at4(x0, y1), at4(x1, y1), f.x), f.y)
  }
  return Fn(() => {
    const texel = CAUSTIC_MAP_TILE / CAUSTIC_MAP_TEXELS
    // Past the deep copy's depth the light goes on softening; the pixel's own size on the bed softens it too.
    const extra = max(depth.sub(CAUSTIC_MAP_DEEP), 0).mul(0.016)
    const sigma = footprint.mul(footprint).add(extra.mul(extra)).sqrt()
    const lod = log2(max(sigma.mul(2.2 / texel), 2.4)).min(MOST_LEVEL).toVar()
    const fine = floor(lod).toVar(), between = lod.sub(fine).toVar(), coarse = min(fine.add(1), MOST_LEVEL).toVar()
    const deep = smoothstep(0, 1, log(max(depth, 0.01).div(CAUSTIC_MAP_SHALLOW)).div(Math.log(CAUSTIC_MAP_DEEP / CAUSTIC_MAP_SHALLOW)).clamp(0, 1)).toVar()
    const copies = (uv: N, level: N): N => {
      const sum = vec3(0).toVar()
      If(deep.lessThan(0.999), () => { sum.addAssign(tap(uv, float(0), level).mul(float(1).sub(deep))) })
      If(deep.greaterThan(0.001), () => { sum.addAssign(tap(uv, float(1), level).mul(deep)) })
      return sum
    }
    const uv = at.div(CAUSTIC_MAP_TILE).toVar()
    const light = mix(copies(uv, fine), copies(uv, coarse), between).toVar()
    // Far off, a second reading of the map, turned and at another scale, is mixed in: two patterns
    // that never line up, so the tile's repeat cannot draw rows toward the horizon. Mixing halves
    // the swing, which is put back.
    const far = smoothstep(14, 40, distance).mul(0.5).toVar()
    If(far.greaterThan(0.001), () => {
      const turned = vec2(uv.x.mul(0.7986).sub(uv.y.mul(0.6018)), uv.x.mul(0.6018).add(uv.y.mul(0.7986))).mul(0.731).add(vec2(0.37, 0.61))
      const second = copies(turned, coarse)
      const kept = inverseSqrt(float(1).sub(far).mul(float(1).sub(far)).add(far.mul(far)))
      light.assign(mix(light, second, far).sub(1).mul(kept).add(1).max(0))
    })
    // Just under the surface the rays have not yet met: the pattern grows in with depth.
    return mix(vec3(1), light, min(depth.div(CAUSTIC_MAP_SHALLOW), 1)).min(CAUSTIC_PEAK + 3)
  })()
}

/** The uniform a lit shader tests to choose the map over the per-pixel form. */
export const causticMapOn: N = mapOn

/** Draws the map. One for the game; it holds nothing until the first draw. */
export class CausticMap {
  private scene: T.Scene | null = null
  private camera: T.OrthographicCamera | null = null
  private mesh: T.InstancedMesh | null = null
  private readonly seconds = { value: 0 }
  private readonly savedClear = new T.Color()
  /** Draws this visit, for the frame-cost report and the tests. */
  draws = 0

  private build(): void {
    const n = CAUSTIC_MAP_GRID, from = -MARGIN, span = CAUSTIC_MAP_TILE + MARGIN * 2
    const positions = new Float32Array((n + 1) * (n + 1) * 3)
    for (let j = 0, p = 0; j <= n; j++) for (let i = 0; i <= n; i++) { positions[p++] = from + span * i / n; positions[p++] = from + span * j / n; positions[p++] = 0 }
    const index = new Uint32Array(n * n * 6)
    for (let j = 0, q = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1
      index[q++] = a; index[q++] = b; index[q++] = c; index[q++] = b; index[q++] = d; index[q++] = c
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
    geometry.setIndex(new T.BufferAttribute(index, 1))
    geometry.boundingSphere = new T.Sphere(new T.Vector3(1, 0.5, 0), 4)

    const clock: N = uniform(0).onRenderUpdate(() => this.seconds.value)
    const lens: N = varyingProperty('vec3', 'vCausticLens'), place: N = varyingProperty('vec3', 'vCausticPlace')
    const material = new T.NodeMaterial()
    material.name = 'Caustic map'
    material.positionNode = Fn(() => {
      const copy = float(instanceIndex).toVar()
      const x = positionGeometry.xy.toVar()
      const slope = vec2(0).toVar(), sxx = float(0).toVar(), sxz = float(0).toVar(), szz = float(0).toVar()
      for (const w of CAUSTIC_MAP_WAVES) {
        const k2 = w.kx * w.kx + w.kz * w.kz
        const shallow = w.amp * causticFilter(k2, CAUSTIC_MAP_BLUR * CAUSTIC_MAP_SHALLOW), deepAmp = w.amp * causticFilter(k2, CAUSTIC_MAP_BLUR * CAUSTIC_MAP_DEEP)
        const amp = mix(float(shallow), float(deepAmp), copy)
        const phase = x.x.mul(w.kx).add(x.y.mul(w.kz)).add(clock.mul(-w.turns * 2 * Math.PI / CAUSTIC_LOOP_SECONDS).add(w.phase)).toVar()
        const c = cos(phase).mul(amp).toVar(), s = sin(phase).mul(amp).toVar()
        slope.addAssign(vec2(w.kx, w.kz).mul(c))
        sxx.addAssign(s.mul(w.kx * w.kx)); sxz.addAssign(s.mul(w.kx * w.kz)); szz.addAssign(s.mul(w.kz * w.kz))
      }
      const bend = mix(float(WATER_BEND * CAUSTIC_MAP_SHALLOW), float(WATER_BEND * CAUSTIC_MAP_DEEP), copy).toVar()
      const landed = x.sub(slope.mul(bend)).div(CAUSTIC_MAP_TILE).toVar()
      lens.assign(vec3(sxx, sxz, szz))
      place.assign(vec3(landed, bend))
      // Texel row 0 is the top of the target, so the tile's z runs down the picture.
      return vec3(copy.add(landed.x), float(1).sub(landed.y), 0)
    })()
    material.fragmentNode = Fn(() => {
      // A ray that lands outside its own copy belongs to the neighbouring tile; the grid's margin draws its twin inside.
      Discard(place.x.lessThan(0).or(place.x.greaterThanEqual(1)).or(place.y.lessThan(0)).or(place.y.greaterThanEqual(1)))
      const one = (shift: number): N => {
        const e = place.z.mul(1 + shift)
        const det = e.mul(lens.x).add(1).mul(e.mul(lens.z).add(1)).sub(e.mul(lens.y).mul(e.mul(lens.y)))
        return inverseSqrt(det.mul(det).add(CAUSTIC_MAP_SOFT))
      }
      return vec4(one(-WATER_DISPERSION), one(0), one(WATER_DISPERSION), 1)
    })()
    material.blending = T.AdditiveBlending
    material.transparent = true
    material.depthTest = false
    material.depthWrite = false
    material.side = T.DoubleSide
    material.fog = false
    material.toneMapped = false

    this.mesh = new T.InstancedMesh(geometry, material, 2)
    this.mesh.name = 'caustic-map-surface'
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.scene = new T.Scene()
    this.scene.add(this.mesh)
    this.camera = new T.OrthographicCamera(0, 2, 1, 0, -1, 1)
  }

  /**
   * Draw the map for `seconds` into the waves' loop, or stand down. `wanted` is false when the level
   * does not ask for it or no water is lit; the uniform then sends every shader to the per-pixel form.
   */
  draw(renderer: T.WebGPURenderer | undefined, seconds: number, wanted: boolean): void {
    const backend = renderer?.backend as { isWebGPUBackend?: boolean } | undefined
    if (!renderer || !wanted || waterCausticMap.value < 0.5 || !causticMapDevice(backend?.isWebGPUBackend === true)) { onValue.value = 0; return }
    if (!this.mesh) this.build()
    this.seconds.value = seconds
    const saved = renderer.getRenderTarget(), clear = renderer.getClearColor(this.savedClear), alpha = renderer.getClearAlpha()
    try {
      renderer.setClearColor(0x000000, 0)
      renderer.setRenderTarget(mapTarget())
      renderer.clear()
      renderer.render(this.scene!, this.camera!)
      this.draws++
      onValue.value = 1
    } finally {
      renderer.setRenderTarget(saved)
      renderer.setClearColor(clear, alpha)
    }
  }

  /** Whether shaders are reading the map this frame. */
  get on(): boolean { return onValue.value > 0.5 }

  dispose(): void {
    onValue.value = 0
    if (this.mesh) { this.mesh.geometry.dispose(); (this.mesh.material as T.Material).dispose(); this.mesh.dispose() }
    this.mesh = null; this.scene = null; this.camera = null
  }
}
