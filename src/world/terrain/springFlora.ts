import * as THREE from 'three/webgpu'
import { RAPIER, groups, GROUP_ALL, GROUP_TERRAIN, TIMBER_GROUPS, WALKER_ONLY_GROUPS } from '../../core/physics'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import {
  floraBend, floraLaunch, floraFlip, floraWakeStrength, floraGearForce,
  mushroomSpringPop, mushroomSpringResistance, mushroomSpringUpgrade, mushroomWheelGive, sceneryStemStrength,
} from '../../../shared/previewParams'
import {
  MUSHROOM_CAP_COLLIDER, bendMushroomColliders, mushroomBentPoint, mushroomCapColliders, mushroomColliders, mushroomResistance,
  mushroomCapBounds, mushroomRestPoint, smallMushroom, type CapBounds, type MushroomContact,
} from './mushroomContact'
import { SceneryOccupancy } from './sceneryOccupancy'
import { bendChainColliders, chainBentPoint, chainColliders, plantChainReach, plantChainSoftDrag, plantChainYield, type PlantChain } from './plantChain'
import { newLean, recover, type Lean } from './sceneryContact'
import type { FloraPick } from '../Terrain'

/** A wheel or track pod as a vehicle reports it (`Vehicle.getWaterWheels`): hub in the body's frame and radius. */
export interface FloraWheel { x: number; y: number; z: number; radius: number }
/** The wheels of the vehicle that owns `body`, or none: how a cap feels the wheels resting on it (issue 625). */
export type FloraWheels = (body: RAPIER.RigidBody) => readonly FloraWheel[] | undefined

export interface FloraPlant {
  x: number; y: number; z: number; yaw: number; radius: number
  mushroom?: MushroomContact
  /** For a cup held up by a trunk: metres from the ground to its foot. A car runs into the cup itself where that is low. */
  above?: number
  /** A plant cut into jointed bands from its own shape (plantChain.ts, issue 710). */
  chain?: PlantChain
  /** A firm foot and the measured centreline of the wood above it. */
  stem?: { core: number; points: Float32Array }
  /** Metres from a vehicle, level, inside which it has a body; 65 when not given. A dense stand keeps it near. */
  wake?: number
  shapes(): RAPIER.ColliderDesc[]
  /** Pose the drawing: its tilt about the root, and the same as a lean (x, z radians) for a drawing that bends itself. */
  draw(tilt: THREE.Quaternion, lean?: Readonly<Lean>): void
  visible(): boolean
  /** Optional edge-triggered callback when a vehicle body first makes physical contact with this plant. */
  onContact?: (body: RAPIER.RigidBody) => void
}
interface Active {
  pressure?: RAPIER.Collider
  /** The stem in level slices to bonnet height. `wall` is the slice as someone on foot meets it. */
  bark?: { centre: THREE.Vector3; bent: THREE.Vector3; band: RAPIER.Cylinder; wall: RAPIER.Collider }[]
  joints?: THREE.Vector3[]
  plant: FloraPlant; hinge: RAPIER.RigidBody; colliders: RAPIER.Collider[]; lean: Lean
  x: number; z: number; yawSin: number; yawCos: number; touchingBodies: Set<number>
  mushroom?: MushroomContact; popArmed: boolean
  chain?: PlantChain
  /** Seconds a solid chain has been held at its bend limit by a body still touching it. */
  pressed: number
  /** Its bend at the last press, radians, to see whether it is still going over. */
  lastBend: number
  /** Given way: the lean it is held at, away from the body in it (its limit, along the push). */
  holdX: number; holdZ: number
  /** A solid chain given way to a vehicle that pushed it as far as it bends: held over at its limit (issue 710). */
  yielding: boolean
  /** The curve its bent points follow: the mushroom's, or a chain's over its whole height. */
  curve?: MushroomContact
  /** A mushroom's cap: its pieces' bounding sphere and the index after its last piece. */
  cap?: { bounds: CapBounds; end: number }
  /** A leaf a car can get its nose under (`LIFT`): the room a vehicle beneath it has, and steps since one stood on it, 0 when none did. */
  leaf?: { lifting: boolean; angle: number; clear: number; borne: number }
}
/**
 * A leaf low enough to drive under gives way to what is beneath it (a Ripple Pad's, #568). Held solid, the leaf and the
 * ground were a wedge: an Omega that coasted in was pressed half a metre into the ground and no control freed it. So it
 * pushes nothing below it. It rides up on the roof, `gap` metres clear, and settles when the vehicle has gone. What
 * stands on it or runs into its rim meets it solid, as before. Radians, and radians a second up and down.
 */
const LIFT = { most: 0.9, up: 3, down: 1.2, gap: 0.05, over: 0.3 }
const MAX_LEAN_VEL = 18
const NO_LEAN = Object.freeze({ x: 0, z: 0, vx: 0, vz: 0 })
/** A wheel counts as on a cap within this much of its tread: a suspension ray's hit lands within it. */
const WHEEL_SLACK = 0.08
const hub = new THREE.Vector3(), bodyPose = new THREE.Quaternion(), capCentre = new THREE.Vector3(), wheelPoint = new THREE.Vector3(), down = new THREE.Vector3(), capPoint = new THREE.Vector3()

/** The cone, about the vehicle's down axis and about gravity, inside which the cap must lie from a hub (cos 45°). */
const UNDER_WHEEL_COS = Math.SQRT1_2
const capWorld = new THREE.Vector3(), capPose = new THREE.Quaternion()

/**
 * A chassis collider's bounding radius about its origin. Sizes are read live from the collider, as
 * a Zorb grows its ball in place (`setRadius`); a hull's radius is kept per shape object, which
 * `setShape` replaces. Infinity, never skipping, for a shape it does not know.
 */
const hullRadii = new WeakMap<RAPIER.Shape, number>()
function chassisRadius(col: RAPIER.Collider): number {
  switch (col.shapeType()) {
    case RAPIER.ShapeType.Ball: return col.radius()
    case RAPIER.ShapeType.Cuboid: case RAPIER.ShapeType.RoundCuboid: {
      const he = col.halfExtents()
      return he ? Math.hypot(he.x, he.y, he.z) + (col.shapeType() === RAPIER.ShapeType.RoundCuboid ? col.roundRadius() : 0) : Infinity
    }
    case RAPIER.ShapeType.Capsule: return col.halfHeight() + col.radius()
    case RAPIER.ShapeType.Cylinder: case RAPIER.ShapeType.Cone: return Math.hypot(col.halfHeight(), col.radius())
    case RAPIER.ShapeType.RoundCylinder: case RAPIER.ShapeType.RoundCone: return Math.hypot(col.halfHeight(), col.radius()) + col.roundRadius()
    case RAPIER.ShapeType.ConvexPolyhedron: case RAPIER.ShapeType.RoundConvexPolyhedron: {
      const shape = col.shape
      let r = hullRadii.get(shape)
      if (r === undefined) {
        const v = (shape as RAPIER.ConvexPolyhedron).vertices
        r = 0
        if (v) for (let i = 0; i < v.length; i += 3) r = Math.max(r, Math.hypot(v[i], v[i + 1], v[i + 2]))
        else r = Infinity
        r += (shape as RAPIER.RoundConvexPolyhedron).borderRadius ?? 0
        hullRadii.set(shape, r)
      }
      return r
    }
    default: return Infinity
  }
}

/**
 * Whether one cap piece lies under a wheel the way its suspension ray meets the ground: the
 * nearest point of the piece is within the wheel's reach and below the hub, within 45°, both along
 * the vehicle's `down` axis (unit, world frame) and along gravity. A wheel pressed against the
 * rim's side or caught under the lip is beside or below the cap, carries none of the vehicle's
 * weight onto it, and must not tip it (issue 625: an Omega nosed against a rim held the cap tilted
 * toward it). Writes the point to `out`.
 */
