/**
 * Sky access (#715, skyAccess.ts) in the shaders: one small texture holding every cavern's plan
 * grid, and the few caverns nearest the camera as uniforms.
 *
 * Four half floats per cell hold passage distance, hill roof, terrain crown and terrain passage mask.
 * A world's grids are packed in rows and built under the entry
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
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, Vector2, Vector3, Vector4, ClampToEdgeWrapping, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, bool, dot, exp, float, max, min, mix, renderGroup, smoothstep, texture, uniform, vec2, vec3, wgslFn } from 'three/tsl'
import { useShaderF16 } from '../../../core/shaderF16'
import { deferTextureDispose, stampSwappableTexture } from '../../../core/textureLifecycle'
import { wrapDelta } from '../../../../shared/wrap'
import { NIGHT_SKY_DIR_Y } from '../../sky/starlightNight'
import { ACCESS_CELL, CAVE_MIN_EDGE, CAVE_MIN_TINT, MOONLIT_OWN_COLOUR, NIGHT_RELIEF_FACE_MAX, NIGHT_RELIEF_FROM, NIGHT_RELIEF_LEAST, NIGHT_RELIEF_TO, NIGHT_RELIEF_UP_FROM, NIGHT_RELIEF_UP_TO, ROOF_SKIN, caveFalloff, caveFloor, caveMinimum, exposedForShown, liveGrade, liveTone, nightGroundMinimum, nightGroundOwnColour, nightGroundRelief, openGroundTarget, openMinimumTint, type AccessGrid } from './skyAccessParams'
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
/** Quantize atlas height to 64-row steps (256-row floor = 2 MiB at 1024 px wide) so normal world switches reuse one GPU texture in place. */
const MIN_ATLAS_HEIGHT = 256
const ATLAS_HEIGHT_STEP = 64

/**
 * The square of texels at the texture's origin that belongs to the caustics' shade map (#1085,
 * water/sunCover.ts), not to a cave. It lives here because every lit shader that draws caustics already
 * binds this texture: a texture of its own would be one more binding in materials that have none to
 * spare. Caves are packed round it. All zero reads as nothing overhead.
 */
export const COVER_BLOCK = 64
/** Counts every time the block's texels were cleared under its owner, who must then write them again. */
let coverEpoch = 0
export function coverBlockEpoch(): number { return coverEpoch }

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
  let x = COVER_BLOCK + PAD, y = 0, shelf = COVER_BLOCK + PAD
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

  return layAtlas(width, height)
}

/** A cleared texture of at least `width` by `height`. Returns its bytes. */
function layAtlas(width: number, height: number): number {
  coverEpoch++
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
  stampSwappableTexture(tex, true, old.version)
  atlasTex = tex
  atlasNode.value = tex
  if (old !== blank) deferTextureDispose(old)
  live.invSize.set(1 / allocWidth, 1 / allocHeight)
  return atlasData.byteLength
}

/** Have the texture ready for the shade map on a world with no caves, before play: it is never swapped in view. */
export function ensureCoverBlock(): void {
  if (!atlasTex) layAtlas(ATLAS_WIDTH, COVER_BLOCK)
}

/**
 * Write the shade map's texels (COVER_BLOCK squared, four half floats each) into the texture's own copy,
 * so a later upload of the whole texture, when a cave's grid lands, carries them too. The caller sends
 * just the block to the GPU (water/sunCover.ts); returns the texture to send it to, null with none.
 */
export function writeCoverBlock(texels: Uint16Array): DataTexture | null {
  if (!atlasData || !atlasTex) return null
  const row = COVER_BLOCK * 4
  for (let j = 0; j < COVER_BLOCK; j++) atlasData.set(texels.subarray(j * row, (j + 1) * row), j * atlasWidth * 4)
  return atlasTex
}

/** The shade map at a cell, filtered between cells: the same texture binding as every cave read. */
export const coverTexel = (cell: N): N => atlasNode.sample(cell.add(0.5).mul(skyParamsU.xy)).level(0)

