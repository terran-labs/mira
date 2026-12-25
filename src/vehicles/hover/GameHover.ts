import * as THREE from 'three/webgpu'
import { detailLevel, registerVehicleDetail } from '../skins/mergeStatic'
import { markReducedShowroomDetail } from '../skins/showroom'
import { HoverBody, type HoverSpec } from './HoverBody'
import { HOVER_EYE } from './kit'
import { LOWWING, LOWWING_EYE } from './lowwing'
import { JetPlume, createPlumeGeometry, shareable } from '../jetgen/JetPlume'
import { resolvedQualityProfile } from '../../core/quality'
import { defineParam } from '../../../shared/params'
import { fxLuminousEnergy, hoverSubMode, hoverSubMorphTime } from '../../../shared/previewParams'
import { pickEnergyTint } from '../effects/energyTint'
import { criticalEase as ease } from '../damp'
import { stage, WATER_JET_START } from './Torpedo'

/**
 * The hovercraft's exhaust, on the one thruster shader every vehicle shares (jetgen/JetPlume.ts):
 * its own look through parameters, no second program. Four subtle hover fields sit under the
 * four body hover pads with gentle downward-moving rings that compress near the ground. The
 * rear thrust is a soft short plume that vectors with steering.
 */
/** Used while thruster.accentColor is off; on, the glow takes the craft's accent colour. */
export const hoverGlowHue = defineParam<number>({ id: 'hover.glowHue', label: 'Lift and thrust glow colour (hue)', group: 'Hovercraft', scope: 'world', default: 190, min: 0, max: 360, step: 1 })
export const hoverGlowStrength = defineParam<number>({ id: 'hover.glowStrength', label: 'Rear thrust glow strength', group: 'Hovercraft', scope: 'world', default: 1.3, min: 0, max: 3, step: .05 })
export const hoverPlumeFeather = defineParam<number>({ id: 'hover.plumeFeather', label: 'Study exhaust softness', group: 'Hovercraft', scope: 'client', default: 1, min: 0, max: 1, step: .05 })
/**
 * The rear thrust seen from behind (issue 342, the owner on 5 December 2026: "The hovercraft's
 * flame looks absolutely perfect from the side, but it should be more visible from behind. I
 * should still be able to see the rotating fans with the flame at full, but it should be much
 * more noticeable than it is"). Seen up the cone its walls are edge on and its light all but
 * went; this adds it back as the view comes round behind (ThrusterLook.rearGlow): light only,
 * no cover, so the duct fans show through it, and none of it from the side. 0 is the flame as
 * it was.
 */
export const hoverRearGlow = defineParam<number>({ id: 'hover.rearGlow', label: 'Rear thrust glow seen from behind', group: 'Hovercraft', scope: 'world', default: 1.5, min: 0, max: 4, step: .05 })
/** The pad fields' calm glow at rest. Raised from 0.4 on v26.11.3006 (the owner: "glow more"). */
export const hoverLiftStrength = defineParam<number>({ id: 'hover.liftStrength', label: 'Hover pad field strength', group: 'Hovercraft', scope: 'world', default: .6, min: 0, max: 2, step: .05 })
/**
 * The pads flare as they push off the ground (the owner on v26.11.3006: "animate more when
 * they're actively pushing off of terrain"; on v26.11.3007: "I want to see the repulsor pads
 * working harder"). Each pad's effort is the force its repulsor pushed on the last physics step
 * against its share of the craft's weight (Hovercraft.update): 0 holding its share, 1 pushing
 * twice that, negative (dimmer) carrying less, as off a cliff. Times the response, that is how
 * much brighter it glows, how much further its rings bob and how deeply it pulses, at the pulse
 * rate. Smoothing is the time a flare takes to build; it settles three times slower.
 */
