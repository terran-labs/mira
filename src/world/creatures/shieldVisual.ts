/**
 * Rendered planetary Zorb defensive force field for one animal (`creatures/shield.ts`).
 *
 * Reuses the exact single pre-warmed Zorb shield pipeline and sphere geometry from
 * `vehicles/zorb.ts` (`acquireZorbShieldShared`), so activating a bubble in view compiles
 * zero new GPU pipelines, loads zero bitmaps, and costs zero draw calls while idle.
 */
import * as THREE from 'three/webgpu'
import { attachWaterHalf } from '../water/sideOfSurface'
import {
  ZORB_REST_ALPHA, acquireZorbShieldShared, emitZorbPulse, releaseZorbShieldShared,
  type ShieldData,
} from '../../vehicles/zorb'
import type { CreatureShieldState } from './shield'

/** Distinct luminous planetary cyan-mint tint, immediately readable as Zorb force-field energy. */
const PLANETARY_TINT = 0x4ef2da
/** Snappy lattice-bloom opening duration (s). */
const MORPH_OPEN_S = 0.14
/** Springy rubbery wobble parameters for comical bounce feel. */
const WOBBLE_OMEGA = 19
const WOBBLE_DAMPING = 0.25
const WOBBLE_STEP = 1 / 120
const SWELL_EASE = 6.5

export class CreatureShieldVisual implements ShieldData {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  readonly morph: THREE.Mesh
  readonly morphBeyond: THREE.Mesh
  readonly tint = new THREE.Color(PLANETARY_TINT)
  alpha = 0
  contact = 0
  readonly contactDir = new THREE.Vector3(0, -1, 0)
  tether = 0
  readonly tetherDir = new THREE.Vector3(0, 1, 0)
  fold = 0
  morphLight = 0
  morphStyle = 2
  morphDetail = 1.15
  cheap = 0

  private wasActive = false
  private openS = 0
  private light = 0
  private swell = 0
  private wobble = 0
  private wobbleRate = 0
  private lastPulseSeq = 0
  private readonly detachHalf: () => void
  private readonly detachMorphHalf: () => void
  private disposed = false

  constructor(private readonly scene: THREE.Object3D) {
    const shared = acquireZorbShieldShared()
    this.mesh = new THREE.Mesh(shared.geometry, shared.shield)
    this.mesh.name = 'creature-zorb-shield'
    this.mesh.castShadow = false
    this.mesh.receiveShadow = false
    this.mesh.renderOrder = 2
    this.mesh.visible = false
    this.mesh.userData.zorbShield = this

    this.beyond = new THREE.Mesh(shared.geometry, shared.shield)
    this.beyond.userData.zorbShield = this
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2, 8)

    this.morph = new THREE.Mesh(shared.geometry, shared.shield)
    this.morph.name = 'creature-zorb-morph'
    this.morph.castShadow = false
    this.morph.receiveShadow = false
    this.morph.renderOrder = 2
    this.morph.visible = false
    this.morph.userData.zorbShield = this
    this.morph.userData.zorbMorph = true

    this.morphBeyond = new THREE.Mesh(shared.geometry, shared.shield)
    this.morphBeyond.userData.zorbShield = this
    this.morphBeyond.userData.zorbMorph = true
    this.detachMorphHalf = attachWaterHalf(this.morph, this.morphBeyond, 2, 8)

