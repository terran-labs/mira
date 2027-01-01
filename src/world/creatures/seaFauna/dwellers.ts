/**
 * Tropic lagoon cast (issue #863), second set: the animals that live on the bed.
 *
 * - A day octopus with a den of cobbles. It picks up the colours of sand and nearby coral,
 *   takes a slow round of the bed on two arms, streams all eight behind it on a glide,
 *   and lifts one arm now and then while at home. When somebody crowds it, it walks calmly
 *   back and folds itself into the den, and comes out again once it has room.
 * - Garden eels: a colony standing in the sand, all facing the same current. Each sinks into
 *   its burrow as something passes and rises again behind it, so a vehicle passing over the
 *   colony draws a slow dip across it.
 *
 * The world seed sets the homes and the outings. Each pose
 * follows the room clock. An octopus eases its coat and its response to nearby visitors locally.
 *
 * The octopus and its den are sculpted in the family's one
 * batch. The eels are one instanced draw per detail level, in the manner of the reef schools.
 * The only transparent draw is the soft shade on the sand, below the water surface.
 */
import * as THREE from 'three/webgpu'
import { Fn, attribute, cameraViewMatrix, cos, float, normalize, sin, vec3, vec4 } from 'three/tsl'
import { drain, type SliceStep } from '../../../core/sliced'
import { perlin } from '../../terrain/noise'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { GroundShade } from '../groundShade'
import { HERO_NEAR } from '../nearFloor'
import { fromEye2, levelAt, type SeaFrame, type SeaStage } from './family'
import { VISIT_STILL_SPEED } from '../../../../shared/creatureEvents'
import { isBotId } from '../../../../shared/protocol'
import { wrapCoord } from '../../../../shared/wrap'
import type { TropicSeaPlan } from './world'
import type { WorldPerson } from '../../people'
import type { WildlifeVisitor } from '../../wildlifeRegistry'
import { memberOf, type Whereabouts } from '../meet'
import { reefPaint } from './models/reefPaint'
import { crowding } from '../swim/behave'
import { draw, type Dweller } from '../swim/plan'
import { dwellerPose, newSwimPose, type SwimBody, type SwimPose } from '../swim/pose'
import { FaunaBatch } from '../worldFauna/batch'
import { Sculpt, color, mix, scenery, type Coat } from '../worldFauna/sculpt'
import { gardenEelCoat, gardenEelGeometry } from './models/gardenEel'
import { OCTOPUS_ARM, octopusJoints, octopusSkin, type OctopusJoints } from './models/octopus'
import { placeRoot } from './rigs'

const TAU = Math.PI * 2
const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }

/** How many of each are built. The plan may place fewer in a small or shallow sea. */
export const OCTOPUSES = 2
export const EEL_COLONIES = 3
export const EELS_IN_COLONY = 36

/** Distances (metres, before fauna.range) each is drawn near, middle, and at all (#1738). */
export const OCTOPUS_NEAR = 18
const OCTOPUS_MID = 34
export const OCTOPUS_FAR = 70
export const EEL_NEAR = 16
const EEL_MID = 34
export const EEL_FAR = 60

/** The den sets the near switch. Neither shape may go far while either is close. */
export function octopusLevel(frame: SeaFrame, den2: number, animal2: number) {
  const level = levelAt(frame, den2, OCTOPUS_NEAR, OCTOPUS_MID)
  return level === 2 && Math.min(den2, animal2) <= HERO_NEAR ** 2 ? 1 : level
}

/** How far off the bed an octopus carries itself on its round. */
const OCTOPUS_HOVER = 0.06
/** People or hulls inside the first distance crowd an octopus fully; outside the second, not at all. */
const CROWD_NEAR = 2.5, CROWD_FAR = 6.5
/** Distance from which a day octopus notices a calm visitor without retreating into its den (#1259). */
const OCTOPUS_NOTICE = 13
/** Seconds an octopus takes to make up its mind either way. */
const CROWD_EASE = 2.2
const BLUSH_SECONDS = 2

/** An eel is fully down when something is this close, and fully up beyond the second distance. */
const EEL_DOWN = 1, EEL_UP = 3.2, EEL_NOTICE = 7
/** Radius of a colony, metres, and an eel's height out of the sand. */
const COLONY_RADIUS = 3.6, EEL_HEIGHT = 0.4
/** Extra half-angle of the bow at full extension, radians. */
const EEL_STOOP = 0.5

// ---------------------------------------------------------------------------------------
// Garden eels

/** The one material the colonies are drawn with. */
export function createGardenEelMaterial(mobile: boolean): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: true, map: gardenEelCoat(), roughness: 0.55, metalness: 0 })
  mat.name = 'garden-eels'
  const at = attribute('eelAt', 'vec4') // (x, burrow mouth y, z, size)
  const pose = attribute('eelPose', 'vec4') // (facing x, facing z, bow, share out of the sand)
  const local = attribute('position', 'vec3')
  const v = attribute('uv', 'vec2').y // 0 at the sand, 1 at the head
  const forward = vec3(pose.x, 0, pose.y)
  const right = vec3(pose.y.negate(), 0, pose.x)
  // Bend just the exposed length into an arc. The head and eyes turn with
  // the tangent, and the part entering the burrow stays upright.
  const above = v.sub(float(1).sub(pose.w))
  const bend = pose.z.mul(2).max(.001)
  const angle = above.max(0).mul(bend)
  const c = cos(angle), s = sin(angle)
  const up = vec3(0, 1, 0)
  const across = forward.mul(c).sub(up.mul(s))
  const along = forward.mul(s).add(up.mul(c))
  mat.positionNode = Fn(() => {
    const radius = float(EEL_HEIGHT).div(bend)
    const arc = forward.mul(float(1).sub(c).mul(radius)).add(up.mul(s.mul(radius).add(above.min(0).mul(EEL_HEIGHT))))
    const p = arc.add(across.mul(local.x)).add(right.mul(local.z))
    return at.xyz.add(p.mul(at.w))
  })()
  const n = attribute('normal', 'vec3')
  const worldNormal = across.mul(n.x).add(along.mul(n.y)).add(right.mul(n.z)).toVarying('vGardenEelNormal')
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(worldNormal, float(0))).xyz)
  return scenery(mat, mobile)
}

