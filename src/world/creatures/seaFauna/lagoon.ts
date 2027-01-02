/** The Tropic's travelling swimmers. Their circuits come from the settled sea, their visits from the people in it. */
import * as THREE from 'three/webgpu'
import { faunaRange } from '../../../../shared/faunaParams'
import { wrapCoord } from '../../../../shared/wrap'
import { runSliced, type SliceStep } from '../../../core/sliced'
import { seaSettled } from '../../seaLevel'
import { dayNow } from '../../sky/dayCycle'
import { bodySplash } from '../../water/splash'
import { registerWildlifeMarkSource, type WildlifeMark } from '../../wildlifeMarks'
import { BOW_RIDE, VISIT, BowRide, Facing, Visit, lookBearing } from '../swim/behave'
import { newSwimPose, podCentreAt, podPassAt, podPose, type SwimPose } from '../swim/pose'
import { Sculpt, color, mix } from '../worldFauna/sculpt'
import type { WorldPerson } from '../../people'
import { activeCompany, showCompany } from '../iceFauna/activeCompany'
import { memberOf } from '../meet'
import { fromEye2, levelAt, nearX, nearZ, newShielded, type SeaCast, type SeaFrame, type SeaStage, type Shielded } from './family'
import { BayChart } from './dolphinBay'
import { DOLPHIN_COMPANY, DolphinCompany, type DolphinWater } from './dolphinCompany'
import { dolphinJoints, dolphinSkinSteps, type DolphinJoints } from './models/dolphin'
import { turtleDetail, turtleJoints, turtleSkinSteps, type TurtleJoints } from './models/turtle'
import { STRAND_HOLD, poseDolphin, poseTurtle } from './rigs'
import { BAY_DOLPHIN, DOLPHIN_POD, TURTLES, type TropicSeaPlan } from './world'

/** Distances (metres, before fauna.range) a dolphin is drawn near, middle, and at all (#1738: >= 25 m). */
export const DOLPHIN_NEAR = 28
const DOLPHIN_MID = 58
const DOLPHIN_FAR = 230
/** A dolphin's length, for the room other things keep round it. */
const DOLPHIN_LENGTH = 1.9
/** Most dolphins drawn at the near level at once, and how much closer one already near counts as (squared distance). */
const NEAR_DOLPHINS = 6, NEAR_KEEP = 0.72
/** A spy-hopping dolphin shows its side to a hull within this many metres, and turns its belly this far from it, radians. */
const SPYHOP_NOTICE = 80, SPYHOP_TURN = 1.9
/** How fast a dolphin standing up turns to something new to look at, radians a second: a brisk roll, never a snap. */
const SPYHOP_ROLL = 2.2
const DOLPHIN_BEAM = 0.2, DOLPHIN_MASS = 75
/** Distances a turtle is drawn near, middle, and at all; and its shell's half length (#1738: >= 25 m). */
export const TURTLE_NEAR = 26
const TURTLE_MID = 52
const TURTLE_FAR = 170
const TURTLE_HALF = 0.55
const SEAWEED = color(0x4f7a2c), SEAWEED_TIP = color(0x9fb648)

/** How a link shows them, by a lens that goes with one (`MeetFilm`): how far from it on an upright phone and on a wide screen, metres. */
const DOLPHIN_LENS = { phone: 4.4, wide: 4 }, TURTLE_LENS = { phone: 4, wide: 4 }
const DOLPHIN_TALL = .45, TURTLE_TALL = .42

/** The force field's fit round each animal: contact radius, then the lit ellipsoid's half axes. */
const DOLPHIN_FIELD = { radius: 0.7, rx: 1.05, ry: 0.34, rz: 0.32 } as const
const TURTLE_FIELD = { radius: 0.55, rx: 0.62, ry: 0.27, rz: 0.52 } as const

interface Dolphin extends Shielded {
  root: THREE.Group
  joints: DolphinJoints
  pose: SwimPose
  /** Drawn at the near level on the frame before: it keeps that place unless another is clearly closer. */
  near: boolean
  /** Squared distance from the eye this frame. */
  d2: number
  /** Which way it faces while standing up to look, kept so a new hull turns it and does not snap it. */
  facing: Facing
  /** Height of the body centre above the surface on the frame before, for the splash as it crosses; NaN when unknown. */
  above: number
  /** On the first submerged frame of re-entry, air has already fallen to zero. */
  leaping?: boolean
  /** Where it was last drawn (the image nearest the camera). */
  x: number
  z: number
}

