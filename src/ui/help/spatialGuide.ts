import type { VehicleKind } from '../../vehicles'
import { keycapHtml, shortcutHtml } from '../keycap'
import { KEYS, keyFor, keyLabel } from './bindings'

// Keep the original key so returning touch players don't see the guide a second time.
const WELCOME_KEY = 'mira.touch.welcome'

/** A direct link can enter automatically. Only automated browsers skip the first reveal. */
export function welcomeOnEntry(open: () => boolean): void {
  if (navigator.webdriver) return
  try {
    if (localStorage.getItem(WELCOME_KEY) || localStorage.getItem('mira.touch.driven')) return
  } catch { /* Private browsing may deny storage. */ }
  if (!open()) return
  try { localStorage.setItem(WELCOME_KEY, '1') } catch { /* Remembered for this session only. */ }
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
  swimming?: boolean
  boarding?: boolean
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

// Only show actions this vehicle actually has. Each pair names the key and its on-screen counterpart.
type Action = [key: string, button: string, effect: string]

function actions({ kind, config = 0, subMode, zorbed, jumpOnSpace, swimming, boarding }: GuideVehicle): Action[] {
  const space = keyFor('special'), shift = keyFor('brake')
  if (zorbed) return [[space, 'HOP', 'Hop'], ['Z', 'ZORB', 'Leave the ball']]
  if (kind === 'rey' && swimming) return [['Q', 'DIVE', 'Dive'], ['E', 'RISE', 'Ascend'], [jumpOnSpace ? 'Z' : space, 'BOARD', 'Hoverboard']]
  if (kind === 'rey' && jumpOnSpace && boarding) return [[space, 'JUMP', 'Ollie on release'], ['Z', 'BOARD', 'Step off']]
  if (kind === 'rey') return jumpOnSpace
    ? [[shift, '', 'Sprint'], [space, 'JUMP', 'Jump'], ['C / F', 'TUCK', 'Crouch'], ['Z', 'BOARD', 'Hoverboard']]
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
  if (vehicle.kind === 'rey') return vehicle.swimming ? 'Swim' : vehicle.boarding ? 'Carve' : 'Move Rey'
  if (vehicle.kind === 'jet') return 'Pitch and bank'
  return 'Drive and steer'
}

function cluster(index: 0 | 1): string {
  const directions = [KEYS.forward, KEYS.left, KEYS.back, KEYS.right]
  return `<span class="guide-cluster">${directions.map(keys => keycapHtml(keyLabel(keys[index]))).join('')}</span>`
}

function reyCards(vehicle: GuideVehicle, touch: boolean): string {
  const jump = touch ? 'JUMP' : keycapHtml('Space')
  const tuck = touch ? 'TUCK' : keycapHtml('C')
  const side = touch ? 'LEFT or RIGHT' : shortcutHtml('Q / E')
  if (vehicle.swimming) return card('Swimming', bulb, [
    ['Change depth', touch ? 'Hold DIVE or RISE' : shortcutHtml('Hold Q or E')],
    ['Hold depth', 'Release underwater'],
  ])
  if (vehicle.boarding) return card('Hoverboard', bulb, [
    ['Ollie', `Hold ${jump}, then release`],
    ['Grab in the air', side],
    ['Glide', `Hold ${jump} while falling`],
  ])
  const ground: Row[] = [
    ['Strafe', side],
    ['Cartwheel', `${tuck} + ${side}`],
    ['Handspring', `${jump} after a cartwheel`],
    ['Spring jump', `${jump} from a crouch`],
    ['Roll', `Tap ${tuck} while running`],
    ['Roll from crouch', touch ? 'Push fully forward' : shortcutHtml('Shift + W')],
    ['Slide', `Hold ${tuck} while sprinting`],
  ]
  if (touch) ground.unshift(['Sprint', 'Push the stick fully'])
  return card('On foot', bulb, ground) + card('Walls &amp; ledges', bulb, [
    ['Climb to the ceiling', touch ? 'Push forward' : shortcutHtml('Hold W')],
    ['Cling', 'Release direction'],
    ['Kick off', jump],
    ['Hang from a ledge', `Hold ${tuck}`],
    ['Pull up', `Release ${tuck}`],
    ['Glide', `Hold ${jump} while falling`],
    ['High dive', 'Fall over deep water'],
  ]) + card(`Tap ${jump} again in the air`, bulb, [
    ['Layout', 'No other input'],
    ['Front or back flip', touch ? 'Forward or back' : shortcutHtml('W / S')],
    ['Side aerial', touch ? 'Stick sideways' : shortcutHtml('A / D')],
    ['Corkscrew', side],
    ['Tucked flip', tuck],
    ['Pike', `${tuck} + ${touch ? 'forward' : keycapHtml('W')}`],
  ])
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
    ['Quick Ride Scope', `Hold ${keycapHtml('T')}`],
    ['Switch vehicles', keycapHtml('V')],
  ]
  const cameraCard = card('Camera', camera, view)
  const cards = parkour ? reyCards(vehicle, false) + cameraCard : cameraCard + card('Tips &amp; Extras', bulb, tips)
  return `<div class="guide-keyboard">
    <div>
      <div class="guide-movement">${cluster(0)} or ${cluster(1)}</div>
      <h3>${movement(vehicle)}</h3>
    </div>
    <div class="guide-actions">${shortcuts}</div>
  </div>
  <div class="guide-cards">${cards}</div>`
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
  const tips: Row[] = [
    rey ? ['Glide', 'Hold BRAKE in the air'] : ['Sound the horn', 'Tap your vehicle'],
    ['Switch gear', 'Tap a gear in the rack'],
    vehicle.zorbed ? ['Hop', 'Tap HOP'] : ['Use gear', 'Tap TAG'],
  ]
  const controls = rey && vehicle.jumpOnSpace ? reyCards(vehicle, true) : card('Tips &amp; Extras', bulb, tips)
  return `<div class="guide-touch">
    <div class="guide-halves">${leftHanded ? orbit + drive : drive + orbit}</div>
    <div class="guide-actions">${buttons}</div>
  </div>
  <div class="guide-cards">${controls}${card(leftHanded ? 'Camera' : 'On the Right Side', camera, view)}</div>`
}

export function spatialGuide(touch: boolean, leftHanded: boolean, vehicle: GuideVehicle = { kind: 'buggy' }): string {
  return `<div class="guide-prompt">${touch ? tap + 'Tap' : icon(mouse) + 'Click'} anywhere to play</div>
    ${touch ? touchGuide(vehicle, leftHanded) : desktopGuide(vehicle)}`
}