export const hoverPadResponse = defineParam<number>({ id: 'hover.padResponse', label: 'Hover pad push response', group: 'Hovercraft', scope: 'world', default: 1.4, min: 0, max: 4, step: .05 })
export const hoverPadSmoothing = defineParam<number>({ id: 'hover.padSmoothing', label: 'Hover pad push smoothing (s)', group: 'Hovercraft', scope: 'world', default: .12, min: .02, max: 1, step: .01 })
export const hoverPadPulse = defineParam<number>({ id: 'hover.padPulse', label: 'Hover pad push pulse rate (per s)', group: 'Hovercraft', scope: 'world', default: 2.4, min: 0, max: 8, step: .1 })
/**
 * The rear thrust cone's ease (the owner on v26.11.3006: "animate much more smoothly, both in
 * terms of intensity and direction"): critically damped settling times, in seconds, for its
 * length and strength with throttle and for its swing with steering. The rudder vanes follow it.
 */
export const hoverThrustEase = defineParam<number>({ id: 'hover.thrustEase', label: 'Rear thrust ease, intensity (s)', group: 'Hovercraft', scope: 'world', default: .3, min: 0, max: 1.5, step: .02 })
export const hoverVectorEase = defineParam<number>({ id: 'hover.vectorEase', label: 'Rear thrust ease, direction (s)', group: 'Hovercraft', scope: 'world', default: .25, min: 0, max: 1.5, step: .02 })

/**
 * Ring height: how far below the pads the maglev field and its rings reach, metres. 0.38 until
 * v26.11.3007; lowered so the rings hug the body as a field effect (the owner, issue 98: "not
 * just like donuts hovering in the air").
 */
export const hoverLiftReach = defineParam<number>({ id: 'hover.liftReach', label: 'Hover ring height below the pads (m)', group: 'Hovercraft', scope: 'world', default: .2, min: .08, max: 1.2, step: .02 })
/** The rings' drift down the pad fields, rings per second. 0 since the rings bob instead (issue 9). */
export const hoverRingSpeed = defineParam<number>({ id: 'hover.ringSpeed', label: 'Hover pad field pulse speed', group: 'Hovercraft', scope: 'world', default: 0, min: 0, max: 4, step: .05 })
/**
 * The maglev rings bob up and down, each at its own seeded rate and phase (the owner on
 * v26.11.3004: "have the circles moving up and down at different rates, essentially kind of
 * random for maximum visual effect"). Rate is the mean in bobs per second; spread how far each
 * ring's rate strays from it (0 all alike, 1 from still to twice); amount how far each travels,
 * as a share of the gap between rings; seed reshuffles which ring does what.
 */
export const hoverRingBobRate = defineParam<number>({ id: 'hover.ringBobRate', label: 'Hover ring bob rate (per s)', group: 'Hovercraft', scope: 'world', default: .7, min: 0, max: 3, step: .05 })
export const hoverRingBobSpread = defineParam<number>({ id: 'hover.ringBobSpread', label: 'Hover ring bob rate spread', group: 'Hovercraft', scope: 'world', default: .6, min: 0, max: 1, step: .05 })
export const hoverRingBobAmount = defineParam<number>({ id: 'hover.ringBobAmount', label: 'Hover ring bob distance', group: 'Hovercraft', scope: 'world', default: .12, min: 0, max: .3, step: .01 })
export const hoverRingBobSeed = defineParam<number>({ id: 'hover.ringBobSeed', label: 'Hover ring bob seed', group: 'Hovercraft', scope: 'world', default: 1, min: 0, max: 99, step: 1 })

/** Lift-pad oval semi-axes tucked cleanly inside Lowwing's four dark pad recesses, metres. */
const PORT_RX = .135, PORT_RZ = .175
const HOVER_SHAPE = { main: 4, port: 2.6, ports: 'frustum' as const, portWidth: [.78, 1.04] as const }
// The pad rings are shaded across the field. The mesh only carries the
// envelope and the axial motion of each band. No field at silhouette range.
const FIELD_SEGMENTS = [
  { rearSides: 12, core: 7, sheath: 5, portSides: 16, port: 2 },
  { rearSides: 6, core: 3, sheath: 1, portSides: 6, port: 1 },
] as const
const INV_PORT_DESIGNED = 1 / (HOVER_SHAPE.port * PORT_RX)
const INV_3 = 1 / 3
const HOVER_PORT_LOOK = { portRings: 2, portSolid: 0, portSharp: 16, portFade: 2.6 }
const plumeGeometry = new Map<string, THREE.BufferGeometry>()

