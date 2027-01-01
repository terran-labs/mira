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
/** Minimum upward shift of the Sun and system when a bottom planet banner is open (share of screen height, #779, #1273). */
export const detailsLiftMin = defineParam({ ...P, id: 'lobby.detailsLiftMin', lobbyGroup: 'Camera', label: 'Galaxy minimum upward shift when a planet card is open (share of screen height)', default: 0.16, min: 0, max: 0.35, step: 0.01 })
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
 * give. It is the floor that sunlight rises from: full in deep night, fading as the sun comes up
 * by the sun's own curve, gone under the sun overhead (#1057). 0 is no fill.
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
export const nightSide = defineParam({ ...P, id: 'lobby.nightSide', lobbyGroup: 'Planets', label: 'Lobby planets: night side light (0 none)', default: 1.5, min: 0, max: 3, step: 0.05 })
/**
 * Extra light on the night side of the world being dived into, in lobby.nightSide's own units,
 * on top of it (the owner, 24 December 2026, #1082, asked whether a dive onto a planet's night
 * side should be a little brighter: "Lift the night side a little"). The dive flies to the landing
 * site whatever its hour. At midnight no ground in view has the sun, and the resting fill, set for
 * a world seen as a disc beside its lit half, left a screen of near black: the picture's mean
 * light fell to about a third of a noon dive's. Starlight on the surface, so land, coast and cloud
 * keep their own colours; never a flat brightening. 0 is the dive as it was.
 */
export const diveNight = defineParam({ ...P, id: 'lobby.diveNight', lobbyGroup: 'Planets', label: 'Lobby planets: extra night side light while diving in (0 none)', default: 1.5, min: 0, max: 4, step: 0.05 })
/** Where along the flight (0 to 1) the dive's night light starts, and how long it takes to come up. */
const DIVE_NIGHT_FROM = 0.4, DIVE_NIGHT_RISE = 0.3
/** The sun's height over the landing site (the cosine of its angle from overhead) at and above which a dive gets none, and the span below it over which the light comes in. */
export const DIVE_NIGHT_DAY = 0.25, DIVE_NIGHT_SPAN = 0.3
const fifth = (t: number) => { t = Math.min(1, Math.max(0, t)); return t * t * t * (t * (t * 6 - 15) + 10) }
/**
 * The share of lobby.diveNight in force: `flight` is how far through the flight to the world the
 * view is (0 leaving the lobby's view, 1 in the world's air), `siteSun` the sun's height over the
 * landing site. It is exactly 0 until the flight is well under way, so the lobby at rest and a
 * selected world are as they were, and exactly 0 for a site in daylight, so a dive by day is the
 * same picture as before. Both ramps are smooth to their second derivative: nothing steps.
 */
export function diveNightShare(flight: number, siteSun: number): number {
  if (!Number.isFinite(flight) || !Number.isFinite(siteSun)) return 0
  return fifth((flight - DIVE_NIGHT_FROM) / DIVE_NIGHT_RISE) * fifth((DIVE_NIGHT_DAY - siteSun) / DIVE_NIGHT_SPAN)
}
/** How fast the dive's night light goes once no flight carries it, per second: the rate the dive's own light fades at. */
export const DIVE_NIGHT_FADE = 1.5
/**
 * The share a frame after a flight has ended or been cut short (a failed entry, a lost context,
 * a panel opening over the dive): it only ever falls, by no more than the fade allows in that
 * frame, so the world on screen never steps darker (#1082).
 */
export function diveNightFade(share: number, seconds: number): number {
  if (!Number.isFinite(share) || !Number.isFinite(seconds)) return 0
  return Math.max(0, Math.min(1, share) - DIVE_NIGHT_FADE * Math.max(0, seconds))
}

/** The spring's rate for a settle time: critically damped, 1% left after about 6.6 / omega. */
export const returnOmega = (seconds: number) => 6.64 / Math.max(0.1, seconds)

/** Make room for the details card without pushing the globes into the wordmark or safe area. */
export function lobbyDetailsPan(height: number, panelTop: number, sceneTop: number, sceneBottom: number,
  usableTop: number, markHeight: number, sideRail: boolean, alreadyLifted = 0): number {
  const breathingRoom = Math.max(0, height - panelTop) * detailsPanShare.value
  const desiredLift = sideRail ? 0 : Math.max(0, height * detailsLiftMin.value - Math.max(0, alreadyLifted))
  const panelClearance = sideRail ? 0 : Math.max(sceneBottom + 24 - panelTop, desiredLift)
  // The name sits halfway from the upper inset to the highest visible limb.
  const headroom = sceneTop - usableTop - markHeight - 12
  return Math.max(0, Math.min(headroom, Math.max(breathingRoom, panelClearance)))
}

export function lobbyDetailsWordmarkY(unpannedY: number, pan: number, usableTop: number, markHeight: number): number {
  return pan > 0 ? Math.max(usableTop + markHeight / 2, unpannedY - pan / 2) : unpannedY
}
