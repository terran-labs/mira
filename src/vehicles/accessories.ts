/**
 * Accessories: the optional states a player can switch on the vehicle they drive, for the
 * HUD's accessory controls (src/ui/AccessoryControls.ts). One registry, keyed by vehicle
 * kind: a new vehicle, or a new switch on an old one, is one entry here and appears in the
 * HUD with its key, its state and a click target, with no UI code to write.
 *
 * Each entry only reads what the vehicle and the input already expose and switches the same
 * input state its key does, so a key press, a click and a touch button always agree.
 */
import type { Input, InputState } from '../core/Input'
import type { VehicleKind } from './index'
import { zorbSpeed } from './zorb'

/** What a vehicle exposes that accessories read. Every field is optional: a vehicle without wings has no wingState. */
export interface AccessoryVehicle {
  readonly kind: string
  /** True while the Zorb ball is out. */
  readonly zorbed?: boolean
  /** The buggy's wings, 0 folded to 1 open; between the two while moving. */
  readonly wingState?: number
  /** True while Flip upright can act and is offered (Vehicle.canFlip). */
  readonly canFlip?: boolean
  /** True while Lift me out can act and is offered (Vehicle.canLift). */
  readonly canLift?: boolean
  /** True on Cyber configs equipped with cold-gas thrusters (disabled on Leviathan 6x6). */
  readonly hasThrusters?: boolean
  /** Cold-gas tank level 0..1. */
  readonly thrusterFuel?: number
  /** Current cold-gas output 0..1. */
  readonly thrusterActive?: number
  /** Omega 4-panel sky roof state, 0 closed to 1 open. */
  readonly roofOpen?: number
  /** Omega smoothed crab-steer level, -1 to 1. */
  readonly crabLevel?: number
  /** Cyber Tracks crab walk (Q or E held on the ground): capability and active state. */
  readonly hasCrabToggle?: boolean
  /** True while a rider is waving (Vehicle.waving). */
  readonly waving?: boolean
  readonly crabWalk?: boolean
}

/** An accessory's state this frame. Written into a reused object: reading allocates nothing. */
export interface AccessoryState {
  /** On reads bright; off reads quiet. */
  on: boolean
  /** The state in a word: Open, Closed, Hover, Flight, On, Off. */
  value: string
  /** 0 to 1 while changing between states (wings unfolding), else -1. */
  moving: number
  /**
   * A tank or charge level 0..1 drawn as a ring round the row's node (Cyber's cold-gas tank
   * refilling), or -1 for none. Optional: rows without a gauge never set it.
   */
  level?: number
  /** Why it cannot be switched right now, in a word or two, shown dimmed; empty when it can. The
   * accessory's `reasons` gives the full sentence for the tooltip. */
  unavailable: string
}

export interface Accessory {
  /** Stable id: 'zorb', 'wings', 'flight'. */
  readonly id: string
  /** Its name in the HUD. */
  readonly name: string
  /** The key cap shown, and the KeyboardEvent.code that switches it. */
  readonly cap: string
  readonly code: string
  /** One line for a tooltip and screen readers. */
  readonly title: string
  /** The full sentence for each short `unavailable` reason. */
  readonly reasons?: Readonly<Record<string, string>>
  read(vehicle: AccessoryVehicle, input: InputState, out: AccessoryState): AccessoryState
  /** Switch it exactly as the key does. */
  toggle(input: Input): void
  /** Shown only while this is true; always shown without it. */
  shown?(vehicle: AccessoryVehicle): boolean
  /** Held rather than switched: a pointer on its row holds it as the key would, and `toggle` is one short press of it. */
  hold?(input: Input, down: boolean): void
  /** It makes its own sound, so its row plays no interface click on top (the horn). */
  readonly quiet?: boolean
}

/** Ride inside a ball (src/vehicles/zorb.ts). Every vehicle has it; a world can turn it off. */
export const ZORB: Accessory = {
  id: 'zorb', name: 'Zorb', cap: 'Z', code: 'KeyZ', title: 'Zorb: ride inside a ball. Z switches it.', reasons: { 'Off here': 'This world has Zorb mode turned off.' },
  read(_vehicle, input, out) {
    out.on = input.zorb; out.value = input.zorb ? 'On' : 'Off'; out.moving = -1
    out.unavailable = zorbSpeed.value > 0 ? '' : 'Off here'
    return out
  },
  toggle(input) { input.toggleZorb() },
}

/** The special toggle (Space): the same flip the key makes in src/core/Input.ts. */
const flipSpecial = (input: Input): void => { input.pressSpecial() }

