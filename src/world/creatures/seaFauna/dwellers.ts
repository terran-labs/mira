/**
 * Tropic lagoon cast (issue #863), second set: the animals that live on the bed.
 *
 * - A day octopus with a den of cobbles. It picks up the colours of sand and nearby coral,
 *   takes a slow round of the bed on two arms, streams all eight behind it on a glide,
 *   and lifts one arm now and then while at home. When somebody crowds it, it walks calmly
 *   back and folds itself into the den, and comes out again once it has room.
 * - Garden eels: a colony standing in the sand, all facing the same current. Each sinks into
 *   its burrow as something passes and rises again behind it, so a turtle gliding over the
 *   colony draws a slow dip across it.
 * - A white-spotted pufferfish and the circle it keeps in the sand: it ploughs one spoke
 *   from the rim to the middle, lifts and glides to the next spoke. Between spokes
 *   it looks at a visitor and flutters its fins to hover a little closer.
 *
 * The world seed sets the homes and the outings. Each pose
 * follows the room clock. An octopus eases its coat and its response to nearby visitors locally.
 *
 * The octopus, its den, the pufferfish and its circle are sculpted parts in the family's one
 * batch. The eels are one instanced draw per detail level, in the manner of the reef schools.
 * Everything here is opaque: it writes depth and needs no place in the water's draw order.
 */
import * as THREE from 'three/webgpu'
import { Fn, attribute, cameraViewMatrix, cos, float, normalize, sin, vec3, vec4 } from 'three/tsl'
import { wrapCoord } from '../../../../shared/wrap'
import type { TropicSeaPlan } from './world'
import type { WorldPerson } from '../../people'
import { reefPaint } from './models/reefPaint'
import { crowding } from '../swim/behave'
import { draw, type Dweller } from '../swim/plan'
import { dwellerPose, newSwimPose, type SwimBody, type SwimPose } from '../swim/pose'
import { FaunaBatch } from '../worldFauna/batch'
import { Sculpt, color, mix, scenery, type Coat } from '../worldFauna/sculpt'
import { OCTOPUS_ARM, gardenEelCoat, gardenEelGeometry, octopusJoints, octopusSkin, pufferJoints, pufferSkin, type OctopusJoints, type PufferJoints } from './models'
import { placeRoot } from './rigs'

const TAU = Math.PI * 2
const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }

/** How many of each are built. The plan may place fewer in a small or shallow sea. */
export const OCTOPUSES = 2
export const EEL_COLONIES = 3
export const EELS_IN_COLONY = 36
export const PUFFERS = 2

/** Distances (metres, before fauna.range) each is drawn near, middle, and at all. */
const OCTOPUS_NEAR = 5, OCTOPUS_MID = 15, OCTOPUS_FAR = 70
const PUFFER_NEAR = 4, PUFFER_MID = 12, PUFFER_FAR = 60
const EEL_NEAR = 7, EEL_MID = 20, EEL_FAR = 60

/** How far off the bed an octopus carries itself on its round. */
const OCTOPUS_HOVER = 0.06
/** People or hulls inside the first distance crowd an octopus fully; outside the second, not at all. */
const CROWD_NEAR = 2.5, CROWD_FAR = 6.5
/** Seconds an octopus takes to make up its mind either way. */
const CROWD_EASE = 2.2

/** An eel is fully down when something is this close, and fully up beyond the second distance. */
const EEL_DOWN = 2.2, EEL_UP = 6.5
/** Radius of a colony, metres, and an eel's height out of the sand. */
const COLONY_RADIUS = 3.6, EEL_HEIGHT = 0.4
/** Extra half-angle of the bow at full extension, radians. */
const EEL_STOOP = 0.5

