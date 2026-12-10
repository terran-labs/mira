/**
 * Interactive Water Splashes Forge workbench controller (#520).
 *
 * Drives the real game `Spray` and `Ripples` simulation (pixel-identical to live play) across
 * the three procedural organic splash styles (`water.splashLook` 1, 2, 3), manual entry/breach
 * triggers (Omega 20 m/s entry, Buggy 14 m/s entry, Upward Leading+Trailing Breach), Auto-Pulse
 * Loop, optional Look Cycling, and Slow-Mo playback (`0.35x` / `1.0x`).
 */
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { graphicsLevel } from '../../core/quality'
import { Spray, WATER_SPLASH_LOOK_NAMES, waterSplashLook, waterSpray } from '../../world/water/spray'
import type { Ripples } from '../../world/water/ripples'
import type { WakeShape } from '../../world/water/spraySim'

export type SplashLookId = 1 | 2 | 3
export type SplashTriggerKind = 'omega-entry' | 'buggy-entry' | 'upward-breach'

export interface SplashLookOption {
  readonly id: SplashLookId
  readonly title: string
  readonly shortLabel: string
  readonly description: string
}

export const SPLASH_LOOK_OPTIONS: readonly SplashLookOption[] = [
  {
    id: 1,
    title: WATER_SPLASH_LOOK_NAMES[1],
    shortLabel: 'Look 1: Organic Droplet Clusters',
    description: 'Clustered ballistic spray droplets and fine liquid ligaments with sunlit sparkle.',
  },
  {
    id: 2,
    title: WATER_SPLASH_LOOK_NAMES[2],
    shortLabel: 'Look 2: Breaking Foam Curtains',
    description: 'Domain-warped layered foam veils and turbulent curling splash sheets.',
  },
  {
    id: 3,
    title: WATER_SPLASH_LOOK_NAMES[3],
    shortLabel: 'Look 3: Directional Liquid Sheet Arcs',
    description: 'Torn directional water ribbons arching along impact velocity.',
  },
] as const

export const SPLASH_TRIGGER_LABELS: Readonly<Record<SplashTriggerKind, string>> = {
  'omega-entry': 'Omega 20 m/s Entry',
  'buggy-entry': 'Buggy 14 m/s Entry',
  'upward-breach': 'Upward Breach (Lead + Trail)',
}

export const AUTO_PULSE_INTERVAL_S = 2.5
export const SLOW_MO_SCALE = 0.35

interface ActiveBreach {
  elapsed: number
  readonly duration: number
  readonly id: string
  readonly shape: WakeShape
}

export interface WaterSplashControllerOptions {
  readonly initialLook?: SplashLookId
  readonly initialTrigger?: SplashTriggerKind
  readonly autoPulse?: boolean
  readonly cycleLooks?: boolean
  readonly slowMo?: boolean
  readonly onLookChange?: (look: SplashLookId) => void
  readonly onPulse?: (kind: SplashTriggerKind, look: SplashLookId) => void
}

export class WaterSplashController {
  readonly spray: Spray
  look: SplashLookId
  activeTrigger: SplashTriggerKind
  autoPulse: boolean
  cycleLooks: boolean
  slowMo: boolean
  private readonly onLookChange?: (look: SplashLookId) => void
  private readonly onPulse?: (kind: SplashTriggerKind, look: SplashLookId) => void
  private readonly prevLookValue: number
  private readonly prevSprayValue: boolean
  private readonly prevGraphicsLevel: number
  private pulseTimer = 0
  private triggerSeq = 0
  private activeBreach: ActiveBreach | null = null
  private readonly posScratch = new THREE.Vector3()
  private readonly velScratch = new THREE.Vector3()

  constructor(
    scene: THREE.Scene,
    ripples: Ripples,
    opts: WaterSplashControllerOptions = {},
  ) {
    this.prevLookValue = waterSplashLook.value
    this.prevSprayValue = waterSpray.value
    this.prevGraphicsLevel = graphicsLevel.value
    // Desktop tier so Forge showcases the full droplet/foam pool matching desktop gameplay.
    if (graphicsLevel.value < 2) params.set(graphicsLevel.def.id, 2)
    if (!waterSpray.value) params.set(waterSpray.def.id, true)

    this.look = opts.initialLook ?? 1
    this.activeTrigger = opts.initialTrigger ?? 'omega-entry'
    this.autoPulse = opts.autoPulse ?? true
    this.cycleLooks = opts.cycleLooks ?? false
    this.slowMo = opts.slowMo ?? false
    this.onLookChange = opts.onLookChange
    this.onPulse = opts.onPulse

    this.spray = new Spray(scene, ripples, { liquidHeightAt: () => 0 }, 'water')
    params.set(waterSplashLook.def.id, this.look)
    this.spray.update(0)
  }