interface EelLevel {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial>
  at: THREE.InstancedBufferAttribute
  pose: THREE.InstancedBufferAttribute
  count: number
}

function eelLevel(source: THREE.BufferGeometry, capacity: number, material: THREE.MeshStandardNodeMaterial, name: string): EelLevel {
  const g = new THREE.InstancedBufferGeometry()
  g.setIndex(source.getIndex())
  for (const key of ['position', 'normal', 'color', 'uv']) g.setAttribute(key, source.getAttribute(key))
  const at = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.StreamDrawUsage)
  const pose = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.StreamDrawUsage)
  g.setAttribute('eelAt', at)
  g.setAttribute('eelPose', pose)
  g.instanceCount = 0
  const mesh = new THREE.Mesh(g, material)
  mesh.name = name
  // Its vertices are placed by the shader: the mesh's own bounds say nothing about where it is.
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  return { mesh, at, pose, count: 0 }
}

/** One eel's place in its colony and its own small differences. */
export interface Eel { dx: number; dz: number; scale: number; phase: number }

/** The eels of one colony, in a loose disc round its middle. Pure in the colony's seed. */
export function colonyEels(seed: number): Eel[] {
  const eels: Eel[] = []
  for (let i = 0; i < EELS_IN_COLONY; i++) {
    // A point in a disc by rejection, no trigonometry.
    let a = 0, b = 0
    for (let tries = 0; tries < 6; tries++) {
      a = draw(seed, i * 8 + tries, 71) * 2 - 1; b = draw(seed, i * 8 + tries, 72) * 2 - 1
      if (a * a + b * b <= 1) break
    }
    eels.push({ dx: a * COLONY_RADIUS, dz: b * COLONY_RADIUS, scale: 0.75 + 0.5 * draw(seed, i, 73), phase: draw(seed, i, 74) })
  }
  return eels
}

/** A passing hull lowers only the eels beneath it. Further out they lean
 * into the sight of it, then go back to facing the current. Blend the
 * sideways pulls so exchanging the nearest two visitors never flips a head. */
export function eelResponse(x: number, y: number, z: number, yaw: number, bodies: readonly SwimBody[], out?: { up: number; yaw: number }) {
  let up = 1, pull = 0, weight = 0
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i]
    const dx = body.x - x, dy = body.y - y, dz = body.z - z
    const d = Math.sqrt(dx*dx + dy*dy + dz*dz) - body.radius
    if (d >= EEL_NOTICE) continue
    up = Math.min(up, smooth((d - EEL_DOWN) / (EEL_UP - EEL_DOWN)))
    const t = smooth((d - EEL_UP) / (EEL_NOTICE - EEL_UP))
    const interest = 4*t*(1-t)
    const side = -Math.sin(yaw)*dx - Math.cos(yaw)*dz
    pull += interest * side / Math.max(.1, Math.sqrt(dx*dx + dz*dz))
    weight += interest
  }
  const nextYaw = yaw + (25*Math.PI/180) * pull / Math.max(1, weight)
  if (out) { out.up = up; out.yaw = nextYaw; return out }
  return { up, yaw: nextYaw }
}
const eelOut = { up: 1, yaw: 0 }

// ---------------------------------------------------------------------------------------
// The set

interface Octopus {
  root: THREE.Group
  den: THREE.Group
  seated?: Dweller
  joints: OctopusJoints
  pose: SwimPose
  /** 0 to 1: how crowded it feels, eased on this client. */
  shy: number
  rust: number
  slot: number
  visitor: number
  x: number
  z: number
  /** Colour attributes of its three coat meshes, their rust colours, and the blend last written. */
  coats: { attribute: THREE.BufferAttribute; rust: Float32Array; written: number }[]
}

/** The octopuses and their dens, a piece at a time (#866). */
export function* octopusSteps(group: THREE.Group, coat: Coat, later: SeaStage['later'] = sculpt => sculpt()): Generator<SliceStep, Octopus[]> {
  const octopuses: Octopus[] = []
  for (let i = 0; i < OCTOPUSES; i++) {
    const den = new THREE.Group()
    den.name = `Octopus den ${i}`
    den.visible = false
    group.add(den)
    later(() => octopusDen(coat, den))
    yield

    const root = new THREE.Group()
    root.name = `Day octopus ${i}`
    root.visible = false
    group.add(root)
    const joints = octopusJoints(root, 1)
    later(() => octopusSkin(coat, joints, 0))
    octopuses.push({ root, den, joints, pose: newSwimPose(), shy: 0, rust: 0, slot: -1, visitor: NaN, x: 0, z: 0, coats: [] })
    yield
  }
  return octopuses
}

