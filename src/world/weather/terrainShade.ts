/**
 * Terrain shade: how high the land's own shadow stands over every part of the world, for
 * anything that lights the air (the volumetric fog, src/fx/post/volumetricFog.ts, issue 328).
 *
 * The terrain does not cast into the sun's shadow maps (terrain/mesh.ts), so a ridge leaves no
 * shadow there for the air to read. This is that shadow, as one number per cell: the height
 * below which a point over that cell has land between it and the sun. A point is in sunlight
 * when it is above it.
 *
 *   H(c) = max( ground(c), H(next cell toward the sun) - what the sun's ray climbs on the way )
 *
 * so one pass over the grid from the sunward side gives every cell its shadow, whatever cast
 * it: no ray is marched. The world wraps, so the pass goes round twice. The ray climbs by the
 * sun's pitch and, on a round planet, by the ground falling away under it (d^2 / 2R), which
 * ends a low sun's shadow where the planet's curve would, not on the far side of the tile.
 *
 * Generated on the CPU from the terrain (256 x 256 cells over the wrapping tile) and uploaded
 * as one small texture. Nothing is shipped as an image, and nothing is computed unless something
 * asks (refresh).
 *
 * The shadow glides (issue 416). The texture holds two sweeps, the one before in red and green
 * and the latest in blue and alpha, and every reader mixes them by one uniform that runs from 0
 * to 1 over the time the light took to move between them. So a shadow's edge moves every frame
 * though the land is swept only when the light has moved a step: a third of a degree under a
 * high sun, down to a twelfth under a low one, where a shadow is long and a small turn of the
 * light moves its end a long way. A sweep is spread over several frames (one stage a frame), so
 * no frame pays for all of it. One texture, one sampler: the ground's shader has none to spare.
 *
 * The land shadow (issue 357) is the same field read by surfaces: a volcano or a ridge throws
 * its shadow across the ground, the sea and whatever stands on them, out to where the planet
 * curves away. For each sweep the texture holds the shadow's top (the ground and how far the
 * shadow stands clear of it, smoothed) and the share of the cells round about that are in
 * shadow's edge field: its signed clearance near the ground, smoothed over a few cells
 * (shadeEdge, blurShade). The ground is shaded where that field is above nothing by a margin:
 * so lit ground never shades itself whatever the cells miss of it, a shadow's edge is a soft
 * curve where the cells alone would draw steps, and the sunward side of a crest stays lit. What
 * stands taller than the shadow's clearance has its top in the sun. One texture read. `landSunlightHere` is the lookup; the sun's shadow node takes the lesser of it and the
 * cascades (Environment.ts), so a monolith's shadow inside a mountain's is not darkened twice.
 *
 * Under a low sun most of a world's light is the sky's, and the brightest of that sky is the
 * glow round the sun, which the mountain hides as well. So the shadow also takes a share of
 * the sky's light (light.landShadowSky, `landSkylightHere` on the hemisphere light): without
 * it a volcano's shadow at sunset does not show at all.
 * light.landShadow is the preview switch (0 in production, 1 in beta) and PRESET_TABLE keeps it
 * off at Minimal and Low.
 */
import { longFrames } from '../../core/longFrames'
import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { Fn, If, clamp, float, mix, positionWorld, renderGroup, texture, uniform, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { defineParam } from '../../../shared/params'
import type { Terrain } from '../Terrain'
import { curveFactor } from '../curve'
import { shaftLook } from './shaftLooks'

type N = any // TSL node

export const SHADE_CELLS = 256
/** The light must move this far, degrees, before the shade is swept again: under a high sun, and the least under a low one. */
export const RESWEEP_DEG = 0.33, RESWEEP_DEG_LOW = 0.085
/** Least time between sweeps, so a fast day clock cannot sweep every frame: under a high sun, and under a low one. */
export const RESWEEP_MS = 200, RESWEEP_MS_LOW = 60
/** Sine of the light's height under which the step tightens in proportion: a shadow's length goes as 1 / that sine squared. */
export const RESWEEP_LOW_SUN = 0.25
/** The longest and shortest a blend from one sweep to the next takes, milliseconds. */
export const BLEND_MS_MOST = 400, BLEND_MS_LEAST = 50

/** How far the light may turn (degrees) and the least wait (ms) before the next sweep, for a light at `lightY`. */
export function resweepStep(lightY: number): { degrees: number; ms: number } {
  const share = Math.min(1, Math.max(0, (Number.isFinite(lightY) ? lightY : 1) / RESWEEP_LOW_SUN))
  return { degrees: Math.max(RESWEEP_DEG_LOW, RESWEEP_DEG * share), ms: Math.max(RESWEEP_MS_LOW, RESWEEP_MS * share) }
}

const light = { group: 'Light', scope: 'client' } as const
/** The preview switch. Part of the sun's shadow graph, so it is applied behind the settings veil. */
export const landShadow = defineParam({ ...light, id: 'light.landShadow', label: 'Land shadows: mountains and volcanoes shade the world (preview)', default: 1, min: 0, max: 1, step: 1, deferred: true })
export const landShadowStrength = defineParam({ ...light, id: 'light.landShadowStrength', label: 'Land shadow strength', default: 0.86, min: 0, max: 1, step: 0.01 })
/** Metres along the ground over which a land shadow's edge goes from sunlight to shade. */
export const landShadowSoftness = defineParam({ ...light, id: 'light.landShadowSoftness', label: 'Land shadow edge softness (m)', default: 36, min: 4, max: 80, step: 1 })
/** Share of the sky's light a full land shadow takes: the mountain hides the bright sky round a low sun too. */
export const landShadowSky = defineParam({ ...light, id: 'light.landShadowSky', label: 'Land shadow: share of sky light taken', default: 0.48, min: 0, max: 0.85, step: 0.01 })
/**
 * Share of the light from below a full land shadow takes, by day (#1842). That light is mostly the sun thrown back by the
 * ground, and the ground at the foot of a shaded wall lies in the same shade. Left whole, steep rock had half its light from
 * there and stood out bright and warm in its hill's shade each morning. Not all of it goes: sunlit land farther off still shines in.
 */
export const landShadowGround = defineParam({ ...light, id: 'light.landShadowGround', label: 'Land shadow: share of light from below taken', default: 0.7, min: 0, max: 0.95, step: 0.01 })
/** The sea in a land shadow keeps this share of its body colour: its sunlit scattering is gone, the sky's reflection is not. */
export const LAND_SHADE_SEA = 0.5
/** The least height a shadow's top fades over, metres: under it the cells show as steps along an edge. */
export const LAND_SOFT_LEAST = 5
/** The most a land shadow takes of the sun, whatever the sliders and the look say: shade is never black. */
export const LAND_SHADOW_MOST = 0.97

/**
 * How much of the sun a land shadow takes, 0 to LAND_SHADOW_MOST. `lightY` is the sine of the
 * light's height: the shadow fades out as the light sets, when the whole world is in the
 * planet's own shadow. Anything not finite reads as no shadow.
 */
export function landShadowAmount(on: number, strength: number, lightY: number, lookScale = 1): number {
  if (!(on > 0) || !(lightY > 0)) return 0
  const up = Math.min(1, lightY / 0.03)
  const amount = strength * lookScale * up * up * (3 - 2 * up)
  return Number.isFinite(amount) ? Math.min(LAND_SHADOW_MOST, Math.max(0, amount)) : 0
}

/** The height over which a shadow's top fades, for an edge `metres` wide along the ground under a light at `lightY`. */
export function landShadowSoftHeight(metres: number, lightY: number): number {
  const y = Math.min(1, Math.max(0, Number.isFinite(lightY) ? lightY : 0))
  const pitch = y / Math.sqrt(Math.max(1e-6, 1 - y * y))
  const soft = metres * pitch
  return Number.isFinite(soft) ? Math.min(14, Math.max(LAND_SOFT_LEAST, soft)) : LAND_SOFT_LEAST
}

/** The edge field (shadeEdge) is the shadow's signed clearance held within this many metres of the ground either way. */
export const LAND_EDGE_REACH = 4
/** Shares of the edge's span between which the ground goes from sunlight to shade. Above 0: lit ground is never shaded. */
export const LAND_EDGE_FROM = 0.25, LAND_EDGE_TO = 1
/**
 * The clearance, metres, over which a shadow's edge on the ground goes from sunlight to shade,
 * for an edge `metres` wide along the ground under a light at `lightY`: a shadow's top falls
 * by the light's pitch for every metre along the ground.
 */
export function landEdgeSpan(metres: number, lightY: number): number {
  const y = Math.min(1, Math.max(0, Number.isFinite(lightY) ? lightY : 0))
  const span = metres * 0.4 * y / Math.sqrt(Math.max(1e-6, 1 - y * y))
  return Number.isFinite(span) ? Math.min(LAND_EDGE_REACH * 0.8, Math.max(0.5, span)) : 0.5
}
const ramp = (from: number, to: number, x: number) => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t) }
/**
 * Share of sunlight at a point `height` high over coarse ground `ground`, where the edge field
 * reads `edge` (the shadow's signed clearance smoothed over the cells round about, shadeEdge),
 * the shadow stands `clearance` over the ground and its edge spans `span` metres of clearance.
 */
