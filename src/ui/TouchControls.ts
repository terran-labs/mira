import type { VehicleKind } from '../vehicles'
import type { Input } from '../core/Input'
import type { GearControls, GearRack } from '../gear/Gear'
import { params } from '../../shared/params'
import { CAMERA_MODE, normalizeCameraMode } from '../core/cameraModes'
import './touch-stick.css'
import { thumbLayout, watchTouchInUse } from './touchInUse'
import { persistHandedness, touchCameraGestures, touchAimCurve, touchAimRadius, touchAimSpeed, touchLeftHanded, touchPinchSpeed, touchRole } from './TouchPreferences'
import { CameraGestures } from './cameraGestures'
import { AimTouches, TagStick, type TagMode, type Zone } from './tagStick'
import { setTouchAiming } from '../core/touchAim'
import { watchScreenEdges } from './screenEdges'

/*
 * The floating thumb stick: pure maths, exported for tests/ui/touch-stick.test.ts.
 *
 * The response is the one the permanent stick had: the finger's offset from the base centre,
 * divided by the radius, clamped to the unit circle, with each axis zeroed inside a dead zone
 * of 0.08 (and not rescaled outside it). The radius is 0.34 of the base's width, which the
 * stylesheets size per layout (140, 124 or 110 px), so the travel is unchanged too.
 */
export const STICK_RADIUS_SCALE = 0.34
export const STICK_DEAD_ZONE = 0.08
/** How far a touch moves, in CSS px, before it is a drag rather than a tap. */
export const DRAG_THRESHOLD = 8
/** Drags that start within this fraction of the screen width, from the driving hand's edge, drive. */
export { STICK_REGION } from './TouchPreferences'

/** One press per physical button, even when two fingers overlap on it. */
export function bindThrottleButton(
  button: HTMLButtonElement, input: Input, direction: 1 | -1, enabled: () => boolean,
  held: (down: boolean) => void, signal: AbortSignal, jetTapTiming?: () => boolean,
): () => void {
  const pointers = new Set<number>()
  button.addEventListener('pointerdown', event => {
    if (!enabled() || input.suspended || input.typing || input.throttleBlocked) return
    event.preventDefault()
    try { button.setPointerCapture(event.pointerId) } catch {}
    if (!pointers.size) {
      input.pressThrottle(direction, event.timeStamp)
      held(true)
    }
    pointers.add(event.pointerId)
  }, { signal })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    button.addEventListener(name, event => {
      if (!pointers.delete(event.pointerId)) return
      if (name !== 'pointerup') input.cancelThrottle()
      if (!pointers.size) {
        input.releaseThrottle(direction, name === 'pointerup' && jetTapTiming?.() ? event.timeStamp : undefined)
        held(false)
      }
    }, { signal })
  }
  return () => {
    if (!pointers.size) return
    for (const id of pointers) {
      if (button.hasPointerCapture?.(id)) try { button.releasePointerCapture(id) } catch {}
    }
    pointers.clear()
    input.releaseThrottle(direction)
    input.cancelThrottle()
    held(false)
  }
}

export interface StickPoint { x: number; y: number }
export const stickRadius = (baseWidth: number): number => baseWidth * STICK_RADIUS_SCALE
/** One axis through the dead zone. */
export const stickResponse = (value: number): number => Math.abs(value) < STICK_DEAD_ZONE ? 0 : value
/**
 * The deflection, from -1 to 1 on each axis with screen y down, written into `out`.
 * A finger past the radius gives a unit vector; a zero radius gives no deflection.
 */
export function stickVector(origin: Readonly<StickPoint>, fingerX: number, fingerY: number, radius: number, out: StickPoint): StickPoint {
  if (!(radius > 0)) { out.x = 0; out.y = 0; return out }
  const invR = 1 / radius
  const x = (fingerX - origin.x) * invR, y = (fingerY - origin.y) * invR
  const lenSq = x * x + y * y
  if (lenSq > 1) {
    const invLen = 1 / Math.sqrt(lenSq)
    out.x = x * invLen; out.y = y * invLen
  } else {
    out.x = x; out.y = y
  }
  return out
}
/** True once a touch has moved far enough from where it went down to be a drag. */
const DRAG_THRESHOLD_SQ = DRAG_THRESHOLD * DRAG_THRESHOLD
export const isDrag = (fromX: number, fromY: number, x: number, y: number): boolean => {
  const dx = x - fromX, dy = y - fromY
  return dx * dx + dy * dy >= DRAG_THRESHOLD_SQ
}

/**
 * A toggle button's aria-pressed, written only when it changes. update() runs every frame, and
 * Chrome counts a same-value setAttribute as an attribute change: the shell's :has() rules are
 * re-checked and the glass layer's mutation observer wakes, though nothing moved.
 */
function pressed(button: HTMLElement | undefined, on: boolean): void {
  const value = on ? 'true' : 'false'
  if (button && button.getAttribute('aria-pressed') !== value) button.setAttribute('aria-pressed', value)
}

const DRIVEN_KEY = 'mira.touch.driven'
function readDriven(): boolean { try { return localStorage.getItem(DRIVEN_KEY) === '1' } catch { return false } }
function writeDriven(): void { try { localStorage.setItem(DRIVEN_KEY, '1') } catch { /* No storage: the hint returns next session. */ } }

/** Each control owns its pointer so driving and tagging can happen simultaneously. */
export interface TouchGear { attached(): boolean; letGo(): void; setReel(direction: 0 | 1): void }
/** How the Tag button reaches the gear in hand (bound by the Shell; see src/ui/tagStick.ts). */
export interface TouchTag {
  /** What a press does with the gear in hand now. */
  mode(): TagMode
  /** Press the tag control for exactly one physics step. */
  tap(): void
  /** Drop a held charge or carry without sending it. */
  cancel(): void
}
interface GearButtonLabel { readonly text: string; readonly name: string }

