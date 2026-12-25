/**
 * The Mire sea's residents (issue #863): mire walkers, mud hoppers and glowing fry.
 *
 * - A mire walker is a small soft animal with feathery gills. It walks the bed on four legs,
 *   opposite corners together, floats up now and then for a gulp of air, and drifts back down
 *   with its legs spread like a parachute.
 * - Mud hoppers sit in a hand's depth of water with only their eyes out, hop in short arcs
 *   from perch to perch, and after some landings hold the back fin up like a little flag, as
 *   one greets another. The flag follows the plan, never the player.
 * - Glowing fry hang in slow clouds low in the shallows. They give off a faint light of their
 *   own that comes up at dusk, each twinkling on its own beat, and open round a hull.
 *
 * Real behaviour used: axolotls rise to gulp air and sink back; mudskippers skip between
 * perches and raise the dorsal fin to one another.
 *
 * The thin fins straddle the waterline. Each membrane draws on both sides of the water
 * at close range and folds into the opaque body draw at a distance.
 */
import * as THREE from 'three/webgpu'
import { smooth } from '../worldFauna/sculpt'
import { mireFins } from './mireFins'
import { hourWhere } from '../../sky/hourWhere'
import type { TerrainData } from '../../terrain/generate'
import type { Dweller, Hopper } from '../swim/plan'
import { HOP_SECONDS, dwellerPose, gulpAt, hopperPose, newSwimPose, nightShare, PERCH_UNDER, type SwimPose } from '../swim/pose'
import {
  fryGeometry, mireWalkerJoints, mireWalkerSkin, mudHopperJoints, mudHopperSkin,
  type MireWalkerJoints, type MudHopperJoints,
} from './models'
import { MEET_SMALL, swimWhereabouts } from '../meet'
import { fromEye2, levelAt, mountSeaFamily, nearX, nearZ, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaFrame, type SeaStage } from './family'
import { placeRoot } from './rigs'
import { ReefSchools, createReefFishMaterial, type ReefFishModel } from './schools'
import { MIRE_WALKERS, MUD_HOPPERS, WALKER_GULP, isMireSea, planMireSea, type MireSeaPlan } from './worlds'

/** Distances (metres, before fauna.range) each is drawn near, middle, and at all. */
const WALKER_NEAR = 3.5, WALKER_MID = 11, WALKER_FAR = 55
const HOPPER_NEAR = 3, HOPPER_MID = 9, HOPPER_FAR = 45
const FRY_NEAR = 6, FRY_MID = 16, FRY_FAR = 50
/** A fry's length, and its glow by day and by night. */
const FRY_LENGTH = 0.03
const FRY_GLOW_DAY = 0.25, FRY_GLOW_NIGHT = 2.2
/** How far off the bed a walker carries itself. */
const WALKER_HOVER = 0.03
const walkerTurn = new THREE.Quaternion(), walkerPalm = new THREE.Vector3()

interface Walker { root: THREE.Group; joints: MireWalkerJoints; fin: THREE.Mesh; pose: SwimPose; x: number; z: number }
interface HopperBody { root: THREE.Group; joints: MudHopperJoints; fin: THREE.Mesh; pose: SwimPose; x: number; z: number }

/**
 * A mire walker for one frame. `rise` is 0 on the bed and 1 at the surface; `sinking` peaks
 * in the middle of the drift back down, when the legs are spread widest.
 */
