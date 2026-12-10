/**
 * The Omega's sculpted Class-A continuous manifold meshes (issue 451): one shared texture-free
 * base GLB (`omega-base.glb`) plus lightweight config-delta GLBs (`omega-delta-{offroad,tracks,6x6}.glb`)
 * under public/models/vehicles/, drawn in the browser in place of the box build of omegaBody.ts,
 * which stays as the headless fallback (and what shows until a file arrives).
 *
 * The files are baked in the game's frame (+X right, +Y up, -Z forward, origin 0.95 m above
 * the ground, OMEGA.groundY) with every node at the top level, unrotated:
 *   omega-body             the config's watertight Class-A exterior shell, roof frame, flares & trim
 *   omega-shared-front     shared lightbar, grille, skid, cowl, mirrors, pillars & welded cabin tub
 *   omega-shared-rear      shared tail lamps, D-pillars, tailgate trim, spare cover & hitch (shifted +1.30 m Z on 6x6)
 *   omega-drop-glass-side  door windows, swung upright and lowered DROP_GLASS m when the roof is off
 *   omega-drop-glass-back  tailgate window (shifted +1.30 m Z on 6x6)
 *   omega-roof             the four Sky Panels, which slide back under the solid rear roof
 *   omega-steering         wheel and column, turning about STEERING_PIVOT along STEERING_AXIS
 *   omega-wheel            one wheel, axle along X, its hub face toward -X (a left-hand wheel)
 *   omega-lod1/lod2        the whole truck on plain wheels, for the two distant detail levels
 * Materials arrive by name and are swapped for the body's own showroom materials
 * (OmegaBody.glbMaterial), so nothing from the file but its shape is used.
 */
import * as T from 'three/webgpu'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'

/** Shared base file carrying interior cabin, lamps, mirrors, Sky Panels, glass, steering, road wheel & Standard body. */
export const OMEGA_BASE_GLB = '/models/vehicles/omega-base.glb'

/** Optional per-build config-delta GLB composed on top of `OMEGA_BASE_GLB` (Standard lives inside base). */
export const OMEGA_DELTA_GLBS: Readonly<Record<number, string | null>> = {
  0: null,
  1: '/models/vehicles/omega-delta-offroad.glb',
  2: '/models/vehicles/omega-delta-tracks.glb',
  3: '/models/vehicles/omega-delta-6x6.glb',
}

/** Primary file per build (allowlisted by tools/runtime-assets-check.mjs's vehicle model pattern). */
export const OMEGA_GLBS: Readonly<Record<number, string>> = {
  0: OMEGA_BASE_GLB,
  1: '/models/vehicles/omega-delta-offroad.glb',
  2: '/models/vehicles/omega-delta-tracks.glb',
  3: '/models/vehicles/omega-delta-6x6.glb',
}

/** Rear hardware shift (+Z in game frame) applied to `omega-shared-rear` and `omega-drop-glass-back` on 6x6 Leviathan. */
export const OMEGA_6X6_REAR_SHIFT_Z = 1.30

export function omegaGlbUrl(build: number): string { return OMEGA_GLBS[build] ?? OMEGA_BASE_GLB }
export function omegaDeltaGlbUrl(build: number): string | null { return OMEGA_DELTA_GLBS[build] ?? null }
export function omegaGlbUrls(build: number): readonly string[] {
  const delta = omegaDeltaGlbUrl(build)
  return delta ? [OMEGA_BASE_GLB, delta] : [OMEGA_BASE_GLB]
}

/** Every material name the files use; OmegaBody maps each one. */
export const OMEGA_GLB_MATERIALS = [
  'paint', 'accent', 'gloss', 'matte', 'silver', 'glass', 'head', 'amber', 'fog', 'tail', 'cabin', 'seat', 'tyre', 'wheel',
  'trimlight', 'bronze', 'screen', 'mirror',
] as const
export type OmegaGlbMaterial = typeof OMEGA_GLB_MATERIALS[number]

/** The steering wheel's centre, and its column's axis (rising toward the driver). */
export const STEERING_PIVOT: readonly [number, number, number] = [-0.45, 0.36, -0.16]
export const STEERING_AXIS = new T.Vector3(0, Math.sin(0.42), Math.cos(0.42)).normalize()

const glbCache = new Map<string, Promise<GLTF>>()
let loader: GLTFLoader | null = null
/** One fetch and parse per file, shared by every truck; a failed load is forgotten so a later truck retries. */
export function loadOmegaGlb(url: string): Promise<GLTF> {
  let pending = glbCache.get(url)
  if (!pending) {
    loader ??= new GLTFLoader()
    pending = loader.loadAsync(url).catch(err => { glbCache.delete(url); throw err })
    glbCache.set(url, pending)
  }
  return pending
}

