/**
 * The water at a place (#563): which water owns a point, where its surface is, how deep it is there and
 * how its waves move, for any point and any camera, at any altitude, the sea and a lake alike.
 *
 * The owner, 17 December 2026: "We should not use any specialized paths, logic, etc., for the sea as
 * opposed to an alpine lake ... We absolutely need transparency, ordering, diffraction, etc. to function
 * correctly through all water, moving or still at any altitude." A canopy under a lake 50 m above the sea
 * was split against the sea's surface, so it drew after the lake untouched by it.
 *
 * The data is the water field the terrain builds with the level map (weather/waterLevelMap.ts): per 4 m
 * cell, the owning water's level and its depth there, carried two cells past every shore. A point's level
 * and depth are blended from the four cells round it, by hand from whole-texel loads, so a river's level
 * slopes smoothly cell to cell and no device needs float filtering. A point is wet only where that
 * blended depth is above zero: a dry bank or ridge whose ground stands above the water beside it reads
 * dry, however near the water. The surface is the level plus the waves of the body's kind, shoaled by
 * depth exactly as the physics floats on them (liquidWaves.ts): the sea's swell and surf, or the inland
 * chop. Where sea and inland cells meet (a river mouth) the two blend by their share of the four cells.
 *
 * Limits, stated so they are not mistaken for parity: the drawn water adds detail and ripples the
 * physics does not have, so a fragment within those few centimetres of the drawn surface can sit on
 * the other side of it; and a body narrower than a cell, or two bodies closer than a cell, blend.
 */
import { Fn, If, float, floor, int, ivec2, renderGroup, select, sin, uniform, vec2, vec4 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { FIELD_DRY, FIELD_SEA_OFFSET, waterField, waterFieldTex } from '../weather/waterLevelMap'
import { liquidShoal, liquidWaveOffset, liquidWaves, type LiquidBody } from './liquidWaves'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const SEA_BODY: LiquidBody = { kind: 'sea', liquid: 'water', frozen: false }
export const INLAND_BODY: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }

/** What the field says about one place. */
export interface LocalWaterField {
  /** True where the blended depth is above zero. */
  wet: boolean
  /** The owning water's rest level, metres (the blend of the cells round the point). */
  level: number
  /** The water's depth at rest here, metres; negative on dry ground beside water. */
  depth: number
  /** Share of the four cells that are the sea, 0 to 1. */
  sea: number
}
const DRY: LocalWaterField = { wet: false, level: -Infinity, depth: -1e4, sea: 0 }

/** The field at flat world (x, z) on the CPU: the same four cells and weights the shader blends. */
export function localWaterFieldAt(x: number, z: number, out: LocalWaterField = { wet: false, level: 0, depth: 0, sea: 0 }): LocalWaterField {
  if (!waterField.live) return Object.assign(out, DRY)
  const res = waterField.res, size = waterField.size
  const data = waterField.texture.image.data as Float32Array
  const u = (x / size + 0.5) * res - 0.5, v = (z / size + 0.5) * res - 0.5
  const i0 = Math.floor(u), j0 = Math.floor(v), fx = u - i0, fz = v - j0
  let sum = 0, level = 0, depth = 0, sea = 0
  for (let k = 0; k < 4; k++) {
    const di = k & 1, dj = k >> 1
    const w = (di ? fx : 1 - fx) * (dj ? fz : 1 - fz)
    const i = (((i0 + di) % res) + res) % res, j = (((j0 + dj) % res) + res) % res
    const raw = data[(j * res + i) * 2]
    if (!(raw > FIELD_DRY / 2) || w <= 0) continue
    const isSea = raw > FIELD_SEA_OFFSET / 2
    sum += w
    level += w * (isSea ? raw - FIELD_SEA_OFFSET : raw)
    depth += w * data[(j * res + i) * 2 + 1]
    sea += isSea ? w : 0
  }
  if (sum < 1e-6) return Object.assign(out, DRY)
  out.level = level / sum; out.depth = depth / sum; out.sea = sea / sum
  out.wet = out.depth > 0
  return out
}

const fieldScratch: LocalWaterField = { wet: false, level: 0, depth: 0, sea: 0 }
/**
 * The water a point belongs to: its body (the sea or inland water, by the larger share of the cells round
 * it) and its rest level. `body` null on dry ground, beside water included, and with no field live.
 */
export function localWaterAt(x: number, z: number): { body: LiquidBody | null; level: number } {
  const w = localWaterFieldAt(x, z, fieldScratch)
  if (!w.wet) return { body: null, level: -Infinity }
  return { body: w.sea >= 0.5 ? SEA_BODY : INLAND_BODY, level: w.level }
}

