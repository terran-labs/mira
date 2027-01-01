/**
 * The shade of solid things in the caustics (#1085): the bright network under water is sunlight, so a
 * floe, a deck or a bridge between a patch of bed and the sun takes it away there.
 *
 * Anything that hangs over water registers itself once (`registerSunCover`) as flat rounded pieces: an
 * outline and the height of its underside. Near the camera every piece is drawn on the CPU into a
 * 64 by 64 map of 2 m cells, not where the piece is but where the sunlight that would meet it enters
 * the water. A lit pixel follows its own refracted ray up to the surface and reads the map there once.
 *
 * A cell holds the distance to the nearest piece's edge, not whether it is covered. That is what keeps
 * a 2 m cell from showing: the edge between cells is a straight line, and a pixel far below a floe can
 * soften it over metres while one just under a deck keeps it close.
 *
 * The map is a corner of the cave sky access texture (caves/skyAccessNodes.ts COVER_BLOCK), which every
 * shader that draws caustics already reads, so it adds no texture to any of them. With nothing
 * registered near the camera the read is skipped on a uniform.
 *
 * Not covered: a solid's own sides, and what stands on the bed. A column's shade is thinner than a cell.
 */
import { DataTexture, DataUtils, HalfFloatType, NearestFilter, RGBAFormat, Vector2, Vector3, Vector4, type WebGPURenderer } from 'three/webgpu'
import { Fn, If, float, renderGroup, smoothstep, uniform } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { COVER_BLOCK, coverBlockEpoch, coverTexel, ensureCoverBlock, writeCoverBlock } from '../terrain/caves/skyAccessNodes'

type N = any // TSL node

/** How much of the caustics a solid overhead takes away: 1 all of it, 0 off. */
export const waterCausticCover = defineParam({ id: 'water.causticCover', label: 'Shade under decks and ice', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })

/** Metres a cell covers, so the map is COVER_BLOCK * COVER_CELL = 128 m across, centred on the camera. */
export const COVER_CELL = 2
/** Metres from the camera where the shade starts to fade out and where it is gone, inside the map's edge. */
const FADE_FROM = 46, FADE_TO = 60
/** Metres either side of an edge the map tells apart. The softest edge a pixel asks for must fit in it. */
const EDGE_RANGE = 6
/** Half the width of a shade's soft edge, metres: close under the solid, and more for each metre below it. */
const SOFT_NEAR = 0.5, SOFT_PER_METRE = 0.14, SOFT_MOST = 5
/** Seconds between redraws while something registered moves. A floe drifts 8 cm in it. */
const MOVE_EVERY = 0.25
/** Water bends the sun's ray to three quarters of its sideways part. */
const REFRACTION = 0.75

/**
 * Add one piece: `outline` is x, z pairs of a convex polygon in either winding (two points are a line,
 * one a spot), grown by `grow` metres all round, with its underside at world height `underside`. The
 * outline is scaled, turned and moved to (x, z); by default it is already in world metres.
 */
export type AddCover = (outline: ArrayLike<number>, grow: number, underside: number, x?: number, z?: number, turn?: number, scale?: number) => void
export interface SunCoverSource {
  /** True for what drifts: its pieces are asked for again a few times a second. */
  moves?: boolean
  pieces(add: AddCover): void
}

const sources = new Set<SunCoverSource>()
let revision = 0

/**
 * Give something solid over water its shade in the caustics. One call where it is built, before play;
 * call what it returns when it goes. What does not move and has changed must register again.
 */
export function registerSunCover(source: SunCoverSource): () => void {
  ensureCoverBlock()
  sources.add(source)
  revision++
  return () => { if (sources.delete(source)) revision++ }
}

const CELLS = COVER_BLOCK * COVER_BLOCK
/** Metres inside the nearest edge (negative outside), and metres its underside lies below the level the map was drawn for. */
const inside = new Float32Array(CELLS), under = new Float32Array(CELLS)
const texels = new Uint16Array(CELLS * 4)
let scratch: DataTexture | null = null
const BLOCK_AT = new Vector3(0, 0, 0)