/** The pufferfish's circle: spokes, rim and hub radii (metres), seconds a spoke takes. */
const SPOKES = 22
const NEST_RIM = 0.95, NEST_HUB = 0.2, SPOKE_SECONDS = 9
/** Each spoke is this many on from the last, so the fish works its way round unevenly. */
const SPOKE_STRIDE = 7
const PUFFER_SCALE = 1.25
const SAND = color(0xd8c79c), SAND_CREST = color(0xeee2c0), SAND_SHADE = color(0xb9a67c)
const COBBLE = color(0x8a8072), COBBLE_PALE = color(0xa69d8c)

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

/**
 * How far out of the sand an eel at (x, y, z) stands, 0 to 1, given what is near it. Stateless:
 * an eel is down while something is close and up again as soon as it has gone by.
 */
export function eelExposure(x: number, y: number, z: number, bodies: readonly SwimBody[]): number {
  let out = 1
  for (const body of bodies) {
    const dx = x - body.x, dy = y - body.y, dz = z - body.z
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) - body.radius
    const e = smooth((d - EEL_DOWN) / (EEL_UP - EEL_DOWN))
    if (e < out) out = e
  }
  return out
}

// ---------------------------------------------------------------------------------------
// Pufferfish

export interface PufferSpot { x: number; y: number; z: number; working: number; turn?: number }

/** Unit vector of spoke `k` of a nest, by its seed. Pose code: trigonometry is allowed here. */
function spoke(seed: number, k: number, out: { x: number; z: number }): void {
  const turn = draw(seed, 0, 81)
  const index = ((k * SPOKE_STRIDE) % SPOKES + SPOKES) % SPOKES
  const a = TAU * (turn + index / SPOKES)
  out.x = Math.cos(a); out.z = Math.sin(a)
}

const sp0 = { x: 0, z: 0 }, sp1 = { x: 0, z: 0 }

/**
 * Where the pufferfish is relative to its nest's middle at room time `t`: metres along x and z,
 * height over the sand, and how hard it is ploughing (0 to 1). One spoke every SPOKE_SECONDS:
 * down the spoke from the rim to the hub close to the sand, then up and over to the next rim.
 */
export function pufferSpot(seed: number, t: number, out: PufferSpot): PufferSpot {
  const lag = draw(seed, 0, 82) * SPOKE_SECONDS
  const k = Math.floor((t + lag) / SPOKE_SECONDS)
  const u = (t + lag) / SPOKE_SECONDS - k
  spoke(seed, k, sp0)
  // The next spoke takes a small left at the hub and an almost complete
  // right turn at the rim. Start bending before each change of heading.
  out.turn = .45 * (1 - smooth(Math.abs(u - .7) / .065)) - (1 - smooth(Math.min(u, 1 - u) / .08))
  if (u < 0.7) {
    const w = u / 0.7
    const r = NEST_RIM + (NEST_HUB - NEST_RIM) * w
    out.x = sp0.x * r; out.z = sp0.z * r
    // It settles onto the sand, works, and eases off it at the hub.
    out.working = smooth(w / 0.12) * smooth((1 - w) / 0.12)
    out.y = 0.075 + 0.05 * (1 - out.working)
  } else {
    spoke(seed, k + 1, sp1)
    const w = smooth((u - 0.7) / 0.3)
    out.x = sp0.x * NEST_HUB + (sp1.x * NEST_RIM - sp0.x * NEST_HUB) * w
    out.z = sp0.z * NEST_HUB + (sp1.z * NEST_RIM - sp0.z * NEST_HUB) * w
    out.y = 0.125 + 0.3 * Math.sin(Math.PI * w)
    out.working = 0
  }
  return out
}

// Each stroke starts at the shoulder. The upper ray leads the lower
// through the water, with a wider sweep outside the turn.
function stroke(fin: PufferJoints['finL'], side: number, phase: number, work: number, turn: number) {
  const sweep = (.35 + .4*work) * (1 + .22*side*turn)
  fin.base.rotation.set(side*sweep*Math.sin(phase), -side*(.3 + .19*Math.cos(phase)), 0)
  fin.upper.rotation.set(side*.58*sweep*Math.sin(phase-.8), side*.28*Math.cos(phase-.8), 0)
  fin.lower.rotation.set(side*.58*sweep*Math.sin(phase-2), side*.28*Math.cos(phase-2), 0)
}

