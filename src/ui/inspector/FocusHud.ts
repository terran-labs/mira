import { formatInt } from '../formatNumber'
import type { Vehicle } from '../../vehicles/Vehicle'
import { cleanBotKind } from '../../../shared/protocol'
/**
 * The display shown while the cursor is captured and the player is driving: almost nothing.
 * A reticle at the centre of the view and a few readings drawn as thin lines and small
 * capitals, in the manner of a flight instrument. The Focus display setting is Arc or Off,
 * and the reticle a Dot or a Ring (Horizon, Telemetry and the Bracket reticle were removed on
 * 30 November 2026: they crowded other labels, and the bracket read as a targeting sight).
 *
 *   Arc        speed and altitude as two arcs either side of the view, the planet and biome
 *              above. No heading: the minimap shows direction (the owner, 22 November 2026).
 *   Off        only the reticle.
 *
 * It is all SVG and text. Nothing here draws unless the display is visible.
 */
import { setLiveText } from '../liveText'
import { focusStyle, reticleStyle } from './params'
import { FALLBACK_TOP_SPEED, HEIGHT_FULL_SCALE } from './instrumentScales'
import './focus-readouts.css'
import { displayUnits, heightUnit, heightValue, speedUnit, speedValue, wholeNumber } from '../units'

export interface Telemetry {
  /** The speed, in m/s, at which the speed crescent reads full: the vehicle's own (instrumentScales.ts). */
  speedScale?: number
  /** The height, in m, at which the altitude crescent reads full (instrumentScales.ts). */
  heightScale?: number
  /** Metres per second. */
  speed: number
  /** Resolved Jet thrust, -1 to 1; absent for other vehicles. */
  thrust?: number
  /** True while Jet flight throttle is latched (double-tap E/Q). */
  thrustHeld?: boolean
  /** Normalized Omega propulsion output (0 to 1) while in Ride view; absent otherwise (#788). */
  drive?: number
  /** Cabin dashboard opacity (0 to 1) from Ride fade for the passive portrait drive meter (#788). */
  driveOpacity?: number
  /** Metres above sea level, from the vehicle's lowest contact surface; negative below it. */
  altitude: number
  /** Radians; 0 faces -Z (north on the minimap). */
  heading: number
  /** The world's name, for example "Alpine · Harimos". */
  world: string
  /** The hour on this world, 0 to 24. */
  hour: number
  /** Launch mode (#922): 0 off, 1 armed, 2 the motor spinning up, 3 ready. Left out: off. */
  launch?: number
}
export const thrustPercent = (value: number) => `${formatInt(Math.round(Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0)) * 100))}%`
/** A held pedal and an automatic hold both drive at full throttle. Only the latch identifies the latter. */
export function buggyForwardHeld(vehicle: Pick<Vehicle, 'kind' | 'zorbed' | 'throttleLatchState'> | null): boolean {
  return vehicle?.throttleLatchState === 1 && !vehicle.zorbed && cleanBotKind(vehicle.kind) === 'buggy'
}
/**
 * Live propulsion readout and cabin fade opacity for Omega's passive portrait Ride drive meter (#788).
 * Returns null for non-Omega vehicles, outside Ride camera, inside a Zorb, during materialization,
 * or once the Ride dashboard fade has cleared the solid cabin fascia completely.
 */