/** The water's surface over (x, z) now on the CPU, the physics' own waves: -Infinity where dry. */
export function localSurfaceAt(x: number, z: number, scratch: LocalWaterField = { wet: false, level: 0, depth: 0, sea: 0 }): number {
  const w = localWaterFieldAt(x, z, scratch)
  if (!w.wet) return -Infinity
  const sea = w.sea > 0 ? liquidWaveOffset(SEA_BODY, x, z, w.depth) : 0
  const inland = w.sea < 1 ? liquidWaveOffset(INLAND_BODY, x, z, w.depth) : 0
  return w.level + inland + (sea - inland) * w.sea
}

// --- GPU ------------------------------------------------------------------------------------------------
const fieldVec = new THREE.Vector4(0, 1, 0, -1e9)
/** (live 0|1, cells per side, 1 / tile size, highest level in the field). */
export const waterFieldParams: N = uniform(fieldVec).setGroup(renderGroup).onRenderUpdate(() => {
  fieldVec.set(waterField.live ? 1 : 0, waterField.res, waterField.size > 0 ? 1 / waterField.size : 0, waterField.maxLevel)
  return fieldVec
})

/** The inland chop's components (kx, kz, phase, amplitude) and its shoaling, refreshed once a frame. */
const INLAND_COMPONENTS = 4
const inlandVecs = Array.from({ length: INLAND_COMPONENTS }, () => new THREE.Vector4())
const inlandShoalVec = new THREE.Vector3(3.6, 0.35, 0.3)
const seaShoalVec = new THREE.Vector3(3.6, 0.35, 0.3)
let wavesFrame = -1
function syncWaves(frame?: { frameId?: number }): void {
  const fid = frame?.frameId ?? -1
  if (fid >= 0 && fid === wavesFrame) return
  wavesFrame = fid
  const f = liquidWaves(INLAND_BODY)
  for (let i = 0; i < INLAND_COMPONENTS; i++) {
    const c = f.components[i]
    if (c) inlandVecs[i].set(c.kx, c.kz, c.phase, c.amplitude)
    else inlandVecs[i].set(0, 0, 0, 0)
  }
  inlandShoalVec.set(f.shoalDepth, f.shoalFloor, f.shoalLip)
  const s = liquidWaves(SEA_BODY)
  seaShoalVec.set(s.shoalDepth, s.shoalFloor, s.shoalLip)
}
const inlandWave = inlandVecs.map((v) => uniform(v).setGroup(renderGroup).onRenderUpdate((frame) => { syncWaves(frame); return v }))
export const inlandShoal: N = uniform(inlandShoalVec).setGroup(renderGroup).onRenderUpdate((frame) => { syncWaves(frame); return inlandShoalVec })
export const seaShoal: N = uniform(seaShoalVec).setGroup(renderGroup).onRenderUpdate((frame) => { syncWaves(frame); return seaShoalVec })

// Pure laid-out helpers (no closed-over uniforms or textures, so three may share one body across
// materials): emitted once per shader however many split callers inline the reader.
const shoalFn = Fn(([depth, p]: [N, N]) => {
  const lipU = depth.div(p.z).clamp(0, 1)
  const deepU = depth.div(p.x).clamp(0, 1)
  const lip = lipU.mul(lipU).mul(float(3).sub(lipU.mul(2)))
  const deep = deepU.mul(deepU).mul(float(3).sub(deepU.mul(2)))
  return select(depth.greaterThan(0), lip.mul(p.y.add(float(1).sub(p.y).mul(deep))), float(0))
}).setLayout({ name: 'waterFieldShoal', type: 'float', inputs: [{ name: 'depth', type: 'float' }, { name: 'p', type: 'vec3' }] })

/** liquidShoal in a shader: `p` is (deep depth, floor share, lip depth). */
export function shoalNode(depth: N, p: N): N {
  return shoalFn(depth, p)
}

/** One field cell's share of the blend: vec4(weight if it holds water, weighted level, weighted depth, weighted sea). */
const cellShareFn = Fn(([texel, w]: [N, N]) => {
  const out = vec4(0).toVar()
  If(texel.x.greaterThan(FIELD_DRY / 2), () => {
    const isSea = texel.x.greaterThan(FIELD_SEA_OFFSET / 2).toFloat()
    out.assign(vec4(w, w.mul(texel.x.sub(isSea.mul(FIELD_SEA_OFFSET))), w.mul(texel.y), w.mul(isSea)))
  })
  return out
}).setLayout({ name: 'waterFieldCell', type: 'vec4', inputs: [{ name: 'texel', type: 'vec2' }, { name: 'w', type: 'float' }] })

