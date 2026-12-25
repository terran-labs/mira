/**
 * Whale shark families (issue #717): drawing them, and giving the nearest ones bodies.
 *
 * Owner, 14 December 2026: "Add families of massive, luminous, speckled whale sharks to the
 * liquid oceans. Gentle giants. It should be possible to hook them with an energy grapple and
 * get towed around the ocean to all sorts of interesting spots. They should appear highly
 * intelligent." And: "The whale sharks should occasionally branch out on their own and other
 * times circle up into pods. It would be really, really cool to see pods circling each other,
 * blowing bubbles, occasionally coming up to breach. They should completely ignore laser
 * impacts and other things from the player."
 *
 * Where every shark is comes from `pose.ts`: a pure function of the world's plan and the room
 * clock, the same for every player. This system only draws them, places kinematic bodies for
 * the nearest (`bodies.ts`), blows the pods' bubble rings and splashes the breaches. Nothing it
 * reads from a vehicle, a shot or a cord can change a pose: the gaze toward the nearest player
 * is drawn only, and a curious visit's player is chosen alike in every client (`curiousPick`).
 *
 * Cost (docs/PERFORMANCE-STANDARDS.md): one opaque instanced draw per level of detail (three),
 * plus one transparent draw for bubbles, registered on the water's draw order. Nothing casts a
 * shadow. Materials are built once, at construction, during entry. Frame cost not yet measured.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, attribute, cameraViewMatrix, cos, dot, faceDirection, float, floor, fract, fwidth, length, max, mix, normalize, positionLocal,
  sin, smoothstep, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import {
  whaleSharkBubbles, whaleSharkBuild, whaleSharkDrawn, whaleSharkFar, whaleSharkGlow, whaleSharkHue,
  whaleSharkMid, whaleSharkNear, whaleSharkSpots,
} from '../../../../shared/whaleSharkParams'
import { wrapDelta } from '../../../../shared/wrap'
import type { RAPIER } from '../../../core/physics'
import { applyCurve } from '../../curve'
import { paletteFor } from '../../terrain/palettes'
import { bioSwell, nightBloomNode, nightVisNode } from '../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../acrossSurface'
import { bodySplash } from '../splash'
import { WhaleSharkBodies, whaleSharkOf } from './bodies'
import { emptyPlan, safeAt, type WhaleSharkPlan } from './plan'
import {
  WhaleSharkClock, activeCurious, anchorOf, bodyPointOf, curiousPick, cycleTime, familyPositions, newPose, whaleSharkPose,
  type WhaleSharkInterest, type WhaleSharkPose,
} from './pose'
import { InstanceSkin } from '../../creatures/instanceSkin'
import { SharkRig } from './rig'
import { SHARK_LODS, buildSharkGeometry } from './shape'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Spray mass of a 14 m shark, in the spray's own units (a buggy is 30): the spray caps what it throws. */
const SPRAY_MASS = 400
/** The plan caps families at twelve, each with up to four adults and three young.
 * All can descend into the middle batch together as the camera pulls back. */
const CAPACITY = 12 * 7
const NEAREST = 3
/** Opaque bodies draw in the ordinary opaque pass; the bubbles sort against the water. */
const BUBBLE_RENDER_ORDER = 2
const BUBBLES_PER_RING = 18
const RING_CAPACITY = 6
/** Bodies are placed for sharks within this many metres of this player. */
const BODY_REACH = 120
/** A player within this many metres of a shark draws its gaze. */
const GAZE_REACH = 40
/** A curious visit seeks its chosen player only within this many metres of the family. */
const CURIOUS_SEEK = 200

/** Glow treatments: the sea life's cyan (AbyssalFauna's first hue) and a warm moonlight white. The third, the sea's own tint, is computed per planet (`seaTint`). */
const GLOW_HUES: readonly [number, number, number][] = [
  [0.16, 0.82, 1.0],
  [1.0, 0.95, 0.84],
]

/**
 * The planet's shallow sea colour as a glow: normalised to full brightness and its saturation
 * deepened, so a turquoise sea glows turquoise and a murky green one emerald.
 */
export function seaTint(look: number): [number, number, number] {
  const c = paletteFor(look).seaShallow
  let r = ((c >> 16) & 255) / 255, g = ((c >> 8) & 255) / 255, b = (c & 255) / 255
  const lo = Math.min(r, g, b)
  r -= lo * 0.7; g -= lo * 0.7; b -= lo * 0.7
  const hi = Math.max(r, g, b, 1e-3)
  return [r / hi, g / hi, b / hi]
}

export interface WhaleSharkHooks {
  /** The current plan: the system draws whatever it is given (rebuilt by the owner on a new world or a settled sea). */
  plan(): WhaleSharkPlan
  /** Room clock, seconds (`waterTime()`). */
  roomTime(): number
  /** This player's vehicle position: physics bodies are placed for the sharks near it. */
  eye(out: THREE.Vector3): THREE.Vector3
  /** The camera position: levels of detail, culling, gaze and bubbles are measured from it. Defaults to `eye`. */
  view?(out: THREE.Vector3): THREE.Vector3
  /** People in the room with their positions, own player included; ids are room ids. */
  people(): readonly { id: number; x: number; y: number; z: number }[]
  /** True while this player is towed by a shark: the draw clock then never jumps. */
  towed(): boolean
  /** The game, for splashes. */
  game: object
  /** The planet's look (`terrain.look`), for the sea-tinted glow. */
  look?(): number
}