export function capUnderWheel(col: RAPIER.Collider, hub: THREE.Vector3, down: THREE.Vector3, radius: number, out: THREE.Vector3): boolean {
  const proj = col.projectPoint(hub, false)
  if (!proj) return false
  const p = proj.point
  const dx = p.x - hub.x, dy = p.y - hub.y, dz = p.z - hub.z
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
  const touch = radius + WHEEL_SLACK
  if (!proj.isInside && dist > touch) return false
  out.set(p.x, p.y, p.z)
  if (dist < 1e-3) return true
  // Outside, the cap's surface is below the hub. Inside, the hub has sunk into the cap from above,
  // so the nearest way out is up.
  const sign = proj.isInside ? -1 : 1
  const along = sign * (dx * down.x + dy * down.y + dz * down.z) / dist
  // The cap must also be below the hub in the world: a vehicle stood on its tail with its belly to
  // the cap has the rim "under" its wheels by its own axis, yet puts no weight on it (round 4: an
  // Omega nose-up against a rim held the cap tipped, and the tipped rim pinned its nose).
  const fall = -sign * dy / dist
  return along >= UNDER_WHEEL_COS && fall >= UNDER_WHEEL_COS
}
const tilt = new THREE.Quaternion(), rotation = new THREE.Quaternion(), invTilt = new THREE.Quaternion()
const pos = new THREE.Vector3(), velocity = new THREE.Vector3(), impulse = new THREE.Vector3(), point = new THREE.Vector3()
const tiltMat = new THREE.Matrix4(), tiltQuat = new THREE.Quaternion()
const anchorScratch = new THREE.Vector3()
const hit = new RAPIER.ShapeContact(0, new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3())
const still = new THREE.Vector3()
const pose = new THREE.Quaternion()
// The cast reports a local-space witness; apply the impulse at that chassis point.
const chassisScratch: RAPIER.Collider[] = []

const upright = new THREE.Quaternion()
const stemStart = new THREE.Vector3(), stemEnd = new THREE.Vector3(), stemUp = new THREE.Vector3(0, 1, 0)

// The bumper meets the yielding foot. Above it only the measured stalk is
// solid. Follow the mushroom curve with a capsule between each pair of joints.
function poseStem(entry: Active, world?: RAPIER.World) {
  const { hinge, lean, chain, joints, colliders } = entry
  for (const { centre, bent, wall } of entry.bark!) {
    chainBentPoint(chain!, lean.x, lean.z, centre, bent)
    wall.setTranslationWrtParent(bent)
    bent.x += entry.x; bent.y += entry.plant.y; bent.z += entry.z
  }
  const samples = entry.plant.stem!.points
  for (let i = 0; i < joints!.length; i++) {
    chainBentPoint(chain!, lean.x, lean.z, joints![i], stemEnd)
    if (i) {
      point.addVectors(stemStart, stemEnd).multiplyScalar(.5)
      impulse.subVectors(stemEnd, stemStart)
      const half = impulse.length() * .5
      rotation.setFromUnitVectors(stemUp, impulse.normalize())
      if (world) {
        const j = samples.length - (joints!.length - i) * 4
        const radius = (samples[j - 1] + samples[j + 3]) * .5 * chain!.girth
        const desc = RAPIER.ColliderDesc.capsule(half, radius).setCollisionGroups(TIMBER_GROUPS)
          .setTranslation(point.x, point.y, point.z).setRotation(rotation).setFriction(.05)
        colliders.push(world.createCollider(desc, hinge))
      } else {
        colliders[i - 1].setTranslationWrtParent(point)
        colliders[i - 1].setRotationWrtParent(rotation)
      }
    }
    stemStart.copy(stemEnd)
  }
}

function wakeStem(world: RAPIER.World, entry: Active) {
  const { points, core } = entry.plant.stem!
  const { girth, scale, yaw } = entry.chain!
  const c = Math.cos(yaw), s = Math.sin(yaw)
  entry.joints = []
  for (let k = 0; k < points.length; k += 4) {
    const x = points[k] * girth, y = points[k + 1] * scale, z = points[k + 2] * girth
    if (y < 2.5 && k + 5 < points.length && points[k + 5] * scale <= 2.5) continue
    entry.joints.push(new THREE.Vector3(x * c + z * s, Math.max(y, 2.5), z * c - x * s))
  }
  // At bonnet height the centre of the stalk can be well off its foot.
  // Probe the same taper in half-metre slices without adding solids. No
  // inclined face can kick the nose up and wheels still find the soil.
  entry.bark = []
  // A low flower ends at its throat. Never extend the last flare through the petals.
  const top = Math.min(2.5, points[points.length - 3] * scale)
  // Keep the short flower's flared rim separate from its narrow middle.
  const bands = top < 2.5 ? (points.length / 4 - 1) : 5
  const half = top / (2 * bands)
  for (let slice = 0; slice < bands; slice++) {
    const y = (2 * slice + 1) * half
    let i = 0
    while (i + 8 < points.length && points[i + 5] * scale < y) i += 4
    const f = (y / scale - points[i + 1]) / (points[i + 5] - points[i + 1])
    const at = (j: number) => THREE.MathUtils.lerp(points[i + j], points[i + j + 4], f) * girth
    const x = at(0), z = at(2)
    const centre = new THREE.Vector3(x * c + z * s, y, z * c - x * s)
    const radius = top < 2.5 ? Math.max(points[i + 3], points[i + 7]) * girth : at(3)
    // A spring that gives way to a bumper would let someone run into the wood. Only they meet these
    // slices as walls: upright, so nobody is kicked off the ground, and without the leaves.
    const wall = world.createCollider(RAPIER.ColliderDesc.cylinder(half, at(3)).setFriction(.05).setCollisionGroups(WALKER_ONLY_GROUPS), entry.hinge)
    entry.bark.push({ centre, bent: new THREE.Vector3(), band: new RAPIER.Cylinder(half, radius), wall })
  }
  poseStem(entry, world)
  entry.pressure = world.createCollider(RAPIER.ColliderDesc.cylinder((top + 1) / 2, core)
    .setTranslation(0, (top - 1) / 2, 0).setSensor(true), entry.hinge)
}

// The foot gives a stable load for a parked bumper. Limit the remaining
// compression by the nearest piece of bent bark along the hull.
function pressStem(entry: Active, body: RAPIER.RigidBody, dt: number) {
  const chain = entry.chain!
  const travel = Math.min(1, .94 * chain.girth)
  let depth = 0, nx = 0, nz = 0
  let near = false
  for (const chassis of chassisScratch) {
    if (!chassis.contactCollider(entry.pressure!, 2 * travel, hit)) continue
    near = true
    const length = Math.hypot(hit.normal1.x, hit.normal1.z)
    if (length < .7 || travel - hit.distance <= depth) continue
    depth = Math.min(travel, travel - hit.distance)
    nx = hit.normal1.x / length
    nz = hit.normal1.z / length
  }
  if (!near) return false
  let clearance = travel, inside = false
  for (const { band, bent } of entry.bark!) {
    for (const chassis of chassisScratch) {
      const hit = chassis.contactShape(band, bent, upright, travel)
      if (!hit || hit.distance >= clearance) continue
      const length = Math.hypot(hit.normal1.x, hit.normal1.z)
      // Deep in the wood the shortest way out can be up. It has no level
      // direction to give, but the hull is not clear of the bark.
      if (length < .7) { inside ||= hit.distance < 0; continue }
      clearance = hit.distance
      nx = hit.normal1.x / length
      nz = hit.normal1.z / length
    }
  }
  // Use the moving bark for the final squeeze only. A lightly resting
  // bumper must not be pushed away from a stalk it has yet to reach.
  const core = entry.plant.stem!.core
  const v = body.linvel(point)
  const speed = v.x * nx + v.z * nz
  const inward = Math.max(0, speed)
  // The foot's push fades once the bark is clear of the hull, or a car
  // held on the throttle stands off from a stalk that has bent away.
  const foot = depth / travel
  const load = Math.min(1, Math.max(foot * (inside ? 1 : THREE.MathUtils.clamp((.15 - clearance) / .15, 0, 1)), .42 - clearance / (2 * core)))
  // A fast hull needs the whole stroke for damping, even on the side
  // where the wood leans into its path. The damper cannot push at rest.
  const stroke = Math.max(foot, load, 1 - clearance / travel)
  if (!load && !(stroke && inward)) return false
  // Let the bark compress by up to five centimetres. Spread braking
  // over the approach so the last fraction of a step cannot take it all.
  const remaining = Math.min(travel - depth, Math.max(0, clearance + .05))
  const press = sceneryStemStrength.value * (22 * load + 8 * load ** 3)
  const brake = inward * (4 * stroke + Math.sqrt(stroke) * inward / Math.max(.05, 2 * remaining))
  // Do not spend more room than is left at the bonnet in this step.
  const take = Math.min(Math.max((press + brake) * dt, speed - remaining / dt), speed + Math.min(1, load * 2))
  // Both views see the impact and the sustained pressure. Only the owner
  // applies the level return impulse. Never add lift or steering torque.
  // The bumper loads the lower stem. Using the distant crown as the
  // lever here made a fast blow look just like resting against the bark.
  const swing = Math.min(inward, Math.max(0, take)) / Math.max(1, 2.5 * travel)
  entry.lean.vx += nx * swing
  entry.lean.vz += nz * swing
  entry.holdX += nx * load
  entry.holdZ += nz * load
  if (body.isDynamic() && take > 0) body.applyImpulse(impulse.set(nx, 0, nz).multiplyScalar(-body.mass() * take), true)
  return true
}

