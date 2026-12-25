/**
 * Sky access (#715, skyAccess.ts) in the shaders: one small texture holding every cavern's plan
 * grid, and the few caverns nearest the camera as uniforms.
 *
 * Four half floats per cell. The first two are passage distance and the hill's roof. The other two are for
 * whichever cave it is: the height its carved floor is inside under and that floor's share of the cell, 0 to 1
 * (#1202), or for a cave of its hill's own rock (#819) the distance outside its threshold and -1.
 * A world's grids are packed in rows and built under the entry cover, and swapped in by value: a texture node's value changing is a bind group change, never a
 * shader or pipeline build. With no cavern near the camera the slot count is 0 and every lit pixel
 * skips the whole lookup on a uniform branch; the same shader runs either way, on WebGPU and on
 * WebGL 2 alike, because the count is a uniform value and not part of the shader's source.
 *
 * Cost per lit pixel near a cave, for each of the `ACCESS_SLOTS` slots in use: a plan transform
 * and box test (about a dozen ALU) and, only inside that cave's box, one filtered texture read.
 * Evaluated once per pixel and shared by the sky light, the sky reflection, the night key and the
 * fog (terminatorNodes.ts caches it per shader build).
 */
import { Color, DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector2, Vector3, Vector4, ClampToEdgeWrapping, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, abs, bool, cameraPosition, dot, exp, float, max, min, mix, renderGroup, select, smoothstep, texture, uniform, vec2, vec3, wgslFn } from 'three/tsl'
import { useShaderF16 } from '../../../core/shaderF16'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { wrapDelta } from '../../../../shared/wrap'
import { ACCESS_CELL, CAVE_MIN_EDGE, CAVE_MIN_TINT, FLOOR_COVER, FLOOR_COVER_SEEN, NIGHT_RELIEF_FACE_MAX, NIGHT_RELIEF_FROM, NIGHT_RELIEF_LEAST, NIGHT_RELIEF_TO, NIGHT_RELIEF_UP_FROM, NIGHT_RELIEF_UP_TO, ROOF_SKIN, THRESHOLD_EDGE, THRESHOLD_OUTSIDE, caveFalloff, caveFloor, caveMinimum, doorstepFar, doorstepNear, doorstepSky, exposedForShown, liveGrade, liveTone, nightGroundMinimum, nightGroundOwnColour, nightGroundRelief, openGroundTarget, ownRockLeastShare, type AccessGrid } from './skyAccessParams'
import type { GridFrame } from './skyAccess'
import { gridDistanceAt, skyAccess } from './skyAccessParams'

type N = any // TSL node

/** Caverns the shaders look at, nearest the camera first. Fixed: changing it would change every lit shader. */
export const ACCESS_SLOTS = 3
/** Atlas width in texels; rows grow as needed. */
const ATLAS_WIDTH = 1024
/** Empty texels between grids so filtering never reads a neighbour's cells. */
const PAD = 1

const blank = new DataTexture(new Uint16Array(4), 1, 1, RGBAFormat, HalfFloatType)
blank.name = 'Cave sky access (none)'
// The same sampling as the real texture: three picks a filtered read or a plain texel load from the
// texture a shader is built with, so a nearest stand-in would build every lit shader with unfiltered
// 1 m steps and a different binding than the real texture swapped in later.
blank.magFilter = LinearFilter
blank.minFilter = LinearFilter
blank.generateMipmaps = false
blank.needsUpdate = true
const atlasNode: N = texture(blank)

const slotA = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const slotB = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const slotC = Array.from({ length: ACCESS_SLOTS }, () => new Vector4())
const live = { count: 0, invSize: new Vector2(1, 1) }

// Plain fields of the shared render block, not uniform arrays: on WebGPU each uniform array is a
// uniform buffer of its own, and three more of them in every lit shader pushed the heaviest
// materials (inland water) past the per-stage limit, so their pipelines failed (GL probe, #715).
/** (origin x, origin z, dir x, dir z) in the camera's world image, per slot. */
const aU: N[] = slotA.map(v => uniform(v).setGroup(renderGroup).onRenderUpdate(() => v))
/** (s0, t0, base y, fade-in weight 0 to 1), per slot. */
const bU: N[] = slotB.map(v => uniform(v).setGroup(renderGroup).onRenderUpdate(() => v))
/** (texel u0, texel v0, ns, nt), per slot. */
const cU: N[] = slotC.map(v => uniform(v).setGroup(renderGroup).onRenderUpdate(() => v))
const countU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => live.count)
const skyParams = new Vector4(1, 1, caveFalloff.value, Math.min(1, Math.max(0, caveFloor.value)))
const skyParamsU: N = uniform(skyParams).setGroup(renderGroup).onRenderUpdate(() => {
  skyParams.set(live.invSize.x, live.invSize.y, Math.max(caveFalloff.value, 1e-3), Math.min(1, Math.max(0, caveFloor.value)))
  return skyParams
})

