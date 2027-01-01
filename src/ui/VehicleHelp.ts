import type { VehicleKind } from '../vehicles'
import { hoverStrafeThrust } from '../../shared/previewParams'
import { gatewayGunOffered } from '../gear/portal/params'
import { keyFor } from './help/bindings'
import { keycap, shortcut } from './keycap'

function hoverDriveHelp(): string {
  const drive = 'W / S: thrust and reverse · A / D: turn'
  return hoverStrafeThrust.value > 0 ? drive + ' · Q / E: strafe left / right' : drive
}

/** Resolve the active vehicle config: explicit argument first, else live player, else saved choice. */
function activeConfigFor(kind: VehicleKind, config?: number): number {
  if (config !== undefined) return config
  if (typeof window === 'undefined') return 0
  const player = (window as unknown as { mira?: { player?: { kind?: string; config?: number } } }).mira?.player
  if (player && player.kind === kind && typeof player.config === 'number' && Number.isFinite(player.config)) return player.config
  try {
    const raw = localStorage.getItem('mira.vehicle')
    if (raw) {
      const parsed = JSON.parse(raw) as { vehicleConfigs?: Record<string, unknown> }
      const saved = parsed?.vehicleConfigs?.[kind]
      if (typeof saved === 'number' && Number.isFinite(saved)) return saved
    }
  } catch { /* Storage is optional. */ }
  return 0
}

