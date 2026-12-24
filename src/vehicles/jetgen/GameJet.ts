import * as THREE from 'three/webgpu'
import { retire } from '../../core/retire'
import { MK2_EYE, MK2_FITTINGS, JET_AIRFRAMES } from './shipped'
import { JetPlume } from './JetPlume'
import { NextJet } from './NextJet'
import { jetSilhouetteGeometry, jetSilhouettePaint } from './JetSilhouette'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { detailLevel, registerVehicleDetail } from '../skins/mergeStatic'
import { markReducedShowroomDetail } from '../skins/showroom'
import { jetScale } from './size'
import { defineParam } from '../../../shared/params'
import { jetNacelleVector, jetVectorEase } from './JetPlume'
import { criticalEase, type Eased } from '../damp'
import { fxLuminousEnergy, jetTailFold } from '../../../shared/previewParams'
import { pickEnergyTint } from '../effects/energyTint'

/**
 * How far the moving parts swing at full stick, as a multiple of the original's 20 degrees
 * (VhiclJet.cs 161): the tail ring's control surfaces, the main thruster's petals and the boom
 * thrusters' collars. Visual only; the forces are the original's whatever this is. Above 1 the
 * look exceeds the physical vector, so it reads at chase-camera distance.
 */
export const jetArticulation = defineParam<number>({ id: 'jet.articulation', label: 'Thruster and vane movement (look)', group: 'Jet', scope: 'client', default: 1.5, min: 0, max: 2, step: .05 })
export const jetAirframe = defineParam<number>({ id: 'jet.airframe', label: 'Jet airframe (next build)', group: 'Jet', scope: 'client', default: 0, min: 0, max: 3, step: 1, choices: [0, 1, 2, 3] })
export const jetPlumeFeather = defineParam<number>({ id: 'jet.plumeFeather', label: 'Study exhaust softness', group: 'Jet', scope: 'client', default: 1, min: 0, max: 1, step: .05 })
// A study link must select the design before the first parked Jet is built.
const study = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('study1065')
if (study && /^[0-3]$/.test(study)) jetAirframe.value = Number(study)
/** 20 degrees, the original's nozzle limit, in radians. */
const FULL_TRAVEL = .35

type Level = 0 | 1 | 2

/**
 * The approved Mk2: close cockpit model, two gear poses at medium distance, one far outline.
 *
 * Each level is generated the first time it is shown, not when the jet is created. The player's
 * own jet only ever shows the close model, and a jet that spawns far away may never need it, so
 * building all three up front doubled the spawn cost (about 10 ms against 5 ms, measured warm
 * in Node) and held geometry on the GPU that was never drawn. Hidden levels also do no per-frame
 * work: the close model's gear vertices are only moved while it is the level on screen.
 */
export class GameJet {
  readonly object = new THREE.Group()
  readonly design: typeof JET_AIRFRAMES[number]
  /** Uniform scale from the design to jet.length (./size.ts), applied to the whole model. */
  readonly size = jetScale()
  /** The pilot's eye in the jet's frame, at this size. Known without building the close model. */
  readonly eye = new THREE.Vector3(...MK2_EYE).multiplyScalar(this.size)
  /** Thrust cones behind the nozzles and under the hover ports: one draw, shown at every level. */
  readonly plume = new JetPlume(MK2_FITTINGS)
  private nearModel?: NextJet
  private readonly mediumModels: [NextJet | undefined, NextJet | undefined] = [undefined, undefined]
  private farModel?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial | THREE.MeshStandardNodeMaterial>
  private readonly farPaint = jetSilhouettePaint()
  private detachFar?: () => void
  private level: Level = 0
  private lastShownLevel = -1
  private lastShownPose = -1
  private lampLevel = 0
  private gear = 0
  private throttle = 0
  /**
   * Whether this jet's tail ring folds (jet.tailFold when the jet was made): its close and
   * medium models are then built with the ring as moving parts. Off, they are the shipped build.
   */
  readonly foldable = Number(jetTailFold.value) > 0
  /** How far the tail ring is folded away, 0 flight to 1 stowed. */
  private fold = 0
  private stowFarRing = false
  private readonly controls = new THREE.Vector3()
  /** The controls as the petals, collars and plume follow them: critically damped (jet.vectorEase). */
  private readonly steered = new THREE.Vector3()
  private readonly steering: [Eased, Eased, Eased] = [{ x: 0, v: 0 }, { x: 0, v: 0 }, { x: 0, v: 0 }]
  private body: THREE.ColorRepresentation
  private accent: THREE.ColorRepresentation
  /** The trim colour (issue 529), once one is given; the models keep their own until then. */
  private trim?: THREE.ColorRepresentation
  private detachDetail = () => {}
  private attached = false
  private portPushZero = false