/**
 * A generated hovercraft body as the game drives it: the close model with its cockpit, a
 * reduced one from 30 m and a one-draw silhouette from 120 m (PATTERN.md rule 4).
 *
 * All three are built up front. They are generated in a few milliseconds and share nothing
 * with the network, so there is no loading state and no fallback hull. Only one is visible.
 */
export class GameHover {
  readonly object = new THREE.Group()
  readonly levels: [HoverBody, HoverBody, HoverBody]
  /** The driver's eye in the craft's frame. */
  readonly eye: THREE.Vector3
  /** Bounds of the close model in the craft's frame, for the collision hull and clearance guard. */
  readonly bounds = new THREE.Box3()
  private level: 0 | 1 | 2 = 0
  private detachDetail = () => {}
  private attached = false
  /** The exhaust and lift fields share a draw while the air drive is active. */
  readonly plume: JetPlume
  private readonly fields: readonly [THREE.BufferGeometry, THREE.BufferGeometry]
  private running = true
  private readonly rear: { x: number; y: number; z: number; r: number; ry: number }
  /** The four hover pads in the craft's frame, where the pad fields hang. */
  readonly liftPorts: { x: number; y: number; z: number; r: number; rz: number }[]
  /** Eased rear thrust (throttle 0..1) and its swing (radians). */
  private readonly thrust = { x: 0, v: 0 }
  private readonly swing = { x: 0, v: 0 }
  private readonly hoverBob = { rate: 0, spread: 0, amount: 0, seed: 0 }
  private readonly hoverLook = {
    hue: 0, length: 1, brightness: 1, heat: .08, diamonds: 0, pinch: 0, sheath: .6, flicker: .15,
    ...HOVER_PORT_LOOK, portSpeed: 0, bob: null as unknown as { rate: number; spread: number; amount: number; seed: number }, portPulse: 0, rearGlow: 0,
  }
  /** Each pad's smoothed push, as drawn. */
  private readonly pads = [0, 0, 0, 0]
  private padsDirty = true
  private readonly subLevels?: [HoverBody, HoverBody, HoverBody]
  private warmingSub = false
  private warmingSubOnly = false
  private subFold = 0
  private lastSubFold = -1
  private lastSubPitch = Number.NaN
  private airDrive = 1

  /** Shared exhaust geometry for this hovercraft design: rear plume plus four pad fields. */
  private geometry(level: 0 | 1): THREE.BufferGeometry {
    const key = this.design.id + ':' + level
    let geometry = plumeGeometry.get(key)
    if (!geometry) {
      geometry = createPlumeGeometry({ nozzles: [this.rear], ports: this.liftPorts }, { ...HOVER_SHAPE, segments: FIELD_SEGMENTS[level] })
      shareable.add(geometry)
      plumeGeometry.set(key, geometry)
    }
    return geometry
  }

  constructor(readonly design: HoverSpec) {
    this.eye = new THREE.Vector3(...(design.id === LOWWING.id ? LOWWING_EYE : HOVER_EYE))
    this.levels = [new HoverBody(design, 0, true), new HoverBody(design, 1, true), new HoverBody(design, 2, true)]
    markReducedShowroomDetail(this.levels[1].object)
    this.object.add(...this.levels.map(h => h.object))
    if (design.id === LOWWING.id) {
      this.subLevels = [new HoverBody(design, 0, true, true), new HoverBody(design, 1, true, true), new HoverBody(design, 2, true, true)]
      markReducedShowroomDetail(this.subLevels[1].object)
      this.object.add(...this.subLevels.map(h => h.object))
    }
    // Cones from the close model's own rear duct and four hover pads, made once per design.
    const close = this.levels[0], t = close.thruster.position
    this.rear = { x: 0, y: t.y, z: t.z + .1, r: .37, ry: .12 }
    this.liftPorts = close.ports.map(([x, y, z]) => ({ x, y, z, r: PORT_RX, rz: PORT_RZ }))
    this.fields = [this.geometry(0), this.geometry(1)]
    this.plume = new JetPlume({ nozzles: [this.rear], ports: this.liftPorts }, this.fields[0], HOVER_SHAPE, 5)
    this.plume.mesh.name = 'hover-thrust'
    this.object.add(this.plume.mesh)
    this.exhaust(0, 0, 2.5)
    this.object.updateMatrixWorld(true)
    this.bounds.setFromObject(close.object)
    this.setLevel(0)
  }