export function landSunlightAt(edge: number, clearance: number, ground: number, height: number, soft: number, amount: number, span = 1): number {
  const under = ramp(0, Math.max(1e-3, soft), clearance + soft - Math.max(height - ground, 0))
  return 1 - amount * ramp(LAND_EDGE_FROM * span, LAND_EDGE_TO * span, edge) * under
}
/**
 * The same at any point (x, z) of a wrapping tile `size` metres across, between the middles of its cells as the
 * texture is filtered: what the shaders work out, for a reader off the GPU. `cellAt` gives one cell (sampleShadeGround's
 * order) as `landSunlightAt` takes it: its edge field, the shadow's clearance and the coarse ground.
 */
export function landSunlightOver(
  cellAt: (index: number) => readonly [edge: number, clearance: number, ground: number],
  cells: number, size: number, x: number, z: number, height: number, soft: number, amount: number, span: number,
): number {
  const u = (x / size + 0.5) * cells - 0.5, v = (z / size + 0.5) * cells - 0.5
  const column = Math.floor(u), row = Math.floor(v)
  const wrap = (n: number) => ((n % cells) + cells) % cells
  let edge = 0, clearance = 0, ground = 0
  for (const j of [0, 1]) for (const i of [0, 1]) {
    const share = Math.abs(1 - i - (u - column)) * Math.abs(1 - j - (v - row))
    const cell = cellAt(wrap(row + j) * cells + wrap(column + i))
    edge += cell[0] * share
    clearance += cell[1] * share
    ground += cell[2] * share
  }
  return landSunlightAt(edge, clearance, ground, height, soft, amount, span)
}

// What surfaces read. One world is drawn at a time: its shade publishes itself here, so the
// sea, the sun's shadow node and anything else can ask without being handed an Environment.
const blank = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType)
blank.name = 'Terrain shade stand-in'
// Match the real terrainShade map's filtering and wrapping so Three.js WebGPU compiles
// textureSampleLevel() rather than unfiltered integer textureLoad() before publish() runs (#809).
blank.wrapS = blank.wrapT = THREE.RepeatWrapping
blank.magFilter = blank.minFilter = THREE.LinearFilter
blank.generateMipmaps = false
blank.needsUpdate = true
const published = { amount: 0, sky: 0, ground: 0, soft: 4, span: 1, invSize: 1 / 2048, blend: 1 }
let activeUpload: ((renderer: unknown) => boolean) | null = null
/** Also lends its sampler to the ground's other fields that repeat and filter alike (core/sharedSampler.ts). */
export const landMap = texture(blank) as N