export interface DwellerView { x: number; y: number; z: number; size: number; reach: number }

export type DwellerPlans = Pick<TropicSeaPlan, 'bed' | 'octopuses' | 'corals' | 'eels'>

// The room's planned position is independent of the eye and the local
// return to the den. Take the strongest invitation, even off camera.
function blush(o: Octopus, pose: SwimPose, size: number, drivers: readonly WorldPerson[], dt: number) {
  let target = 0
  for (const v of drivers) {
    if (isBotId(v.id)) continue
    const gap = Math.hypot(wrapCoord(v.x - pose.x, size), v.y - pose.y, wrapCoord(v.z - pose.z, size)) - (v.radius ?? 0)
    if (gap >= OCTOPUS_NOTICE) continue
    const near = smooth((OCTOPUS_NOTICE - gap) / (OCTOPUS_NOTICE - CROWD_FAR))
    const quiet = 1 - smooth(Math.hypot(v.vx ?? 0, v.vy ?? 0, v.vz ?? 0) / VISIT_STILL_SPEED)
    target = Math.max(target, near * quiet)
  }
  const head = o.joints.head.userData
  const was = head.octopusBlush ?? 0, step = Math.min(dt, .25) / BLUSH_SECONDS
  head.octopusBlush = Math.max(was - step, Math.min(was + step, target))
}

/** Octopuses and eel colonies are sculpted before the batch is built, posed each frame. */
export class ReefDwellers {
  /** The eels and the shade on the bed, for the covered warm-up draw. */
  readonly meshes: THREE.Mesh[] = []
  readonly eelGeometries: THREE.BufferGeometry[]
  /** Eels drawn in the last update, for the record. */
  drawn = 0
  private readonly octopuses: Octopus[]
  private readonly eelLevels: EelLevel[]
  private readonly eelMaterial: THREE.MeshStandardNodeMaterial
  private colonies: (Eel & { y: number })[][] = []
  private settled?: DwellerPlans
  private readonly distant = newSwimPose()
  /** The sand coat's colours for each of an octopus's three levels. */
  private sand: Float32Array[] = []
  private readonly markings: THREE.DataTexture
  private readonly shade: GroundShade
  private shadeDirty = false
  private readonly nearBodies: SwimBody[] = []
  private bedX = 0
  private bedZ = 0

  constructor(private readonly group: THREE.Group, private readonly coat: Coat, mobile: boolean, octopuses?: Octopus[]) {
    this.octopuses = octopuses ?? drain(octopusSteps(group, coat))
    this.markings = reefPaint(coat.palette.fur)
    this.eelMaterial = createGardenEelMaterial(mobile)
    this.eelGeometries = ([0, 1, 2] as const).map(level => gardenEelGeometry(level))
    this.eelLevels = this.eelGeometries.map((g, l) => eelLevel(g, EEL_COLONIES * EELS_IN_COLONY, this.eelMaterial, `Garden eels level ${l}`))
    for (const level of this.eelLevels) { group.add(level.mesh); this.meshes.push(level.mesh) }
    // The mantle and the web each obscure part of the sky. Lay both
    // ellipses on the same plane as the arms, without resampling the bed.
    this.shade = new GroundShade(this.octopuses.flatMap(() => [
      { x: -.105, z: 0, long: .218, wide: .167, low: -.064, close: 1 },
      { x: .025, z: 0, long: .32, wide: .294, low: -.055, close: .82 },
    ]), (x,z) => bed.y + (x-this.bedX)*bed.sx + (z-this.bedZ)*bed.sz, mobile, true)
    const shade = this.shade.mesh
    shade.name = 'Octopus shade'
    registerAcrossWater(shade, 'below')
    group.add(shade)
    this.meshes.push(shade)
  }

  /**
   * Call once the batch is built. Finds each octopus's coat meshes and the colours of its
   * other coat, which is sculpted once on the side with the same vertices and thrown away.
   */
  built(): void { drain(this.builtSteps()) }

  /** `built`, a piece at a time (#866). */
  *builtSteps(): Generator<SliceStep, void> {
    const side = new THREE.Group()
    const batch = new FaunaBatch()
    const root = new THREE.Group()
    root.name = 'Sand octopus'
    side.add(root)
    octopusSkin({ ...this.coat, batch }, octopusJoints(root, 1), 1)
    yield
    batch.build(side, this.coat.palette.fur, this.coat.palette.polished, false)
    const names = ['near coat', 'middle coat', 'far coat']
    const coatOf = (parent: THREE.Object3D, name: string): THREE.BufferAttribute | undefined => {
      const mesh = parent.children.find(c => c.name === name) as THREE.Mesh | undefined
      return mesh?.geometry?.getAttribute('color') as THREE.BufferAttribute | undefined
    }
    this.sand = names.map(n => {
      const a = coatOf(side, `${root.name}, ${n}`)
      return a ? Float32Array.from(a.array as Float32Array) : new Float32Array(0)
    })
    batch.dispose()
    yield
    for (const o of this.octopuses) {
      o.coats = []
      names.forEach((n, level) => {
        const attribute = coatOf(this.group, `${o.root.name}, ${n}`)
        if (!attribute) return
        o.coats[level] = { attribute, rust: Float32Array.from(attribute.array as Float32Array), written: 1 }
      })
    }
  }