  /** Call after adding `object` to the vehicle, so shading and detail callbacks find their owner. */
  attach(): void {
    if (this.attached) return
    this.attached = true
    this.levels.forEach(body => body.showroom())
    this.subLevels?.forEach(body => body.showroom())
    this.detachDetail = registerVehicleDetail(this.object, (distance, remote) => {
      const next = detailLevel(distance, remote, this.level)
      this.setLevel(next)
      const subDetail = next === 0 && (!remote || distance < (resolvedQualityProfile() === 'mobile' ? 16 : 30))
      this.levels[0].setSubDetail(subDetail)
      this.subLevels?.[0].setSubDetail(subDetail)
    })
  }

  setLevel(level: 0 | 1 | 2): void {
    if (this.level !== level && level !== 2) {
      this.plume.mesh.geometry = this.plume.beyond.geometry = this.fields[level]
    }
    this.level = level
    this.showLevel()
  }
  get detail(): 0 | 1 | 2 { return this.level }

  private showsSub(fold: number): boolean {
    // The single-mesh far silhouette swaps once, when the major fittings have started to deploy.
    return this.level === 2 ? fold >= .5 : fold > 0
  }

  private showLevel(): void {
    this.showFields()
    const sub = this.showsSub(this.subFold)
    const showMain = (!sub || this.warmingSub) && !this.warmingSubOnly
    const showSub = sub || this.warmingSub
    for (let i = 0; i < 3; i++) this.levels[i].object.visible = showMain && i === this.level
    if (this.subLevels) {
      for (let i = 0; i < 3; i++) this.subLevels[i].object.visible = showSub && i === this.level
    }
  }

  private showFields(): void {
    this.plume.mesh.visible = this.running && this.airDrive > 0 && this.level !== 2
  }

  /** The simulation supplies the target mode and normalized dive trim. */
  /** `planes`: the flight computer's stern plane deflection, radians (#716); the bow planes turn against it. */
  setSubMode(active: boolean, planes: number, dt: number): void {
    if (!this.subLevels) return
    const target = active && hoverSubMode.value > 0 ? 1 : 0
    const elapsed = Number.isFinite(dt) ? Math.max(0, dt) : 0
    const step = elapsed / Math.max(.001, hoverSubMorphTime.value)
    const fold = target === 1 ? Math.min(1, this.subFold + step) : Math.max(0, this.subFold - step)
    const pitch = Number.isFinite(planes) ? Math.max(-1, Math.min(1, planes)) : 0
    const switched = this.showsSub(this.subFold) !== this.showsSub(fold)
    this.subFold = fold
    this.airDrive = 1 - stage(fold, .06, WATER_JET_START)
    this.showFields()
    // Skip redundant Torpedo fitting poses and emissive writes while retracted or unchanged.
    if (fold !== this.lastSubFold || (fold > 0 && pitch !== this.lastSubPitch)) {
      this.lastSubFold = fold
      this.lastSubPitch = pitch
      this.subLevels[0].setSubPose(fold, pitch)
      this.subLevels[1].setSubPose(fold, pitch)
    }
    if (switched) this.showLevel()
  }

