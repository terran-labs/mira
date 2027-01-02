import type { VehicleKind } from '../../vehicles'
import { flashSwitches } from '../../core/flashSwitches'
import { keycapHtml, shortcutHtml } from '../keycap'
import { KEYS, keyFor, keyLabel } from './bindings'

/** Upper-right rail help button icon path, shared with Shell.ts so the guide shows the exact button glyph. */
export const HELP_ICON = 'M8 8.5C8.25 4 16 3.9 16 8.3C16 11.6 12 11 12 14.3M12 18.2v.2'

/** Per-session flag: show Help & Controls on the first world entered in each browser or app session (#2098). */
export const WELCOME_SESSION_KEY = 'mira.help.welcome.session'

// In-memory fallback used only when sessionStorage is unavailable or refuses writes.
let welcomeFallbackShown = false

/** Reset the in-memory fallback for tests simulating a fresh session without sessionStorage. */
export function resetWelcomeSessionFallback(): void {
  welcomeFallbackShown = false
}

function isHelpSuppressedByUrl(): boolean {
  try {
    return typeof location !== 'undefined' && typeof location.search === 'string'
      && new URLSearchParams(location.search).get('help') === '0'
  } catch {
    return false
  }
}

function readWelcomeSession(): boolean | null {
  try {
    if (typeof sessionStorage === 'undefined') return null
    return sessionStorage.getItem(WELCOME_SESSION_KEY) === '1'
  } catch {
    return null
  }
}

function writeWelcomeSession(): boolean {
  try {
    if (typeof sessionStorage === 'undefined') return false
    sessionStorage.setItem(WELCOME_SESSION_KEY, '1')
    return true
  } catch {
    return false
  }
}

/**
 * Auto-show Help & Controls once per browser or app session on the first world entered.
 * Skips automated browsers, capture mode, and explicit ?help=0 links. Returns true once
 * handled (already seen, suppressed, or opened) and false if opening was transiently blocked.
 */
export function welcomeOnEntry(open: () => boolean): boolean {
  if ((typeof navigator !== 'undefined' && navigator.webdriver) || flashSwitches.capture || isHelpSuppressedByUrl()) {
    return true
  }
  const seen = readWelcomeSession()
  if (seen === true || welcomeFallbackShown) return true
  if (!open()) return false
  if (!writeWelcomeSession()) welcomeFallbackShown = true
  return true
}

const stick = `<svg aria-hidden="true" viewBox="0 0 90 90">
  <defs>
  <radialGradient id="stickFill" cx="50%" cy="50%" r="50%">
  <stop offset="0%" stop-color="rgba(255,255,255,0.03)"/>
  <stop offset="70%" stop-color="rgba(255,255,255,0.06)"/>
  <stop offset="100%" stop-color="rgba(255,255,255,0.12)"/>
  </radialGradient>
  </defs>
  <circle cx="45" cy="45" r="38" fill="url(#stickFill)" stroke="rgba(255,255,255,0.46)" stroke-width="1.35" stroke-dasharray="3.8 3.2"/>
  <circle cx="45" cy="45" r="26" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1"/>
  <path d="M45 12.5V18M45 72V77.5M12.5 45H18M72 45H77.5" stroke="rgba(255,255,255,0.42)" stroke-width="1.3" stroke-linecap="round"/>
  <circle cx="52.5" cy="37.5" r="13.5" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.92)" stroke-width="1.6"/>
  <circle cx="52.5" cy="37.5" r="2.8" fill="rgba(255,255,255,0.92)"/>
  </svg>`
const look = `<svg aria-hidden="true" viewBox="0 0 90 90">
  <ellipse cx="45" cy="48" rx="34.5" ry="18.5" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.24)" stroke-width="1.3" stroke-dasharray="3.8 3.2"/>
  <path d="M16 38.5A34.5 18.5 0 0 1 74 38.5" fill="none" stroke="rgba(255,255,255,0.88)" stroke-width="1.75" stroke-linecap="round"/>
  <path d="M68 32.5L75 38.8L66.5 42.2" fill="none" stroke="rgba(255,255,255,0.94)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M22 32.5L15 38.8L23.5 42.2" fill="none" stroke="rgba(255,255,255,0.62)" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="45" cy="48" r="9.5" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.86)" stroke-width="1.5"/>
  <circle cx="45" cy="48" r="2.8" fill="#ffffff"/>
  </svg>`
