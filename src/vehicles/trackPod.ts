/**
 * Shared industrial track-pod mounting and animation helpers for Cyber (#450) and Omega (#451).
 *
 * Both trucks mount the exact same texture-free GLB track pod (/models/vehicles/cyber-wheel-track.glb)
 * parameterized to the owner's chamfer-a stance:
 *   - 1.65 m pod length (auto-derived from Track_Belt's bounding box so both the 1.095 m pod and
 *     the upcoming 1.65 m showroom industrial Mattracks truss GLB mount at exact target length)
 *   - 0.39 m belt width (0.195 m half-width), bottom of belt anchored flush to -targetRadius
 *   - +0.15 m suspension lift, tucked hub stance, +/-15 deg all-4-tracks counter-phase & crab steer
 *   - Left/right mirroring with matched world-travel sprocket spin and belt UV scroll direction
 */
import * as T from 'three/webgpu'

/** Shared texture-free track pod GLB path (allowlisted in tools/runtime-assets-check.mjs). */
export const SHARED_TRACK_POD_GLB = '/models/vehicles/cyber-wheel-track.glb'

/** Owner-locked chamfer-a track pod geometry & steering envelope. */
export const TRACK_POD_TARGET_LENGTH = 1.65
export const TRACK_POD_HALF_WIDTH = 0.195
export const TRACK_POD_MAX_STEER_DEG = 15
export const TRACK_POD_LIFT = 0.15

export interface TrackPodHandle {
  readonly root: T.Group
  readonly scaleNode: T.Group
  readonly rock: T.Group
  readonly sprocket: T.Group | null
  readonly belts: readonly T.Mesh[]
  readonly flipped: boolean
  readonly baseRadiusScale: number
  readonly baseWidthScale: number
}

function isDescendantOf(node: T.Object3D, ancestor: T.Object3D | null): boolean {
  if (!ancestor) return false
  for (let cur: T.Object3D | null = node; cur; cur = cur.parent) {
    if (cur === ancestor) return true
  }
  return false
}

export interface MountTrackPodOptions {
  readonly podScene: T.Object3D
  readonly side: number
  readonly targetRadius: number
  readonly targetLength?: number
  readonly targetHalfWidth?: number
  readonly namePrefix: string
  readonly mapMaterial: (name: string) => T.Material
  readonly isBeltMaterial?: (mat: T.Material, meshName: string) => boolean
  readonly owned: T.BufferGeometry[]
}

/**
 * Clone and mount one track pod corner from `podScene` (`WheelRoot` or root), scaled cleanly to
 * `targetLength` and `targetHalfWidth` with the lowest point of `Track_Belt` anchored at
 * `y = -targetRadius` so the tread contacts the ground exactly where the physics ray lands.
 */