interface Drawn {
  fi: number
  mi: number
  dist: number
}

interface Visible extends Drawn {
  pose: WhaleSharkPose
  ahead: number
  feed: number
}

interface Instances {
  at: THREE.InstancedBufferAttribute
  movement: THREE.InstancedInterleavedBuffer
}

export class WhaleSharks {
  readonly meshes: THREE.Mesh[] = []
  readonly bubbles: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>
  readonly clock = new WhaleSharkClock()
  private readonly lods: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial>[] = []
  private readonly buf: Instances[] = []
  private readonly rig = new SharkRig()
  private readonly skin = new InstanceSkin(this.rig.root, this.rig.bones, CAPACITY)
  private readonly angles = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly frame = new THREE.Matrix4()
  private readonly size = new THREE.Vector3()
  private readonly pool: Visible[] = Array.from({ length: CAPACITY }, () =>
    ({ fi: 0, mi: 0, dist: 0, ahead: 0, feed: 0, pose: newPose() }))
  private readonly visible: Visible[] = []
  private readonly bubbleBuf: Float32Array
  private readonly bodies: WhaleSharkBodies | null
  private readonly pose = newPose()
  private readonly eyeAt = new THREE.Vector3()
  private readonly drawn: Drawn[] = []
  private readonly interest: WhaleSharkInterest = { x: 0, y: 0, z: 0 }
  /** Smoothed point each family's curious visit is heading for, per client (null when no visit). */
  private readonly curiousAt = new Map<number, { x: number; y: number; z: number }>()
  /** Breach crossings already splashed: event key to crossing count. */
  private readonly splashed = new Map<string, number>()
  private readonly glowU = uniform(1)
  private readonly spotsU = uniform(1)
  private readonly hueU = uniform(new THREE.Vector3(...GLOW_HUES[0]))
  private build = whaleSharkBuild.value
  /** Physics time: the draw clock advanced in fixed steps, so a body's next place is always ahead of its last. */
  private bodyT = Number.NaN
  /** Hooked adults and when the hook took, for the single glow ripple that acknowledges it. */
  private readonly hooked = new Map<string, number>()
  private lastPlan: WhaleSharkPlan = emptyPlan({ seed: 0, size: 2048, sea: 0 })