/** Current published terrain shade texture (or its 1x1 stand-in before the first world publishes). */
export function getLandShadowMap(): THREE.Texture {
  return landMap.value as THREE.Texture
}
const landAmount = uniform(0).setGroup(renderGroup).onRenderUpdate(() => published.amount) as N
const landSky = uniform(0).setGroup(renderGroup).onRenderUpdate(() => published.sky) as N
const landGround = uniform(0).setGroup(renderGroup).onRenderUpdate(() => published.ground) as N
const landSoft = uniform(4).setGroup(renderGroup).onRenderUpdate(() => published.soft) as N
const landInvSoft = uniform(0.25).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, published.soft)) as N
const landInvSize = uniform(1 / 2048).setGroup(renderGroup).onRenderUpdate(() => published.invSize) as N
/** 0 at the sweep before (red, green), 1 at the latest (blue, alpha): the shadow's place between them now. */
const landBlend = uniform(1).setGroup(renderGroup).onRenderUpdate((frame: { renderer?: unknown }) => {
  if (activeUpload && frame?.renderer) activeUpload(frame.renderer)
  return published.blend
}) as N
const landInvSpan = uniform(1).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, published.span)) as N
const LAND_EDGE_INV_SPAN = 1 / (LAND_EDGE_TO - LAND_EDGE_FROM)
/** The shadow now from a texel: x its top, y its edge field. Both change evenly between two sweeps, so the mix is where the shadow is. */
const landCellNow = (cell: N): N => mix(cell.rg, cell.ba, landBlend)

/** The fog and sky use the same interpolated shadow height from one packed texel. */
export function terrainShadeCeiling(map: N, uv: N): N {
  const cell = map.sample(uv).level(float(0)).toVar()
  return mix(cell.r, cell.b, landBlend)
}

/** The land shadow's strength now, 0 when off: a uniform for a shader to skip the lookup with. */
export const landShadowNow: N = landAmount
const landShadeF16 = wgslFn(`
fn landShadeF16(
  cell : vec4<f32>, blendIn : f32, height : f32,
  soft : f32, invSoft : f32, invSpan : f32
) -> f32 {
  let b = f16(blendIn);
  let cellEdge = mix(f16(cell.g), f16(cell.a), b);
  let e = clamp((cellEdge * f16(invSpan) - ${LAND_EDGE_FROM.toFixed(4)}h) * ${LAND_EDGE_INV_SPAN.toFixed(4)}h, 0.0h, 1.0h);
  if (e <= 0.001h) {
    return 0.0;
  }
  var edge : f16 = 1.0h;
  if (e < 1.0h) {
    edge = e * e * (3.0h - e * 2.0h);
  }
  let cellTop = mix(cell.r, cell.b, blendIn);
  let u = f16(clamp((cellTop + soft - height) * invSoft, 0.0, 1.0));
  var under : f16 = 1.0h;
  if (u < 1.0h) {
    under = u * u * (3.0h - u * 2.0h);
  }
  return f32(edge * under);
}
`)

/**
 * Share of the sun reaching a point of the flat world (positionWorld; curve.ts bends only what
 * is projected): 1 in sunlight, 1 - strength deep in a land shadow. One texture read.
 */
export function landSunlight(world: N): N {
  const sample = landMap.sample(world.xz.mul(landInvSize).add(0.5)).level(float(0))
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return float(1).sub(landAmount.mul(landShadeF16({
        cell: sample, blendIn: landBlend, height: world.y, soft: landSoft, invSoft: landInvSoft, invSpan: landInvSpan,
      })))
    }
    return float(1).sub(landAmount.mul(landShadeOf(landCellNow(sample), world.y)))
  })()
}
const landShadeFn = Fn(([cellTop, cellEdge, height, soft, invSoft, invSpan]: [N, N, N, N, N, N]) => {
  const out = float(0).toVar()
  const e = clamp(cellEdge.mul(invSpan).sub(LAND_EDGE_FROM).mul(LAND_EDGE_INV_SPAN), 0, 1).toVar()
  // Skip clearance Hermite on open sunlit cells (~80% of daytime terrain).
  If(e.greaterThan(0.001), () => {
    const edge = float(1).toVar()
    If(e.lessThan(1), () => { edge.assign(e.mul(e).mul(float(3).sub(e.mul(2)))) })
    const u = clamp(cellTop.add(soft).sub(height).mul(invSoft), 0, 1).toVar()
    const under = float(1).toVar()
    If(u.lessThan(1), () => { under.assign(u.mul(u).mul(float(3).sub(u.mul(2)))) })
    out.assign(edge.mul(under))
  })
  return out
}, { cellTop: 'float', cellEdge: 'float', height: 'float', soft: 'float', invSoft: 'float', invSpan: 'float', return: 'float' })

/**
 * 0 in sunlight to 1 in shade, from the shadow now (its top, its edge field) and a height
 * (landSunlightAt, in the shader). The top is the ground and the clearance together, so a point
 * at or under the coarse ground reads as on it, as landSunlightAt has it.
 */
const landShadeOf = (now: N, height: N): N => landShadeFn(now.x, now.y, height, landSoft, landInvSoft, landInvSpan)

// The same lookup at the surface being drawn, as one node: the sun's shadow and the sky's light
// both read it, and a shader that uses both reads the texture once. Guarded behind landAmount /
// landSky so night frames and presets without land shadows skip the texture read completely.
export const landShadeHere = Fn((_: unknown[], builder: N) => {
  const useF16 = useShaderF16(builder)
  if (useF16) enableF16(builder)
  const shade = float(0).toVar()
  If(landAmount.greaterThan(0.001).or(landSky.greaterThan(0.001)), () => {
    const raw = landMap.sample(positionWorld.xz.mul(landInvSize).add(0.5)).level(float(0))
    if (useF16) {
      shade.assign(landShadeF16({
        cell: raw, blendIn: landBlend, height: positionWorld.y, soft: landSoft, invSoft: landInvSoft, invSpan: landInvSpan,
      }))
    } else {
      const cell = landCellNow(raw).toVar()
      shade.assign(landShadeOf(cell, positionWorld.y))
    }
  })
  return shade
})().toVar()
/** Share of the sun reaching the surface being drawn, for the sun's shadow node. */
export const landSunlightHere: N = float(1).sub(landAmount.mul(landShadeHere))
/** Share of the sky's light reaching the surface being drawn, for the hemisphere light. */
export const landSkylightHere: N = float(1).sub(landSky.mul(landShadeHere))
/** Share of the light from below reaching it, for the hemisphere light's ground colour. Always 1 at night, whose shade is the owner's choice (#1844). */
export const landGroundlightHere: N = float(1).sub(landGround.mul(landShadeHere))