  /** Write an octopus's colour: 0 the sand coat, 1 the rust one. Only the level on show, only on a change. */
  private tint(o: Octopus, level: number, blend: number): void {
    const coat = o.coats[level], sand = this.sand[level]
    if (!coat || !sand) return
    // Thirty-two steps is finer than the eye follows and spares an upload on most frames.
    const q = Math.round(blend * 32) / 32
    if (q === coat.written) return
    coat.written = q
    const to = coat.attribute.array as Float32Array, rust = coat.rust
    // The eyes ride at the end of the far coats and have no sand version: they keep their own colour.
    const n = Math.min(sand.length, rust.length)
    for (let i = 0; i < n; i++) to[i] = sand[i] + (rust[i] - sand[i]) * q
    coat.attribute.needsUpdate = true
  }

  // The burrows stay in place until the sea
  // replans. Drawing and Search must agree even before the first visit.
  private settle(plans: DwellerPlans) {
    if (this.settled === plans) return
    this.settled = plans
    const sea = plans.bed
    this.colonies = plans.eels.dwellers.map(d => colonyEels(d.seed).flatMap(eel => {
      const depth = sea.oceanDepthAt(d.x + eel.dx, d.z + eel.dz)
      return depth > 0 ? [{ ...eel, y: sea.sea - depth }] : []
    }))
  }