  /** Expose the fittings while the covered renderer builds their pipelines. */
  drawCoveredSub(draw: () => void, subOnly = false): void {
    if (!this.subLevels || this.warmingSub) { draw(); return }
    const [close, medium] = this.subLevels
    this.warmingSub = true
    this.warmingSubOnly = subOnly
    this.showLevel()
    try { close.drawCoveredSub(() => medium.drawCoveredSub(draw)) }
    finally {
      this.warmingSub = false
      this.warmingSubOnly = false
      this.lastSubFold = -1
      this.showLevel()
    }
  }

  private lastLookHue = NaN
  private lastLookPortSpeed = NaN
  private lastLookBobRate = NaN
  private lastLookBobSpread = NaN
  private lastLookBobAmount = NaN
  private lastLookBobSeed = NaN
  private lastLookPortPulse = NaN
  private lastLookRearGlow = NaN
  private lastUpStep = -1
  private lastUpSmooth = -1
  private lastUpScale = -1
  private cachedUpAlpha = 0
  private lastDownStep = -1
  private lastDownSmooth = -1
  private cachedDownAlpha = 0

  /**
   * The exhaust's look and levels. Lift effort grows with throttle; the rings reach the ground
   * (`ground`, metres below the hull) and brighten as it comes closer. A craft that is not
   * running shows nothing.
   */
  private exhaust(throttle: number, running: number, ground: number, jumpFlare = 0): void {
    if (this.design.variant) this.plume.setFeather(hoverPlumeFeather.value)
    const rearLength = .4 + .55 * throttle
    const rearStrength = (.4 + .95 * throttle) * hoverGlowStrength.value * running
    const hue = hoverGlowHue.value, portSpeed = hoverRingSpeed.value
    const bobRate = hoverRingBobRate.value, bobSpread = hoverRingBobSpread.value
    const bobAmount = hoverRingBobAmount.value, bobSeed = hoverRingBobSeed.value
    const portPulse = hoverPadPulse.value, rearGlow = hoverRearGlow.value
    if (
      hue !== this.lastLookHue || portSpeed !== this.lastLookPortSpeed ||
      bobRate !== this.lastLookBobRate || bobSpread !== this.lastLookBobSpread ||
      bobAmount !== this.lastLookBobAmount || bobSeed !== this.lastLookBobSeed ||
      portPulse !== this.lastLookPortPulse || rearGlow !== this.lastLookRearGlow
    ) {
      this.lastLookHue = hue; this.lastLookPortSpeed = portSpeed
      this.lastLookBobRate = bobRate; this.lastLookBobSpread = bobSpread
      this.lastLookBobAmount = bobAmount; this.lastLookBobSeed = bobSeed
      this.lastLookPortPulse = portPulse; this.lastLookRearGlow = rearGlow
      const bob = this.hoverBob
      bob.rate = bobRate; bob.spread = bobSpread; bob.amount = bobAmount; bob.seed = bobSeed
      const look = this.hoverLook
      look.hue = hue; look.portSpeed = portSpeed; look.bob = bob; look.portPulse = portPulse; look.rearGlow = rearGlow
      this.plume.setLook(look)
    }
    // Four compact pad fields sit directly under the hover pads and compress gently near terrain.
    const near = Math.max(0, Math.min(1, 1 - (ground - 1) * INV_3))
    const reach = Math.min(hoverLiftReach.value, Math.max(.08, ground * .65)) * (1 + .8 * jumpFlare) * INV_PORT_DESIGNED
    const portStrength = (.45 + .45 * throttle) * (.65 + .35 * near) * hoverLiftStrength.value * running * (1 + 1.8 * jumpFlare)
    this.plume.setLevels(rearLength, rearStrength, reach, portStrength)
  }

