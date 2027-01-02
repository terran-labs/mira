/** White-spotted pufferfish. Each works along one ridge of its sand circle,
 * glides to the next and comes a little closer to a visitor between strokes. */
import * as THREE from 'three/webgpu'
import { faunaRange } from '../../../../shared/faunaParams'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { WildlifeVisitor } from '../../wildlifeRegistry'
import { memberOf, type Whereabouts } from '../meet'
import { draw, type Dweller, type SwimSea } from '../swim/plan'
import { rakedSand } from './models/rakedSand'
import type { FaunaBatch } from '../worldFauna/batch'
import { fromEye2, levelAt, nearX, nearZ, type SeaFrame, type SeaStage } from './family'
import { pufferJoints, pufferSkin, type PufferJoints } from './models/puffer'
import { PUFFER_NESTS, TROPIC_LOOK, type TropicSeaPlan } from './world'

const { lerp } = THREE.MathUtils
const TAU = Math.PI * 2
const smooth = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }
export const PUFFER_NEAR = 16
const PUFFER_MID = 30
export const PUFFER_FAR = 60
const NOTICE = 6, PUFFER_NOTICE = 11
/** The pufferfish's circle: spokes, rim and hub radii (metres), seconds a spoke takes. */
const SPOKES = 22
const NEST_RIM = 0.95, NEST_HUB = 0.2, SPOKE_SECONDS = 9
/** Each spoke is this many on from the last, so the fish works its way round unevenly. */
const SPOKE_STRIDE = 7
const STEP = TAU * SPOKE_STRIDE / SPOKES
// The glide from hub to next rim is a chord. Its bearing relative to the
// incoming spoke is the left turn here. The right turn also takes in the step.
const HUB_TURN = Math.atan2(NEST_RIM * Math.sin(STEP), NEST_HUB - NEST_RIM * Math.cos(STEP))
const RIM_TURN = HUB_TURN + STEP
const AT_HUB = .7
const PUFFER_SCALE = 1.25

export interface PufferSpot { x: number; y: number; z: number; yaw: number; working: number; turn?: number }

