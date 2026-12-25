/**
 * The lobby camera at rest (the owner, 16 November 2026): a closer default view, and when the
 * player lets go, a very slow, smooth return of both the tilt and the zoom to that view, in one
 * motion, starting only after a few seconds without input and yielding at once to any new drag,
 * pinch or wheel. The heading the player dragged to is kept: only the existing slow drift turns it.
 *
 * The return is a critically damped spring (Galaxy.ts springStep): it starts from rest and lands
 * without overshoot, so it has no visible start or stop. Its time is the time to settle within
 * 1% of the way: for a critically damped spring that is about 6.6 / omega.
 */
import { defineParam } from '../../../shared/params'

const P = { group: 'Graphics', scope: 'client' } as const
/** The default view's distance as a share of the fitted one: below 1 is closer. Desktop and landscape. */
export const lobbyZoom = defineParam({ ...P, id: 'lobby.zoom', lobbyGroup: 'Camera', label: 'Lobby default zoom (share of the whole-system distance)', default: 0.6, min: 0.4, max: 1.5, step: 0.01 })
/** The same on a phone held upright, where the wordmark and the inner planets must stay on screen. */
export const lobbyZoomPortrait = defineParam({ ...P, id: 'lobby.zoomPortrait', lobbyGroup: 'Camera', label: 'Lobby default zoom on a portrait phone', default: 0.68, min: 0.4, max: 1.5, step: 0.01 })
export const detailsPanShare = defineParam({ ...P, id: 'lobby.detailsPanShare', lobbyGroup: 'Camera', label: 'Galaxy pan as a share of the open details panel height', default: 0.12, min: 0, max: 0.3, step: 0.01 })
/**
 * With a planet card open, the wordmark and the worlds stand as one group in the room above the
 * card. This is the share of that room's spare height left above the wordmark: 0.5 centres the
 * group, so the band above the name matches the band between the worlds and the card (#1030). It
 * replaced a fixed lift of 22% of the screen's height (#779), which knew neither the wordmark's
 * height nor the card's and stood the group against the top of a tall window with a wide empty
 * band above the card (the owner, 24 December 2026, at 1782 by 1036).
 */
export const detailsBalance = defineParam({ ...P, id: 'lobby.detailsBalance', lobbyGroup: 'Camera', label: 'Planet card open: share of the spare room left above the wordmark (0.5 centres the name and worlds above the card)', default: 0.5, min: 0.2, max: 0.8, step: 0.01 })
/** Seconds for lobby camera framing, selection, and pan transitions to settle within 1% on a C2 spring (#779). */
export const cameraEaseTime = defineParam({ ...P, id: 'lobby.cameraEaseTime', lobbyGroup: 'Camera', label: 'Lobby camera: seconds to glide smoothly between views', default: 1.55, min: 0.4, max: 4, step: 0.05 })
/** Seconds without input before the view starts back to its default. */
export const returnDelay = defineParam({ ...P, id: 'lobby.returnDelay', lobbyGroup: 'Camera', label: 'Lobby view: seconds before it returns to rest', default: 4, min: 0, max: 60, step: 0.5 })
/**
 * Let go, and the tilt returns to the resting view's at once, on the rotation's own time (the owner,
 * 25 November 2026: "much faster than it currently does ... at around the same rate that the
 * current rotational drag spins down"): its time constant is this ratio times the coast's (SWING.coast).
 */
export const pitchReturn = defineParam({ ...P, id: 'lobby.pitchReturn', lobbyGroup: 'Camera', label: 'Lobby view: tilt return time as a share of the spin-down', default: 1, min: 0.25, max: 4, step: 0.05 })
/** Seconds the return takes to settle (within 1%). */
export const returnTime = defineParam({ ...P, id: 'lobby.returnTime', lobbyGroup: 'Camera', label: 'Lobby view: seconds to return to rest', default: 25, min: 1, max: 90, step: 1 })

/**
 * How much light the planets' night sides catch (the owner, 17 November 2026: the camera looks
 * toward the sun, so the dark side faces the viewer and its detail should read up close). A
 * soft cool fill from the camera's side, as starlight and light reflected off the system would
 * give, plus a slightly wider terminator; the day side is unchanged. 0 is the earlier shading.
 * The owner asked again on 16 December 2026 (#747) to read the detail of a night side facing
 * the camera, with the fill lifting dark albedo more than bright so Mire reads like Tropic. On
 * 17 December 2026 the owner found the dark sides too bright: the default is now 1.5, the midpoint
 * of the shading before (0.075 at 1) and after (0.225 x 2, times the dark lift) that change. The
 * shader's fill is (0.025 + 0.15 x lift) per unit of this setting (Galaxy.ts).
 */