  /**
   * Pose everything for room time `t`. `dt` is 0 while paused, and then nothing eases.
   * `bodies` are hulls and large animals (the eels dip for them), `crowd` the people and hulls
   * an octopus counts as company.
   */
  update(t: number, dt: number, plans: DwellerPlans, view: DwellerView, bodies: readonly SwimBody[],
    crowd: readonly WorldPerson[], drivers: readonly WorldPerson[] = crowd): void {
    this.settle(plans)
    const sea = plans.bed, size = view.size, invSize = 1 / size, reach = view.reach
    const vx = view.x, vy = view.y, vz = view.z
    const octFar2 = (OCTOPUS_FAR * reach) ** 2
    const frame = { t, dt, now: t, view, bodies, people: crowd, vehicles: drivers }

    let anyOctopus = false
    if (this.shadeDirty) this.shade.begin()
    let shadeBegun = this.shadeDirty
    for (let i = 0; i < this.octopuses.length; i++) {
      const o = this.octopuses[i], d = plans.octopuses.dwellers[i]
      if (!d || !(reach > 0)) {
        if (o.root.visible || o.den.visible) {
          o.root.visible = o.den.visible = false
          if (!shadeBegun) { this.shade.begin(); shadeBegun = true }
          this.layShade(i, o)
        } else if (shadeBegun) {
          this.layShade(i, o)
        }
        continue
      }
      const denX = d.x + Math.round((vx - d.x) * invSize) * size
      const denZ = d.z + Math.round((vz - d.z) * invSize) * size
      const dxE = denX - vx, dyE = d.y - vy, dzE = denZ - vz
      const d2 = dxE * dxE + dyE * dyE + dzE * dzE
      const visible = d2 < octFar2
      o.root.visible = o.den.visible = visible
      if (!visible) {
        o.root.position.set(denX, d.y, denZ)
        o.shy = 0; o.slot = -1
        if (shadeBegun) this.layShade(i, o)
        // Spare the bed samples while the whole room is away from this den.
        if (!o.joints.head.userData.octopusBlush) {
          let nearDriver = false
          for (let j = 0; j < drivers.length; j++) {
            const v = drivers[j]
            const lim = OCTOPUS_FAR + (v.radius ?? 0)
            const ddx = wrapCoord(v.x - d.x, size), ddz = wrapCoord(v.z - d.z, size)
            if (ddx * ddx + ddz * ddz < lim * lim) { nearDriver = true; break }
          }
          if (!nearDriver) continue
        }
      }
      const pose = dwellerPose(d, sea, OCTOPUS_HOVER, t, o.pose)
      if (dt > 0) blush(o, pose, size, drivers, dt)
      if (!visible) continue
      anyOctopus = true
      if (!shadeBegun) {
        this.shade.begin()
        shadeBegun = true
        for (let prev = 0; prev < i; prev++) this.layShade(prev, this.octopuses[prev])
      }
      o.den.position.set(denX, d.y, denZ)
      // The octopus needs its den's heading even before the deferred sculpt.
      if (o.seated !== d) {
        seatDen(o.den, d, sea)
        if (o.den.children.length) o.seated = d
      }
      if (dt > 0) {
        const want = crowding(pose.x, pose.z, size, crowd, CROWD_NEAR, CROWD_FAR)
        o.shy += (want - o.shy) * (1 - Math.exp(-dt / CROWD_EASE))
      }
      // Crowded, it goes home: back along the line to the den, and down among the cobbles.
      const home = smooth(o.shy)
      pose.x += (d.x - pose.x) * home; pose.z += (d.z - pose.z) * home
      bedAt(sea, d, pose)
      const away = pose.away * (1 - home)
      // Both the two-arm walk and the jet travel mantle first.
      const own = smooth(away * 2.5), denYaw = o.den.rotation.y
      const hx = lerp(Math.cos(denYaw), -pose.hx, own), hz = lerp(-Math.sin(denYaw), -pose.hz, own)
      if (hx * hx + hz * hz > 1e-6) pose.yaw = Math.atan2(-hz, hx)
      o.x = pose.x + Math.round((vx - pose.x) * invSize) * size
      o.z = pose.z + Math.round((vz - pose.z) * invSize) * size

      // Keep the same arm until it settles, even if two visitors cross paths.
      const slot = Math.floor(t/13)
      if (o.slot !== slot) {
        o.slot = slot
        o.visitor = NaN
        let closest = OCTOPUS_NOTICE
        for (const visitor of crowd) {
          const dx = wrapCoord(visitor.x - pose.x, size), dz = wrapCoord(visitor.z - pose.z, size)
          const distance = Math.hypot(dx,dz) - (visitor.radius ?? 0)
          if (distance < closest) {
            closest = distance
            o.visitor = Math.atan2(dz,dx) + denYaw
          }
        }
      }
      poseOctopus(o.root, o.joints, pose, d, t, o.x, o.z, 1 - away, bed, o.visitor)
      const p = o.root.position
      const level = octopusLevel(frame, d2, fromEye2(frame, p.x, p.y, p.z))
      o.root.userData.level = o.den.userData.level = level
      this.layShade(i, o)
      // Dens and routes are on clear sand. A nearby shelf and exposed rock
      // darken the dapples slowly, even if the nearest coral suddenly changes.
      let stain = .47*smooth(Math.hypot(bed.sx,bed.sz)/.62)
      for (const c of plans.corals[i]) {
        const distance = Math.hypot(c.x-pose.x, c.z-pose.z) - c.radius
        stain = Math.max(stain, smooth(1 - distance/14))
      }
      if (dt > 0) o.rust += (stain - o.rust) * (1 - Math.exp(-Math.min(dt,.25)/3))
      this.tint(o, level, o.rust)
    }
    if (shadeBegun) this.shade.end()
    this.shadeDirty = anyOctopus

    this.drawn = 0
    for (const level of this.eelLevels) level.count = 0
    const eelFar2 = (EEL_FAR * reach) ** 2
    const eelMid2 = (EEL_MID * reach) ** 2
    const eelNear2 = (EEL_NEAR * reach) ** 2
    const nearBodies = this.nearBodies
    if (reach > 0) for (let c = 0; c < EEL_COLONIES; c++) {
      const d = plans.eels.dwellers[c]
      if (!d) continue
      const cx = d.x + Math.round((vx - d.x) * invSize) * size
      const cz = d.z + Math.round((vz - d.z) * invSize) * size
      const dxE = cx - vx, dyE = d.y - vy, dzE = cz - vz
      const d2 = dxE * dxE + dyE * dyE + dzE * dzE
      if (d2 > eelFar2) continue
      const level = this.eelLevels[d2 > eelMid2 ? 2 : d2 > eelNear2 ? 1 : 0]
      const eels = this.colonies[c]
      nearBodies.length = 0
      for (let b = 0; b < bodies.length; b++) {
        const body = bodies[b]
        const reachB = COLONY_RADIUS + EEL_NOTICE + body.radius
        const bx = body.x - cx, bz = body.z - cz
        if (bx * bx + bz * bz < reachB * reachB) nearBodies.push(body)
      }
      const hasBodies = nearBodies.length > 0
      // The whole colony faces into one current, which swings slowly.
      const current = TAU * draw(d.seed, 0, 76) + 0.35 * Math.sin(t * 0.05 + d.seed)
      const at = level.at.array as Float32Array, ps = level.pose.array as Float32Array
      for (let eIdx = 0; eIdx < eels.length; eIdx++) {
        const eel = eels[eIdx]
        const x = cx + eel.dx, z = cz + eel.dz
        const y = eel.y
        const phase = TAU * eel.phase
        // Feeding, an eel sways and reaches up and down a little on its own time.
        const facing = current + .1 * Math.sin(t * .45 + phase * 3)
        let up = 1, yaw = facing
        if (hasBodies) {
          const r = eelResponse(x, y, z, facing, nearBodies, eelOut)
          up = r.up; yaw = r.yaw
        }
        const out = up * (0.84 + 0.16 * Math.sin(t * 0.6 + phase))
        const k = level.count++ * 4
        // The mouth of the burrow sits just under the sand so no foot of the body shows floating.
        at[k] = x; at[k + 1] = y - 0.03; at[k + 2] = z; at[k + 3] = eel.scale
        ps[k] = Math.cos(yaw); ps[k + 1] = -Math.sin(yaw)
        // Bow early in the approach, while enough of the eel is out to see the nod.
        ps[k + 2] = 0.28 + 0.2 * Math.sin(t * 0.8 + phase * 5) + EEL_STOOP * (1 - up*up*up)
        ps[k + 3] = 0.04 + 0.96 * out
      }
    }
    for (const level of this.eelLevels) {
      const g = level.mesh.geometry
      if (level.count === 0 && g.instanceCount === 0) continue
      g.instanceCount = level.count
      this.drawn += level.count
      if (!level.count) continue
      for (const a of [level.at, level.pose]) { a.clearUpdateRanges(); a.addUpdateRange(0, level.count * 4); a.needsUpdate = true }
    }
  }