const tap = `<svg aria-hidden="true" viewBox="0 0 20 20">
  <circle cx="10" cy="10" r="7.2" stroke-opacity="0.4"/>
  <circle cx="10" cy="10" r="4.2" stroke-opacity="0.76"/>
  <circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none"/>
  </svg>`
function half(icon: string, action: string, effect: string): string {
  return `<div class="guide-half">${icon}<strong>${action}</strong><span>${effect}</span></div>`
}

export interface GuideVehicle {
  kind: VehicleKind
  config?: number
  subMode?: 'dive' | 'sub' | null
  zorbed?: boolean
  /** Input.jumpOnSpace distinguishes Rey's parkour controls from the original board controls. */
  jumpOnSpace?: boolean
}

const camera = 'M3 7.5h4l2-3h6l2 3h4a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1 M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0'
const bulb = 'M9 17c0-3.3-4-3.9-4-8a7 7 0 0 1 14 0c0 4.1-4 4.7-4 8Z M10 20h4 M11 22h2 M9 9a3 3 0 0 1 3-3'
const mouse = 'M5 9a7 7 0 0 1 14 0v6a7 7 0 0 1-14 0z M12 6v4'
const icon = (path: string) => `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${path}"/></svg>`

type Row = [label: string, control: string]

function card(title: string, symbol: string, rows: Row[]): string {
  return `<section><h3>${icon(symbol)}${title}</h3>${rows.map(([label, control]) =>
    `<div><span>${label}</span><strong>${control}</strong></div>`).join('')}</section>`
}

function helpButtonGlyph(): string {
  return `<span class="guide-help-button" aria-hidden="true"><svg class="guide-help-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${HELP_ICON}"/></svg></span>`
}

function reopenCard(touch: boolean): string {
  return `<section class="guide-reopen"><div><span>Reopen anytime to learn how to drive each vehicle</span><strong class="guide-reopen-action">${helpButtonGlyph()}<span>${touch ? 'Tap' : 'Click'} in upper right</span></strong></div></section>`
}

// Only show actions this vehicle actually has. Each pair names the key and its on-screen counterpart.
type Action = [key: string, button: string, effect: string]

function actions({ kind, config = 0, subMode, zorbed, jumpOnSpace }: GuideVehicle): Action[] {
  const space = keyFor('special'), shift = keyFor('brake')
  if (zorbed) return [[space, 'HOP', 'Hop'], ['Z', 'ZORB', 'Leave the ball']]
  if (kind === 'rey') return jumpOnSpace
    ? [[shift, '', 'Sprint'], [space, 'JUMP', 'Jump'], ['Z', 'BOARD', 'Hoverboard']]
    : [['Q E', '', 'Sidestep'], [shift, 'BRAKE', 'Jump'], [space, 'BOARD', 'Hoverboard']]
  if (kind === 'jet') return [[keyFor('jetUp'), 'THR +', 'Lift off'], [keyFor('jetDown'), 'THR −', 'Descend'], [space, 'MODE', 'Flight mode']]
  if (kind === 'hovercraft' && subMode === 'sub') return [['E', '↑', 'Surface'], ['Q', '↓', 'Dive'], [space, 'MODE', 'Hover']]
  const brake: Action = [shift, 'BRAKE', 'Brake']
  const ball: Action = ['Z', 'ZORB', 'Zorb']
  if (kind === 'tank' || (kind === 'cyber' && config !== 0)) {
    return kind === 'cyber' && config === 2 ? [brake, ['Q E', '', 'Crab walk'], ball] : [brake, ball]
  }
  if (kind === 'cyber') return [brake, [space, 'THRUST', 'Lift'], ball]
  if (kind === 'omega') return [brake, [space, 'ROOF', 'Toggle roof'], ball]
  if (kind === 'hovercraft') return [brake, subMode === 'dive' ? [space, 'MODE', 'Dive'] : [space, 'HOP', 'Hop'], ball]
  return [brake, [space, 'WINGS', 'Wings'], ball]
}