export interface OmegaGlbNodes {
  body: T.Object3D
  sharedFront?: T.Object3D
  sharedRear?: T.Object3D
  dropGlass?: T.Object3D
  dropGlassSide?: T.Object3D
  dropGlassBack?: T.Object3D
  roof: T.Object3D
  steering: T.Object3D
  wheel: T.Object3D
  pod?: T.Object3D
  lod1: T.Object3D
  lod2: T.Object3D
}
/**
 * Resolve named nodes from `baseScene` composed with an optional config `deltaScene`.
 * Throws when any required node is missing so the caller can keep the fallback build whole.
 */
export function omegaGlbNodes(baseScene: T.Object3D, deltaScene?: T.Object3D | null): OmegaGlbNodes {
  const get = (root: T.Object3D, name: string) => {
    const node = root.getObjectByName(name)
    if (!node) throw new Error(`Omega mesh has no ${name}`)
    return node
  }
  const pick = (name: string) => deltaScene?.getObjectByName(name) ?? get(baseScene, name)
  const dropGlass = baseScene.getObjectByName('omega-drop-glass') ?? undefined
  const dropGlassSide = baseScene.getObjectByName('omega-drop-glass-side') ?? undefined
  const dropGlassBack = baseScene.getObjectByName('omega-drop-glass-back') ?? undefined
  if (!dropGlass && (!dropGlassSide || !dropGlassBack)) {
    throw new Error('Omega mesh has no omega-drop-glass or omega-drop-glass-side/back')
  }
  return {
    body: pick('omega-body'),
    sharedFront: baseScene.getObjectByName('omega-shared-front') ?? undefined,
    sharedRear: baseScene.getObjectByName('omega-shared-rear') ?? undefined,
    dropGlass,
    dropGlassSide,
    dropGlassBack,
    roof: get(baseScene, 'omega-roof'),
    steering: get(baseScene, 'omega-steering'),
    wheel: pick('omega-wheel'),
    pod: deltaScene?.getObjectByName('omega-pod') ?? baseScene.getObjectByName('omega-pod') ?? undefined,
    lod1: pick('omega-lod1'),
    lod2: pick('omega-lod2'),
  }
}

/**
 * A copy of `node`'s meshes in `parent`'s frame (the file's scene), each on the material `map`
 * gives its name. Geometry is cloned, so the shared parsed file is never changed.
 */
export function bakeGlbNode(node: T.Object3D, map: (name: string) => T.Material, name: string, offsetZ = 0): T.Group {
  const group = new T.Group()
  group.name = name
  node.updateWorldMatrix(true, true)
  const root = node.parent ?? node
  const inverse = root.matrixWorld.clone().invert(), local = new T.Matrix4()
  node.traverse(o => {
    if (!(o instanceof T.Mesh)) return
    const source = Array.isArray(o.material) ? o.material[0] : o.material
    const geometry = o.geometry.clone()
    geometry.applyMatrix4(local.multiplyMatrices(inverse, o.matrixWorld))
    if (offsetZ !== 0) geometry.translate(0, 0, offsetZ)
    const mesh = new T.Mesh(geometry, map(source?.name ?? ''))
    mesh.name = `${name}:${source?.name ?? ''}`
    group.add(mesh)
  })
  return group
}

const smooth = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u) }
const clamp01 = (t: number) => Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0))

// ---- the Sky Panels (the owner, 9 December 2026: they slide back under the rear roof, front pair first) ----
// The bays as blender/omega_build.py lays them (BAYS, BOW), in the game's frame: the front pair's middle,
// the rear pair's, and the bow between them, z along the body (+Z back).
/** Middle of the front and the rear bay along the body, metres. */
export const ROOF_BAY_Z: readonly [number, number] = [-0.2015, 0.7355]
/** One bay to the next: the panels' length and the bow's. */
export const ROOF_BAY_PITCH = 0.937
/** The bow's middle: a roof triangle in front of it is a front panel's, behind it a rear one's. */
export const ROOF_BOW_Z = 0.267
/** How far each pair drops below the roof's skin to slide under it: the rears clear the shell, the fronts the rears. */
export const ROOF_DROP_REAR = 0.035, ROOF_DROP_FRONT = 0.062
/** The roof's front edge, and its rear lip on the 4x4 and the 6x6, along the body (blender ROOF_Y0, Y_SPOIL). */
const ROOF_FRONT_Z = -0.72, ROOF_LIP_Z = 2.15, ROOF_STRETCH = 1.3, ROOF_STOCK_SPAN = 2.87
/** The roof's measured top line as a share of its length (blender CROWN). */
const CROWN: readonly (readonly [number, number])[] = [[0, 0.945], [0.094, 0.96], [0.164, 0.97], [0.251, 0.982], [0.425, 0.993], [0.53, 0.995], [0.634, 0.99], [0.739, 0.982], [0.843, 0.972], [0.948, 0.958], [1, 0.948]]

