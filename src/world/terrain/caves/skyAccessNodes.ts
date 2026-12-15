/**
 * Sky access (#715, skyAccess.ts) in the shaders: one small texture holding every cavern's plan
 * grid, and the few caverns nearest the camera as uniforms.
 *
 * The texture is two half floats a cell (passage distance, the hill's height over the cell), all
 * of a world's grids packed in rows. It is built once when a world is built, under the entry
 * cover, and swapped in by value: a texture node's value changing is a bind group change, never a
 * shader or pipeline build. With no cavern near the camera the slot count is 0 and every lit pixel
 * skips the whole lookup on a uniform branch; the same shader runs either way, on WebGPU and on
 * WebGL 2 alike, because the count is a uniform value and not part of the shader's source.
 *
 * Cost per lit pixel near a cave, for each of the `ACCESS_SLOTS` slots in use: a plan transform
 * and box test (about a dozen ALU) and, only inside that cave's box, one filtered texture read.
 * Evaluated once per pixel and shared by the sky light, the sky reflection, the night key and the
 * fog (terminatorNodes.ts caches it per shader build).
 */
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGFormat, Vector2, Vector4, ClampToEdgeWrapping } from 'three/webgpu'
import { Fn, If, exp, float, max, min, renderGroup, texture, uniform, uniformArray, vec2 } from 'three/tsl'
import { wrapDelta } from '../../../../shared/wrap'
import { ACCESS_CELL, ROOF_SKIN, caveFalloff, caveFloor, type AccessGrid } from './skyAccessParams'

type N = any // TSL node

/** Caverns the shaders look at, nearest the camera first. Fixed: changing it would change every lit shader. */
export const ACCESS_SLOTS = 3
/** Atlas width in texels; rows grow as needed. */
const ATLAS_WIDTH = 1024
/** Empty texels between grids so filtering never reads a neighbour's cells. */
const PAD = 1

const blank = new DataTexture(new Uint16Array(2), 1, 1, RGFormat, HalfFloatType)
blank.name = 'Cave sky access (none)'
blank.needsUpdate = true
const atlasNode: N = texture(blank)

const slotA = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const slotB = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const slotC = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const live = { count: 0, invSize: new Vector2(1, 1) }

/** (origin x, origin z, dir x, dir z) in the camera's world image. */
const aU: N = (uniformArray(slotA, 'vec4') as N).setGroup(renderGroup)
/** (s0, t0, base y, 0). */
const bU: N = (uniformArray(slotB, 'vec4') as N).setGroup(renderGroup)
/** (texel u0, texel v0, ns, nt). */
const cU: N = (uniformArray(slotC, 'vec4') as N).setGroup(renderGroup)
const countU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => live.count)
const invSizeU: N = uniform(live.invSize).setGroup(renderGroup)
const falloffU: N = uniform(caveFalloff.value).setGroup(renderGroup).onRenderUpdate(() => caveFalloff.value)
const floorU: N = uniform(caveFloor.value).setGroup(renderGroup).onRenderUpdate(() => Math.min(1, Math.max(0, caveFloor.value)))

interface Placed { grid: AccessGrid; u0: number; v0: number }
let placed: Placed[] = []
let worldSize = 0

/**
 * Pack a world's grids into the texture. Call while the world is being built (covered). Returns
 * the texture's bytes, for the build report.
 */
export function setSkyAccessGrids(grids: readonly AccessGrid[], size: number): number {
  worldSize = size
  placed = []
  live.count = 0
  if (grids.length === 0) {
    if (atlasNode.value !== blank) { const old = atlasNode.value as DataTexture; atlasNode.value = blank; old.dispose() }
    live.invSize.set(1, 1)
    return 0
  }
  // Shelf packing, tallest first.
  const order = grids.map((g, i) => i).sort((a, b) => grids[b].nt - grids[a].nt)
  let x = 0, y = 0, shelf = 0
  const width = Math.max(ATLAS_WIDTH, ...grids.map(g => g.ns + PAD))
  const at: { u0: number; v0: number }[] = new Array(grids.length)
  for (const i of order) {
    const g = grids[i]
    if (x + g.ns + PAD > width) { x = 0; y += shelf; shelf = 0 }
    at[i] = { u0: x, v0: y }
    x += g.ns + PAD
    shelf = Math.max(shelf, g.nt + PAD)
  }
  const height = y + shelf
  const data = new Uint16Array(width * height * 2)
  const h = DataUtils.toHalfFloat
  for (let i = 0; i < grids.length; i++) {
    const g = grids[i], { u0, v0 } = at[i]
    for (let j = 0; j < g.nt; j++) for (let k = 0; k < g.ns; k++) {
      const src = j * g.ns + k, dst = ((v0 + j) * width + u0 + k) * 2
      data[dst] = h(g.d[src])
      data[dst + 1] = h(g.roof[src])
    }
    placed.push({ grid: g, u0, v0 })
  }
  const tex = new DataTexture(data, width, height, RGFormat, HalfFloatType)
  tex.name = 'Cave sky access'
  tex.magFilter = LinearFilter
  tex.minFilter = LinearFilter
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping
  tex.generateMipmaps = false
  tex.needsUpdate = true
  const old = atlasNode.value as DataTexture
  atlasNode.value = tex
  if (old !== blank) old.dispose()
  live.invSize.set(1 / width, 1 / height)
  return data.byteLength
}

