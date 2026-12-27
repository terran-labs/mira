import { currentTint, flatFillRgba, respectReducedTransparency } from '../../ui/glassMaterial'
import { paintedInset, GlassMotionClock } from '../../liquid-glass/paintedSurface'
import { GlassPress, pressAllowances, type RestBox } from './GlassPress'
import { insideScroller } from '../../liquid-glass/scrolling'
import { textFaceLimit } from '../../liquid-glass/regular'
import { longFrames } from '../../core/longFrames'
import { Vector4 } from 'three/webgpu'
import { uniform, uniformArray } from 'three/tsl'

const panel = '.hud-navigation .inspector-toggle.liquid-glass'
const round = '.touch-actions .liquid-glass.glass-round'
const inspector = '.mira-shell > .world-inspector:not(.lobby-settings)'
const card = inspector + ' > .wi-cards > .wi-card, ' + inspector + ' > .wi-ghosts > .wi-ghost.wi-glass, .drive-notices > .performance-recommendation, .mira-shell > .fps-meter'
const buttons = [panel, round, '.pause-actions > button', '.rail-command > button', '.rail-command > input.wi-search',
  '.gear-actions > button', '.rail-foot > button'].join(',')
const ALL_SELECTORS = [buttons, card].join(',')
const CARD_RGBA: readonly [number, number, number, number] = [1, 1, 1, .06]
const DEFAULT_FILTER: readonly [string, string, string] = ['', '3', '1.2']
const HEX_RE = /^#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i
const RGB_RE = /^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\/\s*([\d.]+)\s*\)$/
const GLASS_FROST_RE = /^blur\(([\d.]+)px\)\s+saturate\(([\d.]+)\)\s+brightness\(([\d.]+)\)$/
const TRANSITION_PROP_RE = /^(transform|translate|scale|rotate|opacity|top|right|bottom|left|inset|width|height|margin|padding|border-radius|clip-path)/
function parseRadius(s: string, half: number, sx: number): number {
  const raw = parseFloat(s)
  if (!Number.isFinite(raw) || raw <= 0 || !Number.isFinite(half) || half <= 0) return 0
  const scaled = s.endsWith('%') ? raw * half * 0.02 : raw * (Number.isFinite(sx) && sx > 0 ? sx : 1)
  return Math.min(half, Math.max(0, scaled))
}

function readTransformScale(transform: string): number {
  if (!transform || transform === 'none') return 1
  const raw = new DOMMatrixReadOnly(transform).a
  return Number.isFinite(raw) && raw > 1e-4 ? raw : 1
}
/** Buttons that swell when pressed (GlassPress): every thumb button, the gear's thumb buttons and
 * the touch Panels control (the owner, 22 November 2026: "we should make this a consistent
 * behavior everywhere"). Panel interiors, the rail and cards keep their CSS press. */
const pressable = '.touch-actions .liquid-glass.glass-round, .gear-actions > button, .mira-shell.has-touch ' + panel
/** CSS px of air kept between two swelling neighbours' outlines. */
const PRESS_AIR = 1
// The gear drum and the desktop left column (Wings, Zorb, Chat...) are floating text, not glass
// (the owner, 21 November 2026), so they are not registered here at any material stop.
export const gameplayGlassSlots = 32
const vectors = (count: number) => Array.from({ length: count }, () => new Vector4())

/** The authored RGB token and its production CSS equivalent use display RGB. */
export function readGlassTint(value: string): [number, number, number, number] | null {
  const hex = HEX_RE.exec(value)
  if (hex) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map(c => c + c).join('') : hex[1]
    const channel = (at: number) => parseInt(digits.slice(at, at + 2), 16) / 255
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) : 1]
  }
  const rgb = RGB_RE.exec(value)
  return rgb ? [+rgb[1] / 255, +rgb[2] / 255, +rgb[3] / 255, +rgb[4]] : null
}

// These uniform arrays always have a CPU backing store.
function slots<T extends number | Vector4>(values: T[], type: 'float' | 'vec4') {
  const node = uniformArray(values, type)
  return node as typeof node & { array: T[] }
}