export function omegaRideDriveTelemetry(
  vehicle: { kind?: string; zorbed?: boolean; driveReadout?: number; object?: { userData?: { materializing?: boolean } } } | null | undefined,
  inRideCamera: boolean,
  dashboardSolid: number,
): { drive: number; opacity: number } | null {
  if (!inRideCamera || !vehicle || vehicle.kind !== 'omega' || vehicle.zorbed || vehicle.object?.userData?.materializing) return null
  const opacity = Number.isFinite(dashboardSolid) ? Math.max(0, Math.min(1, dashboardSolid)) : 0
  if (opacity <= 0.005) return null
  const raw = vehicle.driveReadout
  const drive = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0
  return { drive, opacity }
}
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
/** Compass bearing in degrees, 0 north, clockwise, from the game's heading. */
export const bearing = (heading: number) => Number.isFinite(heading) ? ((-(heading * 180) / Math.PI) % 360 + 360) % 360 : 0
export const compassPoint = (degrees: number) => Number.isFinite(degrees) ? POINTS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8] : 'N'
// An arc of radius 210 from 150 to 210 degrees (left) or -30 to 30 (right), as an SVG path.
const DEG_TO_RAD = Math.PI / 180
const arc = (from: number, to: number) => { const p = (a: number) => `${(Math.cos(a * DEG_TO_RAD) * 210).toFixed(1)} ${(Math.sin(a * DEG_TO_RAD) * 210).toFixed(1)}`; return `M${p(from)}A210 210 0 0 ${to > from ? 1 : 0} ${p(to)}` }
const LEFT_ARC_CACHE = new Array<string | undefined>(201)
const RIGHT_ARC_CACHE = new Array<string | undefined>(201)
const LEFT_ARC_PREFIX = `M${(Math.cos(150 * DEG_TO_RAD) * 210).toFixed(1)} ${(Math.sin(150 * DEG_TO_RAD) * 210).toFixed(1)}A210 210 0 0 1 `
const RIGHT_ARC_PREFIX = `M${(Math.cos(30 * DEG_TO_RAD) * 210).toFixed(1)} ${(Math.sin(30 * DEG_TO_RAD) * 210).toFixed(1)}A210 210 0 0 0 `

/**
 * The bold part of a crescent: one arc from its bottom end, `fraction` of the way to its top
 * (clamped 0 to 1), drawn as its own path. It used to be the whole arc with a dash (pathLength 100
 * and a dash offset), but the accent's non-scaling stroke makes browsers measure dashes in screen
 * pixels, not path units, so the dash repeated and a bold run showed at the top even at zero (the
 * owner, 25 November 2026). `start` is the bottom end's angle and `turn` +1 (left crescent, which
 * climbs clockwise) or -1 (right). Nothing is drawn at zero. Returns the fill in 1/200ths, written
 * only when it changes.
 */
function fillArc(path: SVGPathElement, last: number, start: number, turn: 1 | -1, fraction: number): number {
  const steps = Math.round(Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)) * 200)
  if (steps !== last) {
    if (steps === 0) {
      path.setAttribute('d', '')
    } else {
      const cache = turn === 1 ? LEFT_ARC_CACHE : RIGHT_ARC_CACHE
      let d = cache[steps]
      if (d === undefined) {
        const a = (start + turn * 0.3 * steps) * DEG_TO_RAD
        d = `${turn === 1 ? LEFT_ARC_PREFIX : RIGHT_ARC_PREFIX}${(Math.cos(a) * 210).toFixed(1)} ${(Math.sin(a) * 210).toFixed(1)}`
        cache[steps] = d
      }
      path.setAttribute('d', d)
    }
  }
  return steps
}

