import type { VehicleKind } from '../vehicles'
import { isVehicleAvailable, isVehicleSelectable } from '../vehicles/available'
import { sanitizeInGameConfig } from '../vehicles/configs'
import { SIGNATURE_TINTS, type TintPair } from '../vehicles/tints'
import { cleanSkin, DEFAULT_SKIN, DEFAULT_TRIM } from '../../shared/protocol'

export interface VehicleChoice {
  vehicleKind: VehicleKind
  bodyColor: string
  accentColor: string
  /** The shared trim colour (issue 529), only when chosen: absent is gloss black (DEFAULT_TRIM). */
  trimColor?: string
  /** One skin tone for the player across all vehicle choices. */
  skinColor?: string
  /** Player-customised colours for signature vehicles (SIGNATURE_TINTS), keyed by vehicle kind. */
  vehicleTints?: Record<string, TintPair>
  /** Last chosen configuration per vehicle kind (only non-zero entries stored). */
  vehicleConfigs?: Record<string, number>
}
/**
 * Every vehicle's side view in a 24 by 14 box, one path each, filled with the text colour (no
 * images), before the availability filter: the Players card shows whatever a room reports.
 */
export const VEHICLE_GLYPHS: readonly { id: VehicleKind; label: string; glyph: string }[] = [
  { id: 'buggy-syn3h', label: 'Buggy', glyph: 'M2 8.6 4.6 5.2h5.2l2-2.4h3.6l2.4 2.4H21l1.4 3.4-1.6.8a2.9 2.9 0 0 0-5.6 0H9.4a2.9 2.9 0 0 0-5.6 0ZM6.6 8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Zm11.4 0a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z' },
  { id: 'jet', label: 'Jet', glyph: 'M1.5 7.4 4 6.6h5.4L13.6 2h2.2l-2 4.6h4.4l2.6-2.8h1.6l-1 3.4 1.4.4v.8l-1.4.4 1 3.4h-1.6l-2.6-2.8h-4.4l2 4.6h-2.2L9.4 9.4H4l-2.5-.8Z' },
  { id: 'hovercraft', label: 'Hovercraft', glyph: 'M5.2 6.4C6.6 3.8 9 2.6 12 2.6s5.4 1.2 6.8 3.8l.6 1.2H4.6ZM2.4 8.6h19.2c.8 0 1.2.8.8 1.5L21.2 12H2.8l-1.2-1.9c-.4-.7 0-1.5.8-1.5Z' },
  { id: 'tank', label: 'Tank', glyph: 'M6 3.4h8l1.6 2.2H21v1.2h-5.4l.4 1H20l2 2-2 2.4H4l-2-2.4 2-2h2Z' },
  // A folded wedge: one crease from the nose over the roof's peak to the tail.
  { id: 'cyber', label: 'Cyber', glyph: 'M1.6 9.4 2.4 6.8 10.2 2.6 21.6 5.4 22.4 9.4h-1.9a2.9 2.9 0 0 0-5.6 0H9.3a2.9 2.9 0 0 0-5.6 0ZM6.5 7.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Zm11.2 0a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z' },
  // Squared upright off-road EV truck with flat bonnet, tall roof and rear spare.
  { id: 'omega', label: 'Omega', glyph: 'M2 9.4V5.6h5.4l1.5-3.2h8.6l1.3 3.2h2.2l.8 1.2v2.6h-1.6a2.9 2.9 0 0 0-5.6 0H9.4a2.9 2.9 0 0 0-5.6 0ZM6.6 7.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Zm10.8 0a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4Z' },
  // Rey: standing Space Gecko silhouette poised on an energy hoverboard (#459, admin-only).
  { id: 'rey', label: 'Rey', glyph: 'M12 1.6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Zm-2.4 4.6h4.8l1.6 2.8-1.4.8-.9-1.6-.6 2.6h-2.2l-.6-2.6-.9 1.6-1.4-.8Zm-4.8 5.2h14.4c.9 0 1.4.6 1.2 1.2-.2.5-.8.8-1.6.8H5.2c-.8 0-1.4-.3-1.6-.8-.2-.6.3-1.2 1.2-1.2Z' },
]
/**
 * The vehicles a player can choose, in play only: the lobby offers planets, not vehicles
 * (owner's ruling, 15 November 2026). A new player lands in the Buggy; a returning player
 * lands in the one they last chose. The glyph table, less any vehicle hidden in this build.
 */