/** Ground heights at cell centres over a wrapping tile `size` metres across, centred on the origin. */
export function sampleShadeGround(ground: { size: number; heightAt(x: number, z: number): number }, cells = SHADE_CELLS, out = new Float32Array(cells * cells)): Float32Array {
  const step = ground.size / cells, half = ground.size * 0.5, start = 0.5 * step - half
  for (let j = 0; j < cells; j++) {
    const z = start + j * step, row = j * cells
    for (let i = 0; i < cells; i++) {
      const h = ground.heightAt(start + i * step, z)
      out[row + i] = Number.isFinite(h) ? h : 0
    }
  }
  return out
}

/**
 * The shadow height over every cell for a light in direction `light` (toward it, any length).
 * `invRadius` is 1 / the planet's drawn radius, 0 on a flat world. A light at or below the
 * horizon, or a broken direction, shades nothing: the result is the ground itself.
 * `out` and `travel` (metres from the land that cast each cell's shadow) are reused if given.
 * `signed` takes how far the shadow passes over each cell's ground, metres: negative where it
 * passes under, on lit ground. It changes evenly as the light turns, which `out` (never under
 * the ground) does not at a shadow's edge.
 */
export function sweepTerrainShade(
  ground: Float32Array, cells: number, size: number, light: { x: number; y: number; z: number }, invRadius = 0,
  out = new Float32Array(cells * cells), travel = new Float32Array(cells * cells), signed = new Float32Array(cells * cells),
): Float32Array {
  out.set(ground)
  travel.fill(0)
  signed.fill(-LAND_EDGE_REACH)
  const flat = Math.hypot(light.x, light.z)
  if (!(light.y > 1e-4) || !(flat > 1e-5) || !Number.isFinite(flat + light.y)) return out
  const pitch = light.y / flat
  const ux = light.x / flat, uz = light.z / flat
  // Sweep along the axis the light leans most along, so the cell toward the sun is one column
  // (or row) on and at most one cell aside.
  const alongX = Math.abs(ux) >= Math.abs(uz)
  const lead = alongX ? ux : uz, side = (alongX ? uz : ux) / Math.abs(lead)
  const toward = lead > 0 ? 1 : -1
  const length = (size / cells) * Math.hypot(1, side)
  const curve = Number.isFinite(invRadius) && invRadius > 0 ? invRadius / 2 : 0
  // Hoist constant step floor/fraction and incremental curve drop out of the 2 * cells^2 inner loop.
  const sideFloor = Math.floor(side)
  const f = side - sideFloor
  const dropBase = length * pitch + length * length * curve
  const curve2L = 2 * length * curve
  const isPow2 = (cells & (cells - 1)) === 0
  const mask = cells - 1
  const shift = isPow2 ? (Math.clz32(cells) ^ 31) : 0
  const totalPasses = cells * 2
  // Start anywhere and go round twice: the first lap seeds each cell, the second brings in
  // shadows that crossed the tile's edge. The curve's climb keeps a shadow short of a lap.
  // Specialize power-of-two grids (SHADE_CELLS = 256) outside the inner loops to drop 4 branches/cell.
  let a = toward > 0 ? cells - 1 : 0
  if (alongX) {
    if (isPow2) {
      a = (a - toward) & mask
      for (let n = 1; n < totalPasses; n++) {
        const from = (a + toward) & mask
        for (let b = 0; b < cells; b++) {
          const b0Raw = b + sideFloor
          const i0 = ((b0Raw & mask) << shift) + from
          const i1 = (((b0Raw + 1) & mask) << shift) + from
          const t0 = travel[i0], o0 = out[i0]
          const walked = t0 + (travel[i1] - t0) * f
          const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
          const i = (b << shift) + a
          const g = ground[i]
          signed[i] = shade - g
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
        }
        a = (a - toward) & mask
      }
    } else {
      a = ((a - toward) % cells + cells) % cells
      for (let n = 1; n < totalPasses; n++) {
        const from = ((a + toward) % cells + cells) % cells
        for (let b = 0; b < cells; b++) {
          const b0Raw = b + sideFloor
          const b0 = ((b0Raw % cells) + cells) % cells
          const b1 = (((b0Raw + 1) % cells) + cells) % cells
          const i0 = b0 * cells + from
          const i1 = b1 * cells + from
          const t0 = travel[i0], o0 = out[i0]
          const walked = t0 + (travel[i1] - t0) * f
          const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
          const i = b * cells + a
          const g = ground[i]
          signed[i] = shade - g
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
        }
        a = ((a - toward) % cells + cells) % cells
      }
    }
  } else if (isPow2) {
    a = (a - toward) & mask
    for (let n = 1; n < totalPasses; n++) {
      const fromRow = ((a + toward) & mask) << shift
      const aRow = a << shift
      for (let b = 0; b < cells; b++) {
        const b0Raw = b + sideFloor
        const i0 = fromRow + (b0Raw & mask)
        const i1 = fromRow + ((b0Raw + 1) & mask)
        const t0 = travel[i0], o0 = out[i0]
        const walked = t0 + (travel[i1] - t0) * f
        const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
        const i = aRow + b
        const g = ground[i]
        signed[i] = shade - g
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
      }
      a = (a - toward) & mask
    }
  } else {
    a = ((a - toward) % cells + cells) % cells
    for (let n = 1; n < totalPasses; n++) {
      const from = ((a + toward) % cells + cells) % cells
      const fromRow = from * cells
      const aRow = a * cells
      for (let b = 0; b < cells; b++) {
        const b0Raw = b + sideFloor
        const b0 = ((b0Raw % cells) + cells) % cells
        const b1 = (((b0Raw + 1) % cells) + cells) % cells
        const i0 = fromRow + b0
        const i1 = fromRow + b1
        const t0 = travel[i0], o0 = out[i0]
        const walked = t0 + (travel[i1] - t0) * f
        const shade = o0 + (out[i1] - o0) * f - dropBase - walked * curve2L
        const i = aRow + b
        const g = ground[i]
        signed[i] = shade - g
          if (shade > g) { out[i] = shade; travel[i] = walked + length } else { out[i] = g; travel[i] = 0 }
      }
      a = ((a - toward) % cells + cells) % cells
    }
  }
  return out
}