/** Milliseconds a cave's darkness takes to fade in once its grid is ready, so nothing pops. */
export const ACCESS_FADE_MS = 900

interface Placed { frame: GridFrame; u0: number; v0: number; readyAt: number; grid?: AccessGrid }
let placed: Placed[] = []
let worldSize = 0
let atlasData: Uint16Array | null = null
let atlasWidth = 1
let atlasHeight = 1
let atlasTex: DataTexture | null = null
/**
 * Monotonically increasing initial texture version so every allocated backing DataTexture gets
 * a strictly unique WebGPU `textureData.generation` (`blank` starts at 1). Three.js WebGPU
 * `_createBindings()` does not add new bind groups to `textureData.bindGroups`, and
 * `Bindings._update()` only rebuilds a bind group when `binding.generation !== generation`:
 * without a unique version per replacement texture, a new `DataTexture` (version 1) collides
 * with a disposed texture's generation (1) and leaves stale bind groups referencing a
 * destroyed GPUTexture.
 */
let nextAtlasVersion = 1

/** Quantize atlas height to 64-row steps (256-row floor = 2 MiB at 1024 px wide) so normal world switches reuse one GPU texture in place. */
const MIN_ATLAS_HEIGHT = 256
const ATLAS_HEIGHT_STEP = 64

/**
 * Lay out a world's grids in the texture before any is built (#715): their sizes are known from
 * their frames. The texture starts all zero, which reads as open sky (sky access 1) everywhere,
 * so the world looks exactly as it would without caves until each grid is filled. Returns the
 * texture's bytes. Call while the world is being built; normal world switches reuse the existing
 * backing GPU texture in place without disposing it.
 */
export function beginSkyAccess(frames: readonly GridFrame[], size: number): number {
  worldSize = size
  placed = []
  live.count = 0
  if (frames.length === 0) {
    // Keep the allocated backing GPU texture alive across cave-less worlds and lobby exits:
    // `live.count = 0` skips every shader lookup, and keeping the backing texture avoids
    // destroying and re-binding GPU textures across world transitions.
    if (atlasTex) live.invSize.set(1 / atlasWidth, 1 / atlasHeight)
    else live.invSize.set(1, 1)
    return 0
  }
  // Shelf packing, tallest first.
  const order = frames.map((_, i) => i).sort((a, b) => frames[b].nt - frames[a].nt)
  let x = 0, y = 0, shelf = 0
  const width = Math.max(ATLAS_WIDTH, ...frames.map(f => f.ns + PAD))
  const at: { u0: number; v0: number }[] = new Array(frames.length)
  for (const i of order) {
    const f = frames[i]
    if (x + f.ns + PAD > width) { x = 0; y += shelf; shelf = 0 }
    at[i] = { u0: x, v0: y }
    x += f.ns + PAD
    shelf = Math.max(shelf, f.nt + PAD)
  }
  const height = y + shelf
  for (let i = 0; i < frames.length; i++) placed.push({ frame: frames[i], u0: at[i].u0, v0: at[i].v0, readyAt: NaN })

  // Fast path: reuse the live backing texture in place whenever the packed atlas fits.
  if (atlasTex && atlasData && width <= atlasWidth && height <= atlasHeight) {
    atlasData.fill(0)
    atlasTex.needsUpdate = true
    live.invSize.set(1 / atlasWidth, 1 / atlasHeight)
    return atlasData.byteLength
  }

  // First allocation or growth: allocate a quantized backing texture with a strictly unique
  // initial version so Three.js WebGPU always invalidates and rebuilds every cached bind group.
  const allocWidth = Math.max(width, atlasWidth)
  const allocHeight = Math.max(MIN_ATLAS_HEIGHT, Math.ceil(Math.max(height, atlasHeight) / ATLAS_HEIGHT_STEP) * ATLAS_HEIGHT_STEP)
  atlasData = new Uint16Array(allocWidth * allocHeight * 4)
  atlasWidth = allocWidth
  atlasHeight = allocHeight
  const old = atlasNode.value as DataTexture
  const tex = new DataTexture(atlasData, allocWidth, allocHeight, RGBAFormat, HalfFloatType)
  tex.name = 'Cave sky access'
  tex.magFilter = LinearFilter
  tex.minFilter = LinearFilter
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping
  tex.generateMipmaps = false
  nextAtlasVersion = Math.max(nextAtlasVersion, old.version)
  tex.version = nextAtlasVersion
  tex.needsUpdate = true
  nextAtlasVersion = tex.version
  atlasTex = tex
  atlasNode.value = tex
  if (old !== blank) deferTextureDispose(old)
  live.invSize.set(1 / allocWidth, 1 / allocHeight)
  return atlasData.byteLength
}