/** (x and z of the first cell's centre, the water level it was drawn for, strength). */
const mapValue = new Vector4()
/** The ray's sideways metres per metre of depth, and the camera the map follows: a reflection's own camera may stand elsewhere. */
const slopeValue = new Vector2(), eyeValue = new Vector2()
const mapU: N = uniform(mapValue).setGroup(renderGroup).onRenderUpdate(() => mapValue)
const slopeU: N = uniform(slopeValue).setGroup(renderGroup).onRenderUpdate(() => slopeValue)
const eyeU: N = uniform(eyeValue).setGroup(renderGroup).onRenderUpdate(() => eyeValue)

/**
 * The share of the caustics left at a wet world position, 0 to 1. Exactly 1 with nothing over the water
 * near the camera. Inlined in each shader for the same reason as `caveSkyAccess`.
 */
export const sunCoverLight = (p: N): N => Fn(() => {
  const light = float(1).toVar()
  If(mapU.w.greaterThan(0.001), () => {
    const depth = mapU.z.sub(p.y).toVar()
    // Where the light that reaches this point came in through the surface.
    const entry = p.xz.add(slopeU.mul(depth)).toVar()
    const away = entry.sub(eyeU).toVar()
    const far2 = away.dot(away).toVar()
    // The map is drawn for one water level. A river bed above it is another water's: it takes no shade from here.
    If(far2.lessThan(FADE_TO * FADE_TO).and(depth.greaterThan(0)), () => {
      // An explicit level: this branch differs between pixels.
      const cell = coverTexel(entry.sub(mapU.xy).div(COVER_CELL)).toConst()
      const gap = depth.sub(cell.y).toVar()
      If(cell.x.greaterThan(0).and(gap.greaterThan(0.1)), () => {
        const soft = gap.min(depth).mul(SOFT_PER_METRE).add(SOFT_NEAR).min(SOFT_MOST).toVar()
        const shade = smoothstep(soft.negate(), soft, cell.x.sub(EDGE_RANGE))
          .mul(smoothstep(0.1, 0.9, gap))
          .mul(float(1).sub(smoothstep(FADE_FROM, FADE_TO, far2.sqrt())))
        light.assign(float(1).sub(shade.mul(mapU.w)))
      })
    })
  })
  return light
})()

/** Metres (x, z) lies inside a convex outline of world points; negative outside it. */
function insideOutline(o: Float64Array, n: number, x: number, z: number): number {
  if (n === 1) return -Math.hypot(x - o[0], z - o[1])
  let best = Infinity, left = false, right = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = o[j * 2], az = o[j * 2 + 1], ex = o[i * 2] - ax, ez = o[i * 2 + 1] - az, px = x - ax, pz = z - az
    const len2 = ex * ex + ez * ez
    const t = len2 > 0 ? Math.min(1, Math.max(0, (px * ex + pz * ez) / len2)) : 0
    const dx = px - ex * t, dz = pz - ez * t
    best = Math.min(best, dx * dx + dz * dz)
    const side = ex * pz - ez * px
    if (side > 0) left = true
    else if (side < 0) right = true
  }
  return n > 2 && !(left && right) ? Math.sqrt(best) : -Math.sqrt(best)
}

let moved = new Float64Array(64)
const drawn = { x: NaN, z: NaN, level: NaN, slopeX: NaN, slopeZ: NaN, revision: -1, epoch: -1, since: 0, any: false }