    this.mesh.add(this.morph)
    scene.add(this.mesh)
  }

  /**
   * Step the bubble animation and position for this frame.
   * When completely faded out, hides the mesh so idle animals cost zero extra draw calls.
   */
  update(
    dt: number,
    now: number,
    state: CreatureShieldState,
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    cheap: boolean,
  ): void {
    const active = now < state.activeUntil
    if (!active && !this.wasActive && this.alpha <= 0.004 && this.light <= 0.005) {
      if (this.mesh.visible) {
        this.mesh.visible = false
        this.morph.visible = false
      }
      return
    }

    const stepDt = Number.isFinite(dt) ? Math.min(Math.max(0, dt), 0.2) : 0
    if (active && !this.wasActive) {
      // Fresh planetary snap-open: hexagonal lattice bloom + springy lock ring.
      this.openS = 0
      this.fold = 0
      this.light = 1.15
      this.wobbleRate += 0.055 * WOBBLE_OMEGA
    }
    this.wasActive = active

    // New bounce or laser absorption: bright flare, elastic swell, impact hotspot, and Zorb pulse sound.
    if (state.pulseSeq !== this.lastPulseSeq) {
      this.lastPulseSeq = state.pulseSeq
      const s = state.impactStrength
      this.alpha = Math.max(this.alpha, ZORB_REST_ALPHA + 0.62 * s)
      this.tether = Math.min(1.6, Math.max(this.tether, 1.15 * s))
      this.tetherDir.set(state.impactX, state.impactY, state.impactZ).normalize()
      this.swell = Math.min(0.24, 0.14 * s)
      this.wobbleRate += Math.min(0.11, 0.07 * s) * WOBBLE_OMEGA
      this.light = Math.max(this.light, 0.75 * s)
      this.mesh.position.set(cx, cy, cz)
      if (state.pulseSound) emitZorbPulse(this.mesh.position)
    }

    if (active) {
      if (this.openS < 1) {
        this.openS = Math.min(1, this.openS + stepDt / MORPH_OPEN_S)
        const inv = 1 - this.openS
        this.fold = 1 - inv * inv * inv
      } else {
        this.fold = 1
      }
      this.light *= Math.exp(-stepDt / 0.26)
      if (this.light < 0.005) this.light = 0
      const targetAlpha = ZORB_REST_ALPHA * 1.15
      this.alpha += (targetAlpha - this.alpha) * Math.min(1, stepDt * 6)
      this.contact += (0.85 - this.contact) * Math.min(1, stepDt * 8)
    } else {
      this.light *= Math.exp(-stepDt / 0.12)
      if (this.light < 0.005) this.light = 0
      this.alpha += (0 - this.alpha) * Math.min(1, stepDt * 7.5)
      this.contact += (0 - this.contact) * Math.min(1, stepDt * 8)
    }

    if (this.tether > 1e-4) {
      this.tether *= Math.exp(-stepDt * 3.8)
      if (this.tether < 1e-4) this.tether = 0
    }
    if (this.swell > 1e-5) {
      this.swell *= Math.exp(-stepDt * SWELL_EASE)
      if (this.swell < 1e-5) this.swell = 0
    }
    if (this.wobble !== 0 || this.wobbleRate !== 0) {
      let left = stepDt
      let x = this.wobble, v = this.wobbleRate
      while (left > 0) {
        const h = Math.min(left, WOBBLE_STEP)
        v += (-WOBBLE_OMEGA * WOBBLE_OMEGA * x - 2 * WOBBLE_DAMPING * WOBBLE_OMEGA * v) * h
        x += v * h
        left -= h
      }
      if (Math.abs(x) < 1e-5 && Math.abs(v) < 1e-4 || !Number.isFinite(x + v)) { x = 0; v = 0 }
      this.wobble = x
      this.wobbleRate = v
    }

    const visible = active || this.alpha > 0.004 || this.light > 0.01
    this.mesh.visible = visible
    this.morph.visible = visible && this.light > 0.01
    if (!visible) return

    this.mesh.position.set(cx, cy, cz)
    const openScale = active ? (0.35 + 0.65 * this.fold) : (0.72 + 0.28 * Math.min(1, this.alpha / ZORB_REST_ALPHA))
    const size = Math.max(0.1, radius * openScale * (1 + this.swell + this.wobble))
    this.mesh.scale.setScalar(size)
    this.cheap = cheap ? 1 : 0
    this.morphLight = this.light
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachHalf()
    this.detachMorphHalf()
    this.scene.remove(this.mesh)
    releaseZorbShieldShared()
  }
}