/** Read-only snapshot of the active Cave sky access texture binding, for lifecycle tests. */
export function skyAccessTextureState(): { texture: DataTexture; version: number; width: number; height: number } {
  const tex = atlasNode.value as DataTexture
  return { texture: tex, version: tex.version, width: atlasWidth, height: atlasHeight }
}

/** In the fourth number: a cave of its hill's own rock. */
const OWN_ROCK = DataUtils.toHalfFloat(-1)
/** Write one finished grid into its place and start its fade in. A texture upload, never a shader build. */
export function fillSkyAccess(index: number, grid: AccessGrid, now = performance.now()): void {
  const p = placed[index]
  if (!p || !atlasData || !atlasTex) return
  const h = DataUtils.toHalfFloat
  for (let j = 0; j < grid.nt; j++) for (let k = 0; k < grid.ns; k++) {
    const src = j * grid.ns + k, dst = ((p.v0 + j) * atlasWidth + p.u0 + k) * 4
    atlasData[dst] = h(grid.d[src])
    atlasData[dst + 1] = h(grid.roof[src])
    atlasData[dst + 2] = h((grid.own ? grid.outside : grid.terrain?.crown)?.[src] ?? 0)
    atlasData[dst + 3] = grid.own ? OWN_ROCK : h(grid.terrain?.passage[src] ?? 0)
  }
  atlasTex.needsUpdate = true
  p.readyAt = Number.isFinite(now) ? now : 0
  p.grid = grid
}

/** Pack every grid at once, already built (tests and tools). Returns the texture's bytes. */
export function setSkyAccessGrids(grids: readonly AccessGrid[], size: number): number {
  const bytes = beginSkyAccess(grids, size)
  grids.forEach((g, i) => fillSkyAccess(i, g, -ACCESS_FADE_MS))
  return bytes
}

/** Index of the unbuilt enclosure nearest the camera, or -1 when all are built. */
export function nearestUnbuilt(camX: number, camZ: number, started: ReadonlySet<number>): number {
  if (!Number.isFinite(camX + camZ)) return -1
  let best = -1, bestD = Infinity
  placed.forEach((p, i) => {
    if (started.has(i)) return
    const f = p.frame
    const dx = worldSize > 0 ? wrapDelta(camX, f.centreX, worldSize) : f.centreX - camX
    const dz = worldSize > 0 ? wrapDelta(camZ, f.centreZ, worldSize) : f.centreZ - camZ
    const d = Math.hypot(dx, dz) - f.radius
    if (d < bestD) { bestD = d; best = i }
  })
  return best
}

const order: { p: Placed; d: number; ox: number; oz: number }[] = []
/**
 * Choose the built caverns nearest the camera for the shaders, each at its image nearest the camera
 * on the wrapping world, with its fade-in weight. Once a frame after the camera has moved.
 */
