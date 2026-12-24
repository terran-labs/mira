/**
 * Large ferns on the floor of a redwood grove (#1044), drawn. Where they grow is groveFernSites.ts.
 *
 * Drawn by proximity like the grass: three forms of one fern (largeFern.ts), the full one a few
 * metres round the camera, a lighter one past it and a silhouette out to the far reach, each one
 * instanced draw. The reaches are shares of the level's tree mesh reach (trees.coniferMidReach), each
 * up to a most, so a level that draws trees as meshes further draws ferns further, with no row of
 * its own. A form fades
 * in fully before the one inside it fades out, so a fern changing form is never a screen of holes.
 * No shadows of their own (a grove's floor is in its giants' shade), no collider: a fern leans away
 * from a hull beside it and lies down under one, as a whole plant (landParting.ts, fernLean.ts).
 */
import * as THREE from 'three/webgpu'
import { cameraPosition, float, length, uniform } from 'three/tsl'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { applyCurve, batchCurvePivot } from '../curve'
import { stationaryHistory } from './chainSlots'
import { ditherThreshold } from './conifers/coniferImpostor'
import { addPartingPlants, landPartKey, landPartPatch, landPartingPosition, type PartingPlant } from './landParting'
import { FERN_STRIDE, GROVE_FERN } from './groveFernSites'
import { largeFern, type FernLevel } from './redwoods/largeFern'
import { LEAF_TINT, useSubsurfaceLighting } from './surfaceLook'
import { useRoughEnvironment } from './vegBlend'

/** The fade between forms and at the far reach, metres. Set each frame by the one grove fern system. */
const FERN_FADE = { band: uniform(3) }
// A mesh draws its ferns from `fernFrom` to `fernTo` (userData, metres from the camera; per object,
// no pipeline of its own): it rises over the band before `from` and falls over the band after `to`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fernFrom = (uniform(-1e9) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => Number(object?.userData.fernFrom ?? -1e9))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fernTo = (uniform(1e9) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => Number(object?.userData.fernTo ?? 1e9))

/** The one material every form of the fern is drawn with. */
export function groveFernMaterial(): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1, metalness: 0 })
  material.name = 'Grove ferns'
  useSubsurfaceLighting(material, float(1), LEAF_TINT, false)
  useRoughEnvironment(material)
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  material.positionNode = landPartingPosition('lean')
  Object.assign(material, { stationaryPositionHistory: stationaryHistory() })
  // Measured to the fern's root, so a whole plant changes form together.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const root = batchCurvePivot('instance') as any
  const distance = length(root.sub(cameraPosition)).toVarying()
  const rise = distance.sub(fernFrom.sub(FERN_FADE.band)).div(FERN_FADE.band).clamp()
  const fall = distance.sub(fernTo).div(FERN_FADE.band).clamp()
  const threshold = ditherThreshold()
  material.opacityNode = fall.greaterThan(threshold).or(rise.lessThan(threshold)).select(float(0), float(1))
  material.alphaTest = 0.5
  applyCurve(material, 'instance')
  return material
}

/**
 * One form of the fern as a plain mesh: the ground cover's builder packs a track reading place in the
 * colour's fourth number and a shape attribute for its own shader (flora.ts); here just place and colour.
 */
function fernGeometry(level: FernLevel): THREE.BufferGeometry {
  const source = largeFern(7, level)
  const geometry = new THREE.BufferGeometry()
  geometry.name = `grove-fern-${level}`
  geometry.setAttribute('position', source.getAttribute('position'))
  const colors = source.getAttribute('color')
  const rgb = new THREE.BufferAttribute(new Float32Array(colors.count * 3), 3)
  for (let i = 0; i < colors.count; i++) rgb.setXYZ(i, colors.getX(i), colors.getY(i), colors.getZ(i))
  geometry.setAttribute('color', rgb)
  geometry.computeVertexNormals()
  return geometry
}

/**
 * Shares of the tree mesh reach that the full, lighter and silhouette ferns are drawn to, and the
 * most metres of each. A grove's floor is ferns (groveFernSites.ts), so the silhouettes go as far as
 * the trees stand as meshes: a floor that ended at 29 m on a phone showed bare litter down an avenue.
 */
export const FERN_REACH = { near: 0.065, mid: 0.35, far: 1 } as const
export const FERN_REACH_MOST = { near: 9, mid: 26, far: 90 } as const
/** How far each form is drawn at a level whose trees stand as meshes out to `treeReach` metres. */
export function fernReaches(treeReach: number): { near: number; mid: number; far: number } {
  return {
    near: Math.min(FERN_REACH_MOST.near, treeReach * FERN_REACH.near),
    mid: Math.min(FERN_REACH_MOST.mid, treeReach * FERN_REACH.mid),
    far: Math.min(FERN_REACH_MOST.far, treeReach * FERN_REACH.far),
  }
}
const LEVELS = ['near', 'mid', 'far'] as const
/** Most ferns drawn at once in each form (a parting key holds 4096 a mesh, landParting.ts). */
const CAPACITY = [96, 768, 4096] as const
const BUCKET = 32

export class GroveFerns {
  readonly group = new THREE.Group()
  /** Ferns drawn in each form and their triangles, at the last update. */
  readonly stats = { near: 0, mid: 0, far: 0, triangles: 0 }
  readonly count: number
  private readonly meshes: THREE.InstancedMesh[]
  private readonly triangles: number[]
  private readonly cells = new Map<number, number[]>()
  private readonly side: number
  private readonly patches: number[]
  private partList: PartingPlant[] = []
  private readonly stopParting = addPartingPlants(() => this.partList)
  private readonly m = new THREE.Matrix4()
  private readonly p = new THREE.Vector3()
  private readonly q = new THREE.Quaternion()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()