/** Read-only snapshot of the active Cave sky access texture binding, for lifecycle tests. */
export function skyAccessTextureState(): { texture: DataTexture; version: number; width: number; height: number } {
  const tex = atlasNode.value as DataTexture
  return { texture: tex, version: tex.version, width: atlasWidth, height: atlasHeight }
}

/** Write one finished grid into its place. The first one there fades in; one worked out again takes over at once. A texture upload, never a shader build. */
export function fillSkyAccess(index: number, grid: AccessGrid, now = performance.now()): void {
  const p = placed[index]
  if (!p || !atlasData || !atlasTex) return
  const h = DataUtils.toHalfFloat
  for (let j = 0; j < grid.nt; j++) for (let k = 0; k < grid.ns; k++) {
    const src = j * grid.ns + k, dst = ((p.v0 + j) * atlasWidth + p.u0 + k) * 4
    atlasData[dst] = h(grid.d[src])
    atlasData[dst + 1] = h(grid.roof[src])
    atlasData[dst + 2] = h(grid.terrain?.crown[src] ?? grid.roof[src] - ROOF_SKIN)
    atlasData[dst + 3] = h(grid.terrain?.passage[src] ?? 1)
  }
  atlasTex.needsUpdate = true
  if (!p.grid) p.readyAt = Number.isFinite(now) ? now : 0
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
const gridIndex = (metres: N): N => (INV_CELL === 1 ? metres : metres.mul(INV_CELL)).toConst()
const skyAccessUvWgsl: N = wgslFn(`fn skyAccessUv(p:vec3<f32>,a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,s:vec4<f32>)->vec3<f32>{let dx=p.x-a.x;let dz=p.z-a.y;let fi=(dx*a.z+dz*a.w-b.x)*${INV_CELL};let fj=(dz*a.z-dx*a.w-b.y)*${INV_CELL};let ok=select(0.0,1.0,fi>=0.0&&fj>=0.0&&fi<=c.z-1.0&&fj<=c.w-1.0);return vec3<f32>((c.x+fi+0.5)*s.x,(c.y+fj+0.5)*s.y,ok);}`)
const skyAccessEvalWgsl: N = wgslFn(`fn skyAccessEval(y:f32,v:vec2<f32>,b:vec4<f32>,s:vec4<f32>)->vec2f{if(y>=v.y+b.z-${ROOF_SKIN}){return vec2f(1,0);}return vec2f(mix(1.0,s.w+(1.0-s.w)*exp(-max(v.x,0.0)/s.z),b.w),-v.x);}`)
const terrainSkyHeight = new WeakMap<Material, (xz: N) => N>()

/** The clipmap's source surface keeps its identity when coarse triangles dip below a cave roof. */
export function setTerrainSkyHeight(material: Material, nativeHeight: (xz: N) => N): void {
  terrainSkyHeight.set(material, nativeHeight)
}

const skyAccessShare = new WeakMap<Material, N>()

/**
 * How much of the cave's own shade a material takes, 0 to 1 per pixel. A land cave's lip is the hill's surface and always
 * has the open sky, so the stone that goes on from it starts with the same and takes on its shade over the next metres (#1364).
 */
export function setSkyAccessShare(material: Material, share: N): void {
  skyAccessShare.set(material, share)
}

const hillSkyShare = new WeakMap<Material, { share: N; stony: () => boolean }>()
/** What a mouth's own stone and earth throw back, at a light of 1. */
const STONY_LIGHT = [1.1, 0.98, 0.87] as const

/**
 * How far a surface takes the light from below as a hill does, 0 to 1 per pixel. The hemisphere light's ground colour knows
 * no hill's shade and hardly falls in the morning. Level land has next to nothing of it, but the steep rock of a cave's mouth
 * took half its light from there and stood twice as bright as its hill (#1842). With 1 it gets no more from below than the sky
 * gives the hill there, in its own colour: held channel by channel it lost its red, and shaded rock in a sunlit hill turned blue.
 * Where `stony` says so the open land below is turf and its light green, and under a mouth lie stone and earth: with the turf's
 * light and the sky's together, every shaded wall on the Archipelago was teal.
 */
export function setHillSkyShare(material: Material, share: N, stony: () => boolean = () => false): void {
  hillSkyShare.set(material, { share, stony })
}

/** The light from below for `material`, of the light's own `ground` colour and its `sky` colour in the hill's shade. */
export function groundLightFor(material: Material | null | undefined, ground: N, sky: N): N {
  const own = material ? hillSkyShare.get(material) : undefined
  if (!own) return ground
  const bright = (c: N) => dot(vec3(c), vec3(0.2126, 0.7152, 0.0722))
  const held = own.stony() ? vec3(...STONY_LIGHT).mul(min(bright(sky), bright(ground)))
    : vec3(ground).mul(min(float(1), bright(sky).div(max(bright(ground), float(1e-5)))))
  return mix(vec3(ground), held, own.share)
}

/**
 * Sky access at a world position (flat world, before curve.ts bends it), 0 to 1. Exactly 1 with no
 * cavern near the camera or anywhere outside a cave.
 *
 * Inlined in each shader, never a shader function with a layout: three generates a layout function's
 * body once and reuses it in later materials, with the uniform and texture names of the first, which
 * the later ones never declare (WebGPU "struct member not found", WebGL a name clash with a matrix).
 */
export const caveSkyAccess = (world: N, maxSlots = ACCESS_SLOTS): N => caveSkySample(world, maxSlots).x

/** Sky access and negative passage metres. One componentwise minimum keeps
 * the least light and the longest sheltered stretch in overlapping grids. */
export const caveSkySample = (world: N, maxSlots = ACCESS_SLOTS): N => Fn((_: unknown[], builder: NodeBuilder) => {
  const out = vec2(1, 0).toVar()
  const slots = Math.max(1, Math.min(ACCESS_SLOTS, maxSlots))
  const compactWgsl = useShaderF16(builder)
  If(countU.greaterThan(0.5), () => {
    const sampleNative = builder.material && terrainSkyHeight.get(builder.material)
    // All overlapping roofs test the same triangle. Collect only roofs above this
    // pixel, then emit the three native height loads once, behind their common gate.
    const roofs: N[] = []
    const underRoof = sampleNative ? bool(false).toVar() : null
    const apply = (distance: N, fade: N) => {
      const access = skyParamsU.w.add(float(1).sub(skyParamsU.w).mul(exp(max(distance, 0).negate().div(skyParamsU.z))))
      out.assign(min(out, vec2(mix(float(1), access, fade), distance.negate())))
    }
    for (let k = 0; k < slots; k++) {
      const candidate = sampleNative ? vec2(world.y, 0).toVar() : null
      if (candidate) roofs.push(candidate)
      const evalSlot = () => {
        const a = aU[k], b = bU[k], c = cU[k]
        const collect = (cell: N) => {
          if (!candidate || !underRoof) {
            If(world.y.lessThan(cell.y.add(b.z).sub(ROOF_SKIN)), () => apply(cell.x, b.w))
            return
          }
          // Uncovered texels are zero. Recover the crown height at a filtered edge.
          const roof = cell.z.div(max(cell.w, 0.5)).add(b.z).toConst()
          If(world.y.lessThan(roof).and(cell.w.greaterThan(0.5)), () => {
            candidate.assign(vec2(roof, cell.x))
            underRoof.assign(true)
          })
        }
        if (compactWgsl) {
          const hit = skyAccessUvWgsl({ p: world, a, b, c, s: skyParamsU }).toConst()
          If(hit.z.greaterThan(0.5), () => {
            const cell = atlasNode.sample(hit.xy).level(0)
            if (sampleNative) collect(cell.toConst())
            else out.assign(min(out, skyAccessEvalWgsl({ y: world.y, v: cell.xy, b, s: skyParamsU })))
          })
          return
        }
        const dx = world.x.sub(a.x), dz = world.z.sub(a.y)
        const fi = gridIndex(dx.mul(a.z).add(dz.mul(a.w)).sub(b.x))
        const fj = gridIndex(dz.mul(a.z).sub(dx.mul(a.w)).sub(b.y))
        const inside = fi.greaterThanEqual(0).and(fj.greaterThanEqual(0)).and(fi.lessThanEqual(c.z.sub(1))).and(fj.lessThanEqual(c.w.sub(1)))
        If(inside, () => {
          // Texel centres sit at (u0 + i + 0.5): reading at the cell's fraction filters between cells.
          const uv = vec2(c.x.add(fi).add(0.5), c.y.add(fj).add(0.5)).mul(skyParamsU.xy)
          // An explicit level: a filtered read inside a branch that differs between pixels must not need derivatives.
          const cell = atlasNode.sample(uv).level(0).toConst()
          collect(cell)
        })
      }
      if (k === 0) evalSlot()
      else If(countU.greaterThan(k + 0.5), evalSlot)
    }
    if (sampleNative && underRoof) If(underRoof, () => {
      // Both the visible and native surfaces must be below a roof. Unset slots
      // have roof = world.y, so the strict comparison excludes them as well.
      const top = max(world.y, sampleNative(world.xz)).toVar()
      roofs.forEach((hit, k) => If(top.lessThan(hit.x), () => apply(hit.y, bU[k].w)))
    })
    const share = builder.material && skyAccessShare.get(builder.material)
    if (share) out.x.assign(mix(float(1), out.x, share))
  })
  return out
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
const tintMinimum = (out: Vector3, k: number): Vector3 => out.set(openMinimumTint(0, skyAccessLight.moonUp) * k, openMinimumTint(1, skyAccessLight.moonUp) * k, openMinimumTint(2, skyAccessLight.moonUp) * k)
export const openGroundMinimumRadiance: N = uniform(openMinValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
  const exposure = Number.isFinite(rawExp) && rawExp! > 0.02 ? rawExp! : 0.02
  const target = openGroundTarget(nightGroundMinimum.value, caveMinimum.value) * skyAccessLight.workLight
  const night = Number.isFinite(skyAccessLight.night) ? Math.max(0, Math.min(1, skyAccessLight.night)) : 0
  const dusk = Number.isFinite(skyAccessLight.duskFloor) ? Math.max(0, skyAccessLight.duskFloor) : 0
  const floor = dusk > night ? dusk : night
  const k = floor * exposedForShown(target, liveGrade, liveTone.map) / (CAVE_MIN_EDGE * exposure)
  return tintMinimum(openMinValue, k)
})

/** (light.nightGroundOwnColour, light.nightGroundRelief) for the open ground's night minimum (#1035). */
const openShapeValue = new Vector2()
export const openGroundMinimumShape: N = uniform(openShapeValue).setGroup(renderGroup).onRenderUpdate(() => {
  const own = nightGroundOwnColour.value * (1 - (1 - MOONLIT_OWN_COLOUR) * skyAccessLight.moonUp), relief = nightGroundRelief.value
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
  const dusk = Number.isFinite(skyAccessLight.duskFloor) ? Math.max(0, skyAccessLight.duskFloor) : 0
  const floor = dusk > night ? dusk : night
  const k = floor > 0 ? floor * exposedForShown(openGroundTarget(nightGroundMinimum.value, caveMinimum.value) * skyAccessLight.workLight, liveGrade, liveTone.map) / exposure : 0
  return tintMinimum(standingMinValue, k)
})

/**
 * How much a point is inside a cave, for the walls' minimum: 0 in open air, all of it a short way past
 * an opening and then constant, so the minimum does not fall with depth as the sky's light does.
 */
export const caveInside = (access: N): N => float(1).sub(access).mul(10).clamp(0, 1)

/**
 * Whether the directional light is the night's starlight key (sky light, darkened in caves) rather
 * than the sun (which keeps its own shadowing). Environment.ts sets it once a frame.
 * `nightExposure`: the exposure the picture settles at in full night, whatever the hour is now (#1028).
 * `workLight`: how many times its least brightness the night shows, for a player who is building (#542). 1 is the night as it is.
 * `leafKey`: the share of the key that foliage is credited with (starlightNight.ts moonlitLeafShare, #1844).
 * `moonUp`: how far moonlight has come in, 0 by day and under plain starlight (#1844).
 */
export const skyAccessLight = { keyIsSky: 0, night: 0, nightExposure: 0, duskFloor: 0, nightLevel: 1, workLight: 1, leafKey: 1, moonUp: 0, groundLight: 0, sky: 0, bounce: 0, key: 0, keyDir: new Vector3(0, 1, 0), groundTint: new Vector3(...CAVE_MIN_TINT) }
/**
 * Night ambient level (`Environment.ts` `nightLevelNow`, 1 by day, `sky.starlightBrightness` at
 * full night) for diffuse environment `iblIrradiance` on terrain, rocks, and foliage (#1322).
 * Keeps `SkyEnvironmentMap` diffuse sky fill in lockstep with `hemi.color` and night fog while
 * leaving `scene.environmentIntensity` intact for water, wet shores, ice glaze, and vehicles.
 */
export const nightIblLevelU: N = uniform(1).setGroup(renderGroup).onRenderUpdate(() => {
  const v = skyAccessLight.nightLevel
  return Number.isFinite(v) ? Math.max(0, v) : 1
})
/**
 * The night sky's light on open level ground as a luminance (the sky light plus the starlight key times
 * its height, over pi), before exposure (#715): a surface's albedo times this is roughly what the night
 * already shows it, so the open ground's minimum can fill only the shortfall and leave lit ground alone.
 */
export const nightGroundLightU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.groundLight)
/** Level ground's light as foliage is credited with it: (the sky's part, the key's). */
const nightLeafValue = new Vector2()
const nightLeafLightU: N = uniform(nightLeafValue).setGroup(renderGroup).onRenderUpdate(() => {
  const key = skyAccessLight.key * NIGHT_SKY_DIR_Y
  return nightLeafValue.set(skyAccessLight.groundLight - key, key * skyAccessLight.leafKey)
})
/** That light with the shares a hill's shadow leaves of the sky's and of the moon's (`nightFaceLight`). */
export const nightLevelLight = (skyShare: N | null, keyShare: N | null): N => (skyShare ? nightLeafLightU.x.mul(skyShare) : nightLeafLightU.x).add(keyShare ? nightLeafLightU.y.mul(keyShare) : nightLeafLightU.y)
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
 * the rock went black (#1156). `skyShare` is the part of the sky's light a hill's shadow
 * leaves here and `keyShare` of the moon's, which casts that shadow (#1844): counted whole, it left shaded meadow at 2 of 255.
 */
export const nightFaceLight = (n: N, skyShare: N | null = null, keyShare: N | null = null): N => {
  const sky = dot(n, nightSkyU.xyz).add(nightSkyU.w).max(0)
  const key = dot(n, nightKeyU).max(0)
  return (skyShare ? sky.mul(skyShare) : sky).add(keyShare ? key.mul(keyShare) : key)
}
const nightUpValue = new Vector3()
/** Straight up in view space. */
export const nightUpU: N = uniform(nightUpValue).setGroup(renderGroup).onRenderUpdate((frame) => {
  nightUpValue.set(0, 1, 0)
  return frame.camera ? nightUpValue.transformDirection(frame.camera.matrixWorldInverse) : nightUpValue
})
const nightGroundBounceTintValue = new Vector3(...CAVE_MIN_TINT)
/** Unit-luminance biome night ground-bounce tint (starlightGroundTint, #1317): warm terracotta on Fire, cool slate/ice on Alpine and Glacial. */
export const nightGroundBounceTintU: N = uniform(nightGroundBounceTintValue).setGroup(renderGroup).onRenderUpdate(() => {
  return nightGroundBounceTintValue.copy(skyAccessLight.groundTint)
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