interface Turtle extends Shielded {
  root: THREE.Group
  joints: TurtleJoints
  pose: SwimPose
  visit: Visit
  guest: THREE.Vector3
  x: number
  z: number
  posedAt: number
}

export function* lagoon(stage: SeaStage, initial: TropicSeaPlan): Generator<SliceStep, SeaCast<TropicSeaPlan>> {
  const { game, data, coat, mobile, fields, group, clear, laterSteps } = stage
  let plan = initial, shown = NaN
  // Attach the shell shader before the shared sea coat is first warmed.
  turtleDetail(coat.palette.fur)
  // The pod's size is the plan's whatever the sea, so the draw is built once.
  const dolphins: Dolphin[] = []
  for (let m = 0; m < DOLPHIN_POD.members; m++) {
    const root = new THREE.Group()
    root.name = `Spinner dolphin ${m}`
    root.visible = false
    group.add(root)
    const joints = dolphinJoints(root, plan.dolphins.members[m]?.scale ?? 1)
    laterSteps(() => dolphinSkinSteps(coat, joints))
    yield
    dolphins.push({ root, joints, pose: newSwimPose(), near: false, d2: 0, facing: new Facing(), above: NaN, x: 0, z: 0, ...newShielded() })
  }
  const turtles: Turtle[] = []
  for (let i = 0; i < TURTLES; i++) {
    const root = new THREE.Group()
    root.name = `Green sea turtle ${i}`
    root.visible = false
    group.add(root)
    const joints = turtleJoints(root, plan.turtles[i]?.members[0]?.scale ?? 1)
    laterSteps(() => turtleSkinSteps(coat, joints))
    yield
    turtles.push({ root, joints, pose: newSwimPose(), visit: new Visit(data.seed ^ (0x3863 + i), TURTLE_HALF),
      guest: new THREE.Vector3(), x: 0, z: 0, posedAt: NaN, ...newShielded() })
  }
  // The strand of seaweed the pod hands round: one soft ribbon, its own small animal in the batch.
  const strand = new THREE.Group()
  strand.name = 'Seaweed strand'
  strand.visible = false
  group.add(strand)
  const ribbon = new Sculpt(coat, strand, 'Seaweed ribbon')
  ribbon.tube([
    [0.02, 0, 0, 0.012], [-0.1, -0.03, 0.01, 0.022], [-0.26, -0.07, -0.015, 0.026],
    [-0.44, -0.1, 0.02, 0.022], [-0.6, -0.12, -0.01, 0.014], [-0.72, -0.13, 0.005, 0.005],
  ], (_p, _top, _side, along) => mix(SEAWEED, SEAWEED_TIP, along), 6, 2)
  ribbon.finish()

  let ride = new BowRide(data.seed ^ 0x1863)
  let visit = new Visit(data.seed ^ 0x2863, DOLPHIN_LENGTH * 0.5)
  const guest = new THREE.Vector3(), visitor = new THREE.Vector3()
  const centre = { x: 0, z: 0 }
  let dolphinsActive = false
  let dolphinsPosedAt = NaN
  // The one by the beach, and whoever it travels with (#2050). Its chart of the bay is drawn in the first frames of play.
  const company = new DolphinCompany(), friend = dolphins[BAY_DOLPHIN]
  let water: DolphinWater | undefined, charted: DolphinWater | undefined, charting: TropicSeaPlan | undefined, friendPosedAt = NaN
  const chart = (p: TropicSeaPlan) => {
    if (charting === p) return
    charting = p; charted = undefined
    const { bay, swims, sea } = p
    if (!bay || !swims) return
    void runSliced(function* () {
      const steps = BayChart.steps(bay, sea.size, swims)
      for (let step = steps.next(); charting === p; step = steps.next()) {
        if (step.done) { charted = { sea, chart: step.value, round: bay.round }; return }
        yield step.value
      }
    }(), 1.5)
  }
  /** Its round in the bay, while it has one. In company it comes home to the one it left. */
  const friendRound = () => water?.round ?? plan.bay?.round
  const friendPose = (t: number, out: SwimPose) => company.sample(t, out) ? out : podPose(friendRound()!, plan.sea, 0, t, out)
  /** How many of the pod swim at sea, and whether this one does. */
  const atSea = (m: number) => m !== BAY_DOLPHIN || !friendRound()
  const radiusOf = (p: TropicSeaPlan['dolphins']) => {
    let r = 16
    for (const m of p.members) {
      const d = Math.hypot(m.back, m.right) + 10
      if (d > r) r = d
    }
    return r
  }
  let podRadius = radiusOf(plan.dolphins)
  const hide = () => {
    for (const d of dolphins) {
      d.root.visible = false
      d.above = NaN
      d.leaping = d.near = false
      d.facing.reset()
    }
    for (const t of turtles) { t.root.visible = false; t.posedAt = NaN }
    strand.visible = false
    dolphinsActive = false
    dolphinsPosedAt = friendPosedAt = NaN
    company.inviting = false
    shown = NaN
  }

  // It gives way to people by itself, so its field never pushes anybody who swims. Hulls it turns aside as any of the pod does.
  const hulls: WorldPerson[] = [], aside: SeaFrame = { t: 0, dt: 0, now: 0, view: { x: 0, y: 0, z: 0, size: 1, reach: 1 }, vehicles: hulls, people: [], bodies: [] }
  const looked = { x: 0, z: 0 }
  function updateFriend(frame: SeaFrame) {
    chart(plan)
    // One that is under way comes home first, unless the tide itself has changed.
    if (water && water.sea !== plan.sea && (!company.away || water.sea.sea !== plan.sea.sea)) water = undefined
    if (!water && charted) water = charted
    const d = friend, round = friendRound()
    if (water && frame.dt > 0) company.update(water, shown, frame.dt, frame.vehicles[0], clear)
    else if (!water) company.inviting = false
    const home = round?.stops[0]
    if (!round || !home || !company.away && (nearX(frame, home.x) - frame.view.x) ** 2 + (nearZ(frame, home.z) - frame.view.z) ** 2 > (DOLPHIN_FAR * frame.view.reach + 20) ** 2) {
      friendPosedAt = NaN
      if (d.root.visible) { d.root.visible = false; fields.release(d) }
      return
    }
    const pose = friendPose(shown, d.pose), { size, reach } = frame.view
    friendPosedAt = shown
    d.x = nearX(frame, pose.x); d.z = nearZ(frame, pose.z)
    d.root.position.set(d.x, pose.y, d.z); d.root.rotation.y = pose.yaw
    const d2 = fromEye2(frame, d.x, pose.y, d.z)
    d.root.visible = d2 < (DOLPHIN_FAR * reach) ** 2
    if (!d.root.visible) { fields.release(d); return }
    hulls.length = 0
    for (const v of frame.vehicles) if (!v.onFoot) hulls.push(v)
    aside.t = frame.t; aside.dt = frame.dt; aside.now = frame.now; aside.view = frame.view
    fields.sync(d, DOLPHIN_FIELD, d.x, pose.y, d.z, pose.yaw, aside, mobile || d2 > 55 * 55)
    d.root.userData.level = levelAt(frame, d2, DOLPHIN_NEAR, DOLPHIN_MID)
    d.d2 = d2
    const glance = .3 * company.gaze(shown, looked)
    if (glance) visitor.set(d.x + wrapCoord(looked.x - d.x, size), plan.sea.sea - .3, d.z + wrapCoord(looked.z - d.z, size))
    poseDolphin(d.root, d.joints, pose, round.members[0], shown, d.x, d.z, { carry: 0, glance, visitor: glance ? visitor : undefined })
  }

  function update(frame: SeaFrame, current: TropicSeaPlan) {
    if (current !== plan) {
      hide()
      plan = current
      podRadius = radiusOf(plan.dolphins)
      ride = new BowRide(data.seed ^ 0x1863)
      visit = new Visit(data.seed ^ 0x2863, DOLPHIN_LENGTH * 0.5)
      turtles.forEach((t, i) => { t.visit = new Visit(data.seed ^ (0x3863 + i), TURTLE_HALF) })
    }
    if (!seaSettled()) { hide(); return }
    const { dt, view: eye, people, vehicles } = frame
    const { reach, size } = eye
    const { sea } = plan
    shown = frame.t
    updateFriend(frame)

    const pod = plan.dolphins
    if (pod.members.length) {
      podCentreAt(pod, shown, centre)
      const cx = nearX(frame, centre.x), cz = nearZ(frame, centre.z)
      const podEye2 = (cx - eye.x) ** 2 + (cz - eye.z) ** 2
      const podFar = DOLPHIN_FAR * reach + podRadius
      let podLive = podEye2 <= podFar * podFar || ride.weight > 0 || visit.weight > 0
      if (!podLive) {
        const vLimit2 = (BOW_RIDE.notice + podRadius) ** 2
        for (let i = 0; i < vehicles.length; i++) {
          const v = vehicles[i]
          const dx = wrapCoord(v.x - centre.x, size), dz = wrapCoord(v.z - centre.z, size)
          if (dx * dx + dz * dz <= vLimit2) { podLive = true; break }
        }
      }
      if (!podLive) {
        const pLimit2 = (VISIT.reach + podRadius) ** 2
        for (let i = 0; i < people.length; i++) {
          const p = people[i]
          const dx = wrapCoord(p.x - centre.x, size), dz = wrapCoord(p.z - centre.z, size)
          if (dx * dx + dz * dz <= pLimit2) { podLive = true; break }
        }
      }
      if (!podLive) {
        dolphinsPosedAt = NaN
        if (dolphinsActive) {
          for (const [m, d] of dolphins.entries()) {
            if (!atSea(m)) continue
            d.root.visible = false
            d.above = NaN
            d.leaping = d.near = false
            d.facing.reset()
            fields.release(d)
          }
          strand.visible = false
          dolphinsActive = false
        }
      } else {
        dolphinsActive = true
        dolphinsPosedAt = shown
        ride.update(dt, sea, centre.x, centre.z, vehicles, clear)
        const first = podPose(pod, sea, 0, shown, dolphins[0].pose)

        visit.update(dt, sea, first.x, first.z, people, first.air > 0 || first.upright > 0 || ride.weight > 0, clear)
        // Keep the last target through a paused frame and the end of a visit.
        if (dt > 0 && visit.guest >= 0) {
          for (const p of people) if (p.id === visit.guest) guest.set(p.x, p.y, p.z)
        }
        // The one by the beach takes no part in the game with the seaweed.
        const passed = podPassAt(pod, shown), pass = passed && atSea(passed.from) && atSea(passed.to) ? passed : null
        // Curl the flipper as the strand comes into reach and open it as
        // the strand slips away. Both holders share the transfer in between.
        const grip = pass ? smoothStep(pass.u / 0.12) * smoothStep((1 - pass.u) / 0.12) : 0
        const transfer = pass ? smoothStep((pass.u - 0.4) / 0.2) : 0
        for (let m = 0; m < dolphins.length; m++) {
          if (!atSea(m)) continue
          const d = dolphins[m], member = pod.members[m]
          if (!member) { d.root.visible = false; fields.release(d); continue }
          const pose = m === 0 ? first : podPose(pod, sea, m, shown, d.pose)
          ride.apply(pose, sea, m, pod.members.length, clear)
          if (m === 0) visit.apply(pose, sea, shown, clear)
          // The image nearest the camera across the world's seam.
          d.x = nearX(frame, pose.x)
          d.z = nearZ(frame, pose.z)
          // Placed even when out of range, so anything that follows it (a camera, a mark) can find it.
          d.root.position.set(d.x, pose.y, d.z); d.root.rotation.y = pose.yaw
          const d2 = fromEye2(frame, d.x, pose.y, d.z)
          d.root.visible = d2 < (DOLPHIN_FAR * reach) ** 2
          // A leap throws water as the body leaves the sea and again as it goes back in: the
          // game's own splash for a body of this size (crown, mist and a ring on the surface),
          // the one a whale shark's breach uses. Never on a held frame or after a jump in time.
          const above = pose.y - sea.sea
          if (d.root.visible && dt > 0 && dt < 0.2 && (pose.air > 0 || d.leaping) && Number.isFinite(d.above) && (above > 0) !== (d.above > 0)) {
            const rate = (above - d.above) / dt
            splashAt.set(d.x, sea.sea, d.z)
            const horizontal = Math.sqrt(Math.max(0, pose.speed ** 2 - rate ** 2))
            splashVelocity.set(pose.hx * horizontal, rate, pose.hz * horizontal)
            // A flat landing presents the broad flank, a dive only the head.
            const beam = rate < 0 ? DOLPHIN_BEAM * (1 + Math.cos(pose.pitch) ** 4) : DOLPHIN_BEAM
            bodySplash(game, splashAt, splashVelocity, beam, DOLPHIN_MASS)
          }
          if (d.root.visible && dt > 0) {
            d.above = above
            d.leaping = pose.air > 0
          }
          if (!d.root.visible) { d.above = NaN; d.facing.reset(); fields.release(d); continue }
          fields.sync(d, DOLPHIN_FIELD, d.x, pose.y, d.z, pose.yaw, frame, mobile || d2 > 55 * 55)
          d.root.userData.level = levelAt(frame, d2, DOLPHIN_NEAR, DOLPHIN_MID)
          d.d2 = d2
          const carry = pass?.from === m ? grip * (1 - transfer) : pass?.to === m ? grip * transfer : 0
          // A glance at whoever is being visited, by the one doing the visiting.
          const glance = m === 0 ? 0.3 * visit.weight : 0
          if (glance) visitor.set(d.x + wrapCoord(guest.x - d.x, size), guest.y, d.z + wrapCoord(guest.z - d.z, size))
          // Standing up to look, it turns side on and a little past to the nearest hull (or the eye,
          // with none about), so its eye, beak and grey cape are what is seen and not a white belly.
          let face = 0
          if (pose.upright > 0) {
            // The bearing to it in the sense of `rotation.y`, turned to and not jumped to when what
            // is nearest changes (a second hull arriving used to spin a standing dolphin in a frame),
            // and the belly turned well away from it.
            const bearing = lookBearing(pose.x, pose.z, size, vehicles, SPYHOP_NOTICE, eye.x - d.x, eye.z - d.z)
            face = d.facing.toward(bearing, SPYHOP_ROLL, dt) + SPYHOP_TURN - pose.yaw
            face -= Math.round(face / (2 * Math.PI)) * 2 * Math.PI
          } else d.facing.reset()
          poseDolphin(d.root, d.joints, pose, member, shown, d.x, d.z, { carry, glance, face, visitor: glance ? visitor : undefined })
        }
        // At most `NEAR_DOLPHINS` of the pod are drawn at the near level at once, the nearest ones;
        // the rest of a close pod are at the middle level, which is one draw and a third of the
        // triangles. One already near counts as a little closer than it is, so two at much the same
        // distance do not swap back and forth.
        let nearCount = 0
        for (const d of dolphins) { if (!(d.root.visible && d.root.userData.level === 0)) d.near = false; else nearCount++ }
        while (nearCount > NEAR_DOLPHINS) {
          let far: Dolphin | undefined, farthest = -1
          for (const d of dolphins) {
            if (!(d.root.visible && d.root.userData.level === 0)) continue
            const counted = d.d2 * (d.near ? NEAR_KEEP : 1)
            if (counted > farthest) { farthest = counted; far = d }
          }
          if (!far) break
          far.root.userData.level = 1; far.near = false; nearCount--
        }
        for (const d of dolphins) if (d.root.visible && d.root.userData.level === 0) d.near = true
        // The strand rides under its holder's flipper and crosses to the next in the middle of the hand-over.
        const from = pass ? dolphins[pass.from] : undefined, to = pass ? dolphins[pass.to] : undefined
        strand.visible = Boolean(pass && from?.root.visible && to?.root.visible)
        if (pass && from && to && strand.visible) {
          const u = transfer
          holdPoint(from, hold0); holdPoint(to, hold1)
          strand.position.set(hold0.x + (hold1.x - hold0.x) * u, hold0.y + (hold1.y - hold0.y) * u, hold0.z + (hold1.z - hold0.z) * u)
          const yaw0 = from.pose.yaw, turn = Math.atan2(Math.sin(to.pose.yaw - yaw0), Math.cos(to.pose.yaw - yaw0))
          strand.rotation.set(0, yaw0 + turn * u, 0.25 * Math.sin(shown * 1.3))
          // Picked up small and let go small: it never pops into a flipper.
          strand.scale.setScalar(Math.max(0.001, grip))
          strand.userData.level = Math.max(from.root.userData.level ?? 0, to.root.userData.level ?? 0)
        }
      }
    } else if (dolphinsActive) {
      for (const [m, d] of dolphins.entries()) if (atSea(m)) { d.root.visible = false; fields.release(d) }
      strand.visible = false
      dolphinsActive = false
      dolphinsPosedAt = NaN
    }

    const turtleFar = TURTLE_FAR * reach + 14
    const turtleFar2 = turtleFar * turtleFar
    const turtleVisit2 = (VISIT.reach + 14) ** 2
    for (let i = 0; i < turtles.length; i++) {
      const turtle = turtles[i], round = plan.turtles[i], member = round?.members[0]
      if (!round || !member) {
        if (turtle.root.visible) { turtle.root.visible = false; fields.release(turtle) }
        turtle.posedAt = NaN
        continue
      }
      podCentreAt(round, shown, centre)
      const tx = nearX(frame, centre.x), tz = nearZ(frame, centre.z)
      let live = (tx - eye.x) ** 2 + (tz - eye.z) ** 2 <= turtleFar2 || turtle.visit.weight > 0
      if (!live) {
        for (let j = 0; j < people.length; j++) {
          const p = people[j]
          const dx = wrapCoord(p.x - centre.x, size), dz = wrapCoord(p.z - centre.z, size)
          if (dx * dx + dz * dz <= turtleVisit2) { live = true; break }
        }
      }
      if (!live) {
        turtle.posedAt = NaN
        if (turtle.root.visible) { turtle.root.visible = false; fields.release(turtle) }
        continue
      }
      turtle.posedAt = shown
      const pose = podPose(round, sea, 0, shown, turtle.pose)
      turtle.visit.update(dt, sea, pose.x, pose.z, people, pose.breath > 0, clear)
      if (dt > 0 && turtle.visit.guest >= 0) {
        for (const p of people) if (p.id === turtle.visit.guest) turtle.guest.set(p.x, p.y, p.z)
      }
      turtle.visit.apply(pose, sea, shown, clear)
      turtle.x = nearX(frame, pose.x)
      turtle.z = nearZ(frame, pose.z)
      turtle.root.position.set(turtle.x, pose.y, turtle.z); turtle.root.rotation.y = pose.yaw
      const d2 = fromEye2(frame, turtle.x, pose.y, turtle.z)
      turtle.root.visible = d2 < (TURTLE_FAR * reach) ** 2
      if (!turtle.root.visible) { fields.release(turtle); continue }
      fields.sync(turtle, TURTLE_FIELD, turtle.x, pose.y, turtle.z, pose.yaw, frame, mobile || d2 > 45 * 45)
      turtle.root.userData.level = levelAt(frame, d2, TURTLE_NEAR, TURTLE_MID)
      const glance = .5 * turtle.visit.weight
      if (glance) visitor.set(turtle.x + wrapCoord(turtle.guest.x - turtle.x, size), turtle.guest.y,
        turtle.z + wrapCoord(turtle.guest.z - turtle.z, size))
      poseTurtle(turtle.root, turtle.joints, pose, member, shown, turtle.x, turtle.z, { glance, visitor: glance ? visitor : undefined })
    }
  }

  // The first Search can arrive before the first pose. Later, use the live
  // pose even off camera, including a bow ride or a turn round a visitor.
  const asked = newSwimPose()
  const location = (i: number, turtle: boolean) => {
    const swimmer = turtle ? turtles[i] : dolphins[i]
    const valid = Number.isFinite(shown) && (turtle ? turtles[i].posedAt === shown : dolphinsPosedAt === shown)
    if (valid) return swimmer.pose
    const at = Number.isFinite(shown) ? shown : dayNow()
    return podPose(turtle ? plan.turtles[i] : plan.dolphins, plan.sea, turtle ? 0 : i, at, asked)
  }
  const friendNow = () => Number.isFinite(shown) && friendPosedAt === shown ? friend.pose : friendPose(Number.isFinite(shown) ? shown : dayNow(), asked)
  const mark: WildlifeMark = { x: 0, z: 0, heading: 0, kind: 'dolphin', groupId: 0x863 }
  const unmark = registerWildlifeMarkSource(emit => {
    if (!(faunaRange.value > 0) || !seaSettled()) return
    mark.groupId = 0x863
    for (let i = 0; i < plan.dolphins.members.length; i++) {
      if (!atSea(i)) continue
      const p = location(i, false)
      mark.x = p.x; mark.z = p.z; mark.heading = p.yaw
      emit(mark)
    }
    if (!friendRound()) return
    const p = friendNow()
    mark.x = p.x; mark.z = p.z; mark.heading = p.yaw; mark.groupId = 0x2050
    emit(mark)
  })
  showCompany(company)
  return {
    update, hide,
    dispose() { unmark(); charting = undefined; if (activeCompany === company) showCompany() },
    coatSight: kind => kind === 'spinner-dolphins' || kind === 'bay-dolphin' ? DOLPHIN_FAR : kind === 'green-turtles' ? TURTLE_FAR : 0,
    visit(report) {
      if (!seaSettled()) return
      const { size } = data
      for (let i = 0; i < plan.dolphins.members.length; i++) {
        if (!atSea(i)) continue
        const p = location(i, false)
        report(wrapCoord(p.x, size), p.y, wrapCoord(p.z, size), DOLPHIN_LENGTH / 2, 4,
          'spinner-dolphins', 'spinner dolphins', true, BOW_RIDE.notice)
      }
      if (friendRound()) {
        const p = friendNow()
        report(wrapCoord(p.x, size), p.y, wrapCoord(p.z, size), DOLPHIN_LENGTH / 2, 4, 'bay-dolphin', 'a spinner dolphin', true, DOLPHIN_COMPANY.near)
      }
      for (let i = 0; i < plan.turtles.length; i++) {
        const p = location(i, true)
        report(wrapCoord(p.x, size), p.y, wrapCoord(p.z, size), TURTLE_HALF, 3.4,
          'green-turtles', 'a green sea turtle', true, VISIT.reach)
      }
    },
    whereabouts(animal, t, current) {
      if (animal === 'bay-dolphin') {
        if (!current.bay || !Number.isFinite(t)) return
        const { x, y, z, hx, hz } = friendPose(t, asked)
        return { x: wrapCoord(x, data.size), y, z: wrapCoord(z, data.size), hx, hz }
      }
      const one = memberOf(animal, 'dolphin'), other = memberOf(animal, 'turtle')
      if (one !== undefined || other !== undefined) {
        // The links' own names: any of the pod, or any of the turtles, each with its whole round to itself.
        const round = one !== undefined ? current.dolphins : current.turtles[other!], member = round?.members[one ?? 0]
        if (!member || one === BAY_DOLPHIN && current.bay || !Number.isFinite(t)) return
        const place = (m: number) => {
          const { x, y, z, hx, hz } = podPose(round, current.sea, m, t, asked)
          return { x: wrapCoord(x, data.size), y, z: wrapCoord(z, data.size), hx, hz }
        }
        const tall = (one !== undefined ? DOLPHIN_TALL : TURTLE_TALL) * member.scale, at = place(one ?? 0), lens = one !== undefined ? DOLPHIN_LENS : TURTLE_LENS
        const stop = round.stops[0] ?? { x: round.path.xz[0], z: round.path.xz[1] }
        return {
          ...at, y: at.y - tall / 2, tall, long: (one !== undefined ? DOLPHIN_LENGTH : TURTLE_HALF * 2) * member.scale,
          ...(one !== undefined ? { herd: round.members.map((_, m) => m).filter(m => m !== one && !(m === BAY_DOLPHIN && current.bay)).map(place) } : {}),
          film: { back: aspect => aspect < 1 ? lens.phone : lens.wide, sides: [1.1, -1.1, .8, -.8, 1.5, -1.5], up: other !== undefined ? .7 : .15, shore: { x: wrapCoord(stop.x, data.size), z: wrapCoord(stop.z, data.size) } },
          about: () => ({ home: at.x, hour: 12, way: [] }),
        }
      }
      const pod = animal === 'spinner-dolphins' ? current.dolphins : animal === 'green-turtles' ? current.turtles[0] : undefined
      if (!pod?.members.length || !Number.isFinite(t)) return
      const { x, y, z, hx, hz } = podPose(pod, current.sea, 0, t, asked)
      return { x: wrapCoord(x, data.size), y, z: wrapCoord(z, data.size), hx, hz }
    },
  }
}


const hold0 = { x: 0, y: 0, z: 0 }, hold1 = { x: 0, y: 0, z: 0 }
const splashAt = new THREE.Vector3(), splashVelocity = new THREE.Vector3()
const smoothStep = (u: number): number => { const c = u < 0 ? 0 : u > 1 ? 1 : u; return c * c * (3 - 2 * c) }

/** The world point a dolphin holds the strand at: under its left flipper, turned by its heading. */
function holdPoint(d: Dolphin, out: { x: number; y: number; z: number }): void {
  const s = d.root.scale.x, hx = d.pose.hx, hz = d.pose.hz
  out.x = d.x + (hx * STRAND_HOLD.x - hz * STRAND_HOLD.z) * s
  out.y = d.pose.y + STRAND_HOLD.y * s
  out.z = d.z + (hz * STRAND_HOLD.x + hx * STRAND_HOLD.z) * s
}