/** Draw every registered piece near the camera for this sun. Returns whether any of them touched the map. */
function draw(camX: number, camZ: number, level: number, sun: { x: number; y: number; z: number }, size: number): boolean {
  inside.fill(-EDGE_RANGE)
  under.fill(0)
  let any = false
  const airSlope = 1 / Math.max(0.2, sun.y)
  const add: AddCover = (outline, grow, underside, x = 0, z = 0, turn = 0, scale = 1) => {
    const n = outline.length >> 1
    if (n === 0 || !Number.isFinite(underside + grow + x + z)) return
    if (moved.length < n * 2) moved = new Float64Array(n * 2)
    // Under water the piece meets the light that entered toward the sun from it; one in the air shades
    // the water away from the sun.
    const depth = level - underside
    const shiftX = depth > 0 ? slopeValue.x * depth : sun.x * airSlope * depth
    const shiftZ = depth > 0 ? slopeValue.y * depth : sun.z * airSlope * depth
    const c = Math.cos(turn) * scale, s = Math.sin(turn) * scale
    let midX = 0, midZ = 0
    for (let i = 0; i < n; i++) {
      const lx = outline[i * 2], lz = outline[i * 2 + 1]
      midX += (moved[i * 2] = x + lx * c - lz * s + shiftX) / n
      midZ += (moved[i * 2 + 1] = z + lx * s + lz * c + shiftZ) / n
    }
    // Every image of the wrapping world but the camera's own is out of reach.
    const imageX = size > 0 ? camX + wrapDelta(camX, midX, size) - midX : 0
    const imageZ = size > 0 ? camZ + wrapDelta(camZ, midZ, size) - midZ : 0
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let i = 0; i < n; i++) {
      const wx = moved[i * 2] += imageX, wz = moved[i * 2 + 1] += imageZ
      x0 = Math.min(x0, wx); x1 = Math.max(x1, wx); z0 = Math.min(z0, wz); z1 = Math.max(z1, wz)
    }
    const reach = grow + EDGE_RANGE
    const i0 = Math.max(0, Math.ceil((x0 - reach - mapValue.x) / COVER_CELL)), i1 = Math.min(COVER_BLOCK - 1, Math.floor((x1 + reach - mapValue.x) / COVER_CELL))
    const j0 = Math.max(0, Math.ceil((z0 - reach - mapValue.y) / COVER_CELL)), j1 = Math.min(COVER_BLOCK - 1, Math.floor((z1 + reach - mapValue.y) / COVER_CELL))
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.min(EDGE_RANGE, insideOutline(moved, n, mapValue.x + i * COVER_CELL, mapValue.y + j * COVER_CELL) + grow)
      const at = j * COVER_BLOCK + i
      if (d <= -EDGE_RANGE) continue
      any = true
      // Under two pieces at once the higher one shades everything below it. Elsewhere the nearer edge counts.
      if (d > 0 && inside[at] > 0) under[at] = Math.min(under[at], depth)
      else if (d > inside[at]) under[at] = depth
      inside[at] = Math.max(inside[at], d)
    }
  }
  for (const source of sources) source.pieces(add)
  return any
}

/**
 * Keep the map with the camera, once a frame. Redrawn when the camera crosses into another cell, the sun
 * or the water level has moved enough to see, something registered or left, or a moving piece is due.
 * `level` is the height of the water that carries the caustics, below -1e8 with none.
 */