export function followSkyAccess(camX: number, camZ: number, now = performance.now()): void {
  if (placed.length === 0 || !Number.isFinite(camX + camZ)) { live.count = 0; return }
  order.length = 0
  for (const p of placed) {
    if (!p.grid) continue
    const g = p.frame
    const dx = worldSize > 0 ? wrapDelta(camX, g.centreX, worldSize) : g.centreX - camX
    const dz = worldSize > 0 ? wrapDelta(camZ, g.centreZ, worldSize) : g.centreZ - camZ
    // The image of the grid nearest the camera: shift its origin by the same wrap.
    const shiftX = camX + dx - g.centreX, shiftZ = camZ + dz - g.centreZ
    order.push({ p, d: Math.hypot(dx, dz) - g.radius, ox: g.x + shiftX, oz: g.z + shiftZ })
  }
  order.sort((a, b) => a.d - b.d)
  const safeNow = Number.isFinite(now) ? now : 0
  const n = Math.min(ACCESS_SLOTS, order.length)
  for (let i = 0; i < n; i++) {
    const { p, ox, oz } = order[i], g = p.frame
    const t = Number.isFinite(p.readyAt) ? Math.min(1, Math.max(0, (safeNow - p.readyAt) / ACCESS_FADE_MS)) : 0
    slotA[i].set(ox, oz, g.dirX, g.dirZ)
    slotB[i].set(g.s0, g.t0, g.baseY, t * t * (3 - 2 * t))
    slotC[i].set(p.u0, p.v0, g.ns, g.nt)
  }
  live.count = n
}

/**
 * Sky access at a point on the CPU, as the shaders see it (fade-in included): 1 outside every built
 * cave. For what depends on the light where the camera is: the headlights coming on deep in a cave
 * at noon (#715). A few multiplies a cave.
 */
export function skyAccessHere(x: number, y: number, z: number, now = performance.now()): number {
  if (!Number.isFinite(x + y + z)) return 1
  const safeNow = Number.isFinite(now) ? now : 0
  let a = 1
  for (const p of placed) {
    const g = p.grid
    if (!g) continue
    const dx = worldSize > 0 ? wrapDelta(x, g.centreX, worldSize) : g.centreX - x
    const dz = worldSize > 0 ? wrapDelta(z, g.centreZ, worldSize) : g.centreZ - z
    if (dx * dx + dz * dz > g.radius * g.radius) continue
    // The image of the point nearest the grid, in the grid's own tile coordinates.
    const v = skyAccess(gridDistanceAt(g, g.centreX - dx, y, g.centreZ - dz), caveFalloff.value, Math.min(1, Math.max(0, caveFloor.value)))
    const t = Number.isFinite(p.readyAt) ? Math.min(1, Math.max(0, (safeNow - p.readyAt) / ACCESS_FADE_MS)) : 0
    const w = t * t * (3 - 2 * t)
    a = Math.min(a, 1 + (v - 1) * w)
  }
  return a
}

/** For tests and the diagnostics report: slots in use now. */
export function skyAccessSlotsInUse(): number { return live.count }

const INV_CELL = 1 / ACCESS_CELL
const skyAccessUvWgsl: N = wgslFn(`fn skyAccessUv(p:vec3<f32>,a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,s:vec4<f32>)->vec3<f32>{let dx=p.x-a.x;let dz=p.z-a.y;let fi=(dx*a.z+dz*a.w-b.x)*${INV_CELL};let fj=(dz*a.z-dx*a.w-b.y)*${INV_CELL};let ok=select(0.0,1.0,fi>=0.0&&fj>=0.0&&fi<=c.z-1.0&&fj<=c.w-1.0);return vec3<f32>((c.x+fi+0.5)*s.x,(c.y+fj+0.5)*s.y,ok);}`)
const skyAccessEvalWgsl: N = wgslFn(`fn skyAccessEval(y:f32,v:vec2<f32>,b:vec4<f32>,s:vec4<f32>)->f32{if(y>=v.y+b.z-${ROOF_SKIN}){return 1.0;}return mix(1.0,s.w+(1.0-s.w)*exp(-max(v.x,0.0)/s.z),b.w);}`)
const terrainSkyHeight = new WeakMap<Material, { nativeHeight: (xz: N) => N; doorway: N }>()

/**
 * The clipmap's source surface keeps its identity when coarse triangles dip below a cave roof.
 * `doorway` is 0 to 1 on the doorway of a cave of its hill's own rock (#819), how far inside each point
 * of it stands, and -1 on everything else. A cliff leans over its own foot, so whether a point is under
 * a roof in plan says nothing of whether the day falls on it.
 */
export function setTerrainSkyHeight(material: Material, nativeHeight: (xz: N) => N, doorway: N): void {
  terrainSkyHeight.set(material, { nativeHeight, doorway })
}

/**
 * Sky access at a world position (flat world, before curve.ts bends it), 0 to 1. Exactly 1 with no
 * cavern near the camera or anywhere outside a cave.
 *
 * Inlined in each shader, never a shader function with a layout: three generates a layout function's
 * body once and reuses it in later materials, with the uniform and texture names of the first, which
 * the later ones never declare (WebGPU "struct member not found", WebGL a name clash with a matrix).
 */
