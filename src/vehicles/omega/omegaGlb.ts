/**
 * The Omega's sculpted meshes (issue 451): one texture-free GLB per build in
 * public/models/vehicles/omega-*.glb, drawn in the browser in place of the box build of
 * omegaBody.ts, which stays as the headless fallback (and what shows until a file arrives).
 *
 * The files are baked in the game's frame (+X right, +Y up, -Z forward, origin 0.95 m above
 * the ground, OMEGA.groundY) with every node at the top level, unrotated:
 *   omega-body        the close build, one mesh a material
 *   omega-drop-glass  door and tailgate windows, lowered DROP_GLASS m when the roof is off
 *   omega-roof        the four roof panels and the front spine, which come off
 *   omega-steering    wheel and column, turning about STEERING_PIVOT along STEERING_AXIS
 *   omega-wheel       one wheel, axle along X, its hub face toward -X (a left-hand wheel)
 *   omega-pod         tracks only: one pod (not drawn yet; omegaWheels.ts keeps its belt)
 *   omega-lod1/lod2   the whole truck on plain wheels, for the two distant detail levels
 * Materials arrive by name and are swapped for the body's own showroom materials
 * (OmegaBody.glbMaterial), so nothing from the file but its shape is used.
 */
import * as T from 'three/webgpu'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'

/** The build number's file (allowlisted by tools/runtime-assets-check.mjs's vehicle model pattern). */
export const OMEGA_GLBS: Readonly<Record<number, string>> = {
  0: '/models/vehicles/omega-stock.glb',
  1: '/models/vehicles/omega-offroad.glb',
  2: '/models/vehicles/omega-tracks.glb',
  3: '/models/vehicles/omega-6x6.glb',
}
export function omegaGlbUrl(build: number): string { return OMEGA_GLBS[build] ?? OMEGA_GLBS[0] }

/** Every material name the files use; OmegaBody maps each one. */
export const OMEGA_GLB_MATERIALS = [
  'paint', 'accent', 'gloss', 'matte', 'silver', 'glass', 'head', 'amber', 'fog', 'tail', 'cabin', 'seat', 'tyre', 'wheel',
  'trimlight', 'bronze', 'screen', 'mirror',
] as const
export type OmegaGlbMaterial = typeof OMEGA_GLB_MATERIALS[number]

/** How far the door and tailgate glass drops into the doors with the roof off, metres. */
export const DROP_GLASS = 0.5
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
  body: T.Object3D; dropGlass: T.Object3D; roof: T.Object3D; steering: T.Object3D
  wheel: T.Object3D; pod?: T.Object3D; lod1: T.Object3D; lod2: T.Object3D
}
/** The named nodes of a parsed file; throws when one the game needs is missing. */
export function omegaGlbNodes(scene: T.Object3D): OmegaGlbNodes {
  const get = (name: string) => {
    const node = scene.getObjectByName(name)
    if (!node) throw new Error(`Omega mesh has no ${name}`)
    return node
  }
  return {
    body: get('omega-body'), dropGlass: get('omega-drop-glass'), roof: get('omega-roof'), steering: get('omega-steering'),
    wheel: get('omega-wheel'), pod: scene.getObjectByName('omega-pod') ?? undefined, lod1: get('omega-lod1'), lod2: get('omega-lod2'),
  }
}

/**
 * A copy of `node`'s meshes in `parent`'s frame (the file's scene), each on the material `map`
 * gives its name. Geometry is cloned, so the shared parsed file is never changed.
 */
export function bakeGlbNode(node: T.Object3D, map: (name: string) => T.Material, name: string): T.Group {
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
    const mesh = new T.Mesh(geometry, map(source?.name ?? ''))
    mesh.name = `${name}:${source?.name ?? ''}`
    group.add(mesh)
  })
  return group
}

const smooth = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u) }
/**
 * The sculpted roof and drop glass for an opening amount (0 closed, 1 off): the roof lifts off
 * its rails, then tucks away to nothing over its own middle; the door glass sinks into the doors.
 * Transforms only: the roof shares the body's glass, whose look is built once.
 */
export function omegaGlbRoofPose(open: number, out = { lift: 0, scale: 1, drop: 0, shown: true }): typeof out {
  const t = Math.max(0, Math.min(1, Number.isFinite(open) ? open : 0))
  out.lift = 0.32 * smooth(t / 0.45)
  out.scale = 1 - smooth((t - 0.45) / 0.55)
  out.drop = DROP_GLASS * smooth(t)
  out.shown = t < 1
  return out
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