const approach = new THREE.Vector3()
const glideHeight = (spot: PufferSpot) => smooth((spot.y - .125)/.27)

export function posePuffer(j: PufferJoints, seed: number, t: number, spot: PufferSpot, company: number, flutter = 0) {
  const look = company * glideHeight(spot)
  const beat = t*19 + seed + flutter, work = spot.working
  j.body.scale.setScalar(1 + .018*Math.sin(t*1.9 + seed))
  const turn = spot.turn ?? 0
  j.head.rotation.y = .31*turn + .045*work*Math.sin(t*11 + seed)
  j.rear.rotation.y = -.34*turn + .09*Math.sin(t*7 + seed + .8)
  j.tail.rotation.y = -.19*turn + .35*Math.sin(t*7 + seed) + .3*work*Math.sin(t*13 + seed)
  stroke(j.finL, -1, beat, work, turn)
  stroke(j.finR, 1, beat+.55, work, turn)

  // Each eye searches on its own beat. Both turn forward for the greeting.
  const left = 1.34*t + seed, right = 1.07*t + .71*seed
  j.eyeL.rotation.set(lerp(.12*Math.sin(left*.71), .12, look), lerp(.23*Math.sin(left), -.2, look), 0)
  j.eyeR.rotation.set(lerp(.14*Math.cos(right*.83), -.12, look), lerp(.22*Math.cos(right), .2, look), 0)
}

// ---------------------------------------------------------------------------------------
// The set

interface Octopus {
  root: THREE.Group
  den: THREE.Group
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

interface Puffer {
  root: THREE.Group
  nest: THREE.Group
  joints: PufferJoints
  company: number
  hover: THREE.Vector3
  flutter: number
  x: number
  y: number
  z: number
}

export interface DwellerView { x: number; y: number; z: number; size: number; reach: number }

export type DwellerPlans = Pick<TropicSeaPlan, 'bed' | 'octopuses' | 'corals' | 'eels' | 'puffers'>

const ps0: PufferSpot = { x: 0, y: 0, z: 0, working: 0 }, ps1: PufferSpot = { x: 0, y: 0, z: 0, working: 0 }

/** Octopuses, eel colonies and pufferfish: sculpted before the batch is built, posed each frame. */
export class ReefDwellers {
  /** The eels' meshes, for the covered warm-up draw. */
  readonly meshes: THREE.Mesh[] = []
  readonly eelGeometries: THREE.BufferGeometry[]
  /** Eels drawn in the last update, for the record. */
  drawn = 0
  private readonly octopuses: Octopus[] = []
  private readonly puffers: Puffer[] = []
  private readonly eelLevels: EelLevel[]
  private readonly eelMaterial: THREE.MeshStandardNodeMaterial
  private readonly colonies = new Map<number, Eel[]>()
  /** The sand coat's colours for each of an octopus's three levels. */
  private sand: Float32Array[] = []
  private readonly markings: THREE.DataTexture