export const caveSkyAccess = (world: N, maxSlots = ACCESS_SLOTS): N => skyField(world, maxSlots, false)

/**
 * Sky access and the signed distance to the nearest cave threshold, from the one texture read (#817):
 * `x` is caveSkyAccess exactly; `y` is metres, positive under cover (the passage distance), negative
 * outside, and -THRESHOLD_OUTSIDE away from every cave near the camera. On the hill over a cave it is
 * minus the passage distance under it: 0 where the brow meets the mouth, far outside on the hilltop.
 * `z` is 1 near a cave of its hill's own rock (#819), whose doorway keeps the hill's stone, else 0.
 * It eases to fully outside over the grid's last cells and follows the grid's fade in, so nothing
 * ends at a box or pops. For the two materials that meet at a mouth (the terrain and the cave rock),
 * through terminatorNodes.ts caveThresholdAt, which shares the lookup with the sky light.
 */
export const caveSkyField = (world: N): N => skyField(world, ACCESS_SLOTS, true)

const skyField = (world: N, maxSlots: number, withThreshold: boolean): N => Fn((_: unknown[], builder: NodeBuilder) => {
  const out = float(1).toVar()
  const threshold = withThreshold ? float(-THRESHOLD_OUTSIDE).toVar() : null
  const own = withThreshold ? float(0).toVar() : null
  const slots = Math.max(1, Math.min(ACCESS_SLOTS, maxSlots))
  // The compact functions return sky access alone: the threshold takes the plain path.
  const compactWgsl = useShaderF16(builder) && !withThreshold
  If(countU.greaterThan(0.5), () => {
    const native = terrainSkyHeight.get(builder.material)
    const sampleNative = native?.nativeHeight
    const nativeY = sampleNative ? float(0).toVar() : null
    const sampled = sampleNative ? bool(false).toVar() : null
    for (let k = 0; k < slots; k++) {
      const evalSlot = () => {
        const a = aU[k], b = bU[k], c = cU[k]
        if (compactWgsl && !sampleNative) {
          const hit = skyAccessUvWgsl({ p: world, a, b, c, s: skyParamsU }).toConst()
          If(hit.z.greaterThan(0.5), () => {
            const cell = atlasNode.sample(hit.xy).level(0).xy
            out.assign(min(out, skyAccessEvalWgsl({ y: world.y, v: cell, b, s: skyParamsU })))
          })
          return
        }
        const dx = world.x.sub(a.x), dz = world.z.sub(a.y)
        const fi = dx.mul(a.z).add(dz.mul(a.w)).sub(b.x).mul(INV_CELL).toConst()
        const fj = dz.mul(a.z).sub(dx.mul(a.w)).sub(b.y).mul(INV_CELL).toConst()
        const inside = fi.greaterThanEqual(0).and(fj.greaterThanEqual(0)).and(fi.lessThanEqual(c.z.sub(1))).and(fj.lessThanEqual(c.w.sub(1)))
        If(inside, () => {
          // Texel centres sit at (u0 + i + 0.5): reading at the cell's fraction filters between cells.
          const uv = vec2(c.x.add(fi).add(0.5), c.y.add(fj).add(0.5)).mul(skyParamsU.xy)
          // An explicit level: a filtered read inside a branch that differs between pixels must not need derivatives.
          const cell = atlasNode.sample(uv).level(0).toConst()
          const hillRoof = cell.y.add(b.z).sub(ROOF_SKIN)
          // Terrain is inside a cave only as its carved floor (#1202), and a cave of its hill's own rock goes by its
          // roof. The floor's height is nothing off the floor: over its share of the cell, a filtered read keeps it whole.
          const least = withThreshold ? FLOOR_COVER_SEEN : FLOOR_COVER
          const roof = (sampleNative ? select(cell.w.lessThan(0), hillRoof, cell.z.div(max(cell.w, least)).add(b.z)) : hillRoof).toConst()
          const belowRoof = sampleNative ? world.y.lessThan(roof).and(abs(cell.w).greaterThan(least)) : world.y.lessThan(roof)
          if (sampleNative && nativeY && sampled) {
            // Only sample once, when the drawn point could be under a roof. Both the visible
            // triangle and the native surface must be inside. Other materials use their own Y.
            If(sampled.not().and(belowRoof), () => {
              nativeY.assign(sampleNative(world.xz))
              sampled.assign(true)
            })
          }
          // 1 under the roof, 0 out of it, and between the two over the first steps in at a doorway.
          const underRoof: N = nativeY && native
            ? select(native.doorway.lessThan(0), belowRoof.and(nativeY.lessThan(roof)).select(float(1), float(0)), native.doorway.mul(float(1).sub(smoothstep(roof, roof.add(2), world.y)))).toVar()
            : belowRoof.select(float(1), float(0))
          if (threshold) {
            const ownHere = max(cell.w.negate(), 0).toConst()
            // Under the roof the passage distance, signed as the grid holds it (open cells are negative);
            // on the hill over the cave, minus the distance outside, and in a cave of its hill's own rock
            // the height over the roof as well. Eased out over the grid's last cells and by its fade in.
            const over = max(world.y.sub(roof).sub(ROOF_SKIN), 0).mul(ownHere)
            const signed = mix(mix(abs(cell.x), cell.z.add(over), ownHere).negate(), cell.x, underRoof).clamp(-THRESHOLD_OUTSIDE, THRESHOLD_OUTSIDE)
            const edge = min(min(fi, fj), min(c.z.sub(1).sub(fi), c.w.sub(1).sub(fj))).mul(1 / THRESHOLD_EDGE).clamp(0, 1)
            const here = mix(float(-THRESHOLD_OUTSIDE), signed, edge.mul(b.w)).toVar()
            own!.assign(select(here.greaterThan(threshold) as N, ownHere, own!))
            threshold.assign(max(threshold, here))
          }
          // The threshold counts from the floor's first edge, so nothing steps at a doorway; the sky from half way in.
          If(sampleNative && withThreshold ? underRoof.greaterThan(0).and(abs(cell.w).greaterThan(FLOOR_COVER)) : underRoof.greaterThan(0), () => {
            const access = skyParamsU.w.add(float(1).sub(skyParamsU.w).mul(exp(max(cell.x, 0).negate().div(skyParamsU.z))))
            // A grid that has just been built fades in over ACCESS_FADE_MS, so a cave never pops dark.
            out.assign(min(out, mix(float(1), access, b.w.mul(underRoof))))
          })
        })
      }
      if (k === 0) evalSlot()
      else If(countU.greaterThan(k + 0.5), evalSlot)
    }
  })
  return threshold ? vec3(out, threshold, own!) : out
})()