export function vehicleHelp(kind: VehicleKind, hoverSub = false, config?: number): string[] {
  // Lift-off first: on the ground W only tips the nose, and the throttle is what flies.
  if (kind === 'jet') return ['Hold E to lift off and climb · Q: come down', 'W / S: nose down / up · A / D: bank', 'Space: switch hover and flight · in flight E / Q: more / less thrust', 'Shift: brake · Z: zorb ball (Space hops)']
  if (kind === 'hovercraft' && hoverSub) return [hoverDriveHelp(), 'In hover mode, Space: switch to sub when available or hop', 'In sub mode, E / Q: surface / dive · Space: switch to hover', 'Shift: brake · Z: zorb ball (Space hops)']
  if (kind === 'hovercraft') return [hoverDriveHelp(), 'Shift: brake · Space: maglev hop · Z: zorb ball (Space hops)']
  // Only Cyber Standard (config 0) has cold-gas thrusters; Tracks (config 2) has Q / E crab walk; Behemoth/Leviathan are pure ground trucks.
  if (kind === 'cyber') {
    const cfg = activeConfigFor(kind, config)
    if (cfg === 0) return ['W / S or arrows: drive · A / D: steer', 'Space: vertical pop or air lift · W + Space: boost · S + Space: air brake', 'In the air: W / S pitch · A / D roll · Q / E yaw · Shift belly lift', 'Shift: brake · Z: zorb ball (Space hops) · L or click: Plasma Tag', LAUNCH_KEYS]
    if (cfg === 2) return ['W / S or arrows: drive · A / D: steer · Q / E: crab walk', 'Shift: brake · Z: zorb ball (Space hops) · L or click: Plasma Tag', LAUNCH_KEYS]
    return ['W / S or arrows: drive · A / D: steer', 'Shift: brake · Z: zorb ball (Space hops) · L or click: Plasma Tag', LAUNCH_KEYS]
  }
  // The Omega truck has four-wheel crab steer (Q / E) and a removable 4-panel roof (Space).
  if (kind === 'omega') return ['W / S or arrows: drive · A / D: steer · Q / E: crab steer', 'Space: 4-panel roof · Shift: brake', 'Z: zorb ball (Space hops) · L or click: Plasma Tag', LAUNCH_KEYS]
  // Rey: playable Space Gecko on foot and on his glowing energy hoverboard (#459, admin-only).
  if (kind === 'rey') return [
    'WASD or arrows to walk · Shift to sprint on ground or walls · Q / E to strafe',
    'W to climb onto the ceiling · Release direction to cling · Space to jump or kick off',
    'Hold C or F to crouch or hang from a ledge · Release to pull up',
    'Tap C while running to roll · Hold while sprinting to slide',
    'From crouch, Shift + W to roll or Space to spring up',
    'C + Q / E to cartwheel · Then Space for a handspring',
    'Tap Space again in the air for a layout · W / S for a front or back flip',
    'A / D for a side aerial · Q / E for a corkscrew · C to tuck · C + W to pike',
    'Hold Space in the air to glide · Fall over deep water to high dive',
    'Q to dive · E to rise · Release underwater to hold depth',
    'Z to mount or stow the hoverboard, even in midair · Release Space to ollie',
    'Grapple a Hovercraft to wakeboard across its wake',
  ]
  return ['W / S or arrows: drive · A / D: steer', 'Shift: brake · Space: force field wings', 'With wings: W / S pitch · A / D roll', 'L or click: Plasma Tag · Z: zorb ball (Space hops)']
}
/** Shown only while the host allows more than one kind of gear. Wording agreed with the Gear lane. */
export const gearHelp = [
  'Number keys 1 to 9: choose a gear · L or left mouse: use gear',
  'Grapple: click to launch · hold to reel in · hold X to let out · G: let go',
  'Yoink: aim at a vehicle and hold to grab; release to fling. With no target, press for a gust.',
  'Plasma Thunder: hold until fully charged, then release. Letting go early fizzles.',
  'Chaser: aim at a vehicle and press to send a Chaser after it.',
  'Portals: click or L places amber doorway · Right click places cyan (E also works except for Rey) · R: close pair',
  'Gamepad: D-pad left and right: switch gear · LB: let out · RB: let go',
]
export const gearTouchHelp = [
  'Tap a gear in the selector to switch. TAG uses the selected gear: hold it and drag to aim at the reticle.',
  'Plasma Tag fires for as long as you hold TAG. Other gear goes when you let go; drag onto Cancel to hold it back.',
  'Grapple: tap TAG to launch, hold TAG to reel in, LET OUT to pay out, LET GO to drop it.',
  'Yoink: aim at a vehicle and hold TAG to grab; let go to fling. With no target, tap TAG for a gust.',
  'Plasma Thunder: hold TAG until fully charged, then let go. Letting go early fizzles.',
  'Chaser: hold TAG, drag to aim at a vehicle, and let go to send a Chaser after it.',
  'Portals: tap PORTAL A / PORTAL B to place linked amber and cyan doorways, and tap Close pair to clear them.',
  'Pinch with two fingers on the right to bring the camera in or out.',
]
/** The gear lines for the gear this player has: portals only with their own setting on (#1038). */
export function offeredGearHelp(lines: readonly string[]): string[] {
  return lines.filter(line => gatewayGunOffered.value || !line.startsWith('Portals:'))
}
/** Chat, on a keyboard: the left column's Chat row opens the same. */
/** Launch mode on the trucks, Omega and Cyber (#922, vehicles/chassis/LaunchControl.ts). */
const LAUNCH_KEYS = 'Launch: stopped, double tap and hold Shift · W spins the motor up · let go of Shift'
const LAUNCH_TOUCH = ' LAUNCH: stopped, double tap and hold BRAKE, push the stick forward, then let go of BRAKE.'
export const chatHelp = 'Y: Chat · Enter: send · Esc: close'
export const cameraHelp = ['Click: capture the mouse, then move it to look round · Esc: release', 'C: orbit, ride, stationary, roam · Right click: ride', 'Wheel or + / −: distance · T: hold for Quick Ride Scope, scroll to zoom · X: pause unless using an attached Grapple', 'I: interface full, driving or hidden · Esc: back to full']
export function touchHelp(kind: VehicleKind, hoverSub = false, config?: number): string {
  if (kind === 'hovercraft' && hoverSub) return 'Left thumb: thrust, reverse and turn. In hover mode, MODE switches to sub when available and HOP jumps. In sub mode, ↑ surfaces, ↓ dives and MODE switches to hover.'
  if (kind === 'cyber') {
    if (activeConfigFor(kind, config) === 0) return 'Left thumb: drive and steer. In the air, pitch and roll. Hold THRUST to lift, push forward to boost or pull back to brake in flight. BRAKE becomes LIFT in flight. YAW L / YAW R turn the nose. ZORB: ride in a ball (HOP bounces it).' + LAUNCH_TOUCH
    return 'Left thumb: drive and steer. BRAKE: slow down. ZORB: ride in a ball (HOP bounces it).' + LAUNCH_TOUCH
  }
  if (kind === 'omega') return 'Left thumb: drive and steer. CRAB L / CRAB R: diagonal crab steer. ROOF: take off or put back the 4-panel roof. BRAKE: slow down. ZORB: ride in a ball (HOP bounces it).' + LAUNCH_TOUCH
  if (kind === 'rey') return 'Push fully to sprint. Push forward to climb, let go to cling and tap JUMP to kick off. Hold TUCK to crouch, slide or hang from a ledge. Release to pull up. Tap TUCK while running to roll. Strafe with LEFT or RIGHT. Add TUCK to cartwheel, then JUMP to handspring. Tap JUMP again to flip or hold to glide. Tap BOARD to ride. Release JUMP to ollie. Hold DIVE or RISE to swim.'
  return kind === 'jet' ? 'Hold THR + to lift off, THR − to come down. Left thumb: pitch and bank. MODE: hover or flight. BRAKE: slow down. ZORB: ride in a ball (HOP bounces it).' : kind === 'hovercraft' ? 'Left thumb: thrust, reverse and turn. HOP: maglev jump. BRAKE: slow down. ZORB: ride in a ball (HOP bounces it).' : 'Left thumb: drive and steer. WINGS: deploy wings. BRAKE: slow down. TAG: use your gear (Plasma Tag to start). ZORB: ride in a ball (HOP bounces it).'
}
/**
 * The few controls worth showing over the game right after Play. The card sits in a corner
 * and must not compete with the first look at the vehicle, the road and the volcano, so
 * this is two lines; ? opens the full list from `vehicleHelp` and `cameraHelp`.
 */