const tagLabel: GearButtonLabel = { text: 'TAG', name: 'Tag with Plasma Tag' }
const gearButtonLabels: Partial<Record<string, GearButtonLabel>> = {
  'red:charge': { text: 'CHARGE', name: 'Charge Plasma Thunder' },
  'red:fire': { text: 'SEND', name: 'Send Plasma Thunder on release' },
  'pester:launch': { text: 'SEND', name: 'Send a Chaser' },
  'bungee:launch': { text: 'HOOK', name: 'Hook with Grapple' },
  // The rack advertises Let go for the flying hook, but the primary trigger leaves it alone.
  'bungee:release': { text: 'WAIT', name: 'Wait for Grapple to attach' },
  'bungee:reelIn': { text: 'REEL', name: 'Reel in Grapple' },
  'yoink:grab': { text: 'GRAB', name: 'Grab with Yoink' },
  'yoink:fling': { text: 'FLING', name: 'Fling with Yoink on release' },
  'portal:placeA': { text: 'PORTAL A', name: 'Place amber Portal A' },
  'portal:placeB': { text: 'PORTAL B', name: 'Place cyan Portal B' },
  'portal:placeNext': { text: 'PORTAL', name: 'Place portal A or B' },
}

/** How long the reticle and the camera aim outlast the lift, ms: a release shot still goes where it pointed. */
export const TAG_FADE_MS = 150
/** Pinch adjusts orbit distance or cockpit magnification. */
const zoomableCamera = (): boolean => {
  const mode = normalizeCameraMode(Number(params.get('camera.mode')?.value ?? 0))
  return mode === CAMERA_MODE.orbit || mode === CAMERA_MODE.ride
}
/**
 * One move of the drive stick, `x` right and `y` down in stick units: to the vehicle, or to
 * `elsewhere` when set (build mode's camera, #542), in which case the vehicle gets nothing.
 */
export function routeStick(input: Pick<Input, 'external' | 'sampleTouchDrive'>, elsewhere: ((x: number, y: number) => void) | null, x: number, y: number, timeMs?: number): void {
  if (elsewhere) { elsewhere(stickResponse(x), stickResponse(-y)); return }
  input.external.x = stickResponse(x)
  input.sampleTouchDrive(stickResponse(-y), timeMs)
}

export class TouchControls {
  readonly element = document.createElement('div')
  private readonly abort = new AbortController()
  private readonly resetters: (() => void)[] = []
  private active = false
  readonly available = navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches
  /** Whether this device has driven with the stick, so the first-run hint can stay away. */
  private driven = readDriven()
  private hint?: HTMLElement
  private kind: VehicleKind = 'buggy'
  /** Camera look in CSS px of finger travel, from the aiming hand. ChaseCamera listens for mira:look. */
  /**
   * Where the drive stick goes instead of the vehicle, while set (build mode on a phone, #542: it
   * moves the build camera). The vehicle then gets no drive input from the stick and stays parked;
   * clearing it hands the stick back. `x` right, `y` forward, each -1 to 1; 0, 0 on release.
   */
  private steerTarget: ((x: number, y: number) => void) | null = null
  steerElsewhere(target: ((x: number, y: number) => void) | null): void {
    this.steerTarget?.(0, 0)
    this.steerTarget = target
    // Let go of any drive already held, so the vehicle stops taking it either way.
    this.input.external.x = 0
    this.input.sampleTouchDrive(0)
    // A throttle latched by a full stroke would keep the vehicle going under nobody's thumb.
    if (target) this.input.cancelThrottle()
    this.syncHandedness()
  }
  onLook = (dx: number, dy: number): void => { window.dispatchEvent(new CustomEvent('mira:look', { detail: { dx, dy } })) }
  /** Camera zoom in wheel pixels, positive out. ChaseCamera listens for mira:zoom. */
  onZoom = (deltaY: number): void => { window.dispatchEvent(new CustomEvent('mira:zoom', { detail: { deltaY } })) }
  /** The gear behind the Tag button. Unbound, Tag holds the tag control as it always did. */
  tag?: TouchTag
  private readonly aimOpts = { speed: 0, radius: 0, curve: 0 }
  private readonly tagStick = new TagStick({
    fire: (on) => { this.input.external.fire = on },
    tap: () => { if (this.tag) this.tag.tap(); else this.input.external.fire = true },
    cancel: () => { this.tag?.cancel(); this.input.external.fire = false },
    look: (dx, dy) => this.onLook(dx, dy),
  }, () => {
    this.aimOpts.speed = touchAimSpeed.value
    this.aimOpts.radius = touchAimRadius.value
    this.aimOpts.curve = touchAimCurve.value
    return this.aimOpts
  })
  private lastFrame = 0
  private fadeTimer = 0
  private cancelRing?: HTMLElement
  private cordButtons: HTMLElement[] = []
  private throttleButtons: HTMLElement[] = []
  private allButtons: HTMLElement[] = []
  private specialButton?: HTMLElement
  private waveButton?: HTMLElement
  private flipButton?: HTMLElement
  private brakesButton?: HTMLElement
  private readonly buttonReleasers = new Map<HTMLElement, () => void>()
  private actionsEl?: HTMLElement
  private stickLabel?: HTMLElement
  private hoverSubEnabled = false
  private hoverSubActive = false
  private hoverCanDive = false
  private zorbButton?: HTMLElement
  private gearButton?: HTMLButtonElement
  private gearButtonLabel?: GearButtonLabel
  private gearControls?: GearControls
  /** Shows Tag's held state and the Cancel ring; run on every Tag event and every held frame. */
  private syncTag = (): void => {}

  private using = false
  /** The player is on the touchscreen now, not on a mouse or keys beside it (touchInUse.ts, #972). */
  get inUse(): boolean { return this.using }
  /** The screen is laid out for thumbs. Decided at the start; it never follows `inUse`. */
  readonly layout: boolean