  constructor(private readonly group: THREE.Group, private readonly coat: Coat, mobile: boolean) {
    this.markings = reefPaint(coat.palette.fur)
    for (let i = 0; i < OCTOPUSES; i++) {
      const den = new THREE.Group()
      den.name = `Octopus den ${i}`
      den.visible = false
      group.add(den)
      const stones = new Sculpt(coat, den, 'Den cobbles')
      // A horseshoe of rounded cobbles, open toward +X, with a small one on top at the back.
      const ring: [number, number, number, number][] = [
        [-0.3, 0.02, 0.17, 0.2], [-0.12, -0.3, 0.19, 1.1], [-0.14, 0.3, 0.16, -0.9],
        [0.18, -0.33, 0.13, 0.4], [0.2, 0.31, 0.14, -0.3], [-0.33, 0.24, 0.12, 0.7], [-0.31, -0.2, 0.11, -0.5],
      ]
      // Low and small beside the animal: the first frames had seven balls that hid it.
      ring.forEach(([x, z, r, tilt], k) => stones.oval([x * 0.9, r * COBBLE_SIZE * 0.3, z * 0.9], [r * COBBLE_SIZE, r * COBBLE_SIZE * 0.45, r * COBBLE_SIZE * 0.8], k % 2 ? COBBLE : COBBLE_PALE, tilt * 0.2, 10))
      stones.finish()

      const root = new THREE.Group()
      root.name = `Day octopus ${i}`
      root.visible = false
      group.add(root)
      const joints = octopusJoints(root, 1)
      octopusSkin(coat, joints, 0)
      this.octopuses.push({ root, den, joints, pose: newSwimPose(), shy: 0, rust: 0, slot: -1, visitor: NaN, x: 0, z: 0, coats: [] })
    }
    for (let i = 0; i < PUFFERS; i++) {
      const nest = new THREE.Group()
      nest.name = `Pufferfish circle ${i}`
      nest.visible = false
      group.add(nest)
      const sand = new Sculpt(coat, nest, 'Sand circle')
      // Low ridges from the hub to the rim, each a little different, and a raised hub.
      const seed = 0x863 + i * 97
      for (let k = 0; k < SPOKES; k++) {
        const a = TAU * k / SPOKES, cx = Math.cos(a), cz = Math.sin(a)
        const tall = 0.022 + 0.012 * draw(seed, k, 91), far = NEST_RIM * (0.94 + 0.12 * draw(seed, k, 92))
        const row = (r: number, h: number, w: number): number[] => [cx * r, 0.004, cz * r, h, w]
        sand.loft([
          row(NEST_HUB * 0.8, 0.002, 0.004), row(NEST_HUB * 1.25, tall * 0.6, 0.022), row(0.5, tall, 0.036),
          row(far * 0.86, tall * 1.25, 0.052), row(far, tall * 0.7, 0.05), row(far * 1.07, 0.002, 0.01),
        ], (_p, top) => mix(SAND_SHADE, SAND_CREST, 0.5 + 0.5 * top), { rings: 7, steps: 2 })
      }
      sand.oval([0, 0, 0], [NEST_HUB * 1.1, 0.02, NEST_HUB * 1.1], SAND, 0, 14)
      sand.finish()

      const root = new THREE.Group()
      root.name = `Pufferfish ${i}`
      root.visible = false
      group.add(root)
      const joints = pufferJoints(root, PUFFER_SCALE)
      pufferSkin(coat, joints)
      this.puffers.push({ root, nest, joints, company: 0, hover: new THREE.Vector3(), flutter: 0, x: 0, y: 0, z: 0 })
    }
    this.eelMaterial = createGardenEelMaterial(mobile)
    this.eelGeometries = ([0, 1, 2] as const).map(level => gardenEelGeometry(level))
    this.eelLevels = this.eelGeometries.map((g, l) => eelLevel(g, EEL_COLONIES * EELS_IN_COLONY, this.eelMaterial, `Garden eels level ${l}`))
    for (const level of this.eelLevels) { group.add(level.mesh); this.meshes.push(level.mesh) }
  }