export const PLAY_VEHICLES = VEHICLE_GLYPHS.filter(vehicle => vehicle.id !== 'cyber' && vehicle.id !== 'omega' && vehicle.id !== 'rey' && isVehicleAvailable(vehicle.id))
/** Two overlapping colour chips: the Saved Color Palette trigger beside Body/Accent/Randomize. */
export const PALETTE_GLYPH = '<svg class="wi-palette-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="9.5" cy="12" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="15" cy="12" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>'

/** A die showing five, drawn as one path: the Randomize and roll-a-name buttons. */
export const DICE_GLYPH = '<svg class="wi-dice" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="currentColor" d="M5 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm6 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2ZM8 7a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm-3 3a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm6 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"/></svg>'

let cachedPlayMask = -1
let cachedPlayVehicles: readonly { id: VehicleKind; label: string; glyph: string }[] = []

/**
 * The vehicles this player may choose right now: PLAY_VEHICLES plus Omega (whenever
 * vehicles.newTrucks is enabled, #482), Cyber and creator-only Rey.
 * Memoized by selectability bitmask so per-frame inspector sync never allocates or rebuilds DOM.
 * Bots always take PLAY_VEHICLES.
 */
export function playVehicles(): readonly { id: VehicleKind; label: string; glyph: string }[] {
  let mask = 0
  for (let i = 0; i < VEHICLE_GLYPHS.length; i++) {
    if (isVehicleSelectable(VEHICLE_GLYPHS[i].id)) mask |= 1 << i
  }
  if (mask === cachedPlayMask) return cachedPlayVehicles
  cachedPlayMask = mask
  cachedPlayVehicles = VEHICLE_GLYPHS.filter((_, i) => (mask & (1 << i)) !== 0)
  return cachedPlayVehicles
}
/** One radio option shared by the Game card and the in-play switcher. */
export function vehicleOption(option: { id: string; label: string; glyph?: string }, selected: boolean): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'wi-vehicle-option'
  button.setAttribute('role', 'radio')
  button.setAttribute('aria-checked', String(selected))
  button.dataset.segVehicle = option.id
  button.innerHTML = option.glyph ? `<svg viewBox="0 0 24 14" aria-hidden="true" focusable="false"><path d="${option.glyph}"/></svg>` : ''
  const label = document.createElement('span')
  label.textContent = option.label
  button.append(label)
  return button
}

/** One radio option for a vehicle's live configuration picker (Game card and V switcher). */
export function configOption(option: { id: number; name: string; about?: string }, selected: boolean): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'wi-config-option'
  button.setAttribute('role', 'radio')
  button.setAttribute('aria-checked', String(selected))
  button.dataset.segConfig = String(option.id)
  if (option.about) button.dataset.tip = option.about
  const label = document.createElement('span')
  label.textContent = option.name
  button.append(label)
  return button
}

export interface TintControlsOptions {
  onColor: (key: TintKey, value: string) => void
  onRandomize?: () => void
  onOpenPalette?: () => void
  initial?: PlayerTint
  signal?: AbortSignal
}

export interface TintControls {
  element: HTMLDivElement
  inputs: HTMLInputElement[]
  sync(colors: PlayerTint): void
}

export type PlayerTint = TintPair & { skin?: string }
export type TintKey = keyof PlayerTint