  constructor(private readonly input: Input, parent: HTMLElement = document.body) {
    this.element.className = 'touch-controls'
    this.element.setAttribute('aria-label', 'Touch driving controls')
    this.element.hidden = true
    const device = {
      available: this.available, coarse: matchMedia('(pointer: coarse)').matches, fine: matchMedia('(any-pointer: fine)').matches,
      captures: typeof this.element.requestPointerLock === 'function',
    }
    this.layout = thumbLayout(device)
    if (!this.available) return
    this.setUsing(watchTouchInUse(window, device, () => input.typing, inUse => { this.setUsing(inUse); this.enabled = this.active }, this.abort.signal))
    // Every thumb button is the shared glass button (liquid-glass, shell.css), round; this file
    // and touch-stick.css set only its size, place and states.
    this.element.innerHTML = `<div class="touch-stick touch-float" aria-hidden="true"><span class="touch-knob"></span></div><div class="touch-stick-hint" hidden><span class="touch-stick-ghost"><span></span></span><span class="touch-stick-label">Drag on the left to drive</span></div><div class="touch-actions"><button type="button" class="liquid-glass glass-round" data-action="throttleUp" hidden>THR +</button><button type="button" class="liquid-glass glass-round" data-action="throttleDown" hidden>THR −</button><button type="button" class="liquid-glass glass-round" data-action="special" aria-pressed="false">WINGS</button><button type="button" class="liquid-glass glass-round" data-action="brakes">BRAKE</button><button type="button" class="liquid-glass glass-round" data-action="wave" hidden>WAVE</button><button type="button" class="liquid-glass glass-round" data-action="flip" aria-label="Flip upright" hidden>FLIP</button><button type="button" class="liquid-glass glass-round" data-action="zorb" aria-pressed="false">ZORB</button><button type="button" class="liquid-glass glass-round" data-action="letOut" hidden>LET OUT</button><button type="button" class="liquid-glass glass-round" data-action="letGo" hidden>LET GO</button><button type="button" class="liquid-glass glass-round touch-fire" data-action="fire">TAG</button></div><div class="touch-cancel" aria-hidden="true"><span>Cancel</span></div>`
    parent.append(this.element)
    // Read every frame by update(): held once, as the markup above is built once.
    this.cordButtons = [...this.element.querySelectorAll<HTMLElement>('[data-action="letOut"], [data-action="letGo"]')]
    this.throttleButtons = [...this.element.querySelectorAll<HTMLElement>('[data-action^="throttle"]')]
    this.allButtons = [...this.element.querySelectorAll<HTMLElement>('button')]
    this.specialButton = this.element.querySelector<HTMLElement>('[data-action="special"]') ?? undefined
    this.zorbButton = this.element.querySelector<HTMLElement>('[data-action="zorb"]') ?? undefined
    this.waveButton = this.element.querySelector<HTMLElement>('[data-action="wave"]') ?? undefined
    this.flipButton = this.element.querySelector<HTMLElement>('[data-action="flip"]') ?? undefined
    this.brakesButton = this.element.querySelector<HTMLElement>('[data-action="brakes"]') ?? undefined
    this.actionsEl = this.element.querySelector<HTMLElement>('.touch-actions') ?? undefined
    this.stickLabel = this.element.querySelector<HTMLElement>('.touch-stick-label') ?? undefined
    const signal = this.abort.signal
    this.hint = this.element.querySelector<HTMLElement>('.touch-stick-hint')!
    this.cancelRing = this.element.querySelector<HTMLElement>('.touch-cancel')!
    signal.addEventListener('abort', persistHandedness())
    // The side edges keep clear of the camera cutout only on the side that has one (screenEdges.ts).
    signal.addEventListener('abort', watchScreenEdges())
    const unwatch = params.onChange((id) => {
      if (id === touchCameraGestures.def.id) this.reset()
      if (id === touchLeftHanded.def.id) { this.reset(); this.syncHandedness() }
    })
    signal.addEventListener('abort', unwatch)
    const unsubClear = input.onClear?.(() => this.reset())
    if (unsubClear) signal.addEventListener('abort', unsubClear)
    this.syncHandedness()
    this.cameraGestures(signal)
    this.stick(signal)
    this.aim(signal)
    this.tagButton(signal)
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('button:not([data-action="fire"])')) {
      const action = button.dataset.action as 'brakes' | 'special' | 'throttleUp' | 'throttleDown' | 'zorb' | 'letOut' | 'letGo' | 'flip' | 'wave'
      if (action === 'throttleUp' || action === 'throttleDown') {
        const reset = bindThrottleButton(button, input, action === 'throttleUp' ? 1 : -1, () => this.active && !button.hidden, down => {
          if (down) this.thrust.add(action)
          else this.thrust.delete(action)
          this.syncThrust()
          button.classList.toggle('held', down)
        }, signal, () => this.kind === 'jet')
        this.resetters.push(reset)
        this.trimResetters.push(reset)
        continue
      }
      const pointers = new Set<number>()
      let held = false
      const release = (lifted = false) => {
        const wasHeld = held
        held = false
        if (!lifted && this.kind === 'rey' && (action === 'brakes' || action === 'special')) {
          input.setReyTouchTap(action, false)
        }
        // The Cyber's THRUST is held: letting go stops the thrusters (Space's own release does the same, Cyber.fixedUpdate).
        if (action === 'special' && this.kind === 'cyber' && wasHeld) input.state.special = false
        for (const id of pointers) {
          if (button.hasPointerCapture?.(id)) try { button.releasePointerCapture(id) } catch {}
        }
        pointers.clear()
        if (action === 'special' && this.kind === 'rey' && wasHeld) input.external.z = 0
        if (action === 'letOut') { if (wasHeld) this.gear?.setReel(0) }
        else if (action === 'brakes') input.external[action] = false
        button.classList.remove('held')
      }
      this.resetters.push(release)
      this.buttonReleasers.set(button, release)
      button.addEventListener('pointerdown', (event) => {
        if (!this.active || button.hidden || input.suspended || input.typing) return
        event.preventDefault()
        try { button.setPointerCapture(event.pointerId) } catch {}
        const first = pointers.size === 0
        pointers.add(event.pointerId)
        if (!first) return
        held = true
        if (this.kind === 'rey' && (action === 'brakes' || action === 'special')) input.setReyTouchTap(action, true)
        if (action === 'special' && this.kind === 'rey') input.external.z = -1
        else if (action === 'special') input.pressSpecial()
        // The Z slot toggles the board for Rey and the ball for everyone else.
        else if (action === 'zorb') input.toggleZorb()
        // Drive the reel directly so a touch can never trigger a keyboard shortcut.
        else if (action === 'letGo') this.gear?.letGo()
        else if (action === 'letOut') this.gear?.setReel(1)
        // Flip upright, the U key: offered in BRAKE's place only while it can act (setFlipReady).
        else if (action === 'flip') input.requestFlip()
        else if (action === 'wave') input.requestWave()
        else { input.cancelThrottle(); input.external[action] = true }
        button.classList.add('held'); this.update()
      }, { signal })
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        button.addEventListener(name, (event) => {
          if (!pointers.delete(event.pointerId)) return
          if (!pointers.size) release(name === 'pointerup')
        }, { signal })
      }
    }
    // Rotation invalidates the old viewport coordinates. Release all held controls;
    // only a fresh touch may establish a new stick centre.
    window.addEventListener('resize', () => this.reset(), { signal })
    window.addEventListener('blur', () => this.reset(), { signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.reset() }, { signal })
    this.element.addEventListener('contextmenu', (event) => event.preventDefault(), { signal })
  }

  /**
   * The floating stick. The rule, as built:
   *
   * - A touch becomes a stick candidate when it goes down in the driving hand's 55% of the
   *   screen (the left for a right-handed player, the right for a left-handed one) on the
   *   game view itself (the game canvas or the bare page), not on a button, the gear selector,
   *   any panel or HUD element (those are other elements, so they are never the target). The
   *   minimap sits in the stick's corner and lets touches through to the canvas, so a touch on
   *   it drives too (the owner, 17 November 2026); it never aims. Nothing is prevented or
   *   captured at that point, so a tap reaches whatever is under it exactly as before.
   * - A candidate that moves 8 px becomes the stick: its base appears centred where the touch
   *   went down, the pointer is captured, and from then on the knob follows the finger. Past
   *   the radius the knob and output saturate; the base stays at touch-down. Lifting fades it out in 150 ms.
   * - Only one stick at a time: while one is active or pending, further touches in the region
   *   are ignored by the stick (they still reach whatever is under them).
   * - The network layer excludes touch pointers from mouse tagging; the other thumb owns
   *   the action buttons and aiming (see `aim`) while this one drives. Each finger is
   *   independent, so steering, aiming and holding a button all work at once.
   */
  private stick(signal: AbortSignal): void {
    const input = this.input
    const base = this.element.querySelector<HTMLElement>('.touch-stick')!
    const knob = base.querySelector<HTMLElement>('.touch-knob')!
    // Reused for every event: the move handler allocates nothing but the transform strings.
    const origin: StickPoint = { x: 0, y: 0 }, down: StickPoint = { x: 0, y: 0 }, vector: StickPoint = { x: 0, y: 0 }
    let pending: number | null = null, pointer: number | null = null, radius = 0, half = 0
    const place = () => {
      base.style.transform = `translate3d(${origin.x - half}px,${origin.y - half}px,0)`
      // A driving notice's face may be drawn by the glass shader into the canvas, under every
      // element, so no stacking order keeps the ring off it: the ring and knob are cut where a
      // shown notice is instead (an even-odd hole). Once per drag: the base stays put.
      const notice = document.querySelector<HTMLElement>('.mira-shell > .drive-notices > :not([hidden])')
      const r = notice?.getBoundingClientRect()
      const l = r ? r.left - (origin.x - half) : 0, t = r ? r.top - (origin.y - half) : 0, w = half * 2
      base.style.clipPath = r && r.width && l < w && t < w && l + r.width > 0 && t + r.height > 0
        ? `polygon(evenodd, 0 0, ${w}px 0, ${w}px ${w}px, 0 ${w}px, 0 0, ${l}px ${t}px, ${l + r.width}px ${t}px, ${l + r.width}px ${t + r.height}px, ${l}px ${t + r.height}px, ${l}px ${t}px)`
        : ''
    }
    const release = (timeMs?: number) => {
      const captured = pointer
      pending = null; pointer = null
      if (captured !== null && base.hasPointerCapture?.(captured)) try { base.releasePointerCapture(captured) } catch { /* Already gone. */ }
      input.external.x = 0
      input.sampleTouchDrive(0, timeMs)
      this.steerTarget?.(0, 0)
      base.classList.remove('is-active')
    }
    this.cancelDriveCandidate = () => { pending = null }
    const interrupt = (timeMs?: number) => {
      if (pointer !== null && this.kind !== 'jet') input.cancelThrottle()
      release(timeMs)
    }
    this.resetters.push(interrupt)
    const drive = (x: number, y: number, timeMs: number) => {
      stickVector(origin, x, y, radius, vector)
      routeStick(input, this.steerTarget, vector.x, vector.y, timeMs)
      knob.style.transform = `translate3d(${vector.x * radius}px,${vector.y * radius}px,0)`
    }
    const start = (event: PointerEvent) => {
      pending = null; pointer = event.pointerId
      origin.x = down.x; origin.y = down.y
      const width = base.offsetWidth
      half = width * 0.5; radius = stickRadius(width)
      try { base.setPointerCapture(pointer) } catch { /* The window listeners below still follow it. */ }
      place(); base.classList.add('is-active')
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('mira:driveActivity'))
      if (!this.driven) { this.driven = true; writeDriven(); this.syncHint() }
    }
    const candidate = (event: PointerEvent): boolean => this.role(event) === 'drive'
    addEventListener('pointerdown', (event) => {
      if (!this.active || input.suspended || input.typing || this.gestures.claimed(event.pointerId) || !candidate(event)) return
      if (pending !== null || pointer !== null) return
      pending = event.pointerId; down.x = event.clientX; down.y = event.clientY
    }, { capture: true, signal })
    addEventListener('pointermove', (event) => {
      const id = event.pointerId
      if (id === pending) { if (!isDrag(down.x, down.y, event.clientX, event.clientY)) return; start(event) }
      if (id === pointer) { event.preventDefault(); drive(event.clientX, event.clientY, event.timeStamp) }
    }, { capture: true, signal })
    const end = (event: PointerEvent) => {
      if (event.pointerId === pending) pending = null
      if (event.pointerId !== pointer) return
      if (event.type === 'pointerup') release(event.timeStamp)
      else interrupt(event.timeStamp)
    }
    for (const name of ['pointerup', 'pointercancel'] as const) addEventListener(name, end, { capture: true, signal })
    base.addEventListener('lostpointercapture', end, { signal })
  }

  private pointInside(el: Element | null, x: number, y: number): boolean {
    if (!el) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }

  /** What a touch that just went down should do: see `touchRole`. */
  private role(event: PointerEvent, camera = false): 'drive' | 'aim' | null {
    if (event.pointerType !== 'touch') return null
    const target = event.target
    const x = event.clientX, y = event.clientY
    // A driving notice (the slow-frames offer, race status) shows exactly while someone drives,
    // where the steering thumb rests. Its body lets touches through (touch-stick.css); a touch
    // that lands on one of its buttons may still become the stick if it drags, which captures
    // the pointer so the button is never pressed. A tap that does not drag presses it as before.
    // On the aiming side such a button stays a plain button.
    const onNotice = target instanceof Element && !!target.closest('.drive-notices button')
    if (camera) {
      if (onNotice) return null
      const blockers = document.querySelectorAll('.drive-notices > :not([hidden]), #mira-build-notice:not([hidden]), .gs-drum')
      for (let i = 0; i < blockers.length; i++) if (this.pointInside(blockers[i], x, y)) return null
    }
    const role = touchRole({
      x, width: innerWidth, leftHanded: touchLeftHanded.value,
      onGameView: onNotice || target === document.body || target === document.documentElement || (target instanceof HTMLCanvasElement && !target.closest('.mira-shell, .touch-controls')),
      // The minimap lets touches through to the canvas, and the gaps between action buttons are
      // canvas too, so both are tested by position.
      onMinimap: this.pointInside(document.querySelector('.shell-minimap'), x, y),
      onActions: this.pointInside(this.actionsEl ?? null, x, y),
    })
    return onNotice && role !== 'drive' ? null : role
  }

  /** Close pairs claim both contacts before either hand starts driving or looking. */
  private readonly gestures = new CameraGestures(
    () => window.dispatchEvent(new Event('mira:toggleRide')),
    delta => { if (zoomableCamera()) this.onZoom(delta * touchPinchSpeed.value) },
  )
  private cancelAim = (): void => {}
  private cancelDriveCandidate = (): void => {}

  private cameraGestures(signal: AbortSignal): void {
    const gestures = this.gestures
    this.resetters.push(() => gestures.reset())
    addEventListener('pointerdown', event => {
      if (!touchCameraGestures.value || !this.active || this.input.suspended || this.input.typing || event.pointerType !== 'touch') return
      const free = this.role(event, true) !== null
      if (gestures.down(event.pointerId, event.clientX, event.clientY, event.timeStamp, free)) {
        this.cancelDriveCandidate()
        this.cancelAim()
        event.preventDefault()
      }
    }, { capture: true, signal, passive: false })
    addEventListener('pointermove', event => {
      if (this.input.suspended || this.input.typing) gestures.reset()
      else gestures.move(event.pointerId, event.clientX, event.clientY)
    }, { capture: true, signal })
    for (const name of ['pointerup', 'pointercancel'] as const) addEventListener(name, event => {
      if (this.input.suspended || this.input.typing) gestures.reset()
      else {
        if (name === 'pointerup') gestures.move(event.pointerId, event.clientX, event.clientY)
        gestures.up(event.pointerId, event.timeStamp, name === 'pointercancel')
      }
    }, { capture: true, signal })
  }

  private aim(signal: AbortSignal): void {
    const touches = new AimTouches({ look: (dx, dy) => this.onLook(dx, dy), zoom: (deltaY) => this.onZoom(deltaY) }, () => touchPinchSpeed.value)
    let capturedEl: Element | null = null
    let capturedId: number | null = null
    const releaseCapture = () => {
      if (capturedEl && capturedId !== null && capturedEl.hasPointerCapture?.(capturedId)) {
        try { capturedEl.releasePointerCapture(capturedId) } catch { /* Already released. */ }
      }
      capturedEl = null; capturedId = null
    }
    this.cancelAim = () => { releaseCapture(); touches.reset() }
    this.resetters.push(this.cancelAim)
    addEventListener('pointerdown', (event) => {
      if (!this.active || this.input.suspended || this.input.typing || this.gestures.claimed(event.pointerId) || this.role(event) !== 'aim') return
      if (touches.down(event.pointerId, event.clientX, event.clientY, zoomableCamera()) === 'pinch') {
        releaseCapture()
        event.preventDefault()
      }
    }, { capture: true, signal })
    addEventListener('pointermove', (event) => {
      if (this.input.suspended || this.input.typing) { this.cancelAim(); return }
      const wasLooking = touches.looking
      if (!touches.move(event.pointerId, event.clientX, event.clientY)) return
      event.preventDefault()
      if (!wasLooking && touches.looking && event.target instanceof Element) {
        try {
          event.target.setPointerCapture?.(event.pointerId)
          capturedEl = event.target
          capturedId = event.pointerId
        } catch { /* The window listeners still follow it. */ }
      }
    }, { capture: true, signal })
    const end = (event: PointerEvent) => {
      if (event.pointerId === capturedId) releaseCapture()
      touches.up(event.pointerId)
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) addEventListener(name, end, { capture: true, signal })
  }

  /**
   * TAG: press and drag to aim, lift to send. See TagStick in src/ui/tagStick.ts for the rule.
   * The button captures its pointer, so the thumb may wander anywhere and the drive stick and
   * the other buttons keep their own fingers. While Tag is down the gear aims through the
   * centre reticle (src/core/touchAim.ts) and the Shell draws it; both outlast the lift by
   * TAG_FADE_MS.
   */
  private tagButton(signal: AbortSignal): void {
    const button = this.gearButton = this.element.querySelector<HTMLButtonElement>('[data-action="fire"]')!
    const stick = this.tagStick
    const ring = this.cancelRing!
    const sync = this.syncTag = () => {
      button.classList.toggle('held', stick.held)
      ring.classList.toggle('is-shown', stick.cancellable)
      ring.classList.toggle('is-armed', stick.overCancel)
    }
    const end = () => {
      sync()
      clearTimeout(this.fadeTimer)
      document.documentElement.dataset.touchAim = 'out'
      this.fadeTimer = window.setTimeout(() => { if (!stick.held) { delete document.documentElement.dataset.touchAim; setTouchAiming(false) } }, TAG_FADE_MS)
    }
    this.resetters.push(() => {
      const captured = stick.pointer
      if (captured !== null && button.hasPointerCapture?.(captured)) try { button.releasePointerCapture(captured) } catch {}
      if (stick.held) { stick.reset(); end() }
    })
    button.addEventListener('pointerdown', (event) => {
      if (!this.active || this.input.suspended || this.input.typing || stick.held) return
      event.preventDefault()
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('mira:driveActivity'))
      try { button.setPointerCapture(event.pointerId) } catch { /* The button's listeners still see it while it is over the button. */ }
      const mode = this.tag?.mode() ?? 'stream'
      clearTimeout(this.fadeTimer)
      setTouchAiming(true); document.documentElement.dataset.touchAim = 'on'
      stick.down(event.pointerId, event.clientX, event.clientY, mode, this.cancelZone(button, ring))
      this.lastFrame = performance.now()
      sync(); this.update()
    }, { signal })
    button.addEventListener('pointermove', (event) => {
      if (event.pointerId !== stick.pointer) return
      event.preventDefault()
      stick.move(event.pointerId, event.clientX, event.clientY); sync()
    }, { signal })
    const lift = (how: 'up' | 'cancel') => (event: PointerEvent) => { if (stick.up(event.pointerId, how)) end() }
    button.addEventListener('pointerup', lift('up'), { signal })
    button.addEventListener('pointercancel', lift('cancel'), { signal })
    // Capture lost without a pointerup (the element was hidden, say): nothing is sent.
    button.addEventListener('lostpointercapture', lift('cancel'), { signal })
  }

  /**
   * Place the Cancel ring diagonally above the cluster, one slot up and one slot in from Tag
   * toward the middle of the screen (outward it would cover the chat button on phones), and
   * return its catch circle.
   */
  private cancelZone(button: HTMLElement, ring: HTMLElement): Zone | null {
    const r = button.getBoundingClientRect()
    if (!(r.width > 0)) return null
    const gap = parseFloat(getComputedStyle(button.parentElement!).columnGap) || 0
    const inward = touchLeftHanded.value ? 1 : -1
    const x = r.left + r.width / 2 + inward * (r.width + gap), y = r.top - gap - r.height / 2
    ring.style.width = ring.style.height = `${r.width}px`
    ring.style.transform = `translate3d(${x - r.width / 2}px,${y - r.height / 2}px,0)`
    return { x, y, r: r.width * 0.6 }
  }

  /** Mirror the stick, hint and buttons for the driving hand. */
  private syncHandedness(): void {
    const left = touchLeftHanded.value
    this.element.dataset.hand = left ? 'left' : 'right'
    document.documentElement.dataset.touchHand = left ? 'left' : 'right'
    if (this.stickLabel) this.stickLabel.textContent = `Drag on the ${left ? 'right' : 'left'} to ${this.steerTarget ? 'move the view' : this.kind === 'jet' ? 'fly' : this.kind === 'rey' ? 'move' : 'drive'}`
  }

  /** The first-run hint shows in play until this device has driven once. */
  private syncHint(): void { if (this.hint) this.hint.hidden = this.driven || !this.active }
  private readonly thrust = new Set<string>()
  private readonly trimResetters: (() => void)[] = []
  private jetThrottleLatch: 0 | 1 | null = null

  setJetThrottleLatch(value: 0 | 1 | null): void {
    const latch = this.kind === 'jet' && this.active ? value : null
    if (latch === this.jetThrottleLatch) return
    this.jetThrottleLatch = latch
    for (const button of this.throttleButtons) {
      pressed(button, latch === (button.dataset.action === 'throttleUp' ? 1 : 0))
    }
  }

  private get isCyberThrusters(): boolean { return this.kind === 'cyber' && this.config === 0 }

  private syncThrust(): void {
    const val = Number(this.thrust.has('throttleUp')) - Number(this.thrust.has('throttleDown'))
    if (this.kind === 'rey') {
      // On land TUCK owns z independently, even when both strafe buttons lift.
      if (this.swimming) this.input.external.z = val
      else this.input.external.w = val
    } else if (this.kind === 'omega' || this.isCyberThrusters) {
      this.input.external.z = 0
      this.input.external.w = val
    } else {
      this.input.external.z = val
      this.input.external.w = 0
    }
  }
  private swimming = false

  setSwimming(active: boolean): void {
    if (this.swimming === active) return
    // Release on the old axis before relabelling. A sidestep must not become a dive.
    for (const release of this.trimResetters) release()
    if (this.specialButton) this.buttonReleasers.get(this.specialButton)?.()
    if (this.brakesButton) this.buttonReleasers.get(this.brakesButton)?.()
    this.swimming = active
    this.syncModeButtons()
  }

  private config = 0
  private airLiftReady = false
  /** A truck is armed to launch (#922): BRAKE reads LAUNCH while it is held. */
  private launchArmed = false
  setVehicleKind(kind: VehicleKind, config = 0): void {
    this.reset(); this.kind = kind; this.config = config; this.syncHandedness()
    this.swimming = false
    this.hoverSubEnabled = this.hoverSubActive = this.hoverCanDive = false
    this.airLiftReady = false
    this.syncModeButtons()
  }

  setHoverSub(enabled: boolean, active: boolean, canDive: boolean): void {
    if (enabled === this.hoverSubEnabled && active === this.hoverSubActive && canDive === this.hoverCanDive) return
    if (this.hoverSubActive && !active) for (const release of this.trimResetters) release()
    this.hoverSubEnabled = enabled
    this.hoverSubActive = active
    this.hoverCanDive = canDive
    this.syncModeButtons()
  }

  private syncModeButtons(): void {
    const kind = this.kind
    const isOmega = kind === 'omega'
    const isCyberYaw = this.isCyberThrusters
    const hasTrim = kind === 'jet' || isOmega || isCyberYaw || this.hoverSubEnabled || kind === 'rey'
    // The thumb grid's shape (touch-stick.css), and how many columns it has, so the gear's own
    // buttons (src/ui/gear/gear.css) line up as the next column out.
    this.element.dataset.vehicle = kind
    this.element.toggleAttribute('data-trim', hasTrim)
    document.documentElement.style.setProperty('--thumb-columns', hasTrim ? '3' : '2')
    const hideThrottle = kind !== 'jet' && !isOmega && !isCyberYaw && !this.hoverSubActive && kind !== 'rey'
    const isHoverSub = kind === 'hovercraft' && this.hoverSubActive
    for (let i = 0; i < this.throttleButtons.length; i++) {
      const btn = this.throttleButtons[i]
      btn.hidden = hideThrottle
      const up = btn.dataset.action === 'throttleUp'
      const label = btn.querySelector('.glass-press-label') ?? btn
      btn.classList.toggle('is-sub-arrow', isHoverSub)
      if (kind === 'jet') pressed(btn, this.jetThrottleLatch === (up ? 1 : 0))
      else btn.removeAttribute('aria-pressed')
      if (this.swimming) {
        label.textContent = up ? 'RISE' : 'DIVE'
        btn.setAttribute('aria-label', up ? 'Rise to the surface' : 'Dive')
      } else if (kind === 'rey') {
        label.textContent = up ? 'RIGHT' : 'LEFT'
        btn.setAttribute('aria-label', `Strafe ${up ? 'right' : 'left'}, hold Tuck to cartwheel`)
      } else if (isHoverSub) {
        label.textContent = up ? '↑' : '↓'
        btn.setAttribute('aria-label', up ? 'Surface' : 'Dive')
      } else if (isOmega) {
        label.textContent = up ? 'CRAB R' : 'CRAB L'
        btn.setAttribute('aria-label', up ? 'Crab steer right' : 'Crab steer left')
      } else if (isCyberYaw) {
        label.textContent = up ? 'YAW R' : 'YAW L'
        btn.setAttribute('aria-label', up ? 'Yaw right' : 'Yaw left')
      } else {
        label.textContent = up ? 'THR +' : 'THR −'
        btn.removeAttribute('aria-label')
      }
    }
    this.labelSpecial()
    this.syncBrakesLabel()
    if (this.brakesButton) this.brakesButton.hidden = this.swimming || this.flipReady !== null
  }
  /** Morph BRAKE to LIFT while Cyber Standard is airborne so touch matches Shift belly VTOL lift (#778). */
  private syncBrakesLabel(): void {
    const button = this.brakesButton
    if (!button) return
    const label = button.querySelector('.glass-press-label') ?? button
    const airLift = this.isCyberThrusters && this.airLiftReady && !this.input.state.zorb
    const launch = this.launchArmed && !airLift && !this.input.state.zorb
    label.textContent = this.kind === 'rey' ? 'JUMP' : airLift ? 'LIFT' : launch ? 'LAUNCH' : 'BRAKE'
    button.classList.toggle('launch-armed', launch)
    if (this.kind === 'rey') button.setAttribute('aria-label', this.input.state.special ? 'Jump, hold and release to ollie' : 'Jump, tap again to flip or hold in the air to glide')
    else if (airLift) button.setAttribute('aria-label', 'Hold for belly VTOL lift')
    else if (launch) button.setAttribute('aria-label', 'Launch armed: touch the throttle, then let go to launch')
    else button.removeAttribute('aria-label')
  }
  /** The Space button's label: the vehicle's own mode, or HOP for every vehicle inside the Zorb (issue 527). */
  private labelSpecial(): void {
    const kind = this.kind, isOmega = kind === 'omega'
    if (this.waveButton) this.waveButton.hidden = kind !== 'rey' || this.input.state.zorb || this.swimming || !!this.lastCord
    const z = this.zorbButton
    if (z) {
      const label = z.querySelector('.glass-press-label') ?? z
      label.textContent = kind === 'rey' ? 'BOARD' : 'ZORB'
      if (kind === 'rey') z.setAttribute('aria-label', 'Board or step off the hoverboard')
      else z.removeAttribute('aria-label')
    }
    const special = this.specialButton
    if (special && this.input.state.zorb) {
      const label = special.querySelector('.glass-press-label') ?? special
      label.textContent = 'HOP'
      special.setAttribute('aria-label', 'Zorb pulse and hop')
      special.hidden = false
      return
    }
    if (special) {
      // The Liquid Glass press gathers a button's text into one label (src/fx/post/GlassPress.ts): write into it when it is there.
      const subMode = this.hoverSubActive || this.hoverCanDive
      const label = special.querySelector('.glass-press-label') ?? special
      label.textContent = kind === 'jet' || subMode ? 'MODE' : kind === 'hovercraft' ? 'HOP' : isOmega ? 'ROOF' : kind === 'cyber' ? 'THRUST' : kind === 'rey' ? 'TUCK' : 'WINGS'
      if (subMode) special.setAttribute('aria-label', this.hoverSubActive ? 'Switch to hover' : 'Switch to sub')
      else if (isOmega) special.setAttribute('aria-label', 'Toggle 4-panel roof')
      else if (kind === 'cyber') special.setAttribute('aria-label', 'Hold to lift, push forward to boost or pull back to brake in flight')
      else if (kind === 'rey') special.setAttribute('aria-label', 'Tuck, tap while running to roll or hold to crouch or slide')
      else special.removeAttribute('aria-label')
      // Tank has nothing on Space; only Standard Cyber (config 0) carries cold-gas thrusters (#450).
      const hideSpecial = this.swimming || kind === 'tank' || (kind === 'cyber' && this.config !== 0)
      special.hidden = hideSpecial
      if (hideSpecial) this.buttonReleasers?.get(special)?.()
    }
  }
  /** The page carries it too: a finger driving on a desktop layout still needs the readouts (exploration.css). */
  private setUsing(inUse: boolean): void { this.using = inUse; document.documentElement.toggleAttribute('data-touch-in-use', inUse) }
  set enabled(value: boolean) {
    this.active = value; this.element.hidden = !value || !this.using
    if (!value || !this.using) this.reset()
    this.syncHint()
  }
  private gear?: TouchGear
  /** The Bungee, once networking exists. Its two buttons show only while a cord is attached. */
  setGear(gear: TouchGear): void { this.gear = gear }
  private syncGearButton(): void {
    const button = this.gearButton
    if (!button) return
    const controls = (window as unknown as { miraNet?: { gear?: GearRack } }).miraNet?.gear?.controls()
    if (controls === this.gearControls && this.gearButtonLabel) return
    this.gearControls = controls
    const action = controls?.actions[0]
    const label = (controls && action && gearButtonLabels[`${controls.gear}:${action.id}`]) ?? tagLabel
    if (label === this.gearButtonLabel) return
    this.gearButtonLabel = label
    // The glass press wraps the text in a span that it scales while the thumb is down.
    const content = button.querySelector('.glass-press-label') ?? button
    content.textContent = label.text
    button.classList.toggle('is-two-line', label.text.includes(' '))
    button.setAttribute('aria-label', label.name)
  }

  private lastCord: boolean | null = null
  private lastSpecialPressed: boolean | null = null
  private lastZorbPressed: boolean | null = null
  private wasSuspended = false

  update(): void {
    if (!this.available) return
    const suspended = this.input.suspended || this.input.typing
    if (suspended && !this.wasSuspended) this.reset()
    this.wasSuspended = suspended
    this.syncGearButton()
    if (this.tagStick.held) {
      const now = performance.now()
      this.tagStick.frame((now - this.lastFrame) / 1000)
      this.lastFrame = now
      // Held still, the Cancel ring appears after a moment (TagStick.cancellable).
      this.syncTag()
    }
    const cord = Boolean(this.gear?.attached())
    if (cord !== this.lastCord) {
      this.lastCord = cord
      this.labelSpecial()
      for (let i = 0; i < this.cordButtons.length; i++) {
        const btn = this.cordButtons[i]
        btn.hidden = !cord
        if (!cord) this.buttonReleasers?.get(btn)?.()
      }
    }
    // Inside the Zorb the vehicle's Space mode is stowed, so the button shows it off; it is the ball's HOP (issue 527).
    const state = this.input.state
    const specialOn = this.kind === 'rey' ? !this.swimming && state.z < -.25 : (this.kind === 'hovercraft' ? this.hoverSubActive : state.special) && !state.zorb
    if (specialOn !== this.lastSpecialPressed) {
      this.lastSpecialPressed = specialOn
      pressed(this.specialButton, specialOn)
    }
    const zorbOn = this.kind === 'rey' ? state.special : state.zorb
    if (zorbOn !== this.lastZorbPressed) {
      this.lastZorbPressed = zorbOn
      pressed(this.zorbButton, zorbOn)
      this.labelSpecial()
      this.syncBrakesLabel()
    }
  }
  private flipReady: 'flip' | 'lift' | null = null
  private lastHighlight: string | null | undefined = undefined
  /**
   * Offer Flip upright: while the vehicle lies on its side or roof, nearly still
   * (Vehicle.canFlip), FLIP takes BRAKE's place in the thumb grid, where the thumb rests and
   * where braking does nothing for a vehicle that is not moving. The grid keeps its shape.
   * Lift me out (Vehicle.canLift, #542) is the same button under another name.
   */
  setFlipReady(ready: 'flip' | 'lift' | null): void {
    if (ready === this.flipReady || !this.available) return
    this.flipReady = ready
    if (this.flipButton) {
      this.flipButton.hidden = !ready
      if (ready) {
        this.flipButton.textContent = ready === 'lift' ? 'LIFT' : 'FLIP'
        this.flipButton.setAttribute('aria-label', ready === 'lift' ? 'Lift me out' : 'Flip upright')
      }
      if (!ready) this.buttonReleasers?.get(this.flipButton)?.()
    }
    if (this.brakesButton) {
      this.brakesButton.hidden = this.swimming || ready !== null
      if (ready) this.buttonReleasers?.get(this.brakesButton)?.()
    }
  }
  /** BRAKE reads LAUNCH while a truck is armed by a double tap and hold (#922). The button does not move or resize. */
  setLaunchArmed(armed: boolean): void {
    if (armed === this.launchArmed || !this.available) return
    this.launchArmed = armed
    this.syncBrakesLabel()
  }
  /** Morph BRAKE into LIFT while Cyber Standard is airborne past its near-ground window (#778). */
  setAirLiftReady(ready: boolean): void {
    if (ready === this.airLiftReady || !this.available) return
    this.airLiftReady = ready
    this.syncBrakesLabel()
  }
  /** Pulse one button, to go with a hint that names it. Null clears it. */
  highlight(action: string | null): void {
    if (action === this.lastHighlight) return
    this.lastHighlight = action
    for (let i = 0; i < this.allButtons.length; i++) {
      const button = this.allButtons[i]
      button.classList.toggle('is-hinted', button.dataset.action === action)
    }
  }
  /** Cancel any in-flight touch stick, aim drag, camera gesture, or held action button (e.g. on 4-finger pause). */
  cancelActive(): void { this.reset() }
  private reset(): void {
    this.setJetThrottleLatch(null)
    for (const reset of this.resetters) reset()
  }
  dispose(): void {
    this.reset()
    clearTimeout(this.fadeTimer)
    this.fadeTimer = 0
    delete document.documentElement.dataset.touchAim
    setTouchAiming(false)
    this.setUsing(false)
    this.abort.abort()
    this.element.remove()
  }
}
