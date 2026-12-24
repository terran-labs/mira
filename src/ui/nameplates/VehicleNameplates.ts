import { formatInt } from '../formatNumber'
import { badgedName } from '../playerMarks'
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import type { Vehicle } from '../../vehicles/Vehicle'
import { compactAt, distanceOpacity, DISTANCE, easeOpacity, GAP, hold, HOLD_MS, namePx, NUDGE, overlaps, placeLabels, plateLeft, plateRect, snapPx, spring, type Candidate, type Hold, type Placement, type Rect, type Spring } from './layout'
import type { Point } from './occlusion'
import { copyCurveState, overHorizon } from '../../world/curve'
import { viewportSize } from '../viewportSize'
import { bendPoint, CurvedProjection, curvedTerrainOccluded } from './curvature'
import { nameplateMode, restoreNameplatePreference } from './preferences'
import { HudExclusions } from './HudExclusions'
import { renderedEnvelope, type Envelope } from './anchors'
import { afterCameraFrame } from './renderHook'
import '../label-plate.css'
import './nameplates.css'

/** Metres above the top of a vehicle's body where its label's anchor sits. */
const ANCHOR_RISE = .15
/** Milliseconds between allocations (terrain sight lines, collisions, HUD). Every frame, each
 *  shown label is drawn at its vehicle's position from that frame's camera. */
const ALLOCATE_MS = 100
/** A bot drawn smaller than this many pixels across is not labelled. People always are. */
const BOT_MIN_PIXELS = 3
/** A person whose vehicle is behind terrain keeps a dimmed label. */
const BEHIND_OPACITY = .5
/** Plate size limits in pixels at full size. Past the widest, the name is cut with an ellipsis. */
const PLATE_MIN = 56, PLATE_MAX = 220
/** Plate heights at full size, two lines and one, for a person and a bot (padding, lines and
 *  border in label-plate.css). The element itself is sized by its content, so it can ease. */
const HEIGHT = { person: [42, 29], bot: [37, 25] } as const
/** Must match label-plate.css: name and tag fonts, letter spacing in em, and padding plus border. */
const PERSON_NAME = '600 14px system-ui', BOT_NAME = '500 12px system-ui', NAME_SPACING = .08, PERSON_TAG = '500 10px system-ui', BOT_TAG = '500 9px system-ui', TAG_SPACING = .16
const PLATE_INSET = 26 // balanced horizontal padding, border and kerning
/** The bot mark and its gap before a bot's name, px at the bot name's 12 px (player-marks.css: 1.1em + .3em). */
const BOT_MARK_WIDTH = 17
/** The creator mark and its gap before a person's 14 px name (player-marks.css: 1.15em tall, 200:128 wide, + .3em). */
const CREATOR_MARK_WIDTH = 30
/** The tinted circle badge and its gap before a human player's 14 px name (player-marks.css: .68em + .35em). */
const PERSON_MARK_WIDTH = 15
/** The stacked count ("+2"): its font (must match nameplates.css) and its gap from the name. */
const MORE_FONT = '500 10px system-ui', MORE_GAP = 6
/**
 * Size follows how large a vehicle looks, not raw metres: plates are in CSS pixels, so on a
 * smaller screen the same car at the same distance is drawn smaller while its plate is not.
 * The distance used for size and form is divided by the screen's size relative to a
 * 1440 x 900 desktop (no less than SMALLEST_SCREEN), so a phone gets its compact labels
 * sooner. Range and fading still use real distance.
 */
const REFERENCE_SCREEN = [1440, 900] as const, SMALLEST_SCREEN = .4
const INV_REF_W = 1 / REFERENCE_SCREEN[0], INV_REF_H = 1 / REFERENCE_SCREEN[1]
/** A label fades out once the point over its vehicle's roof is this many pixels off screen. */
const OFF_SCREEN = 24

/**
 * A vehicle's tint as a label accent: its own hue, lifted to at least 58% lightness so a dark
 * paint still reads on the dark plate. Invalid input falls back to the theme accent.
 */