  /** In sight, include the return to the den when crowded. Beyond sight follow the
   * route at the same clock, never a stale mesh or the centre of a den. */
  visit(visit: WildlifeVisitor, t: number, plans: DwellerPlans): void {
    this.settle(plans)
    for (let i = 0; i < plans.octopuses.dwellers.length; i++) {
      const o = this.octopuses[i]
      const d = plans.octopuses.dwellers[i]
      const p = o.root.visible ? o.pose : dwellerPose(d, plans.bed, OCTOPUS_HOVER, t, this.distant)
      if (!o.root.visible) {
        bedAt(plans.bed, d, p)
        const { height, scale } = octopusBody(d, t, 1 - p.away, bed)
        p.y = bed.y + leanUp.y * (height * scale)
      }
      visit(p.x, p.y, p.z, .5, 2.4, 'day-octopus', 'a day octopus', true, OCTOPUS_NOTICE)
    }
    for (let i = 0; i < this.colonies.length; i++) {
      const d = plans.eels.dwellers[i]
      for (const e of this.colonies[i]) visit(d.x + e.dx, e.y, d.z + e.dz, .05, 1, 'garden-eels', 'spotted garden eels', true, EEL_NOTICE)
    }
  }

  /** Where a garden eel colony or day octopus stands for `?meet=garden-eel` / `?meet=octopus` (#1259). */
  whereabouts(animal: string, t: number, plans: DwellerPlans): Whereabouts | undefined {
    const oct = memberOf(animal, 'octopus')
    if (oct !== undefined) {
      this.settle(plans)
      const d = plans.octopuses.dwellers[oct]
      if (!d) return undefined
      const size = plans.bed.size
      const p = dwellerPose(d, plans.bed, OCTOPUS_HOVER, t, this.distant)
      bedAt(plans.bed, d, p)
      const own = smooth(p.away * 2.5), denYaw = TAU * draw(d.seed, 0, 75)
      let hx = lerp(Math.cos(denYaw), -p.hx, own), hz = lerp(-Math.sin(denYaw), -p.hz, own)
      const hLen = Math.hypot(hx, hz)
      if (hLen > 1e-6) { hx /= hLen; hz /= hLen } else { hx = Math.cos(denYaw); hz = -Math.sin(denYaw) }
      const base = {
        x: wrapCoord(p.x, size),
        y: bed.y,
        z: wrapCoord(p.z, size),
        hx,
        hz,
        tall: 0.42 * d.scale,
        long: 0.85 * d.scale,
        keep: 9.5,
        underwater: true,
        about: () => {
          const way: { x: number; z: number }[] = []
          let lx = NaN, lz = NaN
          for (let s = 0; s <= 60; s += 2) {
            const wp = dwellerPose(d, plans.bed, OCTOPUS_HOVER, t + s, this.distant)
            if (Math.hypot(wp.x - lx, wp.z - lz) < 0.5) continue
            way.push({ x: lx = wp.x, z: lz = wp.z })
          }
          return { home: d.x, hour: 12, way }
        },
      }
      if (oct === 0 && plans.octopuses.dwellers.length > 1) {
        const instead = plans.octopuses.dwellers.slice(1).map((_, i) => `octopus:${i + 1}`)
        return { ...base, instead, lives: { x: d.x, z: d.z } }
      }
      return base
    }
    const which = memberOf(animal, 'garden-eel')
    if (which === undefined) return undefined
    this.settle(plans)
    const d = plans.eels.dwellers[which], colony = this.colonies[which]
    if (!d || !colony?.length) return undefined
    // Pick the tallest eel near the middle of the colony so the lens frames a >= 40 pt focal eel
    // with the rest of the 36-eel colony swaying across the foreground and midground.
    let focal = colony[0]
    let focalNear = Math.hypot(focal.dx, focal.dz) <= 1.2
    for (const eel of colony) {
      const near = Math.hypot(eel.dx, eel.dz) <= 1.2
      if (near && (!focalNear || eel.scale > focal.scale)) { focal = eel; focalNear = true }
      else if (!focalNear && Math.hypot(eel.dx, eel.dz) < Math.hypot(focal.dx, focal.dz)) focal = eel
    }
    const size = plans.bed.size
    const current = TAU * draw(d.seed, 0, 76) + 0.35 * Math.sin(t * 0.05 + d.seed)
    const base = {
      x: wrapCoord(d.x + focal.dx, size),
      y: focal.y,
      z: wrapCoord(d.z + focal.dz, size),
      hx: Math.cos(current),
      hz: -Math.sin(current),
      tall: EEL_HEIGHT * focal.scale,
      keep: 9.2,
      underwater: true,
      about: () => ({ home: d.x, hour: 12, way: [] }),
    }
    if (which === 0 && plans.eels.dwellers.length > 1) {
      const instead = plans.eels.dwellers.slice(1).map((_, i) => `garden-eel:${i + 1}`)
      return { ...base, instead, lives: { x: d.x, z: d.z } }
    }
    return base
  }

  /** Triangles in one eel at each level. */
  eelTriangles(): number[] {
    return this.eelGeometries.map(g => (g.getIndex()?.count ?? 0) / 3)
  }

  private layShade(i: number, o: Octopus): void {
    this.bedX = o.x; this.bedZ = o.z
    this.shade.lay(i*2, o.root, 0, 0)
    this.shade.lay(i*2+1, o.root, 0, 0)
  }

  hide(): void {
    this.shade.mesh.visible = false
    for (const o of this.octopuses) o.root.visible = o.den.visible = false
    for (const level of this.eelLevels) level.mesh.geometry.instanceCount = 0
    this.drawn = 0
  }

  dispose(): void {
    unregisterAcrossWater(this.shade.mesh)
    this.shade.dispose()
    for (const level of this.eelLevels) { this.group.remove(level.mesh); level.mesh.geometry.dispose() }
    for (const g of this.eelGeometries) g.dispose()
    this.eelMaterial.map?.dispose()
    this.eelMaterial.dispose()
    this.markings.dispose()
    this.meshes.length = 0
    this.colonies.length = 0
    this.settled = undefined
  }
}