/**
 * The walls' minimum (#715, light.caveMinimum) as radiance before exposure: the cool tint times the
 * setting divided by the live exposure, so the tone map receives the same value at any hour and night
 * level. Shared by the cave rock's emission and the fog inside caves.
 */
const minRadianceValue = new Vector3()
export const caveMinimumRadiance: N = uniform(minRadianceValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
  const exposure = Number.isFinite(rawExp) && rawExp! > 0.02 ? rawExp! : 0.02
  const minVal = Number.isFinite(caveMinimum.value) ? Math.max(0, caveMinimum.value) : 0
  // The radiance that shows as light.caveMinimum on screen for rock seen edge-on, through the tone map and
  // this world's grade (Volcanic's strong S curve keeps a fifth of a dark value), and through the
  // edge-on share of the facing term the shaders apply.
  const k = exposedForShown(minVal, liveGrade, liveTone.map) / (CAVE_MIN_EDGE * exposure)
  return minRadianceValue.set(CAVE_MIN_TINT[0] * k, CAVE_MIN_TINT[1] * k, CAVE_MIN_TINT[2] * k)
})
/**
 * The open ground's night minimum (#715, light.nightGroundMinimum) as radiance before exposure, the same
 * way: what shows as the setting on screen for ground seen edge-on, faded in through dusk (dimLight.ts dimAmount, #1156).
 */
const openMinValue = new Vector3()
export const openGroundMinimumRadiance: N = uniform(openMinValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
  const exposure = Number.isFinite(rawExp) && rawExp! > 0.02 ? rawExp! : 0.02
  const target = openGroundTarget(nightGroundMinimum.value, caveMinimum.value)
  const night = Number.isFinite(skyAccessLight.night) ? Math.max(0, Math.min(1, skyAccessLight.night)) : 0
  const k = night * exposedForShown(target, liveGrade, liveTone.map) / (CAVE_MIN_EDGE * exposure)
  return openMinValue.set(CAVE_MIN_TINT[0] * k, CAVE_MIN_TINT[1] * k, CAVE_MIN_TINT[2] * k)
})