export class FocusHud {
  readonly element = document.createElement('div')
  private readonly speedEl: HTMLElement | null
  private readonly altitudeEl: HTMLElement | null
  private readonly speedUnitEl: HTMLElement | null
  private readonly heightUnitEl: HTMLElement | null
  private readonly worldEl: HTMLElement | null
  private readonly thrustEl: HTMLElement | null
  private readonly driveEl: HTMLElement | null
  private readonly driveFillEl: HTMLElement | null
  /** The THRUST lines, cached so the per-frame update neither queries nor allocates. */
  private thrustRows: HTMLElement[] = []
  private thrustHoldEl: HTMLElement | null = null
  private speedArc!: SVGPathElement
  private altitudeArc!: SVGPathElement
  /** The fill last drawn on each crescent, in 1/400ths, so a path is rewritten only when it changes. */
  private speedFill = -1
  private altitudeFill = -1
  private thrustShown = false
  private thrustHeldShown = false
  private driveShown = false
  private lastStyle = -1
  private lastReticle = -1
  private lastUnits = -1
  private lastWorld = ''
  private lastSpeedInt = NaN
  private lastAltInt = NaN
  private lastThrustInt = NaN
  private lastDriveStep = -1
  private lastDriveFadeStep = -1
  private lastDrawAt = -Infinity
  private readonly launchEl: HTMLElement | null
  private readonly launchWordEl: HTMLElement | null
  private lastLaunch = 0
  constructor(parent: HTMLElement) {
    this.element.className = 'focus-hud'; this.element.setAttribute('aria-hidden', 'true')
    this.element.innerHTML = `<svg viewBox="-800 -450 1600 900" preserveAspectRatio="xMidYMid slice">
      <g data-reticle="0 1"><circle class="fh-dot" r="2.6"/></g>
      <g data-reticle="1"><circle class="fh-line" r="13"/></g>
      <g data-style="0"><path class="fh-faint" d="${arc(150, 210)}"/><path class="fh-faint" d="${arc(30, -30)}"/><path class="fh-accent" data-arc="speed" d=""/><path class="fh-accent" data-arc="altitude" d=""/></g>
    </svg>
    <div class="fh-read fh-left" data-style="0"><b><span data-t="speed"></span><span class="fh-caption"><i data-t="speedUnit"></i><small>SPEED</small></span></b><div class="fh-drive" data-drive hidden><span class="fh-drive-label">DRIVE</span><span class="fh-drive-track"><span class="fh-drive-fill" data-drive-fill></span></span></div></div>
    <div class="fh-read fh-right" data-style="0"><b><span data-t="altitude"></span><span class="fh-caption"><i data-t="heightUnit"></i><small title="Altitude above sea level">ALT</small></span></b><small data-thrust hidden>THRUST <span data-t="thrust"></span><span data-thrust-hold hidden> · HOLD</span></small></div>
    <div class="fh-read fh-top" data-style="0"><small data-t="world"></small></div>
    <div class="fh-launch" data-phase="0"><b>LAUNCH</b><i>ARMED</i></div>`
    this.speedEl = this.element.querySelector<HTMLElement>('[data-t="speed"]')
    this.altitudeEl = this.element.querySelector<HTMLElement>('[data-t="altitude"]')
    this.speedUnitEl = this.element.querySelector<HTMLElement>('[data-t="speedUnit"]')
    this.heightUnitEl = this.element.querySelector<HTMLElement>('[data-t="heightUnit"]')
    this.worldEl = this.element.querySelector<HTMLElement>('[data-t="world"]')
    this.thrustEl = this.element.querySelector<HTMLElement>('[data-t="thrust"]')
    this.driveEl = this.element.querySelector<HTMLElement>('[data-drive]')
    this.driveFillEl = this.element.querySelector<HTMLElement>('[data-drive-fill]')
    this.thrustRows = [...this.element.querySelectorAll<HTMLElement>('[data-thrust]')]
    this.thrustHoldEl = this.element.querySelector<HTMLElement>('[data-thrust-hold]')
    this.launchEl = this.element.querySelector<HTMLElement>('.fh-launch')
    this.launchWordEl = this.launchEl?.querySelector<HTMLElement>('i') ?? null
    // Drawn every frame: held once, as the markup above is built once.
    this.speedArc = this.element.querySelector<SVGPathElement>('[data-arc=speed]')!
    this.altitudeArc = this.element.querySelector<SVGPathElement>('[data-arc=altitude]')!
    parent.append(this.element)
  }
  /** Call every frame; it does nothing unless the display is on screen. */
  update(visible: boolean, t: Telemetry): void {
    const styleNum = Math.round(focusStyle.value), reticleNum = Math.round(reticleStyle.value)
    if (styleNum !== this.lastStyle) { this.lastStyle = styleNum; this.element.dataset.showStyle = String(styleNum) }
    if (reticleNum !== this.lastReticle) { this.lastReticle = reticleNum; this.element.dataset.showReticle = String(reticleNum) }
    // Launch mode's badge (#922): over the reticle, whatever the instrument style. Always laid out and
    // shown by opacity alone, so arming moves nothing; the word stays through the fade out.
    const launch = visible ? t.launch ?? 0 : 0
    if (launch !== this.lastLaunch) {
      this.lastLaunch = launch
      if (this.launchEl) this.launchEl.dataset.phase = String(launch)
      if (this.launchWordEl && launch > 0) this.launchWordEl.textContent = launch === 3 ? 'READY' : launch === 2 ? 'SPIN UP' : 'ARMED'
    }
    if (!visible || styleNum !== 0) return
    // Only the Jet reports thrust; every other vehicle leaves it undefined and the line hides.
    const thrust = t.thrust !== undefined
    if (thrust !== this.thrustShown) {
      this.thrustShown = thrust
      for (let i = 0; i < this.thrustRows.length; i++) this.thrustRows[i].hidden = !thrust
    }
    if (thrust) {
      const ti = Math.round(Math.max(-1, Math.min(1, Number.isFinite(t.thrust!) ? t.thrust! : 0)) * 100)
      if (ti !== this.lastThrustInt) { this.lastThrustInt = ti; if (this.thrustEl) setLiveText(this.thrustEl, `${formatInt(ti)}%`) }
      const held = Boolean(t.thrustHeld)
      if (held !== this.thrustHeldShown) { this.thrustHeldShown = held; if (this.thrustHoldEl) this.thrustHoldEl.hidden = !held }
    } else if (this.thrustHeldShown) {
      this.thrustHeldShown = false
      if (this.thrustHoldEl) this.thrustHoldEl.hidden = true
    }
    // Passive portrait Ride drive meter for Omega (#788): CSS keeps it hidden outside portrait touch.
    const driveFade = t.driveOpacity === undefined ? 1 : Math.max(0, Math.min(1, Number.isFinite(t.driveOpacity) ? t.driveOpacity : 0))
    const driveActive = t.drive !== undefined && driveFade > 0.005
    let driveForce = false
    if (driveActive !== this.driveShown) {
      this.driveShown = driveActive
      if (this.driveEl) this.driveEl.hidden = !driveActive
      if (driveActive) driveForce = true
    }
    if (driveActive) {
      const fadeStep = Math.round(driveFade * 100)
      if (fadeStep !== this.lastDriveFadeStep) {
        this.lastDriveFadeStep = fadeStep
        this.driveEl?.style.setProperty('--fh-drive-fade', (fadeStep / 100).toFixed(2))
      }
      const driveStep = Math.round(Math.max(0, Math.min(1, Number.isFinite(t.drive!) ? t.drive! : 0)) * 100)
      if (driveForce || driveStep !== this.lastDriveStep) {
        this.lastDriveStep = driveStep
        this.driveFillEl?.style.setProperty('--fh-drive-level', (driveStep / 100).toFixed(2))
      }
    }
    const units = displayUnits.value
    let forceDraw = false
    if (units !== this.lastUnits) {
      this.lastUnits = units
      this.lastSpeedInt = NaN
      this.lastAltInt = NaN
      forceDraw = true
      if (this.speedUnitEl) setLiveText(this.speedUnitEl, speedUnit(units))
      if (this.heightUnitEl) setLiveText(this.heightUnitEl, heightUnit(units))
    }
    if (t.world !== this.lastWorld) { this.lastWorld = t.world; if (this.worldEl) setLiveText(this.worldEl, t.world) }
    // Throttle full-screen SVG path + readout mutations to 20 Hz so mobile Skia/Blink does not
    // re-rasterize and double-drop-shadow the full viewport SVG at 60-120 Hz.
    const now = typeof performance !== 'undefined' ? performance.now() : 0
    if (!forceDraw && now - this.lastDrawAt < 50) return
    this.lastDrawAt = now
    const sv = speedValue(t.speed, units), speedInt = Number.isFinite(sv) ? Math.round(sv) : 0
    if (speedInt !== this.lastSpeedInt) { this.lastSpeedInt = speedInt; if (this.speedEl) setLiveText(this.speedEl, wholeNumber(speedInt)) }
    const av = heightValue(t.altitude, units), altInt = Number.isFinite(av) ? Math.round(av) : 0
    if (altInt !== this.lastAltInt) { this.lastAltInt = altInt; if (this.altitudeEl) setLiveText(this.altitudeEl, wholeNumber(altInt)) }
    this.speedFill = fillArc(this.speedArc, this.speedFill, 150, 1, Math.abs(t.speed) / (t.speedScale ?? FALLBACK_TOP_SPEED))
    this.altitudeFill = fillArc(this.altitudeArc, this.altitudeFill, 30, -1, Math.max(0, t.altitude) / (t.heightScale ?? HEIGHT_FULL_SCALE))
  }
  dispose(): void { this.element.remove() }
}