/** On a desktop the first click captures the cursor; after that the mouse looks round. */
const MOUSE_LOOK = 'Click, then move the mouse to look round · Esc: release'
/** The last line on a keyboard: the number keys pick gear (when there is a choice) and Y opens Chat. */
const KEYS_LINE = (gear: boolean) => gear ? 'Number keys: choose gear · Y: Chat' : 'Y: Chat'
export function quickHelp(kind: VehicleKind, touch = false, gear = false, config?: number): string[] {
  if (touch && kind === 'rey') return ['Push fully to sprint · JUMP twice to flip · TUCK + LEFT or RIGHT to cartwheel · BOARD to ride · DIVE or RISE to swim']
  if (touch) return [kind === 'jet' ? 'Hold THR + to lift off' : kind === 'hovercraft' ? 'Left thumb: thrust, reverse and turn' : 'Left thumb: drive and steer']
  if (kind === 'jet') return ['Hold E to lift off · Q: come down', 'W / S: pitch · A / D: bank · Space: hover or cruise', MOUSE_LOOK, KEYS_LINE(gear)]
  if (kind === 'hovercraft') return [hoverDriveHelp() + ' · Space: hop · Shift: brake', MOUSE_LOOK, KEYS_LINE(gear)]
  if (kind === 'cyber') {
    const cfg = activeConfigFor(kind, config)
    if (cfg === 0) return ['WASD or arrows: drive · Shift: brake or air lift · Z: zorb ball · L or click: Plasma Tag', 'Space: lift · W + Space: boost · S + Space: air brake', 'Air: W / S pitch · A / D roll · Q / E yaw', MOUSE_LOOK, KEYS_LINE(gear)]
    if (cfg === 2) return ['WASD or arrows: drive · Q / E: crab walk · Shift: brake', 'Z: zorb ball (Space hops) · L or click: Plasma Tag', MOUSE_LOOK, KEYS_LINE(gear)]
    return ['WASD or arrows: drive · Shift: brake', 'Z: zorb ball (Space hops) · L or click: Plasma Tag', MOUSE_LOOK, KEYS_LINE(gear)]
  }
  if (kind === 'omega') return ['WASD or arrows: drive · Q / E: crab steer', 'Space: 4-panel roof · Shift: brake · Z: zorb ball (Space hops)', MOUSE_LOOK, KEYS_LINE(gear)]
  if (kind === 'rey') return ['WASD to walk · Shift to sprint · Z to toggle the hoverboard', 'Space to jump · C to tuck · Q / E to strafe or dive and rise in water', MOUSE_LOOK, KEYS_LINE(gear)]
  return ['WASD or arrows: drive · Shift: brake', 'Space: wings · L or click: Plasma Tag', MOUSE_LOOK, KEYS_LINE(gear)]
}
/** Words a key name is made of: single keys, named keys and the joins between them. */
const KEY_WORDS = new Set(['or', 'and', 'to', 'WASD', 'arrows', 'Space', 'Shift', 'Esc', 'Enter', 'Number', 'keys', 'click', 'Click', 'Right', 'right', 'left', 'mouse', 'Wheel', 'wheel'])
const SINGLE_KEY_RE = /^[A-Z0-9?+\-−/]$/
/** True when the text before a colon names keys ("L or click", "W / S"), not a gear or a mode ("Grapple"). */
export function namesKeys(text: string): boolean {
  let start = 0
  const len = text.length
  while (start <= len) {
    let end = text.indexOf(' ', start)
    if (end < 0) end = len
    const w = text.slice(start, end)
    if (!SINGLE_KEY_RE.test(w) && !KEY_WORDS.has(w)) return false
    if (end === len) break
    start = end + 1
  }
  return true
}
/**
 * One line of help, split into what to press and what it does. Each " · " part that reads
 * "keys: action" gives its keys as a key glyph (a bright <kbd>, the same form as the left
 * column's, hud-column.css) followed by the action; anything else stays plain text.
 */