/** (light.nightGroundOwnColour, light.nightGroundRelief) for the open ground's night minimum (#1035). */
const openShapeValue = new Vector2()
export const openGroundMinimumShape: N = uniform(openShapeValue).setGroup(renderGroup).onRenderUpdate(() => {
  const own = nightGroundOwnColour.value, relief = nightGroundRelief.value
  return openShapeValue.set(Number.isFinite(own) ? Math.min(1, Math.max(0, own)) : 0, Number.isFinite(relief) ? Math.max(0, relief) : 0)
})
/**
 * The same minimum for what stands on the ground (sky/dimLightNodes.ts, #1156): the radiance that shows as the
 * setting through the tone curve that is really on screen.
 */
const standingMinValue = new Vector3()
export const standingMinimumRadiance: N = uniform(standingMinValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
  const exposure = Number.isFinite(rawExp) && rawExp! > 0.02 ? rawExp! : 0.02
  const night = Number.isFinite(skyAccessLight.night) ? Math.max(0, Math.min(1, skyAccessLight.night)) : 0
  const k = night > 0 ? night * exposedForShown(openGroundTarget(nightGroundMinimum.value, caveMinimum.value), liveGrade, liveTone.map) / exposure : 0
  return standingMinValue.set(CAVE_MIN_TINT[0] * k, CAVE_MIN_TINT[1] * k, CAVE_MIN_TINT[2] * k)
})

/**
 * The sun's light on the pool of the spring cave nearest the camera (#819): what open level ground gets,
 * times how much of that pool and its doorstep the sun reaches. ProceduralTerrain.ts sets it once a frame.
 */
export const sunOnPool: N = uniform(new Color(0, 0, 0)).setGroup(renderGroup)

/**
 * How much a point is inside a cave, for the walls' minimum: 0 in open air, all of it a short way past
 * an opening and then constant, so the minimum does not fall with depth as the sky's light does.
 */
export const caveInside = (access: N): N => float(1).sub(access).mul(10).clamp(0, 1)

/**
 * The same for the two materials of a doorway. In a cave of its hill's `own` rock (#819) the minimum
 * waits for the dark: a metre in from a cliff's shaded foot it was brighter than the cliff, and lit
 * the whole mouth like a lamp.
 */
export const doorwayInside = (access: N, threshold: N, own: N): N => caveInside(access).mul(mix(float(1), smoothstep(2, 11, threshold), own))

/** The share of the least light a cave keeps when looked into from the open, 34 m off and more. */
const GLOW_FROM_AFAR = 0.35
/** The share it never goes under, whatever the stone and the distance (OWN_ROCK_LEAST), worked out for each world's grade. */
const ownRockLeastU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => ownRockLeastShare(caveMinimum.value, liveGrade, liveTone.map))
/**
 * How a cave cut from its hill's `own` rock (#819) wears its least light (light.caveMinimum): 1 elsewhere.
 * Laid on evenly it was a flat violet wash over the deepest rock, paler than the wall below it, so the back
 * of a cave read as mist. Here it follows the stone's own colour and marks, and eases off when seen from the
 * open, whose light the eye is used to. It stops at `ownRockLeastU`: the owner asked that no wall go fully black.
 * Nor does it pass the least light itself, so that at night pale rock within is not lighter than its own brow.
 */
export const ownRockGlow = (stone: N, own: N, world: N): N => {
  const lum = stone.dot(vec3(0.2126, 0.7152, 0.0722)).max(0.001).toVar()
  const eye = cameraPosition.sub(world).toVar()
  const seen = mix(float(1), float(GLOW_FROM_AFAR), smoothstep(12 * 12, 34 * 34, eye.dot(eye)))
  return mix(vec3(1), mix(vec3(1), stone.div(lum), 0.7).mul(lum.mul(2.6).clamp(0.5, 1).mul(seen).max(ownRockLeastU)), own)
}

