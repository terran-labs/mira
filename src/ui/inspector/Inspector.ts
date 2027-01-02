import { hudScanStrip, scanHud } from '../hudScan'
import type { SpotlightResult } from '../galaxy/LobbySpotlight'
import { formatInt } from '../formatNumber'
import { bindMuteButton } from '../muteToggle'
import { CREATOR_KEY_EVENT } from '../../core/creatorKey'
import { canShowProjectSetting, VEHICLE_ACCESS_EVENT } from '../../vehicles/available'
import { type PlayerTint, type TintControls, type TintKey, configOption, createTintControls, DICE_GLYPH, vehicleOption } from '../VehicleChoice'
import { glassStyleChoice, glassStyles, LIQUID_TUNING_GROUPS, liquidEligible, liquidQualityHint } from '../glassMaterial'
import { CARD_CLOSE } from '../cardClose'
import { setLiveText } from '../liveText'
import { modeChoices, modeName } from '../modeAvailability'
import { CAMERA_MODE_CHOICES, normalizeCameraMode } from '../../core/cameraModes'
/**
 * The world inspector: every property of the world and of your own settings, in play, as a
 * stack of frosted glass cards down the right edge. One card per logical section; inside an
 * open card the groups are an accordion; touching a property shows what it is for, its
 * limits and whether it is shared. A world can be copied as JSON and pasted back in.
 *
 * It is built from the parameter registry and knows no particular property: define one
 * anywhere and it appears. The data side is model.ts, which has no DOM and is tested alone.
 */
import { GLASS_LIQUID, params, worldAtmosphere, type ParamValue } from '../../../shared/params'
import { isMergedWorld, recipeIdForLook } from '../../../shared/recipes'
import { applyPreset, matchPreset, presetsFor } from '../../../shared/presets'
import { canEditWorld, resetRefusal, resetWorld } from '../worldPermissions'
import { buildTree, migrateOpenCards, CARD_ORDER, INVERTED_SWITCH_IDS, RETIRED_CARDS, describe, shownDef, shownValue, storedValue, switchDisplayState, exportDefs, exportSection, exportWorld, fraction, heavyLeft, limits, parseWorld, pasteSummary, show, type GroupNode, type PropertyDef, type SectionNode } from './model'
import './params'
import { createDayPause, dayToPosition, fillDayLengthRow, showDay } from './dayLength'
import { effectiveDayLength } from '../../world/sky/dayCycle'
import { defaultOf, differs, NOT_RESET, type ResetTarget } from './defaults'
import { resetAllButton, resetButton, type ResetAllButton, type ResetButton } from '../resetControl'
import { sunDayLength, sunTimeOfDay } from '../../world/sky/skyParams'
import { localHourOr } from '../../world/sky/localHour'
import { currentHour } from '../../world/sky/dayCycle'
import './inspector.css'
import './motion.css'
import { bindSwitch, createSwitch, type Switch } from './switch'
import { bindStepRange } from './stepRange'
import { cardsToClose, shareHeights, type FitCard } from './cardFit'
import './me-card.css'
import { restorePlayerName, savedPlayerName, savePlayerName } from '../playerName'
import { formatAtmosphere, worldPresets } from './gravity'
import { bindSearchState, rankedActions, searchText, settingsTerms, settingWords, PHONE_HOME_BUSY, type SearchAction } from '../searchVocabulary'
import { phoneHome } from '../../world/ufo/phoneHome'
/** The master volume's parameter, whose row carries the mute button (#747). */
const MASTER_VOLUME_ID = 'audio.master'

function sameVehicleOptions(
  a: readonly { id: string; label: string; glyph?: string }[] | undefined,
  b: readonly { id: string; label: string; glyph?: string }[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id || a[i].label !== b[i].label) return false
  return true
}

function sameConfigList(
  a: readonly { id: number; name: string; about?: string }[] | undefined,
  b: readonly { id: number; name: string; about?: string }[] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i].id !== b[i].id || a[i].name !== b[i].name) return false
  return true
}

/**
 * Small line glyphs for the World card's actions, 16 px, drawn in the text colour: copy (two
 * sheets), paste (a sheet with an arrow in), reset (an arrow turning back). One stroked path each.
 */
/** The least a growing region (the chat log) is given when held at a height, px. */
const GROW_MIN_PX = 72
/** The height of what an element holds, from its first child's top to its last's bottom, with its padding. */
function contentHeight(el: HTMLElement): number {
  const style = getComputedStyle(el), pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
  const first = el.firstElementChild, last = el.lastElementChild
  if (!first || !last) return pad
  return Math.ceil(last.getBoundingClientRect().bottom - first.getBoundingClientRect().top + pad)
}
const COPY_PATH = 'M5.5 5.5V3a1 1 0 0 1 1-1H13a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-2.5M3 5.5h6.5a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1Z'
const APPLY_PATH = 'M5.5 3H4a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1.5M6 2h4v2H6ZM8 6.5v5M5.8 9.4 8 11.6l2.2-2.2'
const CHECK_PATH = 'M3 8.5l3 3 7-7'
const GLYPH = (d: string) => `<svg class="wi-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`
const jsonGlyph = (d: string) => `<svg class="wi-json-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`
const WORLD_ACTIONS = `<div class="wi-world-actions" role="group" aria-label="World actions">`
  + `<div class="wi-json-actions">`
  + `<button type="button" class="panel-action wi-json-btn" data-wi="copy-world" aria-label="Copy world as JSON" data-tip="Copy world as JSON">${jsonGlyph(COPY_PATH)}</button>`
  + `<button type="button" class="panel-action wi-json-btn" data-wi="paste-world" aria-label="Paste world from JSON" data-tip="Paste world from JSON">${jsonGlyph(APPLY_PATH)}</button>`
  + `</div>`
  + `<button type="button" data-wi="reset" class="panel-action wi-reset" aria-label="Reset world to defaults" data-tip="Reset world to defaults">${GLYPH('M3 8a5 5 0 1 0 1.5-3.6M3 2.5V5h2.5')}<span>Reset</span></button></div>`

/**
 * Settings' own copy and paste, placed cleanly at the bottom of the Settings card: your
 * settings on this device as JSON, to carry to another browser. No reset here; each row and
 * section has its own (resetControl).
 */
const SETTINGS_ACTIONS = `<div class="wi-world-actions wi-settings-actions" role="group" aria-label="Settings actions">`
  + `<div class="wi-json-actions">`
  + `<button type="button" class="panel-action wi-json-btn" data-wi="copy-section" aria-label="Copy these settings as JSON" data-tip="Copy settings as JSON">${jsonGlyph(COPY_PATH)}</button>`
  + `<button type="button" class="panel-action wi-json-btn" data-wi="paste-section" aria-label="Paste settings from JSON" data-tip="Paste settings from JSON">${jsonGlyph(APPLY_PATH)}</button>`
  + `</div></div>`

const PHONE_HOME_READY = 'Phone Home'

function sectionStructureKey(section: SectionNode, hasSaveWorld: boolean): string {
  const parts = section.parts.map(part => {
    const groups = part.groups.map(group => `${group.name}:${group.properties.map(def => def.id).join(',')}`).join('|')
    return `${part.title}:${part.flat ? 1 : 0}:${part.open ? 1 : 0}:${groups}`
  }).join(';')
  return `${section.id}#${section.title}#${section.aliases ?? ''}#${section.blurb}#${section.id === 'world' && hasSaveWorld ? 1 : 0}#${parts}`
}
/** Inline vector UFO saucer with beacon signal arcs and beam for Phone home (#1329). */
const PHONE_HOME_SVG = `<svg class="wi-phone-home-icon" viewBox="0 0 28 24" aria-hidden="true" focusable="false">`
  + `<path class="wi-ph-wave wi-ph-wave-2" d="M8.5 5.2a7.5 7.5 0 0 1 11 0"/>`
  + `<path class="wi-ph-wave wi-ph-wave-1" d="M10.8 7.8a4.4 4.4 0 0 1 6.4 0"/>`
  + `<path class="wi-ph-beam" d="M10.5 16.5L7.6 22.4h12.8L17.5 16.5Z"/>`
  + `<path class="wi-ph-dome" d="M9.6 13.2a4.4 4.1 0 0 1 8.8 0"/>`
  + `<ellipse class="wi-ph-hull" cx="14" cy="14.2" rx="9.5" ry="2.8"/>`
  + `<circle class="wi-ph-light wi-ph-l1" cx="9.2" cy="14.2" r="0.85"/>`
  + `<circle class="wi-ph-light wi-ph-l2" cx="14" cy="14.9" r="0.9"/>`
  + `<circle class="wi-ph-light wi-ph-l3" cx="18.8" cy="14.2" r="0.85"/>`
  + `</svg>`

export function bindPhoneHomeButton(button: HTMLButtonElement, label: HTMLElement, signal: AbortSignal): void {
  let lastBusy: boolean | undefined
  // The visit can end before its acknowledgement finishes (e.g. a terrain rebuild).
  // Reserve a short cooldown for accepted calls, never across a world exit.
  let cooldown: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined
  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    button.classList?.toggle('is-pressing', false)
    button.classList?.toggle('is-signalling', false)
  }
  const sync = () => {
    const { available } = phoneHome
    if (!available && cooldown) {
      clearTimeout(cooldown)
      cooldown = undefined
    }
    const busy = phoneHome.busy || cooldown !== undefined
    button.hidden = !busy && !available
    button.disabled = busy || !available
    button.setAttribute?.('aria-busy', String(busy))
    button.setAttribute?.('aria-label', busy ? PHONE_HOME_BUSY : PHONE_HOME_READY)
    button.classList?.toggle('is-busy', busy)
    // Availability updates must not cancel the typing or restart the beacon.
    if (lastBusy === busy) return
    const entering = busy && lastBusy === false
    lastBusy = busy
    stop()
    const signalFriends = () => {
      button.classList?.toggle('is-pressing', false)
      button.classList?.toggle('is-signalling', true)
    }
    if (!entering || typeof requestAnimationFrame !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setLiveText(label, busy ? PHONE_HOME_BUSY : PHONE_HOME_READY)
      if (busy) signalFriends()
      return
    }
    cooldown = setTimeout(() => { cooldown = undefined; sync() }, 5000)
    button.classList.toggle('is-pressing', true)
    // Craft preparation can delay a paint. Keep the cadence across normal frames,
    // but advance only one character per paint and discard any accumulated lag.
    const cadence = 26
    let next = performance.now() + cadence
    let remaining = PHONE_HOME_READY.length, typed = 0
    const type = (now: number) => {
      if (now >= next) {
        next = now - next >= cadence ? now + cadence : next + cadence
        if (remaining) {
          setLiveText(label, PHONE_HOME_READY.slice(0, --remaining))
          if (!remaining) next = now + 150
        } else setLiveText(label, PHONE_HOME_BUSY.slice(0, ++typed))
      }
      if (typed < PHONE_HOME_BUSY.length) frame = requestAnimationFrame(type)
      else {
        frame = undefined
        signalFriends()
      }
    }
    frame = requestAnimationFrame(type)
  }
  signal.addEventListener('abort', () => { clearTimeout(cooldown); stop(); unsub() }, { once: true })
  const unsub = phoneHome.subscribe(sync)
  button.addEventListener('click', () => {
    if (button.disabled || !phoneHome.available || phoneHome.busy) return
    phoneHome.call()
  }, { signal })
  button.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
  }, { signal })
  sync()
}

function makePhoneHomeButton(signal: AbortSignal): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'; button.className = 'panel-action wi-phone-home'
  button.dataset.search = 'phone home summon ufo friends game'
  const emblem = document.createElement('span')
  emblem.className = 'wi-phone-home-emblem'
  emblem.setAttribute('aria-hidden', 'true')
  emblem.innerHTML = PHONE_HOME_SVG
  const label = document.createElement('span'); label.className = 'wi-phone-home-label'
  const size = document.createElement('span'); size.className = 'wi-phone-home-size'
  size.setAttribute('aria-hidden', 'true'); size.textContent = PHONE_HOME_BUSY
  const beacon = document.createElement('span')
  beacon.className = 'wi-phone-home-beacon'
  beacon.setAttribute('aria-hidden', 'true')
  beacon.innerHTML = '<i></i>'
  button.append(emblem, size, label, beacon)
  bindPhoneHomeButton(button, label, signal)
  return button
}

export interface InspectorOptions {
  /** One line for a closed card, for example "Alpine · Harimos". Empty hides it. */
  summary(sectionId: string): string
  /**
   * The vehicles on offer and which is in use, for the picker in the Me card. `pending` is a
   * vehicle being switched to; `note` says why a choice is not available right now.
   */
  vehicles(): {
    options: readonly { id: string; label: string; glyph?: string }[]
    current: string
    pending?: string
    note?: string
    configs?: readonly { id: number; name: string; about?: string }[]
    config?: number
  }
  onVehicle(id: string): void
  onVehicleConfig?(id: number): void
  /** The player's name, shown in the Me card. */
  playerName?(): string
  /** With this the name can be edited in place; it receives the trimmed new name. */
  onRename?(name: string): void
  /** A freshly generated name, for the dice beside the name. */
  rollName?(): string
  /** The player's vehicle colours as #rrggbb, as showing now (they ease when changed). */
  colors?(): PlayerTint
  /** Called on every movement in the colour picker, so the vehicle can repaint as it is dragged. */
  onColor?(key: TintKey, value: string): void
  /** Pick a new pleasing pair of colours, for the Randomize button. */
  onRandomizeColors?(): void
  /** Open the per-user Saved Color Palette modal. */
  onOpenPalette?(): void
  /** Capture a local bookmark. The caller owns storage and success or failure feedback. */
  onSaveWorld?(): void
  /**
   * Registry sections to show as cards, by id; all when absent. The lobby's settings panel
   * passes [] and shows only cards it adds with addCard.
   */
  sections?: readonly string[]
  /** Settings to show and edit as a percentage (a 0 to 1 value shown as 0% to 100%). */
  percent?(def: PropertyDef): boolean
  /**
   * True where only one card should be open at a time (phones). Opening a card then closes the
   * others, keeps the tapped header under the finger while they go, and eases the card into
   * view. Asked at every tap, so turning the phone counts.
   */
  oneOpen?(): boolean
  /**
   * Single-panel mode: an open card hides sibling headers and fills the stack (touch and compact desktop).
   */
  singlePanel?(): boolean
  /**
   * Phones in play (the owner, 19 November 2026): touch-only reveal/close chrome and collapse-on-open.
   * Asked at every change, so turning the phone counts.
   */
  phonePanels?(): boolean
  cursorCaptured?(): boolean
  /** Phones: the open panel's X closes the panels and goes back to driving, as Close panels did. */
  closePanels?(): void
  /** A localStorage key: which cards are open is kept there and restored on the next visit. */
  rememberOpen?: string
  /**
   * Cards open for a player with nothing stored yet. Desktop: Game. Touch screens start from the
   * list: Show panels always opens the list there (the owner, 19 November 2026).
   */
  startOpen?: readonly string[]
  /** Controls a group ends with, built by the caller (Input's Show tips again). Null for none. */
  groupActions?(group: string): HTMLElement | null
  /** Search-only actions offered when the sidebar search matches them (#1367). */
  searchActions?: readonly SearchAction[] | (() => readonly SearchAction[])
  /** Start closed and parked, deferring the initial DOM build until first open or rebuild(). */
  startClosed?: boolean
  /** Defer building cards until rebuild(), open = true, or an explicit query while shown. */
  deferBuild?: boolean
}
export type InspectorSearchAction = SearchAction
/** One row's reset, as the inspector keeps it. */
interface RowReset {
  def: PropertyDef
  target: ResetTarget
  control: ResetButton
  /** The setting's name, for the reset's accessible name. */
  name: string
  format(value: ParamValue): string
  notch: ((value: ParamValue) => number | null) | null
  track: HTMLInputElement | null
  run(): void
  /** Has been in the page; a row that leaves after that is dropped. */
  seen: boolean
  lastTarget?: ParamValue
  counted?: boolean
}
interface RowChoices {
  name: string
  options: readonly { value: number; label: string; glyph?: string; description?: string }[]
  selected?(value: number): number
  /** Left out, every option is offered. Given, an option's button shows only while this is true for the row's current value. */
  offered?(value: number, current: number, left: number | null): boolean
}

/**
 * May the Biome row offer `look` on a world whose look is `current`? A merged world's look only to the
 * world that has it, or that had it until its host picked another one by hand (`left`), so one press
 * goes back.
 */
export function lookOffered(look: number, current: number, left: number | null = null): boolean {
  const id = recipeIdForLook(look)
  return id !== null && (!isMergedWorld(id) || look === current || look === left)
}

/** The merged world's look a host left by hand, with the seeds of the world it belongs to. */
export interface LeftLook { look: number; seed: unknown; nameSeed: unknown }

/** What to remember when a player at `now` picks another look: the look left, if it is a merged world's. */
export function leaveLook(now: LeftLook, before: LeftLook | null): LeftLook | null {
  const id = recipeIdForLook(now.look)
  return id !== null && isMergedWorld(id) ? now : before
}

/** The look `left` holds, if the open world is still the one it was left on. */
export function leftLookOf(left: LeftLook | null, open: Omit<LeftLook, 'look'>): number | null {
  return left && left.seed === open.seed && left.nameSeed === open.nameSeed ? left.look : null
}

/** "Mode (0 tag, 1 hill)" or "Glass: 0 Clear, 1 Frosted" gives a name and named choices. */
export function choicesOf(def: PropertyDef): RowChoices | null {
  if (def.id === 'game.mode') return { name: 'Mode', options: modeChoices }
  if (def.id === 'camera.mode') return { name: 'Camera', options: CAMERA_MODE_CHOICES, selected: normalizeCameraMode }
  // The frame-rate cap: 30, 60, 90 or the display's maximum (0), as the owner asked on 4 December 2026.
  if (def.id === 'gfx.frameCap') return { name: 'Frame rate cap', options: [{ value: 30, label: '30' }, { value: 60, label: '60' }, { value: 90, label: '90' }, { value: 0, label: 'Max' }] }
  if (typeof def.default !== 'number' || def.min === undefined || def.max === undefined || def.step !== 1) return null
  const found = [...def.label.matchAll(/(\d+)\s+([A-Za-z][A-Za-z ]*?)(?=\s*(?:,|\)|$|\d+\s))/g)].map(m => ({ value: Number(m[1]), label: m[2].trim() }))
  const lo = Math.min(def.min, def.max), hi = Math.max(def.min, def.max)
  if (found.length < 2 || found.length !== hi - lo + 1 || found.some((option, i) => option.value !== lo + i)) return null
  const name = def.label.slice(0, def.label.search(/\d/)).replace(/[\s:(]+$/, '')
  const options = found.map(option => ({ value: option.value, label: option.label[0].toUpperCase() + option.label.slice(1) }))
  // The Biome row offers the worlds. The look of a merged world (#1093) shows only on a world that came
  // with it, so an old world can always go back to its own state and no other world can be turned into one.
  if (def.id === 'terrain.look') return { name: name || def.group, options, offered: lookOffered }
  return { name: name || def.group, options }
}

/**
 * Read what a player typed into a number field: "2400 m", "85%", "1,5" and "−3" all work.
 * Clamped to the property's limits and snapped to its step; null when there is no number.
 * A percentage on a 0 to 1 property means a fraction of it, so "85%" on a volume is 0.85.
 */