const order: { p: Placed; d: number; ox: number; oz: number }[] = []
/**
 * Choose the caverns nearest the camera for the shaders, each at its image nearest the camera on
 * the wrapping world. Once a frame after the camera has moved; a few multiplies a cavern.
 */
export function followSkyAccess(camX: number, camZ: number): void {
  if (placed.length === 0) { live.count = 0; return }
  order.length = 0
  for (const p of placed) {
    const g = p.grid
    const dx = worldSize > 0 ? wrapDelta(camX, g.centreX, worldSize) : g.centreX - camX
    const dz = worldSize > 0 ? wrapDelta(camZ, g.centreZ, worldSize) : g.centreZ - camZ
    // The image of the grid nearest the camera: shift its origin by the same wrap.
    const shiftX = camX + dx - g.centreX, shiftZ = camZ + dz - g.centreZ
    order.push({ p, d: Math.hypot(dx, dz) - g.radius, ox: g.x + shiftX, oz: g.z + shiftZ })
  }
  order.sort((a, b) => a.d - b.d)
  const n = Math.min(ACCESS_SLOTS, order.length)
  for (let i = 0; i < n; i++) {
    const { p, ox, oz } = order[i], g = p.grid
    slotA[i].set(ox, oz, g.dirX, g.dirZ)
    slotB[i].set(g.s0, g.t0, g.baseY, 0)
    slotC[i].set(p.u0, p.v0, g.ns, g.nt)
  }
  live.count = n
}

/** For tests and the diagnostics report: slots in use now. */
export function skyAccessSlotsInUse(): number { return live.count }

const INV_CELL = 1 / ACCESS_CELL

/**
 * Sky access at a world position (flat world, before curve.ts bends it), 0 to 1. Exactly 1 with no
 * cavern near the camera or anywhere outside a cave.
 */
export const caveSkyAccess = Fn(([world]: [N]) => {
  const out = float(1).toVar()
  If(countU.greaterThan(0.5), () => {
    for (let k = 0; k < ACCESS_SLOTS; k++) {
      If(countU.greaterThan(k + 0.5), () => {
        const a = aU.element(k), b = bU.element(k), c = cU.element(k)
        const dx = world.x.sub(a.x), dz = world.z.sub(a.y)
        const s = dx.mul(a.z).add(dz.mul(a.w))
        const t = dz.mul(a.z).sub(dx.mul(a.w))
        const fi = s.sub(b.x).mul(INV_CELL).toVar(), fj = t.sub(b.y).mul(INV_CELL).toVar()
        const inside = fi.greaterThanEqual(0).and(fj.greaterThanEqual(0)).and(fi.lessThanEqual(c.z.sub(1))).and(fj.lessThanEqual(c.w.sub(1)))
        If(inside, () => {
          // Texel centres sit at (u0 + i + 0.5): reading at the cell's fraction filters between cells.
          const uv = vec2(c.x.add(fi).add(0.5), c.y.add(fj).add(0.5)).mul(invSizeU)
          // An explicit level: a filtered read inside a branch that differs between pixels must not need derivatives.
          const cell = atlasNode.sample(uv).level(0)
          If(world.y.lessThan(cell.y.add(b.z).sub(ROOF_SKIN)), () => {
            const access = floorU.add(float(1).sub(floorU).mul(exp(max(cell.x, 0).negate().div(max(falloffU, 1e-3)))))
            out.assign(min(out, access))
          })
        })
      })
    }
  })
  return out
}, { world: 'vec3', return: 'float' })

/**
 * Whether the directional light is the night's starlight key (sky light, darkened in caves) rather
 * than the sun (which keeps its own shadowing). Environment.ts sets it once a frame.
 */
export const skyAccessLight = { keyIsSky: 0 }
/** 1 while the directional light is the starlight key, 0 while it is the sun. */
export const keyIsSkyU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.keyIsSky)