  constructor(private readonly scene: THREE.Scene, private readonly hooks: WhaleSharkHooks, world: RAPIER.World | null) {
    const material = this.material()
    for (let l = 0; l < SHARK_LODS.length; l++) {
      // Five geometry buffers and two instance buffers. Pose, glow and gaze share
      // a stride so the skin fits the eight vertex buffers available on phones.
      const at = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.StreamDrawUsage)
      const movement = new THREE.InstancedInterleavedBuffer(new Float32Array(CAPACITY * 10), 10, 1)
      movement.setUsage(THREE.StreamDrawUsage)
      this.buf.push({ at, movement })
      const mesh = batch(buildSharkGeometry(l, this.build), { at, movement }, material, `whale-sharks-lod${l}`)
      this.skin.attach(mesh)
      this.lods.push(mesh)
      this.meshes.push(mesh)
      scene.add(mesh)
    }
    this.bubbleBuf = new Float32Array(RING_CAPACITY * BUBBLES_PER_RING * 4)
    this.bubbles = bubbleBatch(this.bubbleBuf)
    this.meshes.push(this.bubbles)
    scene.add(this.bubbles)
    registerAcrossWater(this.bubbles, 'below')
    this.bodies = world ? new WhaleSharkBodies(world) : null
  }

  private material(): THREE.MeshStandardNodeMaterial {
    const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.42, metalness: 0.04, side: THREE.DoubleSide })
    mat.name = 'whale-sharks'
    mat.userData.leanFog = 'underwater'
    const at: N = attribute('sharkAt', 'vec4') // x y z length
    const pose: N = attribute('sharkPose', 'vec4') // yaw pitch bank and global palette row
    const glow: N = attribute('sharkGlow', 'vec4') // spot and glow seeds, hook flare, activity
    const surf: N = attribute('sharkSurf', 'vec4') // along, around, part, span
    // Body frame, the same as pose.ts anchorOf and bodies.ts rotationOf.
    const cy = cos(pose.x), sy = sin(pose.x), cp = cos(pose.y), sp = sin(pose.y), cb = cos(pose.z), sb = sin(pose.z)
    const fwd: N = vec3(sy.mul(cp), sp, cy.mul(cp)).toVar()
    const x0: N = vec3(cy, 0, sy.negate())
    const u0: N = vec3(sy.negate().mul(sp), cp, cy.negate().mul(sp))
    const xb: N = x0.mul(cb).add(u0.mul(sb)).toVar()
    const ub: N = u0.mul(cb).sub(x0.mul(sb)).toVar()
    const { position: p, normal: n } = this.skin.nodes(pose.w)
    const local = xb.mul(p.x).add(ub.mul(p.y)).add(fwd.mul(p.z))
    mat.positionNode = at.xyz.add(local.mul(at.w))
    mat.normalNode = normalize(cameraViewMatrix.mul(vec4(xb.mul(n.x).add(ub.mul(n.y)).add(fwd.mul(n.z)), 0)).xyz.toVarying('vSharkNormal')).mul(faceDirection)

    // Fragment: countershading, the spot pattern, and the spots as the glow.
    const sv: N = surf.toVarying('vSharkSurf')
    // Spot seed, glow seed, hook flare, and young (from length: the young are under 9 m).
    const seeds: N = vec4(glow.x, glow.y, glow.z, smoothstep(10, 8, at.w)).toVarying('vSharkSeeds')
    const focus: N = vec3(attribute('sharkLook', 'vec2'), glow.w).toVarying('vSharkFocus')
    const activity: N = focus.z
    const along: N = sv.x, around: N = sv.y
    const top: N = cos(around.mul(Math.PI * 2)) // 1 on the back, -1 on the belly
    const finTop = smoothstep(0.5, 1.0, sv.z)
    const back = vec3(0.07, 0.12, 0.19), belly = vec3(0.74, 0.77, 0.8)
    const base: N = mix(belly, back, max(smoothstep(-0.35, 0.25, top), finTop))
    // Spots in rows between pale bars; finer on the head. Cells are as wide as they are tall on
    // the skin, and each spot sits wholly inside its cell, so no neighbour search is needed.
    const density: N = this.spotsU
    const headFine = mix(float(1.7), float(1), smoothstep(0.12, 0.3, along))
    const u = along.mul(44).mul(density).mul(headFine)
    const v = around.mul(26).mul(density).mul(headFine)
    const cell = floor(vec2(u, v))
    const h1 = fract(sin(dot(cell, vec2(127.1, 311.7)).add(seeds.x.mul(937.1))).mul(43758.5453))
    const h2 = fract(sin(dot(cell, vec2(269.5, 183.3)).add(seeds.x.mul(613.7))).mul(43758.5453))
    const h3 = fract(sin(dot(cell, vec2(419.2, 371.9)).add(seeds.x.mul(211.3))).mul(43758.5453))
    const centre = vec2(h1.mul(0.4).add(0.3), h2.mul(0.4).add(0.3))
    const radius = h3.mul(0.09).add(0.14)
    const d = length(fract(vec2(u, v)).sub(centre))
    const present = smoothstep(0.18, 0.3, h3) // a few cells hold no spot
    const spot: N = float(1).sub(smoothstep(radius.mul(0.7), radius, d)).mul(present)
    // A bar keeps its own phase around the back. Both ripples meet at
    // the dorsal seam. Start the gaps on the belly, where the bars fade.
    const stripe = along.mul(13).mul(density)
    const offset = fract(floor(stripe).mul(.618034).add(seeds.x))
    const phase = offset.mul(2 * Math.PI)
    const broad = sin(around.mul(4 * Math.PI).add(phase))
    const fine = sin(around.mul(10 * Math.PI).sub(phase.mul(2)))
    const barU = abs(fract(stripe).sub(.5).add(broad.mul(.057)).add(fine.mul(.021)))
    const gap = abs(fract(fract(around.add(.5)).mul(2.85).add(offset)).sub(.5))
    const band = float(1).sub(smoothstep(.03, .07, barU)).mul(smoothstep(.025, .075, gap))
    // Bars are the body's; fins (part 1 and 2) carry spots only.
    const bar: N = band.mul(smoothstep(.25, .32, along)).mul(float(1).sub(smoothstep(.82, .9, along))).mul(float(1).sub(finTop))
    const skin: N = smoothstep(-0.5, -0.1, top).mul(float(1).sub(finTop.mul(0.4)))
    // Fins carry fainter spots and no bars.
    const mark: N = max(spot.mul(mix(float(1), float(0.45), finTop)), bar.mul(0.55)).mul(skin)
    const crease = max(0, sv.w.negate())
    const coat = mix(mix(base, vec3(0.86, 0.9, 0.93), mark.mul(0.85)), vec3(.014, .019, .03), crease)
    // The same eye is drawn on the cheek at each distance. Only the
    // pupil travels. Fade the ring and glint as they fall below a pixel.
    const eyeUV: N = vec2(float(.057).sub(along).div(.0065), abs(around.sub(.5)).sub(.255).div(.025))
    const eyeRadius: N = length(eyeUV)
    const footprint: N = fwidth(eyeRadius).toVar()
    const eye: N = Fn(() => {
      const pigment = vec4(0).toVar()
      If(footprint.lessThan(3).and(eyeRadius.lessThan(1.45)), () => {
        const detail = float(1).sub(smoothstep(.14, .8, footprint))
        const pupil = eyeUV.sub(focus.xy)
        const iris = mix(vec3(.006, .009, .016), vec3(.082, .072, .048), smoothstep(.47, .64, length(pupil)))
        const rim = float(1).sub(smoothstep(.022, .084, abs(eyeRadius.sub(.89))))
        const dark = mix(iris, vec3(.028, .043, .055), smoothstep(.93, 1.15, eyeRadius))
        const gleam = float(1).sub(smoothstep(.048, .115, length(pupil.sub(vec2(.18, .24)))))
        const colour = mix(dark, vec3(.27, .325, .33), rim.mul(detail)).add(gleam.mul(detail).mul(.86))
        pigment.assign(vec4(colour, float(1).sub(smoothstep(1.03, 1.45, eyeRadius))))
      })
      return pigment
    })()
    mat.colorNode = mix(coat, eye.rgb, eye.a)
    mat.roughnessNode = mix(float(.42), float(.14), eye.a)
    // Glow: a calm rest, an occasional slow swell travelling nose to tail (each animal its own
    // rhythm, #188), a single ripple outward from a hook. Brighter at night.
    // The light lives: a slow breathing swell of its own (#188), a little brighter the busier the
    // animal (speed, turning, a breach climb), and when busy a ripple running nose to tail at a
    // pace that follows it. Never a flat constant.
    const swell: N = bioSwell(seeds.y, along.mul(0.8))
    const busyRipple = smoothstep(0.55, 1.0, sin(along.mul(9).sub(time.mul(activity.mul(2.2).add(1.1))).add(seeds.y.mul(6.283))).mul(0.5).add(0.5))
    // Its own breath, unlike the jellies' pulse: a slow nine to fourteen second rise and fall
    // that travels from the head to the tail, so the spot rows light in sequence.
    const breathRate = float(6.283185).div(seeds.y.mul(5).add(9))
    const breath = sin(time.mul(breathRate).sub(along.mul(2.4)).add(seeds.x.mul(6.283))).mul(0.5).add(0.5)
    const level = float(0.14).add(breath.mul(breath).mul(0.32)).add(activity.mul(0.1)).add(swell.mul(0.5)).add(busyRipple.mul(activity).mul(0.3))
    const ripple = seeds.z.mul(smoothstep(0.6, 1, sin(along.mul(18).sub(time.mul(2.2))).mul(0.5).add(0.5)))
    const youngSoft = mix(float(1), float(0.7), seeds.w)
    const dayDim = mix(float(0.18), float(1), nightVisNode)
    mat.emissiveNode = this.hueU.mul(mark).mul(float(1).sub(crease)).mul(float(1).sub(eye.a)).mul(level.add(ripple)).mul(this.glowU).mul(nightBloomNode).mul(dayDim).mul(youngSoft).mul(0.9)
    applyCurve(mat)
    return mat
  }

  /**
   * A grapple took hold of this adult (or let go). The shark answers with one slow ripple of
   * light from nose to tail and nothing else: no change of course, speed or stroke.
   */
  setHooked(family: number, member: number, on: boolean): void {
    const key = `${family}:${member}`
    if (on) this.hooked.set(key, this.clock.t)
    else this.hooked.delete(key)
  }

  private readonly anchorPose = newPose()

  /** A hook touched this collider at `at`: the adult it belongs to and the point in its own frame, or null. */
  catchAt(colliderHandle: number, at: THREE.Vector3): { key: number; local: [number, number, number] } | null {
    const ref = whaleSharkOf(colliderHandle)
    if (!ref || !ref.adult) return null
    const plan = this.lastPlan
    if (!plan.families[ref.family]?.members[ref.member]) return null
    const p = whaleSharkPose(plan, ref.family, ref.member, this.physicsTime(), this.anchorPose, this.curiousAt.get(ref.family) ?? null)
    const b = bodyPointOf(p, at.x, at.y, at.z, plan.size)
    return { key: sharkKey(ref.family, ref.member), local: [b.along, b.side, b.up] }
  }

  /** Where a hook point on shark `key` is now, and its velocity: the far end of a cord tied to it. */
  anchorAt(key: number, local: readonly [number, number, number], pos: THREE.Vector3, vel: THREE.Vector3): boolean {
    const plan = this.lastPlan
    const fi = Math.floor(key / 64), mi = key % 64
    if (!plan.families[fi]?.members[mi]) return false
    const t = this.physicsTime()
    if (!Number.isFinite(t)) return false
    const p = whaleSharkPose(plan, fi, mi, t, this.anchorPose, this.curiousAt.get(fi) ?? null)
    anchorOf(p, local[0], local[1], local[2], this.clock.rate, this.anchorOut)
    pos.set(this.anchorOut.x, this.anchorOut.y, this.anchorOut.z)
    vel.set(this.anchorOut.vx, this.anchorOut.vy, this.anchorOut.vz)
    return true
  }
  private readonly anchorOut = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }

  /**
   * Captures and the Lab: hold the sharks' clock at room time `t` (null to follow the room
   * again). Drawing only on this client; nothing is sent.
   */
  holdClock(t: number | null): void {
    this.held = t !== null && Number.isFinite(t) ? t : null
  }
  /** The clock the sharks are held at, or null. */
  held: number | null = null
  /**
   * Captures and the Lab: seconds added to the room clock on this client, to bring a planned
   * moment (a breach, a curious visit) near. The clock moves to it as it moves after a pause:
   * at once when not towed, smoothly when towed. Drawing only; nothing is sent.
   */
  clockShift = 0
  shiftClock(seconds: number): void {
    this.clockShift = Number.isFinite(seconds) ? seconds : 0
  }
  /** The plan being drawn. */
  currentPlan(): WhaleSharkPlan {
    return this.lastPlan
  }
  /** All members, even beyond the draw distance. Keep curious visits on the same course as the mesh. */
  mapPositions(fi: number) {
    return familyPositions(this.lastPlan, fi, this.clock.t, this.curiousAt.get(fi) ?? null)
  }
  /** Live physics pose, including the room's curious visit target. */
  encounterPose(fi: number, mi: number, out: WhaleSharkPose): WhaleSharkPose | null {
    if (!this.lastPlan.families[fi]?.members[mi]) return null
    return whaleSharkPose(this.lastPlan, fi, mi, this.physicsTime(), out, this.curiousAt.get(fi) ?? null)
  }

  /** One extra collider interest for the host's active creature encounter. */
  encounterInterest: { key: number; position: { x: number; y: number; z: number } } | null = null

  /** A copy of member `mi` of family `fi`'s pose at room time `t`, for captures and checks. */
  poseAt(fi: number, mi: number, t: number): WhaleSharkPose {
    return { ...whaleSharkPose(this.lastPlan, fi, mi, t, newPose(), null) }
  }

  /**
   * The Lab and captures: draw the given animals at the near level of detail, as given, with
   * the glow of planet `look`'s sea. Nothing else is drawn until `update` is called again.
   */
  stage(animals: readonly { x: number; y: number; z: number; length: number; yaw: number; tail: number; speed?: number; activity?: number; spotSeed: number; glowSeed: number }[], look = 3): void {
    const hue = seaTint(look)
    this.hueU.value.set(hue[0], hue[1], hue[2])
    animals.forEach((a, k) => {
      this.rig.pose(a.tail, a.speed ?? .5, 1, 0, 0, 0, 0)
      this.write(0, k, k, 'stage:' + k, a.x, a.y, a.z, a.length, a.yaw, 0, 0,
        a.spotSeed, a.glowSeed, 0, a.activity ?? .2)
    })
    this.upload([animals.length, 0, 0])
    this.bubbles.geometry.instanceCount = 0
  }

  /** Each batch has its own instance index k. The palette row is unique
   * across batches, and the stable ID stays with the shark across a sort. */
  private write(level: number, k: number, row: number, id: number | string,
    x: number, y: number, z: number, length: number, yaw: number, pitch: number, bank: number,
    spots: number, glow: number, flare: number, activity: number, visitor?: THREE.Vector3): void {
    const { at, movement } = this.buf[level]
    at.setXYZW(k, x, y, z, length)
    const v = movement.array, i = k * movement.stride
    v[i] = yaw; v[i + 1] = pitch; v[i + 2] = bank; v[i + 3] = row
    v[i + 4] = unit01(spots); v[i + 5] = unit01(glow); v[i + 6] = flare; v[i + 7] = activity
    // Also supply the shader's body frame to the laboratory bone overlay.
    this.frame.makeRotationFromEuler(this.angles.set(-pitch, yaw, bank))
    // Resolve the visitor against the head, along the forward and up
    // axes of this banked animal. Write once with the pose so pause
    // also freezes the gaze as a spectator moves the camera.
    v[i + 8] = v[i + 9] = 0
    if (visitor) {
      const dx = visitor.x - x, dy = visitor.y - y, dz = visitor.z - z
      const e = this.frame.elements
      const forward = dx * e[8] + dy * e[9] + dz * e[10] - .443 * length
      const up = dx * e[4] + dy * e[5] + dz * e[6]
      const distance = Math.hypot(dx, dy, dz)
      const attention = .29 * Math.max(0, 1 - distance / GAZE_REACH)
      const scale = attention / Math.max(1, Math.hypot(forward, up, .12 * length))
      v[i + 8] = forward * scale
      v[i + 9] = up * scale
    }
    this.frame.scale(this.size.setScalar(length)).setPosition(x, y, z)
    this.skin.write(row, id, this.frame)
  }

  private upload(counts: number[]): void {
    this.skin.upload()
    for (let l = 0; l < this.lods.length; l++) {
      const n = counts[l]
      this.lods[l].geometry.instanceCount = n
      if (!n) continue
      const { at, movement } = this.buf[l]
      at.clearUpdateRanges()
      at.addUpdateRange(0, n * at.itemSize)
      at.needsUpdate = true
      movement.clearUpdateRanges()
      movement.addUpdateRange(0, n * movement.stride)
      movement.needsUpdate = true
    }
  }

  /** The room time physics is at: what the cord's shark anchor is evaluated at. */
  physicsTime(): number {
    return Number.isFinite(this.bodyT) ? this.bodyT : this.clock.t
  }

  /** Each frame: clock, levels of detail, gaze, curious visits, bubbles, breach splashes. */
  update(dt: number): void {
    if ((this.hooks.game as { isPaused?: boolean })?.isPaused) return
    const plan = this.hooks.plan()
    if (whaleSharkBuild.value !== this.build) this.rebuildShape(whaleSharkBuild.value)
    if (plan !== this.lastPlan) {
      this.lastPlan = plan
      this.curiousAt.clear()
      this.splashed.clear()
    }
    this.glowU.value = whaleSharkGlow.value
    this.spotsU.value = whaleSharkSpots.value
    const pick = Math.max(0, Math.min(2, Math.round(whaleSharkHue.value)))
    const hue = pick === 2 ? seaTint(this.hooks.look?.() ?? 3) : GLOW_HUES[pick]
    this.hueU.value.set(hue[0], hue[1], hue[2])
    let t = this.clock.step(dt, this.hooks.roomTime() + this.clockShift, this.hooks.towed())
    if (this.held !== null) { this.clock.t = this.held; this.clock.rate = 1; t = this.held }
    // Drawing follows the camera (photo mode, a spectator, a film), bodies follow the vehicle.
    const eye = this.hooks.view ? this.hooks.view(this.eyeAt) : this.hooks.eye(this.eyeAt)
    const families = Math.min(plan.families.length, Math.round(whaleSharkDrawn.value))
    for (const m of this.lods) m.geometry.instanceCount = 0
    this.bubbles.geometry.instanceCount = 0
    if (!families || !Number.isFinite(t) || !Number.isFinite(eye.x + eye.y + eye.z)) return
    const near = whaleSharkNear.value, mid = whaleSharkMid.value, far = whaleSharkFar.value
    // Nearest families first.
    const order = plan.families.map((fam, fi) => {
      whaleSharkPose(plan, fi, 0, t, this.pose, null)
      const dx = wrapDelta(eye.x, this.pose.x, plan.size), dz = wrapDelta(eye.z, this.pose.z, plan.size)
      return { fi, d: Math.hypot(dx, dz), fam }
    }).sort((p, q) => p.d - q.d || p.fi - q.fi).slice(0, families)
    const counts = [0, 0, 0]
    const people = this.hooks.people()
    const visible = this.visible
    visible.length = 0
    for (const { fi } of order) {
      const interest = this.curiousFor(plan, fi, t, dt, people)
      const fam = plan.families[fi]
      const start = visible.length
      const tau = cycleTime(plan, fam, t)
      const leg = fam.legs.find(l => l.mood === 'gathering' && tau >= l.start && tau < l.start + l.duration)
      const feeding = leg ? THREE.MathUtils.smoothstep(Math.min(tau - leg.start, leg.start + leg.duration - tau), 0, 3) : 0
      for (let mi = 0; mi < fam.members.length; mi++) {
        const entry = this.pool[visible.length]
        const p = whaleSharkPose(plan, fi, mi, t, entry.pose, interest)
        const dx = wrapDelta(eye.x, p.x, plan.size), dy = p.y - eye.y, dz = wrapDelta(eye.z, p.z, plan.size)
        const dist = Math.hypot(dx, dy, dz)
        if (dist > far) continue
        entry.fi = fi
        entry.mi = mi
        entry.dist = dist
        entry.feed = p.mood === 'gathering' ? feeding : 0
        visible.push(entry)
        this.breachSplash(plan, fi, mi, p, t)
      }
      // One look ahead per visible family, without advancing its clock.
      // Tip the breast fins into the next bend before the body banks.
      if (visible.length > start) {
        const next = familyPositions(plan, fi, t + 2, interest)
        for (let i = start; i < visible.length; i++) {
          const entry = visible[i], p = entry.pose, q = next[entry.mi]
          const dx = wrapDelta(p.x, q.x, plan.size), dz = wrapDelta(p.z, q.z, plan.size)
          const across = dx * Math.cos(p.yaw) - dz * Math.sin(p.yaw)
          entry.ahead = THREE.MathUtils.clamp(3 * across / Math.max(3, Math.hypot(dx, dz)), -1, 1)
        }
      }
      this.bubbleRings(plan, fi, t, eye)
    }
    // The closest members can belong to different families.
    visible.sort((a, b) => a.dist - b.dist || a.fi - b.fi || a.mi - b.mi)
    for (let row = 0; row < visible.length; row++) {
      const { fi, mi, pose: p, dist, ahead, feed } = visible[row]
      const m = plan.families[fi].members[mi]
      const level = dist < near && row < NEAREST ? 0 : dist < Math.max(mid, near) ? 1 : 2
      const dx = wrapDelta(eye.x, p.x, plan.size), dz = wrapDelta(eye.z, p.z, plan.size)
      const side = Math.cos(p.yaw) * dx - Math.sin(p.yaw) * dz
      const gaze = THREE.MathUtils.clamp(-side / Math.max(4, dist), -1, 1) * Math.max(0, 1 - dist / GAZE_REACH)
      const speed = p.speed / Math.max(1, plan.cruise)
      this.rig.pose(p.tail, Math.min(1, speed), m.stroke, THREE.MathUtils.clamp(p.turn, -1, 1), ahead, gaze, feed)
      const since = t - (this.hooked.get(`${fi}:${mi}`) ?? -Infinity)
      const flare = since >= 0 && since < 5 ? Math.sin(Math.PI * since / 5) : 0
      const activity = Math.min(1.5, .35 * Math.min(2, speed) + 1.2 * Math.min(1, Math.abs(p.turn)) + Math.min(1, Math.abs(p.vy) / 6) + flare)
      this.write(level, counts[level]++, row, sharkKey(fi, mi), eye.x + dx, p.y, eye.z + dz, m.length,
        p.yaw, p.pitch, p.bank, m.spotSeed, m.glowSeed, flare, activity, eye)
    }
    this.upload(counts)
  }

  /**
   * Physics step: kinematic bodies for the sharks nearest this player, at the pose for the
   * coming step. Called before the world steps.
   */
  fixedUpdate(dt: number): void {
    if ((this.hooks.game as { isPaused?: boolean })?.isPaused) return
    const bodies = this.bodies
    if (!bodies) return
    const plan = this.lastPlan
    bodies.begin()
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0
    // Advance physics time by the step at the draw clock's rate; resync if it has drifted.
    if (!Number.isFinite(this.bodyT) || Math.abs(this.bodyT - this.clock.t) > 0.5) this.bodyT = this.clock.t
    else this.bodyT += safeDt * this.clock.rate
    // Bodies go where the shark will be at the end of this step.
    const t = this.bodyT + safeDt * this.clock.rate
    if (plan.families.length && Number.isFinite(t)) {
      const eye = this.hooks.eye(this.eyeAt)
      if (!Number.isFinite(eye.x + eye.y + eye.z)) { bodies.end(); return }
      this.drawn.length = 0
      for (let fi = 0; fi < plan.families.length; fi++) {
        const fam = plan.families[fi]
        for (let mi = 0; mi < fam.members.length; mi++) {
          const p = whaleSharkPose(plan, fi, mi, t, this.pose, this.curiousAt.get(fi) ?? null)
          const d = Math.hypot(wrapDelta(eye.x, p.x, plan.size), p.y - eye.y, wrapDelta(eye.z, p.z, plan.size))
          const interest = this.encounterInterest
          const forBot = interest?.key === sharkKey(fi, mi) && Math.hypot(
            wrapDelta(interest.position.x, p.x, plan.size), p.y - interest.position.y,
            wrapDelta(interest.position.z, p.z, plan.size),
          ) < 40
          if (forBot || d < BODY_REACH) this.drawn.push({ fi, mi, dist: forBot ? -1 : d })
        }
      }
      this.drawn.sort((p, q) => p.dist - q.dist || p.fi - q.fi || p.mi - q.mi)
      for (const { fi, mi, dist } of this.drawn) {
        const m = plan.families[fi].members[mi]
        const p = whaleSharkPose(plan, fi, mi, t, this.pose, this.curiousAt.get(fi) ?? null)
        // Bodies live at the eye's image of the shark, as the drawing does.
        const image = dist === -1 ? this.encounterInterest?.position ?? eye : eye
        const dx = wrapDelta(image.x, p.x, plan.size), dz = wrapDelta(image.z, p.z, plan.size)
        p.x = image.x + dx; p.z = image.z + dz
        if (!bodies.place({ family: fi, member: mi, adult: m.adult, length: m.length }, p)) break
      }
    }
    bodies.end()
  }

  /** Swap every level's shape for another build. Geometry only: the material and its pipeline stay. */
  private rebuildShape(build: number): void {
    this.build = build
    for (let l = 0; l < this.lods.length; l++) {
      const g = this.lods[l].geometry
      const base = buildSharkGeometry(l, build)
      bindShape(g, base)
    }
  }

  /**
   * The point a family's curious adult visits, if one is visiting now: its chosen player
   * (`curiousPick`, alike in every client) while that player is in the water near the family.
   * Smoothed per client so a remote player's interpolated position never jerks the visit.
   */
  private curiousFor(plan: WhaleSharkPlan, fi: number, t: number, dt: number, people: readonly { id: number; x: number; y: number; z: number }[]): WhaleSharkInterest | null {
    const visit = activeCurious(plan, fi, t)
    if (!visit || !people.length) { this.curiousAt.delete(fi); return null }
    const id = curiousPick(plan, fi, t, people.map(p => p.id))
    const who = people.find(p => p.id === id)
    if (!who || !Number.isFinite(who.x + who.y + who.z)) { this.curiousAt.delete(fi); return null }
    whaleSharkPose(plan, fi, visit.member, t, this.pose, null)
    const dx = wrapDelta(this.pose.x, who.x, plan.size), dz = wrapDelta(this.pose.z, who.z, plan.size)
    if (Math.hypot(dx, dz) > CURIOUS_SEEK || who.y > plan.sea + 2) { this.curiousAt.delete(fi); return null }
    const tx = this.pose.x + dx, tz = this.pose.z + dz
    // Only over open, deep water: a player wading in the shallows or on a beach is watched from
    // where the shark is, never followed in. The visit point holds where the water last allowed.
    if (!safeAt(plan, tx, tz)) {
      const held = this.curiousAt.get(fi)
      return held ? Object.assign(this.interest, held) : null
    }
    const cur = this.curiousAt.get(fi)
    if (!cur) {
      const c = { x: tx, y: who.y, z: tz }
      this.curiousAt.set(fi, c)
      return Object.assign(this.interest, c)
    }
    // Follow at most 3 m/s.
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.25, dt) : 0
    const ex = wrapDelta(cur.x, tx, plan.size), ey = who.y - cur.y, ez = wrapDelta(cur.z, tz, plan.size)
    const e = Math.hypot(ex, ey, ez)
    const stepLen = Math.min(e, 3 * safeDt)
    if (e > 1e-6) { cur.x += ex / e * stepLen; cur.y += ey / e * stepLen; cur.z += ez / e * stepLen }
    return Object.assign(this.interest, cur)
  }

  /**
   * Splash a breach where it leaves the water and where it falls back: the generic big-body
   * entry (crown, sheet, mist and rings) for the shark's own mass and beam. A vehicle carried
   * up on its cord splashes by the vehicle spray, as any vehicle crossing the surface does.
   */
  private breachSplash(plan: WhaleSharkPlan, fi: number, mi: number, p: WhaleSharkPose, t: number): void {
    if (p.mood !== 'breach') return
    const key = `${fi}:${mi}:${Math.floor((t + plan.families[fi].phase) / plan.cycle)}`
    const done = this.splashed.get(key) ?? 0
    const m = plan.families[fi].members[mi]
    const noseY = p.y + Math.sin(p.pitch) * m.length * 0.5
    const tailY = p.y - Math.sin(p.pitch) * m.length * 0.5
    // Spray mass against the reference buggy's, growing with the cube of length; the spray caps it.
    const mass = SPRAY_MASS * (m.length / 14) ** 3
    const beam = 0.125 * m.length
    if ((done === 0 && noseY > plan.sea && p.vy > 0) || (done === 1 && tailY > plan.sea + 0.5 && p.vy > 0)) {
      // Out: as the nose breaks the surface, and again as the tail clears it.
      this.splashed.set(key, done + 1)
      bodySplash(this.hooks.game, this.splashAt.set(p.x, plan.sea, p.z), this.splashVel.set(p.vx, p.vy, p.vz), beam, mass)
    } else if (done === 2 && p.y < plan.sea + 0.1 * m.length && p.vy < 0) {
      this.splashed.set(key, 3)
      bodySplash(this.hooks.game, this.splashAt.set(p.x, plan.sea, p.z), this.splashVel.set(p.vx, p.vy, p.vz), beam * 1.4, mass)
    }
  }
  private readonly splashAt = new THREE.Vector3()
  private readonly splashVel = new THREE.Vector3()

  /**
   * Bubble rings: an adult in a pod blows a ring now and then that rises and widens. Each ring
   * is a function of the room clock and the pose at the moment it was blown.
   */
  private bubbleRings(plan: WhaleSharkPlan, fi: number, t: number, eye: THREE.Vector3): void {
    const share = whaleSharkBubbles.value
    if (share <= 0) return
    const fam = plan.families[fi]
    const PERIOD = 24, LIFE = 9
    const g = this.bubbles.geometry
    let n = g.instanceCount
    const pose = newPose()
    for (let mi = 0; mi < fam.members.length; mi++) {
      const m = fam.members[mi]
      if (!m.adult) continue
      const phase = (m.sway * PERIOD) % PERIOD
      const k = Math.floor((t - phase) / PERIOD)
      const blown = k * PERIOD + phase
      const age = t - blown
      if (age < 0 || age > LIFE) continue
      // Thin rings: at a share below 1 only some adults blow.
      if (unit01(m.glowSeed ^ k) > share) continue
      whaleSharkPose(plan, fi, mi, blown, pose, null)
      if (pose.mood !== 'pod') continue
      if (n + BUBBLES_PER_RING > RING_CAPACITY * BUBBLES_PER_RING) break
      const r = 0.6 + 0.4 * age
      const rise = Math.min(plan.sea - 0.3, pose.y + 0.9 * age)
      const dx = wrapDelta(eye.x, pose.x, plan.size), dz = wrapDelta(eye.z, pose.z, plan.size)
      for (let b = 0; b < BUBBLES_PER_RING; b++) {
        const a = (b / BUBBLES_PER_RING) * Math.PI * 2
        const wob = 0.25 * Math.sin(a * 3 + age * 2.1)
        this.bubbleBuf.set([eye.x + dx + Math.cos(a) * (r + wob), rise + 0.2 * Math.sin(a * 5 + age), eye.z + dz + Math.sin(a) * (r + wob), 0.08 + 0.05 * ((b * 7) % 3) * (1 - age / LIFE)], n * 4)
        n++
      }
    }
    g.instanceCount = n
    const attr = g.getAttribute('bubbleAt') as THREE.InstancedBufferAttribute
    attr.clearUpdateRanges()
    attr.addUpdateRange(0, n * 4)
    attr.needsUpdate = true
  }

  dispose(): void {
    unregisterAcrossWater(this.bubbles)
    for (const mesh of this.meshes) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
    }
    this.lods[0]?.material.dispose()
    ;(this.bubbles.material as THREE.Material).dispose()
    this.skin.dispose()
    this.bodies?.dispose()
  }
}