export function parseEdit(text: string, def: Pick<PropertyDef, 'min' | 'max' | 'step'>): number | null {
  let s = text.trim().replace(/[\u2212\u2013]/g, '-').replace(/[\s\u00a0_']/g, '')
  // One comma and no point is a decimal comma; otherwise commas group thousands.
  s = /^[-+]?\d*,\d+(?!.*[.,])/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '')
  const match = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(s)
  if (!match) return null
  const rest = s.slice(match[0].length)
  if (/\d/.test(rest)) return null
  let n = Number(match[0])
  if (!Number.isFinite(n)) return null
  const lo = def.min !== undefined && def.max !== undefined ? Math.min(def.min, def.max) : def.min
  const hi = def.min !== undefined && def.max !== undefined ? Math.max(def.min, def.max) : def.max
  if (rest.startsWith('%') && lo !== undefined && hi !== undefined && lo >= 0 && hi <= 1) n /= 100
  const clamp = (v: number) => Math.min(hi ?? Infinity, Math.max(lo ?? -Infinity, v))
  n = clamp(n)
  if (def.step && def.step > 0) {
    const base = lo ?? 0, places = (String(def.step).split('.')[1] ?? '').length
    n = clamp(Number((base + Math.round((n - base) / def.step) * def.step).toFixed(places)))
  }
  return Object.is(n, -0) ? 0 : n
}

/** A card whose contents are built outside the registry, such as Performance. */
export interface ExtraCardOptions {
  /** Place it after the card with this section id; otherwise last. */
  after?: string
  /** Property ids this card shows itself. They leave the registry's own cards. */
  owns?(): readonly string[]
  /** Called after every rebuild (rows are rebuilt when properties register) to refill rows. */
  fill?(): void
  /** Called when the card body becomes visible inside an open inspector (to flush deferred DOM). */
  onOpen?(): void
  /** False: a card left open is closed on the next visit (Build, which would start a visit building). */
  remember?: boolean
}
interface ExtraCard extends ExtraCardOptions { id: string; card: HTMLElement; summary(): string }

/**
 * A card's header. The whole header is the button that opens and closes the card. On a phone,
 * while the card is the one panel on screen, the shared X (cardClose.ts) stands at the header's
 * right as a button of its own and closes the panels (phone-panels.css).
 */
/**
 * A card holding an unsent draft: a field that sends (enterkeyhint="send", the chat field) with
 * text in it. Closing it to make room would hide what the player was writing, so it stays open.
 */
const hasDraft = (card: HTMLElement): boolean => [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[enterkeyhint="send"], textarea[enterkeyhint="send"]')].some(field => field.value.trim() !== '')
const CARD_HEAD = '<h3></h3><span class="wi-sum"></span><span class="wi-chev" aria-hidden="true"></span>'
/** Phone panels: how long each change between the three states takes (ms). Shorten, never lengthen: this is mid-game. */
export const PHONE_PANEL_MS = { show: 220, hide: 160, open: 240, back: 200, stagger: 15, staggerCap: 6, ghost: 140, ghostOut: 90 } as const

/** How long a card takes to make room for another, and the curve it eases along. */
const CARD_MOTION: KeyframeAnimationOptions = { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' }
/** On a phone the stack moves less far and the player is waiting on a thumb: a little quicker. */
const PHONE_MOTION: KeyframeAnimationOptions = { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' }
/** Close to the cards' easing curve, for the scroll that runs beside them. */
const easeOut = (t: number): number => 1 - (1 - t) ** 3

export class Inspector {
  readonly element = document.createElement('aside')
  private tree: SectionNode[] = []
  private known = 0
  private selected = ''
  private tooltip!: HTMLElement
  private tooltipTimer?: ReturnType<typeof setTimeout>
  private readonly abort = new AbortController()
  private leftLook: LeftLook | null = null
  private readonly rows = new Map<string, { row: HTMLElement; sync(value: ParamValue): void; def: PropertyDef }>()
  /**
   * Every row's reset (resetControl.ts), keyed by its element so a setting shown twice keeps
   * both. Group and card resets are found from the rows they hold, never from card names, so
   * regrouping the cards changes nothing here.
   */
  private readonly resets = new Map<HTMLElement, RowReset>()
  private readonly groupResets = new WeakMap<HTMLElement, { reset: ResetAllButton; json: HTMLElement; foot?: HTMLElement }>()
  private readonly buttonTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>()
  private readonly activeTimers = new Set<ReturnType<typeof setTimeout>>()
  private readonly extras = new Map<string, ExtraCard>()
  private readonly unsubscribe: () => void
  /** Remembered open cards whose card has not been built yet (extras arrive after the first build). */
  private restoring: string[] = []
  /** Stops a running header glide (openOnly). */
  private glideStop?: () => void
  private shown = true
  private dirty = false
  /**
   * Holds the inspector's place in the page while it is closed. A closed inspector leaves the
   * document (park): its seven thousand elements, hidden, still cost every restyle in play,
   * because the shell's :has() rules walk hidden elements too. Its rows, resets and listeners
   * stay as they are, so opening it again puts back exactly what was there.
   */
  private readonly placeholder = document.createComment('world inspector, closed')
  /**
   * The shell, when this is the world inspector (the lobby's settings card sits in its own host).
   * It carries .has-inspector while the panel is not hidden, so CSS reads one class instead of
   * a root-anchored :has() that every DOM write in the shell would have to re-check.
   */
  private readonly flagged: HTMLElement | null
  private visibilityMotion?: Animation
  private cursorHidden = false
  private scan?: ReturnType<typeof scanHud>
  private visibilityInitialized = false
  private editable = true
  private armed?: ReturnType<typeof setTimeout>
  private pasteTarget: string | null = null
  private pasteDefs: PropertyDef[] | null = null
  private pasteTitle?: string
  private beforeSearch?: { cards: boolean[]; folds: boolean[] }
  private pendingQuery = ''
  private settingsFilter = ''
  private settingsTarget?: string
  /** Set while a search writes, so the phone layout pass runs once at its end, not once per card. */
  private syncing = false
  private searchFrame = 0
  /** The words last searched, so a keystroke that changes nothing (a trailing space) does nothing. */
  private lastWords = ''
  /** Search-only action list shown above matching cards when a search matches an action (#1367). */
  private readonly searchActionsEl = document.createElement('div')
  private matchedSearchActions: SearchAction[] = []
  private actionBindings?: AbortController
  /** Each row's and hand-built control's lower-case search text, built once (search). */
  private hay = new WeakMap<HTMLElement, string>()
  /** The number being typed into, if any, and how to finish it. */
  private editing: { field: HTMLInputElement; finish(commit: boolean, refocus: boolean): void } | null = null
  /**
   * Open cards by section id, opened longest ago first. Survives the rail closing and
   * reopening and registry rebuilds, so the oldest card is still known.
   */
  private readonly openOrder: string[] = []
  /** A pointer is held down in this card (a slider being dragged). */
  private pressed: HTMLElement | null = null
  private fitQueued = false
  /** Card height animations in flight. A new toggle starts from wherever these have got to. */
  private readonly moving = new Map<HTMLElement, Animation>()
  private readonly contentWatch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.queueFit(null)) : null
  private fitFrame = 0
  private revealFrame = 0
  /** Refit when anything directly inside a card's body changes size. */
  private watchContent(card: HTMLElement): void {
    const body = card.querySelector(':scope > .wi-body')
    if (this.contentWatch && body) for (const child of body.children) this.contentWatch.observe(child)
  }

  constructor(parent: HTMLElement, private readonly options: InspectorOptions) {
    this.element.className = 'world-inspector'; this.element.setAttribute('aria-label', 'World inspector')
    this.element.innerHTML = `<div class="wi-top wi-glass"><input class="wi-search" type="search" placeholder="Find" aria-label="Find actions, places and settings" autocomplete="off" spellcheck="false">
      </div>
      <div class="wi-cards"></div>
      <div class="wi-detail wi-glass" hidden></div>
      <div class="wi-sheet wi-glass" hidden><strong></strong><textarea spellcheck="false" aria-label="World as JSON"></textarea><div class="wi-actions"><button type="button" class="panel-action" data-wi="apply">Paste it in</button><button type="button" class="panel-action" data-wi="close">Close</button></div></div>
      <p class="wi-status" role="status" aria-live="polite"></p>`
    parent.append(this.element)
    this.flagged = parent.classList.contains('mira-shell') ? parent : null
    this.flag()
    this.tooltip = this.element.querySelector<HTMLElement>('.wi-detail')!
    this.tooltip.classList.add('wi-tooltip'); this.tooltip.id = 'setting-tooltip'; this.tooltip.setAttribute('role', 'tooltip')
    parent.append(this.tooltip)
    const signal = this.abort.signal
    this.tooltip.addEventListener('pointerenter', () => clearTimeout(this.tooltipTimer), { signal })
    this.tooltip.addEventListener('pointerleave', () => this.hideTooltip(), { signal })
    this.tooltip.addEventListener('pointerdown', event => { if (event.pointerType === 'touch') this.hideTooltip() }, { signal })
    this.element.addEventListener('scroll', () => this.hideTooltip(), { capture: true, signal })
    window.addEventListener('resize', () => this.hideTooltip(), { signal })
    document.addEventListener('pointerdown', event => { if (!(event.target as Element).closest('.wi-row, .wi-tooltip')) this.hideTooltip() }, { signal })
    this.vehicleControl = this.vehicleSwitch()
    this.vehicleControl.dataset.search = `vehicle colour color body accent randomize ${this.options.vehicles().options.map(o => o.label.toLowerCase()).join(' ')}`
    const refreshVehicles = () => { this.syncVehicles(); this.rebuild() }
    window.addEventListener(CREATOR_KEY_EVENT, refreshVehicles, { signal })
    window.addEventListener(VEHICLE_ACCESS_EVENT, refreshVehicles, { signal })
    this.nameControl = this.nameEditor()
    // Escape in the name field cancels the edit. This runs before the shell's own Escape,
    // which only blurs a text field (and the blur would otherwise save).
    // The name is saved as it is typed (feat/creator-badge), so cancelling also puts back the name
    // saved before the edit began; otherwise the next visit opens with the abandoned text.
    window.addEventListener('keydown', event => { if (event.code === 'Escape' && event.target === this.nameInput) { this.nameInput.value = this.options.playerName?.() ?? ''; if (this.nameBefore) restorePlayerName(this.nameBefore) } }, { capture: true, signal: this.abort.signal })
    this.restoring = this.recall()
    if (this.options.startClosed) {
      this.shown = false
      this.visibilityInitialized = true
      this.dirty = true
      this.element.hidden = true
      this.element.inert = true
      this.element.style.pointerEvents = 'none'
      this.flag()
      this.park(true)
    } else if (this.options.deferBuild) {
      this.dirty = true
    } else {
      this.build()
    }
    this.unsubscribe = params.onChange((id, value) => {
      if (id === sunDayLength.def.id || id === 'world.seed' || id === 'terrain.look') {
        const paused = this.dayPause.sync()
        this.pauseSwitch?.set(paused)
      }
      if (this.dirty) return
      this.rows.get(id)?.sync(value)
      // Another world is open: a look left on the last one is not offered here.
      if (this.leftLook && (id === 'world.seed' || id === 'world.nameSeed')) {
        const look = params.get('terrain.look')
        if (look) this.rows.get('terrain.look')?.sync(look.value)
      }
      if (id === 'gfx.quality') {
        const glass = params.get('hud.glass')
        if (glass) this.rows.get('hud.glass')?.sync(glass.value)
      }
      // The planet's default day length follows the biome and day-pace controls.
      if (id === 'terrain.look' || id === 'sun.dayFloor' || id === 'sun.dayCompression' || id === 'sun.spreadDays') {
        const day = params.get(sunDayLength.def.id)
        if (day) this.rows.get(sunDayLength.def.id)?.sync(day.value)
      }
      for (const sync of this.presetSyncs) sync()
      this.queueResets(id)
    })
    // Space changes (a resize, a phone turning, a fold opening inside a card): refit once,
    // on the next frame, not every frame.
    window.addEventListener('resize', () => { this.reconcileSingle(); this.queueFit(null) }, { signal })
    this.element.addEventListener('toggle', event => { const card = (event.target as Element).closest<HTMLElement>('.wi-card'); this.queueFit(card) }, { capture: true, signal })
    if (typeof ResizeObserver !== 'undefined') { const watch = new ResizeObserver(() => this.queueFit(null)); watch.observe(this.element.querySelector('.wi-cards')!); signal.addEventListener('abort', () => watch.disconnect()) }
    // A card's content changing size (diagnostics lines, a list growing), and a growing region
    // gaining lines (the chat log, [data-card-grow]), change what the cards want: refit.
    signal.addEventListener('abort', () => this.contentWatch?.disconnect())
    const grown = new MutationObserver(records => { if (records.some(r => (r.target as Element).closest?.('[data-card-grow]'))) this.queueFit(null) })
    grown.observe(this.element.querySelector('.wi-cards')!, { childList: true, subtree: true })
    signal.addEventListener('abort', () => grown.disconnect())
    this.element.addEventListener('pointerdown', event => { this.pressed = (event.target as Element).closest<HTMLElement>('.wi-card') }, { signal })
    window.addEventListener('pointerup', () => { this.pressed = null }, { signal }); window.addEventListener('pointercancel', () => { this.pressed = null }, { signal })
    this.element.addEventListener('click', event => this.click(event))
    // One search per frame however fast the keys come (owner, 30 November 2026: search was very
    // slow on an iPhone). The work is the browser laying out the rows a search shows and hides,
    // so keystrokes inside one frame share one pass.
    // The first key searches at once; keys that follow within the same frame share one pass.
    this.searchActionsEl.className = 'wi-search-actions wi-glass'
    this.searchActionsEl.setAttribute('role', 'group')
    this.searchActionsEl.setAttribute('aria-label', 'Search actions')
    this.searchActionsEl.hidden = true
    this.searchActionsEl.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') event.preventDefault()
    }, { signal })
    const searchInput = this.element.querySelector<HTMLInputElement>('.wi-search')!
    const syncSearch = () => {
      if (this.settingsTarget) {
        this.rows.get(this.settingsTarget)?.row.classList.remove('wi-search-target')
        this.settingsTarget = undefined
      }
      if (searchInput.value !== this.settingsFilter) this.settingsFilter = ''
      this.pendingQuery = searchInput.value
      if (this.searchFrame) return
      this.search(this.pendingQuery)
      this.searchFrame = requestAnimationFrame(() => { this.searchFrame = 0; this.search(this.pendingQuery) })
    }
    searchInput.addEventListener('input', syncSearch, { signal })
    // Native <input type="search"> Escape or built-in clear can empty the field without firing
    // 'input' when the shell blurs the field on Escape; sync on 'search', capture-phase Escape,
    // and blur so an empty search field never leaves .is-searching stuck over hidden cards.
    searchInput.addEventListener('search', syncSearch, { signal })
    searchInput.addEventListener('blur', () => {
      if (searchInput.value !== this.pendingQuery) syncSearch()
    }, { signal })
    searchInput.addEventListener('keydown', event => {
      if (event.isComposing || event.defaultPrevented || !['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
      // A fast Enter can beat the coalesced input frame. Never run the previous query.
      this.search(searchInput.value)
      if (!this.matchedSearchActions.length) return
      if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault()
        this.activateSearchAction(this.matchedSearchActions[0]!)
      } else if (event.key !== 'Enter') {
        const buttons = [...this.searchActionsEl.querySelectorAll<HTMLButtonElement>('.wi-search-action')].filter(b => !b.disabled)
        const button = event.key === 'ArrowDown' ? buttons[0] : buttons.at(-1)
        if (button) { event.preventDefault(); button.focus() }
      }
    }, { signal })
    this.searchActionsEl.addEventListener('keydown', event => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        this.clearSearch(); searchInput.focus()
        return
      }
      if (event.key === 'Enter' || event.key === ' ') {
        if (event.repeat) event.preventDefault()
        event.stopPropagation()
        return
      }
      const buttons = [...this.searchActionsEl.querySelectorAll<HTMLButtonElement>('.wi-search-action')].filter(b => !b.disabled)
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      if (at < 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
      event.preventDefault(); event.stopPropagation()
      const next = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) next.focus()
      else searchInput.focus()
    }, { signal })
    window.addEventListener('keydown', event => {
      if (event.code === 'Escape' && event.target === searchInput && !event.isComposing && searchInput.value) {
        searchInput.value = ''
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }, { capture: true, signal })
    // Typing here must not drive the vehicle.
    this.element.addEventListener('keydown', event => { if ((event.target as Element).matches('input[type=search], textarea, input[type=number], .wi-num-edit')) event.stopPropagation() })
    // Enter and Escape finish a number edit. This listens on the window in the capture phase,
    // registered before the shell's own, so Escape cancels the edit instead of closing the rail.
    window.addEventListener('keydown', event => {
      const edit = this.editing
      if (!edit || event.target !== edit.field || event.isComposing) return
      if (event.key === 'Enter') { event.preventDefault(); edit.finish(true, true) }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); edit.finish(false, true) }
    }, { capture: true, signal })
  }
  get open(): boolean { return this.shown }
  set open(value: boolean) {
    if (this.visibilityInitialized && value === this.shown) return
    const phone = !!this.options.phonePanels?.()
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    // During entry the HUD owns the slide and fade. The normal panel toggle
    // would override its delayed opacity and flash the rail ahead of the gear.
    const entering = value && this.flagged?.hasAttribute('data-hud-ready')
    const animate = this.visibilityInitialized && !reduced && !entering
    const cursorHidden = !value && !!this.options.cursorCaptured?.()
    const cursorChange = cursorHidden !== this.cursorHidden && !phone
    this.cursorHidden = cursorHidden
    this.visibilityInitialized = true
    this.shown = value
    const shell = this.flagged
    const strip = shell && !phone && !reduced && (value || cursorChange) && hudScanStrip(shell)
    const sweep = animate && cursorChange && strip
    if (!sweep || !this.scan) {
      this.scan?.cancel()
      this.scan = undefined
      this.visibilityMotion?.cancel()
      this.visibilityMotion = undefined
    }
    if (value) {
      this.ensureBuilt()
      this.park(false)
      for (const extra of this.extras.values()) {
        if (extra.card.classList.contains('is-open')) extra.onOpen?.()
      }
    }
    // Closing stops hit testing immediately, even while the panel fades away.
    this.element.inert = !value
    this.element.style.pointerEvents = value ? '' : 'none'
    if (!value) this.hideTooltip()
    this.element.hidden = false; this.flag()
    // Show panels always opens the list (the owner's call, 19 November 2026). The stack is
    // hidden here, so closing the card shows nothing; the Y key and the Chat row open their
    // card straight after this.
    if (value && phone) this.collapseAll()
    this.syncSingle()
    if (!animate) { this.element.hidden = !value; this.flag(); this.park(!value); return }
    if (sweep && this.scan) { this.scan.reverse(value); return }
    // Phones: the stack grows out of the Show panels control (transform-origin is set beside
    // it in phone-panels.css) and goes back into it, quicker. Transform and opacity only, so
    // the compositor runs it and the game canvas is never laid out again.
    const frames = phone
      ? [{ opacity: 0, transform: 'translateY(24px) scale(.94)' }, { opacity: 1, transform: 'none' }]
      : cursorChange ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: 'translateX(20px)' }, { opacity: 1, transform: 'translateX(0)' }]
    const duration = phone ? (value ? PHONE_PANEL_MS.show : PHONE_PANEL_MS.hide) : 180
    if (phone && value) this.arrive()
    // Hold the transparent endpoint until the finish handler hides the panel.
    // Otherwise Liquid can present the resting opacity for one frame as Chat closes.
    if (sweep && shell) this.scan = scanHud(shell, this.element, value, sweep)
    const motion = this.scan?.motion ?? this.element.animate(value ? frames : [...frames].reverse(), {
      duration, easing: phone && !value ? 'cubic-bezier(.4,0,.8,.4)' : 'cubic-bezier(.2,.8,.2,1)',
      fill: value ? 'none' : 'forwards',
    })
    this.visibilityMotion = motion
    motion.onfinish = () => {
      if (this.visibilityMotion !== motion) return
      this.element.hidden = !this.shown; this.flag()
      this.scan?.cancel()
      this.scan = undefined
      if (!this.shown) motion.cancel()
      this.visibilityMotion = undefined
      this.park(!this.shown)
    }
  }
  /** Mirror "shown" onto the shell as .has-inspector (call after every change to element.hidden). */
  private flag(): void { this.flagged?.classList.toggle('has-inspector', !this.element.hidden) }
  /**
   * Take the closed inspector out of the page, or put it back where it was. Code that holds
   * this.element still reaches every row while it is out; queries from the document do not.
   */
  private park(out: boolean): void {
    if (out) { if (this.element.isConnected) this.element.replaceWith(this.placeholder) }
    else if (this.placeholder.isConnected) this.placeholder.replaceWith(this.element)
  }
  /** The open cards saved by an earlier visit, newest last; only the newest where one is open at a time. */
  private recall(): string[] {
    const key = this.options.rememberOpen; if (!key) return []
    let ids: string[] = []
    // A player who has never opened or closed a card starts with options.startOpen (Shell: Game
    // on a desktop, nothing on touch screens, which start from the list). Older versions' card ids
    // ('you', 'vehicles') become the cards that took them over (model.ts RETIRED_CARDS).
    try { const raw = localStorage.getItem(key); ids = raw === null ? [...(this.options.startOpen ?? [])] : migrateOpenCards(JSON.parse(raw)) } catch { /* Storage is optional; a broken value starts closed. */ }
    return this.options.oneOpen?.() ? ids.slice(-1) : ids
  }
  private remember(): void {
    const key = this.options.rememberOpen
    // A search opens every card with a match; that is not the player's choice.
    if (!key || this.element.classList.contains('is-searching')) return
    const kept = this.openOrder.filter(id => this.extras.get(id)?.remember !== false)
    try { localStorage.setItem(key, JSON.stringify([...this.restoring, ...kept])) } catch { /* Storage is optional. */ }
  }

  setPlayerName(name: string): void { this.nameInput.value = name }

  private lastClockHour = NaN
  /** The clock row's "Your local time" line (#651) and the hour it last showed. */
  private localClock: { out: HTMLElement; format: (value: ParamValue) => string } | undefined
  private lastLocalHour = NaN
  private lastColorBody = ''
  private lastColorAccent = ''
  private lastColorTrim?: string
  private lastSkin?: string
  private lastVehicleCurrent = ''
  private lastVehiclePending: string | null | undefined = undefined
  private lastVehicleNote: string | undefined = undefined
  private lastPlayerName: string | undefined = undefined
  private readonly cardSumCache = new WeakMap<HTMLElement, HTMLElement>()
  private readonly sectionCache = new Map<string, {
    key: string
    card: HTMLElement
    rows: Map<string, { row: HTMLElement; sync(value: ParamValue): void; def: PropertyDef }>
    presetSyncs: (() => void)[]
    localClock?: { out: HTMLElement; format: (value: ParamValue) => string }
    pauseSwitch?: Switch
  }>()
  private readonly sectionFallbackSum = new Map<string, string>()
  private readonly cardRows: { id: string; extra: ExtraCard | undefined; sum: HTMLElement; fallback: string; lastText?: string }[] = []
  private clockRow: { sync(value: ParamValue): void } | undefined
  private readonly dayPause = createDayPause()
  private pauseSwitch: Switch | undefined
  private phoneHomeButton?: HTMLButtonElement

  /** Prepare controls without attaching the rail or changing its visibility. */
  ensureBuilt(): void {
    if (this.dirty || params.count !== this.known) {
      const force = this.dirty
      this.dirty = false
      this.build(force)
    }
  }

  /** Rebuild if properties have been defined since the last look; refresh summaries and locks. */
  update(): void {
    if ((!this.shown || !this.element.isConnected) && this.dirty) return
    this.ensureBuilt()
    const editable = canEditWorld()
    if (editable !== this.editable) {
      this.editable = editable
      for (const { row, def } of this.rows.values()) if (def.scope === 'world') {
        for (const control of row.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) control.disabled = !editable
      }
      for (const select of this.element.querySelectorAll<HTMLSelectElement>('.wi-preset select')) select.disabled = !editable
      this.pauseSwitch?.lock(!editable)
      this.markLocks(); this.element.classList.toggle('is-locked', !editable); this.refreshResets()
    }
    // Cached flat array built in build(): zero live-HTMLCollection, dataset, or Map lookups per frame.
    const rows = this.cardRows
    for (let i = 0; i < rows.length; i++) {
      const entry = rows[i]!
      const text = entry.extra ? entry.extra.summary() : this.options.summary(entry.id) || entry.fallback
      if (text === entry.lastText) continue
      entry.lastText = text
      setLiveText(entry.sum, text)
      if (entry.id === 'game') {
        const vehicle = this.options.vehicles()
        const model = vehicle.options.find(v => v.id === vehicle.current)?.label
        const variant = vehicle.configs?.find(v => v.id === vehicle.config)?.name
        const current = [model, variant].filter(Boolean).join(' · ')
        const mode = modeName(Number(params.get('game.mode')?.value ?? 2))
        for (const summary of entry.sum.closest('.wi-card')!.querySelectorAll<HTMLElement>('.wi-fold-value')) {
          setLiveText(summary, summary.dataset.group === 'Vehicle' ? current : summary.dataset.group === 'Mode' ? mode : this.options.playerName?.() ?? '')
        }
      }
    }
    // The stored hour is the day clock's anchor; the row shows the hour now (dayCycle.ts).
    const clock = this.clockRow
    if (clock) {
      const hourQ = Math.round(currentHour() * 100) / 100
      if (hourQ !== this.lastClockHour) { this.lastClockHour = hourQ; clock.sync(hourQ) }
      // Where the camera stands on the round planet; the planet's hour where no sky has run.
      const local = this.localClock
      if (local) {
        const localQ = Math.round(localHourOr(currentHour()) * 100) / 100
        if (localQ !== this.lastLocalHour) { this.lastLocalHour = localQ; const h = Math.floor(localQ) % 24, m = Math.floor((localQ % 1) * 60); setLiveText(local.out, `${local.format(localQ)} · ${h < 10 ? '0' : ''}${h}:${m < 10 ? '0' : ''}${m}`) }
      }
    }
    this.syncVehicles()
    const name = this.options.playerName?.() ?? ''
    if (this.nameInput && name !== this.lastPlayerName && document.activeElement !== this.nameInput) {
      this.lastPlayerName = name
      if (this.nameInput.value !== name) this.nameInput.value = name
    }
    const colors = this.options.colors?.()
    // Written on a change only: this runs every frame while the panels are open.
    if (colors && (colors.body !== this.lastColorBody || colors.accent !== this.lastColorAccent || colors.trim !== this.lastColorTrim || colors.skin !== this.lastSkin)) {
      this.lastColorBody = colors.body
      this.lastColorAccent = colors.accent
      this.lastColorTrim = colors.trim
      this.lastSkin = colors.skin
      for (const dots of this.live.colourDots) for (const dot of dots.children as HTMLCollectionOf<HTMLElement>) { const colour = colors[dot.dataset.colour as 'body' | 'accent']; if (dot.dataset.shown !== colour) { dot.dataset.shown = colour; dot.style.backgroundColor = colour } }
      this.tintControls?.sync(colors)
    }
  }
  private build(force = true): void {
    // Rows are rebuilt: their search text with them, and the next search runs in full.
    this.hay = new WeakMap(); this.lastWords = ''
    const all = params.all(); this.known = all.length
    const open = new Set([...this.element.querySelectorAll<HTMLElement>('.wi-card.is-open')].map(card => card.dataset.section))
    // A rebuild (a module registering its settings, a card taking or giving back rows) must
    // not change what the player sees: every group stays open or closed, the stack and each
    // card stay scrolled where they were, and focus stays on its control.
    const view = this.captureView()
    const owned = new Set([...this.extras.values()].flatMap(extra => extra.owns?.() ?? []))
    const shown = this.options.sections
    this.tree = buildTree(all.map(p => p.def as PropertyDef).filter(def => !owned.has(def.id) && !def.hidden && canShowProjectSetting(def.id))).filter(section => !shown || shown.includes(section.id))
    this.sectionFallbackSum.clear()
    for (const s of this.tree) this.sectionFallbackSum.set(s.id, `${formatInt(s.count)} properties`)
    this.lastClockHour = NaN
    this.lastColorBody = ''; this.lastColorAccent = ''
    this.lastVehicleCurrent = ''; this.lastVehiclePending = undefined; this.lastVehicleNote = undefined; this.lastPlayerName = undefined
    const prevSections = new Map(this.sectionCache)
    this.sectionCache.clear()
    this.rows.clear(); this.presetSyncs.length = 0; this.editing = null; this.settle()
    const cards = this.element.querySelector('.wi-cards')!
    const nonExtraCards: HTMLElement[] = []
    let rebuiltNonExtra = false
    let reusedWorldClock: { localClock?: { out: HTMLElement; format: (value: ParamValue) => string }; pauseSwitch?: Switch } | undefined
    for (const section of this.tree) {
      // A card built elsewhere with this id (Settings is PerformancePanel's) takes the
      // registry's sections into its .wi-registry slot instead of a card of their own.
      const extra = this.extras.get(section.id)
      if (extra) {
        if (section.aliases) extra.card.dataset.aliases = section.aliases
        const body = extra.card.querySelector(':scope > .wi-body')
        const slot = extra.card.querySelector('.wi-registry') ?? body
        slot?.querySelector(':scope > .wi-parts')?.remove()
        const parts = document.createElement('div')
        parts.className = 'wi-parts'
        this.fillParts(section, parts)
        slot?.append(parts)
        if (section.id === 'performance') {
          body?.querySelector(':scope > .wi-settings-actions')?.remove()
          body?.insertAdjacentHTML('beforeend', SETTINGS_ACTIONS)
        }
        continue
      }
      const key = sectionStructureKey(section, Boolean(this.options.onSaveWorld))
      const cached = !force ? prevSections.get(section.id) : undefined
      // Keep unchanged cards (such as an open Game card while another module registers
      // settings elsewhere) in place so scroll offsets and running animations never reset (#1688).
      if (cached && cached.key === key && cached.card.parentElement === cards) {
        for (const [id, entry] of cached.rows) this.rows.set(id, entry)
        for (const sync of cached.presetSyncs) this.presetSyncs.push(sync)
        this.sectionCache.set(section.id, cached)
        if (section.id === 'world' && cached.localClock) reusedWorldClock = cached
        nonExtraCards.push(cached.card)
        continue
      }
      rebuiltNonExtra = true
      const beforeRows = new Set(this.rows.keys())
      const beforeSyncs = this.presetSyncs.length
      const card = document.createElement('section'); card.className = 'wi-card wi-glass'; card.dataset.section = section.id
      if (section.aliases) card.dataset.aliases = section.aliases
      const head = document.createElement('button'); head.type = 'button'; head.className = 'wi-head'; head.dataset.wi = 'toggle'; head.setAttribute('aria-expanded', 'false')
      head.innerHTML = CARD_HEAD; head.querySelector('h3')!.textContent = section.title
      const body = document.createElement('div'); body.className = 'wi-body'; body.hidden = true
      if (section.id === 'game') {
        const dots = document.createElement('span'); dots.className = 'wi-colour-dots'; dots.setAttribute('aria-label', 'Vehicle colours')
        dots.innerHTML = '<i data-colour="body"></i><i data-colour="accent"></i>'; head.querySelector('.wi-sum')!.after(dots)
      }
      // The whole world's actions live in its own card, at the top: copy, paste, and (set
      // apart, and asked twice) reset.
      if (section.id === 'world') body.insertAdjacentHTML('beforeend', WORLD_ACTIONS)
      this.fillParts(section, body)
      const foot = document.createElement('div'); foot.className = 'wi-actions wi-foot card-actions'
      if (section.id === 'world' && this.options.onSaveWorld) {
        const saveRow = document.createElement('div'); saveRow.className = 'wi-actions wi-world-save card-actions'
        const save = document.createElement('button'); save.type = 'button'; save.className = 'panel-action'; save.dataset.wi = 'save-world'; save.textContent = 'Save current world'
        // Saving a local copy does not edit the shared world, even for a locked guest.
        // Keep native keyboard activation, but do not send Enter/Space to driving input.
        // Keyup still bubbles so a previously held driving key can be released here.
        save.addEventListener('keydown', event => event.stopPropagation())
        saveRow.append(save)
        body.append(saveRow)
      }
      body.append(foot)
      if (section.id === 'game') {
        const phoneHomeButton = (this.phoneHomeButton ??= makePhoneHomeButton(this.abort.signal))
        body.append(phoneHomeButton)
      }
      card.append(head, this.panelClose(), body)
      const sectionRows = new Map<string, { row: HTMLElement; sync(value: ParamValue): void; def: PropertyDef }>()
      for (const [id, entry] of this.rows) if (!beforeRows.has(id)) sectionRows.set(id, entry)
      const sectionSyncs = this.presetSyncs.slice(beforeSyncs)
      this.sectionCache.set(section.id, { key, card, rows: sectionRows, presetSyncs: sectionSyncs })
      const oldCard = prevSections.get(section.id)?.card
      if (oldCard && oldCard.parentElement === cards) oldCard.replaceWith(card)
      nonExtraCards.push(card)
      this.watchContent(card)
      if (open.has(section.id)) this.toggle(card, true)
    }
    const keep = new Set<Element>([...nonExtraCards, ...[...this.extras.values()].map(extra => extra.card)])
    for (const child of [...cards.children]) if (!keep.has(child)) child.remove()
    // Players, Settings and Chat can already be in the parked rail.
    for (const card of nonExtraCards) {
      if (card.parentElement !== cards) cards.insertBefore(card, this.nextCard(cards, card.dataset.section!))
    }
    // Extra cards are the same elements across rebuilds, so they keep their open state.
    for (const extra of this.extras.values()) { this.place(extra); extra.fill?.() }
    this.indexCards(cards)
    this.clockRow = this.rows.get(sunTimeOfDay.def.id)
    // Under the planet's hour (UTC), the hour where you stand (#651): a line the row always has,
    // so nothing moves when it fills in, in the day length row's note style and the row's format.
    this.lastLocalHour = NaN
    if (reusedWorldClock) {
      this.localClock = reusedWorldClock.localClock
      this.pauseSwitch = reusedWorldClock.pauseSwitch
    } else {
      this.localClock = undefined
      this.pauseSwitch = undefined
      const clockEntry = this.clockRow ? this.rows.get(sunTimeOfDay.def.id) : undefined
      const clockFormat = clockEntry ? this.resets.get(clockEntry.row)?.format : undefined
      if (clockEntry && clockFormat) {
        clockEntry.row.classList.add('wi-clock')
        // The live update leaves a focused slider alone. Refresh it on blur even if time stopped.
        clockEntry.row.querySelector('input[type=range]')?.addEventListener('blur', () => { this.lastClockHour = NaN })
        const note = document.createElement('small'); note.className = 'wi-day-note'
        const name = document.createElement('span'); name.textContent = 'Your local time'
        const out = document.createElement('output'); out.setAttribute('aria-label', 'Your local time')
        note.append(name, out); clockEntry.row.append(note)
        this.localClock = { out, format: clockFormat }
        const pause = createSwitch('Pause time', {
          className: 'wi-pause-time', word: false, checked: this.dayPause.sync(),
          onChange: paused => { this.dayPause.set(paused); pause.set(this.dayPause.sync()) },
        })
        pause.input.setAttribute('aria-label', 'Pause time')
        clockEntry.row.append(pause.element)
        this.pauseSwitch = pause
        const worldCache = this.sectionCache.get('world')
        if (worldCache) {
          worldCache.localClock = this.localClock
          worldCache.pauseSwitch = this.pauseSwitch
        }
      }
    }
    this.restoreView(view, rebuiltNonExtra)
    // Force the lock pass, which also prepares the reset controls before the rail appears.
    this.editable = !canEditWorld(); this.update()
    const query = this.pendingQuery || this.element.querySelector<HTMLInputElement>('.wi-search')?.value || ''
    if (query.trim()) this.search(query)
  }
  /**
   * A card's sections, each a fold (open for a new player only where the spec says so). A
   * section of several groups holds one closed fold per group. Game has its own vehicle and name controls. Each row knows its scope (data-scope) and where it
   * now lives, including the card names it had before, so a search for those still finds it.
   */
  private fillParts(section: SectionNode, body: HTMLElement): void {
    if (section.blurb) { const blurb = document.createElement('p'); blurb.className = 'wi-blurb'; blurb.textContent = section.blurb; body.append(blurb) }
    // The Liquid style's own tuning (the Glass and Clear lens groups) is not a section of its
    // own: it folds into Interface under Style and Tint, and only while Liquid is the style.
    const liquid = section.parts.flatMap(part => part.groups).filter(group => LIQUID_TUNING_GROUPS.includes(group.name)).flatMap(group => group.properties)
    const place = (def: PropertyDef, where: string): HTMLElement => {
      const row = this.row(def); row.dataset.scope = def.scope; row.dataset.where = `${section.title} ${section.aliases ?? ''} ${where}`
      return row
    }
    for (const part of section.parts) {
      const groups = part.groups.filter(group => !LIQUID_TUNING_GROUPS.includes(group.name))
      const container = this.fold(part.title, part.count, part.open)
      if (section.id === 'game') {
        const value = document.createElement('span')
        value.className = 'wi-fold-value'
        value.dataset.group = part.title
        container.querySelector('summary > small')!.replaceWith(value)
        if (part.title === 'Vehicle') container.append(this.vehicleControl)
        if (part.title === 'Player & Audio') container.append(this.nameControl)
      }
      const where = `${part.title} ${part.aliases}`
      const fill = (into: HTMLElement, group: GroupNode) => {
        const handling = this.presetRow(group.name); if (handling) into.append(handling)
        for (const def of group.properties) {
          into.append(place(def, `${where} ${group.name}`))
          if (def.id === 'hud.surfaceCoverage' && liquid.length) into.append(this.liquidFold(liquid))
        }
        const actions = this.options.groupActions?.(group.name); if (actions) into.append(actions)
      }
      if (part.flat || groups.length === 1) for (const group of groups) fill(container, group)
      else {
        // Groups given one shown name (Vehicle looks and Vehicle paint) share a fold.
        const subs = new Map<string, HTMLDetailsElement>()
        for (const group of groups) {
          const title = part.titles[group.name] ?? group.name
          let sub = subs.get(title)
          if (!sub) { sub = this.fold(title, 0, false); sub.classList.add('wi-subgroup'); subs.set(title, sub); container.append(sub) }
          fill(sub, group)
          const small = sub.querySelector(':scope > summary > small')!; small.textContent = String(Number(small.textContent) + group.properties.length)
        }
      }
      body.append(container)
    }
  }
  /** Which groups are open, where the stack and each card are scrolled, and what has focus. */
  private captureView() {
    const groupKey = (fold: Element) => `${fold.closest<HTMLElement>('.wi-card')?.dataset.section ?? ''}/${(fold as HTMLElement).dataset.group ?? ''}`
    const folds = new Map([...this.element.querySelectorAll<HTMLDetailsElement>('.wi-cards details.wi-group[data-group]')].map(fold => [groupKey(fold), fold.open]))
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')
    const bodies = new Map([...this.element.querySelectorAll<HTMLElement>('.wi-cards > .wi-card')].map(card => [card.dataset.section ?? '', card.querySelector<HTMLElement>(':scope > .wi-body')?.scrollTop ?? 0]))
    const active = document.activeElement instanceof HTMLElement && this.element.contains(document.activeElement) ? document.activeElement : null
    const row = active?.closest<HTMLElement>('.wi-row[data-id]'), summary = active?.matches('.wi-group > summary') ? active.parentElement : null
    const focus: { row: string; index: number } | { group: string } | null = row ? { row: row.dataset.id!, index: [...row.querySelectorAll('input, button, select')].indexOf(active!) } : summary ? { group: groupKey(summary) } : null
    return { folds, groupKey, scroll: stack?.scrollTop ?? 0, bodies, focus }
  }
  private restoreView(view: ReturnType<Inspector['captureView']>, refit = false): void {
    for (const fold of this.element.querySelectorAll<HTMLDetailsElement>('.wi-cards details.wi-group[data-group]')) {
      const was = view.folds.get(view.groupKey(fold)); if (was !== undefined && fold.open !== was) fold.open = was
    }
    // Size newly built cards before restoring body scrollTop so desktop .is-sized overflow is active (#1688).
    if (refit) this.fit(null)
    for (const card of this.element.querySelectorAll<HTMLElement>('.wi-cards > .wi-card.is-open')) {
      const body = card.querySelector<HTMLElement>(':scope > .wi-body'), top = view.bodies.get(card.dataset.section ?? '')
      if (body && top && body.scrollTop !== top) body.scrollTop = top
    }
    const stack = this.element.querySelector<HTMLElement>('.wi-cards'); if (stack && view.scroll && stack.scrollTop !== view.scroll) stack.scrollTop = view.scroll
    if (view.focus && !(document.activeElement instanceof HTMLElement && this.element.contains(document.activeElement) && document.activeElement !== document.body)) {
      const focus = view.focus
      const target = 'row' in focus
        ? this.rows.get(focus.row)?.row.querySelectorAll<HTMLElement>('input, button, select')[focus.index]
        : [...this.element.querySelectorAll<HTMLElement>('.wi-group[data-group] > summary')].find(s => view.groupKey(s.parentElement!) === focus.group)
      target?.focus({ preventScroll: true })
    }
  }
  /** A collapsible group: the shared accordion summary (name and count) over its rows. */
  fold(name: string, count: number, open: boolean): HTMLDetailsElement {
    const fold = document.createElement('details'); fold.className = 'wi-group'; fold.dataset.group = name; fold.open = open
    const summary = document.createElement('summary'); summary.innerHTML = '<span></span><small></small>'
    summary.querySelector('span')!.textContent = name; summary.querySelector('small')!.textContent = String(count)
    fold.append(summary)
    return fold
  }
  /**
   * The Liquid style's tuning (frost width, tint strength, the lens and the rest), as one
   * group inside Interface, closed at first (the owner, 22 November 2026: "move the top-level
   * glass section underneath me into an expanding portion of the interface section accessible
   * only when the liquid style is applied"). At Frost or Flat it is not there at all; choosing
   * Liquid brings it back, closed or open as it was.
   */
  private liquidFold(defs: readonly PropertyDef[]): HTMLDetailsElement {
    const fold = this.fold('Liquid glass', defs.length, false)
    fold.classList.add('wi-subgroup', 'wi-liquid-group')
    for (const def of defs) { const row = this.row(def); row.dataset.scope = def.scope; row.dataset.where = 'Settings Rendering Performance Interface Liquid glass me'; fold.append(row) }
    const sync = () => fold.classList.toggle('is-absent', Number(params.get('hud.glass')?.value) !== 0)
    sync(); this.presetSyncs.push(sync)
    return fold
  }
  private indexCards(cards: Element): void {
    // Open what the last visit left open, as each card arrives.
    for (const id of [...this.restoring]) {
      const card = cards.querySelector<HTMLElement>(`:scope > .wi-card[data-section="${CSS.escape(id)}"]`)
      if (card) { this.restoring.splice(this.restoring.indexOf(id), 1); if (!card.classList.contains('is-open')) this.toggle(card, true) }
    }
    // Cards that did not come back are no longer open.
    const present = new Set([...this.element.querySelectorAll<HTMLElement>('.wi-card.is-open')].map(card => card.dataset.section!))
    for (let i = this.openOrder.length - 1; i >= 0; i--) if (!present.has(this.openOrder[i])) this.openOrder.splice(i, 1)
    this.cardRows.length = 0
    const liveCards = this.live.cards
    for (let i = 0; i < liveCards.length; i++) {
      const card = liveCards[i]!
      const id = card.dataset.section!
      let sum = this.cardSumCache.get(card)
      if (!sum) {
        sum = card.getElementsByClassName('wi-sum')[0] as HTMLElement
        if (sum) this.cardSumCache.set(card, sum)
      }
      if (sum) {
        this.cardRows.push({
          id,
          extra: this.extras.get(id),
          sum,
          fallback: this.sectionFallbackSum.get(id) || '0 properties',
        })
      }
    }
  }

  private nextCard(cards: Element, id: string): Element | null {
    const order: readonly string[] = CARD_ORDER, at = order.indexOf(id)
    return at < 0 ? null : [...cards.children].find(el => order.indexOf((el as HTMLElement).dataset.section ?? '') > at) ?? null
  }
  private place(extra: ExtraCard): void {
    const cards = this.element.querySelector('.wi-cards')!
    const next = this.nextCard(cards, extra.id)
    const after = extra.after && !(CARD_ORDER as readonly string[]).includes(extra.id) ? cards.querySelector(`:scope > [data-section="${extra.after}"]`) : null
    const wasConnected = extra.card.parentElement === cards
    if (next) {
      if (extra.card.nextElementSibling !== next || !wasConnected) next.before(extra.card)
    } else if (after) {
      if (after.nextElementSibling !== extra.card || !wasConnected) after.after(extra.card)
    } else if (!wasConnected || cards.lastElementChild !== extra.card) {
      cards.append(extra.card)
    }
    if (!wasConnected) this.watchContent(extra.card)
  }
  /**
   * Add a card built elsewhere, with the same header, summary, easing and targets as the
   * registry's cards. `body` becomes its collapsing body. It survives rebuilds; build rows in
   * it with row() from options.fill, which runs after every rebuild.
   */
  addCard(id: string, title: string, body: HTMLElement, summary: () => string, options: ExtraCardOptions = {}): HTMLElement {
    this.removeCard(id)
    const card = document.createElement('section'); card.className = 'wi-card wi-glass'; card.dataset.section = id
    const head = document.createElement('button'); head.type = 'button'; head.className = 'wi-head'; head.dataset.wi = 'toggle'; head.setAttribute('aria-expanded', 'false')
    head.innerHTML = CARD_HEAD; head.querySelector('h3')!.textContent = title
    body.classList.add('wi-body'); body.hidden = true; body.inert = true
    card.append(head, this.panelClose(), body)
    const extra = { ...options, id, card, summary }
    this.extras.set(id, extra)
    this.place(extra)
    this.extraChanged(extra)
    return card
  }
  removeCard(id: string): void {
    const extra = this.extras.get(id); if (!extra) return
    this.moving.get(extra.card)?.cancel(); this.moving.delete(extra.card)
    this.extras.delete(id); extra.card.remove()
    this.extraChanged(extra)
  }
  private extraChanged(extra: ExtraCard): void {
    // Build comes and goes with editing permission. A standalone card changes
    // the stack and its summaries, but none of the existing settings rows.
    if (!this.dirty && !this.beforeSearch && !extra.owns && !extra.fill && !this.tree.some(section => section.id === extra.id)) {
      this.indexCards(this.element.querySelector('.wi-cards')!)
      this.syncSingle()
      return
    }
    if (!this.shown || this.dirty) this.dirty = true
    else this.build()
  }
  /**
   * The fold that shows a definition group in a card's registry sections: the section itself,
   * or its fold for that group where a section holds several. Null where the card has none.
   * Settings puts the quality level's own rows for a group there (PerformancePanel.fill), so
   * no heading shows twice in one card.
   */
  sectionFold(cardId: string, group: string): HTMLDetailsElement | null {
    if (this.dirty) this.ensureBuilt()
    const part = this.tree.find(section => section.id === cardId)?.parts.find(p => p.groups.some(g => g.name === group))
    const card = this.element.querySelector<HTMLElement>(`.wi-card[data-section="${CSS.escape(cardId)}"]`)
    if (!part || !card) return null
    const fold = [...card.querySelectorAll<HTMLDetailsElement>('details.wi-group:not(.wi-subgroup)')].find(d => d.dataset.group === part.title)
    if (!fold) return null
    const title = part.titles[group] ?? group
    return [...fold.querySelectorAll<HTMLDetailsElement>(':scope > details.wi-subgroup')].find(d => d.dataset.group === title) ?? fold
  }
  /** Rebuild now when open, or mark dirty so a closed inspector defers DOM construction until first open. */
  rebuild(): void {
    if (!this.shown) { this.dirty = true; return }
    this.dirty = false
    this.build()
  }
  /** Whether a card is open in the stack, on screen or not. */
  isCardOpen(id: string): boolean { return this.openOrder.includes(id) }
  /** Spotlight links to live in-world rows without taking a control out of the sidebar. */
  addSearchSettings(results: SpotlightResult[], show: (card: string, query: string) => void): void {
    this.ensureBuilt()
    const indexed = new Set(results.map(item => item.id))
    for (const [id, { def, row }] of this.rows) {
      if (indexed.has(id) || def.hidden || row.hidden || !this.rowActive(row)) continue
      const card = row.closest<HTMLElement>('.wi-card')?.dataset.section
      if (!card) continue
      results.push({
        kind: 'setting', id, label: row.querySelector('.wi-label')?.textContent?.trim() || def.label, detail: def.group,
        keywords: `${id} ${row.dataset.where ?? ''} ${describe(def)}`,
        activate: (query = '') => {
          show(card, query)
          const current = this.rows.get(id)?.row
          if (!current) return
          for (let node = current.parentElement; node && node !== this.element; node = node.parentElement) {
            if (node instanceof HTMLDetailsElement) node.open = true
          }
          this.settingsTarget = id
          current.classList.add('wi-search-target')
          current.scrollIntoView({ block: 'center' })
          // Some touch browsers leave focus on the page when asked to focus a slider.
          current.querySelector<HTMLElement>('input:enabled, select:enabled, button:enabled')?.focus({ preventScroll: true })
          if (!current.contains(document.activeElement)) {
            current.tabIndex = -1
            current.focus({ preventScroll: true })
          }
        },
      })
    }
  }

  /** Open one card (leaving the others as they are), easing as a header click does. */
  revealCard(id: string): void {
    this.ensureBuilt()
    id = RETIRED_CARDS[id] ?? id
    const card = this.element.querySelector<HTMLElement>(`.wi-card[data-section="${id}"]`)
    if (!card || card.classList.contains('is-open') || card.classList.contains('is-search-hidden')) return
    // The panels are still growing into view: land on the card without a second motion.
    if (this.single) { this.showOnly(card); return }
    if (this.options.oneOpen?.()) this.openOnly(card)
    else this.reflow(() => { this.toggle(card, true); this.fit(card, true) })
  }
  /**
   * The Me card's vehicle picker: a segmented control, one segment per vehicle with a drawn
   * glyph and its name, the chosen one filled. A radiogroup: arrow keys move and choose, Home
   * and End jump. Below it the two colours, labelled, and Randomize.
   */
  private vehicleSwitch(): HTMLElement {
    const wrap = document.createElement('div'); wrap.className = 'wi-vehicle'
    const group = document.createElement('div'); group.className = 'wi-vehicle-picker'; group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Vehicle')
    const initialOptions = this.options.vehicles().options
    this.vehiclePickerGroup = group
    this.lastVehicleOptions = initialOptions
    for (const option of initialOptions) {
      const button = vehicleOption(option, false)
      button.tabIndex = -1
      group.append(button)
    }
    const choose = (button: HTMLElement | null) => { if (button?.dataset.segVehicle && !button.matches('[aria-disabled=true]')) this.options.onVehicle(button.dataset.segVehicle) }
    group.addEventListener('click', event => choose((event.target as Element).closest<HTMLElement>('.wi-vehicle-option')), { signal: this.abort.signal })
    group.addEventListener('keydown', event => {
      const buttons = [...group.querySelectorAll<HTMLElement>('.wi-vehicle-option')], at = buttons.indexOf(document.activeElement as HTMLElement)
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
      const to = step ? (at + step + buttons.length) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
      if (to < 0 || at < 0) return
      // The keys belong to the picker here, not to driving.
      event.preventDefault(); event.stopPropagation()
      buttons[to].focus(); choose(buttons[to])
    }, { signal: this.abort.signal })
    const configGroup = document.createElement('div'); configGroup.className = 'wi-config-picker'; configGroup.setAttribute('role', 'radiogroup'); configGroup.setAttribute('aria-label', 'Vehicle configuration'); configGroup.hidden = true
    const chooseConfig = (button: HTMLElement | null) => {
      if (!button?.dataset.segConfig || button.matches('[aria-disabled=true]')) return
      const id = Number(button.dataset.segConfig)
      if (Number.isFinite(id)) this.options.onVehicleConfig?.(id)
    }
    configGroup.addEventListener('click', event => chooseConfig((event.target as Element).closest<HTMLElement>('.wi-config-option')), { signal: this.abort.signal })
    configGroup.addEventListener('keydown', event => {
      const buttons = [...configGroup.querySelectorAll<HTMLElement>('.wi-config-option')], at = buttons.indexOf(document.activeElement as HTMLElement)
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
      const to = step ? (at + step + buttons.length) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1
      if (to < 0 || at < 0) return
      event.preventDefault(); event.stopPropagation()
      buttons[to].focus(); chooseConfig(buttons[to])
    }, { signal: this.abort.signal })
    this.configPicker = configGroup
    const note = document.createElement('p'); note.className = 'wi-vehicle-note'; note.setAttribute('aria-live', 'polite')
    wrap.append(group, configGroup, note)
    if (!this.options.colors || !this.options.onColor) return wrap
    // Each swatch opens the platform's own colour picker; the vehicle repaints while it is dragged.
    const tintControls = createTintControls({
      onColor: (key, value) => this.options.onColor!(key, value),
      onRandomize: this.options.onRandomizeColors ? () => this.options.onRandomizeColors!() : undefined,
      onOpenPalette: this.options.onOpenPalette ? () => this.options.onOpenPalette!() : undefined,
      signal: this.abort.signal,
    })
    this.tintControls = tintControls
    wrap.append(tintControls.element); return wrap
  }
  private vehiclePickerGroup?: HTMLElement
  private lastVehicleOptions?: readonly { id: string; label: string; glyph?: string }[]
  private configPicker?: HTMLElement
  private lastConfigList?: readonly { id: number; name: string; about?: string }[]
  private lastVehicleConfig = -1
  /** Keep the picker's checked, pending and unavailable states in step with the game. */
  private syncVehicles(): void {
    const vehicles = this.options.vehicles()
    const configs = vehicles.configs
    const config = vehicles.config ?? 0
    const optionsChanged = !sameVehicleOptions(vehicles.options, this.lastVehicleOptions)
    const configsChanged = !sameConfigList(configs, this.lastConfigList)
    if (
      !optionsChanged &&
      vehicles.current === this.lastVehicleCurrent &&
      vehicles.pending === this.lastVehiclePending &&
      vehicles.note === this.lastVehicleNote &&
      !configsChanged &&
      config === this.lastVehicleConfig
    ) return
    if (optionsChanged && this.vehiclePickerGroup) {
      this.lastVehicleOptions = vehicles.options
      this.vehiclePickerGroup.replaceChildren()
      for (const option of vehicles.options) {
        const button = vehicleOption(option, false)
        button.tabIndex = -1
        this.vehiclePickerGroup.append(button)
      }
      this.vehicleControl.dataset.search = `vehicle colour color body accent randomize ${vehicles.options.map(o => o.label.toLowerCase()).join(' ')}`
    }
    this.lastVehicleCurrent = vehicles.current
    this.lastVehiclePending = vehicles.pending
    this.lastVehicleNote = vehicles.note
    for (const button of this.live.vehicleOptions) {
      const id = button.dataset.segVehicle!, checked = id === vehicles.current, pending = id === vehicles.pending
      if (button.getAttribute('aria-checked') !== String(checked)) button.setAttribute('aria-checked', String(checked))
      // Roving focus: the checked segment is the one Tab reaches.
      const tab = checked ? 0 : -1
      if (button.tabIndex !== tab) button.tabIndex = tab
      button.classList.toggle('is-pending', pending)
      if (pending) button.setAttribute('aria-busy', 'true'); else if (button.hasAttribute('aria-busy')) button.removeAttribute('aria-busy')
      // The shared tooltip (tooltip.ts) on each vehicle that is not the current one.
      const tip = checked ? undefined : 'Switch to this vehicle'
      if (button.dataset.tip !== tip) { if (tip) button.dataset.tip = tip; else delete button.dataset.tip }
      const blocked = Boolean(vehicles.note) && !checked
      const isDisabled = button.getAttribute('aria-disabled') === 'true'
      if (isDisabled !== blocked) { if (blocked) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled') }
    }
    if (this.configPicker) {
      const show = Boolean(configs && configs.length > 1)
      if (configsChanged) {
        this.lastConfigList = configs
        this.configPicker.replaceChildren()
        if (show && configs) {
          for (const item of configs) {
            const btn = configOption(item, item.id === config)
            btn.tabIndex = item.id === config ? 0 : -1
            this.configPicker.append(btn)
          }
        }
      }
      this.configPicker.hidden = !show
      this.lastVehicleConfig = config
      if (show) {
        for (const button of this.configPicker.querySelectorAll<HTMLElement>('.wi-config-option')) {
          const checked = Number(button.dataset.segConfig) === config
          if (button.getAttribute('aria-checked') !== String(checked)) button.setAttribute('aria-checked', String(checked))
          const tab = checked ? 0 : -1
          if (button.tabIndex !== tab) button.tabIndex = tab
        }
      }
    }
    const note = this.live.vehicleNotes[0], text = vehicles.pending ? 'Switching…' : vehicles.note ?? ''
    if (note.textContent !== text) note.textContent = text
  }
  /**
   * The player's name, edited in place: tap or click to edit, Enter or leaving the field
   * saves, Escape cancels. The dice beside it rolls a new generated name.
   */
  private nameEditor(): HTMLElement {
    const row = document.createElement('div'); row.className = 'wi-person-name wi-pill-field'; row.dataset.search = 'name player name identity rename me'
    const label = document.createElement('label'); label.className = 'wi-name-label wi-pill-label'; label.textContent = 'Name'
    const input = document.createElement('input'); input.className = 'wi-name-input wi-pill-input'; input.type = 'text'; input.maxLength = 24; input.spellcheck = false
    input.setAttribute('autocomplete', 'nickname'); input.enterKeyHint = 'done'; input.id = 'wi-player-name'; label.htmlFor = input.id
    input.value = this.options.playerName?.() ?? ''
    this.nameInput = input
    if (!this.options.onRename) input.readOnly = true
    const save = () => {
      const next = input.value.trim(), current = this.options.playerName?.() ?? ''
      if (next && next !== current) this.options.onRename?.(next)
      input.value = this.options.playerName?.() ?? next
    }
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); input.blur() } }, { signal: this.abort.signal })
    input.addEventListener('blur', save, { signal: this.abort.signal })
    // Saved on this device as it is typed, so closing the page mid-edit keeps it; the room is
    // told only on Enter or blur (a rename per keystroke would hit its rate limit).
    if (this.options.onRename) input.addEventListener('input', () => savePlayerName(input.value, 'typed'), { signal: this.abort.signal })
    input.addEventListener('focus', () => { this.nameBefore = savedPlayerName(); input.select() }, { signal: this.abort.signal })
    row.append(label, input)
    if (this.options.rollName && this.options.onRename) {
      const dice = document.createElement('button'); dice.type = 'button'; dice.className = 'wi-name-roll'; dice.innerHTML = DICE_GLYPH
      dice.setAttribute('aria-label', 'Roll a new name'); dice.dataset.tip = 'Roll a new name'
      dice.addEventListener('click', () => { const name = this.options.rollName!(); this.options.onRename!(name); input.value = this.options.playerName?.() ?? name }, { signal: this.abort.signal })
      row.append(dice)
    }
    return row
  }
  private nameControl!: HTMLElement
  /** The saved name and its source when the name field took focus, for Escape. */
  private nameBefore: ReturnType<typeof savedPlayerName> = null
  private nameInput!: HTMLInputElement
  private vehicleControl!: HTMLElement
  private liveSets?: { cards: HTMLCollectionOf<HTMLElement>; colourDots: HTMLCollectionOf<HTMLElement>; vehicleOptions: HTMLCollectionOf<HTMLElement>; vehicleNotes: HTMLCollectionOf<HTMLElement> }
  /** What update() walks every frame, as live collections the browser keeps current. */
  private get live() {
    return this.liveSets ??= {
      cards: this.element.getElementsByClassName('wi-card') as HTMLCollectionOf<HTMLElement>,
      colourDots: this.element.getElementsByClassName('wi-colour-dots') as HTMLCollectionOf<HTMLElement>,
      vehicleOptions: this.vehicleControl.getElementsByClassName('wi-vehicle-option') as HTMLCollectionOf<HTMLElement>,
      vehicleNotes: this.vehicleControl.getElementsByClassName('wi-vehicle-note') as HTMLCollectionOf<HTMLElement>,
    }
  }
  private tintControls?: TintControls
  /** Opens the existing registered GI slider, rather than creating a second control. */
  private showGI(): void {
    const search = this.element.querySelector<HTMLInputElement>('.wi-search')!; search.value = ''; this.search('')
    const row = this.rows.get('post.gi')?.row
    if (!row) { this.setStatus('GI controls are unavailable in this build.'); return }
    const card = row.closest<HTMLElement>('.wi-card')!
    this.reflow(() => { for (const other of this.element.querySelectorAll<HTMLElement>('.wi-card')) this.toggle(other, other === card) })
    row.closest<HTMLDetailsElement>('details')!.open = true
    this.hideTooltip()
    row.scrollIntoView({ block: 'nearest' })
    const input = row.querySelector<HTMLInputElement>('input')!
    if (!input.disabled) input.focus({ preventScroll: true })
  }
  private giShown?: { row: HTMLElement; message: string; eligible: boolean }
  setGIStatus(message: string, eligible: boolean): void {
    const row = this.rows.get('post.gi')?.row
    if (!row) return
    // Called every frame: nothing to do unless the row was rebuilt or the status changed.
    const shown = this.giShown
    if (shown && shown.row === row && shown.message === message && shown.eligible === eligible) return
    this.giShown = { row, message, eligible }
    let note = row.querySelector<HTMLElement>('.wi-gi-status')
    if (!note) { note = document.createElement('small'); note.className = 'wi-gi-status'; note.id = 'gi-status'; row.append(note) }
    if (note.textContent !== message) note.textContent = message
    const input = row.querySelector<HTMLInputElement>('input')!
    input.disabled = !eligible; input.setAttribute('aria-describedby', 'gi-status')
    const number = row.querySelector<HTMLButtonElement>('.wi-num'); if (number) number.disabled = !eligible
  }
  /** Keep each Handling dropdown showing the preset the current values match. */
  private readonly presetSyncs: (() => void)[] = []
  private openWorld(): Omit<LeftLook, 'look'> {
    return { seed: params.get('world.seed')?.value, nameSeed: params.get('world.nameSeed')?.value }
  }

  /**
   * Called by the Biome row's own buttons and its reset, before they change the look. Not a listener on
   * the setting: opening a saved world writes the same setting, seed first, and would be taken for a choice.
   */
  private rememberLook(def: PropertyDef): void {
    if (def.id === 'terrain.look') this.leftLook = leaveLook({ look: Math.round(Number(params.get(def.id)?.value)), ...this.openWorld() }, this.leftLook)
  }

  /**
   * The Handling dropdown at the top of a vehicle's settings group (shared/presets.ts): choosing
   * a preset sets its settings as the sliders would; the current preset is found by comparing
   * values, and any other mix shows as Custom. Room settings, so the world lock applies.
   */
  private presetRow(group: string): HTMLElement | null {
    const presets = presetsFor(group)
    if (!presets.length) return null
    const row = document.createElement('div'); row.className = 'wi-preset'; row.dataset.group = group
    const label = document.createElement('label'); label.className = 'wi-preset-pick'
    const caption = document.createElement('span'); caption.className = 'wi-label'; caption.textContent = 'Handling'
    const select = document.createElement('select'); select.setAttribute('aria-label', `${group} handling preset`)
    for (const [i, preset] of presets.entries()) { const option = document.createElement('option'); option.value = String(i); option.textContent = preset.name; select.append(option) }
    const custom = document.createElement('option'); custom.value = 'custom'; custom.textContent = 'Custom'; custom.disabled = true; select.append(custom)
    label.append(caption, select)
    const about = document.createElement('p'); about.className = 'wi-blurb wi-preset-about'
    row.append(label, about)
    select.addEventListener('change', () => { const preset = presets[Number(select.value)]; if (preset && canEditWorld()) applyPreset(preset); sync() }, { signal: this.abort.signal })
    const sync = () => {
      const match = matchPreset(presets, id => params.get(id)?.value)
      const value = match ? String(presets.indexOf(match)) : 'custom'
      if (select.value !== value) select.value = value
      const text = match?.description ?? 'Your own mix: the settings below differ from every preset.'
      if (about.textContent !== text) about.textContent = text
    }
    sync(); this.presetSyncs.push(sync)
    return row
  }
  /** A shared switch a guest cannot change shows a lock and "host" beside its true state. */
  private markLocks(): void {
    for (const { row, def } of this.rows.values()) {
      const lock = row.querySelector<HTMLElement>('.wi-lock'); if (!lock) continue
      const locked = def.scope === 'world' && !this.editable
      lock.hidden = !locked; row.classList.toggle('is-locked-row', locked)
    }
  }
  /** One property row: slider, toggle, choice or number, kept in sync with the registry. */
  row(def: PropertyDef, options: { reset?: ResetTarget; choices?: RowChoices; stops?: readonly number[]; formatStop?: (value: number) => string } = {}): HTMLElement {
    const explicitChoices = options.choices
    if (def.id === 'post.gi') def = { ...def, label: 'Global illumination (GI)' }
    if (def.id === 'post.giRadius') def = { ...def, label: 'GI light reach (m)' }
    const row = document.createElement('div'); row.className = 'wi-row'; row.dataset.id = def.id
    if (this.settingsTarget === def.id) row.classList.add('wi-search-target')
    const label = document.createElement('span'); label.className = 'wi-label'
    const output = document.createElement('output')
    const param = params.get(def.id)!, choices = explicitChoices ?? choicesOf(def)
    let sync: (value: ParamValue) => void
    /** The default written as this row writes values, for the reset's label. */
    let format: (value: ParamValue) => string = value => show(value, def)
    /** Where a slider's default sits, 0 to 1, for the notch on its track; null without one. */
    let notch: ((value: ParamValue) => number | null) | null = null
    let track: HTMLInputElement | null = null
    if (def.id === 'hud.glass') {
      // Style: the label at the left and the two named options beside it on the same line
      // (the owner, 22 November 2026). The pressed option's outline is its only mark, and its own
      // name the only text tied to it: no slider, no readout repeating it at the row's end.
      label.textContent = def.label
      const hint = document.createElement('small')
      hint.textContent = liquidQualityHint
      const ticks = document.createElement('div')
      ticks.className = 'glass-stops'
      ticks.setAttribute('role', 'group'); ticks.setAttribute('aria-label', def.label)
      const stops = glassStyles.map(({ label: name, value }) => {
        const button = document.createElement('button')
        button.type = 'button'; button.textContent = name
        button.onclick = () => params.set(def.id, value)
        ticks.append(button)
        return button
      })
      format = value => glassStyleChoice(Number(value)).label
      row.classList.add('glass-material-row', 'glass-style-row')
      row.append(label, ticks, hint)
      sync = value => {
        const active = glassStyleChoice(Number(value)).value
        const eligible = liquidEligible()
        hint.hidden = eligible
        stops.forEach((button, i) => {
          if (glassStyles[i].value === GLASS_LIQUID) button.disabled = !eligible
          button.setAttribute('aria-pressed', String(glassStyles[i].value === active))
        })
      }
    } else if (def.id === 'hud.surfaceCoverage') {
      row.classList.add('glass-material-row', 'tint-row')
      const input = document.createElement('input')
      input.type = 'range'; input.min = '0'; input.max = '100'; input.step = '1'
      input.setAttribute('aria-label', def.label)
      label.textContent = def.label
      input.oninput = () => params.set(def.id, input.valueAsNumber)
      // Its default is the style's own tint (defaults.ts), restored by the row's reset.
      format = value => value + '%'; track = input; notch = value => Number(value) / 100
      row.append(label, input, output)
      sync = value => {
        input.value = String(value); output.textContent = value + '%'
        input.setAttribute('aria-valuetext', output.textContent)
      }
    } else if (def.id === sunDayLength.def.id) {
      // Seconds stored, minutes shown, a log slider and the orbit default: its own control.
      def = { ...def, label: 'Day length', limitsText: '20 s to 3 h on the slider, or stopped · default: the orbit' }
      const day = fillDayLengthRow(row, def.id); sync = () => day()
      format = value => Number(value) < 0 ? 'the orbit' : showDay(Number(value))
      track = row.querySelector<HTMLInputElement>('input[type=range]'); notch = value => dayToPosition(effectiveDayLength(Number(value)))
    } else if (options.stops) {
      label.textContent = def.label
      const input = document.createElement('input')
      input.setAttribute('aria-label', def.label)
      const formatStop = options.formatStop ?? (value => show(value, def))
      const range = bindStepRange(input, output, options.stops, formatStop, value => params.set(def.id, value, 'local'))
      row.append(label, input, output)
      track = input
      sync = value => range.sync(Number(value))
      format = value => formatStop(Number(value))
      notch = value => range.fraction(Number(value))
    } else if (choices) {
      label.textContent = choices.name
      const seg = document.createElement('div'); seg.className = 'wi-seg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', choices.name)
      const svgNS = 'http://www.w3.org/2000/svg'
      let hasGlyph = false
      for (const option of choices.options) {
        const button = document.createElement('button'); button.type = 'button'; button.dataset.value = String(option.value)
        if (option.glyph) {
          hasGlyph = true
          const icon = document.createElementNS(svgNS, 'svg'); icon.setAttribute('viewBox', '0 0 20 20'); icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('focusable', 'false')
          const path = document.createElementNS(svgNS, 'path'); path.setAttribute('d', option.glyph); icon.append(path)
          const text = document.createElement('span'); text.textContent = option.label
          if (option.description) {
            const detail = document.createElement('small')
            detail.textContent = option.description
            text.append(detail)
          }
          button.append(icon, text)
        } else {
          button.textContent = option.label
        }
        button.addEventListener('click', () => { this.rememberLook(def); params.set(def.id, option.value, 'local') }); seg.append(button)
        if (choices.offered) button.hidden = !choices.offered(option.value, Math.round(Number(param.value)), leftLookOf(this.leftLook, this.openWorld()))
      }
      if (hasGlyph) seg.classList.add('has-icons')
      format = value => {
        const selected = choices.selected?.(Number(value)) ?? Math.round(Number(value))
        return choices.options.find(option => option.value === selected)?.label ?? show(value, def)
      }
      row.classList.add('is-choice'); row.append(label, seg)
      sync = value => {
        const selected = choices.selected?.(Number(value)) ?? Math.round(Number(value))
        for (const button of seg.querySelectorAll<HTMLElement>('button')) {
          const on = Number(button.dataset.value) === selected
          button.classList.toggle('is-on', on)
          button.setAttribute('aria-pressed', String(on))
          if (choices.offered) button.hidden = !choices.offered(Number(button.dataset.value), selected, leftLookOf(this.leftLook, this.openWorld()))
        }
      }
    } else if (typeof def.default === 'boolean') {
      const inverted = INVERTED_SWITCH_IDS.has(def.id)
      label.textContent = def.label
      // The standard switch (switch.ts): role switch, aria-checked, Space and Enter toggle.
      const box = document.createElement('input'); box.setAttribute('aria-label', def.label)
      const set = bindSwitch(box, { signal: this.abort.signal })
      box.addEventListener('change', () => params.set(def.id, inverted ? !box.checked : box.checked, 'local'))
      // A single native label owns the entire row. A live reset sits above it as a sibling.
      const hit = document.createElement('label'); hit.className = 'wi-hit'
      const lock = document.createElement('span'); lock.className = 'wi-lock'; lock.textContent = 'host'; lock.hidden = true
      const word = document.createElement('span'); word.className = 's3-switch-word'
      const state = document.createElement('span'); state.className = 'wi-switch-state'; state.append(word, lock)
      hit.append(label, box, state)
      row.classList.add('is-switch'); row.append(hit)
      format = value => switchDisplayState(def.id, Boolean(value)).word
      sync = value => {
        const display = switchDisplayState(def.id, Boolean(value))
        set(display.checked)
        word.textContent = display.word
        row.classList.toggle('is-checked', display.checked)
      }
    } else {
      label.textContent = def.label
      // A display mapping (ParamDef.display) puts the slider, number and typing in display
      // units; what is stored and sent is converted back.
      const view = shownDef(def), toShown = (value: ParamValue) => shownValue(def, Number(value))
      const ranged = view.min !== undefined && view.max !== undefined
      const input = document.createElement('input'); input.type = ranged ? 'range' : 'number'; input.setAttribute('aria-label', def.label)
      if (ranged) { input.min = String(Math.min(view.min!, view.max!)); input.max = String(Math.max(view.min!, view.max!)) }
      input.step = String(view.step ?? 'any')
      if (heavyLeft(def.id)) input.dir = 'rtl'
      // The number beside the slider is a button: press it and it becomes a field to type into.
      const number = document.createElement('button'); number.type = 'button'; number.className = 'wi-num'
      // The day clock's row is synced every frame while the panels are open: keep its text node
      // and write the label only when it changes (liveText.ts says why).
      const display = (text: string) => { setLiveText(number, text); const label = `${def.label}: ${text}, edit`; if (number.getAttribute('aria-label') !== label) number.setAttribute('aria-label', label) }
      const percent = this.options.percent?.(def) ?? false
      const shown = (value: ParamValue) => def.id === worldAtmosphere.def.id ? formatAtmosphere(Number(value))
        : percent ? `${formatInt(Number(value) * 100)}%` : show(toShown(value), view)
      number.addEventListener('click', () => this.edit(def, number))
      number.addEventListener('keydown', event => { if (event.key === 'F2') { event.preventDefault(); this.edit(def, number) } })
      // A property marked deferred (the terrain rebuilds) applies when the slider is let go.
      input.addEventListener(def.deferred ? 'change' : 'input', () => params.set(def.id, storedValue(def, Number(input.value)), 'local'))
      if (def.deferred) input.addEventListener('input', () => display(shown(storedValue(def, Number(input.value)))))
      // Master volume carries the shared mute just left of its slider, wherever the row is shown
      // (the lobby's Settings and Search, the Sound card in a world; #747). The slider keeps its value.
      if (def.id === MASTER_VOLUME_ID) {
        const mute = document.createElement('button'); mute.className = 'wi-row-mute'
        bindMuteButton(mute, this.abort.signal, 'wi-row-mute-icon')
        row.classList.add('has-mute')
        row.append(label, mute, input, number)
      } else row.append(label, input, number)
      format = shown
      if (ranged) { track = input; notch = value => fraction(def, value) }
      sync = value => {
        if (heavyLeft(def.id) || document.activeElement !== input) input.value = String(toShown(value))
        const text = shown(value)
        if (def.id === worldAtmosphere.def.id && input.getAttribute('aria-valuetext') !== text) input.setAttribute('aria-valuetext', text)
        display(text)
      }
      if (percent) number.dataset.percent = ''
    }
    if (heavyLeft(def.id)) {
      const presets = worldPresets(def.id)
      row.append(presets.element)
      const syncSlider = sync
      sync = value => { syncSlider(value); presets.sync(value) }
    }
    // Back to default: one control for every row (resetControl.ts), in a slot the row always
    // keeps, so a value changing never moves anything. Its target is the true default
    // (defaults.ts) unless the builder knows better (a quality level's own value).
    // A value that is not a preference (the world's name) keeps the slot but never resets.
    const target: ResetTarget = NOT_RESET[def.id] ? { value: () => undefined } : options.reset ?? { value: () => defaultOf(def) }
    const name = choicesOf(def)?.name || label.textContent || def.label
    const run = () => {
      // Resetting is editing: a shared setting needs the same permission as its slider.
      if (def.scope === 'world' && !canEditWorld()) return
      this.rememberLook(def)
      if (target.apply) target.apply()
      else { const value = target.value(); if (value !== undefined) params.set(def.id, value, 'local') }
      this.queueResets()
    }
    const control = resetButton(run, 'wi-reset-row')
    if (NOT_RESET[def.id]) control.element.dataset.noReset = NOT_RESET[def.id]
    row.classList.add('has-reset'); row.append(control.element)
    this.resets.set(row, { def, target, control, name, format, notch, track, run, seen: false })
    this.queueResets()
    sync(param.value)
    row.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') this.detail(def, explicitChoices) })
    const showDetail = (event: Event) => {
      // The separate Pause time control shares the clock row for layout. Opening the clock
      // tooltip here can change what is under a finger before its native click arrives.
      if (event.target instanceof Element && event.target.closest('.wi-pause-time')) {
        if (!this.tooltip.hidden) this.hideTooltip()
        return
      }
      this.detail(def, explicitChoices)
    }
    row.addEventListener('focusin', showDetail)
    row.addEventListener('pointerdown', event => { if (event.pointerType === 'touch') showDetail(event) })
    row.addEventListener('pointerleave', () => { this.tooltipTimer = setTimeout(() => this.hideTooltip(), 160) })
    row.addEventListener('focusout', event => { if (!row.contains(event.relatedTarget as Node)) this.hideTooltip() })
    for (const control of row.querySelectorAll('input, button')) control.setAttribute('aria-describedby', 'setting-tooltip')
    this.rows.set(def.id, { row, sync, def })
    return row
  }
  /** Swap a row's number for a text field, preselected. Enter or leaving commits changed text; Escape cancels. */
  private edit(def: PropertyDef, number: HTMLButtonElement): void {
    if (number.disabled || number.hidden) return
    this.editing?.finish(true, false)
    const field = document.createElement('input'); field.type = 'text'; field.inputMode = 'decimal'; field.enterKeyHint = 'done'
    field.className = 'wi-num-edit'; field.autocomplete = 'off'; field.spellcheck = false
    field.setAttribute('aria-label', def.label); field.setAttribute('aria-describedby', 'setting-tooltip')
    const percent = number.dataset.percent !== undefined
    const value = Number(params.get(def.id)?.value)
    const before = String(percent ? Math.round(value * 100) : shownValue(def, value))
    field.value = before
    let done = false, flash: ReturnType<typeof setTimeout> | undefined
    const clearFlash = () => {
      if (flash !== undefined) { clearTimeout(flash); this.activeTimers.delete(flash); flash = undefined }
    }
    const mark = (element: HTMLElement) => {
      element.classList.remove('is-invalid'); void element.offsetWidth; element.classList.add('is-invalid')
      clearFlash()
      flash = setTimeout(() => {
        if (flash !== undefined) { this.activeTimers.delete(flash); flash = undefined }
        element.classList.remove('is-invalid')
      }, 700)
      this.activeTimers.add(flash)
    }
    const finish = (commit: boolean, refocus: boolean) => {
      if (done) return
      // Text nobody changed is not an edit: the value may sit off the step grid, and committing it would
      // move it, for the whole room when the setting is shared (#971).
      if (commit && field.value !== before) {
        // A percentage field holds the number without its sign; parseEdit reads "60%" as 0.6.
        const typed = percent && !/%\s*$/.test(field.value) ? `${field.value.trim()}%` : field.value
        const typedValue = parseEdit(typed, shownDef(def)), value = typedValue === null ? null : storedValue(def, typedValue)
        // Nothing readable: put the old number back. Pressing Enter keeps the field open to try again.
        if ((value === null || !Number.isFinite(value)) && refocus) { field.value = before; field.select(); mark(field); return }
        if (value === null || !Number.isFinite(value)) mark(number)
        else params.set(def.id, value, 'local')
      }
      done = true; if (this.editing?.field === field) this.editing = null
      number.hidden = false; if (refocus) number.focus({ preventScroll: true })
      field.remove()
    }
    field.addEventListener('blur', () => finish(true, false))
    this.editing = { field, finish }
    number.hidden = true; number.after(field)
    field.focus({ preventScroll: true }); field.select()
  }
  private resetQueued = false
  private fullResetRefresh = false
  /** Refresh every reset once, after the current change settles and before the next paint. */
  private queueResets(id?: string): void {
    // Building rows or changing world defaults can also move controls and their slider notches.
    // One such request in a batch wins even if a client setting queued the microtask first.
    if (!id || params.get(id)?.def.scope !== 'client') this.fullResetRefresh = true
    if (this.resetQueued) return
    this.resetQueued = true
    queueMicrotask(() => {
      const incremental = !this.fullResetRefresh
      this.resetQueued = this.fullResetRefresh = false
      this.refreshResets(incremental)
    })
  }
  /**
   * Bring every reset up to date: each row's control and default notch, then each group's
   * and card's count. Builders that change a row's default target (the quality level) call it.
   */
  refreshResets(incremental = false): void {
    // A synchronous build already covers any structural work queued by its row builders.
    if (!incremental) this.fullResetRefresh = false
    let recount = !incremental
    for (const [row, entry] of this.resets) {
      // Entry builds the rail while detached. Prepare its own rows here, before the first
      // Auto step. Search Mira can also borrow a row and attach it elsewhere in the page.
      if (!row.isConnected && !this.element.contains(row)) {
        if (entry.seen) { this.resets.delete(row); recount = true }
        continue
      }
      const value = params.get(entry.def.id)?.value ?? entry.def.default, target = entry.target.value()
      const changed = differs(value, target)
      // Auto can change terrain radius without changing a single reset (#1826). Check live
      // targets (including overrides) but leave unchanged labels, notches and groups alone.
      const counted = this.resettable(row, entry, changed)
      if (entry.counted !== counted) recount = true
      entry.counted = counted
      if (incremental && entry.seen && entry.lastTarget === target && entry.control.changed === changed) continue
      entry.seen = true
      entry.lastTarget = target
      entry.control.set({ changed, defaultText: target === undefined ? '' : entry.format(target), name: entry.name })
      row.classList.toggle('is-changed', changed)
      if (entry.track && entry.notch) {
        const at = target === undefined ? null : entry.notch(target)
        if (at === null) entry.track.style.removeProperty('--wi-default'); else entry.track.style.setProperty('--wi-default', String(at))
        entry.track.classList.toggle('has-default', at !== null)
      }
    }
    if (recount) this.refreshGroupResets()
  }
  /** A row that is currently active: editable scope aside, not inside an absent or hidden fold. */
  private rowActive(row: HTMLElement): boolean {
    // Set aside: inside a fold that is not there now (Liquid glass at another style). A card's
    // own body counts as present even while the card is closed.
    for (let el = row.parentElement; el && !el.classList.contains('wi-card'); el = el.parentElement)
      if (el.classList.contains('is-absent') || (el.hidden && !el.classList.contains('wi-body'))) return false
    return true
  }
  /** A row whose reset would act now: changed, editable by this player, and not set aside. */
  private resettable(row: HTMLElement, entry: RowReset, changed = entry.control.changed): boolean {
    if (!changed || (entry.def.scope === 'world' && !canEditWorld())) return false
    return this.rowActive(row)
  }
  private scopeMeta(scopeEl: HTMLElement): { key: string; title: string } {
    const card = scopeEl.closest<HTMLElement>('.wi-card') ?? scopeEl
    const cardId = card.dataset.section || 'settings'
    if (scopeEl.matches('.wi-card')) {
      const title = scopeEl.querySelector<HTMLElement>(':scope > .wi-head h3')?.textContent?.trim() || cardId
      return { key: cardId, title }
    }
    const names: string[] = []
    for (let el: HTMLElement | null = scopeEl; el && el !== card; el = el.parentElement) {
      if (el.tagName === 'DETAILS') {
        const name = el.dataset.group || el.querySelector(':scope > summary > span')?.textContent?.trim()
        if (name) names.unshift(name)
      }
    }
    return { key: [cardId, ...names].join('/'), title: names.at(-1) || 'Settings' }
  }
  private scopeDefs(scopeEl: HTMLElement, activeOnly: boolean): PropertyDef[] {
    const seen = new Set<string>(), defs: PropertyDef[] = []
    for (const row of scopeEl.querySelectorAll<HTMLElement>('.wi-row[data-id]')) {
      const entry = this.resets.get(row)
      if (!entry || !row.isConnected) continue
      if (activeOnly && !this.rowActive(row)) continue
      if (seen.has(entry.def.id)) continue
      seen.add(entry.def.id)
      defs.push(entry.def)
    }
    return defs
  }
  private flashButton(button: HTMLButtonElement, kind: 'done' | 'warning', restoreHtml: string): void {
    const prev = this.buttonTimers.get(button)
    if (prev !== undefined) { clearTimeout(prev); this.activeTimers.delete(prev) }
    button.classList.remove('is-done', 'is-warning')
    button.classList.add(kind === 'done' ? 'is-done' : 'is-warning')
    button.innerHTML = kind === 'done' ? jsonGlyph(CHECK_PATH) : restoreHtml
    const timer = setTimeout(() => {
      this.activeTimers.delete(timer)
      this.buttonTimers.delete(button)
      button.classList.remove('is-done', 'is-warning')
      button.innerHTML = restoreHtml
    }, kind === 'done' ? 1400 : 1600)
    this.buttonTimers.set(button, timer)
    this.activeTimers.add(timer)
  }
  private syncJsonLabels(group: HTMLElement, title: string): void {
    const copyBtn = group.querySelector<HTMLButtonElement>('[data-wi-json="copy"]')
    const applyBtn = group.querySelector<HTMLButtonElement>('[data-wi-json="apply"]')
    if (copyBtn) copyBtn.setAttribute('aria-label', `Copy ${title} settings as JSON`)
    if (applyBtn) applyBtn.setAttribute('aria-label', `Apply JSON from clipboard to ${title}`)
  }
  private jsonActions(scopeEl: HTMLElement): HTMLElement {
    const signal = this.abort.signal
    const group = document.createElement('div')
    group.className = 'wi-json-actions'
    group.setAttribute('role', 'group')
    group.setAttribute('aria-label', 'Settings JSON')
    const copyHtml = jsonGlyph(COPY_PATH), applyHtml = jsonGlyph(APPLY_PATH)
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'; copyBtn.className = 'panel-action wi-json-btn'; copyBtn.dataset.wiJson = 'copy'
    copyBtn.innerHTML = copyHtml; copyBtn.dataset.tip = 'Copy settings as JSON'
    const applyBtn = document.createElement('button')
    applyBtn.type = 'button'; applyBtn.className = 'panel-action wi-json-btn'; applyBtn.dataset.wiJson = 'apply'
    applyBtn.innerHTML = applyHtml; applyBtn.dataset.tip = 'Apply JSON from clipboard'
    for (const btn of [copyBtn, applyBtn]) {
      btn.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }, { signal })
    }
    copyBtn.addEventListener('click', async event => {
      event.stopPropagation()
      const meta = this.scopeMeta(scopeEl), defs = this.scopeDefs(scopeEl, true)
      const json = JSON.stringify(exportDefs(meta.key, defs, id => params.get(id)?.value), null, 2)
      if (await this.copy(json, meta.title)) this.flashButton(copyBtn, 'done', copyHtml)
    }, { signal })
    applyBtn.addEventListener('click', async event => {
      event.stopPropagation()
      const meta = this.scopeMeta(scopeEl), defs = this.scopeDefs(scopeEl, false)
      let text: string
      try {
        if (!navigator.clipboard?.readText) throw new Error('Clipboard unavailable')
        text = await navigator.clipboard.readText()
      } catch {
        this.openSheet(`Apply JSON to ${meta.title}`, meta.key, defs, '', meta.title)
        return
      }
      if (!text.trim()) {
        this.say('Clipboard is empty.')
        this.flashButton(applyBtn, 'warning', applyHtml)
        return
      }
      const res = this.applyScoped(text, defs, defs.some(d => d.scope === 'client'), meta.title)
      this.flashButton(applyBtn, res.ok ? 'done' : 'warning', applyHtml)
    }, { signal })
    group.append(copyBtn, applyBtn)
    this.syncJsonLabels(group, this.scopeMeta(scopeEl).title)
    return group
  }
  /**
   * "N · M changed" on the header and "Reset M changes" at the foot of every fold holding two
   * or more rows (its subgroups' rows included), and "Reset all N" in every card whose rows are
   * not all in one fold. Found from where the rows are,
   * so cards and groups can be renamed, merged or moved without touching this.
   */
  private refreshGroupResets(): void {
    const folds = new Map<HTMLElement, HTMLElement[]>(), cards = new Map<HTMLElement, HTMLElement[]>()
    for (const row of this.resets.keys()) {
      if (!this.element.contains(row)) continue
      // Every fold a row sits in counts it, so a section of subgroups sums its subgroups' rows.
      const card = row.closest<HTMLElement>('.wi-card')
      for (let el = row.parentElement; el && el !== card && el !== this.element; el = el.parentElement)
        if (el.tagName === 'DETAILS' && card?.dataset.section !== 'game') folds.set(el, [...folds.get(el) ?? [], row])
      if (card) cards.set(card, [...cards.get(card) ?? [], row])
    }
    const changedIn = (rows: HTMLElement[]) => rows.filter(row => this.resettable(row, this.resets.get(row)!))
    const runAll = (rows: () => HTMLElement[]) => () => { for (const row of rows()) this.resets.get(row)!.run(); this.refreshResets() }
    for (const [fold, rows] of folds) {
      if (rows.length < 2) continue
      let item = this.groupResets.get(fold)
      if (!item) {
        const reset = resetAllButton({ label: n => `Reset ${formatInt(n)} ${n === 1 ? 'change' : 'changes'}`, confirm: n => `Confirm: reset ${formatInt(n)}`, tip: 'Puts the settings in this group back to their defaults', run: runAll(() => changedIn([...this.resets.keys()].filter(row => row.isConnected && fold.contains(row)))), className: 'wi-group-reset-button' })
        const json = this.jsonActions(fold)
        const foot = document.createElement('div'); foot.className = 'wi-group-reset'; foot.append(json, reset.element)
        item = { reset, json, foot }
        this.groupResets.set(fold, item)
      }
      const { reset, json, foot } = item
      if (foot) {
        if (json.parentElement !== foot || foot.firstElementChild !== json) foot.prepend(json)
        if (reset.element.parentElement !== foot || foot.lastElementChild !== reset.element) foot.append(reset.element)
        if (foot.parentElement !== fold || fold.lastElementChild !== foot) fold.append(foot)
      }
      this.syncJsonLabels(json, this.scopeMeta(fold).title)
      const n = changedIn(rows).length
      reset.count(n)
      const count = fold.querySelector<HTMLElement>(':scope > summary > small')
      if (count) { count.dataset.rows ??= count.textContent ?? ''; const text = n ? `${count.dataset.rows} · ${formatInt(n)} changed` : count.dataset.rows; if (count.textContent !== text) count.textContent = text }
    }
    for (const [card, rows] of cards) {
      // All in one fold (outermost in the card): that fold's own reset already covers them.
      const outer = (row: HTMLElement) => { let found: Element | null = null; for (let el = row.parentElement; el && el !== card; el = el.parentElement) if (el.tagName === 'DETAILS') found = el; return found }
      const first = outer(rows[0]), oneFold = !!first && rows.every(row => outer(row) === first)
      // A card with its own whole-card reset (data-resets-card) does not get a second one.
      if (rows.length < 2 || oneFold || card.querySelector('[data-resets-card]')) continue
      let item = this.groupResets.get(card)
      if (!item) {
        const reset = resetAllButton({ label: n => `Reset all ${formatInt(n)}`, confirm: n => `Confirm: reset ${formatInt(n)} ${n === 1 ? 'setting' : 'settings'}`, tip: 'Puts this card’s settings back to their defaults. The planet’s seed and biome, names, colours, saved worlds and the quality level are not settings and stay as they are', run: runAll(() => changedIn([...this.resets.keys()].filter(row => row.isConnected && row.closest('.wi-card') === card))), className: 'wi-card-reset-button' })
        item = { reset, json: this.jsonActions(card) }
        this.groupResets.set(card, item)
      }
      const { reset, json } = item
      // The card's own foot (Copy JSON, Apply JSON, Save) where it has one; otherwise a foot of its own.
      const body = card.querySelector<HTMLElement>(':scope > .wi-body')!
      let foot = body.querySelector<HTMLElement>(':scope > .wi-foot')
      if (!foot) { foot = document.createElement('div'); foot.className = 'wi-actions wi-foot card-actions'; body.append(foot) }
      if (json.parentElement !== foot || foot.firstElementChild !== json) foot.prepend(json)
      if (reset.element.parentElement !== foot || foot.lastElementChild !== reset.element) foot.append(reset.element)
      this.syncJsonLabels(json, this.scopeMeta(card).title)
      reset.count(changedIn(rows).length)
    }
  }
  hideTooltip(): void {
    clearTimeout(this.tooltipTimer); this.tooltip.hidden = true; this.selected = ''
    for (const { row } of this.rows.values()) row.classList.remove('is-selected')
  }
  /** A contextual tooltip beside the control, or above it when the viewport is narrow. */
  private detail(def: PropertyDef, explicitChoices?: RowChoices): void {
    clearTimeout(this.tooltipTimer)
    if (this.selected === def.id && !this.tooltip.hidden) return
    this.selected = def.id
    for (const { row } of this.rows.values()) row.classList.toggle('is-selected', row.dataset.id === def.id)
    const rowEntry = this.rows.get(def.id)
    const activeDefault = (rowEntry ? this.resets.get(rowEntry.row)?.target.value() : undefined) ?? defaultOf(def)
    const pane = this.tooltip, value = params.get(def.id)?.value ?? def.default, at = fraction(def, value), home = fraction(def, activeDefault)
    const choices = explicitChoices ?? choicesOf(def)
    pane.replaceChildren()
    const head = document.createElement('div'); head.className = 'wi-detail-head'
    const name = document.createElement('strong'); name.textContent = choices?.name ?? def.label
    const scope = document.createElement('span'); scope.className = `wi-chip${def.scope === 'world' ? ' is-shared' : ''}`; scope.textContent = def.scope === 'world' ? 'shared with the room' : 'yours only'
    const id = document.createElement('code'); id.textContent = def.id
    head.append(name, scope, id); pane.append(head)
    const text = describe(def)
    if (text) { const p = document.createElement('p'); p.textContent = text; pane.append(p) }
    if (at !== null) {
      const bar = document.createElement('div'); bar.className = 'wi-guard'; bar.innerHTML = '<i></i><u></u><b></b>'
      bar.querySelector<HTMLElement>('i')!.style.width = `${at * 100}%`; bar.querySelector<HTMLElement>('b')!.style.left = `${at * 100}%`
      if (home !== null) bar.querySelector<HTMLElement>('u')!.style.left = `${home * 100}%`
      pane.append(bar)
    }
    const small = document.createElement('small')
    const defaultChoice = explicitChoices?.options.find(option => option.value === activeDefault)
    const limitsDef = typeof activeDefault === typeof def.default && !def.limitsText ? { ...def, default: activeDefault } : def
    small.textContent = defaultChoice ? `Default: ${defaultChoice.label} · ${def.scope === 'world' ? 'shared with everyone in the room' : 'yours only'}` : limits(limitsDef)
    pane.append(small)
    pane.hidden = false
    const row = this.rows.get(def.id)!.row.getBoundingClientRect()
    const width = Math.min(280, innerWidth - 24)
    pane.style.width = `${width}px`
    const height = pane.getBoundingClientRect().height
    const fitsLeft = row.left > width + 24
    pane.style.left = `${fitsLeft ? row.left - width - 16 : Math.max(12, Math.min(innerWidth - width - 12, row.left))}px`
    pane.style.top = `${Math.max(12, Math.min(innerHeight - height - 12, fitsLeft ? row.top : row.top - height - 12))}px`
  }
  private toggle(card: HTMLElement, open = !card.classList.contains('is-open')): void {
    const id = card.dataset.section!, at = this.openOrder.indexOf(id)
    // Build needs the height of the palette. Search handles its own temporary set of open cards.
    if (open && id === 'build' && !this.beforeSearch) {
      const settings = this.element.querySelector<HTMLElement>('.wi-card.is-open[data-section="performance"]')
      if (settings) this.toggle(settings, false)
    }
    if (open && at < 0) this.openOrder.push(id)
    if (!open && at >= 0) this.openOrder.splice(at, 1)
    if (!open) { card.style.removeProperty('min-height'); card.style.removeProperty('flex'); card.classList.remove('is-sized') }
    // A tooltip never outlives its row: closing the card that holds it (by hand or to make
    // room for another) takes the tooltip with it.
    if (!open && this.selected && card.querySelector(`.wi-row[data-id="${CSS.escape(this.selected)}"]`)) this.hideTooltip()
    const body = card.querySelector<HTMLElement>('.wi-body')!
    const toggleButton = card.querySelector(':scope > .wi-head [data-wi="toggle"]') ?? card.querySelector(':scope > .wi-head')!
    card.classList.toggle('is-open', open); body.hidden = !open; body.inert = !open; toggleButton.setAttribute('aria-expanded', String(open))
    if (open && this.shown) this.extras.get(id)?.onOpen?.()
    if (open !== (at >= 0)) this.remember()
    this.syncSingle()
  }
  /** A tap on a card's header. */
  private tap(card: HTMLElement): void {
    if (this.single) { if (card.classList.contains('is-open')) this.backToList(card); else this.openPanel(card); return }
    if (!card.classList.contains('is-open') && this.options.oneOpen?.()) { this.openOnly(card); return }
    this.reflow(() => { this.toggle(card); if (card.classList.contains('is-open')) this.fit(card, true) })
  }
  /**
   * Phones: open this card and close the rest in one motion. The tapped header stays under the
   * finger while cards above it fold away (the stack's scroll takes up their height where it
   * can), then eases to where the whole card shows, or to the top of the stack when the card is
   * taller than the stack. The scroll runs beside the cards' own easing, one write per frame,
   * and stops the moment the player touches or scrolls the stack.
   */
  private openOnly(card: HTMLElement): void {
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')!
    this.glideStop?.()
    // The card's own top, not its header's: an open header sticks, and reports where it is stuck.
    const start = card.getBoundingClientRect().top, scrolled = stack.scrollTop
    let height = 0
    this.reflow(() => {
      for (const other of this.element.querySelectorAll<HTMLElement>('.wi-card.is-open')) if (other !== card) this.toggle(other, false)
      this.toggle(card, true)
      height = card.getBoundingClientRect().height
    }, PHONE_MOTION)
    // Closing the others shortened the stack for a moment and the browser clamped its scroll;
    // the cards now start from their old heights, so the old scroll fits again.
    stack.scrollTop = scrolled
    const view = stack.getBoundingClientRect()
    // Where the header should come to rest: where it is if the card then fits below it, else
    // as high as needed for the whole card to show, and never above the top of the stack.
    const end = Math.max(view.top, Math.min(start, view.bottom - height))
    const hold = (y: number) => { const drift = card.getBoundingClientRect().top - y; if (Math.abs(drift) >= 0.5) stack.scrollTop += drift }
    const motion = this.moving.get(card)
    if (!motion) { hold(end); return }
    const stop = new AbortController(); let frame = 0
    this.glideStop = () => { stop.abort(); cancelAnimationFrame(frame); this.glideStop = undefined }
    for (const type of ['wheel', 'touchstart', 'keydown'] as const) stack.addEventListener(type, () => this.glideStop?.(), { signal: stop.signal, passive: true })
    const duration = Number(PHONE_MOTION.duration)
    const step = () => {
      const t = Math.min(1, (Number(motion.currentTime) || 0) / duration)
      hold(start + (end - start) * easeOut(t))
      if (t < 1 && motion.playState === 'running') frame = requestAnimationFrame(step)
      else { hold(end); this.glideStop?.() }
    }
    frame = requestAnimationFrame(step)
  }
  /** The X an open panel shows on a phone (hidden elsewhere by phone-panels.css). */
  private panelClose(): HTMLButtonElement {
    const close = document.createElement('button'); close.type = 'button'; close.className = 'wi-card-close card-close'
    close.setAttribute('aria-label', 'Close controls'); close.dataset.tip = 'Close controls'; close.innerHTML = CARD_CLOSE
    close.addEventListener('click', () => this.options.closePanels?.(), { signal: this.abort.signal })
    return close
  }
  /** Single-panel mode is on: one card at a time, alone on screen. Not while searching, which opens every card with a match. */
  private get single(): boolean { return !!(this.options.singlePanel?.() ?? this.options.phonePanels?.()) && !this.element.classList.contains('is-searching') }
  /** Collapse extra open cards when shrinking into single-panel mode, and sync `.is-single`. */
  private reconcileSingle(): void {
    if (this.single && this.openOrder.length > 1) {
      const keep = this.openOrder.at(-1)
      for (const card of this.element.querySelectorAll<HTMLElement>('.wi-cards > .wi-card.is-open')) {
        if (card.dataset.section !== keep) this.toggle(card, false)
      }
    }
    this.syncSingle()
  }
  /** The one-panel state is a class on the stack: CSS hides everything but the open card. */
  private syncSingle(): void {
    if (this.syncing) return
    const on = this.single && !!this.element.querySelector('.wi-cards > .wi-card.is-open')
    if (this.element.classList.contains('is-single') !== on) this.element.classList.toggle('is-single', on)
  }
  /** Close every card at once, no motion (phones, before the list shows again). */
  collapseAll(): void {
    this.glideStop?.(); this.settle(); this.panelMotion?.()
    for (const card of this.element.querySelectorAll<HTMLElement>('.wi-cards > .wi-card.is-open')) this.toggle(card, false)
  }
  /** Where the list was scrolled before a panel opened, so going back lands there. */
  private listScroll = 0
  /** Cancels the running phone panel motion, leaving its end state. */
  private panelMotion?: () => void
  private get reduced(): boolean { return matchMedia('(prefers-reduced-motion: reduce)').matches }
  /** Open this card as the only thing on screen, with no motion. */
  private showOnly(card: HTMLElement): void {
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')!
    if (!this.element.classList.contains('is-single')) this.listScroll = stack.scrollTop
    for (const other of this.element.querySelectorAll<HTMLElement>('.wi-cards > .wi-card.is-open')) if (other !== card) this.toggle(other, false)
    this.toggle(card, true); stack.scrollTop = 0
  }
  /**
   * List to one panel. The tapped header lifts from its place in the list to the top while the
   * card opens below it (a clip on the card, not its height, so nothing is laid out per frame);
   * the rest of the list drifts away, above up and below down, as fading copies of the headers.
   */
  private openPanel(card: HTMLElement): void {
    this.panelMotion?.(); this.glideStop?.(); this.settle()
    // Settings keeps the surrounding headers in place. Do not animate duplicate copies.
    const animate = this.open && !this.element.hidden && !this.reduced && card.dataset.section !== 'performance'
    const from = card.getBoundingClientRect()
    const ghosts = animate ? this.ghostList(card, from) : null
    this.showOnly(card)
    if (!animate) return
    const to = card.getBoundingClientRect(), r = getComputedStyle(card).borderTopLeftRadius
    const motions: Animation[] = []
    const timing: KeyframeAnimationOptions = { duration: PHONE_PANEL_MS.open, easing: 'cubic-bezier(.2,.8,.2,1)' }
    motions.push(card.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, clipPath: `inset(0 ${Math.max(0, to.width - from.width)}px ${Math.max(0, to.height - from.height)}px 0 round ${r})` },
      { transform: 'none', clipPath: `inset(0 0 0 0 round ${r})` },
    ], timing))
    const body = card.querySelector<HTMLElement>(':scope > .wi-body')
    if (body) motions.push(body.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: PHONE_PANEL_MS.open - 90, delay: 90, easing: 'ease-out', fill: 'backwards' }))
    if (ghosts) motions.push(...ghosts.motions)
    this.track(motions, () => ghosts?.layer.remove())
  }
  /**
   * One panel back to the list, in two short beats: the card folds up to its header where it
   * is, then the header settles into its place in the list while the others drift back in.
   */
  private backToList(card: HTMLElement): void {
    this.panelMotion?.(); this.glideStop?.(); this.settle()
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')!
    const land = () => { this.toggle(card, false); stack.scrollTop = this.listScroll; this.syncSingle() }
    if (!this.open || this.element.hidden || this.reduced || card.dataset.section === 'performance') { land(); return }
    const fold = Math.round(PHONE_PANEL_MS.back * 0.45), settle = PHONE_PANEL_MS.back - fold
    const head = card.querySelector<HTMLElement>(':scope > .wi-head')!, r = getComputedStyle(card).borderTopLeftRadius
    // The open card is often far taller than the screen (the stack scrolls): fold from the
    // stack's visible bottom edge, not the card's, or the fold runs off screen unseen.
    const box = card.getBoundingClientRect(), headBottom = head.getBoundingClientRect().bottom - box.top
    const below = Math.max(0, box.bottom - stack.getBoundingClientRect().bottom)
    const first = card.animate([{ clipPath: `inset(0 0 ${below}px 0 round ${r})` }, { clipPath: `inset(0 0 ${Math.max(below, box.height - headBottom)}px 0 round ${r})` }], { duration: fold, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'forwards' })
    // A scripted clip starts without a layout change or CSS transition event.
    // Let an owned surface sample the very first fold on its next draw.
    if (card.dataset.glassSurface === 'shader') card.dispatchEvent(new Event('glassgeometrychange', { bubbles: true }))
    let second: Animation[] = []
    let done = false
    const finish = () => { if (done) return; done = true; first.cancel(); for (const m of second) m.cancel(); if (card.classList.contains('is-open')) land(); this.panelMotion = undefined }
    this.panelMotion = finish
    first.onfinish = () => {
      if (done) return
      const top = box.top
      first.cancel(); land()
      const now = card.getBoundingClientRect()
      second = [card.animate([{ transform: `translateY(${top - now.top}px)` }, { transform: 'none' }], { duration: settle, easing: 'cubic-bezier(.2,.8,.2,1)' })]
      const rest = [...this.element.querySelectorAll<HTMLElement>('.rail-command, .rail-foot, .wi-cards > :not([hidden]):not(.is-search-hidden)')].filter(el => el !== card)
      for (const el of rest) {
        const above = el.getBoundingClientRect().top < now.top
        second.push(el.animate([{ opacity: 0, transform: `translateY(${above ? -12 : 12}px)` }, { opacity: 1, transform: 'none' }], { duration: Math.min(settle, PHONE_PANEL_MS.ghost), easing: 'ease-out' }))
      }
      void Promise.all(second.map(m => m.finished.catch(() => undefined))).then(() => { if (this.panelMotion === finish) this.panelMotion = undefined; done = true })
    }
  }
  /**
   * Fading copies of what leaves when a panel opens: the other cards' headers and the rail
   * above and below them, placed where they were and drifting apart. Headers only, never a
   * card's body: a copied form control could take part in the real one's group.
   */
  private ghostList(card: HTMLElement, from: DOMRect): { layer: HTMLElement; motions: Animation[] } {
    const host = this.element.getBoundingClientRect()
    const layer = document.createElement('div'); layer.className = 'wi-ghosts'; layer.setAttribute('aria-hidden', 'true'); layer.inert = true
    const motions: Animation[] = []
    const leaving = [...this.element.querySelectorAll<HTMLElement>('.rail-command, .rail-foot, .wi-cards > :not([hidden]):not(.is-search-hidden)')].filter(el => el !== card)
    for (const el of leaving) {
      const box = el.getBoundingClientRect()
      if (!box.height || box.bottom < host.top || box.top > host.bottom) continue
      const ghost = el.cloneNode(false) as HTMLElement
      ghost.removeAttribute('data-section'); ghost.classList.remove('wi-card', 'is-open'); ghost.classList.add('wi-ghost')
      const head = el.matches('.wi-card') ? el.querySelector(':scope > .wi-head') : null
      if (head) ghost.append(head.cloneNode(true))
      else if (!el.matches('.wi-card')) for (const child of el.children) if (!child.matches('input, textarea, select')) ghost.append(child.cloneNode(true))
      Object.assign(ghost.style, { position: 'absolute', margin: '0', left: `${box.left - host.left}px`, top: `${box.top - host.top}px`, width: `${box.width}px`, height: `${box.height}px` })
      layer.append(ghost)
      const above = box.top < from.top
      // Gone quickly, out of the opening panel's way: its glass is translucent, and headers
      // still showing through it read as clutter (seen in the strips, 19 November 2026).
      motions.push(ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${above ? -12 : 12}px)` }], { duration: PHONE_PANEL_MS.ghostOut, easing: 'cubic-bezier(.2,.6,.4,1)', fill: 'forwards' }))
    }
    this.element.append(layer)
    return { layer, motions }
  }
  /** Keep a phone panel motion cancellable; `after` runs once when it ends either way. */
  private track(motions: Animation[], after: () => void): void {
    let done = false
    const finish = () => { if (done) return; done = true; for (const m of motions) m.cancel(); after(); if (this.panelMotion === finish) this.panelMotion = undefined }
    this.panelMotion = finish
    void Promise.all(motions.map(m => m.finished.catch(() => undefined))).then(finish)
  }
  /** The list arrives a beat behind the stack itself: a short stagger, capped. The glass's own sheen is the only light. */
  private arrive(): void {
    const items = [...this.element.querySelectorAll<HTMLElement>('.rail-command, .wi-cards > :not([hidden]):not(.is-search-hidden), .rail-foot, .panels-close')].filter(el => el.getClientRects().length)
    items.slice(0, PHONE_PANEL_MS.staggerCap + 2).forEach((el, i) => {
      el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: PHONE_PANEL_MS.show - 60, delay: Math.min(i, PHONE_PANEL_MS.staggerCap) * PHONE_PANEL_MS.stagger, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' })
    })
  }
  /**
   * Open or close cards, easing every card's height from where it was to where it lands
   * (FLIP on height). The browser runs the animation; no script runs per frame. A closing
   * body stays drawn, inert and clipped, until its card has shrunk to the header.
   */
  private reflow(change: () => void, timing = CARD_MOTION): void {
    const cards = [...this.element.querySelectorAll<HTMLElement>('.wi-card')]
    const from = cards.map(card => card.getBoundingClientRect().height)
    this.settle(); change()
    const to = cards.map(card => card.getBoundingClientRect().height)
    // Asked fresh each toggle: a cached MediaQueryList can lag behind a changed preference in WebKit.
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !this.open || cards.every((card, i) => Math.abs(from[i] - to[i]) < 0.5)) return
    cards.forEach((card, i) => {
      // Every visible card is pinned along its own path, changed or not, so the stack's total
      // holds steady and no flexible card is squeezed while its neighbours move.
      if (!from[i] || !to[i]) return
      const body = card.querySelector<HTMLElement>('.wi-body')!
      body.hidden = false; card.classList.add('is-moving')
      const frame = (height: number): Keyframe => ({ flexGrow: 0, flexShrink: 0, flexBasis: `${height}px`, minHeight: '0px' })
      const motion = card.animate([frame(from[i]), frame(to[i])], timing)
      motion.onfinish = () => { if (this.moving.get(card) === motion) this.land(card) }
      this.moving.set(card, motion)
    })
  }
  /** Refit an open card after its internal layout or active tab changes. */
  refitCard(id: string): void {
    const card = this.element.querySelector<HTMLElement>(`.wi-card[data-section="${CSS.escape(id)}"]`)
    if (card?.classList.contains('is-open')) this.queueFit(card)
  }
  private queueFit(keep: HTMLElement | null): void {
    if (this.fitQueued || this.abort.signal.aborted) return
    this.fitQueued = true
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0
      this.fitQueued = false
      if (this.abort.signal.aborted) return
      if (this.moving.size) { this.queueFit(keep); return }
      this.reflow(() => this.fit(keep))
    })
  }
  /**
   * A card the player is using, which is never the one closed (also: one holding an unsent draft,
   * hasDraft): typing in it (a text field, the
   * chat field, a number being edited) or holding the pointer down in it (dragging a slider).
   * Focus merely left inside a card (a clicked fold, the chat log) does not count: it kept
   * cards open for good, which let four stay open at laptop height (22 November 2026).
   */
  private busy(card: HTMLElement): boolean {
    const active = document.activeElement
    const typing = active instanceof HTMLElement && card.contains(active) && (active.isContentEditable || active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color'].includes(active.type))
    return card === this.pressed || typing || !!this.editing && card.contains(this.editing.field) || hasDraft(card)
  }
  /**
   * Close the cards open longest until the open ones fit (cardFit.ts cardsToClose), then share
   * the stack's height between them (shareHeights): a lone card with more content than room
   * fills the sidebar, a short one keeps its own height, two share. `keep` is the card just
   * opened, or the one whose content grew; `reveal` scrolls it into view when the motion
   * lands. Not while searching, which opens every card with a match, nor while hidden, when
   * nothing can be measured.
   */
  private fit(keep: HTMLElement | null, reveal = false): void {
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')!
    // With one card open at a time the stack simply scrolls: nothing to close or hold. Closing
    // here also closed the card a player had open whenever the panel came back on a phone.
    if (this.options.oneOpen?.()) return
    if (!this.shown || this.element.classList.contains('is-searching') || !stack.clientHeight) return
    const cards = [...stack.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.hidden && !el.classList.contains('is-search-hidden') && el.getClientRects().length > 0)
    const visibleGrows = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-card-grow]')].filter(el => el.getClientRects().length > 0)
    // A growing region (the chat log) keeps its distance from its end through the measuring
    // below, which briefly gives it its default height and lets the browser clamp its scroll.
    const grows = [...stack.querySelectorAll<HTMLElement>('.wi-card.is-open [data-card-grow]')].filter(el => el.getClientRects().length > 0).map(el => ({ el, fromEnd: el.scrollHeight - el.scrollTop - el.clientHeight }))
    // A list that scrolls inside its card (Build's) loses its place while it is measured at full height.
    const lists = [...stack.querySelectorAll<HTMLElement>('.wi-card.is-open [data-card-scroll]')].map(el => ({ el, top: el.scrollTop }))
    // Open card bodies and the stack lose their scroll position when .is-sized comes off for measurement (#1688).
    const bodies = [...stack.querySelectorAll<HTMLElement>('.wi-card.is-open > .wi-body')].map(el => ({ el, top: el.scrollTop }))
    const stackTop = stack.scrollTop
    // Measure every card at its own height: last fit's sizes come off first.
    for (const card of cards) if (card.classList.contains('is-sized')) { card.style.removeProperty('flex'); card.classList.remove('is-sized') }
    const measured = new Map<HTMLElement, FitCard>()
    for (const card of cards) {
      const height = card.getBoundingClientRect().height
      if (!card.classList.contains('wi-card')) { measured.set(card, { id: card.dataset.section ?? '', open: false, closed: height, natural: height, closable: false }); continue }
      const head = card.querySelector<HTMLElement>(':scope > .wi-head'), body = card.querySelector<HTMLElement>(':scope > .wi-body')!
      const frame = card.offsetHeight - card.clientHeight, closed = (head?.offsetHeight ?? 44) + frame
      const open = card.classList.contains('is-open')
      // All of the content. A growing region (the chat log) counts what it actually holds, not
      // the box it is drawn in: a chat with one line is a short card, one with a long history
      // wants every line.
      let natural = open ? height - body.clientHeight + body.scrollHeight : closed
      if (open) for (const grow of visibleGrows(body)) natural += Math.max(GROW_MIN_PX, contentHeight(grow)) - grow.clientHeight
      measured.set(card, { id: card.dataset.section!, open, closed, natural, closable: !this.busy(card) })
    }
    const style = getComputedStyle(stack)
    const gap = parseFloat(style.rowGap) || 0
    // The shadow gutter is outside the space available to cards.
    const available = stack.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0)
    const order = this.openOrder.filter(id => cards.some(card => card.dataset.section === id))
    // The card opened last is never the one closed, on this fit or any later one (a refit after a
    // resize or a content change passes no card): otherwise a card that may not close (a chat
    // draft) left the newest card as the only one a refit could close.
    const close = new Set(cardsToClose([...measured.values()], order, available, gap, keep?.dataset.section ?? order.at(-1) ?? null))
    for (const [card, fit] of measured) if (close.has(fit.id)) { this.toggle(card, false); fit.open = false }
    const heights = shareHeights([...measured.values()], available, gap)
    for (const [card, fit] of measured) {
      const height = fit.open ? heights.get(fit.id) : undefined
      if (height === undefined) continue
      card.style.removeProperty('min-height')
      // Held at its share. A card that wants no more than its share keeps its own height,
      // unless it has a growing region, which then shows all its lines.
      if (height < fit.natural - 0.5 || visibleGrows(card).length > 0) { card.style.flex = `0 0 ${height}px`; card.classList.add('is-sized') }
    }
    for (const { el, fromEnd } of grows) el.scrollTop = el.scrollHeight - el.clientHeight - fromEnd
    for (const { el, top } of lists) if (el.scrollTop !== top) el.scrollTop = top
    for (const { el, top } of bodies) if (el.scrollTop !== top) el.scrollTop = top
    if (!reveal && stack.scrollTop !== stackTop) stack.scrollTop = stackTop
    // Only a card the player has just opened is scrolled to; a fold opening inside a card
    // leaves the stack where the player put it.
    if (reveal && keep?.classList.contains('is-open') && keep.isConnected) this.revealAfterMotion(keep)
  }
  /**
   * Once the cards have landed, bring the opened card into view: all of it when it fits,
   * otherwise its header at the top of the stack.
   */
  private revealAfterMotion(card: HTMLElement): void {
    if (this.abort.signal.aborted) return
    const stack = this.element.querySelector<HTMLElement>('.wi-cards')!
    // The player scrolling or touching the stack meanwhile wins: no yank back afterwards.
    let moved = false
    const stop = new AbortController(), mark = () => { moved = true }
    const cancelReveal = () => stop.abort()
    this.abort.signal.addEventListener('abort', cancelReveal, { once: true, signal: stop.signal })
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) stack.addEventListener(type, mark, { signal: stop.signal, passive: true })
    let before = stack.scrollTop
    if (this.revealFrame) cancelAnimationFrame(this.revealFrame)
    this.revealFrame = requestAnimationFrame(() => {
      this.revealFrame = 0
      if (this.abort.signal.aborted) { stop.abort(); return }
      before = stack.scrollTop
      void Promise.all([...this.moving.values()].map(motion => motion.finished.catch(() => undefined))).then(() => {
        stop.abort()
        if (this.abort.signal.aborted) return
        // Any other scroll is the player's, except the browser clamping it as cards above close.
        const delta = stack.scrollTop - before, clamped = delta < 0 && stack.scrollTop >= stack.scrollHeight - stack.clientHeight - 1
        if (moved || Math.abs(delta) > 2 && !clamped) return
        if (!card.isConnected || !card.classList.contains('is-open')) return
        const fits = card.getBoundingClientRect().height <= stack.clientHeight
        const target = fits ? card : card.querySelector<HTMLElement>(':scope > .wi-head') ?? card
        const box = target.getBoundingClientRect(), view = stack.getBoundingClientRect()
        if (box.top < view.top) stack.scrollTop -= view.top - box.top
        else if (fits && box.bottom > view.bottom) stack.scrollTop += box.bottom - view.bottom
        else if (!fits && box.top > view.top) stack.scrollTop += box.top - view.top
      })
    })
  }
  /** Stop every card animation now and leave each card in its resting state. */
  private settle(): void {
    for (const [card, motion] of this.moving) { motion.cancel(); this.land(card) }
  }
  private land(card: HTMLElement): void {
    this.moving.delete(card); card.classList.remove('is-moving')
    card.querySelector<HTMLElement>('.wi-body')!.hidden = !card.classList.contains('is-open')
  }
  /** Run the filter before focusing a result, even if another keystroke is queued. */
  filterSettings(query: string): void {
    const input = this.element.querySelector<HTMLInputElement>('.wi-search')!
    if (this.searchFrame) { cancelAnimationFrame(this.searchFrame); this.searchFrame = 0 }
    this.lastWords = ''
    this.settingsFilter = input.value = query.trim()
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.blur()
  }
  clearSearch(): void {
    const search = this.element.querySelector<HTMLInputElement>('.wi-search')
    if (search) {
      if (search.value) {
        search.value = ''
        search.dispatchEvent(new Event('input', { bubbles: true }))
      }
      search.blur()
    }
    this.pendingQuery = ''
    if (this.searchFrame) { cancelAnimationFrame(this.searchFrame); this.searchFrame = 0 }
    this.search('')
  }
  private activateSearchAction(action: SearchAction): void {
    if (action.disabled?.()) return
    const query = this.pendingQuery.trim()
    this.clearSearch()
    action.activate(query)
  }
  private renderSearchActions(query: string): number {
    this.actionBindings?.abort()
    const source = this.options.searchActions
    const actions = query && source ? rankedActions(typeof source === 'function' ? source() : source, query) : []
    this.matchedSearchActions = actions
    if (!actions.length) {
      this.searchActionsEl.hidden = true
      this.searchActionsEl.replaceChildren()
      return 0
    }
    if (!this.searchActionsEl.parentElement) {
      this.element.querySelector('.world-finder, .wi-cards')?.before(this.searchActionsEl)
    }
    const bindings = this.actionBindings = new AbortController()
    const buttons = actions.map(action => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'wi-search-action'
      button.dataset.searchAction = action.id
      const label = document.createElement('span')
      label.className = 'wi-search-action-label'
      bindSearchState(action, button, label, bindings.signal)
      button.append(label)
      if (action.detail) {
        const detail = document.createElement('small')
        detail.className = 'wi-search-action-detail'
        detail.textContent = action.detail
        button.append(detail)
      }
      button.addEventListener('click', () => this.activateSearchAction(action))
      return button
    })
    this.searchActionsEl.replaceChildren(...buttons)
    this.searchActionsEl.hidden = false
    return actions.length
  }
  private search(query: string): void {
    const words = (this.settingsFilter ? searchText(query) : query.trim().toLowerCase()).split(/\s+/).filter(Boolean)
    const key = words.join(' ')
    const active = words.length > 0
    if (key === this.lastWords && this.element.classList.contains('is-searching') === active) return
    this.lastWords = key
    const actionHits = this.renderSearchActions(active && !this.settingsFilter ? query.trim() : '')
    const settingsCommand = !!this.settingsFilter && settingsTerms.some(term => term.startsWith(key))
    // Toggle a dedicated class instead of `[hidden]` because WebKit invalidates `:has(... [hidden])` across the shell (~30 ms per row).
    const hide = (el: HTMLElement, hidden: boolean) => { if (el.classList.contains('is-search-hidden') !== hidden) el.classList.toggle('is-search-hidden', hidden) }
    const haystack = (el: HTMLElement, make: () => string) => { let text = this.hay.get(el); if (text === undefined) { text = make().toLowerCase(); this.hay.set(el, text) } return text }
    const brief = !this.settingsFilter && key.length > 0 && key.length < 3
    const matches = (text: string) => brief ? text === key : words.every(word => text.includes(word))
    // A search opens whatever holds a match. Remember how things were, and put them back after.
    const cards = [...this.element.querySelectorAll<HTMLElement>('.wi-card')], folds = [...this.element.querySelectorAll<HTMLDetailsElement>('details.wi-group')]
    if (active && !this.beforeSearch) this.beforeSearch = { cards: cards.map(card => card.classList.contains('is-open')), folds: folds.map(fold => fold.open) }
    this.element.classList.toggle('is-searching', active)
    this.element.querySelector<HTMLInputElement>('.wi-search')?.classList.toggle('is-active', active)
    let found = 0
    this.syncing = true
    try {
      for (const card of cards) {
        const heading = haystack(card, () => `${card.querySelector('h3')?.textContent ?? ''} ${card.dataset.aliases ?? ''}`)
        const headingHit = active && (matches(heading) || (settingsCommand &&
          (card.dataset.section === 'performance' || this.element.classList.contains('lobby-settings'))))
        let cardHits = headingHit ? 1 : 0
        for (const control of card.querySelectorAll<HTMLElement>('[data-search]')) {
          if (control.closest('.wi-group.is-absent')) { hide(control, active); continue }
          // Phone Home already has a command. Avoid an identical second button below.
          const duplicate = control === this.phoneHomeButton && this.matchedSearchActions.some(a => a.id === 'phone-home')
          const hit = !duplicate && (headingHit || matches(haystack(control, () => `${control.dataset.search} ${control.textContent}`)))
          hide(control, words.length > 0 && !hit)
          if (hit && !control.hidden) cardHits++
        }
        // Lobby rows may sit directly in a card. Count each row once, then reveal all
        // enclosing groups, including nested ones such as Sound > Audio.
        for (const row of card.querySelectorAll<HTMLElement>('.wi-row[data-id]')) {
          if (active && row.closest('.wi-group.is-absent')) continue
          const def = this.rows.get(row.dataset.id!)?.def
          if (!def) continue
          const hit = headingHit || (brief ? def.label.toLowerCase() === key : matches(haystack(row, () =>
            `${def.label} ${row.querySelector('.wi-label')?.textContent ?? ''} ${def.group} ${def.lobbyGroup ?? ''} ${def.id} ${row.dataset.where ?? ''} ${describe(def)} ${settingWords(def.id)}`)))
          hide(row, active && !hit)
          if (hit && !row.hidden) cardHits++
        }
        for (const fold of card.querySelectorAll<HTMLElement>('.wi-group:not(.is-absent)')) {
          const hit = active && !!fold.querySelector(':is(.wi-row[data-id], [data-search]):not(.is-search-hidden, [hidden], .is-absent *)')
          hide(fold, active && !hit)
          if (fold instanceof HTMLDetailsElement && active && fold.open !== hit) fold.open = hit
        }
        hide(card, words.length > 0 && cardHits === 0)
        if (words.length && card.classList.contains('is-open') !== cardHits > 0) this.toggle(card, cardHits > 0)
      }
      if (!words.length && this.beforeSearch) {
        const before = this.beforeSearch; this.beforeSearch = undefined
        cards.forEach((card, i) => { const open = before.cards[i] ?? false; if (card.classList.contains('is-open') !== open) this.toggle(card, open) })
        folds.forEach((fold, i) => { const open = before.folds[i] ?? false; if (fold.open !== open) fold.open = open })
      }
      if (words.length) {
        for (const { row } of this.rows.values()) if (!row.classList.contains('is-search-hidden') && !row.hidden && !row.closest('.wi-group.is-absent')) found++
        for (const control of this.element.querySelectorAll<HTMLElement>('.wi-card:not([hidden]):not(.is-search-hidden) [data-search]:not([hidden]):not(.is-search-hidden)')) {
          if (!control.closest('.wi-group.is-absent')) found++
        }
      }
    } finally { this.syncing = false }
    this.say(words.length
      ? (found > 0 ? `${found} ${found === 1 ? 'setting' : 'settings'} found`
        : actionHits > 0 ? `${actionHits} ${actionHits === 1 ? 'action' : 'actions'} found`
          : '0 settings found')
      : '')
    this.syncSingle()
  }
  /** Feedback stays visible while the inspector suppresses transient game toasts. */
  setStatus(message: string): void { this.element.querySelector('.wi-status')!.textContent = message }
  private say(text: string): void { this.setStatus(text) }
  private async click(event: Event): Promise<void> {
    const target = event.target as Element, vehicle = target.closest<HTMLElement>('[data-vehicle]')
    if (vehicle) { this.options.onVehicle(vehicle.dataset.vehicle!); return }
    const button = target.closest<HTMLElement>('[data-wi]'); if (!button) return
    const card = button.closest<HTMLElement>('.wi-card'), section = card ? this.tree.find(s => s.id === card.dataset.section) : undefined
    const valueOf = (id: string) => params.get(id)?.value
    switch (button.dataset.wi) {
      case 'toggle': if (card) this.tap(card); break
      case 'show-gi': this.showGI(); break
      case 'save-world': this.options.onSaveWorld?.(); break
      case 'copy-world':
        if (await this.copy(JSON.stringify(exportWorld(params.all().map(p => p.def as PropertyDef), valueOf), null, 2), 'This world')) {
          this.flashButton(button as HTMLButtonElement, 'done', jsonGlyph(COPY_PATH))
        }
        break
      case 'copy-section':
        if (section && await this.copy(JSON.stringify(exportSection(section, valueOf), null, 2), section.title)) {
          this.flashButton(button as HTMLButtonElement, 'done', jsonGlyph(COPY_PATH))
        }
        break
      case 'paste-world': await this.sheet('Paste a world', null); break
      case 'paste-section': if (section) await this.sheet(`Paste into ${section.title}`, section.id); break
      case 'apply': this.apply(this.element.querySelector<HTMLTextAreaElement>('.wi-sheet textarea')!.value); break
      case 'close': this.element.querySelector<HTMLElement>('.wi-sheet')!.hidden = true; this.pasteDefs = null; this.pasteTitle = undefined; break
      case 'reset': {
        // Two presses: the first asks, the second (within four seconds) does it.
        if (!canEditWorld()) { this.say('The host has locked this world.'); break }
        // The label is the button's text span when it has a glyph beside it.
        const label = button.querySelector('span') ?? button
        if (!this.armed) { label.textContent = 'Confirm'; button.classList.add('is-warning'); this.armed = setTimeout(() => { this.armed = undefined; label.textContent = 'Reset'; button.classList.remove('is-warning') }, 4000); break }
        clearTimeout(this.armed); this.armed = undefined; label.textContent = 'Reset'; button.classList.remove('is-warning')
        this.say(resetWorld() ? 'World reset to its defaults.' : resetRefusal()); break
      }
    }
  }
  private async copy(json: string, what: string): Promise<boolean> {
    try { await navigator.clipboard.writeText(json); this.say(`${what} copied as JSON.`); return true }
    catch {
      // No clipboard access: show it, selected, to copy by hand.
      const sheet = this.element.querySelector<HTMLElement>('.wi-sheet')!, area = sheet.querySelector('textarea')!
      this.pasteTarget = null; this.pasteDefs = null; this.pasteTitle = undefined
      sheet.querySelector('strong')!.textContent = `${what} as JSON`; area.value = json; sheet.hidden = false; sheet.classList.add('is-copy'); area.focus(); area.select()
      return false
    }
  }
  private openSheet(title: string, sectionId: string | null, defs: PropertyDef[] | null, prefill = '', scopeTitle?: string): void {
    const sheet = this.element.querySelector<HTMLElement>('.wi-sheet')!, area = sheet.querySelector('textarea')!
    this.pasteTarget = sectionId; this.pasteDefs = defs; this.pasteTitle = scopeTitle
    sheet.querySelector('strong')!.textContent = title; sheet.classList.remove('is-copy'); area.value = prefill
    sheet.hidden = false; area.focus()
  }
  private async sheet(title: string, sectionId: string | null): Promise<void> {
    let prefill = ''
    // Fill it from the clipboard when the browser allows; otherwise the player pastes by hand.
    try { const text = await navigator.clipboard.readText(); if (text.trim().startsWith('{')) prefill = text } catch { /* Paste by hand. */ }
    this.openSheet(title, sectionId, null, prefill)
  }
  private applyScoped(text: string, defs: readonly PropertyDef[], personal: boolean, targetTitle?: string): { ok: boolean; line: string } {
    const result = parseWorld(text, defs, { personal })
    if (!result.ok) {
      const line = targetTitle && result.why === 'Nothing in that JSON can be pasted here.' ? `Nothing in the clipboard matches ${targetTitle}.` : result.why
      this.say(line); return { ok: false, line }
    }
    const world = result.entries.filter(entry => params.get(entry.id)?.def.scope === 'world')
    if (world.length && !canEditWorld()) {
      const line = targetTitle ? 'The host has locked this world, so nothing was applied.' : 'The host has locked this world, so nothing was pasted.'
      this.say(line); return { ok: false, line }
    }
    // Apply a pasted tint after the style has set its default.
    const { 'hud.surfaceCoverage': tint, ...values } = Object.fromEntries(result.entries.map(entry => [entry.id, entry.value]))
    params.applySnapshot(values, 'local')
    if (tint !== undefined) params.set('hud.surfaceCoverage', tint, 'local')
    this.refreshResets()
    const line = pasteSummary(result); this.say(line); return { ok: true, line }
  }
  /** Check pasted JSON and apply what is allowed. Returns the line shown to the player. */
  apply(text: string): string {
    const defs = this.pasteDefs ?? params.all().map(p => p.def as PropertyDef)
    const personal = this.pasteDefs ? defs.some(def => def.scope === 'client') : !!this.tree.find(s => s.id === this.pasteTarget)?.tree.some(g => g.properties.some(def => def.scope === 'client'))
    const res = this.applyScoped(text, defs, personal, this.pasteDefs ? this.pasteTitle : undefined)
    if (res.ok) {
      this.element.querySelector<HTMLElement>('.wi-sheet')!.hidden = true
      this.pasteDefs = null; this.pasteTitle = undefined
    }
    return res.line
  }
  dispose(): void {
    if (this.searchFrame) { cancelAnimationFrame(this.searchFrame); this.searchFrame = 0 }
    if (this.fitFrame) { cancelAnimationFrame(this.fitFrame); this.fitFrame = 0 }
    if (this.revealFrame) { cancelAnimationFrame(this.revealFrame); this.revealFrame = 0 }
    this.fitQueued = false
    this.sectionCache?.clear()
    this.contentWatch?.disconnect()
    this.actionBindings?.abort()
    this.panelMotion?.(); this.glideStop?.(); this.scan?.cancel(); this.visibilityMotion?.cancel(); this.settle(); this.unsubscribe(); this.abort.abort()
    clearTimeout(this.armed); clearTimeout(this.tooltipTimer)
    for (const timer of this.activeTimers) clearTimeout(timer); this.activeTimers.clear()
    this.tooltip.remove(); this.element.remove(); this.placeholder.remove(); this.flagged?.classList.remove('has-inspector')
  }
}