/** Unit vector of spoke `k` of a nest, by its seed. Pose code: trigonometry is allowed here. */
function spoke(seed: number, k: number, out: { x: number; z: number }): number {
  const turn = draw(seed, 0, 81)
  const index = ((k * SPOKE_STRIDE) % SPOKES + SPOKES) % SPOKES
  const a = TAU * (turn + index / SPOKES)
  out.x = Math.cos(a); out.z = Math.sin(a)
  return a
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
  const bearing = spoke(seed, k, sp0)
  // Speed falls to zero at the rim, so two nearby positions give an
  // unstable heading. Start turning .7 s before it and finish .3 s into
  // the next spoke. Both sides of the clock boundary use the same turn.
  const elapsed = u * SPOKE_SECONDS
  const hub = smooth(((u - AT_HUB) * SPOKE_SECONDS + .25) / .5)
  const before = smooth(elapsed + .7), after = smooth(elapsed - SPOKE_SECONDS + .7)
  out.yaw = -bearing - Math.PI + HUB_TURN * hub + RIM_TURN * (1 - before - after)
  const rim = u < .5 ? before : after
  out.turn = .45 * 4 * hub * (1 - hub) - 4 * rim * (1 - rim)
  if (u < AT_HUB) {
    const w = u / AT_HUB
    const r = NEST_RIM + (NEST_HUB - NEST_RIM) * w
    out.x = sp0.x * r; out.z = sp0.z * r
    // It settles onto the sand, works, and eases off it at the hub.
    out.working = smooth(w / 0.12) * smooth((1 - w) / 0.12)
    out.y = 0.125 - 0.073 * out.working
  } else {
    spoke(seed, k + 1, sp1)
    const w = smooth((u - AT_HUB) / (1 - AT_HUB))
    out.x = sp0.x * NEST_HUB + (sp1.x * NEST_RIM - sp0.x * NEST_HUB) * w
    out.z = sp0.z * NEST_HUB + (sp1.z * NEST_RIM - sp0.z * NEST_HUB) * w
    out.y = 0.125 + 0.3 * Math.sin(Math.PI * w)
    out.working = 0
  }
  out.yaw += .22 * out.working * Math.sin(t * 11 + seed)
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

interface Puffer {
  root: THREE.Group
  nest: THREE.Group
  joints: PufferJoints
  company: number
  hover: THREE.Vector3
  flutter: number
  /** Cached static nest bed slope & Euler angles keyed on `(bed, dweller)` so stationary nests avoid 4x oceanDepthAt/frame. */
  slopeBed?: SwimSea
  slopeDweller?: Dweller
  sx: number
  sz: number
  rotX: number
  rotY: number
  rotZ: number
}

const ps0: PufferSpot = { x: 0, y: 0, z: 0, yaw: 0, working: 0 }
const slope = { x: 0, z: 0 }

function bedHeight(sea: SwimSea, d: Dweller, x: number, z: number) {
  const depth = sea.oceanDepthAt(x, z)
  return depth > 0 ? sea.sea - depth : d.y
}

// The same bed plane carries the spokes, the fish and its place in Search.
function place(d: Dweller, sea: SwimSea, t: number, out: THREE.Vector3) {
  const spot = pufferSpot(d.seed, t, ps0)
  slope.x = (bedHeight(sea, d, d.x + 1, d.z) - bedHeight(sea, d, d.x - 1, d.z)) / 2
  slope.z = (bedHeight(sea, d, d.x, d.z + 1) - bedHeight(sea, d, d.x, d.z - 1)) / 2
  out.set(d.x + spot.x, d.y + slope.x * spot.x + slope.z * spot.z + spot.y * PUFFER_SCALE, d.z + spot.z)
  return spot
}

/** The parts of the stage a circle needs. SolarForge draws one without the rest (vignettes/tropicReef.ts). */
type CircleStage = Pick<SeaStage, 'group' | 'coat' | 'later'> & Partial<Pick<SeaStage, 'data'>>

function makeFish({ group, coat, later, data }: CircleStage, i: number, sand: FaunaBatch): Puffer {
  const nest = new THREE.Group()
  nest.name = `Pufferfish circle ${i}`
  nest.visible = false
  group.add(nest)
  // One rigid part per distance, built in pieces during warmup.
  const levels: THREE.BufferGeometry[] = []
  const phase = TAU * draw(0x863, i, 91)
  for (const level of [0,1,2]) later(() => {
    levels.push(rakedSand(SPOKES, NEST_HUB, NEST_RIM, phase, level, Math.round(data?.settings.look ?? TROPIC_LOOK)))
    if (level === 2) {
      const anchor = new THREE.Object3D()
      anchor.name = 'Sand circle'
      nest.add(anchor)
      sand.add(anchor, false, levels)
    }
  })

  const root = new THREE.Group()
  root.name = `Pufferfish ${i}`
  root.visible = false
  group.add(root)
  const joints = pufferJoints(root, PUFFER_SCALE)
  later(() => pufferSkin(coat, joints))
  return { root, nest, joints, company: 0, hover: new THREE.Vector3(), flutter: 0, sx: 0, sz: 0, rotX: 0, rotY: 0, rotZ: 0 }
}

function hide(f: Puffer) {
  if (!f.root.visible && !f.nest.visible && f.company === 0 && f.flutter === 0) return
  f.root.visible = f.nest.visible = false
  f.company = f.flutter = 0
  f.hover.setScalar(0)
}

export function* sandCircles(stage: CircleStage, sand = stage.coat.batch!) {
  const fish: ReturnType<typeof makeFish>[] = []
  for (let i = 0; i < PUFFER_NESTS.count; i++) { fish.push(makeFish(stage, i, sand)); yield }
  const asked = new THREE.Vector3()

  function update(frame: SeaFrame, plan: TropicSeaPlan, crowd: readonly WorldPerson[]): boolean {
    const { t, dt, view: { size, reach } } = frame
    const outerFar2 = (PUFFER_FAR * reach + 1) ** 2
    const innerFar2 = (PUFFER_FAR * reach) ** 2
    let anyVisible = false
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i], d = plan.puffers.dwellers[i]
      if (!d) { hide(f); continue }
      const nx = nearX(frame, d.x), nz = nearZ(frame, d.z)
      if (fromEye2(frame, nx, d.y, nz) > outerFar2) { hide(f); continue }
      if (f.slopeBed !== plan.bed || f.slopeDweller !== d) {
        f.slopeBed = plan.bed
        f.slopeDweller = d
        f.sx = (bedHeight(plan.bed, d, d.x + 1, d.z) - bedHeight(plan.bed, d, d.x - 1, d.z)) / 2
        f.sz = (bedHeight(plan.bed, d, d.x, d.z + 1) - bedHeight(plan.bed, d, d.x, d.z - 1)) / 2
        f.rotX = -Math.atan(f.sz)
        f.rotY = -TAU * draw(d.seed, 0, 81)
        f.rotZ = Math.atan(f.sx)
      }
      const p = f.root.position
      const here = pufferSpot(d.seed, t, ps0)
      p.set(d.x + here.x, d.y + f.sx * here.x + f.sz * here.z + here.y * PUFFER_SCALE, d.z + here.z)
      p.x = nearX(frame, p.x)
      p.z = nearZ(frame, p.z)
      const d2 = fromEye2(frame, p.x, p.y, p.z)
      if (d2 >= innerFar2) { hide(f); continue }
      anyVisible = true
      f.root.visible = f.nest.visible = true
      f.root.userData.level = f.nest.userData.level = levelAt(frame, d2, PUFFER_NEAR, PUFFER_MID)
      f.nest.position.set(nx, d.y, nz)
      // Rotate the ridges to the same seeded bearing as the working fish, then tilt the nest.
      f.nest.rotation.set(f.rotX, f.rotY, f.rotZ, 'XZY')
      // Working, it wriggles its whole body against the sand; gliding, it is steady.
      const wriggle = here.working * Math.sin(t * 11 + d.seed)
      f.root.rotation.set(0.12 * wriggle, here.yaw, -0.2 * here.working, 'YZX')
      const glide = glideHeight(here)
      if (dt > 0) {
        let near = NOTICE, x = 0, y = 0, z = 0
        for (let j = 0; j < crowd.length; j++) {
          const visitor = crowd[j]
          const dx = wrapCoord(visitor.x - p.x, size), dz = wrapCoord(visitor.z - p.z, size)
          const dy = visitor.y - p.y, distance = Math.hypot(dx, dy, dz) - (visitor.radius ?? 0)
          if (distance < near) { near = distance; x = dx; y = Math.max(0, dy); z = dz }
        }
        // Ease the direction too, so two visitors trading places never pull the fish across the nest.
        const ease = 1 - Math.exp(-dt/.55), attention = smooth((NOTICE - near)/4)
        const step = .09 * attention * smooth(near - .3) / Math.max(1, Math.hypot(x,y,z))
        f.company = lerp(f.company, attention, ease)
        f.hover.lerp(approach.set(x,y,z).multiplyScalar(step), ease)
        // Accumulate just the extra strokes. Changing a rate against absolute room time would snap the fins.
        f.flutter = (f.flutter + 9 * f.company * glide * dt) % TAU
      }
      p.addScaledVector(f.hover, glide)
      posePuffer(f.joints, d.seed, t, here, f.company, f.flutter)
    }
    return anyVisible
  }

  function visit(report: WildlifeVisitor, t: number, plan: TropicSeaPlan) {
    for (const [i, d] of plan.puffers.dwellers.entries()) {
      const root = fish[i].root
      if (!root.visible) place(d, plan.bed, t, asked)
      const p = root.visible ? root.position : asked
      report(p.x, p.y, p.z, .2, 2, 'pufferfish', 'a pufferfish at its sand circle', true, PUFFER_NOTICE)
    }
  }

  function whereabouts(animal: string, t: number, plan: TropicSeaPlan): Whereabouts | undefined {
    const which = memberOf(animal, 'pufferfish')
    if (which === undefined) return undefined
    const d = plan.puffers.dwellers[which]
    if (!d) return undefined
    const { yaw } = place(d, plan.bed, t, asked)
    const base = {
      x: asked.x,
      y: asked.y,
      z: asked.z,
      hx: Math.cos(yaw),
      hz: -Math.sin(yaw),
      tall: 0.45,
      long: 2.05,
      keep: 7.2,
      lensUp: 1.8,
      fixedLens: true,
      underwater: true,
      about: () => ({ home: d.x, hour: 12, way: [{ x: d.x, z: d.z }] }),
    }
    if (which === 0 && plan.puffers.dwellers.length > 1) {
      const instead = plan.puffers.dwellers.slice(1).map((_, i) => `pufferfish:${i + 1}`)
      return { ...base, instead, lives: { x: d.x, z: d.z } }
    }
    return base
  }

  function untilShown(eye: { x: number; z: number }, plan: TropicSeaPlan) {
    let nearest = Infinity
    for (const d of plan.puffers.dwellers) nearest = Math.min(nearest, wrapDistance(eye.x, eye.z, d.x, d.z, plan.bed.size))
    return Math.max(0, nearest - (PUFFER_FAR * faunaRange.value + 1))
  }

  return { update, visit, whereabouts, untilShown, hide() { fish.forEach(hide) } }
}