/** Shared player colour controls used by the Game card and V switcher modal. */
export function createTintControls(options: TintControlsOptions): TintControls {
  const listenerOpts = options.signal ? { signal: options.signal } : undefined
  const tint = document.createElement('div')
  tint.className = 'wi-tint'
  tint.setAttribute('role', 'group')
  tint.setAttribute('aria-label', 'Player colours')
  const inputs: HTMLInputElement[] = []
  for (const [key, name] of [['body', 'Body'], ['accent', 'Accent'], ['trim', 'Trim'], ['skin', 'Skin Tone']] as const) {
    const swatch = document.createElement('label')
    swatch.className = 'wi-swatch'
    swatch.title = `${name} colour`
    const input = document.createElement('input')
    input.type = 'color'
    input.dataset.tint = key
    input.setAttribute('aria-label', `${name} colour`)
    if (options.initial) input.value = options.initial[key] ?? (key === 'skin' ? DEFAULT_SKIN : DEFAULT_TRIM)
    input.addEventListener('input', () => options.onColor(key, input.value), listenerOpts)
    const caption = document.createElement('span')
    caption.textContent = name
    swatch.append(input, caption)
    tint.append(swatch)
    inputs.push(input)
  }
  if (options.onRandomize || options.onOpenPalette) {
    const actions = document.createElement('span')
    actions.className = 'wi-tint-actions'
    if (options.onRandomize) {
      const dice = document.createElement('button')
      dice.type = 'button'
      dice.className = 'wi-randomize'
      dice.innerHTML = `${DICE_GLYPH}<span>Randomize</span>`
      dice.title = 'Pick a new pair of colours'
      dice.addEventListener('click', () => options.onRandomize!(), listenerOpts)
      actions.append(dice)
    }
    if (options.onOpenPalette) {
      const palette = document.createElement('button')
      palette.type = 'button'
      palette.className = 'wi-palette'
      palette.innerHTML = `${PALETTE_GLYPH}<span>Palette</span>`
      palette.title = 'Saved color palettes'
      palette.setAttribute('aria-label', 'Saved color palettes')
      palette.addEventListener('click', () => options.onOpenPalette!(), listenerOpts)
      actions.append(palette)
    }
    tint.append(actions)
  }
  const sync = (colors: PlayerTint) => {
    const skin = colors.skin ?? DEFAULT_SKIN
    const active = typeof document !== 'undefined' ? document.activeElement : null
    for (const input of inputs) {
      const key = input.dataset.tint as TintKey
      const value = key === 'skin' ? skin : colors[key] ?? DEFAULT_TRIM
      if (value && input.value !== value && active !== input) input.value = value
    }
  }
  if (options.initial) sync(options.initial)
  return { element: tint, inputs, sync }
}

/** The saved in-game configuration for a given vehicle kind (0 = standard; lab-only configs coerce to 0). */
export function vehicleConfigFor(choice: Partial<VehicleChoice> | null | undefined, kind: string): number {
  return sanitizeInGameConfig(kind, choice?.vehicleConfigs?.[kind])
}

const normalizeVehicleKind = (kind: string) => kind === 'buggy-syn3h' || kind === 'buggy-classic' ? 'buggy' : kind

/**
 * Resolve the initial vehicle configuration on startup without overriding a reloaded session's
 * saved configuration or an explicit `?vehicle=` URL parameter.
 */
export function resolveInitialVehicleConfig(options: {
  requested: VehicleKind
  direct?: { readonly vehicle: VehicleKind; readonly config: number }
  saved?: { readonly kind: VehicleKind; readonly config?: number } | null
  choice?: Pick<VehicleChoice, 'vehicleConfigs'> | null
  explicitVehicleQuery?: boolean
}): { config: number; fromDirectLink: boolean } {
  const { requested, direct, saved, choice, explicitVehicleQuery = false } = options
  if (saved && saved.config !== undefined && normalizeVehicleKind(saved.kind) === normalizeVehicleKind(requested)) {
    return { config: sanitizeInGameConfig(requested, saved.config), fromDirectLink: false }
  }
  if (!saved && !explicitVehicleQuery && direct && requested === direct.vehicle) {
    return { config: sanitizeInGameConfig(requested, direct.config), fromDirectLink: true }
  }
  return { config: vehicleConfigFor(choice, requested), fromDirectLink: false }
}

/**
 * Return a copy of `choice` with `kind`'s configuration updated while leaving `vehicleKind`,
 * colours, skin, and every other vehicle's saved configuration untouched.
 */
export function withSavedVehicleConfig(choice: VehicleChoice, kind: VehicleKind, config: number): VehicleChoice {
  const clean = sanitizeInGameConfig(kind, config)
  const nextConfigs = { ...(choice.vehicleConfigs ?? {}) }
  if (clean > 0) nextConfigs[kind] = clean
  else delete nextConfigs[kind]
  const out: VehicleChoice = { ...choice }
  if (Object.keys(nextConfigs).length) out.vehicleConfigs = nextConfigs
  else delete out.vehicleConfigs
  return out
}

const defaults: VehicleChoice = { vehicleKind: 'buggy-syn3h', bodyColor: '#1768b4', accentColor: '#49e6ff' }
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i

function validColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value) ? value : fallback
}