/** The opt-in uses one fixed buffer layout from covered entry to exit. Spare
 * slots cost a box test, but showing a control never changes the shader graph. */
export class GlassButton {
  readonly boxes = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly radii = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly bodies = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly filters = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly clips = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly presentation = slots(vectors(gameplayGlassSlots), 'vec4')
  readonly surfaceCount = uniform(0, 'int')
  /** Union AABB (minX, minY, maxX, maxY) in CSS points over all active glass surfaces (inverted when empty). */
  readonly bounds = uniform(new Vector4(1e6, 1e6, -1e6, -1e6))
  readonly nativeSlots = slots(Array<number>(gameplayGlassSlots).fill(0), "float")
  readonly nativeClip = new Vector4()
  readonly nativeCards = new Map<HTMLElement, HTMLElement>()
  readonly viewport = uniform(new Vector4())
  /** When true, render Flat's frosted fill and active ring without Liquid swelling or tuning UI. */
  flatMode = false
  private readonly query = new URLSearchParams(location.search)
  /** Press expansion is on unless the address turns it off (?glassPress=off) or the material cannot draw it. */
  private readonly pressEnabled = this.query.get('glass') !== 'target' && this.query.get('glassPress') !== 'off'
    && this.query.get('glassMaterial') !== 'clear'
  private readonly presses = new Map<HTMLElement, GlassPress>()
  readonly pressOnly = this.query.get('glassMerge') === 'zorb-brake-pressed'
  // Thumb buttons never fuse (the owner, 22 November 2026: Zorb and Brake "distorting towards
  // each other"). Each keeps its own outline at rest and pressed. The smooth-union pilot stays
  // reachable for the glass lab only, through ?glassMerge=zorb-brake or zorb-brake-pressed.
  readonly pairSlots = this.pressEnabled && (this.pressOnly || this.query.get('glassMerge') === 'zorb-brake')
    && !['direct', 'mip'].includes(this.query.get('glassBlur') ?? '')
    ? uniform(new Vector4(-1, -1, 0, 0)) : undefined
  private pairBrake?: HTMLElement
  private pairZorb?: HTMLElement
  private zorbScaling = false
  private zorbDiameter = 0
  private zorbStrength = 0
  private readonly reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