export function mountTrackPodCorner(opts: MountTrackPodOptions): TrackPodHandle {
  const targetLength = opts.targetLength ?? TRACK_POD_TARGET_LENGTH
  const targetHalfWidth = opts.targetHalfWidth ?? TRACK_POD_HALF_WIDTH
  const wheelRootSrc = opts.podScene.getObjectByName('WheelRoot') ?? opts.podScene
  wheelRootSrc.updateMatrixWorld(true)
  const invWheel = wheelRootSrc.matrixWorld.clone().invert()
  const srcSprocket = wheelRootSrc.getObjectByName('Track_Sprocket') ?? null
  const invSprocket = srcSprocket ? srcSprocket.matrixWorld.clone().invert() : null
  const mLocal = new T.Matrix4()

  const root = new T.Group()
  root.name = opts.namePrefix
  const scaleNode = new T.Group()
  scaleNode.name = `${opts.namePrefix}-scale`
  const rock = new T.Group()
  rock.name = `${opts.namePrefix}-rock`
  const podScale = new T.Group()
  podScale.name = `${opts.namePrefix}-pod-scale`
  const sideFlip = new T.Group()
  const flipped = opts.side < 0
  if (flipped) sideFlip.rotation.y = Math.PI

  const sprocket = new T.Group()
  sprocket.name = `${opts.namePrefix}-sprocket`
  if (srcSprocket) {
    mLocal.multiplyMatrices(invWheel, srcSprocket.matrixWorld)
    sprocket.position.setFromMatrixPosition(mLocal)
  }

  const belts: T.Mesh[] = []
  let hasSprocketMesh = false
  const beltBox = new T.Box3()
  const tmpBox = new T.Box3()

  wheelRootSrc.traverse(o => {
    if (!(o instanceof T.Mesh)) return
    const srcMat = Array.isArray(o.material) ? o.material[0] : o.material
    const mat = opts.mapMaterial(srcMat?.name ?? '')
    const geo = o.geometry.clone()
    const inSprocket = isDescendantOf(o, srcSprocket) || o.name === 'Track_SprocketMesh'
    if (inSprocket && invSprocket) {
      mLocal.multiplyMatrices(invSprocket, o.matrixWorld)
      geo.applyMatrix4(mLocal)
    } else {
      mLocal.multiplyMatrices(invWheel, o.matrixWorld)
      geo.applyMatrix4(mLocal)
    }
    opts.owned.push(geo)
    const mesh = new T.Mesh(geo, mat)
    mesh.name = o.name
    mesh.castShadow = mesh.receiveShadow = true
    if (inSprocket) {
      hasSprocketMesh = true
      sprocket.add(mesh)
    } else {
      const isBelt = o.name === 'Track_Belt' || Boolean(opts.isBeltMaterial?.(mat, o.name))
      if (isBelt) {
        mesh.userData.trackScroll = 0
        belts.push(mesh)
        geo.computeBoundingBox()
        if (geo.boundingBox) beltBox.union(geo.boundingBox)
      }
      sideFlip.add(mesh)
    }
  })

  if (hasSprocketMesh) sideFlip.add(sprocket)

  // Measure the belt (or whole pod fallback) to scale cleanly to exact targetLength & targetHalfWidth
  // and place the belt's lowest contact face at y = -targetRadius.
  if (beltBox.isEmpty()) {
    sideFlip.traverse(o => {
      if (!(o instanceof T.Mesh)) return
      o.geometry.computeBoundingBox()
      if (o.geometry.boundingBox) {
        tmpBox.copy(o.geometry.boundingBox)
        beltBox.union(tmpBox)
      }
    })
  }
  const rawLen = beltBox.isEmpty() ? 1.095 : Math.max(0.2, beltBox.max.z - beltBox.min.z)
  const rawHalfW = beltBox.isEmpty() ? TRACK_POD_HALF_WIDTH : Math.max(0.05, (beltBox.max.x - beltBox.min.x) * 0.5)
  const rawBottom = beltBox.isEmpty() ? -0.46 : beltBox.min.y

  const lenScale = targetLength / rawLen
  const widthScale = targetHalfWidth / rawHalfW
  podScale.scale.set(widthScale, lenScale, lenScale)
  podScale.position.y = -opts.targetRadius - rawBottom * lenScale

  podScale.add(sideFlip)
  rock.add(podScale)
  scaleNode.add(rock)
  root.add(scaleNode)

  return {
    root,
    scaleNode,
    rock,
    sprocket: hasSprocketMesh ? sprocket : null,
    belts,
    flipped,
    baseRadiusScale: 1,
    baseWidthScale: 1,
  }
}

/**
 * Update a mounted track pod's rock pitch, drive sprocket spin, and directional belt scroll.
 *
 * `runMetres` grows when moving forward and shrinks when reversing. On the mirrored left side
 * (`flipped = true`, rotated 180 deg around Y), both sprocket rotation and local belt UV scroll
 * negate so both sides visually roll backward on the ground when driving forward and reverse
 * strictly with commanded throttle.
 */
/** Update drive sprocket spin and directional belt UV scroll without touching rock pitch. */
export function updateTrackPodScroll(handle: TrackPodHandle, runMetres: number, wheelRadius: number): void {
  const spinRad = -runMetres / Math.max(0.1, wheelRadius)
  if (handle.sprocket) handle.sprocket.rotation.x = handle.flipped ? -spinRad : spinRad
  const scroll = handle.flipped ? -runMetres : runMetres
  for (let i = 0; i < handle.belts.length; i++) {
    handle.belts[i].userData.trackScroll = scroll
  }
}

export function updateTrackPodAnim(handle: TrackPodHandle, rockAngle: number, runMetres: number, wheelRadius: number): void {
  handle.rock.rotation.x = rockAngle
  updateTrackPodScroll(handle, runMetres, wheelRadius)
}