function cleanTints(raw: unknown): Record<string, TintPair> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, TintPair> = {}
  for (const [kind, value] of Object.entries(raw as Record<string, Partial<TintPair> | null>)) {
    const signature = SIGNATURE_TINTS[kind]
    if (!signature || !value || typeof value !== 'object') continue
    const trim = validColor(value.trim, DEFAULT_TRIM)
    out[kind] = { body: validColor(value.body, signature.body), accent: validColor(value.accent, signature.accent), ...(trim !== DEFAULT_TRIM ? { trim } : {}) }
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Resolution order for `kind`'s colours:
 * 1. The pair this player explicitly set while driving `kind` (if `kind` is in `SIGNATURE_TINTS`).
 * 2. `SIGNATURE_TINTS[kind]` (vehicle signature default).
 * 3. The player's shared `(bodyColor, accentColor)` pair.
 */
export function tintFor(choice: VehicleChoice, kind: string = choice.vehicleKind): Required<TintPair> {
  const custom = choice.vehicleTints?.[kind]
  if (custom) return { body: custom.body, accent: custom.accent, trim: custom.trim ?? DEFAULT_TRIM }
  const signature = SIGNATURE_TINTS[kind]
  if (signature) return { body: signature.body, accent: signature.accent, trim: signature.trim ?? DEFAULT_TRIM }
  return { body: choice.bodyColor, accent: choice.accentColor, trim: choice.trimColor ?? DEFAULT_TRIM }
}

/**
 * Record a colour change made while driving `kind`: saves for that vehicle alone when `kind`
 * has a signature default, or updates the shared pair for all other vehicles.
 */
export function setTintFor(choice: VehicleChoice, pair: TintPair, kind: string = choice.vehicleKind): void {
  const trim = pair.trim && pair.trim !== DEFAULT_TRIM ? pair.trim : undefined
  if (SIGNATURE_TINTS[kind]) {
    choice.vehicleTints = { ...(choice.vehicleTints ?? {}), [kind]: { body: pair.body, accent: pair.accent, ...(trim ? { trim } : {}) } }
  } else {
    choice.bodyColor = pair.body
    choice.accentColor = pair.accent
    if (trim) choice.trimColor = trim
    else if (pair.trim !== undefined) delete choice.trimColor
  }
}

/**
 * Reset a signature vehicle back to its factory `SIGNATURE_TINTS[kind]` default and return
 * the resulting active colour pair. No-op for vehicles without a signature default.
 */
export function resetTintFor(choice: VehicleChoice, kind: string = choice.vehicleKind): Required<TintPair> {
  if (SIGNATURE_TINTS[kind] && choice.vehicleTints && kind in choice.vehicleTints) {
    const next = { ...choice.vehicleTints }
    delete next[kind]
    if (Object.keys(next).length) choice.vehicleTints = next
    else delete choice.vehicleTints
  }
  return tintFor(choice, kind)
}

function cleanConfigs(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, number> = {}
  let any = false
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const clean = sanitizeInGameConfig(k, v)
    if (clean > 0) { out[k] = clean; any = true }
  }
  return any ? out : undefined
}

export function sanitizeVehicleChoice(value: Partial<VehicleChoice> | null): VehicleChoice {
  // One design each. Older saved values for the retired buggies, and a saved choice of a
  // vehicle now hidden (the tank), land in the Buggy.
  const requested = value?.vehicleKind
  const kind = requested !== undefined && playVehicles().some(v => v.id === requested) ? requested : 'buggy-syn3h'
  const skinColor = cleanSkin(value?.skinColor)
  const vehicleTints = cleanTints(value?.vehicleTints)
  const vehicleConfigs = cleanConfigs(value?.vehicleConfigs)
  return {
    vehicleKind: kind,
    bodyColor: validColor(value?.bodyColor, defaults.bodyColor),
    accentColor: validColor(value?.accentColor, defaults.accentColor),
    ...(validColor(value?.trimColor, DEFAULT_TRIM) !== DEFAULT_TRIM ? { trimColor: validColor(value?.trimColor, DEFAULT_TRIM).toLowerCase() } : {}),
    ...(skinColor ? { skinColor } : {}),
    ...(vehicleTints ? { vehicleTints } : {}),
    ...(vehicleConfigs ? { vehicleConfigs } : {}),
  }
}
export function readVehicleChoice(): VehicleChoice {
  try { return sanitizeVehicleChoice(JSON.parse(localStorage.getItem('mira.vehicle') || 'null')) } catch { return { ...defaults } }
}
export function saveVehicleChoice(choice: VehicleChoice): void {
  try { localStorage.setItem('mira.vehicle', JSON.stringify(choice)) } catch { /* Storage is optional. */ }
}