  private readonly events = new AbortController()
  private dirty = true
  readonly invalidate = () => { this.dirty = true; this.requestDraw() }
  private readonly resize = new ResizeObserver(this.invalidate)
  private readonly changes = new MutationObserver(records => {
    // TouchControls writes aria-pressed each tick, including when its value stays
    // the same. Those notifications must never trigger a layout read.
    for (const record of records) {
      const el = record.target as Element
      if (record.oldValue === el.getAttribute(record.attributeName!)) continue
      const press = this.presses.get(el as HTMLElement)
      if (press && record.attributeName === 'class') {
        this.syncPress(press)
        const prior = (record.oldValue ?? '').split(/\s+/).filter(c => c && c !== 'held')
        const next = Array.from(el.classList).filter(c => c !== 'held')
        if (prior.length === next.length && prior.every(c => next.includes(c))) continue
      }
      // A container's class may turn its overflow on or off (the phone's single card):
      // re-sort the controls into shader and CSS (insideScroller) at the next update.
      if (record.attributeName === 'class' && !this.controls.includes(el as HTMLElement)) this.registryDirty = true
      this.invalidate()
    }
  })
  readonly clearMaterial = this.query.get('glassMaterial') === 'clear'
  private readonly hover = matchMedia('(hover: hover)')
  private readonly reduced = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)')
  private controls: HTMLElement[] = []
  private readonly rectScratch: (DOMRect | null)[] = []
  private readonly visitedScratch = new Set<Element>()
  private readonly stylesScratch = new Map<Element, CSSStyleDeclaration>()
  private presentDirty = true
  private cardStack: HTMLElement | null = null
  private registryDirty = true
  private readonly membership = new MutationObserver(() => { this.registryDirty = true; this.invalidate() })
  private tuningVisible = false
  private readonly drawn = new Set<HTMLElement>()
  private readonly clock = new GlassMotionClock()
  private readonly pressed = new Map<number, Element>()
  lastBoundsMs = 0
  lastLayoutMs = 0

  constructor(private canvas: HTMLCanvasElement, readonly capacity: number, private requestDraw = () => {}) {
    const options = { signal: this.events.signal, capture: true }
    this.resize.observe(canvas)
    for (const event of ['scroll', 'resize', 'orientationchange', 'glassgeometrychange']) window.addEventListener(event, this.invalidate, options)
    // A layout change may make a region scroll or stop scrolling: re-sort the controls.
    for (const event of ['resize', 'orientationchange']) window.addEventListener(event, () => { this.registryDirty = true }, options)
    // A newly started transition may have no accompanying resize or mutation.
    // Wake the registry so the next draw adopts its timeline.
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel', 'animationstart', 'animationend', 'animationcancel']) {
      window.addEventListener(type, event => {
        const target = event.target
        if (!(target instanceof Element) || !this.controls.some(b => target.contains(b))) return
        const e = event as TransitionEvent | AnimationEvent
        if (e.pseudoElement) return
        const transition = 'propertyName' in e
        if (transition && !TRANSITION_PROP_RE.test(e.propertyName)) return
        const name = transition ? e.propertyName : e.animationName
        if (transition && target === this.pairZorb && name === 'transform') {
          this.zorbScaling = type === 'transitionrun'
          this.invalidate()
          return
        }
        // The cue only paints outline, colour and shadow. Its DOM animation
        // can keep running over the glass without invalidating its geometry.
        if (this.pairSlots && !transition && name === 'zorb-cue' && target.matches('[data-action="zorb"]')) return
        this.invalidate()
      }, options)
    }
    for (const event of ['pointerover', 'pointerout']) {
      window.addEventListener(event, e => {
        if (this.hover.matches && e.target instanceof Element && e.target.closest('.liquid-glass')) this.invalidate()
      }, options)
    }
    window.addEventListener('pointerdown', e => {
      const button = e.target instanceof Element ? e.target.closest('button') : null
      if (button) this.pressed.set(e.pointerId, button)
      // A swelling button needs no layout read: its press only moves its painted outline.
      const press = button && this.presses.get(button)
      if (press) { this.syncPress(press); this.requestDraw(); return }
      this.invalidate()
    }, options)
    const release = (event: PointerEvent) => {
      const button = this.pressed.get(event.pointerId)
      if (!this.pressed.delete(event.pointerId)) return
      const press = button && this.presses.get(button as HTMLElement)
      if (press) { this.syncPress(press); this.requestDraw() } else this.invalidate()
    }
    window.addEventListener('pointerup', release, options)
    window.addEventListener('pointercancel', release, options)
    window.addEventListener('blur', () => { this.pressed.clear(); this.invalidate() }, options)
    visualViewport?.addEventListener('resize', this.invalidate, options)
    visualViewport?.addEventListener('scroll', this.invalidate, options)
    this.reduced.addEventListener('change', this.invalidate, options)
  }

  // Only the centred, uniform CSS press scale changes during this transition.
  // Read the compositor's transform during its 120 ms lifetime, never a
  // border rectangle. The steady drive and held states take no style reads.
  private followZorbScale(): void {
    if (!this.zorbScaling || !this.pairZorb || !this.pairSlots) return
    const slot = this.pairSlots.value.x
    if (slot < 0) return
    const scale = readTransformScale(getComputedStyle(this.pairZorb).transform)
    const box = this.boxes.array[slot] as Vector4
    box.z = box.w = this.zorbDiameter * scale / 2
    this.zorbStrength = Math.max(0, Math.min(1, (1 - scale) / .03))
  }

  private updatePairStrength(): void {
    const slots = this.pairSlots?.value
    if (slots && slots.x >= 0) {
      slots.z = this.pressOnly ? Math.max(this.pairBrake ? this.presses.get(this.pairBrake)?.expansion ?? 0 : 0, this.zorbStrength) : 1
    }
  }

  update(): void {
    if (this.registryDirty || !this.controls.length || !this.controls[0].isConnected) {
      this.registryDirty = false
      // Cards keep the shader as their stack scrolls. Its native layer moves with the labels.
      const candidates = Array.from(document.querySelectorAll<HTMLElement>(this.capacity === 1 ? panel : ALL_SELECTORS))
      this.cardStack = document.querySelector<HTMLElement>(inspector + ' > .wi-cards')
      const next: HTMLElement[] = []
      for (const b of candidates) {
        // The sidebar fits cards to its available height. An auto overflow policy alone
        // does not move them. Recheck its actual scroll range as cards and the viewport resize.
        if (this.cardStack && b.parentElement === this.cardStack) next.push(b)
        else if (!insideScroller(b)) { if (b.dataset.glassSurface === 'scroll') delete b.dataset.glassSurface; next.push(b) }
        else if (b.dataset.glassSurface !== 'scroll') b.dataset.glassSurface = 'scroll'
      }
      for (const old of this.controls) if (!next.includes(old) && old.dataset.glassSurface === 'shader') {
        delete old.dataset.glassSurface
      }
      this.resize.disconnect()
      this.resize.observe(this.canvas)
      this.changes.disconnect()
      this.membership.disconnect()
      const stack = this.cardStack
      if (stack) this.resize.observe(stack)
      for (const host of [stack, stack?.parentElement, ...document.querySelectorAll('.gear-actions, .rail-foot')]) {
        if (host) this.membership.observe(host, { childList: true })
      }
      this.controls = next
      for (const b of this.controls) {
        const actions = b.closest<HTMLElement>('.touch-actions')
        if (this.pairSlots && actions) actions.dataset.glassContainer = 'thumb-actions'
        this.resize.observe(b)
        for (let el: HTMLElement | null = b; el; el = el.parentElement) {
          this.changes.observe(el, { attributes: true, attributeOldValue: true, attributeFilter: ['class', 'hidden', 'style', 'data-hand', 'data-ui-frost', 'data-gfx', 'aria-pressed'] })
        }
      }
      this.dirty = true
    }
    if (this.pairBrake?.hidden || this.pairZorb?.hidden) this.dirty = true
    let poseTime = 0
    if (this.clock.active) {
      poseTime = performance.now()
      if (this.clock.advance(poseTime)) this.dirty = true
    }
    if (!this.dirty) {
      if (this.presses.size) this.advancePresses()
      if (this.zorbScaling) this.followZorbScale()
      if (this.pairSlots) this.updatePairStrength()
      return
    }
    if (!poseTime) poseTime = performance.now()
    const start = poseTime
    this.dirty = false
    this.presentDirty = true
    this.drawn.clear()
    this.nativeCards.clear()
    const available = this.available
    const stack = this.cardStack
    const scrolls = !this.flatMode && stack && (stack.scrollHeight > stack.clientHeight || stack.scrollWidth > stack.clientWidth)
    this.showTuning(!this.flatMode && available && !this.clearMaterial)
    const c = this.canvas.getBoundingClientRect()
    const rects = this.rectScratch
    const controlCount = this.controls.length
    rects.length = controlCount
    for (let idx = 0; idx < controlCount; idx++) {
      const b = this.controls[idx]
      rects[idx] = b.hidden ? null : b.getBoundingClientRect()
    }
    this.lastBoundsMs = performance.now() - start
    longFrames.end('Glass DOM bounds', start)
    const vw = Number.isFinite(c.width) && c.width > 0 ? c.width : 0
    const vh = Number.isFinite(c.height) && c.height > 0 ? c.height : 0
    this.viewport.value.set(vw, vh, 1, Number(this.clearMaterial))
    const boxes = this.boxes.array as Vector4[]
    for (let idx = 0; idx < boxes.length; idx++) boxes[idx].z = 0
    let zorbSlot = -1, brakeSlot = -1
    let zorbGroup: Element | null = null, brakeGroup: Element | null = null
    this.pairBrake = this.pairZorb = undefined
    if (this.pairSlots) this.pairSlots.value.set(-1, -1, 0, 0)
    const visited = this.visitedScratch
    const styles = this.stylesScratch
    visited.clear()
    styles.clear()
    const styleFor = (el: Element) => {
      let style = styles.get(el)
      if (!style) { style = getComputedStyle(el); styles.set(el, style) }
      return style
    }
    const driveGlassOff = document.documentElement.dataset.driveGlass !== 'on'
    const hoverMatches = this.hover.matches
    const forceDefaultFilter = !respectReducedTransparency && this.reduced.matches
    const reducedMotionMatches = this.reducedMotion.matches
    for (let index = 0; index < controlCount; index++) {
      const b = this.controls[index]
      if (this.drawn.size === this.capacity || !available) break
      let rect = rects[index]
      if (!rect || !rect.width || !rect.height) continue
      const style = styleFor(b)
      if (!b.checkVisibility({ visibilityProperty: true }) || (driveGlassOff && b.closest('[data-ui-frost="off"]'))) continue
      let alpha = 1
      for (let el: Element | null = b; el; el = el.parentElement) {
        if (!visited.has(el)) { this.clock.follow(el, poseTime); visited.add(el) }
        const opStr = styleFor(el).opacity
        if (opStr !== '') {
          const op = Number(opStr)
          if (Number.isFinite(op)) alpha *= Math.max(0, Math.min(1, op))
        }
      }
      const isCard = b.matches(card)
      let sx = 1, sy = 1
      if (isCard) {
        const cssW = parseFloat(style.width)
        if (cssW) sx = rect.width / cssW
        const cssH = parseFloat(style.height)
        sy = cssH ? rect.height / cssH : sx
      }
      rect = paintedInset(rect, style.clipPath, sx, sy)
      const drum = b.parentElement?.classList.contains('gs-drum')
      const scrollport = (isCard ? b.closest('.wi-cards') : drum ? b.parentElement : null)?.getBoundingClientRect()
      const clip = scrollport ?? c
      if (!rect.width || !rect.height || rect.bottom <= clip.top || rect.top >= clip.bottom ||
        rect.right <= clip.left || rect.left >= clip.right) continue
      const hovered = b.matches(':hover')
      const pressed = this.isPressed(b) || b.matches(':active, .held')
      const active = b.matches('[aria-pressed="true"], .is-current')
      let rgba: readonly [number, number, number, number] | null
      let blurPx: number
      let sat: number
      if (this.flatMode) {
        rgba = flatFillRgba(currentTint(), !isCard && pressed, !isCard && active)
        // Android Flat paints these surfaces here instead of using CSS backdrop filters.
        const cardFrost = isCard ? b.classList.contains('is-open') : b.matches(pressable)
        blurPx = cardFrost ? 18 : 14
        sat = cardFrost ? 1.35 : 1.25
      } else {
        const token = active || pressed ? '--glass-body-on' : hovered ? '--glass-body-hover' : '--glass-body'
        rgba = isCard ? CARD_RGBA : readGlassTint(style.getPropertyValue(token).trim())
        const filter = isCard || forceDefaultFilter ? DEFAULT_FILTER : GLASS_FROST_RE.exec(style.getPropertyValue('--glass-frost').trim())
        if (!rgba || !filter) continue
        blurPx = +filter[1]
        sat = +filter[2]
      }
      const i = this.drawn.size
      // Sidebar cards keep the command face at every height. Notices retain their panel face.
      const panelWeight = isCard && b.matches('.performance-recommendation') ? Math.max(0, Math.min(1, (rect.height - 52) / 64)) : 0
      const press = !this.flatMode && this.pressEnabled && b.matches(pressable) ? this.pressFor(b) : undefined
      const third = this.flatMode ? Number(!isCard && active) : textFaceLimit
      ;(this.presentation.array[i] as Vector4).set(alpha, panelWeight, third, press ? 0 : Number(!isCard && pressed))
      ;(this.clips.array[i] as Vector4).set(clip.left - c.left, clip.top - c.top, clip.right - c.left, clip.bottom - c.top)
      const half = Math.min(rect.width, rect.height) * 0.5
      boxes[i].set(rect.left - c.left + rect.width * 0.5, rect.top - c.top + rect.height * 0.5, rect.width * 0.5, rect.height * 0.5)
      ;(this.radii.array[i] as Vector4).set(parseRadius(style.borderTopLeftRadius, half, sx), parseRadius(style.borderTopRightRadius, half, sx), parseRadius(style.borderBottomLeftRadius, half, sx), parseRadius(style.borderBottomRightRadius, half, sx))
      ;(this.bodies.array[i] as Vector4).set(rgba[0], rgba[1], rgba[2], this.flatMode ? rgba[3] : Math.min(rgba[3], 0.065))
      ;(this.filters.array[i] as Vector4).set(blurPx, sat, Number(hoverMatches && hovered), Number(pressed))
      if (press) {
        press.bind(boxes[i], this.radii.array[i] as Vector4, this.presentation.array[i] as Vector4)
        press.on = b.getAttribute('aria-pressed') === 'true'
        this.syncPress(press)
      }
      const native = !this.clearMaterial && scrolls && b.parentElement === stack
      ;this.nativeSlots.array[i] = Number(native)
      if (native) {
        this.nativeCards.set(b, stack!)
        this.nativeClip.set(clip.left - c.left, clip.top - c.top, clip.width, clip.height)
      }
      this.drawn.add(b)
      if (this.pairSlots && b.dataset.action === 'zorb') {
        this.pairZorb = b
        const scale = readTransformScale(style.transform)
        this.zorbDiameter = rect.width / scale
        this.zorbStrength = reducedMotionMatches ? Number(b.matches(':active, .held')) : Math.max(0, Math.min(1, (1 - scale) / .03))
        zorbSlot = i
        zorbGroup = b.closest('[data-glass-container]')
      }
      if (b.dataset.action === 'brakes') {
        if (this.pairSlots) {
          brakeSlot = i
          brakeGroup = b.closest('[data-glass-container]')
          this.pairBrake = b
        }
      }
    }
    visited.clear()
    styles.clear()
    if (this.pairSlots && zorbGroup && zorbGroup === brakeGroup && Math.abs(boxes[zorbSlot].y - boxes[brakeSlot].y) < .5) {
      this.pairSlots.value.set(zorbSlot, brakeSlot, 0, 0)
    }
    if (!this.pairZorb) this.zorbScaling = false
    for (const [b, press] of this.presses) if (!this.drawn.has(b)) { press.clear(); this.presses.delete(b) }
    this.advancePresses(true)
    this.updatePairStrength()
    this.surfaceCount.value = this.drawn.size
    const n = this.drawn.size
    if (n === 0) {
      this.bounds.value.set(1e6, 1e6, -1e6, -1e6)
    } else {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (let idx = 0; idx < n; idx++) {
        const b = boxes[idx]
        const x0 = b.x - b.z, x1 = b.x + b.z, y0 = b.y - b.w, y1 = b.y + b.w
        if (x0 < minX) minX = x0
        if (y0 < minY) minY = y0
        if (x1 > maxX) maxX = x1
        if (y1 > maxY) maxY = y1
      }
      // Pad by 16 pt to cover press swell while pressed buttons animate.
      this.bounds.value.set(minX - 16, minY - 16, maxX + 16, maxY + 16)
    }
    this.lastLayoutMs = performance.now() - start
  }

  private pressGrowth = 0
  tune(growth: number) {
    if (growth === this.pressGrowth) return
    this.pressGrowth = growth
    for (const press of this.presses.values()) press.setExtra(growth)
    this.invalidate()
  }

  private pressFor(b: HTMLElement): GlassPress {
    let press = this.presses.get(b)
    if (!press) { press = new GlassPress(b); press.setExtra(this.pressGrowth); this.presses.set(b, press) }
    return press
  }

  private isPressed(b: Element): boolean {
    for (const v of this.pressed.values()) if (v === b) return true
    return false
  }

  /** Pressed is the touch controls' finger-down class, or a pointer that went down on it (Panels). */
  private syncPress(press: GlassPress) {
    const b = press.button
    press.sync(b.classList.contains('held') || this.isPressed(b))
    this.pressesSettled = false
  }

  private readonly wants: number[] = []
  private readonly allowed: number[] = []
  private readonly pressList: GlassPress[] = []
  private readonly pressCentres: RestBox[] = []
  /** Step every press, then let neighbours share the space between them (pressAllowances). */
  private pressesSettled = true
  private advancePresses(rebound = false) {
    if (!this.presses.size) { this.pressesSettled = true; return }
    // At rest nothing moves: skip the per-frame work until a press starts (or layout rebinds).
    if (!rebound && this.pressesSettled) return
    const now = performance.now()
    const list = this.pressList
    const centres = this.pressCentres
    list.length = 0
    centres.length = 0
    for (const press of this.presses.values()) {
      list.push(press)
      centres.push(press.centre)
    }
    this.wants.length = list.length
    for (let i = 0; i < list.length; i++) this.wants[i] = list[i].advance(now)
    pressAllowances(centres, this.wants, PRESS_AIR, this.allowed)
    let stillMoving = false
    for (let i = 0; i < list.length; i++) {
      list[i].apply(this.allowed[i])
      if (list[i].active) stillMoving = true
    }
    this.pressesSettled = !stillMoving
  }

  get animating(): boolean {
    if (this.clock.active) return true
    if (this.pressesSettled) return false
    for (const p of this.presses.values()) if (p.active) return true
    return false
  }
  get reducedTransparency(): boolean { return respectReducedTransparency && this.reduced.matches }
  get available(): boolean {
    const { driveGlass, gfx } = document.documentElement.dataset
    return !this.reducedTransparency && (driveGlass ? driveGlass === 'on' : gfx !== '0' && !this.canvas.closest('[data-ui-frost="off"]'))
  }
  get visibleCount(): number {
    let count = 0
    for (let i = 0; i < this.drawn.size; i++) if ((this.presentation.array[i] as Vector4).x > 0) count++
    return count
  }

  get hasSurface(): boolean { return this.drawn.size > 0 }

  present(): void {
    if (!this.presentDirty) return
    this.presentDirty = false
    for (let i = 0; i < this.controls.length; i++) {
      const b = this.controls[i]
      if (this.pairSlots && b.dataset.action === 'zorb') {
        b.toggleAttribute('data-glass-paired', this.pairSlots.value.x >= 0)
      }
      if (this.drawn.has(b)) { if (b.dataset.glassSurface !== 'shader') b.dataset.glassSurface = 'shader' }
      else if (b.dataset.glassSurface === 'shader') {
        delete b.dataset.glassSurface
      }
    }
  }

  private showTuning(enabled: boolean) {
    if (enabled === this.tuningVisible) return
    this.tuningVisible = enabled
    document.documentElement.toggleAttribute('data-game-glass', enabled)
  }

  hide(): void {
    this.showTuning(false)
    this.clock.release()
    this.pairSlots?.value.set(-1, -1, 0, 0)
    this.pairBrake = this.pairZorb = undefined
    this.zorbScaling = false
    this.pressed.clear()
    for (const press of this.presses.values()) press.clear()
    this.presses.clear()
    this.pressesSettled = true
    this.drawn.clear()
    this.nativeCards.clear()
    this.surfaceCount.value = 0
    this.bounds.value.set(1e6, 1e6, -1e6, -1e6)
    this.presentDirty = true
    this.present()
    this.dirty = true
  }
  dispose(): void {
    this.hide()
    this.events.abort()
    this.resize.disconnect()
    this.changes.disconnect()
    this.membership.disconnect()
    this.controls.length = 0
    this.cardStack = null
    this.rectScratch.length = 0
    this.pressList.length = 0
    this.pressCentres.length = 0
    this.visitedScratch.clear()
    this.stylesScratch.clear()
  }
}