/**
 * Portrait screens are narrow and tall: squeeze the drawn orbits along the screen's width so
 * the whole lap fits without zooming out, keeping every globe its true size (#747, 16 December
 * 2026: planets on a phone were too small to read their terrain). 0 draws portrait as landscape.
 */
export const portraitSqueeze = defineParam({ ...P, id: 'lobby.portraitSqueeze', lobbyGroup: 'Planets', label: 'Lobby on a portrait screen: fit orbits to the width (0 off)', default: 1, min: 0, max: 1, step: 1 })
/**
 * The view while a world's card is open (#747, the owner, 16 December 2026: "flatten the
 * galactic plane out more, and potentially even rotate it a bit if other planets are blocking the
 * selected planet"). Chosen once when a world is selected, eased to, and eased back on close.
 */
export const selectFraming = defineParam({ ...P, id: 'lobby.select.framing', lobbyGroup: 'Camera', label: 'Selected world: frame the view (0 leaves the view alone)', default: 1, min: 0, max: 1, step: 1 })
export const selectPitch = defineParam({ ...P, id: 'lobby.select.pitch', lobbyGroup: 'Camera', label: 'Selected world: view tilt above the plane (rad)', default: 0.16, min: 0.04, max: 0.6, step: 0.01 })
export const selectZoom = defineParam({ ...P, id: 'lobby.select.zoom', lobbyGroup: 'Camera', label: 'Selected world: distance (share of the overview distance)', default: 1, min: 0.6, max: 1.4, step: 0.02 })
export const selectYawMax = defineParam({ ...P, id: 'lobby.select.yawMax', lobbyGroup: 'Camera', label: 'Selected world: largest turn to clear a blocked world (rad)', default: 0.35, min: 0, max: 1, step: 0.05 })
/**
 * The seat (#1030, the owner, 24 December 2026: "When a planet is open, I think we should continue
 * slowly rotating it into an advantageous position where it's near enough to the camera to get a
 * great look without being like frontend center and blocking the sun ... Ensure any ongoing
 * transitions are extremely slow and smooth and graceful."). With a card open the view makes one
 * slow turn until the open world stands on the near side of the Sun, this far round from straight
 * in front of it, on whichever side is nearer. The worlds keep circling and the view keeps turning
 * with them, so the world then stays seated. lobby.select.yawMax is how far from the seat the view
 * may stand to clear a crowded lap.
 */
export const selectSeatAngle = defineParam({ ...P, id: 'lobby.select.seatAngle', lobbyGroup: 'Camera', label: 'Selected world: its seat, round from straight in front of the Sun (rad)', default: 0.75, min: 0.3, max: 1.3, step: 0.05 })
/** The turn's top speed, as a share of the worlds' own turn round the Sun. 0 leaves the world where it stands. */
export const selectSeatSpeed = defineParam({ ...P, id: 'lobby.select.seatSpeed', lobbyGroup: 'Camera', label: 'Selected world: speed of the turn to its seat (share of the orbits\' own; 0 off)', default: 1, min: 0, max: 1, step: 0.05 })
/**
 * The other seat (#1030). The seats mirror each other but the worlds beside them do not, so a
 * world's lap can be crowded at one seat and clear at the other, the same way at every moment of
 * the lap. Counted on 24 December 2026 by the lobby's own heading rule, as openings with no clear
 * heading: on a 390 by 844 phone 108 of 1344 at the nearer seat alone and none with this, and with
 * a seventh world 132 of 1536 and none. When nothing is clear within lobby.select.yawMax of the
 * nearer seat the heading choice looks round the other one and takes it if it clears: a longer
 * turn, up to half a lap, at the same slow pace. 0 keeps to the nearer seat.
 */
export const selectSeatOther = defineParam({ ...P, id: 'lobby.select.seatOther', lobbyGroup: 'Camera', label: 'Selected world: take its other seat when the nearer one is crowded (0 off)', default: 1, min: 0, max: 1, step: 1 })
/** Seconds the turn takes to gather its top speed, and as gently to stop. */
export const selectSeatEase = defineParam({ ...P, id: 'lobby.select.seatEase', lobbyGroup: 'Camera', label: 'Selected world: seconds for the turn to its seat to gather speed', default: 6, min: 1, max: 20, step: 0.5 })

/**
 * The turn of the view, rad, that stands a world at its nearer seat, the shorter way round.
 * `bearing` is the world's angle round the Sun from the camera's own side: 0 straight in front of
 * the Sun, positive to the right of it, pi behind it. The seats are `seat` either side of 0.
 */