/** The roof's top at `z` along the body, metres up from the origin (blender crown(), piecewise linear). */
export function omegaRoofCrown(z: number, is6x6 = false): number {
  const d = z - ROOF_FRONT_Z, span = ROOF_LIP_Z + (is6x6 ? ROOF_STRETCH : 0) - ROOF_FRONT_Z, peak = 0.53 * ROOF_STOCK_SPAN
  const u = clamp01(d <= peak ? d / ROOF_STOCK_SPAN : 0.53 + 0.47 * (d - peak) / (span - peak))
  for (let i = 1; i < CROWN.length; i++) {
    const [u1, y1] = CROWN[i]
    if (u <= u1) { const [u0, y0] = CROWN[i - 1]; return y0 + (y1 - y0) * (u - u0) / (u1 - u0) }
  }
  return CROWN[CROWN.length - 1][1]
}
const crownSlope = (z: number, is6x6: boolean) => (omegaRoofCrown(z + 0.05, is6x6) - omegaRoofCrown(z - 0.05, is6x6)) / 0.1

export interface RoofPanelPose {
  /** Offset from closed, metres: up and back along the body. */
  dy: number; dz: number
  /** Turn about +X, radians, so the panel lies along the roof where it has slid to. */
  tilt: number
}

/**
 * Where Sky Panel `index` (0 front left, 1 front right, 2 rear left, 3 rear right) is for an opening
 * amount `open` (0 closed, 1 off). The front pair drops a little and slides back under the rear pair
 * over the first half; then the rear pair drops and slides back under the solid rear roof, carrying
 * the front pair stacked under it. The right panel of each pair follows its left a moment later.
 * Each panel follows the roof's curve as it goes, so it never shows through the skin above it.
 */
export function omegaRoofPanelPose(index: number, open: number, is6x6 = false, out: RoofPanelPose = { dy: 0, dz: 0, tilt: 0 }): RoofPanelPose {
  const t = clamp01(open), front = index < 2, lag = index % 2 === 1 ? 0.05 : 0
  const a = clamp01((t - lag) / 0.45), b = clamp01((t - 0.5 - lag) / 0.45)
  const slideA = ROOF_BAY_PITCH * smooth((a - 0.15) / 0.85), slideB = ROOF_BAY_PITCH * smooth((b - 0.15) / 0.85)
  const z0 = ROOF_BAY_Z[front ? 0 : 1]
  const dz = front ? slideA + slideB : slideB
  const drop = front ? ROOF_DROP_FRONT * smooth(a / 0.2) : ROOF_DROP_REAR * smooth(b / 0.2)
  out.dz = dz + 0
  out.dy = omegaRoofCrown(z0 + dz, is6x6) - omegaRoofCrown(z0, is6x6) - drop + 0
  out.tilt = Math.atan(crownSlope(z0, is6x6)) - Math.atan(crownSlope(z0 + dz, is6x6)) + 0
  return out
}

// ---- the drop glass ----
// The side glass leans in toward the roof, and at the belt the door leaves it a slot between the
// door card's sill and the skin. Dropped straight, its top passed through the door card. So each pane
// first swings upright about its foot (over the first GLASS_SWING metres of its drop) and then goes
// straight down: every part of it passes the belt in the slot. The tailgate's glass does the same,
// swinging back to upright and stepping back off the tailgate's inner wall. Measured against the
// meshes in Blender (9 December 2026): no door card or tailgate wall is crossed at any depth.
/** How far the door and tailgate glass drops into the doors with the roof off, metres. */
export const DROP_GLASS = 0.46
/** The drop over which a pane swings upright. */
export const GLASS_SWING = 0.08
/** The side glass's lean (out per metre down) and the tailgate glass's (back per metre down). */
export const SIDE_GLASS_LEAN = 0.244, BACK_GLASS_LEAN = 0.49
/** How far the tailgate's glass steps back as it swings, metres. */
export const BACK_GLASS_STEP = 0.05