  constructor(private readonly sites: Float32Array, private readonly worldSize: number, material: THREE.MeshStandardNodeMaterial) {
    this.count = sites.length / FERN_STRIDE
    this.group.name = 'Grove ferns'
    this.side = Math.max(1, Math.round(worldSize / BUCKET))
    for (let i = 0; i < this.count; i++) {
      const key = this.key(Math.floor((sites[i * FERN_STRIDE] + worldSize / 2) / BUCKET), Math.floor((sites[i * FERN_STRIDE + 2] + worldSize / 2) / BUCKET))
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, list = [])
      list.push(i)
    }
    this.triangles = []
    this.patches = []
    this.meshes = LEVELS.map((level, k) => {
      const geometry = fernGeometry(level)
      this.triangles.push(geometry.getAttribute('position').count / 3)
      const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, Math.min(this.count, CAPACITY[k])))
      mesh.name = `Grove fern ${level}`
      mesh.count = 0
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
      mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
      mesh.matrixAutoUpdate = false
      // Only the two forms a hull can reach look their ferns up to lean from it or lie under it.
      const patch = k < 2 ? landPartPatch() : -1
      if (patch >= 0) mesh.userData.partPatch = patch
      this.patches.push(patch)
      this.group.add(mesh)
      return mesh
    })
  }

  private key(cx: number, cz: number): number {
    const n = this.side
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  /** The three forms with one fern each in front of the camera, to build their pipeline behind the cover. */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    for (const mesh of this.meshes) {
      if (mesh.count === 0) {
        camera.getWorldDirection(this.p).multiplyScalar(4).add(camera.position)
        mesh.setMatrixAt(0, this.m.compose(this.p, this.q.identity(), this.s.setScalar(0.001)))
        mesh.instanceMatrix.needsUpdate = true
        mesh.count = 1
        mesh.visible = true
      }
      yield mesh
    }
  }

  /** Choose each fern's form for this camera. `treeReach` is the level's tree mesh reach, metres. */
  update(camera: THREE.Camera, frustum: THREE.Frustum | null, treeReach: number): void {
    const cam = camera.position, size = this.worldSize, d = this.sites
    const band = Math.min(4, treeReach * 0.03)
    FERN_FADE.band.value = band
    const { near, mid, far } = fernReaches(treeReach)
    // Each form is whole between its two edges; the next one out has risen before this one falls.
    const from = [-1e9, near, mid], to = [near, mid, far - band]
    this.meshes.forEach((mesh, k) => { mesh.userData.fernFrom = from[k]; mesh.userData.fernTo = to[k]; mesh.count = 0 })
    this.partList = []
    const cx0 = Math.floor((cam.x + size / 2 - far) / BUCKET), cx1 = Math.floor((cam.x + size / 2 + far) / BUCKET)
    const cz0 = Math.floor((cam.z + size / 2 - far) / BUCKET), cz1 = Math.floor((cam.z + size / 2 + far) / BUCKET)
    for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) {
      const list = this.cells.get(this.key(cx, cz))
      if (!list) continue
      for (const i of list) {
        const o = i * FERN_STRIDE
        let x = d[o], z = d[o + 2]
        if (size > 0) { x -= size * Math.round((x - cam.x) / size); z -= size * Math.round((z - cam.z) / size) }
        const y = d[o + 1], scale = d[o + 3]
        const dist = Math.hypot(x - cam.x, y - cam.y, z - cam.z)
        if (dist >= far) continue
        if (frustum) {
          this.sphere.center.set(x, y + 0.6 * scale, z)
          this.sphere.radius = 2 * scale
          if (!frustum.intersectsSphere(this.sphere)) continue
        }
        const turn = d[o + 4] * Math.PI / 16
        this.m.compose(this.p.set(x, y - 0.04, z), this.q.set(0, Math.sin(turn), 0, Math.cos(turn)), this.s.setScalar(scale))
        // A little lighter or darker by the plant, the same in every form.
        const tint = 0.86 + 0.28 * (((i * 2654435761) >>> 0) % 256) / 255
        this.c.setRGB(tint, tint, tint * 0.96)
        for (let k = 0; k < 3; k++) {
          if (dist < from[k] - band || dist >= to[k] + band) continue
          const mesh = this.meshes[k]
          if (mesh.count >= mesh.instanceMatrix.count) continue
          const slot = mesh.count++
          mesh.setMatrixAt(slot, this.m)
          mesh.setColorAt(slot, this.c)
          if (this.patches[k] >= 0) this.partList.push({ x: d[o], y: y - 0.04, z: d[o + 2], key: landPartKey(this.patches[k], slot), reach: GROVE_FERN.reach * scale })
        }
      }
    }
    let triangles = 0
    this.meshes.forEach((mesh, k) => {
      this.stats[LEVELS[k]] = mesh.count
      triangles += mesh.count * this.triangles[k]
      mesh.visible = mesh.count > 0
      if (!mesh.count) return
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor!.clearUpdateRanges()
      mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
      mesh.instanceColor!.needsUpdate = true
    })
    this.stats.triangles = triangles
  }

  dispose(): void {
    this.stopParting()
    this.partList = []
    for (const mesh of this.meshes) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      retire(mesh)
    }
    this.group.removeFromParent()
  }
}