function setTiltQuat(lean: Lean, out: THREE.Quaternion): number {
  const angleSq = lean.x * lean.x + lean.z * lean.z
  if (!(angleSq > 0)) {
    out.set(0, 0, 0, 1)
    return 0
  }
  const angle = Math.sqrt(angleSq)
  const s = Math.sin(angle * 0.5) / angle
  out.set(lean.z * s, 0, -lean.x * s, Math.cos(angle * 0.5))
  return angle
}

/** Every sprung stand in the world, whichever planter made it. */
const standing = new Set<SpringFlora>()
/** What of a plant is solid below this height, metres from its root, is in a car's way. Its crown overhead is not. */
const CAR_HIGH = 2.2

/**
 * Whether the solid part of any sprung plant stands within `r` metres of the place, level. Every planter's springs are asked, so a new
 * plant is known here by having them. Soft ones, which push nobody, are left out. A plant has a body only near a vehicle, and is
 * known here wherever it is.
 */
export function sprungPlantWithin(x: number, z: number, r: number): boolean {
  for (const stand of standing) if (stand.solidWithin(x, z, r)) return true
  return false
}

/** Root-pivoted compound shapes. Only the nearest tile image has a physics body. */
export class SpringFlora {
  private index: SceneryOccupancy<FloraPlant & { clearance: number; category: string }>
  private active = new Map<FloraPlant, Active>()
  private byHandle = new Map<number, Active>()
  private activeList: Active[] = []
  private castHit?: RAPIER.ColliderShapeCastHit
  private hasPlants = false
  private readonly halfSize: number
  constructor(private world: RAPIER.World, private size: number) {
    this.halfSize = size * 0.5
    this.index = new SceneryOccupancy(size)
    standing.add(this)
  }

  /** `sprungPlantWithin`, of this stand's own plants. The index holds a plant in every cell within 65 m of it (`register`). */
  solidWithin(x: number, z: number, r: number): boolean {
    for (const plant of this.index.candidates(x, z)) {
      const { x: px, z: pz, chain, mushroom, above } = plant
      if (!mushroom && !plant.visible()) continue
      const wide = chain ? chain.soft ? 0 : plantChainReach(chain, CAR_HIGH)
        : !mushroom || smallMushroom(mushroom) ? 0
        : above === undefined ? mushroom.stem : above < CAR_HIGH ? mushroom.cap : 0
      if (wide > 0 && Math.hypot(wrapDelta(x, px, this.size), wrapDelta(z, pz, this.size)) < r + wide) return true
    }
    return false
  }

  register(plant: FloraPlant) {
    this.hasPlants = true
    this.index.register(Object.assign(plant, { clearance: 65, category: 'flora' }))
  }

  private inertiaOf(entry: Active): number {
    if (entry.chain) return entry.chain.resistance
    if (!entry.mushroom) return 1
    const res = mushroomResistance(entry.mushroom, mushroomSpringResistance.value)
    return Math.pow(res, 0.85)
  }

  private heightOf(entry: Active): number {
    return entry.mushroom ? entry.mushroom.height : entry.chain ? entry.chain.height : Math.max(1.5, entry.plant.radius * 0.65)
  }

  private addLeanVel(lean: Lean, dvx: number, dvz: number): void {
    if (!Number.isFinite(dvx + dvz)) return
    lean.vx += dvx
    lean.vz += dvz
    const sq = lean.vx * lean.vx + lean.vz * lean.vz
    if (sq > MAX_LEAN_VEL * MAX_LEAN_VEL) {
      const k = MAX_LEAN_VEL / Math.sqrt(sq)
      lean.vx *= k
      lean.vz *= k
    }
  }

  hasBody(bodyHandle: number): boolean {
    return this.byHandle.has(bodyHandle)
  }

  /**
   * Inject a directional velocity-scale impulse (m/s equivalent) into the springy plant owned by
   * `bodyHandle`, leveraged by world hit height `hitY` when provided.
   */
  impulseByBody(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    const entry = this.byHandle.get(bodyHandle)
    if (!entry) return false
    const gearScale = floraGearForce.value
    if (!(gearScale > 0)) return true
    const inertia = this.inertiaOf(entry)
    const height = this.heightOf(entry)
    const lever = hitY !== undefined
      ? Math.max(0.35, Math.min(1.6, ((hitY - entry.plant.y) / height) * 1.2 + 0.25))
      : 1
    let hx = ix, hz = iz
    // A nearly vertical strike still wobbles the plant along its current lean or a deterministic axis.
    const hSq = hx * hx + hz * hz
    if (hSq < 1e-4 && Math.abs(iy) > 0.05) {
      const leanSq = entry.lean.x * entry.lean.x + entry.lean.z * entry.lean.z
      if (leanSq > 1e-6) {
        const inv = Math.abs(iy) * 0.35 / Math.sqrt(leanSq)
        hx = entry.lean.x * inv
        hz = entry.lean.z * inv
      } else {
        const a = entry.plant.yaw
        hx = Math.cos(a) * Math.abs(iy) * 0.35
        hz = Math.sin(a) * Math.abs(iy) * 0.35
      }
    }
    const scale = (gearScale * lever) / inertia
    this.addLeanVel(entry.lean, hx * scale, hz * scale)
    return true
  }

  /** Record a world contact point as a rest-frame offset from the plant's root. */
  attachOffset(
    bodyHandle: number, worldPoint: { x: number; y: number; z: number },
    outLocal: { x: number; y: number; z: number },
  ): boolean {
    const entry = this.byHandle.get(bodyHandle)
    if (!entry) return false
    const size = this.size, half = this.halfSize
    let rx = worldPoint.x - entry.x
    if (size > 0 && (rx > half || rx < -half)) rx = wrapDelta(entry.x, worldPoint.x, size)
    let rz = worldPoint.z - entry.z
    if (size > 0 && (rz > half || rz < -half)) rz = wrapDelta(entry.z, worldPoint.z, size)
    const ry = worldPoint.y - entry.plant.y
    const angle = setTiltQuat(entry.lean, tilt)
    if (entry.curve) {
      mushroomRestPoint(entry.curve, entry.lean.x, entry.lean.z, angle, { x: rx, y: ry, z: rz }, outLocal)
    } else if (angle > 1e-6) {
      invTilt.copy(tilt).invert()
      anchorScratch.set(rx, ry, rz).applyQuaternion(invTilt)
      outLocal.x = anchorScratch.x; outLocal.y = anchorScratch.y; outLocal.z = anchorScratch.z
    } else {
      outLocal.x = rx; outLocal.y = ry; outLocal.z = rz
    }
    return true
  }

