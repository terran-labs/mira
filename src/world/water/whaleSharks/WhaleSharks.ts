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
 * The itinerary comes from the world's plan and room clock. Live poses
 * make room for traffic before placing the skin, colliders and tow point.
 * Shots have no effect. The gaze toward the nearest player is drawn only.
 *
 * Cost (docs/PERFORMANCE-STANDARDS.md): one opaque instanced draw per level of detail (three),
 * plus one transparent draw for bubbles, registered on the water's draw order. Nothing casts a
 * shadow. Materials are built once, at construction, during entry. Frame cost not yet measured.
 */
import * as THREE from 'three/webgpu'
import {
  abs, attribute, cameraViewMatrix, cos, dot, float, floor, fract, fwidth, length, max, mix, normalize, positionLocal,
  sin, smoothstep, step, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import {
  whaleSharkBubbles, whaleSharkBuild, whaleSharkDrawn, whaleSharkFar, whaleSharkGlow, whaleSharkHue,
  whaleSharkMid, whaleSharkNear, whaleSharkSpots,
} from '../../../../shared/whaleSharkParams'
import { wrapDelta } from '../../../../shared/wrap'
import type { Game } from '../../../core/Game'
import type { RAPIER } from '../../../core/physics'
import { applyCurve } from '../../curve'
import type { WorldPerson } from '../../people'
import { paletteFor } from '../../terrain/palettes'
import { bioSwell, nightBloomNode, nightVisNode } from '../../terrain/bioGlow'
import { registerAcrossWater, unregisterAcrossWater } from '../acrossSurface'
import { bodyFoam, bodySplash } from '../splash'
import { WhaleSharkBodies, whaleSharkOf } from './bodies'
import { WhaleSharkInteraction, type WhaleSharkFlex, type WhaleSharkInteractionEvent, type WhaleSharkInteractionSnapshot } from './interaction'
import { emptyPlan, safeAt, type WhaleSharkPlan } from './plan'
import {
  WhaleSharkClock, activeCurious, anchorOf, bodyPointOf, curiousPick, newPose, whaleSharkPose,
  type WhaleSharkInterest, type WhaleSharkPose,
} from './pose'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { InstanceSkin } from '../../creatures/instanceSkin'
import { atVent, sharkRig } from './rig'
import { SharkTraffic } from './traffic'
import { SHARK_LODS, sharkSteps } from './shape'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Spray mass of a 14 m shark, in the spray's own units (a buggy is 30): the spray caps what it throws. */
const SPRAY_MASS = 400
/** Most sharks drawn in any one level of detail. */
const CAPACITY = 64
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
  /** The actual gliding surface. A standalone school uses the planned level. */
  sea?(): number
  /** Room clock, seconds (`waterTime()`). */
  roomTime(): number
  /** This player's vehicle position: physics bodies are placed for the sharks near it. */
  eye(out: THREE.Vector3): THREE.Vector3
  /** The camera position: levels of detail, culling, gaze and bubbles are measured from it. Defaults to `eye`. */
  view?(out: THREE.Vector3): THREE.Vector3
  /** People in the room with their positions, own player included; ids are room ids. */
  people(): readonly { id: number; x: number; y: number; z: number }[]
  /** All hulls in the room, including bots. The laboratory has none. */
  vehicles?(): readonly WorldPerson[]
  selfId?(): number
  /** True while this player is towed by a shark: the draw clock then never jumps. */
  towed(): boolean
  /** The game, for splashes. */
  game: object
  /** The planet's look (`terrain.look`), for the sea-tinted glow. */
  look?(): number
  /** True while a `?meet=` link's first-look camera hold is active so sharks stay on their planned route until the player takes over (#1259). */
  quiet?(): boolean
}

interface Drawn {
  fi: number
  mi: number
  dist: number
  time: number
  pose: WhaleSharkPose
  flex: WhaleSharkFlex
}

export class WhaleSharks {
  readonly meshes: THREE.Mesh[] = []
  readonly bubbles: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>
  readonly clock = new WhaleSharkClock()
  private readonly lods: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardNodeMaterial>[] = []
  private readonly buf: ReturnType<typeof instanceData>[] = []
  private readonly rig = sharkRig()
  readonly skin = new InstanceSkin(this.rig.root, this.rig.bones, PALETTE_ROWS)
  private readonly shapes: THREE.BufferGeometry[][] = []
  readonly shapeJob = new LateJob(this.prepareShapes())
  private readonly bubbleBuf: Float32Array
  private readonly bodies: WhaleSharkBodies | null
  private readonly pose = newPose()
  private readonly eyeAt = new THREE.Vector3()
  private readonly playerAt = new THREE.Vector3()
  private posedPlan?: WhaleSharkPlan
  private school: Drawn[][] = []
  private positions: WhaleSharkPose[][] = []
  private readonly traffic?: SharkTraffic
  readonly interaction: WhaleSharkInteraction
  private readonly pendingEvents: WhaleSharkInteractionEvent[] = []
  private breachFoamClock = 0
  private readonly drawn: Drawn[] = []
  private readonly interest: WhaleSharkInterest = { x: 0, y: 0, z: 0 }
  /** Smoothed point each family's curious visit is heading for, per client (null when no visit). */
  private readonly curiousAt = new Map<number, { x: number; y: number; z: number }>()
  /** Breach crossings already splashed: event key to crossing count. */
  private readonly splashed = new Map<string, number>()
  private readonly glowU = uniform(1)
  private readonly spotsU = uniform(1)
  private readonly hueU = uniform(new THREE.Vector3(...GLOW_HUES[0]))
  private build = -1
  /** Physics time: the draw clock advanced in fixed steps, so a body's next place is always ahead of its last. */
  private bodyT = Number.NaN
  /** Hooked adults and when the hook took, for the single glow ripple that acknowledges it. */
  private readonly hooked = new Map<string, number>()
  private lastPlan: WhaleSharkPlan = emptyPlan({ seed: 0, size: 2048, sea: 0 })
  private disposed = false