export function liftTint(hex: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return 'var(--s3-accent, #8fe3ff)'
  const v = parseInt(hex.slice(1), 16)
  const r = ((v >> 16) & 255) * (1 / 255), g = ((v >> 8) & 255) * (1 / 255), b = (v & 255) * (1 / 255)
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) * 0.5, d = max - min
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  const hue = d === 0 ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4)
  return `hsl(${Math.round((hue + 360) % 360)} ${Math.round(sat * 100)}% ${Math.round(Math.max(l, .58) * 100)}%)`
}

let measure: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, number>()
/** Text width without a layout read: plates are written after every read in a frame. */
function textWidth(text: string, font: string, spacing: number, px: number): number {
  const key = font + text, known = widths.get(key)
  if (known !== undefined) return known
  measure ??= document.createElement('canvas').getContext?.('2d') ?? null
  if (!measure) return text.length * px * (.62 + spacing)
  measure.font = `${font}, sans-serif`
  const width = measure.measureText(text.toUpperCase()).width + text.length * px * spacing
  if (widths.size > 512) widths.clear()
  widths.set(key, width)
  return width
}

export interface NameplateInfo {
  id: string
  vehicle: Vehicle
  name: string
  note: string
  bot: boolean
  color: string
  /** The room's role for this player (PlayerInfo.role): 'creator' draws the creator mark. */
  role?: 'creator'
  /** This listener hears the player speaking in room voice right now (#852): the plate's rim lights in its tint. */
  speaking?: boolean
}
export interface NameplateOptions {
  /** The shell supplies playing/menu state; labels never leak through a full-screen overlay. */
  visible(): boolean
  presentation(): boolean
  wrapSize(): number
  /** Flat physics terrain query; the module inverse-maps curved visual rays before using it. */
  terrainHit(from: Point, to: Point): boolean
  shell: HTMLElement
  scene: THREE.Scene
}
interface Plate {
  el: HTMLDivElement; name: HTMLElement; note: HTMLElement
  /** "+2": how many labels are stacked behind this one, unshown (see placeLabels). */
  more: HTMLElement; moreCount: number; moreWant: number; moreSince: number
  candidate: Candidate
  vehicle?: Vehicle; stamp: number
  /** Placed by the last allocation, held against flicker. */
  shown: Hold
  /** Behind terrain, held against flicker. */
  behind: Hold
  /** Stepped up by NUDGE, held against flicker; the spring eases the step. */
  lifted: Hold
  /** Offered to the last allocation. */
  offered: boolean
  nudge: Spring
  /** One line or two, held against flicker. */
  compact: Hold; px: number; scale: number
  /** Current faded opacity, and its target. */
  alpha: number; target: number
  /** Last written values, so unchanged frames write nothing. */
  color: string; text: string; tag: string; transform: string; width: number; opacity: number; displayed: boolean
  paddingRight: string; isBot: boolean; botClassSynced: boolean; isCompact: boolean; rawName: string; rawRole: string | undefined; widthCached: boolean; widthMore: number; widthTag: string; widthCompact: boolean
  lastCx: number; lastBy: number; lastScale: number
  /** The speaking rim is lit. */
  speaking: boolean
}
/** One pooled overlay, drawn once per frame after the camera has moved (see renderHook.ts). */
export class VehicleNameplates {
  private readonly root = document.createElement('div')
  private readonly plates = new Map<string, Plate>()
  private readonly free: Plate[] = []
  private readonly hud: HudExclusions
  private readonly unsubscribe: () => void
  private readonly modeUnsubscribe: () => void
  private readonly visibilityObserver: MutationObserver
  private readonly reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')
  private readonly eye = new THREE.Vector3()
  private readonly center = new THREE.Vector3() // Flat, already-reimaged vehicle coordinates.
  private readonly bend = new THREE.Vector3()
  private readonly bent = new THREE.Vector3()
  private readonly screenCenter = new THREE.Vector3()
  private readonly projection = new CurvedProjection()
  private readonly body: Envelope = { radius: 0, rise: 0, reach: 0, top: 0 }
  private readonly anchor = new THREE.Vector3()
  private readonly projected = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly renderHook: { queue(): void; dispose(): void }
  private entries: readonly NameplateInfo[] = []
  /** Diagnostics for the browser check, not a gameplay or network setting. */
  readonly stats = { terrainQueries: 0, visible: 0, drawMs: 0 }
  private terrainBudget = 0
  private readonly hitTerrain = (from: Point, to: Point): boolean => {
    // A crowded distant view must not monopolise a frame: an unresolved sight line counts as blocked.
    if (this.terrainBudget-- <= 0) return true
    this.stats.terrainQueries++
    return this.options.terrainHit(from, to)
  }
  private stamp = 0
  private last = 0
  private nextAllocation = 0
  private lastFov = NaN
  private cachedInvTwoTanHalfFov = 1
  private readonly candidates: Candidate[] = []
  private readonly placedIds = new Map<string, Placement>()
  private readonly scratchRect: Rect = { left: 0, top: 0, right: 0, bottom: 0 }
  private readonly stackedBehind = new Map<string, string>()
  private readonly stacked = new Map<string, number>()