const doorstep = new Vector3()
/** (share given back, near and far squared), read from the registry once a frame. */
const doorstepU: N = uniform(doorstep).setGroup(renderGroup).onRenderUpdate(() => {
  const near = Math.max(0, doorstepNear.value), far = Math.max(near + 1, doorstepFar.value)
  return doorstep.set(Math.min(1, Math.max(0, doorstepSky.value)), near * near, far * far)
})
/**
 * How much of the sky light taken by a hill's shade is given back at a spring cave's door (light.doorstepSky),
 * 0 to 1, by the hill's `own` rock, the distance to the `threshold` and the eye's distance squared.
 */
export const doorstepSkyAt = (own: N, threshold: N, eye2: N): N => own.mul(smoothstep(-THRESHOLD_OUTSIDE, -THRESHOLD_OUTSIDE / 2, threshold))
  .mul(float(1).sub(smoothstep(doorstepU.y, doorstepU.z, eye2))).mul(doorstepU.x)

/**
 * Whether the directional light is the night's starlight key (sky light, darkened in caves) rather
 * than the sun (which keeps its own shadowing). Environment.ts sets it once a frame.
 */
export const skyAccessLight = { keyIsSky: 0, night: 0, groundLight: 0, sky: 0, bounce: 0, key: 0, keyDir: new Vector3(0, 1, 0) }
/**
 * The night sky's light on open level ground as a luminance (the sky light plus the starlight key times
 * its height, over pi), before exposure (#715): a surface's albedo times this is roughly what the night
 * already shows it, so the open ground's minimum can fill only the shortfall and leave lit ground alone.
 */
export const nightGroundLightU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.groundLight)
const nightKeyValue = new Vector3(), nightSkyValue = new Vector4(), nightUpScratch = new Vector3()
const nightKeyU: N = uniform(nightKeyValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  nightKeyValue.copy(skyAccessLight.keyDir)
  if (frame.camera) nightKeyValue.transformDirection(frame.camera.matrixWorldInverse)
  return nightKeyValue.multiplyScalar(skyAccessLight.key)
})
const nightSkyU: N = uniform(nightSkyValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  const { sky, bounce } = skyAccessLight, up = nightUpScratch.set(0, 1, 0)
  if (frame.camera) up.transformDirection(frame.camera.matrixWorldInverse)
  up.multiplyScalar((sky - bounce) / 2)
  return nightSkyValue.set(up.x, up.y, up.z, (sky + bounce) / 2)
})
/**
 * The same light on a face with view space normal `n`: the night sky and the ground's bounce as the sky light
 * mixes them, and the starlight key only where the face looks at it. On level ground it is `nightGroundLightU`.
 * A wall turned from the key was credited with level ground's light, so its minimum came out as nothing and
 * the rock went black (#1156). `skyShare` is the part of the sky's light a hill's shadow leaves here.
 */
export const nightFaceLight = (n: N, skyShare: N | null = null): N => {
  const sky = dot(n, nightSkyU.xyz).add(nightSkyU.w).max(0)
  return (skyShare ? sky.mul(skyShare) : sky).add(dot(n, nightKeyU).max(0))
}
const nightUpValue = new Vector3()
/** Straight up in view space. */
const nightUpU: N = uniform(nightUpValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  nightUpValue.set(0, 1, 0)
  return frame.camera ? nightUpValue.transformDirection(frame.camera.matrixWorldInverse) : nightUpValue
})
/**
 * How many times the ground's night minimum a surface takes: 1 on the darkest, more on paler ground (#1035), and
 * the more only as the night's light falls on the face (`light`, its nightFaceLight), so cliffs and the far sides of
 * boulders and dunes keep their shade. The same arithmetic as nightReliefOnFace and nightMinimumShare
 * (skyAccessParams.ts). The minimum the ground emits and the part a hill's shadow gives back (sky/dimLightNodes.ts)
 * must both use this, or pale ground in shade comes out darker than turf.
 */
export const openGroundMinimumRise = (reflectance: N, n: N, light: N): N => {
  const face = light.add(NIGHT_RELIEF_LEAST).div(nightGroundLightU.add(NIGHT_RELIEF_LEAST)).min(NIGHT_RELIEF_FACE_MAX).mul(smoothstep(NIGHT_RELIEF_UP_FROM, NIGHT_RELIEF_UP_TO, dot(n, nightUpU)))
  return openGroundMinimumShape.y.mul(smoothstep(NIGHT_RELIEF_FROM, NIGHT_RELIEF_TO, reflectance)).mul(face).add(1)
}
/** 1 while the directional light is the starlight key, 0 while it is the sun. */
export const keyIsSkyU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.keyIsSky)