  constructor(private readonly scene: THREE.Scene, private readonly hooks: WhaleSharkHooks, world: RAPIER.World | null, covered = false) {
    if (hooks.vehicles) this.traffic = new SharkTraffic(hooks.vehicles, hooks.selfId)
    this.interaction = new WhaleSharkInteraction(this.traffic)
    const material = this.material()
    for (let l = 0; l < SHARK_LODS.length; l++) {
      const data = instanceData()
      this.buf.push(data)
      const mesh = batch(data, material, `whale-sharks-lod${l}`)
      this.lods.push(mesh)
      this.meshes.push(mesh)
      scene.add(mesh)
    }
    if (!covered) this.shapeJob.now()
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
    const pose: N = attribute('sharkPose', 'vec4') // yaw, pitch, bank, palette row
    const glow: N = attribute('sharkGlow', 'vec4') // spot seed, glow seed, hook flare, activity
    const surf: N = attribute('sharkSurf', 'vec4')
    const skin = this.skin.nodes(pose.w)
    // Body frame, the same as pose.ts anchorOf and bodies.ts rotationOf.
    const cy = cos(pose.x), sy = sin(pose.x), cp = cos(pose.y), sp = sin(pose.y), cb = cos(pose.z), sb = sin(pose.z)
    const fwd: N = vec3(sy.mul(cp), sp, cy.mul(cp)).toVar()
    const x0: N = vec3(cy, 0, sy.negate())
    const u0: N = vec3(sy.negate().mul(sp), cp, cy.negate().mul(sp))
    const xb: N = x0.mul(cb).add(u0.mul(sb)).toVar()
    const ub: N = u0.mul(cb).sub(x0.mul(sb)).toVar()
    const local: N = skin.position
    mat.positionNode = at.xyz.add(xb.mul(local.x).add(ub.mul(local.y)).add(fwd.mul(local.z)).mul(at.w))
    const n: N = skin.normal
    mat.normalNode = normalize(cameraViewMatrix.mul(vec4(xb.mul(n.x).add(ub.mul(n.y)).add(fwd.mul(n.z)), 0)).xyz.toVarying('vSharkNormal'))

    // Signed turns put the wrap under the belly. Carry the absolute
    // latitude separately so a triangle across that seam stays pale.
    const sv: N = surf.toVarying('vSharkSurf')
    const seeds: N = vec4(glow.xyz, float(1).sub(smoothstep(8, 10, at.w))).toVarying('vSharkSeeds')
    const activity: N = glow.w.toVarying('vSharkActivity')
    const inviteGlow: N = attribute('sharkInvite', 'float').toVarying('vSharkInvite')
    const along: N = sv.x, lat = abs(surf.y)
    const fin = smoothstep(0, .55, sv.z)
    const shoulder = smoothstep(.214, .255, surf.x).mul(float(1).sub(smoothstep(.316, .37, surf.x)))
      .mul(smoothstep(.20, .31, lat)).mul(float(1).sub(smoothstep(.316, .385, lat)))
    const dark = max(shoulder, max(smoothstep(.825, .963, surf.x), smoothstep(0, .8, surf.z)))
    const top = mix(cos(surf.y.mul(2 * Math.PI)), .75, dark)
    const tail = attribute('position', 'vec3').y.mul(1.25).add(.195)
    const turn = mix(surf.y, tail, step(.91, surf.x))
    const uv: N = vec3(turn, lat, top).toVarying('vSharkUV')
    const around: N = uv.x
    const back = vec3(.07, .12, .19), belly = vec3(.74, .77, .8).mul(smoothstep(-1, -.32, uv.z).mul(.19).add(.81))
    const base = mix(belly, back, max(smoothstep(-.35, .25, uv.z), fin))

    // Integrate the spot frequency instead of multiplying length by a
    // varying scale. The old product reversed direction above the gills.
    const density: N = this.spotsU
    const q = along.sub(.12).div(.18).clamp()
    const integral = q.mul(q).mul(q).mul(float(1).sub(q.mul(.5))).sub(q).add(.5).mul(.18)
    const u = along.sub(max(0, float(.12).sub(along)).add(integral).mul(.7)).mul(44).mul(density)
    const v = around.mul(30).mul(density)
    const cell = floor(vec2(u, v))
    const h1 = fract(sin(dot(cell, vec2(127.1, 311.7)).add(seeds.x.mul(937.1))).mul(43758.5453))
    const h2 = fract(sin(dot(cell, vec2(269.5, 183.3)).add(seeds.x.mul(613.7))).mul(43758.5453))
    const h3 = fract(sin(dot(cell, vec2(419.2, 371.9)).add(seeds.x.mul(211.3))).mul(43758.5453))
    const centre = vec2(h1.mul(.4).add(.3), h2.mul(.4).add(.3))
    const radius = h3.mul(.09).add(.14).mul(smoothstep(.12, .30, along).mul(.32).add(.68))
    const d = length(fract(vec2(u, v)).sub(centre))
    const width = fwidth(u).add(fwidth(v)).mul(.24).clamp(.02, .4)
    const spot = float(1).sub(smoothstep(radius.sub(width), radius.add(width), d))
      .mul(smoothstep(.18, .3, h3)).mul(smoothstep(-.33, 0, sv.w))
      .mul(float(1).sub(smoothstep(.848, .89, along)).add(smoothstep(.928, .963, along)))
    const stripe = along.mul(13).mul(density)
    const offset = fract(floor(stripe).mul(.618034).add(seeds.x))
    const wave = offset.mul(2 * Math.PI)
    const barU = abs(fract(stripe).sub(.5).add(sin(around.mul(4 * Math.PI).add(wave)).mul(.057))
      .add(sin(around.mul(10 * Math.PI).sub(wave.mul(2))).mul(.021)))
    const gap = abs(fract(around.mul(2.85).add(offset)).sub(.5))
    const bar = float(1).sub(smoothstep(.03, .07, barU)).mul(smoothstep(.025, .075, gap))
      .mul(smoothstep(.25, .32, along)).mul(float(1).sub(smoothstep(.82, .9, along))).mul(float(1).sub(fin))
    const body = max(smoothstep(-.5, -.1, uv.z), fin).mul(float(1).sub(fin.mul(.4)))
    const mark = max(spot.mul(float(1).sub(fin.mul(.55))), bar.mul(.55)).mul(body).mul(smoothstep(.003, .021, along))

    // Three pale crests, a little darker underneath. Fade the relief
    // as a ridge falls below a pixel. No extra geometry or sampler.
    const ridge = sin(uv.y.mul(2 * Math.PI / .07))
      .mul(smoothstep(.045, .067, uv.y)).mul(float(1).sub(smoothstep(.216, .25, uv.y)))
      .mul(smoothstep(.15, .26, along)).mul(float(1).sub(smoothstep(.74, .88, along)))
      .mul(float(1).sub(smoothstep(.012, .046, fwidth(uv.y)))).mul(float(1).sub(fin))
    const coat = mix(base.mul(ridge.mul(.085).add(1)), vec3(.86, .9, .93), mark.mul(.85))
    const face = mix(coat, vec3(.008, .012, .018), sv.w.negate().clamp())
    const eye = vec2(float(.045).sub(along).div(.0094), float(.245).sub(uv.y).div(.022))
    const radiusEye = length(eye)
    const iris = mix(vec3(.004, .007, .011), vec3(.068, .057, .037), smoothstep(.47, .64, radiusEye))
    const rim = float(1).sub(smoothstep(.022, .084, abs(radiusEye.sub(.89))))
    const glint = float(1).sub(smoothstep(.048, .115, length(eye.sub(vec2(.18, .24)))))
    const detail = float(1).sub(smoothstep(.14, .8, fwidth(radiusEye)))
    const visible = float(1).sub(smoothstep(1.03, 1.45, radiusEye)).mul(step(-.01, sv.w))
    const pupil = mix(iris, vec3(.24, .286, .29), rim.mul(detail)).add(glint.mul(detail).mul(.86))
    mat.colorNode = mix(face, pupil, visible)
    mat.roughnessNode = float(.42).add(smoothstep(.55, 1, sv.w.negate()).mul(.5)).sub(visible.mul(.20))
    // Activity changes the strength of the ripple, never its phase.
    const swell: N = bioSwell(seeds.y, along.mul(.8))
    const busyRipple = smoothstep(.55, 1, sin(along.mul(9).sub(time.mul(2.2)).add(seeds.y.mul(6.283))).mul(.5).add(.5))
    // Its own breath, unlike the jellies' pulse: a slow nine to fourteen second rise and fall
    // that travels from the head to the tail, so the spot rows light in sequence.
    const breathRate = float(6.283185).div(seeds.y.mul(5).add(9))
    const breath = sin(time.mul(breathRate).sub(along.mul(2.4)).add(seeds.x.mul(6.283))).mul(0.5).add(0.5)
    const level = float(0.14).add(breath.mul(breath).mul(0.32)).add(activity.mul(0.1)).add(swell.mul(0.5)).add(busyRipple.mul(activity).mul(0.3))
    const ripple = seeds.z.mul(smoothstep(0.6, 1, sin(along.mul(18).sub(time.mul(2.2))).mul(0.5).add(0.5)))
    const inviteWave = inviteGlow.mul(smoothstep(0.45, 1.0, sin(along.mul(14).sub(time.mul(5.2))).mul(0.5).add(0.5)).mul(0.7).add(0.35))
    const youngSoft = mix(float(1), float(0.7), seeds.w)
    const dayDim = mix(float(0.18), float(1), nightVisNode)
    mat.emissiveNode = this.hueU.mul(mark).mul(level.add(ripple).add(inviteWave)).mul(this.glowU).mul(nightBloomNode).mul(dayDim).mul(youngSoft).mul(0.9)
    applyCurve(mat)
    return mat
  }