  constructor(private readonly owner?: { readonly isLocal: boolean }, airframe = jetAirframe.value) {
    this.design = JET_AIRFRAMES[airframe] ?? JET_AIRFRAMES[0]
    this.body = this.design.paint
    this.accent = this.design.accent
    this.object.scale.setScalar(this.size)
    this.plume.setColor(this.accent)
    this.object.add(this.plume.mesh)
  }

  /** Close model: full cockpit, animated gear and vectoring petals. Built on first use. */
  get near(): NextJet {
    if (!this.nearModel) {
      const jet = this.nearModel = new NextJet(this.design, .6, { glow: false, tail: this.foldable, ribbon: true })
      jet.optimize()
      jet.setHeadlampLevel(this.lampLevel)
      this.adopt(jet)
    }
    return this.nearModel
  }

  /** Medium model in one of two fixed gear poses: 0 is gear up, 1 is gear down. Built on first use. */
  medium(pose: 0 | 1): NextJet {
    let jet = this.mediumModels[pose]
    if (!jet) {
      // The control surfaces, petals and boom collars still move at this distance (the owner: they
      // must show at normal play distance, which is often this level for other players' jets).
      // They cost two draws: the surfaces in one, the petals and collars in another. Neither
      // casts a shadow: the body's shadow carries the shape at 30 m and beyond, and the parts'
      // own would be two more draws per jet in the shadow pass.
      // The tail ring folds at this distance too: it is how another player's jet shows it is hovering.
      jet = this.mediumModels[pose] = new NextJet(this.design, .1, { flaps: true, glow: false, tail: this.foldable })
      jet.setGear(pose)
      if (pose === 0) jet.gear.removeFromParent()
      jet.optimize({ staticGear: true })
      for (const mesh of jet.movingParts()) mesh.castShadow = false
      markReducedShowroomDetail(jet.object)
      this.adopt(jet)
    }
    return jet
  }