export function seatTurn(bearing: number, seat: number): number {
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
  const right = wrap(bearing - seat), left = wrap(bearing + seat)
  return Math.abs(right) <= Math.abs(left) ? right : left
}
/** The turn to the other seat, the one seatTurn does not take, the shorter way round to it. */
export function seatOtherTurn(bearing: number, seat: number): number {
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
  const right = wrap(bearing - seat), left = wrap(bearing + seat)
  return Math.abs(right) <= Math.abs(left) ? left : right
}

/**
 * One step of the slow turn to the seat: what to turn in `dt` seconds and the speed after it, with
 * `remaining` rad still to go (signed) at `speed` rad/s (signed). The speed changes by at most
 * `rate / ease` a second, never passes `rate`, and is held under what can still stop at the seat
 * with that same gentle braking, so the turn ends exactly there and at rest. A speed carried the
 * other way (a switch to another world mid-turn) is braked through zero the same way.
 */
export function seatGlideStep(remaining: number, speed: number, rate: number, ease: number, dt: number): { turn: number; speed: number } {
  if (!(rate > 0) || !(dt > 0)) return { turn: 0, speed: rate > 0 ? speed : 0 }
  const accel = rate / Math.max(0.1, ease), step = accel * dt, left = Math.abs(remaining), way = remaining < 0 ? -1 : 1
  // At the seat with no more speed than a landing leaves: it stays, and that little runs out.
  if (left < 1e-9 && Math.abs(speed) <= 2 * step) return { turn: remaining, speed: Math.abs(speed) <= step ? 0 : speed - Math.sign(speed) * step }
  // The speed from which slowing by one step a frame covers just what is left, so the last
  // frames arrive without passing the seat at any frame rate.
  const want = way * Math.min(rate, Math.sqrt(2 * accel * left + step * step / 4) - step / 2)
  const next = speed + Math.max(-step, Math.min(step, want - speed))
  const turn = next * dt
  // The last step lands on the seat. A turn too fast to stop there (another world opened, its
  // seat close by) passes it and comes back, slowing all the way: never a dead stop.
  if (turn * way >= left && Math.abs(next) <= 2 * step) return { turn: remaining, speed: next }
  return { turn, speed: next }
}
export const nightSide = defineParam({ ...P, id: 'lobby.nightSide', lobbyGroup: 'Planets', label: 'Lobby planets: night side light (0 as before)', default: 1.5, min: 0, max: 3, step: 0.05 })

/** The spring's rate for a settle time: critically damped, 1% left after about 6.6 / omega. */
export const returnOmega = (seconds: number) => 6.64 / Math.max(0.1, seconds)

/** What the open card's column measures before any pan, in host pixels (#1030). */
export interface DetailsColumn {
  /** The upper inset the wordmark may not pass. */
  usableTop: number
  /** The wordmark's ink top above the Sun: with a card open the two move as one. */
  markAbove: number
  sunY: number
  /** The worlds' lowest reach below the Sun as drawn, with room for a name under it. */
  sceneBelow: number
  /** The card's resting top. */
  cardTop: number
}

/**
 * The upward pan that stands the group (wordmark over the Sun over the worlds) in the room between
 * the upper inset and the card's top, with `share` of the spare height above the wordmark and the
 * rest between the worlds and the card. Every term is measured, so it holds at any window size.
 * Where the group is taller than the room the spare height is negative and split the same way; the
 * clearances in lobbyDetailsPan then decide. 0 when the Sun already stands at or above its place:
 * the pan never lowers the scene.
 */
export function lobbyDetailsBalancePan(column: DetailsColumn, share = detailsBalance.value): number {
  const { usableTop, markAbove, sunY, sceneBelow, cardTop } = column
  const spare = cardTop - usableTop - markAbove - sceneBelow
  return Math.max(0, sunY - (usableTop + share * spare + markAbove))
}

/**
 * Make room for the details card without pushing the globes into the wordmark or safe area.
 * `balance` is the pan that balances the column (lobbyDetailsBalancePan); the scene always clears
 * the card's resting top, and never rises past the room under the wordmark.
 */
export function lobbyDetailsPan(height: number, panelTop: number, sceneTop: number, sceneBottom: number,
  usableTop: number, markHeight: number, sideRail: boolean, balance = 0): number {
  const breathingRoom = Math.max(0, height - panelTop) * detailsPanShare.value
  const panelClearance = sideRail ? 0 : Math.max(sceneBottom + 24 - panelTop, balance)
  // The name sits halfway from the upper inset to the highest visible limb.
  const headroom = sceneTop - usableTop - markHeight - 12
  return Math.max(0, Math.min(headroom, Math.max(breathingRoom, panelClearance)))
}

export function lobbyDetailsWordmarkY(unpannedY: number, pan: number, usableTop: number, markHeight: number): number {
  return pan > 0 ? Math.max(usableTop + markHeight / 2, unpannedY - pan / 2) : unpannedY
}