// Arm angles are absolute in the plane of the bed. This keeps a curl at the
// tip independent of a small change at the base, including on steep sand.
const curl = [0,-.38,.09,1.15,2.32], looseness = [1.12,.77,-.93,-.83,.96,1.12,-.76,-1.15]
const reachPitch = [.09,.66,1.42,2.3,3.58], reachRoll = [.05,.27,.46,.54,.63]
const carry = [.04,.34,1.14,2.14,3.5]
const carryPitch = [[.08,.77,1.87,2.77,3.81],[-.11,-.52,-1.14,-2.2,-3.26],[.01,.17,.86,1.97,3.52]]
const plant = [2.6,2.98,3.41,4.33,5.41], recover = [2.57,1.8,.88,.12,-.54]
const push = [-.86,-.7,-.16,.18,.82]
const trail = [.66,.23,.08,.03,-.04], stream = [.38,.14,.12,.13,.08], fan = [.51,.29,.1,.03,.025]
const turn = new THREE.Euler(0,0,0,'YZX'), previous = new THREE.Quaternion(), segment = new THREE.Quaternion()
const { lerp } = THREE.MathUtils

function bedAt(sea: DwellerPlans['bed'], d: Dweller, pose: SwimPose) {
  const h = (x: number, z: number): number => { const depth = sea.oceanDepthAt(x, z); return depth > 0 ? sea.sea - depth : d.y }
  bed.y = h(pose.x, pose.z)
  bed.sx = (h(pose.x + ARM_SPAN, pose.z) - h(pose.x - ARM_SPAN, pose.z)) / (2 * ARM_SPAN)
  bed.sz = (h(pose.x, pose.z + ARM_SPAN) - h(pose.x, pose.z - ARM_SPAN)) / (2 * ARM_SPAN)
}

// Search uses the same lift as the visible mantle, without posing the arms.
function octopusBody(d: Dweller, t: number, tuck: number, bed: BedPlane) {
  const scale = d.scale * (1 - .28*tuck)
  const steep = Math.min(1, 1 / Math.max(1e-6, Math.hypot(bed.sx, bed.sz)))
  leanUp.set(-bed.sx * steep, 1, -bed.sz * steep).normalize()

  const open = 1 - tuck, clock = t + draw(d.seed,0,78)*21
  const glide = clock - 21*Math.floor(clock/21)
  const jet = glide < 4 ? open * Math.sin(Math.PI*glide/4) ** 2 : 0
  const walk = open - jet, stride = Math.sin(clock*3.8)
  const slot = Math.floor(t / 13), into = t - slot*13
  const lift = into < 5 ? tuck * Math.sin(Math.PI*into/5) ** 2 : 0
  const height = .069 + .009*lift + (.107 + .006*stride*stride)*walk + .258*jet
  return { scale, open, clock, jet, walk, stride, slot, lift, height }
}

/** At home one arm unrolls towards company. Out on its route it rolls
 * backwards on the rear pair, occasionally gathering all eight for a glide. */
export function poseOctopus(root: THREE.Object3D, joints: OctopusJoints, pose: SwimPose, d: Dweller,
  t: number, x: number, z: number, tuck: number, bed: BedPlane, visitor = NaN): void {
  placeRoot(root, pose, x, z, 0, 0)
  const { scale, open, clock, jet, walk, stride, slot, lift, height } = octopusBody(d, t, tuck, bed)
  root.scale.setScalar(scale)
  root.quaternion.premultiply(lean.setFromUnitVectors(UP, leanUp))
  const sector = Math.PI / 4
  const aim = Number.isFinite(visitor) ? visitor : sector*(Math.floor(draw(d.seed,slot,77)*8) + .5)
  const arm = Math.floor(aim/sector), lifted = (arm%8 + 8)%8, steer = aim - (arm+.5)*sector
  const tilt = .015*lift - .1*walk - .47*jet
  root.position.set(x, bed.y, z).addScaledVector(leanUp, height*scale)
  pose.y = root.position.y
  joints.head.rotation.z = tilt
  joints.gaze.rotation.z = -tilt
  const breath = .056*Math.sin(1.5*t + d.seed) - .09*jet
  joints.mantle.scale.set(1 + .5*breath, 1 + breath, 1 + breath)
  joints.mantle.rotation.z = .035*Math.sin(1.5*t + d.seed - .45)

  for (let k = 0; k < 8; k++) {
    const side = k < 4 ? 1 : -1, pair = Math.min(k,7-k)
    const base = side * (pair+.5)*sector
    const wave = clock*1.7 + .8*k
    const up = k === lifted ? lift : 0
    let y = height + .05*Math.cos(base)*Math.sin(tilt) - OCTOPUS_ARM.drop*Math.cos(tilt)
    previous.copy(joints.head.quaternion)
    const parts = OCTOPUS_ARM.joints[k]
    for (let i = 0; i < parts.length; i++) {
      const part = joints[parts[i]], length = OCTOPUS_ARM.length[i]
      const ripple = Math.sin(wave - i*.53)
      const rest = base + curl[i]*looseness[k] + (.024 + .027*i)*ripple
      // The next joint cannot fall further than its own thickness above the bed.
      const minimum = Math.max(-1, Math.min(1, (OCTOPUS_ARM.radius[i] + .002 - y)/length))
      const floor = Math.asin(minimum)
      let yaw = lerp(rest, base + steer - side*.13, up)
      let pitch = lerp(floor + (i === 4 ? .15*(1+ripple) : 0), reachPitch[i] + .08*ripple, up)
      let roll = -side * reachRoll[i]*up
      if (pair === 3) {
        // One arm rolls onto the sand while the other peels away, tip last.
        const peel = .5 - .5*side*stride
        yaw = lerp(yaw, side*lerp(plant[i], recover[i], peel), open)
        pitch = lerp(pitch, push[i] + .19*peel*peel, open)
      } else {
        yaw = lerp(yaw, base + side*(pair === 1 ? -.55 : .6)*carry[i], open)
        pitch = lerp(pitch, carryPitch[pair][i] + .07*ripple, open)
        roll = lerp(roll, -side*(pair === 0 ? .68 : pair === 2 ? .47 : 0), open)
      }
      yaw = lerp(yaw, base*trail[i] + .06*ripple, jet)
      pitch = lerp(pitch, stream[i] - pair*fan[i] + tilt*Math.cos(yaw) + .06*ripple, jet)
      roll = lerp(roll, -side*.26, jet)
      if (pair === 1 && i >= 3) {
        // Where the sand stops a downward curl, sweep the tip sideways
        // through the turn. Counter-roll keeps the suckers on the same
        // face. Beyond the sweep this is the original folded orientation.
        const down = pitch + Math.PI/2
        const sweep = side * Math.PI * smooth(.5 - down/1.6)
        yaw += sweep
        roll -= sweep
        pitch = Math.abs(down) - Math.PI/2
      }
      if (Math.sin(pitch) < minimum) {
        pitch = pitch > Math.PI/2 ? Math.PI - floor : floor
      }
      segment.setFromEuler(turn.set(roll,-yaw,pitch,'YZX'))
      part.quaternion.copy(previous).invert().multiply(segment)
      previous.copy(segment)
      y += length*Math.sin(pitch)
    }
  }
}