  /** Write the live bent world position of `localOffset` on `bodyHandle` into `outWorld`. */
  anchorWorld(
    bodyHandle: number, localOffset: { x: number; y: number; z: number }, outWorld: THREE.Vector3,
  ): boolean {
    const entry = this.byHandle.get(bodyHandle)
    if (!entry) return false
    const angle = setTiltQuat(entry.lean, tilt)
    if (entry.curve) {
      mushroomBentPoint(entry.curve, entry.lean.x, entry.lean.z, angle, localOffset, outWorld)
    } else if (angle > 1e-6) {
      outWorld.set(localOffset.x, localOffset.y, localOffset.z).applyQuaternion(tilt)
    } else {
      outWorld.set(localOffset.x, localOffset.y, localOffset.z)
    }
    outWorld.x += entry.x
    outWorld.y += entry.plant.y
    outWorld.z += entry.z
    return true
  }

  /** Radial blast pushing all active plants within `radius` metres outward from `at`. */
  blast(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    const list = this.activeList
    const gearScale = floraGearForce.value
    if (
      list.length === 0
      || !Number.isFinite(at.x + at.y + at.z)
      || !Number.isFinite(radius) || !(radius > 0)
      || !Number.isFinite(strength) || !(strength > 0)
      || !(gearScale > 0)
    ) return 0
    const rSq = radius * radius, invRSq = 1 / rSq
    const size = this.size, half = this.halfSize
    let count = 0
    for (let k = 0; k < list.length; k++) {
      const entry = list[k]
      const height = this.heightOf(entry)
      let dx = entry.x - at.x
      if (size > 0 && (dx > half || dx < -half)) dx = wrapDelta(at.x, entry.x, size)
      let dz = entry.z - at.z
      if (size > 0 && (dz > half || dz < -half)) dz = wrapDelta(at.z, entry.z, size)
      const dy = (entry.plant.y + height * 0.5) - at.y
      const dSq = dx * dx + dy * dy + dz * dz
      if (dSq >= rSq) continue
      const f = 1 - dSq * invRSq
      const falloff = f * f
      const hSq = dx * dx + dz * dz
      let nx: number, nz: number
      if (hSq > 1e-4) {
        const inv = 1 / Math.sqrt(hSq)
        nx = dx * inv; nz = dz * inv
      } else {
        nx = Math.cos(entry.plant.yaw); nz = Math.sin(entry.plant.yaw)
      }
      const mag = (strength * falloff * gearScale * 0.85) / this.inertiaOf(entry)
      this.addLeanVel(entry.lean, nx * mag, nz * mag)
      count++
    }
    return count
  }