  /**
   * A grapple took hold of this adult (or let go). Notifies the interaction controller so an
   * inviting shark immediately launches into a fast breaching tow ride (#1150) and triggers a
   * welcoming bioluminescent glow ripple.
   */
  setHooked(family: number, member: number, on: boolean): void {
    const key = `${family}:${member}`
    if (on) this.hooked.set(key, this.clock.t)
    else this.hooked.delete(key)
    this.interaction.setHooked(family, member, on)
  }

  /** True when a player's grapple is permitted to hook this collider (adult + welcomed/invited, #1150). */
  mayPlayerHook(colliderHandle: number): boolean {
    const ref = whaleSharkOf(colliderHandle)
    if (!ref) return true
    if (!ref.adult) return false
    return this.interaction.mayPlayerHook(ref.family, ref.member)
  }

  /** True while an adult whale shark is actively inviting the local player to hook on (#1150). */
  get inviteActive(): boolean {
    return this.interaction.inviting
  }

  /** Read-only snapshot of the active greeting/tow interaction, for HUD, captures, and tests. */
  interactionState(): WhaleSharkInteractionSnapshot {
    return this.interaction.snapshot()
  }

  /** Captures and tests: immediately trigger a curious greeting for adult `(fi, mi)` toward the player. */
  triggerGreeting(fi: number, mi: number): boolean {
    const plan = this.lastPlan
    if (!Number.isFinite(this.bodyT) || Math.abs(this.bodyT - this.clock.t) > 0.5) this.bodyT = this.clock.t
    const eye = this.hooks.eye(this.playerAt)
    return this.interaction.triggerGreeting(plan, fi, mi, this.physicsTime(), eye, this.curiousAt.get(fi) ?? null)
  }