const unit01 = (h: number): number => ((h >>> 0) % 100003) / 100003

function bindShape(g: THREE.InstancedBufferGeometry, base: THREE.BufferGeometry) {
  for (const name of ['position', 'normal', 'sharkSurf', 'skinIndex', 'skinWeight']) {
    g.setAttribute(name, base.getAttribute(name))
  }
  g.setIndex(base.getIndex())
}

function batch(
  base: THREE.BufferGeometry,
  b: Instances,
  material: THREE.MeshStandardNodeMaterial, name: string,
): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial> {
  const g = new THREE.InstancedBufferGeometry()
  bindShape(g, base)
  g.setAttribute('sharkAt', b.at)
  g.setAttribute('sharkPose', new THREE.InterleavedBufferAttribute(b.movement, 4, 0))
  g.setAttribute('sharkGlow', new THREE.InterleavedBufferAttribute(b.movement, 4, 4))
  g.setAttribute('sharkLook', new THREE.InterleavedBufferAttribute(b.movement, 2, 8))
  g.instanceCount = 0
  const mesh = new THREE.Mesh(g, material)
  mesh.name = name
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.matrixAutoUpdate = false
  return mesh
}

/** Soft pale bubbles: one transparent instanced draw of small spheres, lit by their rim. */
function bubbleBatch(buf: Float32Array): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial> {
  const base = new THREE.IcosahedronGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', base.getAttribute('position'))
  g.setAttribute('normal', base.getAttribute('normal'))
  if (base.getIndex()) g.setIndex(base.getIndex())
  g.setAttribute('bubbleAt', new THREE.InstancedBufferAttribute(buf, 4).setUsage(THREE.StreamDrawUsage))
  g.instanceCount = 0
  const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
  mat.name = 'whale-shark-bubbles'
  const at: N = attribute('bubbleAt', 'vec4')
  mat.positionNode = vec3(at.x, at.y, at.z).add(positionLocal.mul(at.w))
  const nv: N = normalize(cameraViewMatrix.mul(vec4(attribute('normal', 'vec3'), 0)).xyz)
  const rim: N = float(1).sub(abs(nv.z))
  mat.colorNode = vec3(0.82, 0.93, 1.0)
  mat.opacityNode = rim.mul(rim).mul(0.55).add(0.06)
  applyCurve(mat)
  const mesh = new THREE.Mesh(g, mat)
  mesh.name = 'whale-shark-bubbles'
  mesh.renderOrder = BUBBLE_RENDER_ORDER
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.receiveShadow = false
  mesh.matrixAutoUpdate = false
  return mesh
}

/** Key of a shark on the wire and in a cord: family and member in one small integer. */
export const sharkKey = (family: number, member: number): number => family * 64 + member