/** The sand under an octopus: its height, and its rise per metre along x and z. */
export interface BedPlane { y: number; sx: number; sz: number }
const bed: BedPlane = { y: 0, sx: 0, sz: 0 }
/** Half the width the bed's slope is read over: an octopus's reach, metres. */
const ARM_SPAN = 0.4
const UP = new THREE.Vector3(0, 1, 0), leanUp = new THREE.Vector3(), lean = new THREE.Quaternion()

// A den can straddle two different slopes. Read the sand in the den's
// local axes so each stone pitches with the ground directly below it.
function seatDen(den: THREE.Group, d: Dweller, sea: DwellerPlans['bed']) {
  const yaw = TAU * draw(d.seed, 0, 75), c = Math.cos(yaw), s = Math.sin(yaw)
  den.rotation.set(0, yaw, 0)
  const height = (x: number, z: number) => {
    const depth = sea.oceanDepthAt(d.x + c*x + s*z, d.z - s*x + c*z)
    return depth > 0 ? sea.sea - depth - d.y : 0
  }
  const span = .07
  for (const stone of den.children) {
    const { x, z } = stone.position
    stone.position.y = height(x, z)
    const dx = height(x - span, z) - height(x + span, z)
    const dz = height(x, z - span) - height(x, z + span)
    stone.quaternion.setFromUnitVectors(UP, leanUp.set(dx, 2*span, dz).normalize())
  }
}

/** Seven water-worn cobbles, open toward +X. Sample the same weathering
 * on every level before the loft joins the seams and makes its normals. */
export function octopusDen(coat: Coat, den: THREE.Group) {
  // Seven rigid anchors still share one static coat at each distance.
  den.userData.steadyTemporal = true
  const dark = color(0x786b60), pale = color(0xc1b9a2)
  const ring = [
    [-.3, .02, .17, .2], [-.12, -.3, .19, 1.1], [-.14, .3, .16, -.9],
    [.18, -.33, .13, .4], [.2, .31, .14, -.3], [-.33, .24, .12, .7], [-.31, -.2, .11, -.5],
  ]
  ring.forEach(([x, z, radius, tilt], i) => {
    const stone = new Sculpt(coat, den, `Den cobble ${i}`)
    const r = .6 * radius, seed = 1065 + i * 17
    const rows = Array.from({ length: 15 }, (_, j) => {
      const angle = Math.PI * j / 14, width = Math.sin(angle)
      return [-Math.cos(angle), 0, 0, width, width]
    })
    stone.loft(rows, p => {
      const u = p.x + .45*p.y, v = p.z - .7*p.y
      const lump = perlin(1.1*u, 1.1*v, seed), grain = perlin(4*u, 4*v, seed+1)
      const shade = .46 + .17*tilt + .27*lump + .14*grain
      const size = r * (1 + .14*lump + .036*grain)
      const height = p.y * (.46 + .055*tilt) + .09*tilt*p.x
      p.set(size*p.x, size*height - .04*r, size*(.8*p.z + .13*tilt*p.x))
      return mix(dark, pale, shade).multiplyScalar(.77 + .23*smooth(height*2 + .5))
    }, { nearRings: coat.mobile ? 34 : 28, rings: 20, steps: 1, fixedUp: [0,1,0] })
    stone.finish(true).position.set(.9*x, 0, .9*z)
  })
}