  /** One solve per simulation step. The mesh, tow point and map borrow
   * the same canonical pose. Only the collider needs a wrapped copy. */
  private livePose(plan: WhaleSharkPlan, fi: number, mi: number, t: number, out?: WhaleSharkPose): WhaleSharkPose {
    if (this.posedPlan !== plan) {
      this.posedPlan = plan
      this.school = plan.families.map((f, i) => f.members.map((_, j) => ({
        fi: i, mi: j, dist: 0, time: NaN, pose: newPose(),
        flex: { arch: 0, nod: 0, tailFlick: 0, inviteGlow: 0 },
      })))
      this.positions = this.school.map(row => row.map(s => s.pose))
    }
    const sample = this.school[fi][mi], p = sample.pose
    if (sample.time !== t) {
      whaleSharkPose(plan, fi, mi, t, p, this.curiousAt.get(fi) ?? null, this.traffic)
      const visit = this.interaction.applyPose(fi, mi, p, sample.flex)
      this.traffic?.bend(plan, plan.families[fi].members[mi], t, p, visit, visit && this.interaction.towing)
      sample.time = t
    }
    return out ? Object.assign(out, p) : p
  }

  /** The back is .12 lengths above the centre (pose.ts). Allow natural breaches at the planned sea.
   * A falling sea can expose the old route, and a rising one may not yet cover the new route. */
  private dry(plan: WhaleSharkPlan, p: WhaleSharkPose, length: number): boolean {
    const sea = this.hooks.sea?.() ?? plan.sea
    return sea < plan.sea && p.y + .12 * length > sea
  }