/** How far the shadow stands clear of each cell's ground, never negative: what blurShade smooths for the shadow's top. */
export function shadeClearance(shade: Float32Array, ground: Float32Array, out: Float32Array): Float32Array {
  for (let i = 0; i < out.length; i++) { const clear = shade[i] - ground[i]; out[i] = clear > 0 ? clear : 0 }
  return out
}
/**
 * The edge field before smoothing: the shadow's signed clearance over each cell (sweepTerrainShade's
 * `signed`), held within LAND_EDGE_REACH of the ground either way. Near a shadow's edge it rises
 * and falls evenly as the light turns, so the place it crosses nothing, the edge, moves evenly
 * too: mixing two sweeps of it moves the edge, where mixing two shares of shadow would fade one
 * edge out and another in. Anything not finite reads as lit.
 */
export function shadeEdge(signed: Float32Array, out: Float32Array): Float32Array {
  for (let i = 0; i < out.length; i++) { const c = signed[i]; out[i] = c > -LAND_EDGE_REACH ? (c < LAND_EDGE_REACH ? c : LAND_EDGE_REACH) : -LAND_EDGE_REACH }
  return out
}

/** One 1-2-1 pass each way round the wrapping tile, in place. */
export function blurPass(out: Float32Array, cells: number, scratch: Float32Array): Float32Array {
  const last = cells - 1
  for (let j = 0; j < cells; j++) {
    const row = j * cells
    if (last === 0) {
      scratch[row] = out[row]
    } else {
      scratch[row] = (out[row + last] + 2 * out[row] + out[row + 1]) * 0.25
      for (let i = 1; i < last; i++) {
        const idx = row + i
        scratch[idx] = (out[idx - 1] + 2 * out[idx] + out[idx + 1]) * 0.25
      }
      scratch[row + last] = (out[row + last - 1] + 2 * out[row + last] + out[row]) * 0.25
    }
  }
  for (let j = 0; j < cells; j++) {
    const rowUp = (j === 0 ? last : j - 1) * cells
    const rowMid = j * cells
    const rowDn = (j === last ? 0 : j + 1) * cells
    for (let i = 0; i < cells; i++) {
      out[rowMid + i] = (scratch[rowUp + i] + 2 * scratch[rowMid + i] + scratch[rowDn + i]) * 0.25
    }
  }
  return out
}

/** Precomputed IEEE-754 float32 -> float16 tables matching THREE.DataUtils.toHalfFloat bit-for-bit without per-element store-forwarding stalls. */
const HALF_BASE = new Uint32Array(512)
const HALF_SHIFT = new Uint8Array(512)
for (let i = 0; i < 256; i++) {
  const e = i - 127
  if (e < -24) {
    HALF_BASE[i] = 0x0000; HALF_BASE[i | 0x100] = 0x8000
    HALF_SHIFT[i] = 24; HALF_SHIFT[i | 0x100] = 24
  } else if (e < -14) {
    HALF_BASE[i] = 0x0400 >> (-e - 14); HALF_BASE[i | 0x100] = (0x0400 >> (-e - 14)) | 0x8000
    HALF_SHIFT[i] = -e - 1; HALF_SHIFT[i | 0x100] = -e - 1
  } else if (e <= 15) {
    HALF_BASE[i] = (e + 15) << 10; HALF_BASE[i | 0x100] = ((e + 15) << 10) | 0x8000
    HALF_SHIFT[i] = 13; HALF_SHIFT[i | 0x100] = 13
  } else if (e < 128) {
    HALF_BASE[i] = 0x7c00; HALF_BASE[i | 0x100] = 0xfc00
    HALF_SHIFT[i] = 24; HALF_SHIFT[i | 0x100] = 24
  } else {
    HALF_BASE[i] = 0x7c00; HALF_BASE[i | 0x100] = 0xfc00
    HALF_SHIFT[i] = 13; HALF_SHIFT[i | 0x100] = 13
  }
}

/** Two consecutive 1-2-1 passes fused into one exact separable 5-tap [1, 4, 6, 4, 1] / 16 pass, halving memory traffic. */
function blurPassTwice(out: Float32Array, cells: number, scratch: Float32Array): Float32Array {
  if (cells < 4) {
    blurPass(out, cells, scratch)
    return blurPass(out, cells, scratch)
  }
  const last = cells - 1
  const last2 = cells - 2
  for (let j = 0; j < cells; j++) {
    const row = j * cells
    scratch[row] = (out[row + last2] + 4 * out[row + last] + 6 * out[row] + 4 * out[row + 1] + out[row + 2]) * 0.0625
    scratch[row + 1] = (out[row + last] + 4 * out[row] + 6 * out[row + 1] + 4 * out[row + 2] + out[row + 3]) * 0.0625
    for (let i = 2; i < last2; i++) {
      const idx = row + i
      scratch[idx] = (out[idx - 2] + 4 * out[idx - 1] + 6 * out[idx] + 4 * out[idx + 1] + out[idx + 2]) * 0.0625
    }
    scratch[row + last2] = (out[row + last2 - 2] + 4 * out[row + last2 - 1] + 6 * out[row + last2] + 4 * out[row + last] + out[row]) * 0.0625
    scratch[row + last] = (out[row + last2 - 1] + 4 * out[row + last2] + 6 * out[row + last] + 4 * out[row] + out[row + 1]) * 0.0625
  }
  for (let j = 0; j < cells; j++) {
    const rM2 = (j < 2 ? j + cells - 2 : j - 2) * cells
    const rM1 = (j === 0 ? last : j - 1) * cells
    const r0 = j * cells
    const rP1 = (j === last ? 0 : j + 1) * cells
    const rP2 = (j >= last2 ? j - last2 : j + 2) * cells
    for (let i = 0; i < cells; i++) {
      out[r0 + i] = (scratch[rM2 + i] + 4 * scratch[rM1 + i] + 6 * scratch[r0 + i] + 4 * scratch[rP1 + i] + scratch[rP2 + i]) * 0.0625
    }
  }
  return out
}

/**
 * For surfaces, over every cell and smoothed with a 1-2-1 pass each way, twice, round the
 * wrapping tile: how far the shadow stands clear of the ground (shade - ground, never
 * negative), or given the sweep's `signed` the edge field (shadeEdge). The cells are metres
 * across: unsmoothed, the edge of a shadow follows them in steps.
 */