  /**
   * Call once the batch is built. Finds each octopus's coat meshes and the colours of its
   * other coat, which is sculpted once on the side with the same vertices and thrown away.
   */
  built(): void {
    const side = new THREE.Group()
    const batch = new FaunaBatch()
    const root = new THREE.Group()
    root.name = 'Sand octopus'
    side.add(root)
    octopusSkin({ ...this.coat, batch }, octopusJoints(root, 1), 1)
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

  /**
   * Pose everything for room time `t`. `dt` is 0 while paused, and then nothing eases.
   * `bodies` are hulls and large animals (the eels dip for them), `crowd` the people and hulls
   * an octopus counts as company.
   */
  update(t: number, dt: number, plans: DwellerPlans, view: DwellerView, bodies: readonly SwimBody[], crowd: readonly WorldPerson[]): void {
    const sea = plans.bed, size = view.size, reach = view.reach
    const wrapX = (x: number): number => x + Math.round((view.x - x) / size) * size
    const wrapZ = (z: number): number => z + Math.round((view.z - z) / size) * size
    const far2 = (x: number, y: number, z: number): number => (x - view.x) ** 2 + (y - view.y) ** 2 + (z - view.z) ** 2

    for (let i = 0; i < this.octopuses.length; i++) {
      const o = this.octopuses[i], d = plans.octopuses.dwellers[i]
      if (!d || !(reach > 0)) { o.root.visible = o.den.visible = false; continue }
      const denX = wrapX(d.x), denZ = wrapZ(d.z)
      const d2 = far2(denX, d.y, denZ)
      if (!(d2 < (OCTOPUS_FAR * reach) ** 2)) o.root.position.set(denX, d.y, denZ)
      o.root.visible = o.den.visible = d2 < (OCTOPUS_FAR * reach) ** 2
      if (!o.root.visible) { o.shy = 0; o.slot = -1; continue }
      const level = d2 > (OCTOPUS_MID * reach) ** 2 ? 2 : d2 > (OCTOPUS_NEAR * reach) ** 2 ? 1 : 0
      o.root.userData.level = o.den.userData.level = level
      o.den.position.set(denX, d.y, denZ)
      o.den.rotation.set(0, TAU * draw(d.seed, 0, 75), 0)
      const pose = dwellerPose(d, sea, OCTOPUS_HOVER, t, o.pose)
      if (dt > 0) {
        const want = crowding(pose.x, pose.z, size, crowd, CROWD_NEAR, CROWD_FAR)
        o.shy += (want - o.shy) * (1 - Math.exp(-dt / CROWD_EASE))
      }
      // Crowded, it goes home: back along the line to the den, and down among the cobbles.
      const home = smooth(o.shy)
      pose.x += (d.x - pose.x) * home; pose.z += (d.z - pose.z) * home
      const h = (x: number, z: number): number => { const depth = sea.oceanDepthAt(x, z); return depth > 0 ? sea.sea - depth : d.y }
      bed.y = h(pose.x, pose.z)
      bed.sx = (h(pose.x + ARM_SPAN, pose.z) - h(pose.x - ARM_SPAN, pose.z)) / (2 * ARM_SPAN)
      bed.sz = (h(pose.x, pose.z + ARM_SPAN) - h(pose.x, pose.z - ARM_SPAN)) / (2 * ARM_SPAN)
      const away = pose.away * (1 - home)
      // Both the two-arm walk and the jet travel mantle first.
      const own = smooth(away * 2.5), denYaw = o.den.rotation.y
      const hx = lerp(Math.cos(denYaw), -pose.hx, own), hz = lerp(-Math.sin(denYaw), -pose.hz, own)
      if (hx * hx + hz * hz > 1e-6) pose.yaw = Math.atan2(-hz, hx)
      o.x = wrapX(pose.x); o.z = wrapZ(pose.z)

      // Keep the same arm until it settles, even if two visitors cross paths.
      const slot = Math.floor(t/13)
      if (o.slot !== slot) {
        o.slot = slot
        o.visitor = NaN
        let closest = CROWD_FAR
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

    for (let i = 0; i < this.puffers.length; i++) {
      const f = this.puffers[i], d = plans.puffers.dwellers[i]
      if (!d || !(reach > 0)) { f.root.visible = f.nest.visible = false; continue }
      const nx = wrapX(d.x), nz = wrapZ(d.z)
      const d2 = far2(nx, d.y, nz)
      if (!(d2 < (PUFFER_FAR * reach) ** 2)) f.root.position.set(nx, d.y, nz)
      f.root.visible = f.nest.visible = d2 < (PUFFER_FAR * reach) ** 2
      if (!f.root.visible) { f.company = 0; f.hover.setScalar(0); f.flutter = 0; continue }
      f.root.userData.level = f.nest.userData.level = d2 > (PUFFER_MID * reach) ** 2 ? 2 : d2 > (PUFFER_NEAR * reach) ** 2 ? 1 : 0
      // The circle lies along the bed's own slope, and the fish works along the same plane.
      const h = (x: number, z: number): number => { const depth = sea.oceanDepthAt(x, z); return depth > 0 ? sea.sea - depth : d.y }
      const sx = (h(d.x + 1, d.z) - h(d.x - 1, d.z)) / 2, sz = (h(d.x, d.z + 1) - h(d.x, d.z - 1)) / 2
      f.nest.position.set(nx, d.y, nz)
      f.nest.rotation.set(-Math.atan(sz), 0, Math.atan(sx))
      const a = pufferSpot(d.seed, t - 0.1, ps0), b = pufferSpot(d.seed, t + 0.1, ps1)
      const hx = b.x - a.x, hz = b.z - a.z
      const here = pufferSpot(d.seed, t, ps0)
      f.x = nx + here.x; f.z = nz + here.z
      f.y = d.y + sx * here.x + sz * here.z + here.y * PUFFER_SCALE
      // Working, it wriggles its whole body against the sand; gliding, it is steady.
      const wriggle = here.working * Math.sin(t * 11 + d.seed)
      f.root.rotation.set(0.12 * wriggle, Math.atan2(-hz, hx) + 0.22 * wriggle, -0.2 * here.working, 'YZX')
      const glide = glideHeight(here)
      if (dt > 0) {
        let near = 6, x = 0, y = 0, z = 0
        for (const visitor of crowd) {
          const dx = wrapCoord(visitor.x - f.x, size), dz = wrapCoord(visitor.z - f.z, size)
          const dy = visitor.y - f.y, distance = Math.hypot(dx, dy, dz) - (visitor.radius ?? 0)
          if (distance < near) { near = distance; x = dx; y = Math.max(0, dy); z = dz }
        }
        // Ease the direction too, so two visitors trading places never pull the fish across the nest.
        const ease = 1 - Math.exp(-dt/.55), attention = smooth((6 - near)/4)
        const step = .09 * attention * smooth(near - .3) / Math.max(1, Math.hypot(x,y,z))
        f.company = lerp(f.company, attention, ease)
        f.hover.lerp(approach.set(x,y,z).multiplyScalar(step), ease)
        // Accumulate just the extra strokes. Changing a rate against absolute room time would snap the fins.
        f.flutter = (f.flutter + 9 * f.company * glide * dt) % TAU
      }
      f.x += f.hover.x * glide
      f.y += f.hover.y * glide
      f.z += f.hover.z * glide
      f.root.position.set(f.x, f.y, f.z)
      posePuffer(f.joints, d.seed, t, here, f.company, f.flutter)
    }

    this.drawn = 0
    for (const level of this.eelLevels) level.count = 0
    if (reach > 0) for (let c = 0; c < EEL_COLONIES; c++) {
      const d = plans.eels.dwellers[c]
      if (!d) continue
      const cx = wrapX(d.x), cz = wrapZ(d.z)
      const d2 = far2(cx, d.y, cz)
      if (d2 > (EEL_FAR * reach) ** 2) continue
      const level = this.eelLevels[d2 > (EEL_MID * reach) ** 2 ? 2 : d2 > (EEL_NEAR * reach) ** 2 ? 1 : 0]
      let eels = this.colonies.get(d.seed)
      if (!eels) this.colonies.set(d.seed, eels = colonyEels(d.seed))
      // The whole colony faces into one current, which swings slowly.
      const current = TAU * draw(d.seed, 0, 76) + 0.35 * Math.sin(t * 0.05 + d.seed)
      const at = level.at.array as Float32Array, ps = level.pose.array as Float32Array
      for (const eel of eels) {
        const x = cx + eel.dx, z = cz + eel.dz
        const depth = sea.oceanDepthAt(d.x + eel.dx, d.z + eel.dz)
        if (!(depth > 0)) continue
        const y = sea.sea - depth
        const phase = TAU * eel.phase
        // Feeding, an eel sways and reaches up and down a little on its own time.
        const up = eelExposure(x, y, z, bodies)
        const out = up * (0.84 + 0.16 * Math.sin(t * 0.6 + phase))
        // Every head into the one current, with only a little looking about: a colony reads as
        // animals when they all face the same way.
        const yaw = current + 0.1 * Math.sin(t * 0.45 + phase * 3)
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

  /** Each drawn octopus and pufferfish, for the registry that keeps bots and gear clear. */
  each(visit: (x: number, y: number, z: number, radius: number, kind: 'octopus' | 'puffer') => void): void {
    for (const o of this.octopuses) if (o.root.visible) visit(o.x, o.pose.y, o.z, 0.5, 'octopus')
    for (const f of this.puffers) if (f.root.visible) visit(f.x, f.y, f.z, 0.2, 'puffer')
  }

  /** Triangles in one eel at each level. */
  eelTriangles(): number[] {
    return this.eelGeometries.map(g => (g.getIndex()?.count ?? 0) / 3)
  }

  hide(): void {
    for (const o of this.octopuses) o.root.visible = o.den.visible = false
    for (const f of this.puffers) f.root.visible = f.nest.visible = false
    for (const level of this.eelLevels) level.mesh.geometry.instanceCount = 0
    this.drawn = 0
  }

  dispose(): void {
    for (const level of this.eelLevels) { this.group.remove(level.mesh); level.mesh.geometry.dispose() }
    for (const g of this.eelGeometries) g.dispose()
    this.eelMaterial.map?.dispose()
    this.eelMaterial.dispose()
    this.markings.dispose()
    this.meshes.length = 0
    this.colonies.clear()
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

/** At home one arm unrolls towards company. Out on its route it rolls
 * backwards on the rear pair, occasionally gathering all eight for a glide. */
export function poseOctopus(root: THREE.Object3D, joints: OctopusJoints, pose: SwimPose, d: Dweller,
  t: number, x: number, z: number, tuck: number, bed: BedPlane, visitor = NaN): void {
  placeRoot(root, pose, x, z, 0, 0)
  const scale = d.scale * (1 - .28*tuck)
  root.scale.setScalar(scale)
  const steep = Math.min(1, 1 / Math.max(1e-6, Math.hypot(bed.sx, bed.sz)))
  leanUp.set(-bed.sx * steep, 1, -bed.sz * steep).normalize()
  root.quaternion.premultiply(lean.setFromUnitVectors(UP, leanUp))

  const open = 1 - tuck, clock = t + draw(d.seed,0,78)*21
  const glide = clock - 21*Math.floor(clock/21)
  const jet = glide < 4 ? open * Math.sin(Math.PI*glide/4) ** 2 : 0
  const walk = open - jet, stride = Math.sin(clock*3.8)
  const slot = Math.floor(t / 13), into = t - slot*13
  const sector = Math.PI / 4
  const aim = Number.isFinite(visitor) ? visitor : sector*(Math.floor(draw(d.seed,slot,77)*8) + .5)
  const arm = Math.floor(aim/sector), lifted = (arm%8 + 8)%8, steer = aim - (arm+.5)*sector
  const lift = into < 5 ? tuck * Math.sin(Math.PI*into/5) ** 2 : 0
  const tilt = .015*lift - .1*walk - .47*jet
  const height = .069 + .009*lift + (.107 + .006*stride*stride)*walk + .258*jet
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

/** Den cobbles against their first size. */
const COBBLE_SIZE = 0.6