export function poseWalker(root: THREE.Object3D, j: MireWalkerJoints, pose: SwimPose, d: Dweller, t: number, x: number, z: number, rise: number, sinking: number): void {
  const air = smooth(rise,0,.15), ground = 1-air
  const climbing = sinking > 0 ? 0 : 4*rise*(1-rise)
  const walking = Math.min(1,pose.speed/.12)*ground
  const cycles = 2.2*t + (d.seed & 255)/256
  const phase = 2*Math.PI*cycles
  placeRoot(root,pose,x,z,.9*climbing - .15*sinking + .65*walking*pose.pitch, .12*sinking*Math.sin(t*1.3+d.seed))
  root.scale.setScalar(d.scale)
  const height = Math.max(.023,(.02+WALKER_HOVER*pose.away)/d.scale)
  j.body.position.y = ground*(height-(.02+WALKER_HOVER*pose.away)/d.scale)
  const sway = .10*walking*Math.sin(phase)
  j.body.rotation.y = sway
  j.spine[1].rotation.y = -.65*sway
  j.head.rotation.set(0,-.35*sway,.24*smooth(rise,.94,1)+.044*Math.sin(t*.9))
  for (let k=3;k<j.spine.length;k++) {
    const delay = k-2
    j.spine[k].rotation.y = -(.09+.045*delay)*walking*Math.sin(phase-.85*delay)
      + .34*climbing*Math.sin(t*7-.83*delay) + .046*Math.sin(t*1.7-.75*delay)
  }
  // Diagonal feet share a beat. The palm moves back at track speed
  // throughout stance. In the air the limbs fan out for the descent.
  for (const leg of j.legs) {
    const { arm,tip,side,fore } = leg
    const beat = cycles + (fore === (side < 0) ? 0 : .5)
    const u = beat-Math.floor(beat), swing = Math.max(0,2*u-1)
    const step = (.25-u + smooth(swing,0,1))*Math.min(.20,pose.speed)*ground/(2.2*d.scale)
    const lift = .011*walking*Math.sin(Math.PI*swing)**2
    const spread = .022*sinking+.011*climbing+.012*(1-pose.away)*ground
    arm.rotation.set(-side*spread*18, side*(step*22 - .23*climbing), 0)
    // Undo the shoulder's sway at the toes, so the foot stays square
    // while the elbow opens and closes above it.
    const palmX = leg.x + (fore ? .01 : 0)
    const px = palmX+step-.009*climbing, pz = side*(.047+spread)
    tip.position.set(px*Math.cos(sway)-pz*Math.sin(sway),
      -.047+ground*(.049-height)+lift+.026*sinking+.015*climbing,
      px*Math.sin(sway)+pz*Math.cos(sway))
    tip.quaternion.copy(arm.quaternion).invert()
    tip.position.sub(arm.position).applyQuaternion(tip.quaternion)
    tip.quaternion.multiply(walkerTurn.copy(j.body.quaternion).invert())
    walkerPalm.set(palmX-leg.x-(fore ? -.008 : .008),-.022,side*.012)
    tip.position.sub(walkerPalm.applyQuaternion(tip.quaternion))
  }
  for (let i=0;i<j.gills.length;i++) {
    const s = i<3 ? -1 : 1, k = i%3
    const beat = (t + (d.seed&255)*.033 - k*.047 - .056*s)%4.7
    const flick = smooth(beat,0,.084)*(1-smooth(beat,.084,.39))
    const wave = .14*Math.sin(1.7*t+(d.seed&63)-k*.52+s*.21)
    j.gills[i].rotation.set(s*(-wave+.29*flick-.22*sinking),-s*(.15*flick+.32*sinking),.26*flick)
  }
}

/** A mud hopper for one frame: the tail kicks through a hop, the fins brace on a perch, the flag goes up. */
export function poseHopper(root: THREE.Object3D, j: MudHopperJoints, pose: SwimPose, h: Hopper, t: number, x: number, z: number): void {
  const slot = (t+h.lag)/h.every
  const launch = (slot-Math.floor(slot)-1)*h.every + HOP_SECONDS
  const { air, upright } = pose
  // Wind the tail against the mud, then throw the curve down to the fan.
  const load = smooth(launch,-.33,-.04)*(1-smooth(launch,-.04,.14))
  const kick = Math.sin(Math.PI*smooth(launch,0,.27))
  const turn = smooth(launch,-1.6,-1.29)*(1-smooth(launch,-.53,-.23))
  const lean = Math.sin(13*launch)*turn
  placeRoot(root,pose,x,z,.24*(1-air)+pose.pitch*smooth(air,0,.52)-.12*load,.11*lean)
  root.scale.setScalar(h.scale)
  const sign = h.seed&1 ? 1 : -1
  for (let i=2;i<j.spine.length;i++) {
    const delay = i-2
    j.spine[i].rotation.set(0, .08*Math.sin(t*1.65+h.seed-delay*.65)
      + sign*(.39*load - (.22+.12*delay)*kick),.17*load-.21*kick)
  }
  const gaze = t/2.3 + (h.seed&15), k = Math.floor(gaze)
  const glance = (i: number) => ((i*7+(h.seed&7))%5-2)*.11
  j.head.rotation.set(0, THREE.MathUtils.lerp(glance(k-1),glance(k),smooth(gaze-k,0,.21))*(1-air),.06)

  // Prop the body on bent fins. Step them in turn to face the next perch,
  // then stream both blades back during the hop.
  for (let i=0;i<2;i++) {
    const side = i ? 1 : -1, arm = j.arms[i]
    const lift = Math.max(0,side*lean)
    arm.arm.rotation.set(-side*(.33*lift+.28*air),.43*turn*Math.cos(13*launch)-side*.88*air,-.31*load)
    arm.tip.rotation.set(side*(.17*lift-.38*air),-side*.4*air,-.18+.26*load)

    // The wet globe slides into the socket. Its partner closes a beat later.
    const blinkTime = (t+(h.seed&127)*.13-.19*i)%3.8
    const blink = smooth(blinkTime,0,.058)*(1-smooth(blinkTime,.097,.21))
    const dip = .0118*blink + .0027*air
    j.eyes[i].position.set(.013-.002*blink,.02-dip+.0008*Math.sin(t*3+h.seed+i),side*.008)
  }
  // The sail is sculpted upright. Positive pitch sweeps its rays aft.
  for (let i=0;i<j.rays.length;i++) {
    const lift = upright*(1-.32*i*(1-upright))
    j.rays[i].rotation.set(.08*lift*Math.sin(8*t-i*.7),0,1.29*(1-lift))
  }
}