  /** Forward cone gust pushing active plants along `dir` and slightly outward. */
  gust(
    origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number },
    range: number, coneCos: number, strength: number,
  ): number {
    const list = this.activeList
    const gearScale = floraGearForce.value
    if (
      list.length === 0
      || !Number.isFinite(origin.x + origin.y + origin.z)
      || !Number.isFinite(dir.x + dir.y + dir.z)
      || !Number.isFinite(range) || !(range > 0)
      || !Number.isFinite(coneCos)
      || !Number.isFinite(strength) || !(strength > 0)
      || !(gearScale > 0)
    ) return 0
    const rangeSq = range * range, invRange = 1 / range
    const size = this.size, half = this.halfSize
    let count = 0
    for (let k = 0; k < list.length; k++) {
      const entry = list[k]
      const height = this.heightOf(entry)
      let ox = entry.x - origin.x
      if (size > 0 && (ox > half || ox < -half)) ox = wrapDelta(origin.x, entry.x, size)
      let oz = entry.z - origin.z
      if (size > 0 && (oz > half || oz < -half)) oz = wrapDelta(origin.z, entry.z, size)
      const oy = (entry.plant.y + height * 0.55) - origin.y
      const distSq = ox * ox + oy * oy + oz * oz
      if (distSq < 0.04 || distSq >= rangeSq) continue
      const dist = Math.sqrt(distSq), invDist = 1 / dist
      const c = (ox * dir.x + oy * dir.y + oz * dir.z) * invDist
      if (c < coneCos) continue
      const falloff = 0.3 + 0.7 * (1 - dist * invRange)
      const hSq = ox * ox + oz * oz
      const outX = hSq > 1e-4 ? ox / Math.sqrt(hSq) : dir.x
      const outZ = hSq > 1e-4 ? oz / Math.sqrt(hSq) : dir.z
      let px = dir.x * 0.72 + outX * 0.28
      let pz = dir.z * 0.72 + outZ * 0.28
      const pSq = px * px + pz * pz
      if (pSq > 1e-6) { const invP = 1 / Math.sqrt(pSq); px *= invP; pz *= invP }
      else { px = outX; pz = outZ }
      const mag = (strength * falloff * gearScale * 0.75) / this.inertiaOf(entry)
      this.addLeanVel(entry.lean, px * mag, pz * mag)
      count++
    }
    return count
  }

  /** Pick the best active springy plant inside a forward cone (smallest angle, then nearest). */
  pickInCone(
    origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number },
    range: number, coneCos: number,
  ): (FloraPick & { score: number }) | null {
    const list = this.activeList
    if (
      list.length === 0
      || !Number.isFinite(origin.x + origin.y + origin.z)
      || !Number.isFinite(dir.x + dir.y + dir.z)
      || !Number.isFinite(range) || !(range > 0)
      || !Number.isFinite(coneCos)
    ) return null
    const rangeSq = range * range, invRange = 1 / range
    const size = this.size, half = this.halfSize
    let best: Active | null = null
    let bestScore = Infinity
    let bestLocalY = 0
    for (let k = 0; k < list.length; k++) {
      const entry = list[k]
      const localY = entry.mushroom ? entry.mushroom.neckHeight + (entry.mushroom.height - entry.mushroom.neckHeight) * 0.45 : this.heightOf(entry) * 0.6
      const angle = setTiltQuat(entry.lean, tilt)
      if (entry.curve) mushroomBentPoint(entry.curve, entry.lean.x, entry.lean.z, angle, { x: 0, y: localY, z: 0 }, anchorScratch)
      else anchorScratch.set(0, localY, 0).applyQuaternion(tilt)
      const wx = entry.x + anchorScratch.x
      const wy = entry.plant.y + anchorScratch.y
      const wz = entry.z + anchorScratch.z
      let ox = wx - origin.x
      if (size > 0 && (ox > half || ox < -half)) ox = wrapDelta(origin.x, wx, size)
      let oz = wz - origin.z
      if (size > 0 && (oz > half || oz < -half)) oz = wrapDelta(origin.z, wz, size)
      const oy = wy - origin.y
      const distSq = ox * ox + oy * oy + oz * oz
      if (distSq < 0.25 || distSq > rangeSq) continue
      const dist = Math.sqrt(distSq)
      const c = (ox * dir.x + oy * dir.y + oz * dir.z) / dist
      if (c < coneCos) continue
      const score = (1 - c) * 50 + dist * invRange
      if (score < bestScore) {
        bestScore = score
        best = entry
        bestLocalY = localY
      }
    }
    if (!best) return null
    const local = { x: 0, y: bestLocalY, z: 0 }
    this.anchorWorld(best.hinge.handle, local, anchorScratch)
    return {
      handle: best.hinge.handle,
      x: anchorScratch.x,
      y: anchorScratch.y,
      z: anchorScratch.z,
      local,
      score: bestScore,
    }
  }

  /**
   * How many of `wheels` (in `body`'s frame) touch the cap of `entry`, writing the mean contact
   * point to `out`. Each hub is projected onto the cap's pieces; a hub within its radius of one
   * (plus a little for the suspension ray) stands on it. A cheap distance check from the cap's
   * centre comes first, so wheels nowhere near the cap cost one subtraction each.
   */
  private wheelsOnCap(entry: Active, body: RAPIER.RigidBody, wheels: readonly FloraWheel[], out: THREE.Vector3): number {
    const m = entry.mushroom!
    const first = entry.colliders[MUSHROOM_CAP_COLLIDER]
    if (!first || !first.isValid()) return 0
    const c = first.translation()
    capCentre.set(c.x, c.y, c.z)
    const capReach = m.cap * 1.25 + (m.height - m.neckHeight)
    const t = body.translation(), r = body.rotation()
    bodyPose.set(r.x, r.y, r.z, r.w)
    let count = 0
    out.set(0, 0, 0)
    const pieces = mushroomCapColliders(entry.hinge, m)
    for (let w = 0; w < wheels.length; w++) {
      const wheel = wheels[w]
      hub.set(wheel.x, wheel.y, wheel.z).applyQuaternion(bodyPose)
      hub.x += t.x; hub.y += t.y; hub.z += t.z
      const reach = capReach + wheel.radius
      if (hub.distanceToSquared(capCentre) > reach * reach) continue
      down.set(0, -1, 0).applyQuaternion(bodyPose)
      for (let j = 0; j < pieces; j++) {
        if (!capUnderWheel(entry.colliders[MUSHROOM_CAP_COLLIDER + j], hub, down, wheel.radius, capPoint)) continue
        out.x += capPoint.x; out.y += capPoint.y; out.z += capPoint.z
        count++
        break
      }
    }
    if (count) out.multiplyScalar(1 / count)
    return count
  }

  /** Notes what of the vehicle in `chassisScratch` is beneath this leaf, and lets go of it if it is caught there. `capWorld` is the cap's middle. */
  private feelBeneath(entry: Active, start: number, end: number, sweep: number): void {
    const leaf = entry.leaf!
    for (let i = 0; i < chassisScratch.length; i++) {
      const chassis = chassisScratch[i], t = chassis.translation()
      const reach = entry.cap!.bounds.r + 3 * LIFT.gap + sweep + chassisRadius(chassis)
      const ex = t.x - capWorld.x, ey = t.y - capWorld.y, ez = t.z - capWorld.z
      if (ex * ex + ey * ey + ez * ez > reach * reach) continue
      for (let j = start; j < end; j++) {
        if (!chassis.contactCollider(entry.colliders[j], 3 * LIFT.gap + sweep, hit)) continue
        if (!leaf.lifting) {
          // Beneath: the leaf lies over the point where they meet. A leaf that someone stands on holds.
          if (hit.normal1.y < -LIFT.over) leaf.borne = 2
          if (leaf.borne || !(hit.normal1.y > LIFT.over) || hit.distance > LIFT.gap + sweep) continue
          const { x, z } = entry.cap!.bounds
          leaf.lifting = true
          leaf.angle = Math.max(0, -(entry.lean.x * x + entry.lean.z * z) / Math.max(1e-3, Math.hypot(x, z)))
          for (let k = start; k < end; k++) entry.colliders[k].setSensor(true)
        }
        leaf.clear = Math.min(leaf.clear, hit.distance)
      }
    }
  }

  /** Give a body to every plant within its wake of (px, py, pz). `own`: the player's body, which wakes every kind. */
  private wakeNear(px: number, py: number, pz: number, own: boolean): void {
    const size = this.size, half = this.halfSize
    const cands = this.index.candidates(px, pz)
    for (let c = 0; c < cands.length; c++) {
      const plant = cands[c]
      // Another vehicle wakes only a plant that keeps a near wake (a chain), and only one asleep:
      // a woken plant stays where the player's own image of it is.
      if (!own && (plant.wake === undefined || this.active.has(plant))) continue
      if (Math.abs(py - plant.y) > 65) continue
      const rx = plant.x - px, rz = plant.z - pz
      const x = rx >= -half && rx <= half ? plant.x : nearestImage(plant.x, px, size)
      const z = rz >= -half && rz <= half ? plant.z : nearestImage(plant.z, pz, size)
      const dx = px - x, dz = pz - z
      const wake = plant.wake ?? 65
      if (dx * dx + dz * dz > wake * wake || !plant.visible()) continue
      const existing = this.active.get(plant)
      const mushroom = mushroomSpringUpgrade.value ? plant.mushroom : undefined
      const chain = mushroom ? undefined : plant.chain
      if (existing && existing.x === x && existing.z === z && existing.mushroom === mushroom && existing.chain === chain) continue
      if (existing) this.remove(existing)
      // A mushroom's or chain's pieces carry their own yaw; a plain shape turns with its hinge.
      const halfYaw = mushroom || chain ? 0 : plant.yaw * 0.5
      const yawSin = Math.sin(halfYaw), yawCos = Math.cos(halfYaw)
      const hinge = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(x, plant.y, z).setRotation(rotation.set(0, yawSin, 0, yawCos)))
      const shapes = mushroom ? mushroomColliders(mushroom) : chain && !plant.stem ? chainColliders(chain) : plant.shapes()
      const colliders: RAPIER.Collider[] = new Array(shapes.length)
      for (let s = 0; s < shapes.length; s++) {
        colliders[s] = this.world.createCollider(shapes[s].setFriction(0.45)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
      }
      const entry: Active = {
        plant, hinge, colliders, x, z, yawSin, yawCos, lean: newLean(),
        touchingBodies: new Set(), mushroom, popArmed: true, chain, pressed: 0, lastBend: 0, holdX: 0, holdZ: 0, yielding: false,
        curve: mushroom ?? (chain ? { height: chain.height, stem: 0, cap: 0, scale: 1, neckHeight: chain.neck } : undefined),
        cap: mushroom ? { bounds: mushroomCapBounds(mushroom), end: MUSHROOM_CAP_COLLIDER + mushroomCapColliders(hinge, mushroom) } : undefined,
        leaf: mushroom && !smallMushroom(mushroom) && plant.above !== undefined && plant.above < CAR_HIGH
          ? { lifting: false, angle: 0, clear: Infinity, borne: 0 } : undefined,
      }
      if (plant.stem) wakeStem(this.world, entry)
      this.active.set(plant, entry)
      this.byHandle.set(hinge.handle, entry)
      this.activeList.push(entry)
    }
  }

  step(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheelsOf?: FloraWheels) {
    if (!Number.isFinite(dt) || dt < 0 || !body.isValid()) return
    if (!this.hasPlants && this.activeList.length === 0) return
    const p = body.translation(pos)
    const px = p.x, py = p.y, pz = p.z
    if (!Number.isFinite(px + py + pz)) return
    const size = this.size, half = this.halfSize
    this.wakeNear(px, py, pz, true)
    // Bots and other players wake the plants they reach too (issue 710): a coral a bot meets far
    // from the player is as solid to it as one by the player.
    if (extraBodies) for (let i = 0; i < extraBodies.length; i++) {
      const b = extraBodies[i]
      if (!b.isValid()) continue
      const t = b.translation(pos)
      if (Number.isFinite(t.x + t.y + t.z)) this.wakeNear(t.x, t.y, t.z, false)
    }
    const list = this.activeList
    if (list.length === 0) return

    // Prune out-of-range or hidden plants once relative to the primary body.
    for (let k = list.length - 1; k >= 0; k--) {
      const entry = list[k]
      const dx = px - entry.x, dz = pz - entry.z
      // A little past where it woke, so a vehicle on the edge does not wake and drop it every step.
      const keep = (entry.plant.wake ?? 60) + 5
      let near = dx * dx + dz * dz <= keep * keep && Math.abs(py - entry.plant.y) <= 65
      if (!near && entry.plant.wake !== undefined && extraBodies) {
        for (let i = 0; i < extraBodies.length && !near; i++) {
          const b = extraBodies[i]
          if (!b.isValid()) continue
          const t = b.translation(pos)
          let ex = t.x - entry.x
          if (size > 0 && (ex > half || ex < -half)) ex = wrapDelta(entry.x, t.x, size)
          let ez = t.z - entry.z
          if (size > 0 && (ez > half || ez < -half)) ez = wrapDelta(entry.z, t.z, size)
          near = ex * ex + ez * ez <= keep * keep && Math.abs(t.y - entry.plant.y) <= 65
        }
      }
      if (!near || !entry.plant.visible()) this.removeAt(k)
    }
    if (list.length === 0) return

    const extraLen = extraBodies ? extraBodies.length : 0
    const wakeStrength = floraWakeStrength.value
    for (let bi = -1; bi < extraLen; bi++) {
      const b = bi < 0 ? body : extraBodies![bi]
      if (!b.isValid()) continue
      const bp = b.translation(pos), v = b.linvel(velocity)
      const bpx = bp.x, bpy = bp.y, bpz = bp.z
      const handle = b.handle
      let liftBudget = Math.max(0, 10 - v.y)
      let smallPopUsed = false
      let speed = -1
      let speed3 = -1
      let chassisReady = false
      let bodyMass = -1
      const give = wheelsOf ? mushroomWheelGive.value : 0
      const wheels = give > 0 ? wheelsOf!(b) : undefined
      for (let k = 0; k < list.length; k++) {
        const entry = list[k]
        const { plant, lean, mushroom, chain } = entry
        const soft = Boolean(mushroom && smallMushroom(mushroom))
        // Solid stems take the approach and a brush; a sensor stalk takes the whole push.
        const firm = Boolean((mushroom && !soft) || (chain && !chain.soft))
        let dx = bpx - entry.x
        if (size > 0 && (dx > half || dx < -half)) dx = wrapDelta(entry.x, bpx, size)
        let dz = bpz - entry.z
        if (size > 0 && (dz > half || dz < -half)) dz = wrapDelta(entry.z, bpz, size)
        const d2 = dx * dx + dz * dz
        let touching = false, chassisTouch = false, wheelCount = 0
        if (speed3 < 0) speed3 = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
        const sweep = mushroom || chain ? speed3 * dt : 0
        const reach = plant.radius + 8 + sweep
        if (d2 < reach * reach) {
          if (!chassisReady) {
            chassisReady = true
            chassisScratch.length = 0
            const n = b.numColliders()
            for (let i = 0; i < n; i++) {
              const col = b.collider(i)
              if (!col.isSensor()) chassisScratch.push(col)
            }
          }
          // A bumper already supplied the lean. Otherwise keep the normal
          // upper-stalk impact and air wake, including beyond contact range.
          if (entry.pressure && pressStem(entry, b, dt)) continue
          const plantColliders = entry.colliders
          const pcLen = plantColliders.length
          // A cap is many pieces (issue 625). Query them only for a chassis collider whose bounding
          // sphere reaches the cap's; the stem's capsules are always queried, as before.
          const cap = entry.cap
          let capStart = pcLen, capEnd = pcLen, capReachR = 0
          if (cap) {
            const first = plantColliders[MUSHROOM_CAP_COLLIDER]
            if (first && first.isValid()) {
              capStart = MUSHROOM_CAP_COLLIDER; capEnd = Math.min(pcLen, cap.end)
              const ct = first.translation(), cr = first.rotation()
              capWorld.set(cap.bounds.x, cap.bounds.y, cap.bounds.z).applyQuaternion(capPose.set(cr.x, cr.y, cr.z, cr.w))
              capWorld.x += ct.x; capWorld.y += ct.y; capWorld.z += ct.z
              capReachR = cap.bounds.r + Math.max(0.12, sweep) + 0.05
              if (entry.leaf) this.feelBeneath(entry, capStart, capEnd, sweep)
            }
          }
          for (let i = 0; i < chassisScratch.length && !touching; i++) {
            const chassis = chassisScratch[i]
            let skipCap = false
            if (capEnd > capStart) {
              const t = chassis.translation(), reachR = capReachR + chassisRadius(chassis)
              const ex = t.x - capWorld.x, ey = t.y - capWorld.y, ez = t.z - capWorld.z
              skipCap = ex * ex + ey * ey + ez * ez > reachR * reachR
            }
            for (let j = 0; j < pcLen; j++) {
              if (skipCap && j >= capStart && j < capEnd) continue
              const col = plantColliders[j]
              if (!chassis.contactCollider(col, Math.max(0.12, sweep), hit)) continue
              if (hit.distance > 0.12) {
                // Rapier CCD stops a solid cap. Sensors have no solver response, so
                // sample the same chassis shape along its next fixed-step travel.
                const crossing = chassis.castCollider(v, col, still, 0, dt, true, this.castHit)
                if (!crossing) continue
                this.castHit = crossing
                point.copy(crossing.witness1).applyQuaternion(chassis.rotation(pose)).add(chassis.translation(impulse))
                hit.point1.x = point.x; hit.point1.y = point.y; hit.point1.z = point.z
              }
              touching = true
              break
            }
          }
          chassisTouch = touching
          // Wheels on the cap (issue 625): a wheel's suspension ray stands on a solid cap without
          // the chassis touching it, so ask the vehicle's own wheels. Their contact is the same
          // contact as the chassis's: whichever comes first starts it, and the other adds nothing.
          // A young cap is a sensor: wheels pass through it and its pop answers the chassis alone.
          if (wheels && wheels.length && mushroom && !soft) {
            wheelCount = this.wheelsOnCap(entry, b, wheels, wheelPoint)
            if (wheelCount && !touching) {
              touching = true
              hit.point1.x = wheelPoint.x; hit.point1.y = wheelPoint.y; hit.point1.z = wheelPoint.z
            }
          }
        }
        const wasTouching = entry.touchingBodies.has(handle)
        if (wheelCount && entry.leaf) entry.leaf.borne = 2
        if (wheelCount && !soft) {
          // Weight and landing on the cap's off-centre side tip it that way. The lever is the
          // contact's reach from the cap's axis as a share of the cap's radius.
          const ox = wheelPoint.x - capCentre.x, oz = wheelPoint.z - capCentre.z
          const reach = Math.sqrt(ox * ox + oz * oz)
          if (reach > 0.05) {
            if (bodyMass < 0) bodyMass = b.mass()
            const lever = Math.min(1.2, reach / Math.max(0.5, mushroom!.cap))
            const massScale = Math.pow(Math.max(10, bodyMass) / 30, 0.3)
            const k = give * massScale * lever / (this.inertiaOf(entry) * reach)
            // Each wheel carries its share of the vehicle's weight, every step it rests here.
            // The world's own gravity (world.gravity, set from the planet's), so a low-gravity cap tips less.
            let dv = Math.max(0, -this.world.gravity.y) * (wheelCount / wheels!.length) * dt
            // A landing (the first contact of this body, by wheel or chassis) adds its fall once.
            if (!wasTouching) dv += Math.min(16, Math.max(0, -v.y))
            this.addLeanVel(lean, ox * k * dv, oz * k * dv)
          }
        }
        if (touching) {
          if (!wasTouching) plant.onContact?.(b)
          if (speed < 0) speed = Math.sqrt(v.x * v.x + v.z * v.z)
          if (speed > 0.1) {
            if (bodyMass < 0) bodyMass = b.mass()
            const dist = Math.sqrt(d2)
            const invSpeed = 1 / speed
            const inX = dist > 0.05 ? -dx / dist : v.x * invSpeed
            const inZ = dist > 0.05 ? -dz / dist : v.z * invSpeed
            const approach = v.x * inX + v.z * inZ
            let pushX = 0, pushZ = 0
            if (firm) {
              // Solid stems and crowns take inward approach + tangential brush only;
              // a rebounding Zorb (approach < 0) never pulls the bend back.
              const tanX = v.x - approach * inX
              const tanZ = v.z - approach * inZ
              pushX = (approach > 0 ? approach * inX : 0) + tanX * 0.5
              pushZ = (approach > 0 ? approach * inZ : 0) + tanZ * 0.5
            } else if (!wasTouching || approach >= -1 || v.x * lean.vx + v.z * lean.vz >= 0) {
              pushX = v.x
              pushZ = v.z
            }
            const pushSpeed = Math.sqrt(pushX * pushX + pushZ * pushZ)
            if (pushSpeed > 0.1) {
              const effSpeed = pushSpeed <= 16 ? pushSpeed : Math.min(82, 16 + (pushSpeed - 16) * 0.72)
              const massScale = Math.pow(Math.max(10, bodyMass) / 30, 0.3)
              const lever = firm
                ? 0.7 + 0.5 * Math.min(1.2, Math.max(0, (hit.point1.y - plant.y) / Math.max(1, this.heightOf(entry))))
                : 1
              const inertia = this.inertiaOf(entry)
              const invPush = 1 / pushSpeed
              const targetMag = (effSpeed * massScale * lever) / inertia
              const targetVx = pushX * invPush * targetMag
              const targetVz = pushZ * invPush * targetMag
              if (!wasTouching) {
                this.addLeanVel(lean, targetVx, targetVz)
              } else {
                const curAlong = (lean.vx * pushX + lean.vz * pushZ) * invPush
                if (targetMag > curAlong) {
                  const rate = Math.min(1, 10 * dt)
                  lean.vx += (targetVx - lean.vx) * rate
                  lean.vz += (targetVz - lean.vz) * rate
                }
              }
            }
            // A soft cap yields under the chassis. Only a new inward crossing kicks;
            // rolling away, settling back on it or two overlapping caps cannot stack kicks.
            const impact = Math.min(16, speed)
            const resistance = mushroom ? mushroomResistance(mushroom, mushroomSpringResistance.value) : 1
            const approachPop = soft ? -(v.x * dx + v.z * dz) / Math.max(0.01, dist) : speed
            if (soft && smallPopUsed) entry.popArmed = false
            // The rebound lift answers the chassis striking the plant; wheels already stand on it.
            // A chained plant gives no launch: its bands stand in the way and bend, as a real plant does.
            if (!chain && !entry.leaf?.lifting && !wasTouching && chassisTouch && liftBudget > 0 && (!soft || (entry.popArmed && !smallPopUsed && approachPop > 1))) {
              const desired = (soft
                ? Math.min(16, approachPop) * floraLaunch.value * mushroomSpringPop.value
                : (impact * floraLaunch.value) / resistance) * (mushroom?.pop ?? 1)
              const lift = Math.min(liftBudget, soft ? Math.max(0, desired - Math.max(0, v.y)) : desired)
              liftBudget -= lift
              point.copy(hit.point1).sub(bp).clampLength(0, soft ? 1.25 : 3).multiplyScalar(floraFlip.value).add(bp)
              b.applyImpulseAtPoint(impulse.set(0, lift * bodyMass, 0), point, true)
              if (soft) { entry.popArmed = false; smallPopUsed = true }
            }
          }
          // A solid chain a body is in (issue 710). Contact itself presses it over, away from the
          // body, by the body's mass against the plant's own spring and resistance: a vehicle
          // stopped dead by a kinematic plant still bends it, as a truck leaning on a coral would.
          // Held at its bend limit for a quarter second, or as far as a light body can bend it for
          // 0.4 s, it gives way: it goes over to its limit, away from the body, and stays there while
          // the body is in it. It stays solid throughout: a body never passes through it. Where
          // even its limit does not clear the hull (a root under the bodywork), the body rests
          // against it, as against a mushroom.
          if (chain && !chain.soft) {
            const yieldStrength = plantChainYield.value
            const limit = chain.bend * 0.95
            // Away from the hull where it touches: from the contact on the body's surface to the
            // root, so a plant against a flank goes over sideways, out of the way, not ahead of it.
            const cx = hit.point1.x, cz = hit.point1.z
            let ox = entry.x - cx, oz = entry.z - cz
            if (size > 0 && (ox > half || ox < -half)) ox = wrapDelta(cx, entry.x, size)
            if (size > 0 && (oz > half || oz < -half)) oz = wrapDelta(cz, entry.z, size)
            let od = Math.hypot(ox, oz)
            // The contact right over the root: away from the body's middle, else the way it is going.
            if (od < 0.05) { ox = entry.x - bpx; oz = entry.z - bpz; od = Math.hypot(ox, oz) }
            if (od < 0.05) { ox = v.x; oz = v.z; od = Math.hypot(ox, oz) }
            if (!entry.yielding && yieldStrength > 0) {
              if (od > 1e-3 && lean.x * ox + lean.z * oz < limit * od) {
                if (bodyMass < 0) bodyMass = b.mass()
                // Against the plant's own spring (as the recovery below): at 1, a body of the weight
                // scale's unit holds a plant of unit resistance just past its limit.
                const stiffness = (17 * sceneryStemStrength.value + 1) / Math.pow(Math.max(1, chain.height / 4), 0.75)
                const press = 1.4 * yieldStrength * stiffness * chain.bend
                  * Math.pow(Math.max(10, bodyMass) / 30, 0.3) / Math.sqrt(this.inertiaOf(entry)) * dt
                this.addLeanVel(lean, ox / od * press, oz / od * press)
              }
              // Held: at its limit, or bent as far as this body can bend it (it has stopped going
              // over and the body has stopped). It is the bend that is watched: the spring and the
              // press trade velocity every step.
              const bend = Math.hypot(lean.x, lean.z)
              const atLimit = bend >= limit
              const held = Math.abs(bend - entry.lastBend) < 0.2 * dt && Math.hypot(v.x, v.z) < 1 && bend > 0.3
              entry.lastBend = bend
              if (atLimit || held) {
                entry.pressed += dt
                if (entry.pressed >= (atLimit ? 0.25 : 0.4)) entry.yielding = true
              }
            }
            if (entry.yielding && od > 1e-3) { entry.holdX = ox / od * limit; entry.holdZ = oz / od * limit }
          }
          // A soft chain (a fern stand or hydrothermal tube-worm cluster, issue 710): the body pushes
          // through, held back a little by the plant's size. Only ever slows, level, at most a twentieth a step.
          if (chain && chain.soft && !entry.pressure) {
            const take = Math.min(0.05, 0.3 * plantChainSoftDrag.value * Math.sqrt(this.inertiaOf(entry)) * dt)
            if (take > 0) {
              if (bodyMass < 0) bodyMass = b.mass()
              impulse.set(-v.x * take * bodyMass, 0, -v.z * take * bodyMass)
              if (Number.isFinite(impulse.x + impulse.z)) b.applyImpulse(impulse, true)
            }
            // Keep a touched soft chain bent smoothly away from the hull even when the vehicle is slow
            // or parked beside it, so stalks never spring straight back through bodywork.
            const cx = hit.point1.x, cz = hit.point1.z
            let ox = entry.x - cx, oz = entry.z - cz
            if (size > 0 && (ox > half || ox < -half)) ox = wrapDelta(cx, entry.x, size)
            if (size > 0 && (oz > half || oz < -half)) oz = wrapDelta(cz, entry.z, size)
            let od = Math.hypot(ox, oz)
            if (od < 0.05) { ox = entry.x - bpx; oz = entry.z - bpz; od = Math.hypot(ox, oz) }
            if (od < 0.05) { ox = v.x; oz = v.z; od = Math.hypot(ox, oz) }
            const limit = chain.bend * 0.92
            if (od > 1e-3 && lean.x * ox + lean.z * oz < limit * od) {
              const stiffness = (17 * sceneryStemStrength.value + 1) / Math.pow(Math.max(1, chain.height / 4), 0.75)
              const press = 1.6 * stiffness * chain.bend * dt
              this.addLeanVel(lean, (ox / od) * press, (oz / od) * press)
            }
          }
          entry.touchingBodies.add(handle)
        } else {
          if (wasTouching) entry.touchingBodies.delete(handle)
          if (soft && bi < 0 && entry.touchingBodies.size === 0 && d2 > (mushroom!.cap + 3) ** 2) entry.popArmed = true
          // Aerodynamic flyby wake: fast vehicles zipping past sway nearby plants without disturbing the vehicle.
          if (wakeStrength > 0) {
            if (speed < 0) speed = Math.sqrt(v.x * v.x + v.z * v.z)
            if (speed > 10) {
              const height = this.heightOf(entry)
              const wakeReach = plant.radius + 5 + Math.min(18, speed * 0.22)
              if (d2 < wakeReach * wakeReach && bpy > plant.y - 3 && bpy < plant.y + height + 8) {
                const dist = Math.sqrt(d2)
                const u = Math.max(0, 1 - dist / wakeReach)
                const sp = Math.min(1, (speed - 10) / 55)
                const invSpd = 1 / speed
                const outX = dist > 0.05 ? -dx / dist : 0
                const outZ = dist > 0.05 ? -dz / dist : 0
                const wx = v.x * invSpd * 0.65 + outX * 0.35
                const wz = v.z * invSpd * 0.65 + outZ * 0.35
                const wMag = (32 * sp * sp * u * u * wakeStrength * dt) / Math.pow(this.inertiaOf(entry), 0.7)
                this.addLeanVel(lean, wx * wMag, wz * wMag)
              }
            }
          }
        }
      }
      if (chassisReady) chassisScratch.length = 0
    }

    const stemK = 17 * sceneryStemStrength.value + 1
    const maxBend = floraBend.value
    for (let k = 0; k < list.length; k++) {
      const entry = list[k]
      const { plant, hinge, lean, mushroom, chain, leaf } = entry
      if (leaf) {
        const { clear, lifting } = leaf
        leaf.clear = Infinity
        if (leaf.borne) leaf.borne--
        if (lifting) {
          // Up while the roof is too close, down once there is room, and still between the two.
          if (clear < LIFT.gap) leaf.angle = Math.min(LIFT.most, leaf.angle + LIFT.up * dt)
          else if (clear > 2 * LIFT.gap) leaf.angle = Math.max(0, leaf.angle - LIFT.down * dt)
          // The rim goes up as the leaf leans in over its own foot.
          const { x, z } = entry.cap!.bounds, scale = leaf.angle / Math.max(1e-3, Math.hypot(x, z)), k = Math.min(1, 12 * dt)
          lean.x += (-x * scale - lean.x) * k; lean.z += (-z * scale - lean.z) * k
          lean.vx = lean.vz = 0
          const angle = setTiltQuat(lean, tilt)
          bendMushroomColliders(hinge, mushroom!, lean.x, lean.z, angle)
          plant.draw(tilt, lean)
          if (leaf.angle > 0 || angle > 0.02 || clear < 2 * LIFT.gap) continue
          leaf.lifting = false
          for (let j = MUSHROOM_CAP_COLLIDER; j < entry.cap!.end; j++) entry.colliders[j].setSensor(false)
          continue
        }
      }
      // A yielded chain is solid again once nothing is in it and it has risen past half its bend.
      if (entry.yielding && entry.touchingBodies.size === 0) entry.yielding = false
      if (entry.yielding) {
        // Given way with a body still in it: held over, eased to its hold, its spring not pulling back.
        const k = Math.min(1, 3 * dt)
        lean.x += (entry.holdX - lean.x) * k; lean.z += (entry.holdZ - lean.z) * k
        lean.vx = lean.vz = 0
        const angle = setTiltQuat(lean, tilt)
        bendChainColliders(hinge, chain!, lean.x, lean.z, angle)
        plant.draw(tilt, lean)
        continue
      }
      if (!entry.yielding && entry.touchingBodies.size === 0) entry.pressed = 0
      const pressed = !!entry.pressure && !!(entry.holdX || entry.holdZ)
      if (pressed) {
        const load = Math.hypot(entry.holdX, entry.holdZ)
        const scale = chain!.bend * (.9 + .1 * Math.min(1, load)) / Math.max(1, load)
        lean.vx += entry.holdX * scale * 180 * dt
        lean.vz += entry.holdZ * scale * 180 * dt
        entry.holdX = entry.holdZ = 0
      }
      if (!(lean.vx || lean.vz || lean.x || lean.z)) continue
      // Taller mushrooms have lower natural frequency (deep, resonant sway), never stiffer. A chain
      // goes the same way by its height against a grown mushroom's few metres.
      const heightScale = mushroom ? Math.max(1, mushroom.scale) : chain ? Math.max(1, chain.height / 4) : 1
      const stiffness = mushroom || chain ? stemK / Math.pow(heightScale, 0.75) : stemK
      const damping = mushroom || chain ? 4 / Math.pow(heightScale, 0.45) : 4
      const limit = mushroom?.bend === undefined ? maxBend : Math.min(maxBend, mushroom.bend)
      // The same spring as a mushroom. While a bumper bears on it the
      // stem follows the load closely. Free of the bumper it can overshoot.
      if (entry.pressure) recover(lean, dt, pressed ? 180 : 52, pressed ? 20 : 5.8, chain!.bend)
      else recover(lean, dt, stiffness, damping, chain ? chain.bend : limit)
      const angle = setTiltQuat(lean, tilt)
      if (mushroom) bendMushroomColliders(hinge, mushroom, lean.x, lean.z, angle)
      else if (entry.pressure) poseStem(entry)
      else if (chain) bendChainColliders(hinge, chain, lean.x, lean.z, angle)
      else {
        const yc = entry.yawCos, ys = entry.yawSin
        rotation.set(tilt.x * yc - tilt.z * ys, tilt.w * ys, tilt.z * yc + tilt.x * ys, tilt.w * yc)
        hinge.setNextKinematicRotation(rotation)
      }
      plant.draw(tilt, lean)
    }
  }
  private removeAt(idx: number) {
    const list = this.activeList
    const entry = list[idx]
    entry.plant.draw(tilt.identity(), NO_LEAN)
    this.byHandle.delete(entry.hinge.handle)
    this.world.removeRigidBody(entry.hinge)
    this.active.delete(entry.plant)
    const last = list.length - 1
    if (idx !== last) list[idx] = list[last]
    list.length = last
  }
  private remove(entry: Active) {
    const idx = this.activeList.indexOf(entry)
    if (idx >= 0) this.removeAt(idx)
    else {
      entry.plant.draw(tilt.identity(), NO_LEAN)
      this.byHandle.delete(entry.hinge.handle)
      this.world.removeRigidBody(entry.hinge)
      this.active.delete(entry.plant)
    }
  }
  dispose() {
    standing.delete(this)
    this.castHit = undefined
    for (let k = this.activeList.length - 1; k >= 0; k--) this.removeAt(k)
  }
}

