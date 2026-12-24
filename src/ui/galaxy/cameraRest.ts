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
 * Where the Sun stands with a planet card open, as a share of the way from the wordmark's lower edge
 * down to the card's top: 0.5 is midway (#1030). It replaced a fixed lift of 22% of the screen's
 * height (#779), which knew neither the wordmark's height nor the card's and stood the Sun under
 * the letters on a tall window (the owner, 24 December 2026, at 1782 by 1036).
 */
export const detailsBalance = defineParam({ ...P, id: 'lobby.detailsBalance', lobbyGroup: 'Camera', label: 'Planet card open: where the Sun sits between the wordmark and the card (0.5 midway)', default: 0.5, min: 0.3, max: 0.7, step: 0.01 })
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
export const nightSide = defineParam({ ...P, id: 'lobby.nightSide', lobbyGroup: 'Planets', label: 'Lobby planets: night side light (0 as before)', default: 1.5, min: 0, max: 3, step: 0.05 })

/** The spring's rate for a settle time: critically damped, 1% left after about 6.6 / omega. */
export const returnOmega = (seconds: number) => 6.64 / Math.max(0.1, seconds)

/** Room kept between the scene's lowest reach (label included) and the open card's top. */
export const CARD_SCENE_GAP = 12

/**
 * How far the open card rises from its resting place to sit centred in the free band below the
 * scene (#747). One rule for the host, which moves the card, and for the Sun's balance below.
 */
export function lobbyCardLift(cardTop: number, sceneBottom: number): number {
  return Math.max(0, Math.floor((cardTop - (sceneBottom + CARD_SCENE_GAP)) / 2))
}

/** What the open card's column measures before any pan, in host pixels from the top (#1030). */
export interface DetailsColumn {
  /** The upper inset the wordmark may not pass. */
  usableTop: number
  markHeight: number
  /** The wordmark's centre before the pan (wordmarkOverviewAnchor). */
  markCenter: number
  sunY: number
  /** The lowest the scene reaches over a whole lap, label room included. */
  sceneBottom: number
  /** The card's resting top, before its lift. */
  cardTop: number
}

/**
 * The upward pan that stands the Sun at `detailsBalance` of the way from the wordmark's lower edge
 * to the card's top, with all three where the pan leaves them: the Sun rises by the pan, the
 * wordmark by half of it down to its top inset (lobbyDetailsWordmarkY), and the card settles in
 * the band the scene frees (lobbyCardLift). Every term is measured, so the column holds at any
 * window size. The Sun's height above its goal only falls as the pan grows, so a bisection finds
 * it. 0 when the Sun already stands at or above the goal: the pan never lowers the scene.
 */
export function lobbyDetailsBalancePan(column: DetailsColumn, share = detailsBalance.value): number {
  const { usableTop, markHeight, markCenter, sunY, sceneBottom, cardTop } = column
  const below = (pan: number) => {
    const markBottom = lobbyDetailsWordmarkY(markCenter, pan, usableTop, markHeight) + markHeight / 2
    const top = cardTop - lobbyCardLift(cardTop, sceneBottom - pan)
    return sunY - pan - (markBottom + share * (top - markBottom))
  }
  if (!(below(0) > 0)) return 0
  let low = 0, high = Math.max(0, sunY - usableTop)
  if (below(high) > 0) return high
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2
    if (below(mid) > 0) low = mid
    else high = mid
  }
  return (low + high) / 2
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