  /** A hook touched this collider at `at`: the adult it belongs to and the point in its own frame, or null. */
  catchAt(colliderHandle: number, at: THREE.Vector3): { key: number; local: [number, number, number] } | null {
    const ref = whaleSharkOf(colliderHandle)
    if (!ref || !ref.adult) return null
    const plan = this.lastPlan
    if (!plan.families[ref.family]?.members[ref.member]) return null
    const p = this.livePose(plan, ref.family, ref.member, this.physicsTime())
    if (this.dry(plan, p, ref.length)) return null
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
    const p = this.livePose(plan, fi, mi, t)
    if (this.dry(plan, p, plan.families[fi].members[mi].length)) return false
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
  mapPositions(fi: number): readonly Readonly<WhaleSharkPose>[] {
    const t = this.physicsTime(), family = this.lastPlan.families[fi]
    for (let mi = 0; mi < family.members.length; mi++) this.livePose(this.lastPlan, fi, mi, t)
    return this.positions[fi]
  }
  /** Live physics pose, including the room's curious visit target or active greeting/tow interaction. */
  encounterPose(fi: number, mi: number, out: WhaleSharkPose): WhaleSharkPose | null {
    const member = this.lastPlan.families[fi]?.members[mi]
    if (!member) return null
    const p = this.livePose(this.lastPlan, fi, mi, this.physicsTime(), out)
    return this.dry(this.lastPlan, p, member.length) ? null : p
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
  stage(animals: readonly { x: number; y: number; z: number; length: number; yaw: number; tail: number; speed?: number; feeding?: number; activity?: number; spotSeed: number; glowSeed: number }[], look = 3): void {
    this.shapeJob.now()
    const b = this.buf[0]
    const hue = seaTint(look)
    this.hueU.value.set(hue[0], hue[1], hue[2])
    const count = Math.min(animals.length, CAPACITY)
    for (let k = 0; k < count; k++) {
      const a = animals[k]
      b.at.setXYZW(k, a.x, a.y, a.z, a.length)
      b.pose.setXYZW(k, a.yaw, 0, 0, k)
      b.paint(k, a.spotSeed, a.glowSeed, 0, a.activity ?? .2, 0)
      this.rig.pose(a.tail, a.speed ?? .5, 1, 0, 0, a.feeding ?? 0, 0, 0, 0)
      this.skin.write(k)
    }
    for (let l = 0; l < this.lods.length; l++) this.lods[l].geometry.instanceCount = l === 0 ? count : 0
    if (count) {
      b.upload(count)
      this.skin.upload()
    }
    this.bubbles.geometry.instanceCount = 0
  }

  /** The room time physics is at: what the cord's shark anchor is evaluated at. */
  physicsTime(): number {
    return this.held ?? (Number.isFinite(this.bodyT) ? this.bodyT : this.clock.t)
  }

  private nearShark(plan: WhaleSharkPlan, t: number, eye: THREE.Vector3, margin = 0): boolean {
    if (this.hooks.quiet?.()) return true
    if (!plan.families.length || !Number.isFinite(t)) return false
    const limit = whaleSharkFar.value + margin
    const game = this.hooks.game as Partial<Game> | undefined
    const resumes = [...(game?.pendingResumes?.() ?? [])]
    const eyePlaced = Number.isFinite(eye.x + eye.y + eye.z) && (eye.x !== 0 || eye.y !== 0 || eye.z !== 0)
    const people = this.hooks.people()
    const nearPos = (x: number, y: number, z: number, px: number, py: number, pz: number) =>
      Math.hypot(wrapDelta(x, px, plan.size), py - y, wrapDelta(z, pz, plan.size)) <= limit
    for (let fi = 0; fi < plan.families.length; fi++) {
      whaleSharkPose(plan, fi, 0, t, this.pose, null)
      if (eyePlaced && nearPos(eye.x, eye.y, eye.z, this.pose.x, this.pose.y, this.pose.z)) return true
      for (const person of people) {
        if (Number.isFinite(person.x + person.y + person.z) && nearPos(person.x, person.y, person.z, this.pose.x, this.pose.y, this.pose.z)) return true
      }
      for (const { p } of resumes) {
        if (nearPos(p[0], p[1], p[2], this.pose.x, this.pose.y, this.pose.z)) return true
      }
    }
    return false
  }

  /** Each frame: clock, levels of detail, gaze, curious visits, bubbles, breach splashes. */
  update(dt: number): void {
    const game = this.hooks.game as Partial<Game> | undefined
    if (game?.isPaused) return
    const plan = this.hooks.plan()
    if (plan !== this.lastPlan) {
      this.lastPlan = plan
      this.bodyT = NaN
      this.curiousAt.clear()
      this.splashed.clear()
      this.interaction.reset()
      this.pendingEvents.length = 0
    }
    this.glowU.value = whaleSharkGlow.value
    this.spotsU.value = whaleSharkSpots.value
    const pick = Math.max(0, Math.min(2, Math.round(whaleSharkHue.value)))
    const hue = pick === 2 ? seaTint(this.hooks.look?.() ?? 3) : GLOW_HUES[pick]
    this.hueU.value.set(hue[0], hue[1], hue[2])
    this.clock.step(dt, this.hooks.roomTime() + this.clockShift, this.hooks.towed())
    if (this.held !== null) { this.clock.t = this.held; this.clock.rate = 1 }
    const t = this.physicsTime()
    // Drawing follows the camera (photo mode, a spectator, a film), bodies follow the vehicle.
    const eye = this.hooks.view ? this.hooks.view(this.eyeAt) : this.hooks.eye(this.eyeAt)
    if (!this.shapeJob.done) {
      if (this.nearShark(plan, t, eye, 60)) this.shapeJob.now()
      else if (game?.worldInView !== false && game?.landingSettled !== false) {
        void this.shapeJob.queued(2, () => !this.disposed && game?.worldInView !== false && game?.landingSettled !== false)
      }
    }
    if (this.shapeJob.done) this.selectShape()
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
    let row = 0
    const counts = [0, 0, 0]
    const people = this.hooks.people()
    // Flush interaction tail-flick splashes and high-speed tow wake foam in the eye's wrapped frame.
    if ((this.hooks.sea?.() ?? plan.sea) !== plan.sea) this.pendingEvents.length = 0
    for (let i = 0; i < this.pendingEvents.length; i++) {
      const ev = this.pendingEvents[i]
      const ex = eye.x + wrapDelta(eye.x, ev.x, plan.size)
      const ez = eye.z + wrapDelta(eye.z, ev.z, plan.size)
      if (ev.kind === 'wakeFoam') {
        bodyFoam(this.hooks.game, this.splashAt.set(ex, ev.y, ez), ev.radius)
      } else {
        bodySplash(this.hooks.game, this.splashAt.set(ex, ev.y, ez), this.splashVel.set(ev.vx, ev.vy, ev.vz), ev.radius, ev.mass)
        bodyFoam(this.hooks.game, this.splashAt.set(ex, ev.y, ez), ev.radius * 1.45)
      }
    }
    this.pendingEvents.length = 0
    for (const { fi } of order) {
      this.curiousFor(plan, fi, t, dt, people)
      const fam = plan.families[fi]
      const feeding = atVent(plan, fam, t)
      for (let mi = 0; mi < fam.members.length; mi++) {
        const m = fam.members[mi]
        const p = this.livePose(plan, fi, mi, t)
        if (this.dry(plan, p, m.length)) continue
        const dx = wrapDelta(eye.x, p.x, plan.size), dy = p.y - eye.y, dz = wrapDelta(eye.z, p.z, plan.size)
        const dist = Math.hypot(dx, dy, dz)
        if (dist > far) continue
        const lod = dist < near ? 0 : dist < mid ? 1 : 2
        const k = counts[lod]
        if (k >= CAPACITY || row >= this.skin.capacity) continue
        counts[lod]++
        const b = this.buf[lod]
        // Drawn at the eye's image of the shark, so it shows across the world's seam.
        b.at.setXYZW(k, eye.x + dx, p.y, eye.z + dz, m.length)
        b.pose.setXYZW(k, p.yaw, p.pitch, p.bank, row)
        // Gaze toward a player close by: drawn only, never steering the body.
        let gaze = 0
        if (dist < GAZE_REACH) {
          const side = Math.sin(p.yaw) * -dz + Math.cos(p.yaw) * dx
          gaze = Math.max(-1, Math.min(1, -side / Math.max(4, dist))) * (1 - dist / GAZE_REACH)
        }
        const speed = Math.min(1, p.speed / Math.max(1, plan.cruise))
        const turn = Math.max(-1, Math.min(1, p.turn))
        const flex = this.school[fi][mi].flex
        this.rig.pose(p.tail, speed, m.stroke ?? 1, turn, gaze, p.mood === 'gathering' ? feeding : 0,
          flex.arch, flex.nod, flex.tailFlick)
        this.skin.write(row++)
        const since = t - (this.hooked.get(`${fi}:${mi}`) ?? -Infinity)
        const flare = since >= 0 && since < 5 ? Math.sin(Math.PI * since / 5) : 0
        // How busy it is: speed against cruise, turning, climbing or diving hard, a fresh hook.
        const activity = Math.min(1.5, 0.35 * Math.min(2, p.speed / Math.max(1, plan.cruise)) + 1.2 * Math.min(1, Math.abs(p.turn)) + Math.min(1, Math.abs(p.vy) / 6) + flare + flex.inviteGlow * 0.45)
        b.paint(k, m.spotSeed, m.glowSeed, flare, activity, flex.inviteGlow)
        this.breachSplash(plan, fi, mi, p, t, eye, dt)
      }
      this.bubbleRings(plan, fi, t, eye)
    }
    if (row) this.skin.upload()
    for (let l = 0; l < this.lods.length; l++) {
      this.lods[l].geometry.instanceCount = this.shapeJob.done ? counts[l] : 0
      if (counts[l]) this.buf[l].upload(counts[l])
    }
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
    // Publish the end of the step to every reader, even with several
    // physics steps per draw or several draws per physics step.
    this.bodyT = this.held ?? (this.bodyT + safeDt * this.clock.rate)
    const t = this.bodyT
    if (plan.families.length && Number.isFinite(t)) {
      const eye = this.hooks.eye(this.eyeAt)
      if (!Number.isFinite(eye.x + eye.y + eye.z)) { bodies.end(); return }
      // Step curious greeting / turnaround tow-invite / breaching tow ride at fixed physics rate.
      if (this.held === null && safeDt > 0) {
        this.interaction.step(plan, t, safeDt, this.hooks.quiet?.() ? null : eye, fi => this.curiousAt.get(fi) ?? null)
        for (let i = 0; i < this.interaction.events.length; i++) this.pendingEvents.push(this.interaction.events[i])
      }
      this.drawn.length = 0
      for (let fi = 0; fi < plan.families.length; fi++) {
        const fam = plan.families[fi]
        for (let mi = 0; mi < fam.members.length; mi++) {
          const p = this.livePose(plan, fi, mi, t)
          if (this.dry(plan, p, fam.members[mi].length)) continue
          const d = Math.hypot(wrapDelta(eye.x, p.x, plan.size), p.y - eye.y, wrapDelta(eye.z, p.z, plan.size))
          const interest = this.encounterInterest
          const forBot = interest?.key === sharkKey(fi, mi) && Math.hypot(
            wrapDelta(interest.position.x, p.x, plan.size), p.y - interest.position.y,
            wrapDelta(interest.position.z, p.z, plan.size),
          ) < 40
          if (forBot || d < BODY_REACH || this.interaction.owns(fi, mi)) {
            const sample = this.school[fi][mi]
            sample.dist = forBot ? -1 : d
            this.drawn.push(sample)
          }
        }
      }
      this.drawn.sort((p, q) => p.dist - q.dist || p.fi - q.fi || p.mi - q.mi)
      for (const { fi, mi, dist, pose } of this.drawn) {
        const m = plan.families[fi].members[mi]
        const p = Object.assign(this.pose, pose)
        // Bodies live at the eye's image of the shark, as the drawing does.
        const image = dist === -1 ? this.encounterInterest?.position ?? eye : eye
        const dx = wrapDelta(image.x, p.x, plan.size), dz = wrapDelta(image.z, p.z, plan.size)
        p.x = image.x + dx; p.z = image.z + dz
        if (!bodies.place({ family: fi, member: mi, adult: m.adult, length: m.length }, p)) break
      }
    }
    bodies.end()
  }

  /** All three proportions have the same topology. Prepare the selector's
   * alternatives here too, so changing it never builds a body in view. */
  private *prepareShapes(): Generator<SliceStep, void> {
    for (const build of [0, 1, 2]) {
      const levels: THREE.BufferGeometry[] = []
      for (let l = 0; l < SHARK_LODS.length; l++) {
        levels.push(yield* sharkSteps(l, build, this.rig))
        yield
      }
      this.shapes.push(levels)
    }
    this.selectShape()
  }

  private selectShape(): void {
    // The slider steps by one, but a saved setting can fall between two builds.
    const value = whaleSharkBuild.value
    const build = Number.isFinite(value) ? Math.max(0, Math.min(2, Math.round(value))) : whaleSharkBuild.def.default
    if (build === this.build) return
    const first = this.build < 0
    this.build = build
    for (let l = 0; l < this.lods.length; l++) {
      const g = this.lods[l].geometry
      const shape = this.shapes[build][l]
      if (first) {
        g.dispose()
        g.setIndex(shape.index)
      }
      for (const [name, source] of Object.entries(shape.attributes)) {
        if (first) g.setAttribute(name, source.clone())
        else {
          const attr = g.getAttribute(name)
          attr.array.set(source.array)
          attr.needsUpdate = true
        }
      }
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
   * Cascading multi-point water splashes and foam boil along an arched breach (#1150, #717):
   * emits breakout splashes at nose, mid-body, and tail as the shark arcs out of the sea,
   * surface foam boil beneath the airborne curve, and a dramatic nose-flank-tail entry cascade.
   */
  private breachSplash(plan: WhaleSharkPlan, fi: number, mi: number, p: WhaleSharkPose, t: number, eye: THREE.Vector3, dt: number): void {
    if (p.mood !== 'breach' || (this.hooks.sea?.() ?? plan.sea) !== plan.sea) return
    const snap = this.interaction.owns(fi, mi) ? this.interaction.snapshot() : null
    const key = snap
      ? `${fi}:${mi}:tow:${snap.breachCount}`
      : `${fi}:${mi}:plan:${Math.floor((t + plan.families[fi].phase) / plan.cycle)}`
    const done = this.splashed.get(key) ?? 0
    const m = plan.families[fi].members[mi]
    const cp = Math.cos(p.pitch), sp = Math.sin(p.pitch)
    const fx = Math.sin(p.yaw) * cp, fz = Math.cos(p.yaw) * cp
    const halfL = m.length * 0.46
    const cx = eye.x + wrapDelta(eye.x, p.x, plan.size)
    const cz = eye.z + wrapDelta(eye.z, p.z, plan.size)
    const noseX = cx + fx * halfL, noseY = p.y + sp * halfL, noseZ = cz + fz * halfL
    const tailX = cx - fx * halfL, tailY = p.y - sp * halfL, tailZ = cz - fz * halfL
    // Spray mass against the reference buggy's, growing with the cube of length; the spray caps it.
    const mass = SPRAY_MASS * (m.length / 14) ** 3
    const beam = 0.13 * m.length

    if (done === 0 && noseY > plan.sea && p.vy > 0) {
      // 1. Nose breaks clear with a forward-fanning plume.
      this.splashed.set(key, 1)
      bodySplash(this.hooks.game, this.splashAt.set(noseX, plan.sea, noseZ), this.splashVel.set(p.vx, p.vy * 1.15, p.vz), beam * 1.15, mass * 1.05)
      bodyFoam(this.hooks.game, this.splashAt.set(noseX, plan.sea, noseZ), beam * 1.7)
    } else if (done === 1 && p.y > plan.sea && p.vy > 0) {
      // 2. Broad mid-body and pectorals erupt clear, throwing wide side sheets.
      this.splashed.set(key, 2)
      bodySplash(this.hooks.game, this.splashAt.set(cx, plan.sea, cz), this.splashVel.set(p.vx, p.vy * 1.2, p.vz), beam * 1.4, mass * 1.25)
      bodyFoam(this.hooks.game, this.splashAt.set(cx, plan.sea, cz), beam * 2.1)
    } else if (done === 2 && tailY > plan.sea + 0.25 && p.vy > 0) {
      // 3. Crescent tail whips free of the sea.
      this.splashed.set(key, 3)
      bodySplash(this.hooks.game, this.splashAt.set(tailX, plan.sea, tailZ), this.splashVel.set(p.vx, Math.max(8, p.vy), p.vz), beam * 1.1, mass * 0.9)
      bodyFoam(this.hooks.game, this.splashAt.set(tailX, plan.sea, tailZ), beam * 1.5)
    } else if (done >= 1 && done < 4 && noseY < plan.sea + 0.35 && p.vy < -1.5) {
      // 4. Nose slices back into the sea on the forward descent.
      this.splashed.set(key, 4)
      bodySplash(this.hooks.game, this.splashAt.set(noseX, plan.sea, noseZ), this.splashVel.set(p.vx, p.vy * 1.2, p.vz), beam * 1.5, mass * 1.35)
      bodyFoam(this.hooks.game, this.splashAt.set(noseX, plan.sea, noseZ), beam * 2.2)
    } else if (done === 4 && p.y < plan.sea + 0.14 * m.length && p.vy < 0) {
      // 5. Massive rolling flank crash: tallest cascading crown, mist, and twin foam boil.
      this.splashed.set(key, 5)
      bodySplash(this.hooks.game, this.splashAt.set(cx, plan.sea, cz), this.splashVel.set(p.vx, p.vy * 1.35, p.vz), beam * 1.85, mass * 1.75)
      bodyFoam(this.hooks.game, this.splashAt.set(cx, plan.sea, cz), beam * 2.8)
    } else if (done === 5 && tailY < plan.sea + 0.2 * m.length && p.vy < 0) {
      // 6. Tail slaps down behind the entry crater.
      this.splashed.set(key, 6)
      bodySplash(this.hooks.game, this.splashAt.set(tailX, plan.sea, tailZ), this.splashVel.set(p.vx, p.vy * 1.15, p.vz), beam * 1.35, mass * 1.15)
      bodyFoam(this.hooks.game, this.splashAt.set(tailX, plan.sea, tailZ), beam * 2.0)
    }

    // Continuous aerated foam boil beneath the airborne leap as water cascades off the hull.
    if (p.y > plan.sea - 0.5) {
      this.breachFoamClock += Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0
      if (this.breachFoamClock >= 0.14) {
        this.breachFoamClock = 0
        bodyFoam(this.hooks.game, this.splashAt.set(cx, plan.sea, cz), beam * 1.6)
      }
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
    const surface = Math.min(plan.sea, this.hooks.sea?.() ?? plan.sea)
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
      if (pose.mood !== 'pod' || this.dry(plan, pose, m.length)) continue
      if (n + BUBBLES_PER_RING > RING_CAPACITY * BUBBLES_PER_RING) break
      const r = 0.6 + 0.4 * age
      const rise = Math.min(surface - 0.3, pose.y + 0.9 * age)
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
    this.disposed = true
    this.shapeJob.drop()
    this.skin.dispose()
    unregisterAcrossWater(this.bubbles)
    for (const mesh of this.meshes) {
      this.scene.remove(mesh)
      mesh.geometry.dispose()
    }
    this.lods[0]?.material.dispose()
    ;(this.bubbles.material as THREE.Material).dispose()
    this.bodies?.dispose()
  }
}

const unit01 = (h: number): number => ((h >>> 0) % 100003) / 100003

// At most 12 families of 7. The existing limit on each distance stays at 64.
const PALETTE_ROWS = 12 * 7

/** Five vertex streams plus three instance streams fit the WebGPU minimum.
 * The extra invitation pulse shares a buffer with the two pattern seeds. */
function instanceData() {
  const at = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.StreamDrawUsage)
  const pose = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4).setUsage(THREE.StreamDrawUsage)
  const glow = new THREE.InstancedInterleavedBuffer(new Float32Array(CAPACITY * 5), 5).setUsage(THREE.StreamDrawUsage)
  const attrs = { sharkAt: at, sharkPose: pose, sharkGlow: new THREE.InterleavedBufferAttribute(glow, 4, 0),
    sharkInvite: new THREE.InterleavedBufferAttribute(glow, 1, 4) }
  const streams = [at, pose, glow]
  return {
    attrs, at, pose,
    paint(k: number, spot: number, seed: number, flare: number, activity: number, invite: number) {
      attrs.sharkGlow.setXYZW(k, unit01(spot), unit01(seed), flare, activity)
      attrs.sharkInvite.setX(k, invite)
    },
    upload(count: number) {
      for (const attr of streams) {
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, count * (attr === glow ? 5 : 4))
        attr.needsUpdate = true
      }
    },
  }
}

function batch(data: ReturnType<typeof instanceData>, material: THREE.MeshStandardNodeMaterial, name: string) {
  // An empty, indexed draw with the final vertex layout for pipeline
  // discovery. No procedural body is needed to prepare the material.
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(9, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(9, 3))
  g.setAttribute('sharkSurf', new THREE.Float32BufferAttribute(12, 4))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(12, 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
  g.setIndex([0, 1, 2])
  for (const [key, attr] of Object.entries(data.attrs)) g.setAttribute(key, attr)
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