  constructor(private readonly currentCamera: () => THREE.PerspectiveCamera, private readonly options: NameplateOptions) {
    this.root.className = 'vehicle-nameplates mira-nametags'
    this.root.setAttribute('aria-hidden', 'true')
    options.shell.appendChild(this.root)
    this.hud = new HudExclusions(options.shell)
    this.unsubscribe = restoreNameplatePreference()
    this.renderHook = afterCameraFrame(options.scene, currentCamera, args => args[2], () => this.draw(this.entries))
    const syncVisibility = () => { const hidden = !options.visible() || nameplateMode.value === 2; if (this.root.hidden !== hidden) this.root.hidden = hidden }
    this.modeUnsubscribe = params.onChange(id => { if (id === nameplateMode.def.id) syncVisibility() })
    this.visibilityObserver = new MutationObserver(records => {
      if (records.some(r => !(r.target instanceof Element ? r.target : r.target.parentElement)?.closest('.vehicle-nameplates'))) syncVisibility()
    })
    this.visibilityObserver.observe(options.shell, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'inert'] })
    syncVisibility()
  }
  private get camera(): THREE.PerspectiveCamera { return this.currentCamera() }
  private acquire(id: string): Plate {
    let p = this.free.pop()
    if (!p) {
      const el = document.createElement('div'), name = document.createElement('strong'), note = document.createElement('small'), more = document.createElement('span')
      el.className = 'vehicle-nameplate s3-plate'; el.hidden = true; more.className = 'vehicle-nameplate-more'
      el.append(name, note, more); this.root.append(el)
      p = { el, name, note, more, moreCount: 0, moreWant: 0, moreSince: -Infinity, candidate: { id, bot: false, x: 0, y: 0, distance: 0, width: 0, height: 0, compact: false, held: false, nudged: false },
        stamp: 0, shown: { value: false, since: -Infinity }, behind: { value: false, since: -Infinity }, lifted: { value: false, since: -Infinity }, offered: false, nudge: { x: 0, v: 0 }, compact: { value: false, since: -Infinity }, px: NaN, scale: 1,
        alpha: 0, target: 0, color: '', text: '', tag: '', transform: '', width: 0, opacity: -1, displayed: false,
        paddingRight: '', isBot: false, botClassSynced: false, isCompact: false, rawName: '', rawRole: undefined, widthCached: false, widthMore: -1, widthTag: '', widthCompact: false,
        lastCx: NaN, lastBy: NaN, lastScale: NaN, speaking: false }
    }
    this.reset(p)
    p.candidate.id = id; p.el.dataset.vehicle = id
    this.plates.set(id, p)
    return p
  }
  /** Forget a plate's history: a new vehicle in it starts hidden, unheld, at no nudge. */
  private reset(p: Plate): void {
    p.shown.value = false; p.shown.since = -Infinity; p.behind.value = false; p.behind.since = -Infinity; p.lifted.value = false; p.lifted.since = -Infinity; p.offered = false
    p.nudge.x = p.nudge.v = 0; p.candidate.held = p.candidate.nudged = false; p.compact.value = false; p.compact.since = -Infinity; p.px = NaN
    p.alpha = p.target = 0; this.paint(p)
    p.moreWant = 0; p.moreSince = -Infinity; this.showMore(p, 0)
    p.widthCached = false
    if (p.speaking) { p.speaking = false; p.el.classList.remove('is-speaking') }
  }
  /** Write the stacked count, and the padding that keeps the name clear of it. */
  private showMore(p: Plate, count: number): void {
    if (count === p.moreCount && (count || !p.more.textContent)) return
    p.moreCount = count; p.more.textContent = count ? `+${formatInt(count)}` : ''
  }
  /**
   * Hide or show every plate. Called every frame, so written only on a change: Chrome counts a
   * same-value write of hidden as an attribute change, and the shell's :has([hidden]) rules then
   * restyle the whole page.
   */
  private hideAll(hidden: boolean): void { if (this.root.hidden !== hidden) this.root.hidden = hidden }
  update(list: readonly NameplateInfo[]): void {
    this.entries = list
    // Suppress immediately while paused, even if the game does not draw another frame.
    this.hideAll(!this.options.visible() || nameplateMode.value === 2)
    this.renderHook.queue()
  }
  private draw(list: readonly NameplateInfo[], now = performance.now()): void {
    this.stamp++
    const drawStarted = performance.now()
    this.stats.terrainQueries = this.stats.visible = 0
    const dt = this.last ? Math.min(.1, Math.max(0, (now - this.last) / 1000)) : 1 / 60
    this.last = now
    const mode = nameplateMode.value, visible = this.options.visible() && mode !== 2
    this.hideAll(!visible)
    if (!visible) { for (const p of this.plates.values()) this.reset(p); this.stats.drawMs = performance.now() - drawStarted; return }
    if (list.length === 0 && this.plates.size === 0) { this.stats.drawMs = performance.now() - drawStarted; return }
    const view = viewportSize(), w = view.width, h = view.height, presentation = this.options.presentation(), size = this.options.wrapSize()
    const dpr = globalThis.devicePixelRatio || 1
    const invDpr = 1 / dpr
    const screenSize = Math.max(SMALLEST_SCREEN, Math.min(1, w * INV_REF_W, h * INV_REF_H))
    const invScreenSize = 1 / screenSize
    // The camera this frame, after every system has moved it: labels cannot lag their vehicles.
    this.camera.updateMatrixWorld()
    if (this.camera.parent === null || this.camera.parent.parent === null) {
      this.eye.copy(this.camera.position)
    } else {
      this.camera.getWorldPosition(this.eye)
    }
    copyCurveState(this.bend) // Snapshot the same state uploaded to applyCurve this render.
    const fov = this.camera.fov
    if (fov !== this.lastFov) {
      this.lastFov = fov
      this.cachedInvTwoTanHalfFov = 1 / (2 * Math.tan(THREE.MathUtils.degToRad(fov) * 0.5))
    }
    const focal = h * this.cachedInvTwoTanHalfFov
    const allocate = now >= this.nextAllocation
    if (allocate) { this.nextAllocation = now + ALLOCATE_MS; this.terrainBudget = 512; this.candidates.length = 0 }
    const instant = this.reducedMotion?.matches === true
    const nearHemiMaxDistSq = this.bend.z > 0 ? (Math.PI * 0.48 / this.bend.z) ** 2 : Infinity
    const body = this.body
    let shownCount = 0
    for (let li = 0; li < list.length; li++) {
      const t = list[li]
      const p = this.plates.get(t.id) ?? this.acquire(t.id)
      p.stamp = this.stamp
      if (p.vehicle !== t.vehicle) { p.vehicle = t.vehicle; this.reset(p) }
      const object = t.vehicle.object
      // Fast-skip hidden vehicles, mode-filtered bots, and far out-of-range vehicles before world envelope / projection.
      const maxRange = t.bot ? DISTANCE.bot.range : DISTANCE.person.range
      if (!p.displayed) {
        if (!object.visible || (mode === 1 && t.bot)) {
          p.shown.value = false; p.shown.since = -Infinity; p.candidate.held = p.offered = false; p.target = 0
          continue
        }
        const op = object.position
        const odx = op.x - this.eye.x, ody = op.y - this.eye.y, odz = op.z - this.eye.z
        const cutoff = maxRange + 20
        if (odx * odx + ody * ody + odz * odz > cutoff * cutoff) {
          p.shown.value = false; p.shown.since = -Infinity; p.candidate.held = p.offered = false; p.target = 0
          continue
        }
      }
      // Network/vehicle interpolation already chose the rendered tile relative to the player.
      renderedEnvelope(t.vehicle, this.center, this.rotation, this.anchor, body)
      const cdx = this.center.x - this.eye.x, cdy = this.center.y - this.eye.y, cdz = this.center.z - this.eye.z
      const distSq = cdx * cdx + cdy * cdy + cdz * cdz
      if (!p.displayed && distSq >= maxRange * maxRange) {
        p.shown.value = false; p.shown.since = -Infinity; p.candidate.held = p.offered = false; p.target = 0
        continue
      }
      const distance = Math.sqrt(distSq)
      this.anchor.set(this.center.x, body.top + ANCHOR_RISE, this.center.z)
      this.projection.project(this.anchor, this.bend, this.camera, w, h, this.projected)
      const x = this.projected.x, y = this.projected.y, depth = this.projected.z
      const beyondHorizon = overHorizon(this.center.x, this.center.z, Math.max(body.radius, body.reach), this.center.y + body.rise)
      let nearHemisphere = true
      if (!t.bot && this.bend.z > 0) {
        const bdx = this.center.x - this.bend.x, bdz = this.center.z - this.bend.y
        nearHemisphere = bdx * bdx + bdz * bdz < nearHemiMaxDistSq
      }
      // Hard limits, decided every frame without hold: these are facts, not judgements.
      const usable = Number.isFinite(x + y + depth + distance) && depth > this.camera.near && depth < this.camera.far &&
        x > -OFF_SCREEN && x < w + OFF_SCREEN && y > -OFF_SCREEN && y < h + OFF_SCREEN &&
        // Never a name in empty sky: nothing beyond the far plane or over the planet's curve for bots;
        // people within person.range keep a dimmed marker on the near hemisphere so friends find each other.
        object.visible && (!beyondHorizon || (!t.bot && nearHemisphere)) && !(mode === 1 && t.bot) && distance < maxRange &&
        !(t.bot && 2 * Math.max(body.radius, body.reach) * focal < BOT_MIN_PIXELS * depth)
      // The hold restarts from nothing, so the label returns at once when the vehicle does.
      if (!usable) {
        p.shown.value = false; p.shown.since = -Infinity; p.candidate.held = p.offered = false; p.target = 0
        // While it fades, a label still follows its vehicle when there is a place to follow.
        if (p.displayed && Number.isFinite(x + y) && depth > 0) this.place(p, x, y, w, dpr, invDpr, dt, p.candidate.width, p.scale)
        this.step(p, dt, instant); continue
      }
      // Size: snapped whole-pixel name size; one line past the compact distance.
      const apparent = distance * invScreenSize
      // Distance thresholds differ for entering and leaving, and the change holds 400 ms.
      const compact = hold(p.compact, compactAt(apparent, t.bot, p.compact.value), now)
      p.px = snapPx(namePx(apparent, t.bot), p.px)
      const base = t.bot ? DISTANCE.bot.namePx : DISTANCE.person.namePx
      const scale = Math.round(p.px * (presentation ? 1.25 : 1)) / base
      // Text is untrusted replicated data: use textContent and a bounded display length.
      // The tag stays written when compact: the plate folds it away (label-plate.css) as it fades.
      // A bot is marked by the bot icon before its name (playerMarks.ts), never by the word: its
      // second line is only its note, and without one the plate is a single line.
      const name = t.name.length > 48 ? t.name.slice(0, 48) : t.name
      const tag = t.bot ? t.note : (t.note ? `Player · ${t.note}` : 'Player')
      // Reuse cached plate width while name/tag/compact/moreCount/role are unchanged.
      let width = p.width
      const identityChanged = p.rawName !== name || p.isBot !== t.bot || p.rawRole !== t.role
      if (!p.widthCached || identityChanged || p.widthCompact !== compact || p.widthMore !== p.moreCount || (!compact && p.widthTag !== tag)) {
        // Room on the name line for the stacked count, if any: the plate grows by it.
        const moreWidth = p.moreCount ? Math.ceil(textWidth(`+${p.moreCount}`, MORE_FONT, NAME_SPACING, 10)) + MORE_GAP : 0
        // An even width, so centring by -50% lands on whole pixels and the text stays sharp.
        width = 2 * Math.round(Math.min(PLATE_MAX, Math.max(PLATE_MIN, PLATE_INSET + moreWidth + Math.max(
          textWidth(name, t.bot ? BOT_NAME : PERSON_NAME, NAME_SPACING, base) + (t.bot ? BOT_MARK_WIDTH : t.role === 'creator' ? CREATOR_MARK_WIDTH : PERSON_MARK_WIDTH), compact ? 0 : textWidth(tag, t.bot ? BOT_TAG : PERSON_TAG, TAG_SPACING, t.bot ? 9 : 10)))) / 2)
        const padding = moreWidth ? `${(t.bot ? 9 : 10) + moreWidth}px` : ''
        if (p.paddingRight !== padding) { p.paddingRight = padding; p.el.style.paddingRight = padding }
        p.widthCached = true
        p.widthMore = p.moreCount
        p.widthTag = tag
        p.widthCompact = compact
      }
      const height = HEIGHT[t.bot ? 'bot' : 'person'][compact || !tag ? 1 : 0]
      const c = p.candidate
      const scaledW = width * scale
      // The layout tests the plate where it is drawn: its centre, after keeping it on screen.
      c.bot = t.bot; c.x = plateLeft(x, scaledW, w) + scaledW * 0.5; c.y = y; c.distance = distance; c.width = scaledW; c.height = height * scale; c.compact = compact
      if (allocate) {
        // Sight: terrain between the eye and the point just above the roof (a line to the body's
        // middle grazed the slope a car was parked on). Held, so a vehicle running along a ridge
        // line does not blink. Your own vehicle never counts.
        bendPoint(this.anchor, this.bend, this.bent)
        hold(p.behind, beyondHorizon || curvedTerrainOccluded(this.eye, this.bent, this.bend, size, this.hitTerrain), now)
        // A bot behind terrain is not named; a person is, dimmed, so they can be found.
        p.offered = !(t.bot && p.behind.value)
        if (p.offered) this.candidates.push(c)
      }
      // Words and styles: written only when they change (every plate carries a tinted glyph or badge).
      const colorChanged = t.color !== p.color
      if (identityChanged || colorChanged || p.text === '') {
        p.rawName = name; p.rawRole = t.role
        p.text = t.bot ? `bot:${name}` : t.role === 'creator' ? `creator:${name}` : name
        p.name.replaceChildren(...badgedName({ name, bot: t.bot, color: t.color, role: t.role }))
      }
      if (p.tag !== tag) { p.tag = tag; p.note.textContent = tag }
      if (!p.botClassSynced || p.isBot !== t.bot) {
        p.botClassSynced = true
        p.isBot = t.bot
        p.el.classList.toggle('is-bot', t.bot)
        p.el.classList.toggle('is-person', !t.bot)
      }
      if (p.isCompact !== compact) { p.isCompact = compact; p.el.classList.toggle('is-compact', compact) }
      const speaking = t.speaking === true
      if (p.speaking !== speaking) { p.speaking = speaking; p.el.classList.toggle('is-speaking', speaking) }
      // --vehicle-tint is the same colour under the name chat's speaker mark reads (src/ui/chat).
      if (colorChanged) { p.color = t.color; const tint = liftTint(t.color); p.el.style.setProperty('--plate-tint', tint); p.el.style.setProperty('--vehicle-tint', tint) }
      if (width !== p.width) { p.width = width; p.el.style.width = `${width}px` }
      p.scale = scale
      if (p.displayed || p.shown.value) this.place(p, x, y, w, dpr, invDpr, dt, c.width, scale)
      // Strength: one target from every cause, eased as one value. People and bots are the same
      // strength; they differ by size and form.
      p.target = p.shown.value ? distanceOpacity(distance, t.bot) * (p.behind.value ? BEHIND_OPACITY : 1) : 0
      this.step(p, dt, instant)
      if (p.alpha > 0) shownCount++
    }
    if (allocate) {
      const hud = this.hud.read(w, h)
      const placed = placeLabels(this.candidates, hud, w, h, this.stackedBehind)
      const ids = this.placedIds
      ids.clear()
      for (const at of placed) ids.set(at.id, at)
      for (const c of this.candidates) {
        const p = this.plates.get(c.id)!, at = ids.get(c.id)
        // A label may hold its place against a neighbour, never over a HUD control: it leaves at once.
        if (!at && p.shown.value) {
          const rect = plateRect(c, c.nudged, this.scratchRect)
          for (let hi = 0; hi < hud.length; hi++) {
            const b = hud[hi]
            if (!b.soft && overlaps(rect, b)) { p.shown.value = false; p.shown.since = now; break }
          }
        }
        c.held = hold(p.shown, Boolean(at), now)
        // A label that just appeared takes its place at once; a shown one keeps its step until held.
        if (at) { if (!p.displayed) { p.lifted.value = at.nudged; p.lifted.since = now; p.nudge.x = at.nudged ? NUDGE : 0 } else hold(p.lifted, at.nudged, now) }
        c.nudged = p.lifted.value
      }
      // "+N": labels left out because this plate holds their spot, and not showing. The count
      // changes only after the new value has held for HOLD_MS, so a passing overlap never flashes.
      this.stacked.clear()
      for (const [id, front] of this.stackedBehind) if (!this.plates.get(id)?.shown.value) this.stacked.set(front, (this.stacked.get(front) ?? 0) + 1)
      for (const at of placed) {
        const p = this.plates.get(at.id)!, want = this.stacked.get(at.id) ?? 0
        if (want !== p.moreWant) { p.moreWant = want; p.moreSince = now }
        if (want !== p.moreCount && now - p.moreSince >= HOLD_MS) this.showMore(p, want)
      }
      // Labels not offered this time (a bot gone behind terrain): hide, through the hold.
      for (const p of this.plates.values()) if (p.stamp === this.stamp && !p.offered) p.candidate.held = hold(p.shown, false, now)
    }
    for (const [id, p] of this.plates) if (p.stamp !== this.stamp) { this.reset(p); this.plates.delete(id); this.free.push(p) }
    this.stats.visible = shownCount
    this.stats.drawMs = performance.now() - drawStarted
  }
  /**
   * Put a plate over its anchor this frame, exactly; only the nudge eases. Whole device pixels.
   * The plate is placed by the middle of its lower edge and pulled back by -50% and -100% of its
   * own size, so while its width and height ease (one line to two) it grows upward and evenly
   * to both sides, and its lower edge never leaves the roof. `screenWidth` is the cached viewport
   * width the draw already holds: reading innerWidth here, inside the render, could force a
   * restyle and layout of the whole page for every plate (viewportSize.ts).
   */
  private place(p: Plate, x: number, y: number, screenWidth: number, dpr: number, invDpr: number, dt: number, width: number, scale: number): void {
    const lift = spring(p.nudge, p.candidate.nudged ? NUDGE : 0, dt)
    const cx = Math.round((plateLeft(x, width, screenWidth) + width * 0.5) * dpr) * invDpr, by = Math.round((y - GAP - lift) * dpr) * invDpr
    if (cx === p.lastCx && by === p.lastBy && scale === p.lastScale) return
    p.lastCx = cx; p.lastBy = by; p.lastScale = scale
    const transform = `translate(${cx}px,${by}px) scale(${scale}) translate(-50%,-100%)`
    if (transform !== p.transform) { p.transform = transform; p.el.style.transform = transform }
  }
  /** Ease a plate's one opacity towards its target: a fade, never a slide. */
  private step(p: Plate, dt: number, instant: boolean): void {
    p.alpha = easeOpacity(p.alpha, p.target, dt, instant)
    this.paint(p)
  }
  private paint(p: Plate): void {
    const on = p.alpha > .005
    if (on !== p.displayed) { p.displayed = on; p.el.hidden = !on; p.el.style.display = on ? 'block' : 'none' }
    if (on && Math.abs(p.alpha - p.opacity) > .004) { p.opacity = p.alpha; p.el.style.opacity = p.alpha.toFixed(3) }
    if (!on) p.opacity = -1
  }
  dispose(): void { this.visibilityObserver.disconnect(); this.modeUnsubscribe(); this.renderHook.dispose(); this.unsubscribe(); this.hud.dispose(); this.root.remove(); this.plates.clear(); this.free.length = 0 }
}