function movement(vehicle: GuideVehicle): string {
  if (vehicle.zorbed) return 'Roll and steer'
  if (vehicle.kind === 'rey') return 'Move Rey'
  if (vehicle.kind === 'jet') return 'Pitch and bank'
  return 'Drive and steer'
}

function cluster(index: 0 | 1): string {
  const directions = [KEYS.forward, KEYS.left, KEYS.back, KEYS.right]
  return `<span class="guide-cluster">${directions.map(keys => keycapHtml(keyLabel(keys[index]))).join('')}</span>`
}

function desktopGuide(vehicle: GuideVehicle): string {
  const rey = vehicle.kind === 'rey' && !vehicle.zorbed
  const parkour = rey && vehicle.jumpOnSpace
  const shortcuts = actions(vehicle).map(([key, , effect]) => `<span>${shortcutHtml(key)} ${effect}</span>`).join('')
  const view: Row[] = [
    ['Look around', 'Click, then move the mouse'],
    parkour ? ['Ride mode', 'Right click'] : ['Cycle cameras', keycapHtml('C')],
    ['Zoom', 'Scroll'],
  ]
  const tips: Row[] = [
    rey ? ['Glide', `Hold ${keycapHtml(parkour ? 'Space' : 'Shift')} in the air`] : ['Sound the horn', keycapHtml(keyFor('horn'))],
    parkour ? ['Slide', `Hold ${keycapHtml('C')} as you run`] : ['Quick Ride Scope', `Hold ${keycapHtml('T')}`],
    ['Switch vehicles', keycapHtml('V')],
  ]
  return `<div class="guide-keyboard">
    <div>
      <div class="guide-movement">${cluster(0)} or ${cluster(1)}</div>
      <h3>${movement(vehicle)}</h3>
    </div>
    <div class="guide-actions">${shortcuts}</div>
  </div>
  <div class="guide-cards">${card('Camera', camera, view)}${card('Tips &amp; Extras', bulb, tips)}${reopenCard(false)}</div>`
}

function touchGuide(vehicle: GuideVehicle, leftHanded: boolean): string {
  const driveSide = leftHanded ? 'right' : 'left'
  const lookSide = leftHanded ? 'left' : 'right'
  const drive = half(stick, `Drag on the ${driveSide}`, movement(vehicle))
  const orbit = half(look, `Drag on the ${lookSide}`, 'Look around')
  const buttons = actions(vehicle).filter(([, button]) => button).map(([, button, effect]) =>
    `<span><b class="liquid-glass glass-round">${button}</b>${effect}</span>`).join('')
  const view: Row[] = [
    ['Ride mode', `Tap twice on the ${lookSide}`],
    ['Zoom in', 'Spread two fingers'],
    ['Zoom out', 'Pinch two fingers'],
  ]
  const rey = vehicle.kind === 'rey' && !vehicle.zorbed
  const tips: Row[] = rey && vehicle.jumpOnSpace
    ? [['Sprint', 'Push the stick fully'], ['Glide', 'Hold JUMP in the air'], ['Slide', 'Hold TUCK as you run']]
    : [rey ? ['Glide', 'Hold BRAKE in the air'] : ['Sound the horn', 'Tap your vehicle'],
      ['Switch gear', 'Tap a gear in the rack'],
      vehicle.zorbed ? ['Hop', 'Tap HOP'] : ['Use gear', 'Tap TAG']]
  return `<div class="guide-touch">
    <div class="guide-halves">${leftHanded ? orbit + drive : drive + orbit}</div>
    <div class="guide-actions">${buttons}</div>
  </div>
  <div class="guide-cards">${card('Tips &amp; Extras', bulb, tips)}${card(leftHanded ? 'Camera' : 'On the Right Side', camera, view)}${reopenCard(true)}</div>`
}

export function spatialGuide(touch: boolean, leftHanded: boolean, vehicle: GuideVehicle = { kind: 'buggy' }): string {
  return `<div class="guide-prompt">${touch ? tap + 'Tap' : icon(mouse) + 'Click'} anywhere to play</div>
    ${touch ? touchGuide(vehicle, leftHanded) : desktopGuide(vehicle)}`
}