/** The four cells' shares summed into vec4(wet, level, depth, sea share). */
const blendFn = Fn(([acc]: [N]) => {
  const out = vec4(0, -1e6, -1e4, 0).toVar()
  If(acc.x.greaterThan(1e-6), () => {
    const d = acc.z.div(acc.x)
    out.assign(vec4(d.greaterThan(0).toFloat(), acc.y.div(acc.x), d, acc.w.div(acc.x)))
  })
  return out
}).setLayout({ name: 'waterFieldBlend', type: 'vec4', inputs: [{ name: 'acc', type: 'vec4' }] })

/** One travelling sine (kx, kz, phase, amplitude) at `xz`. */
const chopSlotFn = Fn(([xz, u]: [N, N]) => u.w.mul(sin(u.x.mul(xz.x).add(u.y.mul(xz.y)).add(u.z))))
  .setLayout({ name: 'waterFieldChop', type: 'float', inputs: [{ name: 'xz', type: 'vec2' }, { name: 'u', type: 'vec4' }] })

/**
 * The water field at flat world `xz`: vec4(wet 0|1, rest level, depth, sea share). Four whole-texel loads,
 * blended by hand. Inline in the caller's Fn. (0, -1e6, -1e4, 0) where the field holds no water.
 */
export function localWaterNode(xz: N): N {
  const out = vec4(0, -1e6, -1e4, 0).toVar()
  If(waterFieldParams.x.greaterThan(0.5), () => {
    const res = waterFieldParams.y
    const uv = xz.mul(waterFieldParams.z).add(0.5).mul(res).sub(0.5).toVar()
    const base = floor(uv).toVar()
    const f = uv.sub(base).toVar()
    const wrapped = base.sub(floor(base.div(res)).mul(res)).toVar()
    const i0 = int(wrapped.x), j0 = int(wrapped.y), r = int(res)
    const i1 = i0.add(1).mod(r), j1 = j0.add(1).mod(r)
    const gx = float(1).sub(f.x), gz = float(1).sub(f.y)
    const acc = cellShareFn(waterFieldTex.load(ivec2(i0, j0)).xy, gx.mul(gz))
      .add(cellShareFn(waterFieldTex.load(ivec2(i1, j0)).xy, f.x.mul(gz)))
      .add(cellShareFn(waterFieldTex.load(ivec2(i0, j1)).xy, gx.mul(f.y)))
      .add(cellShareFn(waterFieldTex.load(ivec2(i1, j1)).xy, f.x.mul(f.y)))
    out.assign(blendFn(acc))
  })
  return out
}

/** The inland chop above the rest level at `xz`, unshoaled: four travelling sines. Inline in a Fn. */
export function inlandChopNode(xz: N): N {
  let sum: N = chopSlotFn(xz, inlandWave[0])
  for (let i = 1; i < INLAND_COMPONENTS; i++) sum = sum.add(chopSlotFn(xz, inlandWave[i]))
  return sum
}

/** The sea's swell and surf above its level at `xz` (sideOfSurface.ts registers it; 0 until then). */
let seaWaveNode: (xz: N, level: N) => N = () => float(0)
export function setSeaWaveNode(fn: (xz: N, level: N) => N): void { seaWaveNode = fn }

/**
 * The water's surface height over flat world `xz`, given the field there (`localWaterNode`). The sea's
 * share takes its swell and surf, the inland share its chop, each shoaled by the depth. Inline in a Fn.
 */
export function localSurfaceHeightNode(xz: N, water: N, seaWave: (xz: N, level: N) => N = seaWaveNode): N {
  const h = water.y.toVar()
  const inland = float(0).toVar(), sea = float(0).toVar()
  If(water.w.lessThan(0.9999), () => {
    inland.assign(inlandChopNode(xz).mul(shoalNode(water.z, inlandShoal)))
  })
  If(water.w.greaterThan(0.0001), () => {
    sea.assign(seaWave(xz, water.y).mul(shoalNode(water.z, seaShoal)))
  })
  h.addAssign(inland.add(sea.sub(inland).mul(water.w)))
  return h
}

/**
 * The surface of the water at flat world `xz`: vec2(wet 0|1, surface height). Where dry the height is
 * -1e6 (any point there is in the air). Inline in the caller's Fn.
 */
export function localSurfaceNode(xzFlat: N): N {
  const out = vec2(0, -1e6).toVar()
  const water = localWaterNode(xzFlat).toVar()
  If(water.x.greaterThan(0.5), () => { out.assign(vec2(1, localSurfaceHeightNode(xzFlat, water))) })
  return out
}

/** For tests: the uniforms the field reader holds. */
export const localSurfaceNodes = { waterFieldParams, inlandShoal, seaShoal, inlandWave }