/** Preserve the authored yaw, nonuniform scale and buried foot while rotating about the root. */
export function instanceTilt(mesh: THREE.InstancedMesh, slot: number, rest: THREE.Matrix4) {
  const root = new THREE.Vector3(), yaw = new THREE.Quaternion(), scale = new THREE.Vector3()
  rest.decompose(root, yaw, scale)
  return (bend: THREE.Quaternion) => {
    mesh.setMatrixAt(slot, tiltMat.compose(root, tiltQuat.copy(bend).multiply(yaw), scale))
    mesh.instanceMatrix.needsUpdate = true
  }
}

export function mushroomShapes(height: number, stem: number, cap: number) {
  return [
    RAPIER.ColliderDesc.capsule(Math.max(0, height * 0.42 - stem), stem).setTranslation(0, height * 0.42, 0),
    RAPIER.ColliderDesc.roundCylinder(height * 0.045, cap * 0.9, height * 0.07).setTranslation(0, height * 0.89, 0),
  ]
}

export function shrubShapes(height: number, radius: number) {
  return [RAPIER.ColliderDesc.roundCylinder(height * 0.36, radius * 0.85, height * 0.14)
    .setTranslation(0, height / 2, 0)]
}

export function reefShapes(sources: Float32Array[], scale: number, girth: number) {
  const result: RAPIER.ColliderDesc[] = []
  for (let i = 0; i < sources.length; i++) {
    const hull = sources[i]
    const scaled = new Float32Array(hull.length)
    for (let j = 0; j < hull.length; j += 3) {
      scaled[j] = hull[j] * girth
      scaled[j + 1] = hull[j + 1] * scale
      scaled[j + 2] = hull[j + 2] * girth
    }
    const desc = RAPIER.ColliderDesc.convexHull(scaled)
    if (desc) result.push(desc)
  }
  return result
}