// Use the same height for the animal and the camera that visits it. The
// general swimmer clearance would leave the mouth 14 cm short of the air.
function walkerAt(d: Dweller, p: MireSeaPlan, t: number, pose: SwimPose) {
  dwellerPose(d, p.bed, WALKER_HOVER, t, pose)
  const gulp = gulpAt(d.seed, t, WALKER_GULP.every, WALKER_GULP.up, WALKER_GULP.down)
  // With the chin tipped up the lip clears the centre by 3 to 8 mm.
  pose.y += (p.sea.sea - .002 * d.scale - pose.y) * gulp.share
  return gulp
}

function hopperAt(h: Hopper, sea: number, t: number, pose: SwimPose) {
  hopperPose(h, sea, t, pose)
  // Scale the depth of the perch with the fish. Even the smallest pair
  // of eyes should break the surface between blinks.
  pose.y += PERCH_UNDER * (1 - h.scale) * (1 - pose.air)
  return pose
}

function build(stage: SeaStage, plan: MireSeaPlan): SeaCast<MireSeaPlan> {
  const { group, coat, mobile } = stage
  const fins = mireFins(coat)
  const walkers: Walker[] = []
  for (let i = 0; i < MIRE_WALKERS.count; i++) {
    const root = new THREE.Group()
    root.name = `Mire walker ${i}`
    root.visible = false
    group.add(root)
    const joints = mireWalkerJoints(root, 1)
    const { fin } = coat.batch!.alike(mireWalkerSkin, () => mireWalkerSkin(coat,joints,fins))
    walkers.push({ root, joints, fin, pose: newSwimPose(), x: 0, z: 0 })
  }
  const hoppers: HopperBody[] = []
  for (let i = 0; i < MUD_HOPPERS.groups * MUD_HOPPERS.hoppers; i++) {
    const root = new THREE.Group()
    root.name = `Mud hopper ${i}`
    root.visible = false
    group.add(root)
    const joints = mudHopperJoints(root, 1)
    const { fin } = coat.batch!.alike(mudHopperSkin, () => mudHopperSkin(coat,joints,fins))
    hoppers.push({ root, joints, fin, pose: newSwimPose(), x: 0, z: 0 })
  }
  const fryMaterial = createReefFishMaterial(mobile, 'glowing-fry')
  const near = fryGeometry(0), far = fryGeometry(1)
  const model: ReefFishModel = { levels: [near, far, far], length: FRY_LENGTH }
  let fry = new ReefSchools(group, [plan.fry], [model], fryMaterial, ['Mire fry'])
  let fryOf = plan

  return {
    whereabouts(animal, t, p) {
      if (animal === 'mud-hopper') {
        // At the water's edge with its eyes out: met from the shore beside it, near to, and not from a boat.
        const hopper = p.hoppers.groups[0]?.hoppers[0]
        if (!hopper || hopper.perches.length < 4) return undefined
        const pose = hopperAt(hopper, p.sea.sea, t, newSwimPose())
        return Number.isFinite(pose.x + pose.y + pose.z) ? { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, keep: MEET_SMALL } : undefined
      }
      const first = p.walkers.dwellers[0]
      if (animal !== 'mire-walker' || !first) return undefined
      const pose = newSwimPose()
      walkerAt(first, p, t, pose)
      return swimWhereabouts(pose)
    },
    hide(): void {
      for (const w of walkers) w.root.visible = false
      for (const h of hoppers) h.root.visible = false
      fry.update(0, { x: 0, y: 0, z: 0, size: stage.data.size, reach: 0 }, [])
    },
    update(frame: SeaFrame, p: MireSeaPlan): void {
      if (p !== fryOf) {
        fry.dispose()
        fry = new ReefSchools(group, [p.fry], [model], fryMaterial, ['Mire fry'])
        fryOf = p
      }
      const sea = p.sea, reach = frame.view.reach
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i], d = p.walkers.dwellers[i]
        if (!d) { w.root.visible = false; continue }
        const pose = w.pose
        const { share: rise, sinking } = walkerAt(d, p, frame.t, pose)
        w.x = nearX(frame, pose.x); w.z = nearZ(frame, pose.z)
        w.root.position.set(w.x, pose.y, w.z); w.root.rotation.y = pose.yaw
        const d2 = fromEye2(frame, w.x, pose.y, w.z)
        w.root.visible = d2 < (WALKER_FAR * reach) ** 2
        if (!w.root.visible) continue
        w.root.userData.level = levelAt(frame, d2, WALKER_NEAR, WALKER_MID)
        w.fin.visible = w.root.userData.level !== 2
        poseWalker(w.root, w.joints, pose, d, frame.t, w.x, w.z, rise, sinking)
      }
      let n = 0
      for (const g of p.hoppers.groups) for (const h of g.hoppers) {
        const body = hoppers[n++]
        if (!body) break
        const gx = nearX(frame, g.x), gz = nearZ(frame, g.z)
        const d2 = fromEye2(frame, gx, sea.sea, gz)
        body.root.visible = d2 < (HOPPER_FAR * reach) ** 2
        if (!body.root.visible) { body.root.position.set(gx, sea.sea, gz); continue }
        const pose = hopperAt(h, sea.sea, frame.t, body.pose)
        body.x = nearX(frame, pose.x); body.z = nearZ(frame, pose.z)
        body.root.userData.level = levelAt(frame, d2, HOPPER_NEAR, HOPPER_MID)
        body.fin.visible = body.root.userData.level !== 2
        poseHopper(body.root, body.joints, pose, h, frame.t, body.x, body.z)
      }
      for (; n < hoppers.length; n++) hoppers[n].root.visible = false
      // The fry's own light comes up with the dusk. It is the hour over their own water, the same for every player.
      if (fryMaterial.glow) fryMaterial.glow.value = FRY_GLOW_DAY + (FRY_GLOW_NIGHT - FRY_GLOW_DAY) * nightShare(hourWhere(p.fry.schools[0]?.path.xz[0] ?? 0, frame.view.size, frame.t))
      fry.update(frame.t, frame.view, frame.bodies, FRY_NEAR, FRY_MID, FRY_FAR)
    },
    visit(visit): void {
      for (const w of walkers) if (w.root.visible) visit(w.x, w.pose.y, w.z, 0.2, 2, 'mire-walkers', 'a mire walker', true)
      for (const h of hoppers) if (h.root.visible) visit(h.x, h.pose.y, h.z, 0.1, 1.6, 'mud-hoppers', 'mud hoppers', true)
    },
    *meshes() { yield* fry.meshes; yield fins.sample },
    dispose(): void {
      fins.dispose()
      fry.dispose()
      near.dispose(); far.dispose()
      fryMaterial.dispose()
    },
  }
}

export type MireSeaHandle = SeaFamilyHandle<MireSeaPlan>

export function createMireSeaFauna(ctx: SeaFamilyContext): MireSeaHandle {
  return mountSeaFamily(ctx, 'Mire sea fauna', planMireSea, build)
}

/** The Mire sea's family, for the cast list (`creatures/cast.ts`). */
export const MIRE_SEA_FAMILY = {
  id: 'mire-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => isMireSea(data),
  create: (ctx: SeaFamilyContext): MireSeaHandle => createMireSeaFauna(ctx),
} as const