export function blurShade(shade: Float32Array, ground: Float32Array, cells: number, signed: Float32Array | false = false, out = new Float32Array(cells * cells), scratch = new Float32Array(cells * cells)): Float32Array {
  if (signed) shadeEdge(signed, out); else shadeClearance(shade, ground, out)
  return blurPassTwice(out, cells, scratch)
}

export interface TerrainShade {
  /**
   * The shadow texture and 1 / the world's size, for a shader: uv = xz * invSize + 0.5. Read it
   * through `ceiling` or the land shadow's own nodes: a texel holds two sweeps.
   */
  readonly map: N
  readonly invSize: N
  /** Uniform holding the highest shadow ceiling currently in the map (metres), for early-out guards. */
  readonly maxCeilingU: N
  /** Highest shadow ceiling currently in the map (metres). */
  readonly maxCeiling: number
  /** The height of the shadow's top over a point of the flat world now, for lit air. One texture read. */
  ceiling(world: N): N
  /** Bring the shade up to date for this light. Cheap when nothing has moved; one stage of a sweep a frame when it has. */
  refresh(light: THREE.Vector3Like, immediate?: boolean): void
  /**
   * Once a frame: set how strongly the land shadow falls on surfaces under this light, and
   * keep the shade current while it does. With the switch off nothing is swept. `day` is 1 under the sun and 0 under
   * the moon or the stars, where the light from below stays whole.
   */
  cast(light: THREE.Vector3Like, handover?: number, immediate?: boolean, day?: number): void
  /** The shares of the sun's light, the sky's and the light from below that the land's shadow leaves at a point, as surfaces there are drawn now. It sweeps nothing: for one reading, not for every frame. */
  lightLeft(at: THREE.Vector3Like): { readonly sun: number; readonly sky: number; readonly ground: number }
  /** The land's heights at cell centres (sampleShadeGround), `cells` across, sampled again when the land changes: `version` counts that. For the sky's own shade (skyShade.ts). */
  heights(): { readonly data: Float32Array; readonly cells: number; readonly version: number }
  /** Sweeps so far, for checks. */
  readonly sweeps: number
  /** For checks: the texture's half floats (top and edge field of the sweep before, then of the latest) and where between them the shadow is, 0 to 1. */
  readonly state: { readonly data: Uint16Array; readonly blend: number; readonly sweeping: boolean; readonly work: Readonly<ShadeWork> }
  /** Flush pending dirty 32x32 tiles directly to the GPU texture on WebGPU; returns true when WebGPU partial uploads are active. */
  upload(renderer: unknown): boolean
  dispose(): void
}

/** What `TerrainShade.upload` needs of Three's WebGPU backend (other backends fall back to full uploads). */
interface ShadeWebGPUBackend {
  isWebGPUBackend?: boolean
  device?: { queue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } }
  has?(object: object): boolean
  get?(object: object): { texture?: GPUTexture }
}

/** Tile side (texels) for partial WebGPU uploads: 32 texels * 8 bytes/texel (rgba16float) = 256-byte exact alignment. */
const SHADE_TILE = 32
const SHADE_TILES = SHADE_CELLS / SHADE_TILE

/** What the shade has cost on the main thread, for measurement: milliseconds in all, the frames that did any, and the most in one frame. */
export interface ShadeWork { ms: number; frames: number; most: number }

/** The stages of a sweep, one a frame: none costs more than one pass over the grid. */
const STAGES = 4
/** Calls closer together than this, milliseconds, are the same frame's (the fog and the land shadow both ask). */
const SAME_FRAME_MS = 3

