/**
 * Rendered tight, impact-localized planetary Zorb energy pulse for one animal (`creatures/shield.ts`).
 *
 * Reuses the exact single pre-warmed Zorb shield pipeline and unit sphere geometry from
 * `vehicles/zorb.ts` (`acquireZorbShieldShared`) with `impactOnly = 1`, so:
 * - Zero new GPU shader pipelines (keeps `zorb-single-pipeline-wave40b.test.ts` green).
 * - Completely invisible at rest and during approach (`mesh.visible = false`, 0 draw calls).
 * - On physical vehicle contact or laser impact, scales tightly around the animal's silhouette
 *   ellipsoid (`rx, ry, rz`, aligned with `yaw`) and pulses luminously ONLY around the exact
 *   impact region before rapidly fading back to completely invisible (~0.5 s).
 */
import * as THREE from 'three/webgpu'
import { retire } from '../../core/retire'
import { attachWaterHalf, mayHaveWaterSplit } from '../water/sideOfSurface'
import {
  acquireZorbShieldShared, emitZorbPulse, releaseZorbShieldShared,
  type ShieldData,
} from '../../vehicles/zorb'
import type { CreatureShieldState } from './shield'

/** Consistent luminous Zorb cyan energy tint. */
const PLANETARY_TINT = 0x4ef2da
/** Rapid exponential fade rates so the shield vanishes cleanly right after repelling. */
const ALPHA_DECAY = 9.0
const RING_SWEEP_S = 0.42
const SWELL_DECAY = 9.0
/** How bright a field stays while it carries its animal: seen, and the animal seen through it. */
const CARRYING_ALPHA = 0.16

export class CreatureShieldVisual implements ShieldData {
  readonly mesh: THREE.Mesh
  readonly beyond: THREE.Mesh
  readonly tint = new THREE.Color(PLANETARY_TINT)
  alpha = 0
  contact = 0
  readonly contactDir = new THREE.Vector3(0, -1, 0)
  tether = 0
  readonly tetherDir = new THREE.Vector3(0, 1, 0)
  readonly impactOnly = 1
  impactRing = 0.98
  cheap = 0

  private swell = 0
  private pulseAge = Infinity
  private lastPulseSeq = 0
  private readonly detachHalf: () => void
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

    scene.add(this.mesh)
  }

  /**
   * Step the localized impact pulse for this frame.
   * `(rx, ry, rz)` is the tight body-hugging ellipsoid around the animal oriented at `yaw`.
   */
  update(
    dt: number,
    now: number,
    state: CreatureShieldState,
    cx: number,
    cy: number,
    cz: number,
    rx: number,
    ry: number,
    rz: number,
    yaw: number,
    cheap: boolean,
  ): void {
    if (this.disposed) return
    if (!Number.isFinite(now + cx + cy + cz + rx + ry + rz + yaw)) {
      if (this.mesh.visible) this.mesh.visible = false
      return
    }
    const hasNewPulse = state.pulseSeq !== this.lastPulseSeq
    if (!hasNewPulse && this.alpha <= 0.004 && !state.carrying) {
      if (this.mesh.visible) this.mesh.visible = false
      return
    }

    const stepDt = Number.isFinite(dt) ? Math.min(Math.max(0, dt), 0.2) : 0

    if (hasNewPulse) {
      this.lastPulseSeq = state.pulseSeq
      const rawStrength = Number.isFinite(state.impactStrength) ? state.impactStrength : 0.75
      const s = Math.min(1.3, Math.max(0.35, rawStrength))
      this.alpha = Math.max(this.alpha, 1.15 * s)
      this.tether = 1.0
      this.swell = Math.min(0.08, 0.055 * s)
      this.pulseAge = 0
      this.impactRing = 0.98
      this.mesh.position.set(cx, cy, cz)
      if (state.pulseSound) emitZorbPulse(this.mesh.position)
    } else {
      const before = this.alpha
      this.pulseAge += stepDt
      // Brief peak hold while `now < state.activeUntil`, then rapid fade to completely invisible.
      const rate = now < state.activeUntil ? 2.4 : ALPHA_DECAY
      this.alpha *= Math.exp(-stepDt * rate)
      if (state.carrying) this.alpha = Math.max(this.alpha, Math.min(CARRYING_ALPHA, before + stepDt * .8))
      if (this.alpha < 0.004) this.alpha = 0
    }

    if (this.swell > 1e-5) {
      this.swell *= Math.exp(-stepDt * SWELL_DECAY)
      if (this.swell < 1e-5) this.swell = 0
    }

    // Sweep the luminous impact shock ring outward across the localized patch.
    const sweep = Math.min(1, this.pulseAge / RING_SWEEP_S)
    const ease = 1 - (1 - sweep) * (1 - sweep)
    this.impactRing = 0.98 - 0.40 * ease

    const visible = this.alpha > 0.004
    this.mesh.visible = visible
    if (!visible) return

    this.mesh.position.set(cx, cy, cz)
    this.mesh.rotation.set(0, yaw, 0)
    const boost = 1 + this.swell
    this.mesh.scale.set(rx * boost, ry * boost, rz * boost)

    // Transform world-space impact direction into the tight ellipsoid's local frame so the
    // luminous highlight stays locked to the exact side the player or beam contacted.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    if (Number.isFinite(state.impactX + state.impactY + state.impactZ)) {
      const lx = state.impactX * c - state.impactZ * s
      const lz = state.impactX * s + state.impactZ * c
      this.tetherDir.set(lx, state.impactY, lz)
      if (this.tetherDir.lengthSq() > 1e-8) this.tetherDir.normalize()
      else this.tetherDir.set(0, 1, 0)
    } else {
      this.tetherDir.set(0, 1, 0)
    }
    this.cheap = cheap ? 1 : 0
  }

  /** Take pulses up to this one as shown already: a field that only carries its animal starts without one. */
  seen(pulse: number): void { this.lastPulseSeq = pulse }

  /** Park this pooled visual off-scene with zero draw calls and pristine pulse state (#408). */
  resetForPool(): void {
    this.alpha = 0
    this.contact = 0
    this.tether = 0
    this.impactRing = 0.98
    this.cheap = 0
    this.swell = 0
    this.pulseAge = Infinity
    this.lastPulseSeq = 0
    this.mesh.visible = false
    this.beyond.visible = false
    this.mesh.frustumCulled = true
    this.mesh.scale.setScalar(1)
    this.mesh.removeFromParent()
  }

  /** Stage this pooled visual in front of `camera` for covered precompile (near + beyond-water halves). */
  prepareForWarm(camera: THREE.Camera): void {
    this.alpha = 0.45
    this.tether = 1.0
    this.impactRing = 0.72
    this.cheap = 0
    this.mesh.visible = false
    this.beyond.visible = mayHaveWaterSplit()
    this.mesh.frustumCulled = false
    this.mesh.scale.setScalar(1)
    camera.getWorldDirection(this.mesh.position).multiplyScalar(8).add(camera.position)
    if (this.mesh.parent !== this.scene) this.scene.add(this.mesh)
  }

  /** Re-attach a pooled visual cleanly to the live scene for animal impact display. */
  activateFromPool(): void {
    this.resetForPool()
    this.beyond.visible = mayHaveWaterSplit()
    if (this.mesh.parent !== this.scene) this.scene.add(this.mesh)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachHalf()
    this.scene.remove(this.mesh)
    retire(this.mesh, this.beyond)
    releaseZorbShieldShared()
  }
}