export function syncSunCover(renderer: WebGPURenderer | undefined, dt: number, camX: number, camZ: number, level: number, sun: { x: number; y: number; z: number }, size: number): void {
  const strength = waterCausticCover.value
  if (sources.size === 0 || !(strength > 0) || !(level > -1e8) || !Number.isFinite(camX + camZ)) { mapValue.w = 0; return }
  eyeValue.set(camX, camZ)
  drawn.since += Number.isFinite(dt) ? dt : 0
  const cellX = Math.floor(camX / COVER_CELL), cellZ = Math.floor(camZ / COVER_CELL)
  const wide = Math.min(0.99, Math.hypot(sun.x, sun.z)) * REFRACTION
  const bend = REFRACTION / Math.sqrt(1 - wide * wide)
  const slopeX = sun.x * bend, slopeZ = sun.z * bend
  let due = cellX !== drawn.x || cellZ !== drawn.z || revision !== drawn.revision || coverBlockEpoch() !== drawn.epoch
    || !(Math.abs(level - drawn.level) < 0.4) || !(Math.abs(slopeX - drawn.slopeX) + Math.abs(slopeZ - drawn.slopeZ) < 0.01)
  if (!due && drawn.since >= MOVE_EVERY) for (const source of sources) if (source.moves) { due = true; break }
  if (due) {
    drawn.x = cellX; drawn.z = cellZ; drawn.level = level; drawn.slopeX = slopeX; drawn.slopeZ = slopeZ
    drawn.revision = revision; drawn.epoch = coverBlockEpoch(); drawn.since = 0
    slopeValue.set(slopeX, slopeZ)
    mapValue.x = (cellX - COVER_BLOCK / 2) * COVER_CELL; mapValue.y = (cellZ - COVER_BLOCK / 2) * COVER_CELL; mapValue.z = level
    drawn.any = draw(camX, camZ, level, sun, size)
    if (drawn.any) send(renderer)
  }
  mapValue.w = drawn.any ? strength : 0
}

function send(renderer: WebGPURenderer | undefined): void {
  for (let i = 0; i < CELLS; i++) {
    texels[i * 4] = DataUtils.toHalfFloat(inside[i] + EDGE_RANGE)
    texels[i * 4 + 1] = DataUtils.toHalfFloat(Math.max(-30, under[i]))
  }
  const atlas = writeCoverBlock(texels)
  if (!atlas) return
  // Before the renderer has started there is no copy to make: the texture's first upload carries the block.
  if (!renderer?.initialized) { atlas.needsUpdate = true; return }
  if (!scratch) {
    scratch = new DataTexture(texels, COVER_BLOCK, COVER_BLOCK, RGBAFormat, HalfFloatType)
    scratch.name = 'Caustic shade block'
    scratch.magFilter = scratch.minFilter = NearestFilter
    scratch.generateMipmaps = false
  }
  scratch.needsUpdate = true
  renderer.copyTextureToTexture(scratch, atlas, null, BLOCK_AT)
}

/** The shade the shaders read at a wet point, worked out on the CPU from the drawn map (tests and tools): 0 open, 1 fully shaded. */
export function sunCoverAt(x: number, y: number, z: number): number {
  if (!(mapValue.w > 0)) return 0
  const depth = mapValue.z - y
  if (!(depth > 0)) return 0
  const entryX = x + slopeValue.x * depth, entryZ = z + slopeValue.y * depth
  const fx = (entryX - mapValue.x) / COVER_CELL, fz = (entryZ - mapValue.y) / COVER_CELL
  const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j
  if (i < 0 || j < 0 || i >= COVER_BLOCK - 1 || j >= COVER_BLOCK - 1) return 0
  const at = (a: Float32Array): number => {
    const k = j * COVER_BLOCK + i
    return (a[k] * (1 - u) + a[k + 1] * u) * (1 - v) + (a[k + COVER_BLOCK] * (1 - u) + a[k + COVER_BLOCK + 1] * u) * v
  }
  const step = (from: number, to: number, value: number): number => { const t = Math.min(1, Math.max(0, (value - from) / (to - from))); return t * t * (3 - 2 * t) }
  const d = at(inside), gap = depth - at(under)
  if (d <= -EDGE_RANGE || gap <= 0.1) return 0
  const soft = Math.min(SOFT_MOST, Math.min(gap, depth) * SOFT_PER_METRE + SOFT_NEAR)
  const far = Math.hypot(entryX - eyeValue.x, entryZ - eyeValue.y)
  return step(-soft, soft, d) * step(0.1, 0.9, gap) * (1 - step(FADE_FROM, FADE_TO, far)) * mapValue.w
}