export function createTerrainShade(terrain: Pick<Terrain, 'size' | 'heightAt' | 'onRegenerate'>): TerrainShade {
  const cells = SHADE_CELLS, count = cells * cells
  // Two sweeps in one texture, mixed by landBlend. Red and green: the shadow's top (the ground
  // and the smoothed clearance over it) and the edge field (shadeEdge, smoothed), of the sweep
  // before. Blue and alpha: the same of the latest.
  const data = new Uint16Array(count * 4)
  const tex = new THREE.DataTexture(data, cells, cells, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.name = 'Terrain shade height'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = tex.minFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  stampSwappableTexture(tex)
  const invSize = uniform(1 / 2048) as N
  const ground = new Float32Array(count), shade = new Float32Array(count), travel = new Float32Array(count)
  const clear = new Float32Array(count), edge = new Float32Array(count), signed = new Float32Array(count), scratch = new Float32Array(count)
  const topBuf = new Float32Array(count)
  const topU32 = new Uint32Array(topBuf.buffer)
  const edgeU32 = new Uint32Array(edge.buffer)
  // The next texture is put together here over the stages and copied in whole, so a frame never draws half a sweep.
  const staged = new Uint16Array(count * 4)
  const data32 = new Uint32Array(data.buffer)
  const staged32 = new Uint32Array(staged.buffer)
  const dirtyTiles = new Uint8Array(SHADE_TILES * SHADE_TILES)
  // Scratch buffer sized for 2D coalesced dirty tile rects so vertical + horizontal runs pack into one writeTexture.
  const tileScratch = new Uint32Array(count * 2)
  let dirtyCount = 0
  let partialActive = false
  let uploadedGpuTex: GPUTexture | null = null
  const writeDest = { texture: null as unknown as GPUTexture, origin: { x: 0, y: 0 } }
  const writeLayout = { offset: 0, bytesPerRow: 0, rowsPerImage: SHADE_TILE }
  const writeSize = { width: 0, height: SHADE_TILE }
  const swept = new THREE.Vector3(), sweeping = new THREE.Vector3(), dir = new THREE.Vector3()
  let sweptCurve = -1, sweepingCurve = 0
  let groundStale = true, sweptVersion = -1, sweeps = 0
  const heights = { data: ground, cells, version: 0 }
  let stagedMax = 260, liveMax = 260
  const maxCeilingU = uniform(260) as N
  // stage 0: no sweep under way. 1 to STAGES: the stage to do next. STAGES + 1: staged, waiting for the blend to finish.
  let stage = 0, stagedAt = -Infinity, startedAt = -Infinity, blendFrom = -Infinity, blendMs = BLEND_MS_LEAST, blend = 1
  const spent: ShadeWork = { ms: 0, frames: 0, most: 0 }
  const tally = (from: number) => { const ms = performance.now() - from; spent.ms += ms; spent.frames++; if (ms > spent.most) spent.most = ms }
  const unsubscribe = terrain.onRegenerate?.(() => { groundStale = true }) ?? (() => {})
  const sampled = () => {
    if (groundStale && terrain.size > 0) { sampleShadeGround(terrain, cells, ground); invSize.value = 1 / terrain.size; groundStale = false; heights.version++ }
    return heights
  }
  const map = texture(tex) as N
  landMap.value = tex

  const upload = (renderer: unknown): boolean => {
    const backend = (renderer as { backend?: ShadeWebGPUBackend } | null)?.backend
    const queue = backend?.isWebGPUBackend ? backend.device?.queue : undefined
    if (!queue || !backend?.has?.(tex)) return false
    const gpuTex = backend.get?.(tex)?.texture
    if (!gpuTex) return false
    if (!partialActive) {
      // Three either already uploaded `tex` or will upload the pending `tex.needsUpdate` this frame.
      uploadedGpuTex = gpuTex
      partialActive = true
      dirtyTiles.fill(0)
      dirtyCount = 0
      return true
    }
    if (gpuTex !== uploadedGpuTex) {
      uploadedGpuTex = gpuTex
      dirtyTiles.fill(1)
      dirtyCount = SHADE_TILES * SHADE_TILES
    }
    if (dirtyCount === 0) return true
    writeDest.texture = gpuTex
    if (dirtyCount === SHADE_TILES * SHADE_TILES) {
      dirtyTiles.fill(0)
      dirtyCount = 0
      writeDest.origin.x = 0
      writeDest.origin.y = 0
      writeLayout.offset = 0
      writeLayout.bytesPerRow = cells * 8
      writeLayout.rowsPerImage = cells
      writeSize.width = cells
      writeSize.height = cells
      queue.writeTexture(writeDest, data, writeLayout, writeSize)
      return true
    }
    const rowWords = cells * 2
    for (let ty = 0; ty < SHADE_TILES; ty++) {
      const rowBase = ty * SHADE_TILES
      let tx = 0
      while (tx < SHADE_TILES) {
        if (!dirtyTiles[rowBase + tx]) { tx++; continue }
        const startTx = tx
        while (tx < SHADE_TILES && dirtyTiles[rowBase + tx]) tx++
        let endTy = ty + 1
        while (endTy < SHADE_TILES) {
          const nextBase = endTy * SHADE_TILES
          let allDirty = true
          for (let x = startTx; x < tx; x++) {
            if (!dirtyTiles[nextBase + x]) { allDirty = false; break }
          }
          if (!allDirty) break
          endTy++
        }
        for (let y = ty; y < endTy; y++) {
          const b = y * SHADE_TILES
          for (let x = startTx; x < tx; x++) dirtyTiles[b + x] = 0
        }
        const spanTiles = tx - startTx
        const spanRows = endTy - ty
        const spanTexels = spanTiles * SHADE_TILE
        const spanHeight = spanRows * SHADE_TILE
        const y0 = ty * SHADE_TILE
        writeDest.origin.x = startTx * SHADE_TILE
        writeDest.origin.y = y0
        writeLayout.rowsPerImage = spanHeight
        writeSize.width = spanTexels
        writeSize.height = spanHeight
        if (spanTiles === SHADE_TILES) {
          writeLayout.offset = y0 * cells * 8
          writeLayout.bytesPerRow = cells * 8
          queue.writeTexture(writeDest, data, writeLayout, writeSize)
        } else {
          const spanWords = spanTexels * 2
          const xWord0 = startTx * SHADE_TILE * 2
          for (let r = 0; r < spanHeight; r++) {
            const srcOff = (y0 + r) * rowWords + xWord0
            tileScratch.set(data32.subarray(srcOff, srcOff + spanWords), r * spanWords)
          }
          writeLayout.offset = 0
          writeLayout.bytesPerRow = spanTexels * 8
          queue.writeTexture(writeDest, tileScratch.subarray(0, spanWords * spanHeight), writeLayout, writeSize)
        }
      }
    }
    dirtyCount = 0
    return true
  }
  activeUpload = upload

  /** One stage of the sweep toward `sweeping`. */
  const work = () => {
    if (stage === 1) sweepTerrainShade(ground, cells, terrain.size, sweeping, sweepingCurve, shade, travel, signed)
    else if (stage === 2) blurPassTwice(shadeClearance(shade, ground, clear), cells, scratch)
    else if (stage === 3) blurPassTwice(shadeEdge(signed, edge), cells, scratch)
    else if (stage === 4) {
      // The latest becomes the one before; the new sweep takes its place.
      // Write top heights into a contiguous Float32Array first, then convert both channels to
      // half-float via Uint32Array views to avoid 131k DataUtils.toHalfFloat store-forwarding stalls.
      let mx = -1e9
      for (let i = 0; i < count; i++) {
        let h = ground[i] + clear[i]
        if (h > mx) mx = h
        if (h > 65504) h = 65504
        else if (h < -65504) h = -65504
        else if (!(h === h)) h = 0
        topBuf[i] = h
      }
      for (let i = 0, o = 0; i < count; i++, o += 4) {
        staged[o] = data[o + 2]
        staged[o + 1] = data[o + 3]
        const fh = topU32[i]
        const eh = (fh >>> 23) & 0x1ff
        staged[o + 2] = HALF_BASE[eh] + ((fh & 0x007fffff) >>> HALF_SHIFT[eh])
        const fe = edgeU32[i]
        const ee = (fe >>> 23) & 0x1ff
        staged[o + 3] = HALF_BASE[ee] + ((fe & 0x007fffff) >>> HALF_SHIFT[ee])
      }
      stagedMax = Number.isFinite(mx) && mx > -1e8 ? mx : 260
    }
    stage++
  }
  /** Show what is staged: the blend starts again from the sweep before. `whole` shows the new sweep at once. */
  const show = (now: number, whole: boolean) => {
    if (whole) for (let o = 0; o < staged.length; o += 4) { staged[o] = staged[o + 2]; staged[o + 1] = staged[o + 3] }
    if (partialActive) {
      if (whole) {
        data32.set(staged32)
        dirtyTiles.fill(1)
        dirtyCount = SHADE_TILES * SHADE_TILES
      } else {
        const rowWords = cells * 2
        const tileWords = SHADE_TILE * 2
        for (let ty = 0; ty < SHADE_TILES; ty++) {
          const y0 = ty * SHADE_TILE
          const tileRowBase = ty * SHADE_TILES
          for (let tx = 0; tx < SHADE_TILES; tx++) {
            const xWord0 = tx * tileWords
            let changed = false
            for (let r = 0; r < SHADE_TILE; r++) {
              const off = (y0 + r) * rowWords + xWord0
              const end = off + tileWords
              for (let k = off; k < end; k++) {
                const v = staged32[k]
                if (data32[k] !== v) {
                  data32[k] = v
                  changed = true
                }
              }
            }
            if (changed && !dirtyTiles[tileRowBase + tx]) {
              dirtyTiles[tileRowBase + tx] = 1
              dirtyCount++
            }
          }
        }
      }
    } else {
      data32.set(staged32)
      tex.needsUpdate = true
    }
    liveMax = whole ? stagedMax : Math.max(liveMax, stagedMax)
    maxCeilingU.value = liveMax
    swept.copy(sweeping); sweptCurve = sweepingCurve; sweeps++
    stage = 0
    blendFrom = now; blend = whole ? 1 : 0
  }

  return {
    map,
    invSize,
    maxCeilingU,
    get maxCeiling() { return liveMax },
    ceiling(world: N): N {
      return terrainShadeCeiling(map, world.xz.mul(invSize).add(0.5))
    },
    heights: sampled,
    get sweeps() { return sweeps },
    get state() { return { data, blend, sweeping: stage > 0, work: spent } },
    refresh(light, immediate = false) {
      if (!(terrain.size > 0)) return
      dir.set(light.x, light.y, light.z)
      if (!(dir.lengthSq() > 1e-12)) return
      dir.normalize()
      const now = performance.now()
      const curve = curveFactor()
      // A new world or a changed planet is swept whole and shown at once: there is nothing to glide from.
      const land = sampled()
      const changedMode = (curve > 0) !== ((stage > 0 ? sweepingCurve : sweptCurve) > 0)
      if (immediate || land.version !== sweptVersion || changedMode) {
        sweptVersion = land.version
        sweeping.copy(dir); sweepingCurve = curve
        for (stage = 1; stage <= STAGES;) work()
        show(now, true)
        startedAt = stagedAt = now
        published.blend = blend
        longFrames.end('weather.terrainShade', now)
        return
      }
      if (blend < 1) blend = Math.min(1, Math.max(0, (now - blendFrom) / blendMs))
      published.blend = blend
      // The fog and the land shadow both ask each frame: the second asking does no more work.
      if (now - stagedAt < SAME_FRAME_MS) return
      if (stage === 0) {
        const step = resweepStep(dir.y)
        // Flight changes the drawn radius continuously. Finish the current
        // staged sweep and blend to the next instead of restarting every frame.
        if ((curve === sweptCurve && dir.dot(swept) >= Math.cos((step.degrees * Math.PI) / 180)) || now - startedAt < step.ms) return
        // The blend takes as long as the light took to move a step, so the shadow arrives as the next sweep is ready.
        blendMs = Math.min(BLEND_MS_MOST, Math.max(BLEND_MS_LEAST, now - startedAt))
        sweeping.copy(dir); sweepingCurve = curve; startedAt = now
        stage = 1
      }
      if (stage <= STAGES) { work(); stagedAt = now; tally(now); longFrames.end('weather.terrainShade', now); return }
      // Staged. It is shown when the shadow has arrived at the latest sweep, never part way: no jump.
      if (blend >= 1) { show(now, false); published.blend = blend; stagedAt = now; tally(now); longFrames.end('weather.terrainShade', now) }
    },
    cast(light, handover = 1, immediate = false, day = 1) {
      const y = light.y / (Math.hypot(light.x, light.y, light.z) || 1)
      // `handover` (skyMath.lightHandover) is 0 as the moon takes over the light, when its height jumps from under
      // the horizon to high in the sky: the shade, and the sky light it takes, start from nothing (#415).
      published.amount = terrain.size > 0 ? landShadowAmount(landShadow.value, landShadowStrength.value, y, shaftLook().land) * Math.min(1, Math.max(0, handover)) : 0
      // The sky's share follows the sun's: it goes as the shadow does, and is never more than it.
      published.sky = published.amount * Math.min(1, Math.max(0, landShadowSky.value) / Math.max(0.05, landShadowStrength.value))
      published.ground = published.amount * day * Math.min(1, Math.max(0, landShadowGround.value) / Math.max(0.05, landShadowStrength.value))
      if (!(published.amount > 0)) return
      published.soft = landShadowSoftHeight(landShadowSoftness.value, y)
      published.span = landEdgeSpan(landShadowSoftness.value, y)
      published.invSize = 1 / terrain.size
      this.refresh(light, immediate)
    },
    lightLeft(at) {
      const { amount, sky, ground: below, soft, span, invSize } = published
      if (!(amount > 0)) return { sun: 1, sky: 1, ground: 1 }
      const between = (o: number) => {
        const before = THREE.DataUtils.fromHalfFloat(data[o])
        return before + (THREE.DataUtils.fromHalfFloat(data[o + 2]) - before) * published.blend
      }
      // A texel holds the shadow's top: its clearance is what that stands over the cell's own ground.
      const shade = 1 - landSunlightOver(i => [between(i * 4 + 1), Math.max(0, between(i * 4) - ground[i]), ground[i]],
        cells, 1 / invSize, at.x, at.z, at.y, soft, 1, span)
      return { sun: 1 - amount * shade, sky: 1 - sky * shade, ground: 1 - below * shade }
    },
    upload,
    dispose() {
      unsubscribe()
      if (activeUpload === upload) activeUpload = null
      if (landMap.value === tex) { landMap.value = blank; published.amount = 0; published.sky = 0; published.ground = 0; published.blend = 1 }
      deferTextureDispose(tex)
    },
  }
}