export interface GlassPose {
  /** How far every pane has dropped, metres. */
  drop: number
  /** The side panes' swing to upright and the tailgate pane's, radians (unsigned). */
  side: number
  back: number
  /** The tailgate pane's step back, metres. */
  step: number
}
/** The drop glass for an opening amount (0 up, 1 down in the doors). */
export function omegaGlassPose(open: number, out: GlassPose = { drop: 0, side: 0, back: 0, step: 0 }): GlassPose {
  const drop = DROP_GLASS * smooth(clamp01(open))
  const s = smooth(drop / GLASS_SWING)
  out.drop = drop
  out.side = Math.atan(SIDE_GLASS_LEAN) * s
  out.back = Math.atan(BACK_GLASS_LEAN) * s
  out.step = BACK_GLASS_STEP * s
  return out
}

/**
 * Split every mesh under `group` by triangle into `count` new groups, each triangle to the group
 * `classify` gives its centroid (x, y, z in `group`'s frame). The new meshes share their source's
 * material; each source geometry is disposed. Empty groups are returned empty.
 */
export function splitByTriangle(group: T.Object3D, count: number, classify: (x: number, y: number, z: number) => number): T.Group[] {
  const out = Array.from({ length: count }, () => new T.Group())
  const meshes: T.Mesh[] = []
  group.traverse(o => { if (o instanceof T.Mesh) meshes.push(o) })
  for (const mesh of meshes) {
    const g = mesh.geometry, pos = g.attributes.position, index = g.index
    const tris = index ? index.count / 3 : pos.count / 3
    const buckets: number[][] = out.map(() => [])
    for (let t = 0; t < tris; t++) {
      const a = index ? index.getX(t * 3) : t * 3, b = index ? index.getX(t * 3 + 1) : t * 3 + 1, c = index ? index.getX(t * 3 + 2) : t * 3 + 2
      const k = classify((pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3, (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3)
      buckets[Math.max(0, Math.min(count - 1, k))].push(a, b, c)
    }
    for (let k = 0; k < count; k++) {
      const idx = buckets[k]
      if (idx.length === 0) continue
      // Compact referenced vertices per bucket so Box3 / boundingSphere reflect ONLY this piece's triangles.
      const remap = new Map<number, number>()
      const kept: number[] = []
      const newIndex: number[] = new Array(idx.length)
      for (let i = 0; i < idx.length; i++) {
        const old = idx[i]
        let mapped = remap.get(old)
        if (mapped === undefined) {
          mapped = kept.length
          remap.set(old, mapped)
          kept.push(old)
        }
        newIndex[i] = mapped
      }
      const part = new T.BufferGeometry()
      for (const [attrName, attr] of Object.entries(g.attributes)) {
        const itemSize = attr.itemSize
        const src = attr.array
        const Ctor = src.constructor as new (len: number) => typeof src
        const dst = new Ctor(kept.length * itemSize)
        for (let i = 0; i < kept.length; i++) {
          const sOff = kept[i] * itemSize, dOff = i * itemSize
          for (let c = 0; c < itemSize; c++) dst[dOff + c] = src[sOff + c]
        }
        part.setAttribute(attrName, new T.BufferAttribute(dst, itemSize, attr.normalized))
      }
      part.setIndex(newIndex)
      part.computeBoundingBox()
      part.computeBoundingSphere()
      const m = new T.Mesh(part, mesh.material)
      m.name = `${mesh.name}#${k}`
      m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow
      m.userData = { ...mesh.userData }
      out[k].add(m)
    }
    g.dispose()
  }
  return out
}

/**
 * Hang `part` from a pivot at `at` in its parent's frame: the returned group stands at `at`, and
 * the part inside it is moved back by as much, so turning the pivot turns the part about `at`.
 */
export function pivotAt(part: T.Object3D, at: T.Vector3, name: string): T.Group {
  const pivot = new T.Group()
  pivot.name = name
  pivot.position.copy(at)
  part.position.sub(at)
  pivot.add(part)
  return pivot
}

/** The largest distance of any vertex from the X axis: a wheel's outer radius, tread included. */
export function outerRadius(root: T.Object3D): number {
  let r = 0
  root.traverse(o => {
    if (!(o instanceof T.Mesh)) return
    const p = o.geometry.attributes.position
    for (let i = 0; i < p.count; i++) r = Math.max(r, Math.hypot(p.getY(i), p.getZ(i)))
  })
  return r
}