  /** Far outline: one opaque draw. Built on first use. */
  get far(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial | THREE.MeshStandardNodeMaterial> {
    if (!this.farModel) {
      this.farPaint.color.set(this.body)
      const mesh = new THREE.Mesh(jetSilhouetteGeometry(false, this.design), this.farPaint)
      mesh.name = 'jet-silhouette'
      mesh.receiveShadow = true
      mesh.visible = false
      markReducedShowroomDetail(mesh)
      this.farModel = mesh
      this.object.add(this.farModel)
      if (this.attached) this.detachFar = applySharedPlainShowroom(this.farModel)
    }
    return this.farModel
  }

  /** Which levels exist so far: close, medium gear up, medium gear down, far. For tests. */
  built(): [boolean, boolean, boolean, boolean] {
    return [!!this.nearModel, !!this.mediumModels[0], !!this.mediumModels[1], !!this.farModel]
  }

  private adopt(jet: NextJet): void {
    jet.object.visible = false
    jet.setColors(this.body, this.accent, this.trim)
    this.object.add(jet.object)
    if (this.attached) jet.showroom()
  }

  /** Call after attaching to the vehicle so shading and detail callbacks find their owner. */
  attach(): void {
    if (this.attached) return
    this.attached = true
    this.nearModel?.showroom()
    this.mediumModels[0]?.showroom()
    this.mediumModels[1]?.showroom()
    if (this.farModel && !this.detachFar) this.detachFar = applySharedPlainShowroom(this.farModel)
    this.detachDetail = registerVehicleDetail(this.object, (distance, remote) => this.setLevel(detailLevel(distance, remote, this.level)))
  }

  setHeadlampLevel(level: number): void {
    const safeLevel = Number.isFinite(level) ? Math.max(0, level) : 0
    this.lampLevel = safeLevel
    this.nearModel?.setHeadlampLevel(safeLevel)
  }

  setLevel(level: Level): void {
    if (level === this.level && this.lastShownLevel === level) return
    this.level = level
    this.show()
  }

  /**
   * @param controls stick deflection -1..1 that every moving part follows: x pitch (nose up
   *   positive), y roll (right wing down positive), z yaw (nose right positive).
   * @param hover whether the belly ports carry the jet (their plumes show) or the rear nozzles do.
   * @param dt seconds since the last update: the plume and the moving parts that vector it ease
   *   there, critically damped (jet.plumeEase, jet.vectorEase), so a change of throttle, stick or
   *   mode never snaps. Without it they are set at once.
   * @param tailFold how far the tail ring is folded away, 0 flight to 1 stowed (Jet.ts decides and
   *   eases it). Only a foldable jet shows it.
   */
  update(gear: number, throttle: number, controls?: THREE.Vector3, hover = gear >= .5, dt?: number, grounded = false, wash?: { pitch: number; rollYaw: number; lift: number; submerged?: boolean }, repulsorLoad = 0, tailFold = 0): void {
    const safeGear = Number.isFinite(gear) ? Math.max(0, Math.min(1, gear)) : 0
    const safeThrottle = Number.isFinite(throttle) ? Math.max(0, Math.min(1, throttle)) : 0
    const safeFold = Number.isFinite(tailFold) ? Math.max(0, Math.min(1, tailFold)) : 0
    const safeDt = dt === undefined ? undefined : (Number.isFinite(dt) && dt > 0 ? Math.min(dt, .1) : 0)
    const safeLoad = Number.isFinite(repulsorLoad) ? Math.max(0, repulsorLoad) : 0
    this.gear = safeGear; this.throttle = safeThrottle; this.fold = this.foldable ? safeFold : 0
    if (this.design !== JET_AIRFRAMES[0]) this.plume.setFeather(jetPlumeFeather.value)
    this.stowFarRing = !!wash?.submerged && this.fold >= .5
    if (hover) {
      if (this.controls.x !== 0 || this.controls.y !== 0 || this.controls.z !== 0) this.controls.set(0, 0, 0)
      const s0 = this.steering[0], s1 = this.steering[1], s2 = this.steering[2]
      if (s0.x !== 0 || s0.v !== 0) { s0.x = 0; s0.v = 0 }
      if (s1.x !== 0 || s1.v !== 0) { s1.x = 0; s1.v = 0 }
      if (s2.x !== 0 || s2.v !== 0) { s2.x = 0; s2.v = 0 }
      if (this.steered.x !== 0 || this.steered.y !== 0 || this.steered.z !== 0) this.steered.set(0, 0, 0)
    } else {
      if (controls) {
        this.controls.set(
          Number.isFinite(controls.x) ? Math.max(-1, Math.min(1, controls.x)) : 0,
          Number.isFinite(controls.y) ? Math.max(-1, Math.min(1, controls.y)) : 0,
          Number.isFinite(controls.z) ? Math.max(-1, Math.min(1, controls.z)) : 0,
        )
      }
      const time = safeDt === undefined ? 0 : jetVectorEase.value, step = safeDt ?? 0
      this.steered.set(
        criticalEase(this.steering[0], this.controls.x, time, step),
        criticalEase(this.steering[1], this.controls.y, time, step),
        criticalEase(this.steering[2], this.controls.z, time, step))
    }
    const washPitch = wash && Number.isFinite(wash.pitch) ? wash.pitch : 0
    const washRollYaw = wash && Number.isFinite(wash.rollYaw) ? wash.rollYaw : 0
    const washLift = wash && Number.isFinite(wash.lift) ? wash.lift : 0
    if (hover && wash?.submerged) {
      const f0 = washLift - washPitch
      const front = f0 < 0 ? 0 : f0 > 1 ? 1 : f0
      const rr0 = washLift + washPitch - washRollYaw
      const rearR = rr0 < 0 ? 0 : rr0 > 1 ? 1 : rr0
      const rl0 = washLift + washPitch + washRollYaw
      const rearL = rl0 < 0 ? 0 : rl0 > 1 ? 1 : rl0
      const drive = Math.max(front, rearR, rearL)
      this.plume.set(drive, true, safeDt, drive === 0, safeLoad)
      // Port push is relative to the common plume. A push of -1 extinguishes that pad.
      this.portPushZero = false
      this.plume.setPortPush(front - 1, rearR - 1, rearL - 1, 0, true)
    } else if (hover) {
      const steer = wash ? Math.min(1, Math.abs(washPitch) * .65 + Math.abs(washRollYaw) * .55) : 0
      const drive = grounded ? Math.max(safeThrottle, steer) : Math.max(safeThrottle, steer * .5)
      this.plume.set(drive, true, safeDt, grounded, safeLoad)
      if ((grounded && drive <= .01) || !wash) {
        if (!this.portPushZero) { this.portPushZero = true; this.plume.setPortPush(0, 0, 0, 0) }
      } else {
        const lb0 = (washLift - .5) * 1.1
        const liftBias = lb0 < -.55 ? -.55 : lb0 > .7 ? .7 : lb0
        const f0 = liftBias - washPitch * .85
        const front = f0 < -.85 ? -.85 : f0 > 1.4 ? 1.4 : f0
        const rr0 = liftBias + washPitch * .8 - washRollYaw * .65
        const rearR = rr0 < -.85 ? -.85 : rr0 > 1.4 ? 1.4 : rr0
        const rl0 = liftBias + washPitch * .8 + washRollYaw * .65
        const rearL = rl0 < -.85 ? -.85 : rl0 > 1.4 ? 1.4 : rl0
        this.portPushZero = false
        this.plume.setPortPush(front, rearR, rearL, 0)
      }
    } else {
      this.plume.set(safeThrottle, false, safeDt, grounded)
      if (!this.portPushZero) { this.portPushZero = true; this.plume.setPortPush(0, 0, 0, 0) }
    }
    this.show()
  }

  /** Reset the parked model before its next arrival, including an already built hidden close model. */
  resetPose(): void {
    this.gear = this.throttle = 0
    this.setHeadlampLevel(0)
    this.stowFarRing = false
    // A jet arrives hovering, so with its tail stowed.
    this.fold = this.foldable && Number(jetTailFold.value) > 0 ? 1 : 0
    this.controls.set(0, 0, 0); this.steered.set(0, 0, 0)
    for (let i = 0; i < 3; i++) { this.steering[i].x = 0; this.steering[i].v = 0 }
    this.plume.set(0, true, undefined, true)
    this.portPushZero = true
    this.plume.setPortPush(0, 0, 0, 0)
    this.plume.mesh.visible = true
    if (this.nearModel && this.level !== 0) this.poseNear(this.nearModel)
    if (this.level !== 0 || this.nearModel) this.show()
  }

  private poseNear(jet: NextJet): void {
    jet.setGear(this.gear); jet.setThrottle(this.throttle)
    this.articulate(jet)
  }

  /**
   * Every moving part from the stick: nose up turns the exhausts up and the ring's trailing
   * edges up, a roll to the right tips the right collar's exhaust up and the left one's down,
   * nose right turns the exhausts to the right. Signed as NextJet.setVector and setControls.
   */
  private articulate(jet: NextJet): void {
    const travel = FULL_TRAVEL * jetArticulation.value, c = this.steered
    // The boom collars swing less than the main petals (jet.nacelleVector); their cones follow.
    jet.setVector(c.x * travel, c.z * travel, c.y * travel, travel, jetNacelleVector.value)
    this.plume.setVector(jet.vector.x, jet.vector.y, c.y * travel)
    jet.setTailFold(this.fold)
    jet.setControls(c.x, c.y, c.z, travel)
  }

  /** Build the level on screen if needed, bring it up to date and hide the others. */
  private show(): void {
    const pose = this.gear >= .5 ? 1 : 0
    const level = this.level
    const hadNear = !!this.nearModel
    const hadMed = !!this.mediumModels[pose]
    const hadFar = !!this.farModel
    if (level === 0) this.poseNear(this.near)
    else if (level === 1) { const jet = this.medium(pose); jet.setThrottle(this.throttle); this.articulate(jet) }
    else {
      const far = this.far
      const nextGeo = jetSilhouetteGeometry(this.stowFarRing, this.design)
      if (far.geometry !== nextGeo) far.geometry = nextGeo
    }
    const created = (level === 0 && !hadNear) || (level === 1 && !hadMed) || (level === 2 && !hadFar)
    if (created || level !== this.lastShownLevel || pose !== this.lastShownPose) {
      this.lastShownLevel = level
      this.lastShownPose = pose
      if (this.nearModel) this.nearModel.object.visible = level === 0
      const meds = this.mediumModels
      for (let i = 0; i < meds.length; i++) {
        const j = meds[i]
        if (j) j.object.visible = level === 1 && i === pose
      }
      if (this.farModel) this.farModel.visible = level === 2
    }
  }

  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation): void {
    this.body = body; this.accent = accent
    if (trim !== undefined) this.trim = trim
    this.plume.setColor(fxLuminousEnergy.value > 0 ? pickEnergyTint(accent, [body, this.trim]) : accent)
    this.nearModel?.setColors(body, accent, this.trim)
    this.mediumModels[0]?.setColors(body, accent, this.trim)
    this.mediumModels[1]?.setColors(body, accent, this.trim)
    this.farPaint.color.set(body)
  }

  dispose(): void {
    this.plume.dispose(); this.detachDetail()
    this.nearModel?.dispose()
    this.mediumModels[0]?.dispose()
    this.mediumModels[1]?.dispose()
    this.detachFar?.(); this.detachFar = undefined
    this.farPaint.dispose()
    this.object.removeFromParent()
    retire(this.object)
  }
}