  setLook(look: SplashLookId): void {
    this.look = look
    params.set(waterSplashLook.def.id, look)
    this.onLookChange?.(look)
  }

  /** Advance one splash look (1 -> 2 -> 3 -> 1) cleanly without rebuilding shaders. */
  nextLook(): SplashLookId {
    const next: SplashLookId = this.look === 1 ? 2 : this.look === 2 ? 3 : 1
    this.setLook(next)
    return next
  }

  /** Fire a real `Spray` entry or leading+trailing upward breach event at the ocean patch center. */
  trigger(kind: SplashTriggerKind = this.activeTrigger): void {
    this.activeTrigger = kind
    this.pulseTimer = 0
    const id = `forge-${kind}-${++this.triggerSeq}`

    if (kind === 'omega-entry' || kind === 'buggy-entry') {
      this.activeBreach = null
      const isOmega = kind === 'omega-entry'
      const shape: WakeShape = isOmega
        ? { ball: 0, beam: 1.4, mass: 4200, height: 2.8, under: -2.0 }
        : { ball: 0, beam: 1.2, mass: 30, height: 1.6, under: -1.5 }
      const vy = isOmega ? -12.0 : -8.5
      const vz = isOmega ? -16.0 : -11.1 // combined speed: ~20.0 m/s (Omega) / ~14.0 m/s (Buggy)
      // Step 1: prime clear-air approach just above the waterline so `SpraySim` detects clean entry.
      this.posScratch.set(0, 1.8, 2.2)
      this.velScratch.set(0, vy, vz)
      this.spray.vehicle(id, this.posScratch, this.velScratch, 0, 0.016, shape, false, false)
      // Step 2: strike the ocean surface at target entry velocity.
      this.posScratch.set(0, 0, 0)
      const hitShape: WakeShape = { ...shape, under: -shape.height! * 0.55 }
      this.spray.vehicle(id, this.posScratch, this.velScratch, 0.45, 0.016, hitShape, false, true)
      this.spray.settleDrawn()
      this.onPulse?.(kind, this.look)
      return
    }

    // Upward Breach (Leading + Trailing #539): prime deep submerged Zorb/hull then ascend smoothly.
    const shape: WakeShape = { ball: 2.3, beam: 2.3, mass: 1200, height: 4.6, under: 8.5 }
    this.posScratch.set(0, -10.8, 0)
    this.velScratch.set(0, 13.5, -2.5)
    this.spray.vehicle(id, this.posScratch, this.velScratch, 1, 0.016, shape, false, false)
    this.activeBreach = {
      elapsed: 0,
      duration: 0.72,
      id,
      shape,
    }
    this.onPulse?.(kind, this.look)
  }

  /** Step the splash simulation, active upward breach motion, and optional Auto-Pulse loop. */
  step(rawDt: number): number {
    const clampedRaw = Math.max(0, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 0))
    const simDt = clampedRaw * (this.slowMo ? SLOW_MO_SCALE : 1.0)

    if (this.activeBreach && simDt > 0) {
      const b = this.activeBreach
      b.elapsed += simDt
      const t = Math.min(1, b.elapsed / b.duration)
      // Smoothly ascend from under = +8.5 m through 0 (leading breach) to under = -6.0 m (trailing breach)
      const under = 8.5 - t * 14.5
      const radius = b.shape.ball || 2.3
      const centerY = -under - radius
      const sub = Math.max(0, Math.min(1, (under + 2 * radius) / (2 * radius)))
      this.posScratch.set(0, centerY, -t * 1.8)
      this.velScratch.set(0, 13.5, -2.5)
      this.spray.vehicle(
        b.id,
        this.posScratch,
        this.velScratch,
        sub,
        simDt,
        { ...b.shape, under },
        false,
        false,
      )
      if (t >= 1) this.activeBreach = null
    }

    this.spray.update(simDt)
    this.spray.settleDrawn()

    if (this.autoPulse) {
      this.pulseTimer += clampedRaw
      if (this.pulseTimer >= AUTO_PULSE_INTERVAL_S) {
        this.pulseTimer = 0
        if (this.cycleLooks) this.nextLook()
        this.trigger(this.activeTrigger)
      }
    }

    return simDt
  }

  /** Restore global params and release Spray GPU resources cleanly. */
  dispose(): void {
    this.activeBreach = null
    this.spray.dispose()
    params.set(waterSplashLook.def.id, this.prevLookValue)
    params.set(waterSpray.def.id, this.prevSprayValue)
    params.set(graphicsLevel.def.id, this.prevGraphicsLevel)
  }
}