/** The buggy's wings: Space opens and folds them; they animate between the two. */
export const WINGS: Accessory = {
  id: 'wings', name: 'Wings', cap: 'Space', code: 'Space', title: 'Wings: open them to glide and fly. Space switches them.', reasons: {},
  read(vehicle, input, out) {
    const special = input.special
    const state = vehicle.wingState ?? (special ? 1 : 0)
    // Inside the Zorb the wings are stowed and read off; Space closes the ball and opens them.
    out.on = special && !input.zorb
    out.moving = state > 0 && state < 1 ? state : -1
    out.value = out.moving >= 0 ? (special ? 'Opening' : 'Folding') : out.on ? 'Open' : 'Folded'
    // Inside the Zorb, Space closes the ball and opens the wings (Input.pressSpecial).
    out.unavailable = ''
    return out
  },
  toggle: flipSpecial,
}

/** The jet: Space switches between hovering and forward flight (Jet.hoverMode). */
export const FLIGHT: Accessory = {
  id: 'flight', name: 'Flight', cap: 'Space', code: 'Space', title: 'Jet mode: hover in place or fly forward. Space switches it.', reasons: {},
  read(vehicle, input, out) {
    out.on = input.special && !input.zorb; out.value = out.on ? 'Flight' : 'Hover'; out.moving = -1
    out.unavailable = ''
    return out
  },
  toggle: flipSpecial,
}

/**
 * Flip upright (U): the player's own way back onto the wheels from a side or a roof, in lava
 * and water too, where the game no longer rights a vehicle by itself (the owner's rule of
 * 18 November 2026, AGENTS.md). An action, not a switch, offered only while it can act.
 */
export const FLIP: Accessory = {
  id: 'flip', name: 'Flip', cap: 'U', code: 'KeyU', title: 'Flip upright: set the vehicle back on its wheels where it is. U, while it lies on its side or roof.',
  read(_vehicle, _input, out) {
    out.on = false; out.value = 'Ready'; out.moving = -1; out.unavailable = ''
    return out
  },
  toggle(input) { input.requestFlip() },
  shown: vehicle => Boolean(vehicle.canFlip),
}

/** The horn (#847): a two-tone horn in the key of the music. Every vehicle has one. */
export const HORN: Accessory = {
  id: 'horn', name: 'Horn', cap: 'T', code: 'KeyT', quiet: true, title: 'Horn: two tones, in key with the music. It sounds while you hold T, or your finger on your vehicle.',
  read(_vehicle, _input, out) {
    out.on = false; out.value = 'Ready'; out.moving = -1; out.unavailable = ''
    return out
  },
  toggle(input) { input.pressHorn('row'); input.releaseHorn('row') },
  hold(input, down) { if (down) input.pressHorn('row'); else input.releaseHorn('row') },
}

/**
 * Lift me out (U, #542): the way out of ground shaped shut around the player, whom the game never
 * moves by itself. Offered only while there is no way to drive out (build/wayOut.ts).
 */
export const LIFT: Accessory = {
  id: 'lift', name: 'Lift me out', cap: 'U', code: 'KeyU', title: 'Lift me out: there is no way to drive out of here, so fly the vehicle over the bank to open ground. U.',
  read: FLIP.read,
  toggle(input) { input.requestFlip() },
  shown: vehicle => Boolean(vehicle.canLift),
}

/**
 * Cold-gas thrusters on Cyber (Standard, Baja Knobby, Tracks; disabled on 6x6 Leviathan).
 * Shown only while equipped; E fires launch lift, Q trims in flight or boosts on ground,
 * and WASD steers the thrust vector.
 */