  /**
   * Steering in -1..1, throttle in 0..1, the hull's height above the ground in metres, and how
   * hard each pad is pushing this frame (0 at rest). The rear cone eases to throttle and
   * steering and the pads to their push. Only the visible level is touched.
   */
  update(steer: number, throttle: number, braking: boolean, running = true, dt = 0, ground = 2.5, push?: readonly number[], jumpFlare = 0, night = 1, fade?: number): void {
    if (this.running !== running) { this.running = running; this.showFields() }
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, .1) : 0
    const safeThrottle = Number.isFinite(throttle) ? throttle : 0
    const safeSteer = Number.isFinite(steer) ? steer : 0
    const safeGround = Number.isFinite(ground) ? ground : 2.5
    const safeFlare = Number.isFinite(jumpFlare) && jumpFlare > 0 ? jumpFlare : 0
    const eased = Math.max(0, Math.min(1, ease(this.thrust, running ? safeThrottle : 0, hoverThrustEase.value, step)))
    const yaw = ease(this.swing, safeSteer * .35, hoverVectorEase.value, step)
    this.exhaust(eased, running ? this.airDrive : 0, safeGround, running ? safeFlare : 0)
    this.plume.setVector(0, yaw, 0)
    const pads = this.pads
    const padResp = hoverPadResponse.value
    const padSmooth = Math.max(1e-3, hoverPadSmoothing.value)
    const upScale = safeFlare > .2 ? .25 : 1
    const jumpBoost = 2.8 * safeFlare
    let changed = this.padsDirty
    for (let i = 0; i < 4; i++) {
      // Effort beyond holding its share is scaled by the response; a pad carrying less dims, never below -0.7.
      const rawPush = push?.[i]
      const p = (typeof rawPush === 'number' && Number.isFinite(rawPush) ? rawPush : 0) + jumpBoost
      const target = running ? Math.max(-.7, p > 0 ? p * padResp : p) : 0
      if (step > 0 && target !== pads[i]) {
        let alpha: number
        if (target > pads[i]) {
          if (step !== this.lastUpStep || padSmooth !== this.lastUpSmooth || upScale !== this.lastUpScale) {
            this.lastUpStep = step; this.lastUpSmooth = padSmooth; this.lastUpScale = upScale
            this.cachedUpAlpha = 1 - Math.exp(-step / (padSmooth * upScale))
          }
          alpha = this.cachedUpAlpha
        } else {
          if (step !== this.lastDownStep || padSmooth !== this.lastDownSmooth) {
            this.lastDownStep = step; this.lastDownSmooth = padSmooth
            this.cachedDownAlpha = 1 - Math.exp(-step / (padSmooth * 3))
          }
          alpha = this.cachedDownAlpha
        }
        pads[i] += (target - pads[i]) * alpha
        changed = true
      }
    }
    if (changed) {
      this.padsDirty = false
      this.plume.setPortPush(pads[0], pads[1], pads[2], pads[3])
    }
    const h = this.subLevels && this.subFold > 0 && this.level < 2 ? this.subLevels[this.level] : this.levels[this.level]
    if (this.level === 0) { h.setVector(yaw); h.fan?.update(step * this.airDrive, eased, running) }
    if (running && this.subFold > 0) h.spinSub(step, eased)
    if (this.level < 2) { h.setThrottle(eased, running); h.setLights(running, braking, night, fade) }
  }

  resetMotion(): void {
    // Geometry and showroom shading share distance hysteresis. Keep their last
    // selections together when this parked model returns near the boundary.
    this.setSubMode(false, 0, hoverSubMorphTime.value)
    this.plume.setVector(0, 0, 0)
    this.thrust.x = this.thrust.v = this.swing.x = this.swing.v = 0
    this.pads.fill(0); this.plume.setPortPush(0, 0, 0, 0)
    for (const h of this.levels) {
      h.setVector(0)
      h.setThrottle(0, true)
      h.setLights(true, false)
      h.fan?.reset()
    }
    this.subLevels?.forEach(h => h.fan?.reset())
  }

  setColors(body: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation): void {
    for (const h of this.levels) h.setColors(body, accent, trim)
    this.subLevels?.forEach(h => h.setColors(body, accent, trim))
    this.plume.setColor(fxLuminousEnergy.value > 0 ? pickEnergyTint(accent, [body, trim]) : accent)
  }

  dispose(): void {
    this.detachDetail(); this.object.removeFromParent()
    for (const h of this.levels) h.dispose()
    this.subLevels?.forEach(h => h.dispose())
    this.plume.dispose()
  }
}