export function helpParts(line: string): Array<{ keys?: string; text: string }> {
  const parts = line.split(' · ')
  const out: Array<{ keys?: string; text: string }> = new Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const at = part.indexOf(': ')
    out[i] = at > 0 && namesKeys(part.slice(0, at)) ? { keys: part.slice(0, at), text: part.slice(at + 2) } : { text: part }
  }
  return out
}
/**
 * A lone capital letter in a plain part of a help line ("Hold E to lift off", "in flight E /
 * Q", "A / D roll") is a key. A and I are keys only beside a "/" join; elsewhere they are
 * words. A letter joined to a word ("D-pad") is not a key.
 */
const LONE_KEY_G = /(?<![\w-])([B-HJ-Z]|[AI](?= \/ )|(?<=\/ )[AI])(?![\w-])/g
export function inlineParts(text: string): Array<{ key?: string; text?: string }> {
  const pieces = text.split(LONE_KEY_G)
  const out: Array<{ key?: string; text?: string }> = []
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]
    if (!piece) continue
    out.push(i % 2 ? { key: piece } : { text: piece })
  }
  return out
}
export function inlineKeys(text: string): Node[] {
  const parts = inlineParts(text)
  const out: Node[] = new Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    out[i] = p.key !== undefined ? keycap(p.key) : document.createTextNode(p.text!)
  }
  return out
}
export function renderHelp(element: HTMLElement, kind: VehicleKind, touch = false, quick = false, gear = false, hoverSub = false, config?: number): void {
  const lines = quick ? quickHelp(kind, touch, gear, config) : touch ? [touchHelp(kind, hoverSub, config), ...(gear ? offeredGearHelp(gearTouchHelp) : [])] : [...vehicleHelp(kind, hoverSub, config), ...(gear ? offeredGearHelp(gearHelp) : []), `${keyFor('horn')}: hold to sound the horn`, chatHelp, ...cameraHelp.filter(line => kind !== 'rey' || !line.startsWith('C:'))]
  const frag = document.createDocumentFragment()
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]
    const line = document.createElement('div')
    // Touch has no keys: its lines stay plain text.
    if (touch) line.textContent = text
    else fillHelpLine(line, text)
    frag.append(line)
  }
  element.replaceChildren(frag)
}
/** Fill an element with one help line, its keys as key glyphs. */
export function fillHelpLine(element: HTMLElement, text: string): void {
  const frag = document.createDocumentFragment()
  const parts = helpParts(text)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (i) frag.append(' · ')
    if (part.keys) frag.append(...shortcut(part.keys), ' ')
    frag.append(...inlineKeys(part.text))
  }
  element.replaceChildren(frag)
}