export const COLD_GAS: Accessory = {
  id: 'thrusters', name: 'Thrusters', cap: 'Space', code: 'Space',
  title: 'Cold-gas thrusters: hold Space to pop up, W + Space to boost. In the air: Space nose boost, Shift belly lift, W / S pitch, A / D yaw, Q / E roll. The ring is the tank, refilling when nothing fires.',
  read(vehicle, input, out) {
    const active = (vehicle.thrusterActive ?? 0) > 0 && !input.zorb
    const rawFuel = vehicle.thrusterFuel
    const tank = typeof rawFuel === 'number' && Number.isFinite(rawFuel) ? Math.max(0, Math.min(1, rawFuel)) : 1
    const fuel = Math.round(tank * 100)
    out.on = active
    out.value = active ? 'Firing' : fuel >= 100 ? 'Ready' : `${fuel}%`
    out.moving = -1
    // A coarse step keeps the ring's writes to a few a second while it refills.
    out.level = Math.round(tank * 50) / 50
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle() { /* Hold Space; the row is a live gauge and key hint. */ },
  shown: vehicle => Boolean(vehicle.hasThrusters),
}

/** Omega 4-panel removable sky roof (Space): opens and stows the four roof panels. */
export const OMEGA_ROOF: Accessory = {
  id: 'roof', name: 'Roof', cap: 'Space', code: 'Space',
  title: 'Sky roof: take off or refit the four roof panels. Space switches it.',
  read(vehicle, input, out) {
    const special = input.special
    const state = vehicle.roofOpen ?? (special ? 1 : 0)
    out.on = special && !input.zorb
    out.moving = state > 0 && state < 1 ? state : -1
    out.value = out.moving >= 0 ? (special ? 'Opening' : 'Closing') : out.on ? 'Off' : 'On'
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle: flipSpecial,
}

/** Omega 4-wheel crab steer hint (Q / E). */
export const OMEGA_CRAB: Accessory = {
  id: 'crab', name: 'Crab', cap: 'E', code: 'KeyE',
  title: 'Crab steer: hold Q or E to turn every wheel together and drive diagonally.',
  read(vehicle, input, out) {
    const level = Math.abs(vehicle.crabLevel ?? input.w ?? 0)
    out.on = level > 0.05 && !input.zorb
    out.value = out.on ? ((vehicle.crabLevel ?? input.w) > 0 ? 'Right' : 'Left') : 'Ready'
    out.moving = -1
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle() { /* Hold Q or E directly; row acts as a live status & key hint. */ },
}

/** Cyber Tracks 4-track diagonal crab walk: hold Q or E on the ground (Space is the thrusters). */
export const CYBER_CRAB: Accessory = {
  id: 'crab', name: 'Crab', cap: 'E', code: 'KeyE',
  title: '4-track crab walk: hold Q or E on the ground and steer with A / D; all four tracks turn together and the truck drives diagonally.',
  read(vehicle, input, out) {
    const on = Boolean(vehicle.crabWalk) && !input.zorb
    out.on = on
    out.value = on ? 'On' : 'Off'
    out.moving = -1
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle() { /* Hold Q or E directly; the row is a live status and key hint. */ },
  shown: vehicle => Boolean(vehicle.hasCrabToggle),
}

const REY_BOARD: Accessory = {
  id: 'hoverboard',
  name: 'Board',
  cap: 'Space',
  code: 'Space',
  title: 'Energy hoverboard: toggle gliding hoverboard mode (auto-deploys for maglev cliff landings).',
  read(_vehicle, input, out) {
    out.on = input.special && !input.zorb
    out.value = input.zorb ? 'Stowed' : input.special ? 'Active' : 'On foot'
    out.level = -1
    out.moving = -1
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle: flipSpecial,
}

/**
 * Rey's wave (N): an action, not a switch. It raises a hand for a moment and every player in
 * the room sees it (#889). It is only a pose: it never moves or slows the rider.
 */
const REY_WAVE: Accessory = {
  id: 'wave', name: 'Wave', cap: 'N', code: 'KeyN',
  title: 'Wave: raise a hand to say hello. Everyone nearby sees it. N waves.',
  reasons: { 'In Zorb': 'There is no room to wave inside the Zorb.' },
  read(vehicle, input, out) {
    out.on = Boolean(vehicle.waving)
    out.value = out.on ? 'Waving' : 'Ready'
    out.level = -1
    out.moving = -1
    out.unavailable = input.zorb ? 'In Zorb' : ''
    return out
  },
  toggle(input) { input.requestWave() },
}

const DEFAULT_ACCESSORIES: readonly Accessory[] = [ZORB, HORN, FLIP, LIFT]
const BUGGY_ACCESSORIES: readonly Accessory[] = [WINGS, ZORB, HORN, FLIP, LIFT]
const CYBER_ACCESSORIES: readonly Accessory[] = [COLD_GAS, CYBER_CRAB, ZORB, HORN, FLIP, LIFT]
const OMEGA_ACCESSORIES: readonly Accessory[] = [OMEGA_ROOF, OMEGA_CRAB, ZORB, HORN, FLIP, LIFT]
const REY_ACCESSORIES: readonly Accessory[] = [REY_BOARD, REY_WAVE, ZORB, HORN, FLIP, LIFT]

/**
 * The registry: each vehicle kind's accessories, in the order the HUD lists them. Kinds not
 * listed (or added later without an entry) still get Zorb.
 */
export const ACCESSORIES: Readonly<Record<VehicleKind, readonly Accessory[]>> = {
  buggy: BUGGY_ACCESSORIES,
  'buggy-syn3h': BUGGY_ACCESSORIES,
  'buggy-classic': BUGGY_ACCESSORIES,
  jet: [FLIGHT, ZORB, HORN, FLIP, LIFT],
  hovercraft: DEFAULT_ACCESSORIES,
  tank: DEFAULT_ACCESSORIES,
  cyber: CYBER_ACCESSORIES,
  omega: OMEGA_ACCESSORIES,
  rey: REY_ACCESSORIES,
}

/** The accessories of a vehicle, by its kind. */
export function accessoriesOf(kind: string): readonly Accessory[] {
  return (ACCESSORIES as Record<string, readonly Accessory[]>)[kind] ?? DEFAULT_ACCESSORIES
}

export const newAccessoryState = (): AccessoryState => ({ on: false, value: '', moving: -1, level: -1, unavailable: '' })
