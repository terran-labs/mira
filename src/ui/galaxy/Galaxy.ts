/**
 * The galaxy: the lobby as a place. A sun, and one world per planet recipe in orbit round it.
 * Drag empty space to swing the view, pinch or scroll to move in and out, tap a world to inspect
 * it. One fragment shader traces the sun and the spheres, so there are no meshes, no
 * libraries and no images: each world is lit from where the sun really is, wears its real
 * generated map once that has been painted, and throws a shadow through the sun's shafts.
 *
 * The sun, shafts, flare and stars are terranlabs.com's (src/concepts/descent/PlanetGL.tsx there). Like the other
 * lobby graphics it draws at most thirty times a second, stops in a hidden tab, and gives
 * its WebGL context back when disabled.
 */
import { readGamepads } from '../../../shared/gamepad'
import type { LobbyPopulationSnapshot } from '../../../shared/lobbyPopulation'
import { currentHour, dayNow, effectiveDayLength, hourAt, planetDayLength, seasonOrbitTime, sunPath, surfaceObserver } from '../../world/sky/dayCycle'
import { solarCoordinates } from '../../world/sky/skyMath'
import { sunSpatialScale, sunTilt, sunTimeOfDay } from '../../world/sky/skyParams'
import { lunarLock } from '../../world/sky/dayParams'
import { enterCelestialSystem, spinForSolarHour } from '../../world/sky/ephemeris'
import { liquidSelected } from '../glassMaterial'
import { createGalaxyGlass, type GalaxyGlass } from './glassAdapter'
import { PresenceFeed, type Populations } from './presence'
import { FIELD_UNIT, LogoRenderer, type PixelRect } from '../brand/logoRenderer'
import { logoBudget, STILL_SECONDS } from '../brand/LogoMark'
import { metalUniforms } from '../brand/wordmarkMetal'
import {
  deepenWordmark, wordmarkDrawnShare, pitchWordmark, wordmarkCameraElevation, followWordmarkAnchor, liftPlacement, lobbyWordmarkWipe, placementOf, placeWordmark, poseView, raisePlacement,
  surfacePoint, wordmarkCrispPass, wordmarkCurvature, wordmarkGlobeWipe, wordmarkOverviewAnchor, wordmarkPlacement,
  wordmarkRise, wordmarkRiseToViewY, wordmarkSize, wordmarkSolid, LOBBY_MARK_LIMB_FEATHER,
  MARK_GLOBE_CLEARANCE, MARK_PLANE_FEATHER, WORDMARK_SCENE_GLSL, WordmarkRig, type Placement, type WordmarkBox, type WordmarkDisc,
} from '../brand/wordmarkScene'
import { getWordmarkStudy, stepWordmarkStudy, subscribeWordmarkStudy, WORDMARK_STUDY_REST, type WordmarkStudyBlend } from '../brand/wordmarkStudy'
import { HALO_FIELD_DENSITY, MARK_HALO_FADE_SPAN, MARK_HALO_REACH } from '../brand/wordmarkField'
import { ASPECT, wordmarkContours } from '../brand/wordmarkMesh'
import { WordmarkOverlay } from '../brand/wordmarkOverlay'
import { recordStartupLobbyFrame, startupTiming } from '../../core/diagnostics'
import { frameCapMs } from '../../core/quality'
/** Why the lobby showed the flat wordmark instead of the name in the scene, once, for the diagnostics. */
function noteWordmarkFallback(reason: string): void { if (!startupTiming.wordmarkFallback) { startupTiming.wordmarkFallback = reason; console.info(`Mira: flat lobby wordmark: ${reason}`) } }
import { GLOW_GLSL, glowColour, GlowState, glowTarget, hoverGlowIntensity, hoverGlowSpeed } from './hoverGlow'
import { insideDisc, type LabelPlace, type ScreenBox, type ScreenDisc } from './labels'
import { IdlePulse, idleAfter, idlePeak } from './idlePulse'
import { cameraEaseTime, lobbyDetailsBalancePan, lobbyDetailsPan, lobbyDetailsWordmarkY, lobbyZoom, lobbyZoomPortrait, nightSide, portraitSqueeze, seatGlideStep, seatOtherTurn, seatTurn, selectFraming, selectPitch, selectSeatAngle, selectSeatEase, selectSeatOther, selectSeatSpeed, selectYawMax, selectZoom, returnDelay, returnOmega, returnTime, pitchReturn } from './cameraRest'
import { c2Omega, c2Redirect, c2Rest, c2Settled, c2SpringStep, type C2State } from './cameraEase'
import { orbitGapTaper, orbitInnerRadius, orbitLineOpacity, orbitMinGap, orbitOuterTightness, ringGap, ringInnerGap, ringInnerRadius, ringMoonRoom, ringTaper, ringTilt, ROOM_GLOBE_SHARE, ROOM_ORBIT_PHASES } from './orbitSpacing'
import { PresentClock } from './presentClock'
import { getMotionStudy, hasMotionStudy, lobbySpinSetting, lobbyWhimsySpinPeriod, LOBBY_MOON_PERIOD, LOBBY_ORBIT_PERIOD, MotionStudyAngles, subscribeMotionStudy } from './motionStudy'
import { canWarm, flushWarmed, hasParallelCompile, linkProgram, programsReady, warmPrograms } from './programWarm'
import { clearOpeningCue, introMode, LEAVING_SECONDS, openingCue, resolveOpeningCue, SPIRAL_TURN, leavingMark, openingState, RETURN_MARK_FROM, RETURN_SECONDS, RETURN_VIEW_SECONDS, returningMark, SETTLED, type OpeningMode, type OpeningState, wordmarkFade } from './opening'
/** The opening plays once per page load: returning from a world goes straight to the lobby. */
let openingPlayed = false
/** The loading veil is still up: loading, or waiting for the tap that begins (src/ui/TapToBegin.ts). */
const veiled = () => { const boot = document.documentElement.dataset.boot; return boot === 'loading' || boot === 'ready' }
import { WordmarkCrisp } from '../brand/wordmarkCrisp'
import { defineParam, params, sunPortal, type ParamValue } from '../../../shared/params'
import { lobbyResonantOrbits } from '../../../shared/previewParams'
import { resonantOrbit, resonantTurns, spreadPhases } from './resonance'
import { currentPlanet, ORDINARY_BODY, planetById, type PlanetBody } from '../../world/planets'
import { lobbyLook, type LobbyLook } from '../../world/lobbyLook'
import { qualityFrame, qualityScale, qualityShed, setQualityFloor } from '../quality/ladder'
import { LOBBY_QUALITY_PARAM_IDS, lobbyReliefExaggeration, type LobbyQualityPolicy } from './lobbyQuality'
import { chooseRelief, mipCount, NO_RELIEF, reliefGlsl, reliefMips, type ReliefCandidate, type ReliefFrame } from './planetRelief'
import type { PlanetRelief } from '../../world/planetMap'
import { pickTwin, projectTwins, type TwinAction, type TwinPlace } from './twinProjection'
import { TwinRenderer } from './twinRenderer'

export interface GalaxyWorld {
  id: string
  label: string
  /** 0xRRGGBB, used until the world's map is painted. */
  land: number
  sea: number
  /** A lava sea glows on the night side. */
  glow: boolean
  seed: number
  /** Its name setting (world.nameSeed): what its label calls it, and what picking it keeps. */
  nameSeed?: number
  /** A world still forming: molten, its crust shifting. It has no map. The custom planet. */
  forming?: boolean
  /** The planet recipe its map is painted from, when that is not its id. */
  recipe?: string
  /** A public room on its recipe anchor's orbit, with a stable phase offset in degrees. */
  roomPhase?: number
  /** Sanitized registry snapshot for the live Custom map. */
  overrides?: Record<string, ParamValue>
  mapVariant?: string
}
/** The painter wraps two tiles around the equator; the landed sky uses its own
 * longitude and latitude mapping. Rotate the painted map so both frames agree at
 * the arrival pad, including local east and north. The shader consumes xyzw. */
export function siteMapRotation(site: readonly number[], scale: number, tilt: number): number[] {
  const lon = Math.atan2(site[0], site[2]), lat = Math.asin(site[1])
  const solar = { longitude: 0, latitude: 0 }
  solarCoordinates(lon / Math.PI, -lat / Math.PI, 1, scale, tilt, solar)
  const pitch = (solar.latitude - lat) / 2
  const sum = (lon + solar.longitude) / 2, diff = (lon - solar.longitude) / 2
  return [Math.sin(pitch) * Math.cos(sum), Math.cos(pitch) * Math.sin(diff),
    -Math.sin(pitch) * Math.sin(sum), Math.cos(pitch) * Math.cos(diff)]
}

export interface GalaxyOptions {
  worlds: readonly GalaxyWorld[]
  twins?: boolean
  onTwinAction?(worldId: string, action: TwinAction): void
  /** Private caption anchors in host-relative CSS pixels, keyed by the public recipe ID. */
  onTwinLayout?(places: readonly { id: string; x: number; y: number; radius: number; visible: boolean }[]): void
  /** A world was tapped and the camera has arrived at it. */
  onArrive(id: string): void
  /**
   * A world was activated. Return true when the shell has handled the activation. `pointer` is true only
   * for a confirmed pointer pick (the pointer-up tap, including one that began on a caption); keyboard,
   * caption keyboard clicks, the gamepad and programmatic activation leave it false (#747).
   */
  onTap?(id: string, pointer?: boolean): boolean
  /** A click or tap that ended on empty sky, separate from a swipe or a world pick. */
  onEmptyTap?(): void
  /** Called every frame with where each world is on screen, for labels. depth is the distance along the view: smaller is nearer. */
  onLayout?(places: readonly { id: string; x: number; y: number; radius: number; visible: boolean; depth: number; /** False while the opening has not yet brought its label in. */ labelled?: boolean }[], chosen?: string): void
  /**
   * Asked each frame. True holds the system still: the worlds stop in their orbits and a frame
   * is drawn only while something moves (a drag, a flight, a dive). For the lowest graphics
   * level, so weak devices keep the galaxy at almost no cost. Reduced motion does the same.
   */
  still?(): boolean
  /** Graphics level and host thermal policy for render scale, crisp wordmark, ladder floor, and idle rate. */
  quality?(): LobbyQualityPolicy
  /** Where to centre the system and how large, as [x from left, y from bottom, scale], in
   *  fractions of the host. Asked each frame; undefined keeps the default framing. */
  frame?(): readonly [number, number, number] | undefined
  /**
   * The world under a hovering pointer or a finger held down, or undefined when there is none:
   * its label shows while it is pointed at, even where the layout had to fade it.
   */
  onPoint?(id: string | undefined): void
  /** Each frame drawn: every world's resting pulse, 0 to idlePeak, in the order the worlds came (idlePulse.ts). */
  onRest?(pulses: readonly number[]): void
  /** Focus the label selected with a controller, so its normal activation stays accessible. */
  onFocus?(id: string): void
  /** Logo box in CSS pixels relative to this host, plus the existing graphics tier. */
  logo?(): { box: PixelRect; level: number } | undefined
  onLogo?(drawn: boolean): void
  /**
   * CSS pixels to keep clear at the top of the galaxy, asked each frame (the lobby's update
   * banner sits there). The worlds shift down and shrink to leave that band, keeping their
   * bottom edge where it was; 0 restores the usual framing. At most 30% of the height.
   */
  topInset?(): number
  /**
   * Where the lifted name's top should stand while a lobby sheet is open, in CSS pixels from the
   * host's top, asked each frame; undefined keeps the usual lift (liftPlacement). Raising it to
   * the top gives the sheet beneath it the screen's full height across phones and desktop.
   */
  safeTop?(): number
  /** Top of the visible biome banner, in host CSS pixels. */
  bannerTop?(): number | undefined
  /** The open card's top as drawn (its resting top less its lift), for the selected view's heading choice. */
  bannerDrawnTop?(): number | undefined
  /** Measure the new card layout synchronously. True when an open card needs the new fit immediately. */
  measureOpenBannerOnResize?(): boolean
  landscapeSky?(): ReturnType<typeof compactLandscapeSky>
  /** Visible lobby controls in host CSS pixels, already measured for caption placement. */
  overviewBlockers?(): readonly ScreenBox[] | undefined
  overviewDock?(): ScreenBox | undefined
  onWordmarkAnchor?(y: number): void
  /**
   * While a world's card is open and the view has settled: the lowest edge, in host pixels, that
   * any orbit can reach in this view (its whole lap, so orbit motion never moves it). The host
   * centres the card in the space below. undefined when no card is open.
   */
  onSceneBottom?(y: number | undefined): void
  liftTop?(): number | undefined
  onPresence?(values: Populations, total: LobbyPopulationSnapshot | null): void
  presenceVisible?(): boolean
}
/**
 * The most worlds the galaxy draws, the sun aside. The trace costs little per world (a ray
 * against a sphere, a shadow cut through the shafts); the limit is the screen and the maps.
 */
export const GALAXY_MAX = 12
/** The rest pulses' seed: the same breathing every visit, so checks can reproduce it. */
const REST_SEED = 20261116
/** Normalized viewport height shared with the boot veil. */
const FRAME_Y = 0.5
export function lobbyFrameY(_width: number, _height: number): number {
  return FRAME_Y
}
export function lobbyWordmarkCenter(usableTop: number, sunY: number): number {
  return (usableTop + sunY) / 2
}

/** Leave room for a label below the last globe before reusing an open card's fit. */
/**
 * The framing and compression the open card's scene edge is measured and compared at, once the view
 * rests (#747). For a measured automatic portrait card, the frame's goal fit (where it settles), as the
 * first report uses: the live framing still easing toward it would report a passing value each 0.001
 * and step the card. Otherwise the live framing, as before.
 */
export function restingSceneFit(goalFit: boolean, goal: { framing: Readonly<Vec>; compression: number },
  live: { framing: Readonly<Vec>; compression: number }): { framing: Readonly<Vec>; compression: number } {
  return goalFit ? goal : live
}
/** The key a scene edge was reported for: the screen and the fit, to 0.001. */
export function sceneBottomKeyOf(width: number, height: number, framing: Readonly<Vec>, compression: number): string {
  return [width, height, ...framing, compression].map(v => v.toFixed(3)).join()
}
export function portraitBannerFitTop(drawnTop: number, sceneBottom: number, bannerTop: number): number {
  return sceneBottom + 16 <= bannerTop ? drawnTop : bannerTop
}

/** Match the compact biome rail, including its column width when closed. */
export function compactLandscapeSky(width: number, height: number, coarse: boolean, safeTop: number, safeRight: number) {
  if (width <= height || height > 480 || width > (coarse ? 1024 : 900)) return undefined
  const railWidth = Math.min(360, Math.max(220, width * 0.44))
  // The short-screen notice has one 48px row between its top inset and the 12px lower gap.
  return { width: width - railWidth - Math.max(10, safeRight) - 8, top: Math.max(12, safeTop) + 60 }
}

/**
 * The short sky column needs an open view of the orbit plane after a swipe. Back the
 * camera away and narrow its field together to steady globe sizes across the near and far lanes.
 */
export function shortLandscapeOrbitView(pose: Parameters<typeof poseView>[0], amount = 1): ReturnType<typeof poseView> {
  const lens = 1 + 2 * amount
  const overviewPitch = 0.88 + 0.34 * Math.sin(pose.pitch)
  return poseView({ ...pose, pitch: mix(pose.pitch, overviewPitch, amount), reach: pose.reach * lens }, VIEW_TAN / lens)
}

/** Reserve room for full-size globes, then fit the vertical travel of their centres. */
export function lobbyBannerFrame(
  frame: Readonly<Vec>, width: number, height: number, top: number, bannerTop: number | undefined,
  sunSlope: number, above: number, below: number, markHalf: number, globeRadius: number,
): { frame: Readonly<Vec>; compression: number } {
  const landscapeRail = width > height && height <= 480 && width <= 1024
  if (bannerTop === undefined || (!(width <= 650 && height > width) && !landscapeRail)) return { frame, compression: 1 }
  const pad = 6
  const scale = frame[2]
  const bottom = bannerTop - pad
  // The largest globe the band between the name and the card can hold: twice above the Sun, once
  // below. A globe beyond it cannot be framed at all (a pinch takes the camera inside the outer
  // orbits, where lobbyOrbitExtent's nearest-approach radius grows without bound, #747), so it
  // reserves only the space there is. Every fit that already fits reserves its full radius.
  const globe = Math.min(globeRadius * scale, Math.max(0, (bottom - top - 2 * (markHalf + pad)) / 3))
  const topClearance = 2 * (markHalf + globe + pad)
  const bottomClearance = Math.max(22, globe)
  const range = bottom - top - topClearance - bottomClearance
  const compression = Math.max(0.06, Math.min(1, range / Math.max(1, (2 * above + below) * scale)))
  const offset = sunSlope * Math.min(width, height) * scale / 2
  const lowestSun = bottom - bottomClearance - below * scale * compression
  const highestSun = top + topClearance + 2 * above * scale * compression
  // When the reserves cannot all fit, the Sun still stays between the top inset and the card (a
  // feasible fit already lies inside that band, so this changes nothing there).
  const sun = Math.max(top, Math.min(bottom, Math.min(lowestSun, Math.max(highestSun, height * (1 - frame[1]) - offset))))
  return { frame: [frame[0], 1 - (sun + offset) / height, scale], compression }
}

/**
 * The banner fit a view draws with: the orbits' extent in that view and the Sun's slope, fitted
 * between the top and the card's fitting top (lobbyBannerFrame). The live frame (frameForBanner) and
 * the selected view's heading choice (followHeadingSearch, each scored moment at its own view) share it.
 */
export function lobbyBannerFit(frame: Readonly<Vec>, places: readonly OrbitPlace[], view: ReturnType<typeof poseView>,
  width: number, height: number, top: number, bannerTop: number, markHalf: number, markAbove?: number,
  extent?: readonly [number, number, number],
): ReturnType<typeof lobbyBannerFrame> {
  // `extent` is the orbits' extent held for a seated view (#1030): the fit then does not move as
  // the view turns round the orbits' tilted planes.
  const [above, below, globeRadius] = extent ?? lobbyOrbitExtent(places, view, Math.min(width, height) / 2)
  const sunDepth = Math.max(0.001, -dot(view.eye, view.forward))
  const sunSlope = -dot(view.eye, view.up) / sunDepth
  const fit = lobbyBannerFrame(frame, width, height, top, bannerTop, sunSlope / view.tan, above, below, markHalf, globeRadius)
  if (markAbove === undefined) return fit
  // The name's ink (star included) stands markAbove over the Sun in this view (lobbyMarkInkAbove). A fit
  // that leaves it below `top` is kept as it is. Otherwise the name's band is widened to hold the real
  // ink above the globes' own reserve, so the Sun sits lower and the orbits compress to make the room.
  const sun = height * (1 - fit.frame[1]) - sunSlope / view.tan * Math.min(width, height) * fit.frame[2] / 2
  if (sun - markAbove >= top) return fit
  return lobbyBannerFrame(frame, width, height, top, bannerTop, sunSlope / view.tan, above, below,
    Math.max(markHalf, markAbove / 2 - globeRadius * frame[2]), globeRadius)
}

/**
 * The Sun's applied screen height (y, px) on an automatic portrait card while its view still eases
 * (#747). The card fit reserves the name's ink for the tilt the view settles on (`inkGoal` over the
 * Sun); a steeper tilt on the way stands the name higher (`inkLive`). The Sun, and the name with it,
 * is lowered just enough that the ink is no higher than the settled fit leaves it (the top inset, or
 * the settled ink top where even that is cut), never past `bottom`. It only ever lowers, asks nothing
 * once the tilt has landed, and so ends exactly on the fit's goal.
 */
export function lobbyInkSunFloor(sun: number, goalSun: number, top: number, bottom: number, inkLive: number, inkGoal: number): number {
  const inkTop = Math.min(top, goalSun - inkGoal)
  return Math.max(sun, Math.min(bottom, inkTop + inkLive))
}

/** lobbyMarkInkAbove for the name as stepMark places it: its frame (mode, screen, system) and total rise. */
function markInkAbove(f: { mode: number; screen: { x: number; y: number; unit: number }; system: number }, rise: number,
  view: ReturnType<typeof poseView>, width: number, height: number, scale: number): number {
  return lobbyMarkInkAbove(raisePlacement(placeWordmark(f.mode, view, f.screen, f.system), rise), view, width, height, scale)
}

/**
 * The wordmark's ink along its top (#747): the outline points of the active path that reach the
 * tallest letter's top line, in wordmark units. With the Mira path that is the star's upper half,
 * its tip at the box's top edge, and the letters' top line 12.2% of the height below it.
 * The halo is not ink. Read once, from the path the page draws (a ?mark candidate included).
 */
let markInkTop: readonly (readonly [number, number])[] | undefined
export function wordmarkInkTop(): readonly (readonly [number, number])[] {
  if (markInkTop) return markInkTop
  const contours = wordmarkContours()
  const tops = contours.map(contour => Math.max(...contour.points.map(point => point[1])))
  const tallest = tops.indexOf(Math.max(...tops))
  const letters = Math.max(-0.5, ...tops.filter((_, i) => i !== tallest))
  return markInkTop = contours.flatMap(contour => contour.points.filter(point => point[1] >= letters - 0.01).map(([x, y]) => [x, y] as const))
}

/**
 * How far the name's highest ink stands above the Sun on screen, px, for `place` seen in `view` at
 * the framing's `scale`. The framing's centre moves the Sun and the name together, and the orbits'
 * compression touches neither, so this depends on the pose and the scale only.
 */
export function lobbyMarkInkAbove(place: Placement, view: ReturnType<typeof poseView>, width: number, height: number, scale: number): number {
  const sunDepth = Math.max(0.001, -dot(view.eye, view.forward))
  const sun = -dot(view.eye, view.up) / sunDepth
  let ink = -Infinity
  for (const [x, y] of wordmarkInkTop()) {
    const d = sub(surfacePoint(place, x, y), view.eye)
    ink = Math.max(ink, dot(d, view.up) / Math.max(0.001, dot(d, view.forward)))
  }
  return (ink - sun) * Math.min(width, height) * scale / (2 * view.tan)
}

/** Compress centre positions along one screen axis, preserving their depth and radius. */
export function compressLobbyOrbitPoint(point: Vec, axis: Vec, direction: Vec, compression: number): Vec {
  const delta = dot(point, axis) * (1 - compression)
  return [point[0] - direction[0] * delta, point[1] - direction[1] * delta, point[2] - direction[2] * delta]
}

/** Bound the perspective silhouette of each orbit at any phase, including its moons. */
export function lobbyOrbitExtent(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>, halfShort: number,
  direction = view.up,
): [number, number, number] {
  const sunDepth = Math.max(0.001, -dot(view.eye, view.forward))
  const sunSlope = -dot(view.eye, direction) / sunDepth
  const extent = (sign: number) => {
    let lo = 0, hi = 8
    for (let i = 0; i < 12; i++) {
      const mid = (lo + hi) / 2
      const slope = sunSlope + sign * mid
      const x = direction[0] - slope * view.forward[0]
      const y = direction[1] - slope * view.forward[1]
      const z = direction[2] - slope * view.forward[2]
      const lengthSq = x * x + y * y + z * z
      const length = Math.sqrt(lengthSq)
      const outside = places.some(place => {
        if (!place.path) return false
        const n = place.path.normal
        const normal = n[0] * x + n[1] * y + n[2] * z
        const apoapsis = (place.sweepOrbit ?? place.orbit) * (1 + place.path.eccentricity)
        // The apoapsis disc bounds the orbit; the remaining reach covers the globe and any moons.
        const reach = apoapsis * Math.sqrt(Math.max(0, lengthSq - normal * normal)) + (place.reach - apoapsis) * length
        return reach > mid * sunDepth
      })
      if (outside) lo = mid
      else hi = mid
    }
    return hi * halfShort / view.tan
  }
  let radius = 0
  for (const place of places) {
    const orbit = place.parent === undefined ? place : places[place.parent]
    if (!orbit.path) continue
    const apoapsis = (orbit.sweepOrbit ?? orbit.orbit) * (1 + orbit.path.eccentricity)
    const normal = dot(orbit.path.normal, view.forward)
    const excursion = place.parent === undefined ? 0 : orbit.reach - apoapsis
    const near = sunDepth - apoapsis * Math.sqrt(Math.max(0, 1 - normal * normal)) - excursion
    radius = Math.max(radius, place.radius * halfShort / (Math.max(0.001, near) * view.tan))
  }
  return [extent(1), extent(-1), radius]
}
/** Reserve the full globe radius and a gap on both sides of the short landscape sky. */
export function lobbyOrbitWidthCompression(width: number, sunX: number, scale: number,
  right: number, left: number, radius: number,
): number {
  const clearance = radius * scale + 8
  return Math.max(0.01, Math.min(1,
    (sunX - clearance) / Math.max(1, left * scale),
    (width - sunX - clearance) / Math.max(1, right * scale)))
}

/**
 * The horizontal squeeze for a view: how far the drawn orbits are compressed along the screen's
 * width so every orbit, at any phase, fits `width` with each globe at its true size. It depends
 * on the view alone, never on where a planet is, so nothing moves a planet frame to frame.
 */
export function lobbyWidthSqueeze(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>,
  width: number, height: number, frame: Readonly<Vec>,
): { compression: number, axis: Vec } {
  const sunDepth = Math.max(0.001, -dot(view.eye, view.forward))
  const sunSlopeX = -dot(view.eye, view.right) / sunDepth
  const half = Math.min(width, height) / 2
  const [right, left, radius] = lobbyOrbitExtent(places, view, half, view.right)
  const sunX = width * frame[0] + sunSlopeX * half * frame[2] / view.tan
  const axis: Vec = [view.right[0] - view.forward[0] * sunSlopeX, view.right[1] - view.forward[1] * sunSlopeX, view.right[2] - view.forward[2] * sunSlopeX]
  return { compression: lobbyOrbitWidthCompression(width, sunX, frame[2], right, left, radius), axis }
}

/** Apply a width squeeze to planet centres. A moon keeps its own offset from its squeezed planet. */
export function squeezeLobbyPlaces(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>, squeeze: { compression: number, axis: Vec }): Vec[] {
  if (squeeze.compression >= 1) return places.map(place => place.position)
  const centres = places.map(place => place.position)
  return places.map(place => {
    const parent = place.parent === undefined ? undefined : centres[place.parent]
    if (!parent) return compressLobbyOrbitPoint(place.position, squeeze.axis, view.right, squeeze.compression)
    const centre = compressLobbyOrbitPoint(parent, squeeze.axis, view.right, squeeze.compression)
    return [centre[0] + place.position[0] - parent[0], centre[1] + place.position[1] - parent[1], centre[2] + place.position[2] - parent[2]]
  })
}

/** Room below a globe for its name and kind (two caption lines) when placing the open card. */
const SCENE_LABEL_ROOM = 36
/** The seated view's held reach (Galaxy.seatedReach): a heading every this many rad, moments of a lap at each, and parts of a moon's month. */
const SEAT_REACH_STEP = 0.1, SEAT_REACH_LAP = 12, SEAT_REACH_MONTH = 8
/** Lap samples for the lowest edge of the scene under an open card (reportSceneBottom). */
const SCENE_BOTTOM_SAMPLES = 96

const siteGlow = defineParam({ id: 'lobby.siteGlow', label: 'Lobby planets: arrival site glow', lobbyGroup: 'Planets', group: 'Graphics', scope: 'client', default: 0.33, min: 0, max: 1, step: 0.01 })
const MAX = GALAXY_MAX
const ZERO_VEC4 = new Float32Array(4)
const ONE_VEC1 = new Float32Array([1])
/** Each world's axis leans this far. */
const TILT = 0.38
/** How far the view can tilt: a little under the orbital plane, most of the way over the top. */
const PITCH_LOW = -0.2, PITCH_HIGH = 1.25
/**
 * The system's scale. An ordinary planet's radius; the innermost orbit; the clear space kept
 * between the surfaces of worlds on neighbouring orbits; the innermost world's turn per second.
 */
const PLANET = 0.5, INNER = 1.4, CLEAR = 0.08, RATE = 0.07
export const PLANET_SPIN_RATE = 0.07

/**
 * Derive the entry/exit dive veil and rush streak colours from a planet's atmospheric look.
 * Airless worlds (airDepth near zero, such as Moon) blend cleanly toward lunar silver instead
 * of keeping an unscaled Rayleigh hue.
 */
export function diveWarpColours(
  look: Pick<LobbyLook, 'air' | 'airDepth'>,
): { veil: [number, number, number]; streak: [number, number, number] } {
  const airWeight = Math.min(1, Math.max(0, look.airDepth / 0.25))
  const neutral: [number, number, number] = [0.72, 0.74, 0.78]
  const tint: [number, number, number] = [
    neutral[0] + (look.air[0] - neutral[0]) * airWeight,
    neutral[1] + (look.air[1] - neutral[1]) * airWeight,
    neutral[2] + (look.air[2] - neutral[2]) * airWeight,
  ]
  const peak = Math.max(tint[0], tint[1], tint[2], 1e-3)
  const scale = 0.96 / peak
  const veil: [number, number, number] = [
    Math.min(1, tint[0] * scale),
    Math.min(1, tint[1] * scale),
    Math.min(1, tint[2] * scale),
  ]
  const streak: [number, number, number] = [
    veil[0] * 0.55 + 0.45,
    veil[1] * 0.55 + 0.45,
    veil[2] * 0.55 + 0.45,
  ]
  return { veil, streak }
}

/**
 * Local solar hour [0, 24) at the planet's island (longitude 0, latitude 0) given its
 * orbital position relative to the sun at the origin and its current spin angle. Uses the
 * exact axial tilt and spin transform of the galaxy sphere shader so lit sides give daylight
 * (06:00 to 18:00), dark sides give night, and advancing spin moves time forward.
 */
export function solarDeclination(position: readonly [number, number, number]): number {
  const light = unit([-position[0], -position[1], -position[2]])
  return Math.asin(Math.max(-1, Math.min(1, Math.cos(TILT) * light[1] - Math.sin(TILT) * light[2])))
}

export function utcSolarHour(id: string, utcSeconds: number): number {
  const period = planetDayLength(id.split('~')[0])
  return ((utcSeconds % period + period) % period) * 24 / period
}

export function planetSolarHour(position: readonly [number, number, number], spin: number): number {
  const light = unit([-position[0], -position[1], -position[2]])
  const ct = Math.cos(TILT), st = Math.sin(TILT)
  const l1x = light[0]
  const l1z = st * light[1] + ct * light[2]
  const cs = Math.cos(spin), ss = Math.sin(spin)
  const lx = cs * l1x + ss * l1z
  const lz = -ss * l1x + cs * l1z
  if (lx * lx + lz * lz < 1e-12) return 12
  const angle = Math.atan2(lx, lz)
  const raw = ((12 - (angle / (Math.PI * 2)) * 24) % 24 + 24) % 24
  return raw
}

/** Each world's slow turn on its axis from wall clock and world index. */
export function worldSpinAt(index: number, clockSeconds: number, spinBase = 0): number {
  return spinBase - clockSeconds * PLANET_SPIN_RATE + index * 2.1
}

/**
 * The view's half angle on the short side of the screen, as a tangent.
 */
const VIEW_TAN = 0.62
const LOBBY_AIR_SHELL = 0.14
/**
 * The strength of the sun's god rays in the lobby. 0.95 until the owner asked for them at about
 * half (16 November 2026). The opening grows them to this; the in-scene name keeps the light it
 * had from them at 0.95.
 */
export const sunRays = defineParam({ id: 'lobby.sunRays', lobbyGroup: 'Sun', label: 'Lobby sun: god ray strength', group: 'Graphics', scope: 'client', default: 0.475, min: 0, max: 1.5, step: 0.025 })
/**
 * A world's radius in the lobby from its size. Slightly compressed, so the ratios read true
 * (a moon is plainly a moon) while the smallest world is still something to tap on a phone.
 */
export const worldRadius = (size: number) => PLANET * Math.pow(Math.min(1.6, Math.max(0.3, size)), 0.85)
export interface OrbitPlace {
  position: [number, number, number]; radius: number
  /** Distance from the sun along the orbit's long axis (its semi-major axis); a moon's is its planet's. */
  orbit: number
  /** Largest semimajor axis allowed during a lobby close pass. */
  sweepOrbit?: number
  /** A lobby room companion inherits the size change of its anchor's lane. */
  followsOrbit?: number
  /** The farthest the world goes from the sun, its moon's swing included. */
  reach: number
  /** A moon's planet, as an index into the bodies; absent for a planet. */
  parent?: number
  /**
   * The orbit's path, for drawing it: the normal of its plane, the direction of its nearest
   * point to the sun (in that plane) and its eccentricity. Absent for a moon.
   */
  path?: { normal: [number, number, number]; nearest: [number, number, number]; eccentricity: number }
  /** A planet's turn round the Sun, radians a second. Absent for a moon. */
  rate?: number
  /** With lobby.resonantOrbits: the whole turns it makes in one repeat of the pattern. Absent otherwise, and for a moon. */
  turns?: number
}
/** A body to lay out: a recipe's, with its id so a moon can find its planet. */
export type OrbitBody = PlanetBody & { id?: string; roomOrbit?: { anchor: string; phase: number } }
/**
 * Each lane's tilt and shape, the same every time: inclinations of 1.5 to 4 degrees with the
 * line where the orbit crosses the system's plane turned a golden angle on per lane, and
 * reference eccentricities of 0.02 to 0.05. The layout spends less of the radial budget on
 * eccentricity for the inner lanes so their spacing can change within the original frame.
 */
export function orbitShape(lane: number): { inclination: number; node: number; eccentricity: number; perihelion: number } {
  const frac = (v: number) => v - Math.floor(v)
  return {
    inclination: (1.5 + 2.5 * frac(lane * 0.618034 + 0.31)) * Math.PI / 180,
    node: frac(lane * 0.381966 + 0.13) * Math.PI * 2,
    eccentricity: 0.02 + 0.03 * frac(lane * 0.7548777 + 0.57),
    perihelion: frac(lane * 0.5698403 + 0.21) * Math.PI * 2,
  }
}
/** Give the visible lobby lanes more shape without changing the surface ephemeris. */
function lobbyOrbitShape(lane: number): ReturnType<typeof orbitShape> {
  const shape = orbitShape(lane)
  return { ...shape, inclination: shape.inclination * 2.1, eccentricity: shape.eccentricity * 1.45 }
}
const LOBBY_PASS_SHIFT = 0.075
type OrbitView = 'lobby' | 'lobby-display'

/** Interleave the angular slots so radial neighbors do not also travel side by side. */
function lobbyDisplayPhase(lane: number, count: number): number {
  const slot = lane < Math.ceil(count / 2) ? 2 * lane : 2 * (lane - Math.ceil(count / 2)) + 1
  return 0.9 + slot * 2 * Math.PI / count
}

/**
 * The radii of the rings the lobby draws (#1073), innermost first.
 *
 * The drawn formation turns as one: every world shares a rate, and lobbyDisplayPhase stands
 * radial neighbours well apart round the Sun. So two neighbouring rings may sit closer than a
 * globe is wide without their globes ever meeting, which lets the inner worlds stand out of the
 * Sun's glare and the outer rings close up. What still holds by construction:
 *
 * - Rings two apart keep their whole envelopes clear (globes and moons), whatever their phases.
 * - Across two neighbouring rings, everything that can face everything else has its room: the two
 *   worlds (with their moons), and a parallel public room's globe either side of each
 *   (ROOM_ORBIT_PHASES). Where the bearings alone do not give a pairing its room, the space
 *   between the rings does. With six worlds the bearings give it; with more, or another phase
 *   rule, the rings open as far as they must.
 * - A ring keeps clear of a neighbour's moon by lobby.ringMoonRoom of the moon's swing: at 1 the
 *   Moon stays between Alpine's neighbouring lines, at 0 (the default) it passes over them and
 *   the outer rings close up by lobby.ringTaper.
 *
 * The development motion study can give one world its own rate. It is not offered to players,
 * and the rings do not make room for it.
 */
const ROOM_TURNS = [0, ...ROOM_ORBIT_PHASES.map(degrees => degrees * Math.PI / 180)]
function lobbyRingOrbits(lanes: readonly OrbitLane[], eccentricities: readonly number[], globe: number): number[] {
  const outer = lanes.length - 1, clear = orbitMinGap.value
  const orbits: number[] = [], near: number[] = [], far: number[] = []
  for (const [i, lane] of lanes.entries()) {
    const e = eccentricities[i]
    let least = ringInnerRadius.value
    if (i > 0) {
      const inner = lanes[i - 1]
      const weight = 1 - ringTaper.value * (i - 1) / Math.max(1, outer - 1)
      const moon = Math.max(inner.span, lane.span)
      const moonRoom = moon > globe + 1e-9 ? ringMoonRoom.value * (moon + clear) : 0
      // Who can face whom across the two rings: each world (0) and a parallel room's globe either
      // side of it. Two bodies a gap g apart in radius and an angle s apart round the Sun, the
      // inner one r out, are sqrt(g^2 + 4 r (r + g) sin^2(s / 2)) apart. The least g that gives a
      // pairing its room is taken at the inner ring's nearest point and the least angle the two
      // can come to: their bearings' difference less what the two ellipses sway (2 e each).
      const turn = lobbyDisplayPhase(i, lanes.length) - lobbyDisplayPhase(i - 1, lanes.length)
      const sway = 2 * (e + eccentricities[i - 1]), r = near[i - 1]
      let apart = 0
      for (const a of ROOM_TURNS) for (const b of ROOM_TURNS) {
        const between = Math.abs(Math.atan2(Math.sin(turn + b - a), Math.cos(turn + b - a)))
        const q = Math.sin(Math.max(0, between - sway) / 2) ** 2
        // A fiftieth over, for the tilts: a ring's own tilt foreshortens its bearings by that little.
        const room = 1.02 * ((a ? ROOM_GLOBE_SHARE * globe : inner.span) + (b ? ROOM_GLOBE_SHARE * globe : lane.span) + clear)
        apart = Math.max(apart, Math.sqrt(Math.max(0, 4 * r * r * q * (q - 1) + room * room)) - 2 * r * q)
      }
      least = far[i - 1] + Math.max(i === 1 ? ringInnerGap.value : ringGap.value * weight, moonRoom, apart)
      if (i > 1) least = Math.max(least, far[i - 2] + lanes[i - 2].span + lane.span + clear)
    }
    orbits[i] = least / (1 - e)
    near[i] = least
    far[i] = orbits[i] * (1 + e)
  }
  return orbits
}

/** Pack whole globe and moon envelopes. Use any freed radial space on the shortest line gaps. */
function compactLobbyOrbits(lanes: readonly OrbitLane[], eccentricities: readonly number[], trimmed: readonly number[],
  wide: readonly number[], tightness: number, passShift: number, clearance: number): number[] {
  const compactStart = Math.min(orbitInnerRadius.value, INNER + 0.1) + passShift
  const near = mix(wide[0] * (1 - lanes[0].eccentricity), compactStart, tightness)
  const outer = lanes.length - 1
  const gaps = lanes.slice(0, outer).map(({ span, eccentricity }, i) => {
    const next = lanes[i + 1]
    const wideGap = wide[i + 1] * (1 - next.eccentricity) - wide[i] * (1 + eccentricity) - span - next.span
    const taper = 1 - orbitGapTaper.value * i / Math.max(1, outer - 1)
    return Math.max(clearance, mix(wideGap, clearance + orbitMinGap.value * taper, tightness))
  })
  const orbits = new Array<number>(lanes.length)
  const pack = (shape: readonly number[], lineGap: number) => {
    orbits[0] = near / (1 - shape[0])
    for (let i = 1; i <= outer; i++) {
      const previous = orbits[i - 1]
      const safeNear = previous * (1 + shape[i - 1]) + lanes[i - 1].span + lanes[i].span + gaps[i - 1]
      orbits[i] = Math.max(previous + lineGap, safeNear / (1 - shape[i]))
    }
    return orbits[outer]
  }

  const reference = pack(eccentricities, 0), inner = orbits[0]
  // Open the narrowest line gaps with the room saved by trimming the ellipses
  // and a small part of the wide layout's margin. The lunar span still sets the
  // lower limit on both of its neighboring gaps.
  const lunarSpan = Math.max(0, ...lanes.map(lane => lane.span - PLANET))
  const margin = Math.min(lunarSpan / 2, Math.max(0, wide[outer] - reference) / 4) * tightness
  const limit = reference + margin
  let floor = 0, ceiling = (limit - inner) / outer
  for (let i = 0; i < 12; i++) {
    const candidate = (floor + ceiling) / 2
    if (pack(trimmed, candidate) <= limit) floor = candidate
    else ceiling = candidate
  }
  pack(trimmed, floor)
  return orbits
}

function lobbyBalancedEccentricities(eccentricities: readonly number[], tightness: number): number[] {
  const outer = eccentricities.length - 1
  return eccentricities.map((e, lane) => e * (1 - 0.4 * tightness * lane / Math.max(1, outer)))
}

/** v turned by angle a about the unit axis k (Rodrigues). */
function turnAbout(v: Vec, k: Vec, a: number): Vec {
  const c = Math.cos(a), s = Math.sin(a), d = (1 - c) * dot(k, v), x = cross(k, v)
  return [v[0] * c + x[0] * s + k[0] * d, v[1] * c + x[1] * s + k[1] * d, v[2] * c + x[2] * s + k[2] * d]
}
/** How far a moon circles from its planet's centre: both radii and a gap that reads at a glance. */
const moonDistance = (planet: number, moon: number) => planet + moon + Math.max(0.16, planet * 0.4)
type OrbitLane = ReturnType<typeof orbitShape> & { span: number }

/** Pack the reference ellipses first, then tighten the two outer rings around the inner layout. */
function spaceOrbits(lanes: readonly OrbitLane[], eccentricities: readonly number[], canonical: boolean,
  tightness: number): number[] {
  let far = 0, lastSpan = 0
  const baseline = lanes.map(({ span, eccentricity }, i) => {
    const orbit = (i === 0 ? INNER : far + lastSpan + span + CLEAR) / (1 - eccentricity)
    far = orbit * (1 + eccentricity); lastSpan = span
    return orbit
  })
  const outer = lanes.length - 1
  if (outer <= 0) return baseline

  const taper = (canonical ? orbitGapTaper.def.default : orbitGapTaper.value)
  const gapWeight = (lane: number) => 1 - taper * (lane - 1) / Math.max(1, outer - 1)
  const outerOrbit = baseline[outer]
  const outerNear = outerOrbit * (1 - lanes[outer].eccentricity)

  // The outer perihelion is an affine function of the inner radius and a single gap scale.
  // Carry both coefficients through the same apoapsis recurrence used to place the lanes.
  let shells = 0, innerScale = 1, gapScale = 0
  for (let i = 1; i <= outer; i++) {
    const e = eccentricities[i - 1]
    const ratio = (1 + e) / (1 - e)
    shells = shells * ratio + lanes[i - 1].span + lanes[i].span
    innerScale *= ratio
    gapScale = gapScale * ratio + gapWeight(i)
  }
  const budget = outerNear - shells
  // At the registry limits this scale stays below the legacy gap. Each effective ellipse
  // is also no more eccentric than its reference, so the original inner radius always fits.
  const minGap = canonical ? orbitMinGap.def.default : orbitMinGap.value
  const minGapScale = minGap / gapWeight(outer)
  const innerRadius = canonical ? orbitInnerRadius.def.default : orbitInnerRadius.value
  let near = Math.min(innerRadius, (budget - minGapScale * gapScale) / innerScale)
  const gap = (budget - near * innerScale) / gapScale
  near += (innerRadius - near) * tightness
  return lanes.map(({ span }, i) => {
    const outerRing = i >= outer - 1
    const e = eccentricities[i] * (outerRing ? 1 - tightness : 1)
    const orbit = near / (1 - e)
    if (i < outer) {
      const weight = gapWeight(i + 1)
      const referenceGap = gap * weight
      // Clear the whole lane envelope, including Alpine's Moon. The compact layout gives
      // the inner lanes their normal breathing room even when a world leaves the catalog.
      const compactGap = i + 1 >= outer - 1
        ? Math.max(minGap, Math.min(referenceGap, CLEAR * weight * 0.5))
        : Math.max(referenceGap, CLEAR * weight)
      near = orbit * (1 + e) + span + lanes[i + 1].span + referenceGap + (compactGap - referenceGap) * tightness
    }
    return orbit
  })
}

/**
 * Where the worlds are at a time. Every planet has an orbit of its own round the sun, ordered
 * by heat, the hottest world nearest the sun and the frozen ones farthest out. A moon (a body
 * with a parent among the bodies) circles its planet instead, faster, on a tilted path of its
 * own, and its planet's lane is widened to hold it.
 *
 * Orbits are slightly tilted and slightly oval (see orbitShape). Each lane's nearest point to
 * the sun lies beyond the last lane's farthest by both worlds' reaches and a clear space. No
 * world is ever nearer the sun than its own lane's nearest point or farther than its farthest,
 * so two worlds on different lanes can never touch, whatever their tilts and wherever they
 * are in their years: it holds by construction, not by timing.
 *
 * The years are Kepler's: a world's turn per second falls as its orbit to the power 3/2, so
 * the inner worlds visibly overtake the outer ones. Each starts a golden angle on from the
 * last, which never lines the system up. Places are returned in the order the bodies came.
 */
/**
 * The resonant chain for a set of lanes (issue 421, resonance.ts), or null with the preview off
 * or when no chain fits: each lane's orbit, its whole turns a repeat, and where it starts. The
 * outer orbit is the one the spacing gave. Kept by the lanes it was made for: the layout is
 * asked for every frame.
 */
const chains = new Map<string, { orbits: number[]; turns: number[]; phases: readonly number[] } | null>()
function resonantChain(lanes: readonly OrbitLane[], eccentricities: readonly number[], outerOrbit: number,
  clearance = CLEAR, innerLeast = INNER, maxOuterOrbit = outerOrbit, targetGap?: number) {
  if (!(lobbyResonantOrbits.value > 0) || lanes.length < 2) return null
  const key = `${outerOrbit.toFixed(5)}|${maxOuterOrbit.toFixed(5)}|${clearance}|${innerLeast}|${targetGap ?? 0}|${lanes.map((l, i) => `${l.span.toFixed(5)}:${eccentricities[i].toFixed(5)}`).join(',')}`
  let chain = chains.get(key)
  if (chain === undefined) {
    const bands = lanes.map((l, i) => ({ span: l.span, eccentricity: eccentricities[i] }))
    const steps = maxOuterOrbit > outerOrbit ? 8 : 0
    let best: { orbits: number[]; turns: number[]; score: number } | undefined
    // Whole turns leave quantization slack. Look for a chain that spends some
    // of it on close inner lanes. The padded trial only tightens the solver's
    // constraints; the actual globe and moon envelopes stay unchanged.
    const padded = targetGap === undefined ? bands : bands.map((band, i) => ({
      ...band, span: band.span + (i < bands.length / 2 ? Math.max(0, targetGap - 2 * band.span) / 8 : 0),
    }))
    const trials = targetGap === undefined ? [bands] : [bands, padded]
    for (let step = 0; step <= steps; step++) {
      const outer = steps ? mix(outerOrbit, maxOuterOrbit, step / steps) : outerOrbit
      for (const trial of trials) {
        const turns = resonantTurns(trial, outer, clearance, innerLeast)
        if (!turns) continue
        const orbits = turns.map(t => resonantOrbit(outer, turns[turns.length - 1], t))
        const error = targetGap === undefined ? 0 : orbits.slice(1).reduce((sum, orbit, i) =>
          sum + Math.abs(orbit - orbits[i] - targetGap), 0) / Math.max(1, orbits.length - 1)
        const score = error + 0.25 * (outer - outerOrbit)
        if (!best || score < best.score) best = { orbits, turns, score }
      }
      if (best && targetGap === undefined) break
    }
    chain = best ? { orbits: best.orbits, turns: best.turns, phases: spreadPhases(best.turns) } : null
    if (chains.size > 64) chains.clear()
    chains.set(key, chain)
  }
  return chain
}

/** A Trojan companion (issue 421): a small body on a planet's own orbit, 60 degrees ahead of it (lead 1, the point L4) or behind (lead -1, L5). */
export interface TrojanPath { parent: number; lead: 1 | -1; radius: number; positionAt(time: number): Vec }
/** How many outer planets carry companions, and the most companions there are (the lobby shader's array). */
export const TROJAN_SHELLS = 2, TROJANS_MOST = 4
/** A companion's angle from its planet along the orbit: the stable points are an equilateral triangle with the Sun. */
export const TROJAN_ANGLE = Math.PI / 3
/** A companion's radius as a share of its planet's, ahead and behind: small enough to stay where it is (the planet far outweighs it), and never a thing to tap. */
export const TROJAN_SIZE = [0.26, 0.2] as const
/**
 * Removed on 8 December 2026 (#467): the owner removed the unclickable L4/L5 Trojan companion
 * spheres while keeping the Laplace resonant planet orbits intact. Kept as an empty stub so
 * callers and sky ephemeris emit zero Trojan bodies.
 */
export function trojanPaths(_bodies: readonly OrbitBody[], _canonical = false): TrojanPath[] {
  return []
}

interface LobbyOrbitSample {
  phase: number
  orbit: number
  eccentricity: number
  pass: number
}
type OrbitPath = Omit<OrbitPlace, 'position'> & {
  phaseAt?(time: number): number
  positionAt(time: number, orbitTime?: number, sample?: LobbyOrbitSample, moonPhase?: number): Vec
}

function placesAt(paths: readonly OrbitPath[], time: number, samples?: readonly (LobbyOrbitSample | undefined)[], moonPhases?: readonly (number | undefined)[]): OrbitPlace[] {
  const places = paths.map(({ phaseAt: _phaseAt, positionAt, ...place }, index) => {
    const anchor = place.followsOrbit ?? index
    const primary = paths[anchor].parent ?? anchor
    const sample = samples?.[primary]
    if (!sample) return { ...place, position: positionAt(time, time, undefined, moonPhases?.[index]) }

    const source = paths[primary]
    const span = source.reach - (source.sweepOrbit ?? source.orbit) * (1 + source.path!.eccentricity)
    const sweepOrbit = sample.pass > 0 ? sample.orbit + sample.pass : undefined
    const reach = (sweepOrbit ?? sample.orbit) * (1 + sample.eccentricity) + span
    const path = place.path && { ...place.path, eccentricity: sample.eccentricity }
    return { ...place, position: positionAt(time, time, sample, moonPhases?.[index]), orbit: sample.orbit, reach, sweepOrbit, path }
  })
  const lanes = places.filter(place => place.path && place.sweepOrbit !== undefined).sort((a, b) => a.orbit - b.orbit)
  if (lanes.length < 2) return places

  // Read only the original centers. Each active gap moves the inner group inward
  // and the outer group outward, sharing the motion by group size. Adjacent shifts
  // stay ordered, so simultaneous passes cannot squeeze the gap between them.
  const pushes = lanes.slice(1).map((outer, i) => {
    const inner = lanes[i]
    const span = (place: OrbitPlace) => place.reach - place.sweepOrbit! * (1 + place.path!.eccentricity)
    const clearance = Math.hypot(...sub(outer.position, inner.position)) - span(outer) - span(inner)
    const close = smootherstep(1 - (clearance - PLANET * 0.3) / (PLANET * 3.2))
    const allowance = Math.min(inner.sweepOrbit! - inner.orbit, outer.sweepOrbit! - outer.orbit)
    return close * allowance
  })
  const total = pushes.reduce((sum, push) => sum + push, 0)
  if (total === 0) return places
  const limit = lanes[0].sweepOrbit! - lanes[0].orbit
  const share = limit / Math.hypot(limit, total)
  let shift = -share * pushes.reduce((sum, push, i) => sum + push * (lanes.length - i - 1) / lanes.length, 0)
  const offsets = new Map<OrbitPlace, Vec>()
  for (const [i, place] of lanes.entries()) {
    const original = place.position, scale = (place.orbit + shift) / place.orbit
    place.orbit += shift
    shift += (pushes[i] ?? 0) * share
    place.position = [original[0] * scale, original[1] * scale, original[2] * scale]
    offsets.set(place, sub(place.position, original))
  }
  for (const place of places) {
    if (place.followsOrbit !== undefined) {
      const anchor = places[place.followsOrbit]
      if (anchor.parent === undefined) {
        const scale = anchor.orbit / place.orbit
        place.orbit = anchor.orbit
        place.position = [place.position[0] * scale, place.position[1] * scale, place.position[2] * scale]
        continue
      }
    }
    if (place.parent === undefined) continue
    const parent = places[place.parent], offset = offsets.get(parent)
    if (offset) {
      place.orbit = parent.orbit
      place.position = [place.position[0] + offset[0], place.position[1] + offset[1], place.position[2] + offset[2]]
    }
  }
  return places
}

/**
 * Keep the reference phases and full lunar envelopes in the solver. On screen,
 * spend that extra lane width only where the actual moons need it.
 */
export function balanceLobbyMoonLanes(places: OrbitPlace[], amount: number): OrbitPlace[] {
  if (amount <= 0) return places
  const lanes = places.filter(place => place.path && place.followsOrbit === undefined).sort((a, b) => a.orbit - b.orbit)
  const reserve = new Map<OrbitPlace, number>()
  for (const moon of places) {
    if (moon.parent === undefined) continue
    const parent = places[moon.parent]
    const extra = Math.hypot(...sub(moon.position, parent.position)) + moon.radius - parent.radius
    reserve.set(parent, Math.max(reserve.get(parent) ?? 0, extra))
  }

  const reductions = new Map<OrbitPlace, number>()
  let reduction = 0
  for (const [i, lane] of lanes.entries()) {
    if (i > 0) {
      const inner = lanes[i - 1]
      // Carry the previous reduction through its apoapsis. Removing the
      // lunar span this way leaves the full primary-to-primary envelope gap.
      const freed = (reserve.get(inner) ?? 0) + (reserve.get(lane) ?? 0)
      const innerFar = 1 + inner.path!.eccentricity, outerNear = 1 - lane.path!.eccentricity
      // Spend only actual radial slack on the two far gaps. Even at full
      // compaction the three-dimensional primary envelopes keep their margin.
      const spare = lane.orbit * outerNear - inner.orbit * innerFar
        - inner.radius - lane.radius - freed - orbitMinGap.value
      const tighten = lanes.length >= 4 && i >= lanes.length - 2 ? 0.75 * Math.max(0, spare) : 0
      reduction = (reduction * innerFar + (freed + tighten) * amount) / outerNear
    }
    reductions.set(lane, reduction)
  }

  if (reduction === 0) return places

  const anchor = (place: OrbitPlace) => places[place.parent ?? place.followsOrbit ?? -1] ?? place
  const travel = places.map(place => {
    const lane = place.parent === undefined ? place : places[place.parent]
    return scalePoint(lane.position, (reductions.get(anchor(place)) ?? 0) / lane.orbit)
  })
  let compact = 1
  for (const [i, moon] of places.entries()) {
    if (moon.parent === undefined) continue
    for (const [j, other] of places.entries()) {
      if (anchor(moon) === anchor(other) || (other.parent !== undefined && j < i)) continue
      const separation = sub(other.position, moon.position)
      const distance = Math.hypot(...separation)
      const clearance = moon.radius + other.radius + orbitMinGap.value / 2
      if (distance <= clearance) return places
      const lost = dot(sub(travel[j], travel[i]), separation) / distance
      if (lost <= 0) continue
      // Measuring on the safe separation axis gives a lower bound on true
      // distance throughout the blend. Ease in before reaching that bound.
      const slack = distance - clearance
      const cushion = Math.min(0.08, slack / 2)
      const left = slack + cushion - lost
      const retained = left >= 2 * cushion ? 1 : left <= 0
        ? Math.min(1, slack / lost) : 1 - (2 * cushion - left) ** 2 / (4 * cushion * lost)
      compact *= retained
    }
  }

  return places.map((place, i) => {
    const distance = (reductions.get(anchor(place)) ?? 0) * compact
    if (!distance) return place
    return { ...place, orbit: place.orbit - distance, position: sub(place.position, scalePoint(travel[i], compact)) }
  })
}

export function orbitLayout(bodies: readonly OrbitBody[], time: number, canonical = false, view?: OrbitView): OrbitPlace[] {
  return placesAt(orbitalPaths(bodies, canonical, view), time)
}

type LobbyOrbitBand = { near: number; far: number; rate: number; pass: number }
type LobbyStudyPhase = (id: string, phase: number, rate: number) => number

/** Carry the drawn lobby phase across layout changes. The shared ephemeris keeps its own clock. */
export class LobbyOrbitMotion {
  private roster = ''
  private key = ''
  private time = 0
  private started = 0
  private from: (LobbyOrbitBand | undefined)[] = []
  private to: (LobbyOrbitBand | undefined)[] = []
  private rates: number[] = []
  private phases: number[] = []
  moving = false

  sample(bodies: readonly OrbitBody[], time: number, now: number, held = false, display = false, study?: LobbyStudyPhase): OrbitPlace[] {
    const paths = orbitalPaths(bodies, false, display ? 'lobby-display' : 'lobby')
    const roster = bodies.map(body => [body.id, body.parent, body.roomOrbit?.anchor, body.roomOrbit?.phase].join(',')).join('|')
    const goal = paths.map(path => path.path && path.rate !== undefined ? {
      near: path.orbit * (1 - path.path.eccentricity),
      far: path.orbit * (1 + path.path.eccentricity),
      rate: path.rate,
      pass: (path.sweepOrbit ?? path.orbit) - path.orbit,
    } : undefined)
    const key = goal.map(band => band ? [band.near, band.far, band.rate, band.pass].join(',') : '').join('|')
    const reset = this.to.length === 0 || roster !== this.roster
    const delta = time - this.time
    if (reset) {
      this.roster = roster
      this.key = key
      this.from = this.to = goal
      this.moving = false
    }

    // Radius and speed use presentation time. The phase advances only on the orbit clock.
    const progress = this.moving ? Math.min(1, (now - this.started) / 320) : 1
    const blend = smootherstep(progress)
    const bands = this.to.map((target, i) => {
      const start = this.from[i]
      if (!target || !start || progress === 1) return target
      return {
        near: mix(start.near, target.near, blend),
        far: mix(start.far, target.far, blend),
        rate: mix(start.rate, target.rate, blend),
        pass: mix(start.pass, target.pass, blend),
      }
    })
    if (reset || (held && delta !== 0) || delta < 0) {
      // A capture changing its supplied clock is an explicit seek, unlike a fit change at that clock.
      // Reduce the epoch angle before adding the first small frame step after a seek or hold.
      this.phases = paths.map(path => (path.phaseAt?.(time) ?? 0) % (2 * Math.PI))
    } else if (delta !== 0) {
      for (const [i, band] of bands.entries()) {
        if (band) this.phases[i] = (this.phases[i] + delta * (this.rates[i] + band.rate) / 2) % (2 * Math.PI)
      }
    }

    this.time = time
    this.rates = bands.map(band => band?.rate ?? 0)
    if (key !== this.key) {
      // A new edit starts at the shape already drawn, even partway through another edit.
      this.key = key
      this.started = now
      this.from = bands
      this.to = goal
      this.moving = true
    } else if (progress === 1) this.moving = false

    const samples = bands.map((band, i) => {
      if (!band) return undefined
      const id = bodies[i].id
      return {
        phase: study && id ? study(id, this.phases[i], band.rate) : this.phases[i],
        orbit: (band.near + band.far) / 2,
        eccentricity: (band.far - band.near) / (band.far + band.near),
        pass: band.pass,
      }
    })
    if (progress < 1) {
      // Interpolating periapsis and apoapsis preserves the base lane gaps. Limit
      // breathing to the clearance available on the interpolated ellipses, too.
      const lanes = samples.flatMap((sample, i) => sample ? [{ sample, i }] : [])
        .sort((a, b) => a.sample.orbit - b.sample.orbit)
      const maxE = Math.max(0, ...lanes.map(({ sample }) => sample.eccentricity))
      const reach = (i: number) => paths[i].reach - (paths[i].sweepOrbit ?? paths[i].orbit) * (1 + paths[i].path!.eccentricity)
      let passLimit = Infinity
      for (const [j, { sample, i }] of lanes.entries()) {
        const band = bands[i]!
        if (j === 0) passLimit = (band.near - INNER) / (1 - sample.eccentricity)
        else if (maxE > 0) {
          const previous = lanes[j - 1].i
          const gap = band.near - bands[previous]!.far - reach(i) - reach(previous)
          passLimit = Math.min(passLimit, (gap - orbitMinGap.value) / (2 * maxE))
        }
      }
      for (const { sample } of lanes) sample.pass = Math.max(0, Math.min(sample.pass, passLimit))
    }
    const moonPhases = study && paths.map((path, i) => {
      const id = bodies[i].id
      if (!id || path.parent === undefined || bodies[i].roomOrbit || !path.phaseAt) return undefined
      const period = display ? LOBBY_MOON_PERIOD : planetDayLength(id.split('~')[0])
      return study(id, path.phaseAt(time), 2 * Math.PI / period)
    })
    return placesAt(paths, time, samples, moonPhases || undefined)
  }
}

export function orbitalPaths(bodies: readonly OrbitBody[], canonical = false, view?: OrbitView) {
  /**
   * `orbitTime`, when given, places the planets round the Sun at that time while a moon's month
   * still runs on `time`: the world's sky holds the planets at its season (dayCycle.ts,
   * seasonOrbitTime) and its moons keep going round. The lobby passes one time for both.
   */
  const count = Math.min(MAX, bodies.length), places: OrbitPath[] = new Array(count)
  const indices = Array.from({ length: count }, (_, index) => index).filter(index => !bodies[index].roomOrbit)
  const parentOf = (i: number) => {
    const id = bodies[i].parent
    const p = id === undefined ? -1 : bodies.findIndex((b, j) => j < count && j !== i && b.id === id && b.parent === undefined)
    return p < 0 ? undefined : p
  }
  const moons = new Map<number, number[]>()
  for (const i of indices) { const p = parentOf(i); if (p !== undefined) moons.set(p, [...(moons.get(p) ?? []), i]) }
  const isMoon = (i: number) => parentOf(i) !== undefined
  const order = indices.filter(i => !isMoon(i)).sort((a, b) => bodies[b].heat - bodies[a].heat || a - b)
  const lobby = view !== undefined
  const display = view === 'lobby-display'
  const radiusAt = (i: number) => {
    if (!lobby) return worldRadius(bodies[i].size)
    return isMoon(i) ? Math.min(worldRadius(bodies[i].size), PLANET * 0.6) : PLANET
  }
  // A planet's reach: its own radius, or its farthest moon's swing round it.
  const span = (i: number) => {
    const radius = radiusAt(i)
    return Math.max(radius, ...(moons.get(i) ?? []).map((m, k) => moonDistance(radius, radiusAt(m)) + k * 0.6 + radiusAt(m)))
  }
  const shapeFor = lobby ? lobbyOrbitShape : orbitShape
  const lanes = order.map((index, lane) => {
    const shape = shapeFor(lane)
    return { ...shape, inclination: shape.inclination * (display ? 0.6 * ringTilt.value : 1), span: span(index) }
  })
  const outer = lanes.length - 1
  // Only the lobby draws each lane with its full ellipse. The physical sky keeps its existing shapes.
  const requestedTightness = canonical || outer < 3 ? 0 : orbitOuterTightness.value
  const ordinaryTightness = lobbyResonantOrbits.value > 0 ? 0 : requestedTightness
  const originalEccentricities = lanes.map(({ eccentricity }, i) => {
    if (!lobby) return i === outer ? eccentricity : i === outer - 1 ? eccentricity * 0.15 : 0
    const trim = 0.45 + 0.33 * i / Math.max(1, outer)
    return eccentricity * (1 - trim * requestedTightness)
  })
  const eccentricities = lobby && requestedTightness > 0
    ? lobbyBalancedEccentricities(originalEccentricities, requestedTightness) : originalEccentricities
  const passShift = lobby && !display ? LOBBY_PASS_SHIFT * requestedTightness : 0
  // Passing offsets never decrease from an inner lane to an outer one. Only the
  // different eccentricities can shrink a radial gap, by at most this reserve.
  const reserve = 2 * passShift * Math.max(0, ...originalEccentricities)
  const clearance = orbitMinGap.value + reserve
  const wide = spaceOrbits(lanes, lobby ? lanes.map(lane => lane.eccentricity) : eccentricities,
    canonical, lobby ? 0 : ordinaryTightness)
  const spaced = lobby && requestedTightness > 0
    ? compactLobbyOrbits(lanes, originalEccentricities, eccentricities, wide, requestedTightness, passShift, clearance) : wide
  const chain = lobby && requestedTightness > 0
    ? resonantChain(lanes, eccentricities, spaced[outer], mix(CLEAR, orbitMinGap.value, requestedTightness) + reserve,
      (INNER + passShift) / (1 - eccentricities[0]), wide[outer],
      (spaced[outer] - spaced[0]) / outer)
    : resonantChain(lanes, eccentricities, spaced[outer])
  // The lobby draws its own rings. The solvers above still give the reference layout its
  // radii, which set the camera's distance (fitDistance) and each world's sky.
  const orbits = display ? lobbyRingOrbits(lanes, eccentricities, PLANET) : chain?.orbits ?? spaced
  const outerRate = chain ? RATE * Math.pow(INNER / orbits[outer], 1.5) : 0
  order.forEach((index, lane) => {
    const radius = radiusAt(index), shape = lanes[lane]
    const e = eccentricities[lane] * (!lobby && lane >= outer - 1 ? 1 - ordinaryTightness : 1)
    const orbit = orbits[lane], sweepOrbit = orbit + passShift
    const reach = sweepOrbit * (1 + e) + shape.span
    // The orbit's plane: the flat plane turned about the line of nodes by the inclination.
    const node: Vec = [Math.cos(shape.node), 0, Math.sin(shape.node)]
    const up: Vec = [0, 1, 0]
    const normal = turnAbout(up, node, shape.inclination)
    // Pull the far guide partway toward its Moon-bearing neighbor. Rotate the
    // path basis and the centre together so the globe stays on the same guide.
    let alignAxis: Vec | undefined, alignment = 0
    if (lobby && lane === outer && moons.has(order[lane - 1]) && !moons.has(index)) {
      const inner = lanes[lane - 1]
      const innerNormal = turnAbout(up, [Math.cos(inner.node), 0, Math.sin(inner.node)], inner.inclination)
      const axis = cross(normal, innerNormal)
      const sine = Math.hypot(...axis)
      if (sine > 1e-8) {
        alignAxis = scalePoint(axis, 1 / sine)
        alignment = 0.65 * Math.atan2(sine, dot(normal, innerNormal))
      }
    }
    const orient = (point: Vec): Vec => {
      const tilted = turnAbout(point, node, shape.inclination)
      return alignAxis ? turnAbout(tilted, alignAxis, alignment) : tilted
    }
    // The display keeps its formation while the resonance solver still picks
    // the guides. Reference paths keep their original Kepler and chain rates.
    const rate = display ? 2 * Math.PI / LOBBY_ORBIT_PERIOD
      : chain ? outerRate * chain.turns[lane] / chain.turns[outer] : RATE * Math.pow(INNER / orbit, 1.5)
    const begins = display ? lobbyDisplayPhase(lane, order.length)
      : chain ? chain.phases[lane] * Math.PI * 2 : 0.9 + lane * 2.399963
    const phaseAt = (time: number) => begins + (display ? time % LOBBY_ORBIT_PERIOD : time) * rate
    const positionAt = (time: number, orbitTime = time, sample?: LobbyOrbitSample) => {
      const mean = sample?.phase ?? phaseAt(orbitTime)
      const axis = sample?.orbit ?? orbit, eccentricity = sample?.eccentricity ?? e
      const r = axis * (1 - eccentricity * eccentricity) / (1 + eccentricity * Math.cos(mean - shape.perihelion))
      return orient([Math.cos(mean) * r, 0, Math.sin(mean) * r])
    }
    const nearest = orient([Math.cos(shape.perihelion), 0, Math.sin(shape.perihelion)])
    places[index] = { positionAt, phaseAt, radius, orbit, reach, rate, ...(passShift > 0 ? { sweepOrbit } : {}), ...(chain && !display ? { turns: chain.turns[lane] } : {}), path: { normal: orient(up), nearest, eccentricity: e } }
    for (const [k, moon] of (moons.get(index) ?? []).entries()) {
      const mr = radiusAt(moon), d = moonDistance(radius, mr) + k * 0.6
      // A moon's month: quick enough to watch it go round, slow enough to stay calm.
      const tilt = (8 + k * 5) * Math.PI / 180
      const axis: Vec = [Math.cos(shape.node + 1), 0, Math.sin(shape.node + 1)]
      const period = display ? LOBBY_MOON_PERIOD : planetDayLength(bodies[moon].id?.split('~')[0] ?? 'moon')
      const monthPhaseAt = (time: number) => (time % period) * 2 * Math.PI / period
      places[moon] = { radius: mr, orbit, reach, parent: index, phaseAt: monthPhaseAt, positionAt(time, orbitTime = time, sample, moonPhase) {
        const p = positionAt(orbitTime, orbitTime, sample)
        const phaseOfOrbit = moonPhase ?? monthPhaseAt(time)
        if (lunarLock.value) {
          // Solve the Sun-parent-moon triangle in the tilted equatorial plane.
          // Measuring sunlight at the moon includes parallax even on this compact orbit.
          const ct = Math.cos(TILT), st = Math.sin(TILT)
          const z = st * p[1] + ct * p[2]
          const phase = Math.PI - phaseOfOrbit
          const angle = Math.atan2(p[0], z) - phase - Math.asin(d * Math.sin(phase) / Math.sqrt(p[0] * p[0] + z * z))
          const dz = d * Math.cos(angle)
          return [p[0] + d * Math.sin(angle), p[1] + st * dz, p[2] + ct * dz]
        }
        const turn = 0.6 + k * 1.9 + phaseOfOrbit
        const offset = turnAbout([Math.cos(turn) * d, 0, Math.sin(turn) * d], axis, tilt)
        return [p[0] + offset[0], p[1] + offset[1], p[2] + offset[2]]
      } }
    }
  })
  for (let i = 0; i < count; i++) {
    const room = bodies[i].roomOrbit
    if (!room) continue
    const anchorIndex = indices.find(index => bodies[index].id === room.anchor)
    const anchor = anchorIndex === undefined ? undefined : places[anchorIndex]
    if (!anchor) throw new Error('Public room orbit requires its recipe anchor')
    const phase = room.phase / 360
    places[i] = { ...anchor, radius: anchor.radius * ROOM_GLOBE_SHARE, path: undefined,
      ...(lobby ? { followsOrbit: anchorIndex } : {}), positionAt(time, orbitTime = time, sample) {
      const offset = phase * 2 * Math.PI
      if (anchor.rate) return anchor.positionAt(time, orbitTime + offset / anchor.rate,
        sample && { ...sample, phase: sample.phase + offset })
      return anchor.positionAt(time + phase * planetDayLength(room.anchor), orbitTime, sample)
    } }
  }
  return places
}
/** The camera distance at which the whole system fits the short side of the screen, with a margin. */
export function fitDistance(bodies: readonly OrbitBody[]): number {
  // Keep the opening projection of the inner planets steady when an outer ring moves inward.
  const reference = orbitLayout(bodies, 0, true)
  const placed = orbitLayout(bodies, 0, false, 'lobby')
  return Math.max(...reference.map(place => place.reach), ...placed.map(place => place.reach), INNER) * 1.08 / VIEW_TAN
}
/**
 * The default view's distance: closer than the whole system (lobby.zoom, the owner's framing of
 * 16 November 2026, with the outer orbit running off the screen), and on a phone held upright its
 * own share (lobby.zoomPortrait) that keeps the wordmark and the inner planets on screen. A pinch
 * or wheel can still reveal the outer orbits; the view returns here when left alone.
 */
export function openingDistance(bodies: readonly OrbitBody[], width: number, height: number): number {
  const portraitPhone = width > 0 && width <= 600 && height > width * 1.2
  return fitDistance(bodies) * (portraitPhone ? lobbyZoomPortrait.value : lobbyZoom.value)
}
/** The body a galaxy world is laid out as: its recipe's, or an ordinary planet's. */
export function bodyOf(world: GalaxyWorld): OrbitBody {
  // A world still forming is molten: it belongs close in, among the hot worlds.
  if (world.forming) return { size: 1, heat: 0.95 }
  const recipe = world.recipe ?? world.id.split('~')[0]
  // A rehearsal copy ("alpine~1") is its own body: its moon stays with the real planet.
  return { ...(planetById(recipe)?.body ?? ORDINARY_BODY), id: world.id,
    ...(world.roomPhase !== undefined ? { roomOrbit: { anchor: recipe, phase: world.roomPhase } } : {}) }
}
/**
 * The world a tap at (x, y) means. On a disc, the nearest disc there: the one that is seen,
 * since a tap is a drop and must never land on a world hidden behind it. Just off every disc,
 * a generous margin on small screens picks the closest edge.
 */
export function pickWorld(screen: readonly { id: string; x: number; y: number; radius: number; visible: boolean; depth: number }[], x: number, y: number, margin = 22): string | undefined {
  let onId: string | undefined, onDepth = Infinity
  let nearId: string | undefined, nearDist = margin
  for (let i = 0; i < screen.length; i++) {
    const s = screen[i]
    if (!s.visible) continue
    const dx = s.x - x, dy = s.y - y
    const d = Math.sqrt(dx * dx + dy * dy) - s.radius
    if (d < 0) {
      if (s.depth < onDepth) { onDepth = s.depth; onId = s.id }
    } else if (d < nearDist) {
      nearDist = d; nearId = s.id
    }
  }
  return onId ?? nearId
}
/** Keep overlapping centers independently reachable without altering radii or depth order. */
export function separateLobbyDiscs(discs: LabelPlace[], bounds: ScreenBox, sun: ScreenDisc,
  blockers: readonly ScreenBox[] = [], gap = 2): void {
  const move = (disc: LabelPlace, dx: number, dy: number) => {
    if (2 * disc.radius > Math.min(bounds.right - bounds.left, bounds.bottom - bounds.top)) return
    disc.x = Math.max(bounds.left + disc.radius, Math.min(bounds.right - disc.radius, disc.x + dx))
    disc.y = Math.max(bounds.top + disc.radius, Math.min(bounds.bottom - disc.radius, disc.y + dy))
  }
  const push = (disc: LabelPlace, obstacle: ScreenDisc, share: number): boolean => {
    const dx = disc.x - obstacle.x, dy = disc.y - obstacle.y
    const distance = Math.hypot(dx, dy)
    const overlap = disc.radius + obstacle.radius + gap - distance
    if (overlap <= 0.05) return false
    const outward = distance > 1e-5 ? [dx / distance, dy / distance] : [1, 0]
    move(disc, outward[0] * overlap * share, outward[1] * overlap * share)
    return true
  }
  for (const disc of discs) if (disc.visible) move(disc, 0, 0)
  for (let pass = 0; pass < 8; pass++) {
    let crowded = false
    for (let i = 0; i < discs.length; i++) {
      const disc = discs[i]
      if (!disc.visible) continue
      if (push(disc, sun, 1)) crowded = true
      for (const blocker of blockers) if (clearLobbyControl(disc, blocker, bounds, gap)) crowded = true
      for (let j = i + 1; j < discs.length; j++) {
        const other = discs[j]
        if (!other.visible) continue
        if (push(other, disc, 0.5)) {
          push(disc, other, 1)
          crowded = true
        }
      }
    }
    if (!crowded) break
  }
  // Honor controls even if a dense layout exhausts the separation iterations.
  for (const disc of discs) if (disc.visible) for (const blocker of blockers) clearLobbyControl(disc, blocker, bounds, gap)
}

function clearLobbyControl(disc: LabelPlace, box: ScreenBox, bounds: ScreenBox, gap: number): boolean {
  const radius = disc.radius
  if (2 * radius > Math.min(bounds.right - bounds.left, bounds.bottom - bounds.top)) return false
  const pad = radius + gap
  if (disc.x <= box.left - pad || disc.x >= box.right + pad ||
      disc.y <= box.top - pad || disc.y >= box.bottom + pad) return false
  // Use the nearest available exit. A dock flush with an edge can only be
  // cleared on its open sides.
  const exits: [number, number][] = []
  const left = box.left - pad, right = box.right + pad, top = box.top - pad, bottom = box.bottom + pad
  if (left >= bounds.left + radius) exits.push([left - disc.x, 0])
  if (right <= bounds.right - radius) exits.push([right - disc.x, 0])
  if (top >= bounds.top + radius) exits.push([0, top - disc.y])
  if (bottom <= bounds.bottom - radius) exits.push([0, bottom - disc.y])
  const exit = exits.reduce<[number, number] | undefined>((best, step) =>
    !best || Math.abs(step[0] + step[1]) < Math.abs(best[0] + best[1]) ? step : best, undefined)
  if (!exit) return false
  disc.x += exit[0]
  disc.y += exit[1]
  return true
}

/**
 * The bottom-right dock has a rounded exclusion boundary one globe limb away.
 * Move diagonally away from the corner so equal penetration never changes the
 * correction axis. The rounded boundary meets both flat sides tangentially.
 */
function clearLobbyDock(disc: LabelPlace, dock: ScreenBox, bounds: ScreenBox, limb: number): void {
  const padding = limb + 8
  if (2 * limb > Math.min(bounds.right - bounds.left, bounds.bottom - bounds.top)) return
  const x = disc.x - dock.left, y = disc.y - dock.top
  const difference = x - y
  const penetration = Math.abs(difference) >= padding ? Math.min(x, y) + padding
    : (x + y + Math.sqrt(2 * padding * padding - difference * difference)) / 2
  // Start gently outside the required margin and meet the full correction
  // with matching velocity. The added ease can only increase clearance.
  const approach = 4
  if (penetration <= -approach) return
  const shift = penetration >= approach ? penetration : (penetration + approach) ** 2 / (4 * approach)
  const left = Math.min(disc.x, bounds.left + limb), top = Math.min(disc.y, bounds.top + limb)
  disc.x = Math.max(left, disc.x - shift)
  disc.y = Math.max(top, disc.y - shift)
}

interface OverviewViewport {
  width: number
  height: number
  frame: Readonly<Vec>
  bounds: ScreenBox
  blockers: readonly ScreenBox[]
  landscape?: boolean
  dock?: ScreenBox
  /** A portrait screen whose drawn orbits are squeezed to its width (lobbyWidthSqueeze). */
  squeeze?: boolean
}

type OverviewView = ReturnType<typeof poseView>
export type OverviewPose = { yaw: number; pitch: number; distance: number }

/** How the frame compresses orbit positions before projecting them (lobbyOrbitTransform). */
export interface LobbyOrbitTransform {
  /** Across, into the short landscape sky column or a portrait screen's width: 1 for none. */
  readonly horizontal: number
  /** The Sun's on-screen axes the compressions act about. */
  readonly axisX: Vec
  readonly axis: Vec
}

/**
 * The drawn orbit transform (#747): the frame and the selected view's heading choice both use this,
 * so the view is chosen for the picture that is drawn. `squeezeWidth` is the short landscape sky
 * column's width or a portrait screen's width when lobby.portraitSqueeze is on.
 */
export function lobbyOrbitTransform(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>, hostWidth: number, hostHeight: number,
  framing: Readonly<Vec>, squeezeWidth: number | undefined): LobbyOrbitTransform {
  const sunDepth = Math.max(0.001, -dot(view.eye, view.forward))
  const sunSlope = -dot(view.eye, view.up) / sunDepth, sunSlopeX = -dot(view.eye, view.right) / sunDepth
  let horizontal = 1
  // The squeeze fits the orbits round the Sun. With the Sun beside or behind the camera (flying to a
  // world, or its close view) its clamped depth would make the slope, the Sun's screen x and the
  // squeeze meaningless and throw every planet thousands of screens sideways: no squeeze there.
  const sunAhead = -dot(view.eye, view.forward), eyeReach = Math.hypot(view.eye[0], view.eye[1], view.eye[2])
  if (squeezeWidth !== undefined && sunAhead > 0.2 * eyeReach) {
    const half = Math.min(hostWidth, hostHeight) / 2
    const [right, left, radius] = lobbyOrbitExtent(places, view, half, view.right)
    const scale = framing[2]
    const sunX = hostWidth * framing[0] + sunSlopeX * half * scale / view.tan
    horizontal = lobbyOrbitWidthCompression(squeezeWidth, sunX, scale, right, left, radius)
  }
  return {
    horizontal,
    axisX: [view.right[0] - view.forward[0] * sunSlopeX, view.right[1] - view.forward[1] * sunSlopeX, view.right[2] - view.forward[2] * sunSlopeX],
    axis: [view.up[0] - view.forward[0] * sunSlope, view.up[1] - view.forward[1] * sunSlope, view.up[2] - view.forward[2] * sunSlope],
  }
}

/**
 * Orbit positions as drawn: vertically by the framing's orbit `compression` and across by the
 * transform, both about the Sun's axes. With a squeeze, a moon keeps its own local orbit about its
 * compressed parent. `places` is not changed.
 */
export function lobbyDrawnPositions(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>, transform: LobbyOrbitTransform,
  compression: number, squeezed: boolean): Vec[] {
  const compress = (point: Vec): Vec => {
    if (compression < 1) point = compressLobbyOrbitPoint(point, transform.axis, view.up, compression)
    if (transform.horizontal < 1) point = compressLobbyOrbitPoint(point, transform.axisX, view.right, transform.horizontal)
    return point
  }
  if (squeezed) {
    const centres = places.map(place => place.position)
    return places.map(place => {
      const parent = place.parent === undefined ? undefined : centres[place.parent]
      if (!parent) return compress(place.position)
      // Move the parent orbit into the sky column, preserving the moon's own local orbit.
      const centre = compress(parent), offset = sub(place.position, parent)
      return [centre[0] + offset[0], centre[1] + offset[1], centre[2] + offset[2]]
    })
  }
  return compression < 1 ? places.map(place => compress(place.position)) : places.map(place => place.position)
}

export function overviewProjection(view: OverviewView, viewport: Pick<OverviewViewport, 'width' | 'height' | 'frame'>) {
  const { width, height, frame } = viewport
  const half = Math.min(width, height) * frame[2] / 2
  const cx = width * frame[0], cy = height * (1 - frame[1])
  const project = (point: Vec, radius: number, airDepth = 0) => {
    const d = sub(point, view.eye), depth = dot(d, view.forward)
    const scale = half / (Math.max(0.001, depth) * view.tan)
    const x = dot(d, view.right), y = dot(d, view.up)
    const normalRadius = radius * scale
    // The maximum silhouette extent from the projected center points away
    // from the optical axis. Near the edge it exceeds the picking radius.
    const slope = Math.hypot(x, y) / Math.max(0.001, depth)
    const shell = airDepth > 0 ? radius * (1 + LOBBY_AIR_SHELL * Math.sqrt(airDepth)) + 1e-5 : radius
    const ratio = Math.min(0.99, shell / Math.max(0.001, depth))
    const limb = shell * scale * (Math.sqrt(1 + slope * slope - ratio * ratio) + slope * ratio) / (1 - ratio * ratio)
    return { x: cx + x * scale, y: cy - y * scale, radius: normalRadius, limb, depth, visible: depth > 0 }
  }
  const sun = { ...project([0, 0, 0], 0), radius: Math.max(6, half * 0.04) }
  return { project, sun, half }
}

/** Headings the lap is judged at: the slow drift (swing) carries any view round to all of them. */
const LAP_YAWS = 16
/**
 * Least gap, px, the pose choices accept between two unrelated globes' silhouettes over a lap. Not
 * a look: room for what the lap and heading samples can miss between them, so globes that pass the
 * choice are apart on screen. Wider gaps are reported against 8 px (2 px in short landscape).
 */
export const LOBBY_PAIR_MIN_GAP = 2
/** The same between a globe and the Sun's own disc (#1073): room for what falls between the samples. */
export const LOBBY_SUN_MIN_GAP = 2

/**
 * Over a sampled lap (`cycle`) and every heading the drift reaches, for one tilt and distance:
 * `pair`, the smallest gap, px, between the drawn silhouettes of two globes that are not a moon
 * and its own planet (#747), and `sun`, the smallest between any globe and the Sun's disc, in
 * front of it or behind (#1073). Silhouettes are the solid globe's limb (overviewProjection, no
 * atmosphere shell), as drawn: the short landscape view and a portrait screen's width squeeze. A
 * moon may still pass in front of or behind its own planet.
 */
export function lobbyLapGaps(cycle: readonly (readonly OrbitPlace[])[], pitch: number, distance: number, yaw0: number,
  viewport: Pick<OverviewViewport, 'width' | 'height' | 'frame' | 'landscape' | 'squeeze'>, yaws = LAP_YAWS): { pair: number; sun: number } {
  let pair = Infinity, least = Infinity
  for (let i = 0; i < yaws; i++) {
    const pose = { yaw: yaw0 + i * 2 * Math.PI / yaws, pitch, reach: distance, target: [0, 0, 0] as Vec }
    const view = viewport.landscape ? shortLandscapeOrbitView(pose) : poseView(pose, VIEW_TAN)
    const { project, sun } = overviewProjection(view, viewport)
    for (const frame of cycle) {
      const centres = viewport.squeeze
        ? squeezeLobbyPlaces(frame, view, lobbyWidthSqueeze(frame, view, viewport.width, viewport.height, viewport.frame))
        : frame.map(place => place.position)
      const discs = frame.map((place, k) => project(centres[k], place.radius))
      for (let a = 0; a < discs.length; a++) {
        if (!discs[a].visible) continue
        least = Math.min(least, Math.hypot(discs[a].x - sun.x, discs[a].y - sun.y) - discs[a].limb - sun.radius)
        for (let b = 0; b < a; b++) {
          if (!discs[b].visible || frame[a].parent === b || frame[b].parent === a) continue
          pair = Math.min(pair, Math.hypot(discs[a].x - discs[b].x, discs[a].y - discs[b].y) - discs[a].limb - discs[b].limb)
        }
      }
    }
  }
  return { pair, sun: least }
}

/** Choose a single arrival camera using the actual phase. No clock jump or per-frame reframing. */
/**
 * `cycle`, when given, is the display formation sampled over one full period. Nothing moves a
 * planet per frame (#747), so the chosen pose must keep every planet inside the screen for the
 * whole cycle, not only at arrival. Unrelated globes must also stay apart over the cycle at every
 * heading the drift reaches, and every globe clear of the Sun's disc (lobbyLapGaps, #1073: seen
 * from the usual low tilt the inner worlds passed across it). The usual choice is checked first and
 * kept when it does: a view already clear over the lap keeps its composition and costs one more lap
 * check. Only when it crowds are the other candidates judged by the same rule, and the best of those
 * that hold it is taken; where none also fits the screen, a crowded one is scored by its shortfall.
 * When none can keep them all clear, the usual choice stands (honest occlusion).
 */
export function chooseLobbyOverviewPose(places: readonly OrbitPlace[], home: OverviewPose, viewport: OverviewViewport,
  cycle: readonly (readonly OrbitPlace[])[] = []): OverviewPose {
  const { bounds, blockers } = viewport
  if (!places.length) return home
  const zooms = [1, 1.15, 1.32, 1.5, 1.7], pitches = [home.pitch, 0.44, 0.48, 0.62]
  // Left alone the view drifts round in yaw (swing), so the whole lap must stay inside the
  // screen at every yaw the drift reaches, for a given zoom and tilt.
  const axisX = viewport.width * viewport.frame[0], axisY = viewport.height * (1 - viewport.frame[1])
  const offAxisLimit = Math.sqrt(1.15 * 1.15 - 1) * Math.min(viewport.width, viewport.height) * viewport.frame[2] / 2 / VIEW_TAN
  const lapClearance = (zoom: number, pitch: number) => {
    if (!cycle.length) return Infinity
    let worst = Infinity
    for (let i = 0; i < 16 && worst > -Infinity; i++) {
      const pose = { yaw: home.yaw + i * Math.PI / 8, pitch, reach: home.distance * zoom, target: [0, 0, 0] as Vec }
      const view = viewport.landscape ? shortLandscapeOrbitView(pose) : poseView(pose, VIEW_TAN)
      const { project } = overviewProjection(view, viewport)
      const squeeze = viewport.squeeze ? lobbyWidthSqueeze(places, view, viewport.width, viewport.height, viewport.frame) : undefined
      for (const frame of cycle) for (const [k, centre] of (squeeze ? squeezeLobbyPlaces(frame, view, squeeze) : frame.map(p => p.position)).entries()) {
        const place = frame[k], disc = project(centre, place.radius)
        if (!disc.visible) return -Infinity
        worst = Math.min(worst, disc.x - bounds.left - disc.radius, bounds.right - disc.x - disc.radius,
          disc.y - bounds.top - disc.radius, bounds.bottom - disc.y - disc.radius)
        // A tall portrait view is wide in angle: keep every globe near enough the optical axis
        // that perspective stretches it by at most 15% (#747: Glacial drawn as an egg).
        if (squeeze) worst = Math.min(worst, offAxisLimit - Math.hypot(disc.x - axisX, disc.y - axisY))
      }
    }
    return worst
  }
  const edges = new Map<string, number>()
  const choose = (pairShortfall: (zoom: number, pitch: number) => number): OverviewPose => {
    let best = home, bestScore = -Infinity
    // Never closer than the arrival distance: a nearer camera stretches a passing globe off axis.
    for (const zoom of zooms) for (const pitch of pitches) {
      const key = `${zoom},${pitch}`
      if (!edges.has(key)) edges.set(key, lapClearance(zoom, pitch))
      const lap = Math.min(edges.get(key)!, pairShortfall(zoom, pitch))
      for (let i = 0; i < 16; i++) {
        const yaw = home.yaw + i * Math.PI / 8, distance = home.distance * zoom
        const pose = { yaw, pitch, reach: distance, target: [0, 0, 0] as Vec }
        const view = viewport.landscape ? shortLandscapeOrbitView(pose) : poseView(pose, VIEW_TAN)
        const { project, sun } = overviewProjection(view, viewport)
        const squeeze = viewport.squeeze ? lobbyWidthSqueeze(places, view, viewport.width, viewport.height, viewport.frame) : undefined
        const centres = squeeze ? squeezeLobbyPlaces(places, view, squeeze) : places.map(place => place.position)
        const discs = places.map((place, k) => project(centres[k], place.radius))
        if (discs.some(disc => !disc.visible)) continue
        let clearance = Infinity, meanX = 0
        for (const [j, disc] of discs.entries()) {
          meanX += disc.x
          clearance = Math.min(clearance, disc.x - bounds.left - disc.radius, bounds.right - disc.x - disc.radius,
            disc.y - bounds.top - disc.radius, bounds.bottom - disc.y - disc.radius)
          clearance = Math.min(clearance, Math.hypot(disc.x - sun.x, disc.y - sun.y) - disc.radius - sun.radius)
          for (let k = 0; k < j; k++) {
            const other = discs[k]
            clearance = Math.min(clearance, Math.hypot(disc.x - other.x, disc.y - other.y) - disc.radius - other.radius)
          }
          for (const blocker of blockers) {
            const dx = Math.max(blocker.left - disc.x, disc.x - blocker.right, 0)
            const dy = Math.max(blocker.top - disc.y, disc.y - blocker.bottom, 0)
            clearance = Math.min(clearance, Math.hypot(dx, dy) - disc.radius)
          }
        }
        clearance = Math.min(clearance, lap)
        const imbalance = Math.abs(meanX / discs.length - sun.x)
        // First protect the targets. Once clear, favor balance and the owner's zoom/tilt.
        const score = Math.min(18, clearance) - imbalance * 0.16 - (zoom - 1) * 24 - Math.abs(pitch - home.pitch) * 12
        if (score > bestScore) { bestScore = score; best = { yaw, pitch, distance } }
      }
    }
    return best
  }
  const usual = choose(() => Infinity)
  if (!cycle.length) return usual
  // How far, px, a tilt and distance is from keeping the whole lap clear; zero or more is clear.
  const spare = (pitch: number, distance: number) => {
    const gaps = lobbyLapGaps(cycle, pitch, distance, home.yaw, viewport)
    return Math.min(gaps.pair - LOBBY_PAIR_MIN_GAP, gaps.sun - LOBBY_SUN_MIN_GAP)
  }
  if (spare(usual.pitch, usual.distance) >= 0) return usual
  // A view that is clear and holds the whole lap on screen exists on nearly every screen: then only
  // such views compete (a crowded one must not win on balance), and no other needs measuring.
  const fits = zooms.flatMap(zoom => pitches.map(pitch => ({ zoom, pitch, key: `${zoom},${pitch}` })))
  const clear = new Set(fits.filter(({ zoom, pitch, key }) => edges.get(key)! >= 0 && spare(pitch, home.distance * zoom) >= 0).map(view => view.key))
  if (clear.size) return choose((zoom, pitch) => clear.has(`${zoom},${pitch}`) ? Infinity : -Infinity)
  const spares = new Map(fits.map(({ zoom, pitch, key }) => [key, spare(pitch, home.distance * zoom)]))
  if (![...spares.values()].some(room => room >= 0)) return usual
  return choose((zoom, pitch) => { const room = spares.get(`${zoom},${pitch}`)!; return room < 0 ? room : Infinity })
}

/**
 * The view for a selected world: the given (flatter) tilt and distance at the current heading,
 * turned by the smallest step up to `yawMax` only when the world is blocked there: overlapped
 * by a nearer globe, or crowded by another globe or the sun. Judged once, at selection.
 */
export function selectedWorldPose(places: readonly OrbitPlace[], index: number, pose: OverviewPose, yawMax: number,
  viewport: Pick<OverviewViewport, 'width' | 'height' | 'frame' | 'landscape' | 'squeeze'>): OverviewPose {
  // Judged as drawn: the short landscape view, and a portrait screen's width squeeze.
  const clearanceAt = (yaw: number) => {
    const at = { yaw, pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] as Vec }
    const view = viewport.landscape ? shortLandscapeOrbitView(at) : poseView(at, VIEW_TAN)
    const { project, sun } = overviewProjection(view, viewport)
    const centres = viewport.squeeze ? squeezeLobbyPlaces(places, view, lobbyWidthSqueeze(places, view, viewport.width, viewport.height, viewport.frame))
      : places.map(place => place.position)
    const discs = places.map((place, k) => project(centres[k], place.radius))
    const own = discs[index]
    if (!own?.visible) return -Infinity
    let clearance = Math.hypot(own.x - sun.x, own.y - sun.y) - own.radius - sun.radius
    for (const [k, disc] of discs.entries()) {
      if (k === index || !disc.visible) continue
      // A moon and its planet always sit close: only one actually covering the selected globe
      // (nearer, overlapping) blocks it. Any other globe blocks by crowding it too.
      const pair = places[k].parent === index || places[index].parent === k
      if (pair && disc.depth >= own.depth) continue
      const gap = Math.hypot(own.x - disc.x, own.y - disc.y) - own.radius - disc.radius
      clearance = Math.min(clearance, pair ? gap + Math.max(8, own.radius * 0.5) : gap)
    }
    return clearance - Math.max(8, own.radius * 0.5)
  }
  if (clearanceAt(pose.yaw) >= 0 || yawMax <= 0) return pose
  let best = { yaw: pose.yaw, clearance: clearanceAt(pose.yaw) }
  for (let step = 1; step <= 8; step++) for (const sign of [1, -1]) {
    const yaw = pose.yaw + sign * yawMax * step / 8
    const clearance = clearanceAt(yaw)
    if (clearance >= 0) return { ...pose, yaw }
    if (clearance > best.clearance) best = { yaw, clearance }
  }
  return { ...pose, yaw: best.yaw }
}

/** The display formation's turn rate, rad per second of the display orbit clock (one lap per LOBBY_ORBIT_PERIOD). */
export const LOBBY_FOLLOW_RATE = 2 * Math.PI / LOBBY_ORBIT_PERIOD
/** The steepest tilt the selected view may take on its own from the default flat one, rad. */
export const LOBBY_FOLLOW_MAX_PITCH = 0.2

export interface FollowHeadingInput {
  bodies: readonly OrbitBody[]
  /** The selected world. */
  index: number
  /** The display orbit clock at the choice. */
  clock: number
  /** The view now: yaw, the requested tilt and distance. */
  pose: OverviewPose
  /** The registry's largest turn for a selection (lobby.select.yawMax), rad: the whole budget from the tap. */
  yawMax: number
  /** The turn already taken since the tap, relative to the formation (the view's ease and the orbits' drift), rad. */
  turned?: number
  /** The steepest tilt allowed: the requested one, or up to LOBBY_FOLLOW_MAX_PITCH from the default. */
  pitchMax: number
  width: number
  height: number
  /** The settled framing, orbit compression and squeeze the frame draws with. */
  framing: Readonly<Vec>
  compression: number
  squeezeWidth: number | undefined
  landscape: boolean
  /** The open card's drawn top, px, when it sits below the scene (not beside it on the landscape rail). */
  cardTop?: number
  /**
   * The live banner fit's inputs, when the frame fits the scene above a card (portrait phones and the
   * short landscape rail): each scored moment then draws with the fit its own view gives
   * (lobbyBannerFit), not the one the starting view had. `bannerTop` is the top the fit uses, which can
   * differ from the drawn `cardTop` that is scored; `pan` is the details pan, held as it is.
   */
  bannerFit?: { frame: Readonly<Vec>; top: number; bannerTop: number; markHalf: number; pan: number
    /** The name's ink above the Sun at a tilt (lobbyMarkInkAbove), on the automatic portrait card only. */
    markAbove?: (pitch: number) => number
    /** The orbits' extent the frame holds for a seated view (#1030), in place of each moment's own. */
    extent?: readonly [number, number, number] }
}

/** The worst gaps of one pose over the lap ahead, px. `hard` must not be negative; `otherSun` is preferred. */
export interface FollowScore {
  /** The least of: the selected world to the Sun, unrelated silhouettes, the screen edges and the card. */
  hard: number
  /** The other planets to the Sun (a moon passing its own planet is not counted). */
  otherSun: number
  /** The selected world stays drawn on screen through the lap, and is pickable when its card opens. */
  selectedShown: boolean
}

export interface FollowChoice extends FollowScore {
  /** The turn from `pose.yaw`, rad, and the tilt. */
  turn: number
  pitch: number
  /** Which rule chose it: every planet clear of the Sun, the selected world's requirements only, or the least bad. */
  rule: 'all-clear' | 'clear' | 'least-bad'
  /** Chosen round the other seat (followSeatSearch): `turn` is then from that seat's heading. */
  other?: boolean
}

/**
 * The selected view's heading (#747), chosen once while its card is open, for a camera that turns
 * with the display formation (LOBBY_FOLLOW_RATE) so the composition holds as the worlds circle.
 * Each pose is judged over one lap ahead and the Moon's month, as the frame draws it (shared
 * lobbyOrbitTransform and lobbyDrawnPositions, the settled framing and card), at every sampled moment:
 * the selected world drawn, clear of the Sun, and pickable (its centre not under its moon or planet)
 * when its card opens; unrelated globes
 * (a moon included) apart; every globe inside the screen; nothing below the card's top. A body that
 * is not drawn fails the pose rather than being skipped. Every other planet clear of the Sun is
 * preferred; a moon may pass its own planet.
 *
 * Turns are tried nearest first, within `yawMax`, at the requested tilt, then (only when `pitchMax`
 * allows) a little steeper. The nearest pose with every planet clear of the Sun wins, else the nearest
 * meeting the selected world's requirements, else the pose with the best true worst gap. A pose is
 * abandoned early only once it can neither meet the requirements nor beat the best so far.
 * A generator, so the caller can spread the work over frames; one candidate per step.
 */
export function* followHeadingSearch(input: FollowHeadingInput): Generator<undefined, FollowChoice> {
  const { bodies, index, pose, width, height } = input
  const paths = orbitalPaths(bodies, false, 'lobby-display')
  const moons = paths.flatMap((path, i) => path.parent !== undefined ? [i] : [])
  // The opening moment as it is (the Moon where it is now), then the lap ahead over the Moon's month.
  const lap: { t: number; places: OrbitPlace[]; opening?: boolean }[] = [{ t: 0, places: placesAt(paths, input.clock), opening: true }]
  for (let k = 0; k < 24; k++) for (let m = 0; m < 8; m++) {
    const t = LOBBY_ORBIT_PERIOD * k / 24
    lap.push({ t, places: placesAt(paths, input.clock + t, undefined, paths.map((_, i) => moons.includes(i) ? m * Math.PI / 4 : undefined)) })
  }
  const fitInput = input.bannerFit
  // One value per tilt: the name stands on the camera's bearing, so the turn and the moment do not move it.
  const marks = new Map<number, number>()
  const markAt = (pitch: number) => {
    if (!fitInput?.markAbove) return undefined
    let above = marks.get(pitch)
    if (above === undefined) marks.set(pitch, above = fitInput.markAbove(pitch))
    return above
  }
  const score = (yaw: number, pitch: number, giveUpBelow: number): FollowScore => {
    let hard = Infinity, otherSun = Infinity, selectedShown = true
    const fits = new Map<number, { framing: Readonly<Vec>; compression: number }>()
    const markAbove = markAt(pitch)
    for (const { t, places, opening } of lap) {
      const at = { yaw: yaw - LOBBY_FOLLOW_RATE * t, pitch, reach: pose.distance, target: [0, 0, 0] as Vec }
      const view = input.landscape ? shortLandscapeOrbitView(at) : poseView(at, VIEW_TAN)
      let fit = fits.get(t)
      if (!fit) {
        if (fitInput) {
          const live = lobbyBannerFit(fitInput.frame, places, view, width, height, fitInput.top, fitInput.bannerTop, fitInput.markHalf, markAbove, fitInput.extent)
          fit = { framing: [live.frame[0], live.frame[1] + fitInput.pan / height, live.frame[2]], compression: live.compression }
        } else fit = { framing: input.framing, compression: input.compression }
        fits.set(t, fit)
      }
      const { framing, compression } = fit
      const { project, sun } = overviewProjection(view, { width, height, frame: framing })
      const transform = lobbyOrbitTransform(places, view, width, height, framing, input.squeezeWidth)
      const drawn = lobbyDrawnPositions(places, view, transform, compression, input.squeezeWidth !== undefined)
      const discs = places.map((place, k) => project(drawn[k], place.radius))
      for (let a = 0; a < discs.length; a++) {
        const A = discs[a]
        if (!A.visible) { hard = -Infinity; if (a === index) selectedShown = false; continue }
        const edge = Math.min(A.x - A.limb, width - A.x - A.limb, A.y - A.limb, height - A.y - A.limb)
        if (a === index && (A.x < 0 || A.x > width || A.y < 0 || A.y > height)) { selectedShown = false; hard = -Infinity }
        hard = Math.min(hard, edge)
        if (input.cardTop !== undefined) hard = Math.min(hard, input.cardTop - (A.y + A.limb))
        if (places[a].parent === undefined) {
          const toSun = Math.hypot(A.x - sun.x, A.y - sun.y) - A.limb - sun.radius
          if (a === index) hard = Math.min(hard, toSun); else otherSun = Math.min(otherSun, toSun)
        } else if (a === index) hard = Math.min(hard, Math.hypot(A.x - sun.x, A.y - sun.y) - A.limb - sun.radius)
        for (let b = 0; b < a; b++) {
          const B = discs[b]
          if (!B.visible) continue
          const gap = Math.hypot(A.x - B.x, A.y - B.y) - A.limb - B.limb
          if (places[a].parent === b || places[b].parent === a) {
            // A moon may pass its own planet, but the selected one stays pickable as its card opens:
            // its centre not under the nearer of the two.
            const centre = Math.hypot(A.x - B.x, A.y - B.y)
            if (opening && ((a === index && B.depth < A.depth && centre < B.limb) || (b === index && A.depth < B.depth && centre < A.limb))) { hard = -Infinity; selectedShown = false }
            continue
          }
          hard = Math.min(hard, gap)
        }
      }
      if (hard < giveUpBelow) return { hard, otherSun, selectedShown }
    }
    return { hard, otherSun, selectedShown }
  }
  const pitches = [pose.pitch]
  for (let p = Math.round(pose.pitch * 100) + 1; p <= Math.round(input.pitchMax * 100); p++) pitches.push(p / 100)
  // What has been turned since the tap, as an angle. Past the whole budget (a clock or view jump)
  // nothing more may turn. The candidates span only the budget, however long ago the tap was.
  const turned = Math.atan2(Math.sin(input.turned ?? 0), Math.cos(input.turned ?? 0))
  const steps = Math.abs(turned) > input.yawMax + 1e-9 ? 0 : Math.floor(2 * input.yawMax / (Math.PI / 180) + 1e-9)
  let allClear: FollowChoice | null = null, clear: FollowChoice | null = null, best: FollowChoice | null = null
  search: for (const pitch of pitches) for (let i = 0; i <= steps; i++) for (const sign of i ? [1, -1] : [1]) {
    const turn = sign * i * Math.PI / 180
    // One turn budget from the tap: what the view has turned already counts against it.
    if (turn !== 0 && Math.abs(turned + turn) > input.yawMax + 1e-9) continue
    // A pose may stop early only when it can neither pass nor beat the best shown one so far.
    const s = score(pose.yaw + turn, pitch, clear ? 0 : best?.selectedShown ? Math.min(0, best.hard) : -Infinity)
    const choice = { ...s, turn, pitch, rule: 'least-bad' as FollowChoice['rule'] }
    // The nearest pose with every planet clear of the Sun wins outright.
    if (s.hard >= 0 && s.otherSun >= 0) { allClear = { ...choice, rule: 'all-clear' }; break search }
    else if (s.hard >= 0 && !clear) clear = { ...choice, rule: 'clear' }
    // Shown and pickable first, then the true worst gap: an all-invalid tie never favours a covered world.
    else if (!best || (s.selectedShown !== best.selectedShown ? s.selectedShown : s.hard > best.hard)) best = choice
    yield
  }
  return allClear ?? clear ?? best ?? { hard: -Infinity, otherSun: -Infinity, selectedShown: false, turn: 0, pitch: pose.pitch, rule: 'least-bad' }
}

/**
 * The heading choice again after a rotation (#747): the current pose first, alone; kept when it is still
 * clear in the new layout, else the full search, with the same limits and the turn already spent since
 * the tap (`turned`), so the budget is the original one.
 */
/**
 * The heading choice for a seated view (#1030): round the nearer seat, which `input.pose.yaw` faces,
 * and only when nothing is clear there, round the other one, which `otherYaw` faces. The other
 * seat is taken only if it clears; otherwise the nearer seat's least bad heading stands, so the
 * longer turn is never made for nothing. Without `otherYaw` it is followHeadingSearch.
 */
export function* followSeatSearch(input: FollowHeadingInput, otherYaw?: number): Generator<undefined, FollowChoice> {
  const near = yield* followHeadingSearch(input)
  if (otherYaw === undefined || near.rule !== 'least-bad') return near
  const far = yield* followHeadingSearch({ ...input, pose: { ...input.pose, yaw: otherYaw } })
  return far.rule === 'least-bad' || !far.selectedShown ? near : { ...far, other: true }
}

export function* followRecheckSearch(input: FollowHeadingInput): Generator<undefined, FollowChoice> {
  const current = yield* followHeadingSearch({ ...input, yawMax: 0, pitchMax: input.pose.pitch })
  if (current.selectedShown && current.hard >= 0) return current
  return yield* followHeadingSearch(input)
}

/** followHeadingSearch run to the end at once (tests and other synchronous callers). */
export function chooseFollowHeading(input: FollowHeadingInput): FollowChoice {
  const search = followHeadingSearch(input)
  for (;;) { const step = search.next(); if (step.done) return step.value }
}

/** Ease local render offsets without ever changing the simulation or camera. */
export class LobbyOverviewOffsets {
  private readonly offsets = new Map<string, { x: number; y: number }>()
  get active(): boolean { return this.offsets.size > 0 }
  moving = false

  step(discs: (LabelPlace & { limb?: number })[], viewport: OverviewViewport, sun: ScreenDisc, elapsed: number, enabled: boolean, snap: boolean): void {
    const ease = snap ? 1 : 1 - Math.exp(-Math.max(0, elapsed) / 0.11)
    const targets = enabled ? discs.map(disc => {
      // Start from the visible side of a close pass, then relax toward the orbit.
      // Two raw centers can cross without reversing the desired separation in one frame.
      const offset = this.offsets.get(disc.id)
      return { ...disc, x: disc.x + (offset?.x ?? 0) * (1 - ease), y: disc.y + (offset?.y ?? 0) * (1 - ease) }
    }) : undefined
    if (targets) {
      // The dedicated dock correction below owns this boundary in all modes.
      const blockers = viewport.dock ? viewport.blockers.filter(box => box !== viewport.dock) : viewport.blockers
      separateLobbyDiscs(targets, viewport.bounds, sun, blockers, viewport.landscape ? 2 : 8)
    }
    this.moving = false
    for (const [i, disc] of discs.entries()) {
      const target = targets?.[i]
      const x = target && disc.visible ? target.x - disc.x : 0, y = target && disc.visible ? target.y - disc.y : 0
      const previous = this.offsets.get(disc.id) ?? { x: 0, y: 0 }
      const distance = Math.hypot(x - previous.x, y - previous.y)
      const settling = distance > 0.025
      // A newly measured control or the end of a manual camera move can change
      // the requested offset more than ordinary orbital motion does.
      const blend = snap || !settling ? 1 : enabled ? Math.min(1, elapsed * 300 / distance) : ease
      const next = { x: mix(previous.x, x, blend), y: mix(previous.y, y, blend) }
      this.moving ||= settling && blend < 1
      if (next.x || next.y) this.offsets.set(disc.id, next)
      else this.offsets.delete(disc.id)
      if (!disc.visible) continue
      disc.x += next.x; disc.y += next.y
      // Keep the dock clear even while general overview spacing is easing or disabled.
      if (viewport.dock) clearLobbyDock(disc, viewport.dock, viewport.bounds, disc.limb ?? disc.radius)
    }
  }
}

/**
 * Reading a planet holds the system still (issue 446). While a pointer rests on a planet or a
 * tap holds its card open, the orbits and the view's own slow drift ease to a stop, so the
 * planet and its card stand still to be read; they ease back when the pointer leaves.
 * `motionGoal` is the share of motion wanted (0 held, 1 free): never held during a drag or once
 * a world has been chosen, and the Sun is not a planet to read.
 */
export function motionGoal(pointed: string | undefined, pinned: string | undefined, dragging: boolean, chosen: number, biomeOpen = false): 0 | 1 {
  if (biomeOpen || dragging || chosen >= 0) return 1
  return (pointed !== undefined && pointed !== 'sun') || pinned !== undefined ? 0 : 1
}
/** Graceful lobby orbit pause and resume duration, seconds (smoothstep envelope from 1 to 0 and back). */
export const MOTION_EASE_STOP = 0.5, MOTION_EASE_GO = 0.5, MOTION_SNAP = 0.002
/**
 * The share of motion one frame on: a 0.5 s smoothstep velocity envelope (zero jerk at both
 * start and finish, framerate-independent via exact smoothstep inverse) so hovering a planet
 * glides the orbits smoothly to rest and releasing glides them back up.
 */
export function stepMotionScale(scale: number, goal: number, elapsed: number): number {
  const to = goal >= 0.5 ? 1 : 0
  const from = Number.isFinite(scale) ? Math.min(1, Math.max(0, scale)) : to
  const dt = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
  if (dt === 0 || from === to) return from
  // Exact inverse of smoothstep S(p) = 3p^2 - 2p^3 on [0, 1].
  const clamped = Math.min(1, Math.max(-1, 1 - 2 * from))
  const phase = 0.5 - Math.sin(Math.asin(clamped) / 3)
  const dur = to < from ? MOTION_EASE_STOP : MOTION_EASE_GO
  const nextPhase = to < from ? Math.max(0, phase - dt / dur) : Math.min(1, phase + dt / dur)
  if (nextPhase <= 0) return 0
  if (nextPhase >= 1) return 1
  const next = nextPhase * nextPhase * (3 - 2 * nextPhase)
  return Math.abs(next - to) < MOTION_SNAP && Math.abs(nextPhase - to) < 0.01 ? to : next
}
/**
 * The wordmark's dissolve follows the camera's height through the galactic plane, a little
 * behind (issue 446): eased, so the full dissolve plays in place going down and coming back up
 * alike, however fast the camera crosses. Exact at any frame rate; `snap` (reduced motion, a
 * held system) is there at once.
 */
export const MARK_WIPE_EASE = 0.30
export function chaseWipe(shown: number, target: number, elapsed: number, snap = false): number {
  const to = Math.min(1, Math.max(0, Number.isFinite(target) ? target : 1))
  if (snap || !Number.isFinite(shown)) return to
  const dt = Number.isFinite(elapsed) && elapsed > 0 ? elapsed : 0
  const next = to + (Math.min(1, Math.max(0, shown)) - to) * Math.exp(-dt / MARK_WIPE_EASE)
  return Math.abs(next - to) < 0.002 ? to : next
}
export function pickLobbyTarget(screen: readonly LabelPlace[], sun: ScreenDisc, x: number, y: number, margin: number, caption?: string, portal = false): string | undefined {
  const label = caption === undefined ? undefined : screen.find(place => place.id === caption)
  const sunDepth = insideDisc(sun, x, y) ? sun.depth ?? Infinity : Infinity
  const cutoff = Math.min(label?.depth ?? Infinity, sunDepth)
  if (cutoff === Infinity) return pickWorld(screen, x, y, margin)
  return pickWorld(screen.filter(place => place.depth < cutoff), x, y, 0) ??
    (label && label.depth <= sunDepth ? label.id : portal && sunDepth !== Infinity ? 'sun' : undefined)
}
/**
 * The feel of the view under a finger. The finger moves an aim; what is shown follows the aim
 * on a critically damped spring, quick enough to stay under the finger (a frame or two) but
 * weighted. Let go and the aim coasts on, slowing the way a flicked list does on a phone. The
 * view's tilt has soft limits: past them a drag meets rising resistance, as iOS scrolling does
 * at the end of a page, and on release the aim springs back onto the limit without bouncing.
 * Everything is in closed form against real elapsed time: the aim's coast and spring back are
 * exact at any step, the view follows it within two milliradians whether at 30 frames a second or
 * 120, and one long frame after a stall cannot blow up.
 */
export const SWING = {
  /** How tightly the view follows the aim, radians per second: critically damped. */
  follow: 45,
  /** How fast a tilt past its limit springs back. */
  back: 11,
  /** Seconds for a coast to slow by e, about iOS's normal deceleration. */
  coast: 0.45,
  /** Most a tilt can be pulled past its limit (10 degrees), and iOS's resistance. */
  stretch: 10 * Math.PI / 180, resistance: 0.55,
  /** Below these the motion is over, and the lobby may go idle again. */
  rest: 1e-4, still: 1e-3,
} as const
/**
 * One step of a critically damped spring toward a target that starts at `target` and moves
 * at `speed` through the step. Exact for any dt, so a view following a coasting aim lags it
 * the same at 30 frames a second as at 120. Following a steady target it trails by 2 speed / omega.
 */
export function springStep(x: number, v: number, target: number, omega: number, dt: number, speed = 0): [number, number] {
  const trail = -2 * speed / omega, offset = x - target - trail, fade = Math.exp(-omega * dt), lead = v - speed + omega * offset
  return [target + speed * dt + trail + (offset + lead * dt) * fade, speed + (v - speed - omega * lead * dt) * fade]
}
/** How far past a limit a pull of `over` shows: iOS's rubber band, rising toward but never reaching `most`. */
export function rubberBand(over: number, most = SWING.stretch, resistance = SWING.resistance): number {
  return Math.sign(over) * (1 - 1 / (Math.abs(over) * resistance / most + 1)) * most
}
/** The pull that shows as `shown` past the limit: the band's inverse, for picking up a stretched view. */
export function rubberPull(shown: number, most = SWING.stretch, resistance = SWING.resistance): number {
  const t = Math.min(Math.abs(shown) / most, 0.999)
  return Math.sign(shown) * (most / resistance) * (1 / (1 - t) - 1)
}
/** A finger's position on an axis with soft limits: inside them as it is, past them stretched. */
export function softLimit(pull: number, low: number, high: number): number {
  return pull > high ? high + rubberBand(pull - high) : pull < low ? low + rubberBand(pull - low) : pull
}
/**
 * One axis of the view: aim and shown position, each with a velocity. While held, the finger
 * sets the aim and its speed; let go, the aim coasts, or springs back onto a limit it is past.
 */
export interface SwingAxis { aim: number; aimSpeed: number; view: number; viewSpeed: number }
export function swingStep(axis: SwingAxis, dt: number, held: boolean, low = -Infinity, high = Infinity): SwingAxis {
  let { aim, aimSpeed, view, viewSpeed } = axis
  const from = aim
  if (!held) {
    const limit = aim > high ? high : aim < low ? low : null
    if (limit !== null) {
      // Past a limit: back onto it. Critically damped, so it eases in and never crosses.
      ;[aim, aimSpeed] = springStep(aim, aimSpeed, limit, SWING.back, dt)
      if ((aim - limit) * (axis.aim - limit) <= 0 || (Math.abs(aim - limit) < SWING.rest && Math.abs(aimSpeed) < SWING.still)) { aim = limit; aimSpeed = 0 }
    } else if (aimSpeed !== 0) {
      // Coasting, slowing smoothly.
      const fade = Math.exp(-dt / SWING.coast), travel = aimSpeed * SWING.coast * (1 - fade), edge = aimSpeed > 0 ? high : low
      if ((aim + travel - edge) * Math.sign(aimSpeed) > 0) {
        // It reaches a limit within this step. Coast exactly to it, then let the spring back
        // take the rest of the step, keeping only the speed the spring can turn within the
        // stretch (it peaks at speed / (back e)). Solved at the crossing, not at the step's
        // end, so the stretch is the same at any frame rate.
        const into = -SWING.coast * Math.log(1 - (edge - aim) / (aimSpeed * SWING.coast)), most = SWING.stretch * SWING.back * Math.E
        const speed = Math.max(-most, Math.min(most, aimSpeed * Math.exp(-into / SWING.coast)))
        ;[aim, aimSpeed] = springStep(edge, speed, edge, SWING.back, dt - into)
      } else { aim += travel; aimSpeed *= fade }
      if (Math.abs(aimSpeed) < SWING.still && aim <= high && aim >= low) aimSpeed = 0
    }
  }
  // The view chases the aim as it moved through this step, not where it ended.
  ;[view, viewSpeed] = springStep(view, viewSpeed, from, SWING.follow, dt, dt > 0 ? (aim - from) / dt : 0)
  if (Math.abs(view - aim) < SWING.rest * 0.1 && Math.abs(viewSpeed) < SWING.still) { view = aim; viewSpeed = 0 }
  return { aim, aimSpeed, view, viewSpeed }
}
/**
 * The resting view. Left alone for a few seconds, the view tilts very slowly to look down on
 * the system from a little above its plane, where every orbit reads as an ellipse and no world
 * hides another for long. Any touch, key, wheel or stick ends it at once, from wherever it is.
 */
export const REST = {
  /** Seconds without input before the view starts to settle. */
  after: 4,
  /** The tilt it settles at: about twenty degrees above the orbital plane. */
  pitch: 20 * Math.PI / 180,
  /** Seconds for the remaining tilt to fall by e: slow enough to read as drifting, not moving. */
  ease: 5,
} as const
/** Low-end devices finish the tilt quickly and snap the final quarter degree before idling. */
export const REST_LOW = { ...REST, ease: 0.7, snap: Math.PI / 720 } as const
/**
 * The tilt after dt seconds, given how long the view has been left alone. Before REST.after it
 * is untouched; after, it closes on the resting tilt exponentially (exact at any frame rate)
 * and lands on it exactly, so the lobby can go idle.
 */
export function restStep(pitch: number, idle: number, dt: number, rest: { after: number; pitch: number; ease: number; snap?: number } = REST): number {
  if (idle < rest.after || pitch === rest.pitch) return pitch
  const next = rest.pitch + (pitch - rest.pitch) * Math.exp(-Math.max(0, dt) / rest.ease)
  return Math.abs(next - rest.pitch) < (rest.snap ?? 2e-4) ? rest.pitch : next
}
/**
 * The tilt's aim drawn back to `rest` with time constant `tau` seconds (exact at any frame rate),
 * its coast fading at the same rate, landing exactly so the lobby can idle. The view follows the
 * aim on its usual spring (swingStep).
 */
export function pitchHome(axis: SwingAxis, dt: number, rest: number, tau: number): SwingAxis {
  if (axis.aim === rest && axis.aimSpeed === 0) return axis
  const fade = Math.exp(-Math.max(0, dt) / tau)
  let aim = rest + (axis.aim - rest) * fade, aimSpeed = axis.aimSpeed * fade
  if (Math.abs(aim - rest) < SWING.rest) { aim = rest; if (Math.abs(aimSpeed) < SWING.still) aimSpeed = 0 }
  return { ...axis, aim, aimSpeed }
}
/** How much of the name shows, 1 to 0, as its lower edge goes `depth` px below the plane's line, over `band` px. */
export function planeShown(depth: number, band: number): number {
  const t = Math.min(1, Math.max(0, 0.5 - depth / Math.max(1e-6, band)))
  return t * t * (3 - 2 * t)
}
/** Nothing left moving on this axis. */
export const swingResting = (axis: SwingAxis) => axis.aimSpeed === 0 && axis.viewSpeed === 0 && axis.view === axis.aim
/**
 * Level of detail for the maps: every world wears a small one (512 by 256, about 40 ms to
 * paint on a desktop, half a megabyte on the GPU) from one texture array; the world being
 * flown to, and dived into, is repainted at full size (1024 by 512, about 130 ms).
 */
const SMALL = [512, 256] as const, CLOSE = [1024, 512] as const
const VERTEX = `#version 300 es
void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize; uniform vec3 uFrame; uniform float uTime; uniform float uScale;
uniform vec2 uShed;                 // quality ladder: x sheds post effects, y shader cost
uniform float uAmbience;            // 1 keeps twinkle and drifting cloud, 0 sheds them
uniform float uDive;                // 0 in orbit, 1 through the atmosphere of the chosen world
uniform vec3 uDiveVeil;             // atmospheric tint of the warp veil
uniform vec3 uDiveStreak;           // atmospheric tint of the rush streaks
uniform float uDim;                 // 1 as the lobby itself; lower behind an open panel
uniform float uWorlds;              // 1 as the lobby itself; 0 behind a lobby sheet: the worlds, their lines and lights fade out
uniform float uRays;               // the sun's god rays: their strength in the settled lobby
uniform vec2 uBurst;                // the Big Bang's soft burst ring: radius, strength (opening.ts)
uniform float uSpread;              // the Big Bang: stars streaming out from the centre, 0 to 1
uniform vec4 uTrail[${MAX}];        // the Big Bang: where each flung world was a moment ago, and how bright its trail is
uniform vec4 uMetalA, uMetalB, uMetalC, uMetalD; // the metal face's settings (src/ui/brand/wordmarkMetal.ts)
uniform float uMarkSolid;           // 1 draws the letters as a solid lit face; 0 as a veil that takes the colour of the shafts (lobby.wordmarkSolid)
uniform float uMarkCrisp;           // 1 when the wordmark's letters are drawn by its own full-resolution pass
uniform vec2 uMarkOrigin;           // bottom-up pixel origin of the sub-canvas in full-host pixels (0,0 for main pass)
uniform vec4 uReveal;               // the opening (opening.ts): sun, shafts' front, stars, the point's swell
uniform float uOrbit[${MAX}];       // the opening: how much of each world's orbit line is drawn
uniform float uOrbitLine;         // orbital path line brightness (lobby.orbitLineOpacity)
uniform float uRevealMark;          // the opening: how far the wordmark's reveal has swept from the sun
uniform float uSunPoint;            // the opening: the sun's size as the point of light it starts as
uniform float uArrive[${MAX}];      // the opening: each world's arrival, 0 to 1
uniform vec3 uEye, uRight, uUp, uForward; uniform float uTan;
uniform vec3 uOrbitStretch, uOrbitStretchX;
uniform int uCount; uniform int uOnly;
uniform float uPopulation[${MAX}];
uniform vec4 uWorld[${MAX}];        // xyz position, w radius
uniform vec3 uLand[${MAX}], uSea[${MAX}];
uniform vec4 uMapRotation[${MAX}];
uniform vec4 uSite[${MAX}];         // xyz arrival pad in body coordinates, w brightness
uniform vec4 uKind[${MAX}];         // x glow, y has map, z spin, w seed
uniform float uNight;               // the night side's fill (lobby.nightSide; 0 as before)
uniform vec4 uAir[${MAX}];          // the limb's colour, and how deep the air is (0 none)
uniform vec4 uLook[${MAX}];         // x cloud cover, y ground gloss, z night glow (1 lava, 2 glowcaps), w land share
uniform vec3 uCloud[${MAX}];        // each world's cloud colour
uniform vec4 uPathN[${MAX}];        // each orbit's plane normal, and its long half axis (0: a moon, no line)
uniform vec3 uPathShift[${MAX}];    // per-world layout correction in the original orbit coordinates
uniform vec4 uPathP[${MAX}];        // the direction of its nearest point to the sun, and its eccentricity
uniform highp sampler2DArray uMaps; uniform sampler2D uClose; uniform int uCloseIndex;
out vec4 color;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  // Share scaled integer lattice coords and vectorize the 8 corner hashes across two vec4 lanes.
  vec3 iScaled = i * 0.3183099 + 0.1;
  vec3 q0 = fract(iScaled) * 17.0, q1 = fract(iScaled + 0.3183099) * 17.0;
  vec4 qx = vec4(q0.x, q1.x, q0.x, q1.x), qy = vec4(q0.y, q0.y, q1.y, q1.y);
  vec4 pXY = qx * qy, sXY = qx + qy;
  vec4 h0 = fract(pXY * q0.z * (sXY + q0.z));
  vec4 h1 = fract(pXY * q1.z * (sXY + q1.z));
  vec4 hZ = mix(h0, h1, f.z);
  vec2 hY = mix(hZ.xy, hZ.zw, f.y);
  return mix(hY.x, hY.y, f.x);
}
float fbm(vec3 p) {
  float t = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) {
    // At lower quality the two finest octaves fade out, then are skipped.
    if (i < 3 || uShed.y <= 0.0) t += a * noise(p); else { if (uShed.y >= 1.0) break; t += a * noise(p) * (1.0 - uShed.y); }
    p = p * 2.03 + 11.7; a *= 0.5;
  }
  return t;
}
const vec3 SPACE = vec3(0.004, 0.008, 0.039);
const vec3 WARM = vec3(1.0, 0.77, 0.5);
const vec3 ACCENT_B = vec3(0.56, 0.48, 1.0);
vec4 mapAt(int i, vec2 uv) { return i == uCloseIndex ? texture(uClose, uv) : texture(uMaps, vec3(uv, float(i))); }
// Where a point in space lands on screen, in the same units as q below. z is depth.
vec3 toScreen(vec3 p) { vec3 d = p - uEye; float z = dot(d, uForward); return vec3(dot(d, uRight), dot(d, uUp), z) / vec3(max(z, 0.0001) * uTan, max(z, 0.0001) * uTan, 1.0); }
// The wordmark standing in space, when lobby.wordmark places it there (src/ui/brand/wordmarkScene.ts).
${WORDMARK_SCENE_GLSL}
// The glow round the world under the pointer (hoverGlow.ts).
${GLOW_GLSL}
uniform float uPulse[${MAX}];      // the lobby at rest: each world's breath of its own glow (idlePulse.ts)
uniform vec3 uPulseColour[${MAX}];
float hermite(float x, float e0, float invSpan) { float t = clamp((x - e0) * invSpan, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float invHermite(float x, float e1, float invSpan) { float t = clamp((e1 - x) * invSpan, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
#ifndef MARK_ONLY
// Use the same twilight response on both sides of the visible limb.
float airGlow(float sunFacing, float depth) {
  float daylight = 0.14 * smoothstep(0.08, 0.56, sunFacing);
  // Cap the extra light separately so the lift stays modest on thick atmospheres.
  return mix(0.022, 0.70, smoothstep(-0.18, 0.34, sunFacing)) * min(depth, 1.5) + daylight * min(depth, 1.0);
}
// Planet skylines and cloud tufts on the largest worlds (planetRelief.ts, #747).
${reliefGlsl(String(TILT))}
#endif
void main() {
  float minSide = min(uSize.x, uSize.y);
  vec2 frag = gl_FragCoord.xy + uMarkOrigin;
  vec2 q = (frag - uFrame.xy * uSize) / (minSide * uFrame.z) * 2.0;           // -1..1 on the short side
  vec3 ray = normalize(uForward + (q.x * uRight + q.y * uUp) * uTan);
  // Where this ray meets the wordmark's plane. Its footprint is taken here, in uniform flow.
  vec3 markAt = uMarkMode > 0 ? markSurface(uEye, ray) : vec3(0.0, 0.0, -1.0);
  float markW = wordmarkFootprint(markAt.xy);
  vec3 c = SPACE;
#ifndef MARK_ONLY
  // Stars and faint galactic nebula are evaluated lazily below only on open-sky pixels (or when planets fade out),
  // skipping 2 star hashes, twinkle sin(), and 5-octave fBM on every pixel covered by a world.
  vec3 sky = vec3(0.0);
#endif

  // Each planet's tilted orbital ellipse: constant CSS-pixel width across DPI scales,
  // fading smoothly toward its own horizon where one pixel spans many orbits.
  float trace = 0.0, traceT = 1e9;
  float markLimbClear = 1.0;
  float nearest = 1e9; int found = -1; vec3 normal = vec3(0.0); vec3 haloTint = vec3(0.0); float haloNear = 1e9; vec3 haloFront = vec3(0.0);
  float eyeAz = atan(-uEye.z, -uEye.x);
  // Undo the centre compression for tracing the orbit. The transform leaves the eye fixed.
  vec3 orbitRay = ray + uUp * dot(ray, uOrbitStretch) + uRight * dot(ray, uOrbitStretchX);
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    if (uOnly >= 0 && i != uOnly) continue;
    vec3 oc = uEye - uWorld[i].xyz; float r = uWorld[i].w;
    if (uPathN[i].w > 0.0) {
      vec3 pathEye = uEye - uPathShift[i];
      float pd = dot(orbitRay, uPathN[i].xyz);
      float pt = -dot(pathEye, uPathN[i].xyz) / (abs(pd) > 1e-4 ? pd : (pd < 0.0 ? -1e-4 : 1e-4));
      vec3 pp = pathEye + orbitRay * pt; float pr = length(pp), pw = fwidth(pr), e = uPathP[i].w;
      // Convert radial derivative to CSS-pixel space so trace lines hold steady across DPR and
      // low render scales without over-thickening delicate Retina hairlines.
      float pwCss = pw * max(uScale, 0.25);
      if (pt > 0.01 && pwCss < 0.4) {
        float lineW = max(pw * 1.25, pwCss * 0.8) + 1e-5;
        float orbitDist = abs(pr - uPathN[i].w * (1.0 - e * e) / (1.0 + e * dot(pp / max(pr, 1e-5), uPathP[i].xyz)));
        // Skip atan(), mod(), smoothstep(), and invHermite() on the >99% of pixels not on an orbit hairline.
        if (orbitDist < lineW) {
          // The opening draws each orbit line round from the far side, ahead of its world (uOrbit).
          float roundFar = abs(mod(atan(pp.z, pp.x) - eyeAz + 3.14159265, 6.2831853) - 3.14159265) / 3.14159265;
          float hit = (1.0 - smoothstep(0.0, lineW, orbitDist))
            * (1.0 - pwCss * 2.5)
            * invHermite(roundFar, uOrbit[i] * 1.06, 1.0 / 0.06);
          trace += hit;
          if (hit > 0.01) traceT = min(traceT, pt);
        }
      }
    }
    float b = dot(oc, ray), cc = dot(oc, oc) - r * r, disc = b * b - cc;
    if (uMarkMode >= 4 && markAt.z > 0.0 && b < 0.0 && r > 0.0) {
      // In either depth order, dissolve the ink before the visible limb reaches it.
      float missSq = r * r - disc;
      markLimbClear = min(markLimbClear, smoothstep(r * r, r * r * ${(LOBBY_MARK_LIMB_FEATHER ** 2).toFixed(2)}, missSq));
    }
#ifndef MARK_ONLY
    // A marched world (planetRelief.ts) is resolved after this loop, against its real skyline.
    bool marched = i == uReliefIdx.x || i == uReliefIdx.y;
#else
    bool marched = false;
#endif
    if (disc > 0.0) { if (!marched) { float t = -b - sqrt(disc); if (t > 0.0 && t < nearest) { nearest = t; found = i; normal = normalize(oc + ray * t); } } }
#ifndef MARK_ONLY
    else if (b < 0.0 && uAir[i].w > 0.0) {
      // Just outside the limb: a thin shell of air, brighter toward the sun.
      // Reject rays outside the 14% limb shell using squared distance before 3x sqrt and 2x normalize (~98% of screen).
      float shellW = r * ${LOBBY_AIR_SHELL} * sqrt(uAir[i].w) + 1e-5;
      float outerR = r + shellW;
      float miss2 = max(0.0, r * r - disc);
      if (miss2 < outerR * outerR) {
        float miss = sqrt(miss2) - r;
        // A ray outside the disc samples sunlight at its tangent to the air shell.
        vec3 tangentNormal = normalize(oc - ray * b);
        float sunFacing = dot(tangentNormal, normalize(-uWorld[i].xyz));
        // Tint and strength add up, so where two halos overlap the colour blends, not switches.
        float hBase = clamp(1.0 - miss / shellW, 0.0, 1.0);
        float h = (hBase * hBase * sqrt(hBase)) * airGlow(sunFacing, uAir[i].w);
        vec3 air = uAir[i].rgb * h;
        haloTint += air;
        // The nearest halo on this ray is kept apart: it also shows over a world farther off.
        if (h > 0.0 && -b < haloNear) { haloNear = -b; haloFront = air; }
      }
    }
#endif
  }
#ifndef MARK_ONLY
  // The marched worlds: ground at its real height and cloud tufts above it, nearest first. shadeN lights the
  // ground; normal stays the direction from the centre, which places the map.
  vec3 shadeN = normal;
  vec3 tuftColour = vec3(0.0); float tuftAlpha = 0.0, tuftT = 1e9, tuftShadow = 0.0, deckFade = 0.0;
  // How high the marched ground stands above the sphere, as a share of its displacement (0 on the fast path).
  float groundLift = 0.0;
  for (int s = 0; s < 2; s++) {
    int i = s == 0 ? uReliefIdx.x : uReliefIdx.y;
    if (i < 0 || i >= uCount) continue;
    if (uOnly >= 0 && i != uOnly) continue;
    float A = s == 0 ? uReliefShape.x : uReliefShape.z, C = s == 0 ? uReliefShape.y : uReliefShape.w;
    float cs = s == 0 ? uReliefFade.y : uReliefFade.w;
    mat3 B = bodyBasis(i);
    vec4 m = reliefMarch(i, B, uEye, ray, A, C);
    vec3 c0 = uWorld[i].xyz, L = normalize(-c0);
    if (m.x > 0.0 && m.x < nearest) {
      nearest = m.x; found = i;
      vec3 d = normalize(uEye + ray * m.x - c0);
      normal = d; shadeN = A > 0.0 ? reliefNormal(i, B, d, ray, A, m.w) : d;
      tuftShadow = 0.0; deckFade = cs;
      groundLift = A > 0.0 ? clamp((length(uEye + ray * m.x - c0) - uWorld[i].w) / A, 0.0, 1.0) : 0.0;
      // The tufts' shadows on the ground, cast along the sun from the band above.
      float mu = dot(d, L);
      if (C > 0.0 && cs > 0.0 && mu > -0.05) {
        vec3 sunT = L - d * mu;
        vec3 ds = normalize(d + sunT * ((0.55 * A + 0.7 * C) / uWorld[i].w) / max(mu, 0.2));
        tuftShadow = 0.35 * tuftField(i, B, ds) * cs;
      }
    }
    if (m.y > 0.0 && m.y < tuftT) {
      // A tuft: its edge broken by fine detail found only here, its opacity rising gradually with density (thin
      // cloud shows the ground), lit over the curve and shaded by the cloud between it and the sun, with a
      // bright rim where it is thin.
      vec3 dt = normalize(uEye + ray * m.y - c0);
      float mu = dot(dt, L), dayT = clamp((mu + 0.1) / 1.1, 0.0, 1.0);
      float fine = tuftDetail(i, B, dt);
      float dens = max(m.z * (0.7 + 0.6 * fine) - 0.08, 0.0);
      float thSun = tuftField(i, B, normalize(dt + (L - dt * mu) * 0.04));
      float self = exp(-max(thSun - m.z * 0.5, 0.0) * 2.4);
      float rim = (1.0 - clamp(dens * 1.6, 0.0, 1.0)) * dayT;
      vec3 albedo = mix(uCloud[i], vec3(1.0), 0.3);
      // At night a tuft takes the same fill as the cloud deck (its lift is 1: cloud is bright).
      float tuftFacing = 0.3 + 0.7 * clamp(dot(dt, -ray), 0.0, 1.0);
      tuftColour = albedo * (0.08 + 1.1 * dayT * self * (0.85 + 0.3 * fine) + 0.3 * rim)
        + albedo * vec3(0.72, 0.82, 1.0) * uNight * 0.175 * tuftFacing * (1.0 - dayT);
      tuftAlpha = (1.0 - exp(-dens * 3.2)) * 0.95 * cs;
      tuftT = m.y;
    }
  }
#endif
  // The sun at the centre, as a light in the sky: core, bloom and haze by angle from it.
  vec3 sunP = toScreen(vec3(0.0));
  vec2 toSun = q * 0.5 - sunP.xy * 0.5;
  float toSunLen = length(toSun);
  float sunDistance = sunP.z > 0.0 ? toSunLen : 9.0;
#ifdef MARK_ONLY
  // Early-out empty pixels in the full-res crisp wordmark pass BEFORE 3-octave shaft noise and 12-planet shadow loop
  // (after the orbit loop so fwidth(pr) stays in uniform control flow).
  float earlyClear = (markAt.z < nearest ? 1.0 : 1.0 - uWorlds) * mix(1.0, markLimbClear, uWorlds);
  float earlyWipeW = clamp(uMarkWipe, 0.0, 1.0);
  vec2 earlyMarkUv = (markAt.xy - uFieldBounds.xy) / uFieldBounds.zw;
  vec3 earlyAt = uEye + ray * markAt.z;
  float earlyPlaneHeight = 10.0;
  if (uMarkMode >= 4${import.meta.env.DEV ? ' && uMarkStudyPlane > 0.0' : ''}) {
    vec3 ePlaneN = uUp - uForward * (sunP.y * uTan);
    float ePlaneDen = max(dot(uMarkUp, ePlaneN), 1e-5);
    earlyPlaneHeight = dot(earlyAt - uEye, ePlaneN) / ePlaneDen;
  }
  bool earlyInMark = uMarkMode > 0 && markAt.z > 0.0
    && all(greaterThanEqual(earlyMarkUv, vec2(0.0))) && all(lessThanEqual(earlyMarkUv, vec2(1.0)))
    && earlyClear > 0.0 && earlyWipeW > 0.001 && (${import.meta.env.DEV ? 'uMarkStudyPlane < 1.0 || ' : ''}earlyPlaneHeight > 0.0) && markW < 0.12 && sunDistance < uRevealMark;
  if (!earlyInMark) { color = vec4(0.0); return; }
  float earlyD = wordmarkDistance(markAt.xy);
  float earlyCoverBase = wordmarkCoverage(earlyD, markW) * uMarkOpacity;
  if (earlyCoverBase <= 0.0) { color = vec4(0.0); return; }
#endif
  vec2 sunDirection = toSun / max(toSunLen, 0.00001);
  // The opening (opening.ts): the sun grows from a point, flaring a little past itself.
  // As a point it matches the loading veil's point of light (index.html), in pixels.
  // Before ignition it gathers: swelling to twice its size and brightening (uReveal.w).
  // Before the pop it squeezes (uReveal.w below 0): smaller and brighter, the anticipation.
  float sunGrown = clamp(uReveal.x, 0.0, 1.0), sunSize = mix(uSunPoint * (1.0 + 1.1 * uReveal.w), 1.0, sunGrown), sunFlare = max(1.0, uReveal.x) * (1.0 + 0.7 * abs(uReveal.w) * (1.0 - sunGrown));
#ifndef MARK_ONLY
  // The core is the sun's own disc; the bloom is its wider glow, kept apart so a world beyond
  // the sun can take less of it than of the core (#747: Desert and Fire bleached behind it).
  vec3 sunCore = vec3(1.0, 0.98, 0.94) * exp(-sunDistance * 42.0 / sunSize) * 2.4 * sunFlare;
  vec3 sunBloom = mix(WARM, vec3(1.0, 0.8, 0.55), 0.5) * exp(-sunDistance * 11.0 / sunSize) * 0.8 * sunGrown * sunFlare;
  vec3 sunLight = sunCore + sunBloom;
#endif
  // The wide haze and the shafts are kept apart from the sun itself: a world beyond the sun
  // still has the sun in front of it, but must not have the whole glow painted over it.
  vec3 sunHaze = mix(WARM, ACCENT_B, 0.35) * exp(-sunDistance * 2.8) * 0.22 * sunGrown;
  // The pop's soft round burst: a warm ring rolling out from the sun and fading, never a flash.
  if (uBurst.y > 0.0) { float bd = (sunDistance - uBurst.x) / (0.05 + 0.08 * uBurst.x); float bd2 = bd * bd; if (bd2 < 12.25) sunHaze += mix(WARM, vec3(1.0, 0.9, 0.75), 0.5) * uBurst.y * exp(-bd2); }
  // The shafts burst outward from the sun as the opening's front passes.
  float sunReachFront = sunDistance > 0.015 && sunDistance < uReveal.y && sunFlare > 0.0
    ? (sunDistance < 0.14 ? hermite(sunDistance, 0.015, 1.0 / 0.125) : 1.0)
      * (sunDistance > uReveal.y - 0.35 ? invHermite(sunDistance, uReveal.y, 1.0 / 0.35) : 1.0) * sunFlare
    : 0.0;
  float shafts = 0.0;
  float shade = 1.0;
  if (uRays > 0.001 && sunReachFront > 0.0001) {
    float sn1 = noise(vec3(sunDirection * 2.4, uTime * 0.09));
    float sn2 = noise(vec3(sunDirection * 6.5 + 3.0, uTime * 0.15));
    float sn3 = noise(vec3(sunDirection * 17.0 + 9.0, uTime * 0.24));
    float sn3_2 = sn3 * sn3;
    shafts = (sn1 * sn1) * 0.9 + (sn2 * sn2 * sn2) * 0.8 + (sn3_2 * sn3_2) * 0.6;
    // Each world stands in the light: behind it, as seen from the sun, the shafts are cut.
    // Every edge of the cut is a ramp, never a switch: it starts across the world's limb along
    // the ray, its sides soften with distance, and it fades out as the world slides over the
    // sun, where the direction from the sun to the world means nothing and would flip.
    if (uShed.x < 1.0 && uWorlds > 0.001) {
      for (int i = 0; i < ${MAX}; i++) {
        if (i >= uCount) break;
        if (uArrive[i] < 0.01) continue;                       // not yet arrived (the opening)
        vec3 w = toScreen(uWorld[i].xyz);
        if (w.z <= 0.0) continue;
        vec2 centre = w.xy * 0.5 - sunP.xy * 0.5;                // from the sun, on screen
        float along = dot(centre, sunDirection), size = uWorld[i].w / (w.z * uTan) * 0.5, past = toSunLen - along;
        // Most pixels lie where every ramp below is exactly zero: skip them, as cheaply as the old
        // hard gate did, without making an edge (the skipped value is the computed one).
        bool far = dot(centre, centre) >= size * size * 2.56;
        if (far && (along <= 0.0 || past <= -size)) continue;
        // Distance from this pixel's ray (from the sun outward) to the world: the ray starts at
        // the sun, so on the far side of the sun it is the distance to the sun itself.
        float off = length(centre - sunDirection * max(along, 0.0));
        float behind = max(past, 0.0), soft = clamp(behind * 1.5, 0.0, 1.0);
        // The shadow widens a little with distance behind the world, and its sides soften.
        float spread = size * (1.0 + behind * 0.6);
        if (far && off >= spread * mix(1.25, 1.7, soft)) continue;
        float invSize = 1.0 / max(size, 1e-6);
        float cut = (1.0 - smoothstep(spread * mix(0.7, 0.35, soft), spread * mix(1.25, 1.7, soft), off))
          * hermite(past, -size, 0.5 * invSize)                  // in across the limb, not at its centre line
          * hermite(along, 0.0, invSize);                        // only on the world's side of the sun
        // Over the sun the cut gives way to an even dimming of every shaft, for a world in front.
        // When far is true (|centre| >= 1.6 * size), clear is identically 1.0: skip sqrt + hermite.
        if (!far) {
          float clear = hermite(length(centre), size * 0.5, (1.0 / 1.1) * invSize);
          cut = mix(0.45 * clamp((sunP.z - w.z) / uWorld[i].w * 0.5 + 0.5, 0.0, 1.0), cut, clear);
        }
        // An arriving world's shadow comes in with it.
        shade *= 1.0 - cut * 0.85 * (1.0 - uShed.x) * (uArrive[i] < 1.0 ? hermite(uArrive[i], 0.3, 1.0 / 0.7) : 1.0) * uWorlds;
      }
    }
  }
#ifndef MARK_ONLY
  float reach = exp(-sunDistance * 1.7) * sunReachFront;
#endif
  // uRays: the shafts' strength (lobby.sunRays). The name catching them keeps its own aspect-balanced shafts.
#ifndef MARK_ONLY
  vec3 sunShafts = mix(vec3(1.0, 0.86, 0.66), WARM, 0.3) * shafts * reach * uRays * shade;
#endif
  float markShaftDist = markShaftDistance(toSun, uSize);
  float markReach = exp(-markShaftDist * 1.45) * sunReachFront;
  vec3 markShafts = mix(vec3(1.0, 0.86, 0.66), WARM, 0.3) * shafts * markReach * uRays * shade;
#ifndef MARK_ONLY
  // Lens: a horizontal streak and three ghosts toward the centre. Post effects, shed first.
  // Skip streak exp() and all three ghost sqrt()+Hermites outside their tight screen envelopes (~85% of screen).
  vec3 flare = vec3(0.0);
  if (sunP.z > 0.0 && sunGrown > 0.001 && uShed.x < 0.999) {
    float ay = abs(toSun.y);
    if (ay < 0.11) flare = vec3(0.55, 0.75, 1.0) * exp(-(ay * 120.0 + abs(toSun.x) * 2.6)) * 0.5;
    vec2 view = q * 0.5, sunView = sunP.xy * 0.5;
    vec2 dA = view - sunView * 0.45; float dA2 = dot(dA, dA);
    if (dA2 < 0.05 * 0.05) flare += vec3(0.4, 0.7, 1.0) * (dA2 > 0.035 * 0.035 ? invHermite(sqrt(dA2), 0.05, 1.0 / 0.015) : 1.0) * 0.07;
    vec2 dB = view + sunView * 0.25; float dB2 = dot(dB, dB);
    if (dB2 < 0.022 * 0.022) flare += vec3(1.0, 0.6, 0.3) * (dB2 > 0.012 * 0.012 ? invHermite(sqrt(dB2), 0.022, 100.0) : 1.0) * 0.12;
    vec2 dC = view + sunView * 0.8; float dC2 = dot(dC, dC);
    if (dC2 > 0.045 * 0.045 && dC2 < 0.09 * 0.09) {
      float ghostCDist = sqrt(dC2);
      float ghostC = ghostCDist < 0.07 ? hermite(ghostCDist, 0.045, 40.0) : invHermite(ghostCDist, 0.09, 50.0);
      flare += vec3(0.6, 1.0, 0.8) * ghostC * 0.035;
    }
    flare *= (1.0 - uShed.x) * sunGrown;
  }
#endif

#ifndef MARK_ONLY
  if ((found < 0 || uWorlds < 0.999) && uReveal.z > 0.001 && sunDistance > 0.08) {
    // Stars, fixed to the sky so they turn as the view does.
    // The Big Bang: the stars stream out from the centre, each ending exactly where it rests.
    vec3 starRay = uSpread >= 1.0 ? ray : normalize(uForward + (q.x * uRight + q.y * uUp) * uTan / max(uSpread, 0.05));
    vec3 cell = floor(starRay * 420.0);
    float starAmt = step(0.9965, hash(cell)) * 0.5 + step(0.99955, hash(floor(starRay * 260.0) + 5.0)) * 1.2;
    if (starAmt > 0.0) {
      float twinkle = mix(0.8, 0.55 + 0.45 * sin(uTime * 1.3 + hash(cell + 2.0) * 40.0), uAmbience);
      sky = vec3(0.97, 0.98, 0.99) * starAmt * twinkle;
    }
    // A faint band of cloud along the orbital plane's far side, for depth.
    if (uAmbience > 0.0) sky += vec3(0.02, 0.06, 0.24) * hermite(fbm(ray * 2.2 + 7.0), 0.38, 1.0 / 0.42) * 0.5 * uAmbience;
  }
#endif
  vec3 orbitLines = vec3(0.0);
#ifdef MARK_ONLY
  // The wordmark's own pass (WordmarkCrisp) needs only what crosses the letters.
  if (found < 0 && trace > 0.0 && uOnly < 0) orbitLines = vec3(0.45, 0.62, 0.9) * min(trace, 1.0) * uOrbitLine * (1.0 - uDive) * uWorlds;
#else
  if (found >= 0) {
    vec3 at = uEye + ray * nearest, centre = uWorld[found].xyz;
    vec3 light = normalize(-centre);                         // the sun is at the origin
    float lit = clamp(dot(normal, light), 0.0, 1.0);
    // Turn the world on its tilted axis.
    float tilt = ${TILT}, ct = cos(tilt), st = sin(tilt); vec3 g = vec3(normal.x, ct * normal.y - st * normal.z, st * normal.y + ct * normal.z);
    float spin = uKind[found].z; g = vec3(cos(spin) * g.x + sin(spin) * g.z, g.y, -sin(spin) * g.x + cos(spin) * g.z);
    vec4 rot = uMapRotation[found];
    g += 2.0 * cross(rot.xyz, cross(rot.xyz, g) + rot.w * g);
    float gFoot = length(fwidth(g));
    vec3 surface; float wet = 0.0; float molten = 0.0; vec4 look = uLook[found], airOf = uAir[found];
    if (uKind[found].x > 1.5) {
      // A world still forming: plates of dark crust drifting on magma, never the same twice.
      float plates = fbm(g * 2.4 + vec3(0.0, uTime * 0.05, uKind[found].w)), cracks = fbm(g * 6.0 + vec3(uTime * 0.11, 0.0, 3.0));
      molten = hermite(plates * 0.65 + cracks * 0.5 + 0.08 * sin(uTime * 0.7 + plates * 9.0), 0.42, 1.0 / 0.18);
      float m2 = molten * molten, m6 = m2 * m2 * m2;
      surface = mix(vec3(0.07, 0.05, 0.06), vec3(1.0, 0.42, 0.08), molten) + vec3(1.0, 0.85, 0.5) * m6 * 0.6;
    } else if (uKind[found].y > 0.5) {
      // The painted map: colour, and in alpha how dry the ground is (0 sea, lake or river).
      vec4 m = mapAt(found, vec2(atan(g.x, g.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(g.y, -1.0, 1.0)) / 3.1415927));
      surface = m.rgb; wet = 1.0 - m.a;
      // Close up, ground finer than the map: seeded grain that fades out before it can alias.
      if (gFoot < 0.006) surface *= 1.0 + (fbm(g * 220.0 + uKind[found].w) - 0.5) * 0.22 * invHermite(gFoot, 0.006, 250.0) * (1.0 - wet);
    } else {
      // Until the map is painted: the biome's own palette as a soft ball, its land share true.
      float h = fbm(g * 2.1 + uKind[found].w), detail = fbm(g * 7.0);
      float land = hermite(h + (detail - 0.5) * 0.12 - (0.5 + (0.5 - look.w) * 0.42), -0.02, 25.0);
      surface = mix(uSea[found] * (0.85 + 0.3 * detail), uLand[found] * (0.75 + 0.5 * detail), land); wet = 1.0 - land;
    }
    // Weather: cloud only where the world has it, as much as it has, drifting slowly.
    float cover = look.x, cloud = 0.0;
    if (cover > 0.0 && uKind[found].x < 1.5) {
      float f = fbm(g * 3.2 + vec3(uTime * 0.02, 0.0, uTime * 0.013) + 9.0 + uKind[found].w);
      // Thin cloud on a clear world, a mottled, still translucent deck on a murky one.
      cloud = smoothstep(0.66 - cover * 0.32, 0.8 - cover * 0.3, f) * min(0.8, 0.35 + cover * 0.7) * mix(1.0, uAmbience, 0.5);
      // On a marched world the tufts carry the cloud: the flat deck gives way as they come in.
      cloud *= 1.0 - deckFade;
    }
    // Light. With air the terminator is a soft band; on an airless world it is a hard edge.
    float facing = dot(shadeN, light), soft = 0.06 * min(airOf.w, 1.5);
    float day = clamp((facing + soft) / (1.0 + soft), 0.0, 1.0);
    day = airOf.w > 0.0 ? pow(day, 0.85) : hermite(facing, -0.01, 25.0) * max(facing, 0.0);
    day *= 1.0 - tuftShadow;
    // The night side (lobby.nightSide): a soft cool fill from the camera's side, strongest where
    // the surface faces the viewer, as starlight and light off the rest of the system would give,
    // and a terminator a little wider, fading into the dark. Only where the sun does not reach,
    // so the day side is as it was.
    float night = facing >= 0.12 ? 0.0 : (facing <= -0.02 ? 1.0 : invHermite(facing, 0.12, 1.0 / 0.14));
    float tail = 0.0;
    if (facing > -0.28 && facing < 0.12) {
      tail = uNight * 0.05 * (facing < 0.0 ? hermite(facing, -0.28, 1.0 / 0.28) : invHermite(facing, 0.12, 1.0 / 0.12));
    }
    vec3 fill = night > 0.0 ? vec3(0.72, 0.82, 1.0) * uNight * (0.3 + 0.7 * clamp(dot(normal, -ray), 0.0, 1.0)) * night : vec3(0.0);
    // Glints: water always, glassy or icy ground by its gloss. Lava is too rough to mirror the sun.
    float shine = wet * (uKind[found].x > 0.5 ? 0.0 : 0.55) + look.y * (1.0 - wet) * 0.8;
    float glint = 0.0;
    if (facing > 0.0 && shine > 0.001) {
      vec3 halfway = normalize(light - ray);
      glint = pow(max(dot(shadeN, halfway), 0.0), mix(40.0, 140.0, look.y)) * shine;
    }
    // A little fill, so a world seen from its night side is still a world and not a hole.
    vec3 ground = surface * (0.06 + 1.06 * day) + vec3(1.0, 0.96, 0.88) * glint * (1.0 - cloud);
    vec3 world = mix(ground, uCloud[found] * (0.04 + 1.0 * day), cloud);
    // The fill lifts dark ground more than bright (luminance toward the square root of the
    // albedo, at most 3x), so Mire's dark olive sea under its murky deck reads like Tropic's
    // reef. The lift is monotonic, so every brighter detail stays brighter. Per unit of
    // lobby.nightSide the fill is 0.025 + 0.15 x lift: at the default 1.5 that is exactly the
    // midpoint of the earlier 0.075 (at 1, no lift) and 0.45 x lift (0.225 at 2), the owner's
    // correction of 17 December 2026 (cameraRest.ts nightSide).
    vec3 nightBase = mix(surface, uCloud[found], cloud);
    float nightLuma = dot(nightBase, vec3(0.2126, 0.7152, 0.0722));
    float nightLift = clamp(sqrt(0.35 / max(nightLuma, 0.01)), 1.0, 3.0);
    world += nightBase * (0.025 + 0.15 * nightLift) * fill + nightBase * tail;
    // Night side: lava glows through its crust; a wetland's glowcaps make a faint green shimmer.
    float dark = facing >= 0.25 ? 0.0 : (facing <= -0.05 ? 1.0 : invHermite(facing, 0.25, 1.0 / 0.3));
    if (look.z > 0.5 && look.z < 1.5) world += surface * wet * (0.35 + 0.55 * dark) * (1.0 - cloud * 0.6);
    if (look.z > 1.5 && uShed.y < 1.0 && dark > 0.001) { float gn = noise(g * 140.0); float gn2 = gn * gn; world += vec3(0.25, 0.9, 0.55) * (gn2 * gn2 * gn2) * (1.0 - wet) * dark * 0.35 * (1.0 - cloud) * (1.0 - uShed.y); }
    world += surface * molten * 0.9;                                              // and magma lights itself
    // A short, emissive line centered on the seeded materialization pad.
    // Squared-distance gate skips normalize, divide, and 2x exp() on >98% of every planet's surface.
    vec4 site = uSite[found];
    if (site.w > 0.0) {
      vec3 delta = g - site.xyz;
      if (dot(delta, delta) < 0.16) {
        vec3 east = normalize(vec3(site.z, 0.0, -site.x));
        vec3 stroke = delta - east * clamp(dot(delta, east), -0.022, 0.022);
        float width = max(0.004, min(0.018, gFoot * 0.55));
        float dist = dot(stroke, stroke) / (width * width);
        if (dist < 100.0) world += vec3(0.65, 0.94, 1.0) * site.w * (exp(-dist) + 0.18 * exp(-0.14 * dist));
      }
    }
    if (airOf.w > 0.0) {
      float airEdge = 1.0 - clamp(dot(normal, -ray), 0.0, 1.0);
      // A peak standing above the limb has only the air in front of it, not the whole path the halo behind it
      // takes: half the glow, so the skyline reads dark against the bright air. Sea and the fast path keep it all.
      world += airOf.rgb * (airEdge * airEdge * airEdge) * (1.0 - 0.5 * smoothstep(0.05, 0.6, groundLift)) * airGlow(facing, airOf.w);
    }
    // The air of a nearer world, where its limb crosses this one: not cut off at this disc.
    if (haloNear < nearest) world += haloFront;
    // Behind a lobby sheet the worlds fade (uWorlds) to the sky that is behind them.
    c = mix(SPACE + sky * hermite(sunDistance, 0.08, 1.0 / 0.42) * uReveal.z, world, uWorlds);
    // A world is solid. One in front of the sun hides it, all but a trace. One beyond the sun
    // has the sun and its near glow in front of it, but only a veil of the wide haze and
    // almost none of the shafts: painted on in full, they made a far world look like glass.
    // The change across the sun's depth is a ramp the width of the world, never a switch.
    // Judged at the world's centre, not at each point of its surface: the surface nearest the
    // eye and its limb lie at different depths, and judging each pixel drew the plane at the
    // sun's depth across the sphere as a disc inside it.
    float before = smoothstep(-2.0 * uWorld[found].w, 2.0 * uWorld[found].w, sunP.z - toScreen(uWorld[found].xyz).z);
    before *= uWorlds;
    // Beyond the sun the core stays opaque in front of the world, but its wide bloom is only a
    // veil, as the haze is: the visible part of a far disc keeps its colour and detail.
    // before already carries the worlds' fade, so uWorlds - before is the far share faded once:
    // a world in front of the sun keeps the full bloom at every stage of a sheet's fade.
    sunLight = (sunCore + sunBloom * mix(1.0, 0.3, uWorlds - before)) * mix(1.0, 0.06, before); sunHaze *= mix(1.0, mix(0.35, 0.06, before), uWorlds); sunShafts *= mix(1.0, mix(0.12, 0.0, before), uWorlds);
  } else {
    c += sky * hermite(sunDistance, 0.08, 1.0 / 0.42) * uReveal.z + haloTint * uWorlds;
    if (trace > 0.0 && uOnly < 0) { orbitLines = vec3(0.45, 0.62, 0.9) * min(trace, 1.0) * uOrbitLine * (1.0 - uDive) * uWorlds; c += orbitLines; }
  }
  // Cloud tufts in front of whatever lies behind them: translucent over the sky, another world or their own ground.
  if (tuftAlpha > 0.0 && tuftT < nearest) c = mix(c, tuftColour, tuftAlpha * uWorlds);
#endif
  vec3 markColour = vec3(0.0); float markCover = 0.0;
  // The wordmark in space: hidden by any world nearer than it, and over everything farther.
  if (uMarkMode > 0 && markAt.z > 0.0) {
    // Where one pixel spans a good part of a letter (toward the horizon of a surface lying in
    // the plane, or across the seam of a curved one) there is nothing legible to draw.
    // The opening reveals the letters as a front sweeping out from the sun.
    float resolved = invHermite(markW, 0.12, 1.0 / 0.09) * invHermite(sunDistance, uRevealMark, 1.0 / 0.3);
    // A nearer world hides the letters, less as the worlds fade (uWorlds).
    float clear = (markAt.z < nearest ? 1.0 : 1.0 - uWorlds) * mix(1.0, markLimbClear, uWorlds);
    float wipeW = clamp(uMarkWipe, 0.0, 1.0);
    vec2 markUv = (markAt.xy - uFieldBounds.xy) / uFieldBounds.zw;
    bool inMarkBounds = all(greaterThanEqual(markUv, vec2(0.0))) && all(lessThanEqual(markUv, vec2(1.0)));
    if (inMarkBounds && clear > 0.0 && resolved > 0.0 && wipeW > 0.001) {
      vec3 at = uEye + ray * markAt.z;
      // Quiet physical galactic-plane floor guard (#420, #780): keeps letters and halo strictly
      // above the projected horizontal sun line (rawPlaneHeight > 0) during fast downward drags
      // without firing a second holographic dissolve layer, seam, or sparks on top of uMarkWipe.
      float planeFloor = 1.0;
      if (uMarkMode >= 4${import.meta.env.DEV ? ' && uMarkStudyPlane > 0.0' : ''}) {
        vec3 planeN = uUp - uForward * (sunP.y * uTan);
        float planeDen = max(dot(uMarkUp, planeN), 1e-5);
        float rawPlaneHeight = dot(at - uEye, planeN) / planeDen;
        planeFloor = hermite(rawPlaneHeight, 0.0, ${(1 / MARK_PLANE_FEATHER).toFixed(4)});
        ${import.meta.env.DEV ? 'planeFloor = mix(1.0, planeFloor, uMarkStudyPlane);' : ''}
      }
      if (planeFloor > 0.0) {
      // Single unified, time-driven hologram (ORIGINAL_HOLOGRAM / #747 / #780): drifting two-octave
      // grain, rolling scan, wide ragged frontier and sparks driven solely by uMarkWipe so vertical
      // camera drags dissolve in one smooth monotonic layer with zero double-layer split or flashes.
      float wipeActive = 0.0, holoScan = 0.0, holoZone = 0.0, wipeMask = 1.0, wipeSeam = 0.0, holoSparks = 0.0;
      if (wipeW < 0.999) {
        float holoN1 = noise(vec3(markAt.xy * vec2(11.0, 15.0), uTime * 0.55));
        float holoN2 = noise(vec3(markAt.xy * vec2(30.0, 44.0), uTime * 1.35 + 4.3));
        float holoGrain = holoN1 * 0.62 + holoN2 * 0.38;
        holoScan = 0.5 + 0.5 * sin(markAt.y * 140.0 - uTime * 11.0);
        float holoNoise = mix(holoGrain, holoGrain * (0.66 + 0.34 * holoScan), 0.55);
        // Wide, gradual holographic dissolve for the raised lobby mark's plane/globe sweep and
        // return-from-world arrival (43d9998ce / 64cc59c94 / #780; matched by hologramBand.ts).
        float wipeV = clamp(markUv.y, 0.0, 1.0);
        wipeActive = sin(wipeW * 3.14159265);
        float wipeFront = mix(-0.30, 1.30, 1.0 - wipeW);
        float wipeDist = (wipeV + (holoNoise - 0.5) * 0.44 * wipeActive) - wipeFront;
        float wipeFade = hermite(wipeW, 0.0, 1.0 / 0.06);
        holoZone = invHermite(abs(wipeDist), 0.28, 1.0 / 0.28) * wipeActive;
        wipeMask = hermite(wipeDist, -0.15, 1.0 / 0.28) * mix(1.0, 0.58 + 0.42 * holoScan, holoZone) * wipeFade;
        float wSeamT = wipeDist / 0.06, wSparkT = (wipeDist + 0.06) / 0.11;
        wipeSeam = exp(-(wSeamT * wSeamT)) * wipeActive * wipeFade;
        holoSparks = hermite(holoN2, 0.64, 1.0 / 0.26) * exp(-(wSparkT * wSparkT)) * wipeActive * wipeFade;
      }
      wipeMask *= planeFloor;
      wipeSeam *= planeFloor;
      holoSparks *= planeFloor;
#ifdef MARK_ONLY
      float d = earlyD, cover = earlyCoverBase * wipeMask * resolved * clear;
#else
      float d = wordmarkDistance(markAt.xy), cover = wordmarkCoverage(d, markW) * uMarkOpacity * wipeMask * resolved * clear;
#endif
#ifndef MARK_ONLY
      // A quiet cousin of the flat logo's plasma: a warm halo on the plane round the letters,
      // flowing slowly, so the letterforms hold against the sky when the shafts move off them.
      // Fades smoothly to zero strictly inside FIELD_PAD (MARK_HALO_REACH) with zero hard clip line (#548).
      if (d < ${(MARK_HALO_REACH + 0.03).toFixed(2)} && (uMarkSolid > 0.5 || d > 0.0)) {
        float flow = 0.6 + 0.4 * noise(vec3(markAt.xy * vec2(2.2, 3.1), uTime * 0.12));
        float halo = exp(-max(d, 0.0) / 0.06) * invHermite(d, ${MARK_HALO_REACH.toFixed(2)}, ${(1 / MARK_HALO_FADE_SPAN).toFixed(4)}) * flow * uMarkOpacity * clamp(wipeMask + wipeSeam * 1.45 + holoSparks * 0.9, 0.0, 1.8) * resolved * clear;
        vec3 haloTintMark = mix(mix(vec3(1.0, 0.86, 0.66), WARM, 0.3), vec3(0.48, 0.88, 1.0), 0.15 + 0.65 * clamp(wipeSeam + holoZone * 0.4, 0.0, 1.0));
        c += haloTintMark * halo * (uMarkMode == 2 ? 0.5 : 0.38) * (uMarkSolid > 0.5 ? uMetalD.w : 1.0);
        if (uRevealMark < 50.0) { float k = uRevealMark - 0.1 - sunDistance; float kt = k / 0.07; c += vec3(1.0, 0.86, 0.66) * halo * 1.6 * (k > 0.0 ? exp(-k / 0.25) : exp(-(kt * kt))); }
      }
#endif
#ifdef MARK_ONLY
      if (cover > 0.0) {
#else
      // When the crisp pass draws the letters at full DPR, skip the ~70-line metallic bevel,
      // 3D noise and planet-shadow fill in the main galaxy pass (#151).
      if (cover > 0.0 && uMarkCrisp < 0.5) {
#endif
        vec3 mark = vec3(0.008, 0.016, 0.039), rimColour = mix(vec3(1.0, 0.86, 0.66), WARM, 0.3);
        float line = 1.0 - wordmarkCoverage(d + max(0.012, 1.5 * markW), markW), lineStrength = 0.85;
        if (uMarkMode != 2) {
          // Behind the sun: its face is lit by it, warmest nearest, and worlds between throw shadows.
          vec3 markPoint = ${import.meta.env.DEV ? 'markUnpitchPoint(at)' : 'at'};
          vec3 markRad = vec3(markPoint.x - uMarkShape2.z, 0.0, markPoint.z - uMarkShape2.w);
          vec3 n = abs(uMarkShape.x) < 0.5 ? normalize(cross(uMarkRight, uMarkUp)) : normalize(${import.meta.env.DEV ? 'markPitchVec(markRad, uMarkStudyPitch.x)' : 'markRad'});
          n *= -sign(dot(n, ray));
          float far = length(at); vec3 l = -at / far;
          float lit = max(0.0, dot(n, l)) * uMarkSun * uMarkSun / (far * far), shadow = 1.0;
          for (int i = 0; i < ${MAX}; i++) {
            if (i >= uCount) break;
            vec3 oc = uWorld[i].xyz - at; float along = dot(oc, l);
            if (along <= 0.0 || along >= far) continue;
            vec3 perp = oc - l * along;
            float rHi = uWorld[i].w * 1.25;
            float perp2 = dot(perp, perp);
            if (perp2 < rHi * rHi) shadow *= mix(1.0, smoothstep(uWorld[i].w * 0.85, rHi, sqrt(perp2)), uWorlds);
          }
          // A dark face with a warm sheen, so the pale edge line carries the name. Lit by the
          // rays (3), the letters are a veil that catches the shafts and haze passing in front.
          if (uMarkMode >= 3 && uMarkSolid > 0.5) {
            // Metal: polished gold or white, lit by the sun. The face gets a normal from two things:
            // a bevel that rolls off toward every edge (from the distance field's slope), and slow
            // ripples across it. That normal is lit from the sun's place, so highlights sit where the
            // face turns toward the sun and move as the ripples move, and the shafts brighten what they cross.
            float e = 0.004;
            vec2 g = vec2(wordmarkDistance(markAt.xy + vec2(e, 0.0)) - d, wordmarkDistance(markAt.xy + vec2(0.0, e)) - d) / e;
            float edge = 1.0 - smoothstep(0.0, max(uMetalA.z, 1e-4), -d);
            vec3 rp = vec3(markAt.xy * uMetalB.y, uTime * uMetalB.z); float r0 = noise(rp);
            vec2 slope = g * edge * uMetalA.w + vec2(noise(rp + vec3(0.35, 0.0, 0.0)) - r0, noise(rp + vec3(0.0, 0.35, 0.0)) - r0) * uMetalB.x * 3.0;
            vec3 T = abs(uMarkShape.x) < 0.5 ? normalize(uMarkRight) : normalize(vec3(-markRad.z, 0.0, markRad.x)) * uMarkShape2.y;
            ${import.meta.env.DEV ? 'if (abs(uMarkShape.x) >= 0.5) T = markPitchVec(T, uMarkStudyPitch.x);' : ''}
            vec3 V = ${import.meta.env.DEV ? 'markPitchVec(vec3(0.0, 1.0, 0.0), uMarkStudyPitch.x)' : 'vec3(0.0, 1.0, 0.0)'};
            vec3 N = normalize(n + (T * slope.x + V * slope.y));
            vec3 lMark = markLightDir(at);
            vec3 H = normalize(lMark - ray);
            float ndl = max(dot(N, lMark), 0.0), ndh = max(dot(N, H), 0.0);
            float shaft = dot(markShafts, vec3(0.333)) / max(uRays, 0.05);
            float sunFocus = min(max(uMarkSun * uMarkSun / (far * far), 0.85), 2.0);
            float light = uMetalA.y * (sunFocus * mix(1.0, shadow, uMetalD.y) + uMetalC.x * shaft * 2.5);
            vec3 tint = mix(vec3(1.0, 0.74, 0.28), vec3(0.93, 0.95, 1.0), uMetalA.x), deep = mix(tint * tint * 0.42, tint * 0.5, uMetalA.x);
            tint = mix(vec3(dot(tint, vec3(0.3, 0.6, 0.1))), tint, uMetalD.z); deep = mix(vec3(dot(deep, vec3(0.3, 0.6, 0.1))), deep, uMetalD.z);
            vec3 metal = mix(deep, tint, ndl) * (uMetalC.y + light * ndl) + mix(tint, vec3(1.0), 0.65) * uMetalB.w * pow(ndh, uMetalD.x) * light;
            // A glint that crosses the name now and then.
            float s = markAt.x * 0.35 + markAt.y * 0.5 - (fract(uTime * uMetalC.w) * 7.0 - 3.5);
            metal += mix(tint, vec3(1.0), 0.75) * uMetalC.z * exp(-s * s * 46.0);
            mark = metal; lineStrength = 0.0;
          }
          else if (uMarkMode >= 3) { mark += rimColour * 0.02 + markShafts * 1.5 * (0.95 / max(uRays, 0.05)) + sunHaze * 0.9 + rimColour * 0.12 * lit * shadow; lineStrength = 0.75; }
          else mark += rimColour * (0.025 + 0.22 * lit * shadow);
        } else {
          // In front of the sun: backlit, dark, with a rim of light on the edges facing it.
          vec2 sunAt = markHit(uEye, normalize(-uEye)).xy, toSun = sunAt - markAt.xy;
          float e = 0.004;
          vec2 g = vec2(wordmarkDistance(markAt.xy + vec2(e, 0.0)) - d, wordmarkDistance(markAt.xy + vec2(0.0, e)) - d);
          float toSunMarkLen = length(toSun);
          float facing = max(0.0, dot(g / max(length(g), 1e-6), toSun / max(toSunMarkLen, 1e-6)));
          float rim = invHermite(-d, 0.03, 1.0 / 0.03) * (facing * facing) * exp(-toSunMarkLen * 0.3);
          mark += rimColour * rim * 1.6 + rimColour * 0.03; lineStrength = 0.3;
        }
        mark = mix(mark, vec3(1.0, 0.93, 0.84), line * lineStrength);
        // Holographic cyan-white shimmer and noise grain sparks along the plane-crossing dissolve frontier.
        if (wipeActive > 0.001) {
          vec3 holoCyan = mix(vec3(0.56, 0.90, 1.0), vec3(1.0, 0.94, 0.80), 0.28);
          mark = mix(mark, holoCyan * (0.85 + 0.45 * holoScan), clamp(holoZone * 0.55 + wipeSeam * 0.5, 0.0, 0.85));
          mark += vec3(0.76, 0.96, 1.0) * (wipeSeam * 2.1 + holoSparks * 2.8);
        }
        // The opening: the shafts' front lights the letters as it sweeps across them.
        // Each letter kindles as the front reaches it, then settles back to its resting glow.
        if (uRevealMark < 50.0) { float k = uRevealMark - 0.1 - sunDistance; float kt = k / 0.05; mark += rimColour * 2.4 * (k > 0.0 ? exp(-k / 0.2) : exp(-(kt * kt))); }
        // Orbit lines nearer than the letters still cross them.
        if (traceT < markAt.z - 0.05) mark += orbitLines;
        markColour = mark; markCover = cover;
#ifndef MARK_ONLY
        // With the crisp pass off, blend the letters directly into the main galaxy pass.
        c = mix(c, mark, cover);
        // In front of the sun the letters hide it, its glow and its shafts. Behind it they are
        // only seen through the shafts, which are thinner over the letters than between them.
        // (With the crisp pass on, its opaque letters do this; dimming here at this pass's coarser
        // coverage would leave a dark fringe outside their edges.)
        float hide = cover * invHermite(uDive, 0.15, 1.0 / 0.15);
        if (uMarkMode == 2) { sunLight *= 1.0 - hide; sunHaze *= 1.0 - hide; sunShafts *= 1.0 - hide; flare *= 1.0 - hide; }
        else { sunShafts *= 1.0 - 0.55 * hide; sunHaze *= 1.0 - 0.35 * hide; }
#endif
      }
      }
    }
#ifndef MARK_ONLY
    // In front of the sun the letters also stop the shafts beyond them.
    if (uMarkMode == 2 && uShed.x < 1.0) {
      vec3 sunAt = markHit(uEye, normalize(-uEye));
      if (sunAt.z > 0.0 && sunAt.z < length(uEye)) {
        float cut = markShadow(sunAt.xy, markAt.xy) * wipeW * invHermite(uDive, 0.15, 1.0 / 0.15) * uMarkOpacity * (1.0 - uShed.x);
        sunShafts *= 1.0 - 0.92 * cut; sunHaze *= 1.0 - 0.45 * cut; flare *= 1.0 - 0.6 * cut;
      }
    }
#endif
  }
#ifdef MARK_ONLY
  if (markCover <= 0.0) { color = vec4(0.0); return; }
  c = markColour;
#else
  // Behind a lobby sheet the sun and its rays fade with the worlds, to a fifth (the owner,
  // 21 November 2026: "fade the background sun and god rays out substantially more").
  float sunShown = mix(0.2, 1.0, uWorlds);
  c += (sunLight + sunHaze + sunShafts + flare * (found >= 0 ? mix(1.0, 0.2, uWorlds) : 1.0)) * sunShown;
  // The dive: streaks rushing outward, then the brightness of air as the world fills the view.
  if (uDive > 0.0) {
    float rn = noise(vec3(normalize(q + 0.0001) * 11.0, uTime * 3.2));
    float rush = (rn * rn * rn) * hermite(length(q), 0.15, 1.0 / 1.15);
    // Air, never a flat sheet: the streaks keep rushing through it to the last frame.
    c = mix(c, uDiveVeil, hermite(uDive, 0.5, 2.0) * 0.68);
    c += uDiveStreak * rush * uDive * 1.3;
  }
  // The glow round the world under the pointer, in focus or pressed: over the shafts, under the grade.
  // The Big Bang: each flung world's trail, a soft streak on screen from where it was to where
  // it is, brightest at the world, fading back along its way.
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    if (uTrail[i].w <= 0.01) continue;
    vec3 a = toScreen(uTrail[i].xyz), b = toScreen(uWorld[i].xyz);
    if (a.z <= 0.0 || b.z <= 0.0) continue;
    vec2 ab = b.xy - a.xy, aq = q - a.xy;
    float along = clamp(dot(aq, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
    float width = max(uWorld[i].w / (b.z * uTan) * 0.7, 0.004), d = length(aq - ab * along);
    float streak = exp(-d * d / (width * width)) * along * along * uTrail[i].w * uWorlds;
    c += mix(vec3(1.0, 0.9, 0.72), uSea[i] * 1.6 + 0.3, 0.35) * streak * 0.9;
  }
  vec4 glow = planetGlow(ray, nearest, found) * (1.0 - uDive) * uWorlds;
  c = mix(c, glow.rgb * 1.25, clamp(glow.a * 0.7, 0.0, 0.85)) + glow.rgb * glow.a * 0.6;
  // The lobby at rest: worlds breathing their own glow, the same effect laid on the same way.
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    if (uPulse[i] <= 0.001) continue;
    float a = glowAura(i, ray, nearest, found, 0.0, uGlow.y) * uPulse[i] * uGlow.w * (1.0 - uDive) * uWorlds;
    c = mix(c, uPulseColour[i] * 1.25, clamp(a * 0.7, 0.0, 0.85)) + uPulseColour[i] * a * 0.6;
  }
  // Connected humans by recipe: at most twelve lights; the label carries the exact total.
  for (int i = 0; i < ${MAX}; i++) {
    if (i >= uCount) break;
    if (uPopulation[i] <= 0.0 || uOnly >= 0) continue;
    vec3 p = toScreen(uWorld[i].xyz);
    if (p.z <= 0.0 || (found >= 0 && found != i)) continue;
    float ring = uWorld[i].w / (p.z * uTan) * 1.28;
    vec2 d = q - p.xy;
    float count = min(12.0, uPopulation[i]);
    float angle = atan(d.y, d.x) + 3.14159265 - uTime * 0.08;
    float arc = (fract(angle / 6.2831853 * count + 0.5) - 0.5) * 6.2831853 / count * ring;
    float distanceToLight = length(vec2(length(d) - ring, arc));
    float size = 4.0 / (minSide * uFrame.z);
    c += vec3(0.3, 0.85, 1.0) * exp(-distanceToLight * distanceToLight / (size * size)) * (1.0 - uDive) * uWorlds;
  }
#endif
  // Grade: roll the highlights off, a vignette to hold the eye in the middle, fine film grain.
  c = c / (1.0 + 0.3 * max(max(c.r, c.g), c.b));
  vec2 corner = frag / uSize - 0.5;
  c *= 1.0 - dot(corner, corner) * 0.85;
  c += (hash(vec3(frag, floor(uTime * 24.0))) - 0.5) * 0.028 * (1.0 - uShed.x);
  c += (hash(vec3(frag, 7.0)) - 0.5) / 255.0;
  // The sky dims behind an open panel (uDim); the name over it keeps its own light.
#ifdef MARK_ONLY
  color = vec4(c * mix(uDim, 1.0, markCover), 1.0) * markCover;
#else
  color = vec4(c * mix(uDim, 1.0, markCover), 1.0);
#endif
}`
/**
 * Motion blur for the flight and the dive: the traced frame is smeared along the line to the
 * centre of the view, the way a fast zoom smears, in proportion to how fast the camera is
 * closing. Twelve taps, jittered per pixel so the smear has no steps. Off when nothing is
 * moving fast, when the frame is drawn straight to the screen.
 */
const BLUR = `#version 300 es
precision highp float;
uniform sampler2D uScene; uniform float uBlur; uniform vec2 uSize;
out vec4 color;
void main() {
  vec2 uv = gl_FragCoord.xy / uSize, d = (uv - 0.5) * uBlur;
  if (dot(d, d) < 1e-7) { color = vec4(texture(uScene, uv).rgb, 1.0); return; }
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vec2 stepUv = d * (1.0 / 12.0);
  vec2 p = uv - stepUv * jitter;
  vec3 c = vec3(0.0);
  for (int i = 0; i < 12; i++) { c += texture(uScene, p).rgb; p -= stepUv; }
  color = vec4(c * (1.0 / 12.0), 1.0);
}`
/** Every uniform the galaxy's fragment shader reads, looked up once per context. */
/** The companions' places for the shader, reused every frame. */
const UNIFORMS = ['uShed', 'uAmbience', 'uDive', 'uDiveVeil', 'uDiveStreak', 'uDim', 'uWorlds', 'uFrame', 'uSize', 'uTime', 'uScale', 'uEye', 'uRight', 'uUp', 'uForward', 'uTan', 'uOrbitStretch', 'uOrbitStretchX', 'uOnly', 'uPopulation', 'uCount', 'uWorld', 'uLand', 'uSea', 'uKind', 'uSite', 'uMapRotation', 'uMaps', 'uClose', 'uCloseIndex', 'uMarkMode', 'uMarkCentre', 'uMarkRight', 'uMarkUp', 'uMarkOpacity', 'uMarkSun', 'uMarkWipe', ...(import.meta.env.DEV ? ['uMarkStudyPitch', 'uMarkStudyPlane'] as const : []), 'uMarkShape', 'uMarkShape2', 'uMarkCrisp', 'uMarkOrigin', 'uMarkSolid', 'uMetalA', 'uMetalB', 'uMetalC', 'uMetalD', 'uReveal', 'uRevealMark', 'uSunPoint', 'uArrive', 'uGlowIndex', 'uGlow', 'uGlowColour', 'uGlowTime', 'uPulse', 'uPulseColour', 'uOrbit', 'uOrbitLine', 'uField', 'uFieldBounds', 'uFieldDecode', 'uAir', 'uLook', 'uCloud', 'uPathN', 'uPathP', 'uPathShift', 'uRays', 'uBurst', 'uSpread', 'uTrail', 'uNight', 'uReliefMaps', 'uReliefClose', 'uReliefCloseIndex', 'uReliefIdx', 'uReliefShape', 'uReliefFade', 'uReliefSteps'] as const
/** The fresh-load heading. */
export const FRESH_YAW = 0.6
/**
 * The one view every arrival in the lobby settles on, for a viewport: the first load, the end of
 * the opening, and every return from a world. The heading is the fresh-load heading, the tilt
 * the resting tilt, the distance the opening distance for this screen. It is also exactly where
 * the slow idle rest settles, so once arrived nothing moves but the slow drift round.
 * (Tall screens used to arrive steeper, 0.85 rad, then sink to the resting tilt over half a
 * minute: the owner's iPad mini, 21 November 2026, "sometimes ... the camera is too high", and
 * the steep view pushed the name off the top and sides of the screen.)
 */
export function arrivalPose(bodies: readonly OrbitBody[], width: number, height: number): { yaw: number; pitch: number; distance: number } {
  return { yaw: FRESH_YAW, pitch: REST.pitch, distance: openingDistance(bodies, width, height) }
}
/** Pick a readable first alignment on narrow phones. The display clock runs normally from that phase. */
export function portraitLobbyArrival(bodies: readonly OrbitBody[], width: number, height: number) {
  const home = arrivalPose(bodies, width, height)
  const paths = orbitalPaths(bodies, false, 'lobby-display')
  const outerRate = Math.min(...paths.flatMap(path => path.rate ? [path.rate] : []))
  const cycle = 2 * Math.PI / outerRate
  const half = width / 2
  let best = { ...home, time: 0 }, bestScore = -Infinity
  for (const distance of [home.distance, home.distance * 1.12]) {
    for (let sample = 0; sample < 36; sample++) {
      const time = sample * cycle / 18
      const points = placesAt(paths, time).map(place => place.position)
      for (const pitch of [home.pitch, 0.42, 0.54]) {
        for (let turn = 0; turn < 12; turn++) {
          const yaw = home.yaw + turn * Math.PI / 6
          const view = poseView({ yaw, pitch, reach: distance, target: [0, 0, 0] }, VIEW_TAN)
          const disks = points.map((point, i) => {
            const delta = sub(point, view.eye)
            const depth = dot(delta, view.forward)
            const scale = half / (Math.max(0.001, depth) * VIEW_TAN)
            return { x: half + dot(delta, view.right) * scale, y: height / 2 - dot(delta, view.up) * scale,
              radius: paths[i].radius * scale, depth }
          })
          let edge = Infinity, separation = Infinity
          for (const [i, disk] of disks.entries()) {
            const { x, y, radius, depth } = disk
            edge = Math.min(edge, x - radius, width - x - radius,
              y - radius - height / 4 - width * 0.12, height - y - radius - 44)
            if (depth <= 0) edge = -Infinity
            separation = Math.min(separation, Math.hypot(x - half, y - height / 2) - radius - 8)
            for (let j = 0; j < i; j++) {
              const other = disks[j]
              separation = Math.min(separation, Math.hypot(x - other.x, y - other.y) - radius - other.radius)
            }
          }
          const score = Math.min(edge - 12, separation - 8)
          if (score > bestScore) {
            bestScore = score
            best = { yaw, pitch, distance, time }
            if (bestScore >= 8) return best
          }
        }
      }
    }
    if (bestScore >= 0) break
  }
  return best
}
/** Milliseconds returnHome takes back to the fresh-load view. */
const RETURN_MS = RETURN_VIEW_SECONDS * 1000
/** Extra headroom above the Mira mark's top box edge for aimLift (star tip sits inside WORDMARK_HEIGHT). */
const MARK_STAR = 0.05
/** Milliseconds frameName takes to bring the name into view behind a lobby sheet. */
const FRAME_MS = 900
/**
 * Milliseconds a frame may spend on the selected view's heading choice (stepFollowSearch): the same
 * share of each frame's time at any frame rate, within these bounds, so a slow phone finishes the
 * choice in about the same seconds as a fast one rather than one 3 ms slice per long frame.
 */
const FOLLOW_SEARCH_MS = 3
const FOLLOW_SEARCH_MAX_MS = 16
const FOLLOW_SEARCH_SHARE = 0.18
/**
 * How far the framing may sit from its goal, or move from where a heading search began, before the
 * search waits or starts again (frame units, compression, and the card top as a share of the height).
 * The goal is what the search scores; a framing still easing onto it by less than this draws the same.
 */
const FOLLOW_FIT_TOLERANCE = 0.004
/** The live banner fit's inputs the frame hands the heading choice (FollowHeadingInput.bannerFit, without the mark). */
type FollowBannerFit = { frame: Readonly<Vec>; top: number; bannerTop: number; pan: number; extent?: readonly [number, number, number] }
const smootherstep = (t: number) => { t = Math.min(1, Math.max(0, t)); return t * t * t * (t * (t * 6 - 15) + 10) }
const rgb = (hex: number): [number, number, number] => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
type Vec = [number, number, number]
const scalePoint = (point: Vec, scale: number): Vec => [point[0] * scale, point[1] * scale, point[2] * scale]
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const unit = (a: Vec): Vec => { const lSq = a[0] * a[0] + a[1] * a[1] + a[2] * a[2]; const inv = lSq > 0 ? 1 / Math.sqrt(lSq) : 1; return [a[0] * inv, a[1] * inv, a[2] * inv] }
const mix = (a: number, b: number, t: number) => a + (b - a) * t
/**
 * An easing written as a share per frame at thirty frames a second, for a step of dt seconds.
 * The galaxy draws every frame there is while it is being handled, and thirty a second while
 * idle; this keeps every ease the same speed at either rate, and exactly as it was at thirty.
 */
const perFrame = (share: number, dt: number) => 1 - Math.pow(1 - share, dt * 30)
/**
 * Whether a frame is due. Idle, thirty a second is plenty for a slow orbit. While the view is
 * being handled or is settling (a finger down, a drag, a coast or spring still moving, a flight,
 * an arrival or the return home), every frame there is, so a 60 or 120 Hz screen shows the motion at its own rate.
 */
export function frameDue(sinceLast: number, busy: boolean, idleMs = 33, busyMs = 0): boolean { return busy ? sinceLast >= busyMs : sinceLast >= idleMs }
/**
 * The finger's speed at release, per second: the distance covered over about the last 60 ms,
 * measured from the newest sample at least that old. Robust to any pointer rate, from a 60 Hz
 * touch screen to a 1000 Hz mouse, and a finger that paused before letting go gives little or none.
 */
export function releaseSpeed(samples: readonly { t: number; value: number }[], at: number, window = 60): number {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  let base = samples[0]
  for (const sample of samples) if (sample.t <= at - window) base = sample
  const span = (at - base.t) / 1000
  return span > 0.008 ? (last.value - base.value) / span : 0
}
/** The shortest signed turn from angle a to angle b. */
/**
 * The view `t` (0 to 1) of the way along returnHome's ease: the heading turns the short way,
 * the tilt moves straight from where the flight left it to the resting tilt (so a view that
 * starts above the plane never dips under it), the distance on a log scale. Smootherstep, so
 * neither end has a jolt. At t = 1 it is `to` exactly.
 */
export function homeward(from: { yaw: number; pitch: number; distance: number }, to: { yaw: number; pitch: number; distance: number }, t: number): { yaw: number; pitch: number; distance: number } {
  if (t >= 1) return { ...to }
  const e = smootherstep(t)
  return {
    yaw: from.yaw + turn(from.yaw, to.yaw) * e,
    pitch: from.pitch + (to.pitch - from.pitch) * e,
    distance: Math.exp(Math.log(from.distance) + (Math.log(to.distance) - Math.log(from.distance)) * e),
  }
}
const turn = (a: number, b: number) => { const d = (b - a) % (Math.PI * 2); return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d }
/**
 * Where the camera settles round a chosen world, as a bearing from the world and a tilt. `sun`
 * is the bearing of the sun from the world, `spin` the world's turn on its axis now, `from`
 * the camera's bearing now. The camera goes to the side the world's island is on, so the dive
 * falls as near the island as it can, but never to the night side: it stays between half a
 * radian off the sun (so the shafts stand behind the world, not the camera) and 1.35 radians
 * (the edge of the lit side). With the island on the night side it takes that limit on the
 * island's side. The world is not turned: the camera does all the moving.
 */
export function approach(sun: number, spin: number, from: number, keep?: 1 | -1): { facing: number; latitude: number; side: 1 | -1 } {
  const ct = Math.cos(TILT), st = Math.sin(TILT)
  // The island's direction from the world's centre for a spin s is (-sin s, st cos s, ct cos s).
  const island = Math.atan2(-Math.sin(spin), ct * Math.cos(spin)), off = turn(sun, island)
  // Dead behind the world the island favours neither side: keep to the side the camera is on.
  // Once a side is taken it is kept (`keep`), so the camera never swings across the sun to
  // chase an island that has turned round the back of its world.
  const side = keep ?? (Math.abs(Math.abs(off) - Math.PI) < 0.2 ? (turn(sun, from) >= 0 ? 1 : -1) : off >= 0 ? 1 : -1)
  const round = off * side >= 0 ? Math.abs(off) : Math.PI * 2 - Math.abs(off)   // the island's angle from the sun, going round by that side
  return { facing: sun + side * Math.min(1.35, Math.max(0.5, round)), latitude: Math.asin(st * Math.cos(spin)), side }
}

export class Galaxy {
  canvas = document.createElement('canvas')
  /** Frames drawn, for the checks. */
  frames = 0
  private readonly presence: PresenceFeed
  private population: Populations = new Map()
  private logo: LogoRenderer | null = null
  private logoSeen = false
  private drewGlassBackdrop = false
  private glass?: GalaxyGlass
  private gl: WebGL2RenderingContext | null = null
  private twinRenderer?: TwinRenderer
  private twinScreen: TwinPlace[] = []
  private twinsVisible = false
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  /** Painted maps keyed by world, recipe, seed, snapshot and size; kept across context loss. */
  private readonly maps = new Map<string, { data: Uint8ClampedArray; width: number; height: number; site: Vec; paintedAt: number; alignment?: { scale: number; tilt: number; rotation: number[] }; relief?: PlanetRelief }>()
  /** Height maps for the marched worlds (planetRelief.ts): an R8 array with mips on unit 3, the chosen world's on unit 4. Made when first wanted. */
  private reliefArray: WebGLTexture | null = null
  private reliefClose: WebGLTexture | null = null
  /** Which colour map each relief layer belongs to, and the close one: relief is used only while they match. */
  private reliefLayers: (string | undefined)[] = []
  private reliefCloseKey?: string
  private reliefCloseIndex = -1
  private reliefFrame: ReliefFrame = NO_RELIEF
  /** The job the worker is painting now (shifted off the queue), so a request for it is not queued again. */
  private paintingJob?: { key: string; relief: boolean }
  /** Maps whose worker reply came without usable relief though it was asked for: never asked again. */
  private readonly reliefRefused = new Set<string>()
  /** Which small map each texture array layer holds, and which map the close texture holds. */
  private layers: (string | undefined)[] = []
  private closeKey?: string
  private closeIndex = -1
  private array: WebGLTexture | null = null
  private program: WebGLProgram | null = null
  private blurProgram: WebGLProgram | null = null
  private readonly blurUniforms: Record<string, WebGLUniformLocation | null> = {}
  private fbo: WebGLFramebuffer | null = null
  /** The frame drawn off screen for the blur pass, the size of the canvas. */
  private target2: WebGLTexture | null = null
  private close: WebGLTexture | null = null
  private worker: Worker | null = null
  private readonly queue: { key: string; worldId: string; id: string; seed: number; width: number; height: number; overrides?: Record<string, ParamValue>; relief?: boolean }[] = []
  private painting = false
  private frame = 0
  private last = 0
  private active = false
  // Room time is also the explicit source for held test and capture frames.
  private clock = dayNow()
  // A globe keeps turning while hover holds its orbital position.
  private spinClock = this.clock
  /**
   * Where the worlds stand in their orbits (issue 446). It runs with the day's clock until a planet
   * is being read, then eases to a stop and back (motionScale), so it falls behind the day by however
   * long was spent reading: the worlds carry on from where they stood and never jump. `clock` stays the
   * room's own day, which the worlds' hours are told by.
   */
  private orbitClock = this.clock
  private readonly orbitMotion = new LobbyOrbitMotion()
  /** The share of orbital motion and of the view's drift now: 1 free, 0 held for reading. */
  private motionScale = 1
  private motionEasing = false
  /** The wordmark's dissolve as drawn: it chases the camera's height through the plane (chaseWipe). */
  private markWipe = NaN
  /**
   * The time the lobby's motion is drawn against (presentClock.ts): the orbits, the view's swing,
   * the flights, the return home and the name's fades. A late frame moves them by about one
   * ordinary frame, never by the whole delay.
   */
  private readonly present = new PresentClock(performance.now())
  /** Frames still owed after a change (a tap, a resize, a map arriving), in still mode. */
  private wake = 2
  private settled = false
  private holding = false
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)')
  /** Frames skipped because nothing moved, for the checks. */
  idle = 0
  // The view: an orbit round a point, which is the sun until a world is chosen.
  private yaw = FRESH_YAW
  /** The first view is the resting view, so nothing has to move to reach it (reduced motion never moves by itself). */
  private pitch: number = REST.pitch
  private framed = false
  private overviewHome?: OverviewPose
  private overviewZoomScale = 1
  private overviewInput = -Infinity
  private overviewClock?: number
  private readonly overviewOffsets = new LobbyOverviewOffsets()
  /**
   * How bright the galaxy is: 1 as the lobby, lower as the backdrop of an open panel, so
   * text on glass reads even where the browser's frost is weak (WebKit's is).
   */
  backdrop = 1
  /** Leave room for the Custom sliders without covering their planet. */
  editing = false
  private framing: Vec = [0.5, 0.5, 1]
  private dim = 1
  /** How much of the worlds shows: 1 as the lobby, 0 behind a lobby sheet (Shell). Eased into `worldsShown`. */
  worlds = 1
  /** For checks: the worlds as drawn now. */
  worldsShown = 1
  private distance = 13
  /** The slow return's own velocities (tilt per second, log distance per second): it starts from rest. */
  private restSpeed = { pitch: 0, zoom: 0 }
  private target: Vec = [0, 0, 0]
  /** The view's turn and tilt under the finger: see SWING. this.yaw and this.pitch are what is shown. */
  private swingYaw: SwingAxis = { aim: 0.6, aimSpeed: 0, view: 0.6, viewSpeed: 0 }
  /** The squeeze width the last frame drew with (lobbyOrbitTransform), for the selected view's heading choice. */
  /** How much of the width squeeze is drawn: 1 over the system, 0 flying to or looking at a world. */
  private squeezeShare = 1
  private drawnSqueezeWidth: number | undefined = undefined
  /** The display orbit clock at the last swing, so the selected view turns by its signed change. */
  private followClock: number | null = null
  /** An open card's view turns with the formation; off when its chosen pose would hide the selected world. */
  private followSelected = false
  /** The selected view's heading choice: waiting for the card to settle, in progress, and its result. */
  private followPending = false
  /** The heading relative to the formation at the tap (yaw + rate x clock), for the one turn budget. */
  private followAnchor: number | null = null
  private followSearch: Generator<undefined, FollowChoice> | null = null
  private followChoice: FollowChoice | null = null
  /** Manual control, a clock jump or an orbit study ended this selection's automatic heading: nothing re-chooses it. */
  private followCancelled = false
  /** The pending search is a rotation's re-check (followRecheckSearch), not the selection's first choice. */
  private followRecheck = false
  /**
   * The slow turn to the open world's seat (#1030): what is left of it, rad, and its speed, rad/s,
   * both beyond the formation's own turn. Stepped by swing; null when there is none.
   */
  private seatGlide: { remaining: number; speed: number } | null = null
  /** The framing, compression and card top a heading search in progress is scoring. */
  private followFit: { framing: Readonly<Vec>; compression: number; cardTop: number | undefined; banner?: FollowBannerFit } | null = null
  private swingPitch: SwingAxis = { aim: REST.pitch, aimSpeed: 0, view: REST.pitch, viewSpeed: 0 }
  /** When the view was last handled (a pointer, key, wheel or stick, or a world chosen or left), on the frame clock. */
  private handled = performance.now()
  /** True while the view is settling to its resting tilt: frames are still owed. */
  private resting = false
  /** The finger's unstretched tilt during a drag, and how fast it and the turn are moving. */
  private pull = { pitch: 0, yaw: 0 }
  /** The finger's recent unstretched turn and tilt, for its speed at release. */
  private trail: { t: number; yaw: number; pitch: number }[] = []
  private chosen = -1
  private diving = false
  private dive = 0
  private diveLook: Pick<LobbyLook, 'air' | 'airDepth'> | null = null

  private shownScale = 0
  private arriving = 0
  private arrived = false
  private drag: { id: number; x: number; y: number; moved: boolean; caption?: string; target?: string } | null = null
  private readonly pointers = new Map<number, { x: number; y: number }>()
  private pinch = 0
  private readonly abort = new AbortController()
  private acquireAbort?: AbortController
  private vao: WebGLVertexArrayObject | null = null
  private readonly resizeObserver: ResizeObserver

  constructor(private readonly host: HTMLElement, private readonly options: GalaxyOptions) {
    // A framing control changed while a card is open: frame it again, from the view as it is (#747).
    const stopFraming = params.onChange(id => { if (id.startsWith('lobby.select.')) this.frameSelection() })
    this.abort.signal.addEventListener('abort', stopFraming, { once: true })
    // The first view frames every orbit.
    this.distance = this.reach = fitDistance(options.worlds.map(bodyOf))
    const recipes = [...new Set(options.worlds.filter(w => w.id !== 'custom').map(w => w.recipe ?? w.id))]
    this.presence = new PresenceFeed(recipes, (values, total) => {
      this.population = values; this.wake = 2; options.onPresence?.(values, total)
    })
    // A held backdrop or reduced-motion frame still needs to reflect a visual setting edit.
    const unsubscribe = params.onChange(id => {
      if (id === wordmarkPlacement.def.id || id === wordmarkCrispPass.def.id) this.prepareWordmarkPass()
      if (LOBBY_QUALITY_PARAM_IDS.includes(id)) this.syncQuality()
      const group = params.get(id)?.def.lobbyGroup
      if (group && group !== 'Opening' && group !== 'Lobby music') this.wake = 2
      // A ring setting moves how low the worlds reach over a lap: read the lap again, so a card
      // that is open rests against the rings as they now are (#1073).
      if (group === 'Orbits') this.sceneBottomKey = ''
    })
    this.abort.signal.addEventListener('abort', unsubscribe, { once: true })
    if (import.meta.env.DEV) {
      const unsubscribeStudy = subscribeWordmarkStudy(() => {
        this.wake = 2
        this.prepareWordmarkPass()
      })
      this.abort.signal.addEventListener('abort', unsubscribeStudy, { once: true })
      this.abort.signal.addEventListener('abort', subscribeMotionStudy(() => { this.wake = 2 }), { once: true })
    }
    this.reduced.addEventListener('change', () => {
      this.portraitBannerFit = undefined
      this.wake = 2
    }, { signal: this.abort.signal })
    addEventListener('keydown', event => this.key(event), { signal: this.abort.signal })
    // Any input ends the lobby's rest at once (idlePulse.ts).
    const input = () => { this.lastInput = performance.now() }
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart'] as const) addEventListener(type, input, { signal: this.abort.signal, passive: true, capture: true })
    // Setting a canvas's size clears it at once, and the observer runs after this frame's
    // animation callbacks: left for the next frame, the cleared (black) canvas is what the
    // screen shows for one frame. So the new size is drawn now. On an iPhone this fires each time
    // the address bar shows or hides; it was a black flash in the lobby, 22 November 2026.
    this.resizeObserver = new ResizeObserver(() => {
      // Both absolute canvases are positioned in the host padding box.
      const w = this.host.clientWidth, h = this.host.clientHeight
      if (w <= 0 || h <= 0) return
      const changed = w !== this.hostWidth || h !== this.hostHeight
      const rotated = this.hostWidth > 1 && this.hostHeight > 1 &&
        (this.hostWidth > this.hostHeight) !== (w > h)
      if (changed) this.portraitBannerFit = undefined
      if (changed && this.followSearch) { this.followSearch = null; this.followPending = true }
      // A world's card open across a rotation: the name's height above the Sun was found at the other
      // layout's rest, so stepMark solves it once for this one (#747). Not on other resizes.
      if (rotated && this.selectedBiome !== undefined) this.markRiseLayoutStale = true
      if (rotated) this.releaseRevealHold()
      if (rotated) this.recheckOnRotation()
      this.hostWidth = w
      this.hostHeight = h
      const measuredBanner = changed && this.options.measureOpenBannerOnResize?.() === true
      const snapBannerFit = measuredBanner && (rotated || this.reduced.matches)
      if ((this.resize() || snapBannerFit) && this.active && !document.hidden) {
        cancelAnimationFrame(this.frame)
        this.loop(performance.now(), true, snapBannerFit)
      }
    }); this.resizeObserver.observe(host)
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.releaseRevealHold(); this.syncPresence(); cancelAnimationFrame(this.frame); if (this.active && !document.hidden) { this.last = -Infinity; this.present.resume(performance.now()); this.loop(performance.now(), true) } }, { signal: this.abort.signal })
  }
  /** False when WebGL 2 is not available: the caller keeps the ordinary lobby. */
  static supported(): boolean { try { return Boolean(document.createElement('canvas').getContext('webgl2')) } catch { return false } }
  get glassContextLost(): boolean { return this.gl?.isContextLost() ?? false }
  get live(): boolean { return this.gl !== null && !this.gl.isContextLost() }
  /** Worlds whose painted maps have arrived. */
  get painted(): number { return this.options.worlds.filter(world => this.maps.has(this.mapKey(world, SMALL))).length }

  private mapKey(world: GalaxyWorld, size: readonly [number, number]): string { return `${world.id}:${world.recipe ?? world.id}:${world.seed}:${world.mapVariant ?? ''}:${size[0]}` }
  /** Snapshot values have already passed the parameter registry's sanitizers. */
  updateCustom(recipe: string, seed: number, values: Record<string, ParamValue>): void {
    const world = this.options.worlds.find(w => w.id === 'custom')
    if (!world) return
    const overrides = Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)))
    const variant = JSON.stringify(overrides)
    if (!world.forming && world.recipe === recipe && world.seed === seed && world.mapVariant === variant) return
    world.recipe = recipe; world.seed = seed; world.overrides = overrides; world.mapVariant = variant
    world.forming = false; world.glow = overrides['world.seaKind'] === 0
    // Keep only the latest pending slider snapshot. An older in-flight result is rejected below.
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i].worldId === world.id) this.queue.splice(i, 1)
    for (const key of this.maps.keys()) if (key.startsWith('custom:')) this.maps.delete(key)
    this.wake = 2
    if (this.active) {
      this.request(world, SMALL, true)
      if (this.options.worlds[this.chosen] === world) this.request(world, CLOSE, true)
    }
  }
  /**
   * A world's seed changed (the host rolled it, or a guest's room did): repaint its sphere so
   * it is the world it now leads to. The old map stays until the new one arrives.
   */
  setSeed(id: string, seed: number): void {
    const index = this.options.worlds.findIndex(world => world.id === id), world = this.options.worlds[index]
    if (!world || world.forming || world.seed === seed || this.savedTarget) return
    world.seed = seed; this.wake = 2
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i].worldId === world.id) this.queue.splice(i, 1)
    if (this.active) { this.request(world, SMALL, true); if (this.chosen === index) this.request(world, CLOSE, true) }
  }
  private savedTarget = false
  /** Borrow a recipe's existing slot for one saved-world flight. Custom is never touched. */
  savedWorldTarget(recipe: string, seed: number, values: Record<string, ParamValue>, identity: string): () => void {
    if (this.savedTarget) throw new Error('A saved-world flight is already active.')
    const index = this.options.worlds.findIndex(world => world.id === recipe)
    const world = this.options.worlds[index]
    if (!world) throw new Error('The saved recipe is unavailable.')
    const original = { ...world }
    const overrides = Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)))
    Object.assign(world, { recipe, seed, overrides, forming: false, glow: overrides['world.seaKind'] === 0, mapVariant: `saved:${identity}:${JSON.stringify(overrides)}` })
    const keys = [this.mapKey(world, SMALL), this.mapKey(world, CLOSE)]
    this.savedTarget = true; this.layers[index] = ''; this.reliefLayers[index] = ''; this.closeIndex = -1; this.reliefCloseIndex = -1; this.wake = 2
    this.request(world, SMALL, true); this.request(world, CLOSE, true)
    let restored = false
    return () => {
      if (restored) return
      restored = true
      for (const key of Object.keys(world) as (keyof GalaxyWorld)[]) if (!(key in original)) delete world[key]
      Object.assign(world, original)
      for (let i = this.queue.length - 1; i >= 0; i--) if (keys.includes(this.queue[i].key)) this.queue.splice(i, 1)
      for (const key of keys) this.maps.delete(key)
      this.layers[index] = ''; this.reliefLayers[index] = ''; this.closeIndex = -1; this.reliefCloseIndex = -1
      if (this.closeKey && keys.includes(this.closeKey)) this.closeKey = ''
      if (this.reliefCloseKey && keys.includes(this.reliefCloseKey)) this.reliefCloseKey = ''
      this.savedTarget = false; this.home()
      if (this.active) this.request(world, SMALL, true)
    }
  }
  private syncPresence(): void { this.presence.setActive(this.active && !document.hidden && (this.options.presenceVisible?.() ?? true)) }
  set enabled(value: boolean) {
    if (value === this.active) return
    this.active = value
    this.syncPresence()
    // Each showing of the lobby fades the logo in afresh (a context restore, below, does not),
    // and counts as handling the view, so the resting tilt waits its few seconds again.
    if (!value) { this.releaseRevealHold(); this.release(); return }
    this.logoSeen = false; this.handled = performance.now()
    // The time in play is not lobby time: the orbits carry on from where they were left.
    this.present.resume(performance.now())
    this.acquire()
  }
  /** Back out to the whole system, for example after returning from a world's panel. */
  /** The view every arrival settles on, for the screen as it is now (arrivalPose). */
  freshPose(): { yaw: number; pitch: number; distance: number } {
    const width = this.hostWidth > 1 ? this.hostWidth : this.host.clientWidth
    const height = this.hostHeight > 1 ? this.hostHeight : this.host.clientHeight
    const home = arrivalPose(this.options.worlds.map(bodyOf), width, height)
    if (this.selectedBiome !== undefined && this.selectionPose) return this.selectionPose
    const overview = this.overviewHome
    return overview ? { yaw: overview.yaw, pitch: overview.pitch, distance: home.distance * this.overviewZoomScale } : home
  }
  /** The view chosen when a world's card opened (selectedWorldPose), while it stays open. */
  private selectionPose?: { yaw: number; pitch: number; distance: number }
  /** The player has moved the view (drag, pinch, wheel, keys) since this world was selected: no automatic name reserve. */
  private selectionManual = false
  /** The card's first reveal for this selection, held until the selected globe clears the card's drawn top (#747). */
  private revealHold: { id: string; release: () => void } | null = null
  private sceneBottom?: number
  private sceneBottomKey = ''
  /** A new selection's scene bottom still waits for the first frame that can fit its card (#747). */
  private sceneBottomPending = false
  private pendingEase?: { yaw: number; pitch: number; distance: number }
  /** Build a velocity-preserving C2 critically damped spring toward `to` (#779). */
  private makeFramingSpring(to: { yaw: number; pitch: number; distance: number }): {
    to: { yaw: number; pitch: number; distance: number }
    spring: { yaw: C2State; pitch: C2State; logDist: C2State; target: [C2State, C2State, C2State] }
  } {
    const omega = c2Omega(cameraEaseTime.value)
    const targetYaw = this.yaw + turn(this.yaw, to.yaw)
    const targetLogDist = Math.log(Math.max(1e-3, to.distance))
    const prev = this.returnTo?.framing ? this.returnTo.spring : undefined
    const curLogDist = Math.log(Math.max(1e-3, this.reach))
    const yawState = prev
      ? { value: this.yaw, velocity: prev.yaw.velocity, acceleration: prev.yaw.acceleration }
      : { value: this.yaw, velocity: this.swingYaw.viewSpeed, acceleration: 0 }
    const pitchState = prev
      ? { value: this.pitch, velocity: prev.pitch.velocity, acceleration: prev.pitch.acceleration }
      : { value: this.pitch, velocity: this.swingPitch.viewSpeed, acceleration: 0 }
    const distState = prev
      ? { value: curLogDist, velocity: prev.logDist.velocity, acceleration: prev.logDist.acceleration }
      : c2Rest(curLogDist)
    const targetStates: [C2State, C2State, C2State] = prev
      ? [
          c2Redirect({ value: this.target[0], velocity: prev.target[0].velocity, acceleration: prev.target[0].acceleration }, 0, omega),
          c2Redirect({ value: this.target[1], velocity: prev.target[1].velocity, acceleration: prev.target[1].acceleration }, 0, omega),
          c2Redirect({ value: this.target[2], velocity: prev.target[2].velocity, acceleration: prev.target[2].acceleration }, 0, omega),
        ]
      : [c2Rest(this.target[0]), c2Rest(this.target[1]), c2Rest(this.target[2])]
    return {
      to: { ...to, yaw: targetYaw },
      spring: {
        yaw: c2Redirect(yawState, targetYaw, omega),
        pitch: c2Redirect(pitchState, to.pitch, omega),
        logDist: c2Redirect(distState, targetLogDist, omega),
        target: targetStates,
      },
    }
  }
  /**
   * Ease to a pose keeping the name lit (frameName's ease). Reduced motion jumps there. Not
   * during a flight, the opening or another return: those write the view themselves.
   */
  private easeTo(to: { yaw: number; pitch: number; distance: number }): void {
    if (this.chosen >= 0 || this.flight || this.opening !== null || (this.returnTo && !this.returnTo.framing)) return
    // The tap that selected a world is still down: an ease begun now would end at once (stepReturn
    // yields to a held pointer). Start it when the pointer lifts; a drag from that press wins instead.
    if (!this.reduced?.matches && (this.drag || this.pointers.size > 0)) { this.pendingEase = to; this.wake = 2; return }
    this.pendingEase = undefined
    this.handled = performance.now(); this.wake = 2
    if (this.reduced?.matches) { this.applyPose(to); this.target = [0, 0, 0]; this.reach = to.distance; this.markRig.pose = null; return }
    const { to: resolved, spring } = this.makeFramingSpring(to)
    this.returnTo = { start: this.present.now, from: { yaw: this.yaw, pitch: this.pitch, distance: this.distance }, to: resolved, target: [...this.target], reach: this.reach, framing: true, spring }
  }
  /** Apply the current graphics level and host thermal policy to ladder floor, render scale, and crisp pass. */
  syncQuality(): void {
    const policy = this.options.quality?.()
    if (policy) setQualityFloor(policy.ladderFloor)
    if (policy && !policy.crispAllowed) this.markCrisp?.hide()
    else this.prepareWordmarkPass()
    if (this.active && !document.hidden && this.resize()) {
      cancelAnimationFrame(this.frame)
      this.loop(performance.now(), true)
    } else {
      this.wake = Math.max(this.wake, 2)
    }
  }
  /**
   * Back to the lobby after leaving a world: home(), then an eased return to the fresh-load
   * view. The descent left the view on the world's lit side, often below the orbital plane, and
   * home() alone left it there (the name under the planets). The heading turns the short way,
   * the tilt rises straight to the resting tilt, and any touch ends the return where it is.
   */
  returnHome(fadeDive = false): void { this.away = true; this.home(fadeDive) }
  /**
   * True from a descent or ascent until the view is home: the view is still where the flight
   * left it. Every route back to the galaxy (the climb, reduced motion, a panel opened from play
   * and closed) goes through home(), which starts the return while this is set.
   */
  private away = false
  private startReturn(): void {
    this.away = false
    this.overviewInput = -Infinity
    // Clear any prior or mid-orbit overview anchor so landing at freshPose initializes straight to rest (#791).
    this.overviewMarkAnchor = undefined
    const to = this.freshPose()
    if (this.reduced?.matches) { this.applyPose(to); this.returnTo = null; this.markRig.pose = null; return }
    this.returnTo = { start: this.present.now, from: { yaw: this.yaw, pitch: this.pitch, distance: this.distance }, to, target: [...this.target], reach: this.reach }
    this.wake = 2
  }
  /**
   * The return under way. The orbit's centre and the camera's reach (left on the world by the
   * flight) are carried by the same clock as the view, so everything lands together: on its
   * own the centre eases per frame, and on a slow device it was still sliding back to the sun
   * when the name began to fade in.
   */
  private returnTo: {
    start: number
    from: { yaw: number; pitch: number; distance: number }
    to: { yaw: number; pitch: number; distance: number }
    target: Vec
    reach: number
    framing?: true
    spring?: { yaw: C2State; pitch: C2State; logDist: C2State; target: [C2State, C2State, C2State] }
  } | null = null
  /**
   * Bring the name into view behind a lobby sheet (Welcome, Updates): the view eases to the
   * arrival tilt and distance (arrivalPose) from wherever the player had swiped, keeping their
   * heading, so the name stands over the sheet while it is open and is already in place when it
   * closes. The owner, on an iPhone, 22 November 2026: swiped above the galaxy, the name was
   * off the top of the screen behind Updates and still gone after closing it. Unlike a return
   * from a world the name stays lit throughout. Reduced motion: it jumps there.
   */
  frameName(): void {
    if (this.chosen >= 0 || this.flight || this.opening !== null || this.returnTo) return
    const to = { ...this.freshPose(), yaw: this.yaw }
    if (Math.abs(to.pitch - this.pitch) < 1e-3 && Math.abs(to.distance / this.distance - 1) < 1e-3 && this.target[0] * this.target[0] + this.target[1] * this.target[1] + this.target[2] * this.target[2] < 1e-6) return
    this.handled = performance.now(); this.wake = 2
    if (this.reduced?.matches) { this.applyPose(to); this.target = [0, 0, 0]; this.reach = to.distance; this.markRig.pose = null; return }
    const { to: resolved, spring } = this.makeFramingSpring(to)
    this.returnTo = { start: this.present.now, from: { yaw: this.yaw, pitch: this.pitch, distance: this.distance }, to: resolved, target: [...this.target], reach: this.reach, framing: true, spring }
  }
  /** True while frameName's ease runs: a sheet over the galaxy follows the name until it ends. */
  get framingName(): boolean { return !!this.returnTo?.framing }
  /** Snapshot the framing on screen, including the visible zoom while it eases. */
  captureOverviewPose(): OverviewPose | undefined {
    if (!this.live || this.chosen >= 0 || this.flight || this.returnTo && !this.returnTo.framing) return
    return { yaw: this.yaw, pitch: this.pitch, distance: this.reach }
  }
  restoreOverviewPose(pose: OverviewPose): void {
    this.opening = null
    this.chrome(null)
    this.returnTo = null
    this.returning = null
    this.applyPose(pose)
    this.target = [0, 0, 0]
    this.reach = pose.distance
    this.overviewInput = this.handled = performance.now()
    this.wake = 2
  }
  private applyPose(p: { yaw: number; pitch: number; distance: number }): void {
    this.yaw = p.yaw; this.pitch = p.pitch; this.distance = p.distance
    this.swingYaw = { aim: p.yaw, aimSpeed: 0, view: p.yaw, viewSpeed: 0 }
    this.swingPitch = { aim: p.pitch, aimSpeed: 0, view: p.pitch, viewSpeed: 0 }
    this.shown = { yaw: p.yaw, pitch: p.pitch }
    this.restSpeed = { pitch: 0, zoom: 0 }
  }
  /** One frame of returnHome's ease; true while it runs. */
  private stepReturn(elapsed: number): boolean {
    if (this.pendingEase) {
      if (this.drag?.moved) this.pendingEase = undefined
      else if (!this.drag && this.pointers.size === 0 && !this.returnTo) this.easeTo(this.pendingEase)
    }
    const r = this.returnTo
    if (!r) return false
    if (this.drag || this.pointers.size > 0) { this.endReturn(); return false }
    if (r.framing && r.spring) {
      const dt = Math.min(0.25, Math.max(0, elapsed))
      const omega = c2Omega(cameraEaseTime.value)
      const s = r.spring
      const targetLogDist = Math.log(Math.max(1e-3, r.to.distance))
      s.yaw = c2SpringStep(s.yaw, r.to.yaw, omega, dt)
      s.pitch = c2SpringStep(s.pitch, r.to.pitch, omega, dt)
      s.logDist = c2SpringStep(s.logDist, targetLogDist, omega, dt)
      s.target = [
        c2SpringStep(s.target[0], 0, omega, dt),
        c2SpringStep(s.target[1], 0, omega, dt),
        c2SpringStep(s.target[2], 0, omega, dt),
      ]
      const done = c2Settled(s.yaw, r.to.yaw, 1e-4, 4e-4)
        && c2Settled(s.pitch, r.to.pitch, 1e-4, 4e-4)
        && c2Settled(s.logDist, targetLogDist, 4e-4, 1e-3)
        && c2Settled(s.target[0], 0, 1e-3, 4e-3)
        && c2Settled(s.target[1], 0, 1e-3, 4e-3)
        && c2Settled(s.target[2], 0, 1e-3, 4e-3)
      if (done) {
        this.applyPose(r.to)
        this.target = [0, 0, 0]
        this.reach = r.to.distance
        this.endReturn()
      } else {
        const distance = Math.exp(s.logDist.value)
        this.applyPose({ yaw: s.yaw.value, pitch: s.pitch.value, distance })
        this.target = [s.target[0].value, s.target[1].value, s.target[2].value]
        this.reach = distance
      }
      this.wake = 2
      return true
    }
    const t = Math.min(1, (this.present.now - r.start) / (r.framing ? FRAME_MS : RETURN_MS))
    const pose = homeward(r.from, r.to, t), e = t >= 1 ? 1 : smootherstep(t)
    this.applyPose(pose)
    this.target = [r.target[0] * (1 - e), r.target[1] * (1 - e), r.target[2] * (1 - e)]
    this.reach = Math.exp(Math.log(r.reach) + (Math.log(pose.distance) - Math.log(r.reach)) * e)
    if (t >= 1) this.endReturn()
    this.wake = 2
    return true
  }
  /**
   * The view has stopped (or a touch took it). The name's fade, begun in the swing's last tenth
   * (returningMark), carries on from where it is; its rig trails the view again.
   */
  private endReturn(): void {
    // frameName's ease kept the name lit: nothing to fade in.
    if (this.returnTo?.framing) { this.returnTo = null; this.markRig.pose = null; return }
    const from = this.returnTo ? this.returnTo.start + RETURN_MARK_FROM * RETURN_MS : this.present.now
    this.returnTo = null; this.markRig.pose = null
    this.returning = this.reduced?.matches ? null : Math.min(this.present.now, from)
  }
  /** For tests: true while returnHome's ease runs. */
  get returningHome(): boolean { return this.returnTo !== null && !this.returnTo.framing }
  home(fadeDive = false): void { this.handled = performance.now(); this.wake = 2; this.chosen = -1
    this.finishDivePresentation(false)
    this.finishAscend()
    // Back in the lobby with the name gone (a choice cancelled, or the reverse flight out of a
    // world landing, perf/smooth-entry's ascend): it kindles again, once, from here.
    if (this.leaving !== null && !this.reduced?.matches) this.returning = this.present.now
    const keepDive = fadeDive && !this.reduced?.matches && this.dive > 0
    this.leaving = null; this.arriving = 0; this.arrived = false; this.diving = false; if (!keepDive) { this.dive = 0; this.diveLook = null }; this.flight = undefined; this.flightDone = false; this.blur = 0
    if (this.away) this.startReturn() }
  private surfaceBodies(withColor = true) {
    const worlds = this.options.worlds.filter(world => world.roomPhase === undefined)
    const bodies = worlds.map(world => ({ ...bodyOf(world), color: withColor ? this.lookOf(world).land : 0 }))
    const mars = planetById('ares')
    if (mars?.body && !worlds.some(world => world.id === mars.id)) {
      // Preserve the surface system when the preview hides Mars from the selectable galaxy.
      // Mars was the last primary catalog entry, before any rehearsal copies or Custom.
      const extra = worlds.findIndex(world => world.id.includes('~') || world.forming)
      bodies.splice(extra < 0 ? bodies.length : extra, 0, {
        ...mars.body, id: mars.id, color: withColor ? lobbyLook(mars.id).land : 0,
      })
    }
    return bodies
  }
  setSurfaceWorld(id: string): void {
    enterCelestialSystem(this.surfaceBodies(), id)
  }
  /** True after the full atmospheric frame has had a chance to paint. A cancelled flight never grants entry. */
  descend(id: string, quick = false): Promise<boolean> {
    this.finishDivePresentation(false)
    const targetWorld = this.options.worlds.find(w => w.id === id)
    if (!this.active || !this.live || !targetWorld) return Promise.resolve(false)
    this.diveLook = this.lookOf(targetWorld)
    this.choose(id); this.arrived = true; this.diving = true; this.wake = 2; this.away = true
    // One timed path from wherever the view is now, so a slow frame never makes it lurch:
    // across the system to the world, round to its lit side, and down into its air.
    this.flightDone = false
    this.flight = { start: this.present.now, duration: quick ? 1700 : 2400, from: [...this.target], reach: this.reach, yaw: this.yaw, pitch: this.pitch, last: this.reach, at: this.present.now }
    return new Promise(resolve => { this.divePresentation = { resolve } })
  }
  /** A skip still draws the last frame before the shell can prepare the world. */
  skipDescent(): void {
    if (this.divePresentation && this.flight) this.flight.start = this.present.now - this.flight.duration
  }
  private divePresentation?: { resolve: (covered: boolean) => void; frame?: number }
  private finishDivePresentation(covered: boolean): void {
    const presentation = this.divePresentation
    if (!presentation) return
    this.divePresentation = undefined
    if (presentation.frame !== undefined) cancelAnimationFrame(presentation.frame)
    presentation.resolve(covered)
  }
  private afterDiveDraw(): void {
    const presentation = this.divePresentation
    if (!presentation || !this.flightDone || presentation.frame !== undefined) return
    // The GL draw was submitted in this frame. Give the compositor that frame before
    // starting any synchronous terrain or shader work, even if the flight was skipped.
    presentation.frame = requestAnimationFrame(() => {
      presentation.frame = undefined
      if (!document.hidden) this.finishDivePresentation(this.active && this.live)
    })
  }
  private ascendTimer: ReturnType<typeof setTimeout> | undefined
  private ascendResolve: (() => void) | undefined
  private finishAscend(): void {
    if (this.ascendTimer !== undefined) { clearTimeout(this.ascendTimer); this.ascendTimer = undefined }
    const resolve = this.ascendResolve
    this.ascendResolve = undefined
    resolve?.()
  }
  /**
   * Leaving a world: the descent run backwards. The view starts in the world's air with the
   * dive's light full, as the descent ended, and holds there until `launch` (the shell fades
   * the galaxy in over the game first). Then it climbs out of the air, back across the system
   * to the whole view at the resting tilt, and lets go there. `done` resolves when it has.
   */
  ascend(id: string, quick = false, look?: Pick<LobbyLook, 'air' | 'airDepth'>): { launch(): void; done: Promise<void> } {
    this.finishDivePresentation(false)
    this.finishAscend()
    const index = this.options.worlds.findIndex(world => world.id === id)
    if (!this.gl || index < 0 || index >= MAX) { this.home(); return { launch() {}, done: Promise.resolve() } }
    this.departure = { ...surfaceObserver }
    this.roomPlanet = id
    this.spinClock = this.clock = dayNow()
    const yaw = this.yaw
    this.diveLook = look ?? this.lookOf(this.options.worlds[index])
    this.choose(id); this.arrived = true; this.diving = true; this.wake = 2; this.away = true
    const place = this.places()[index]
    // Start where the descent ends: on the world, in its air.
    this.target = [...place.position]; this.reach = place.radius * 1.03; this.dive = 1
    this.flightDone = false
    const flight = this.flight = { start: Infinity, duration: quick ? 1700 : 2400, from: [0, 0, 0] as Vec, reach: this.distance, yaw, pitch: REST.pitch, last: this.reach, at: this.present.now, reverse: true }
    const done = new Promise<void>(resolve => {
      this.ascendResolve = resolve
      const wait = () => {
        this.ascendTimer = undefined
        if (this.flight !== flight) { this.finishAscend(); return }
        if (!this.active || this.flightDone) { this.home(); return }
        this.ascendTimer = setTimeout(wait, 30)
      }
      wait()
    })
    return { launch: () => { if (this.flight === flight && flight.start === Infinity) { flight.start = flight.at = this.present.now; this.wake = 2 } }, done }
  }
  /** The drop in progress: where it started and when. `reverse` runs it backwards (ascend). */
  private flight?: { start: number; duration: number; from: Vec; reach: number; yaw: number; pitch: number; last: number; at: number; reverse?: boolean }
  private flightDone = false
  /** A frame of a held flight is on the canvas. */
  private shownHeld = false
  /** How hard the frame is smeared toward the centre this frame (0 for none). */
  private blur = 0

  /** The galaxy's canvas and context, before it is in the page. */
  private static context(): { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext | null } {
    const canvas = document.createElement('canvas')
    canvas.className = 'galaxy-canvas'; canvas.setAttribute('aria-hidden', 'true')
    return { canvas, gl: canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' }) }
  }
  /** Contexts made by prepare(), their programs compiling, for the next showing to take. */
  private prepared: { galaxy: ReturnType<typeof Galaxy.context>; crisp: ReturnType<typeof WordmarkCrisp.context> | null } | null = null
  private prepareFrame = 0
  /**
   * Make the lobby's contexts now and compile their programs in the background, while the lobby
   * is still hidden (the climb out of a world, issue 89). Resolves when they have finished, or
   * at once when there is nothing to warm (the first showing, or no KHR_parallel_shader_compile);
   * the next `enabled = true` takes them, and makes them itself if they are not ready by then.
   */
  prepare(timeoutMs = 3000): Promise<void> {
    if (this.active || this.prepared || hasParallelCompile() === false) return Promise.resolve()
    const galaxy = Galaxy.context()
    if (!galaxy.gl || !canWarm(galaxy.gl)) { galaxy.gl?.getExtension('WEBGL_lose_context')?.loseContext(); return Promise.resolve() }
    const crisp = this.crispWanted() ? WordmarkCrisp.context() : null
    const prepared = this.prepared = { galaxy, crisp }
    warmPrograms(galaxy.gl)
    if (crisp?.gl && canWarm(crisp.gl)) warmPrograms(crisp.gl)
    const until = performance.now() + timeoutMs
    return new Promise(resolve => {
      const poll = () => {
        this.prepareFrame = 0
        if (this.prepared !== prepared) return resolve()
        if ((programsReady(galaxy.gl!) && (!crisp?.gl || programsReady(crisp.gl))) || performance.now() > until) return resolve()
        this.prepareFrame = requestAnimationFrame(poll)
      }
      poll()
    })
  }
  /** Prepared contexts nobody took (the lobby was not shown after all). */
  private dropPrepared(): void {
    cancelAnimationFrame(this.prepareFrame); this.prepareFrame = 0
    const p = this.prepared
    this.prepared = null
    for (const gl of [p?.galaxy.gl, p?.crisp?.gl]) {
      if (!gl) continue
      flushWarmed(gl)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }

  private acquire(): void {
    const made = this.prepared?.galaxy ?? Galaxy.context()
    try {
      const canvas = this.canvas = made.canvas
      this.host.prepend(canvas)
      const gl = made.gl
      if (!gl) return
      // Compiled ahead by prepare() when the lobby comes back from a world (programWarm.ts).
      const program = linkProgram(gl, VERTEX, FRAGMENT)
      if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) {
        if (program) { console.warn('Mira galaxy shader failed.', gl.getProgramInfoLog(program)); gl.deleteProgram(program) }
        return
      }
      const vao = this.vao = gl.createVertexArray()
      gl.useProgram(program); gl.bindVertexArray(vao)
      for (const name of UNIFORMS) this.uniforms[name] = gl.getUniformLocation(program, name)
      // One array of small maps on unit 0, the close map on unit 1.
      const linear = (target: number) => { gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE) }
      gl.activeTexture(gl.TEXTURE0); this.array = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.array)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, SMALL[0], SMALL[1], MAX); linear(gl.TEXTURE_2D_ARRAY)
      gl.activeTexture(gl.TEXTURE1); this.close = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.close)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); linear(gl.TEXTURE_2D)
      gl.uniform1i(this.uniforms.uMaps, 0); gl.uniform1i(this.uniforms.uClose, 1)
      // Relief heights on units 3 and 4 (made when first wanted); nothing samples them until then.
      gl.uniform1i(this.uniforms.uReliefMaps, 3); gl.uniform1i(this.uniforms.uReliefClose, 4)
      this.reliefArray = this.reliefClose = null; this.reliefLayers = []; this.reliefCloseKey = undefined; this.reliefCloseIndex = -1; this.reliefFrame = NO_RELIEF
      // The wordmark's field has its own unit; a sampler left on unit 0 would clash with the maps.
      gl.uniform1i(this.uniforms.uField, FIELD_UNIT)
      this.layers = []; this.closeKey = undefined; this.closeIndex = -1
      this.program = program; this.blurProgram = null
      const blur = linkProgram(gl, VERTEX, BLUR)
      if (blur && gl.getProgramParameter(blur, gl.LINK_STATUS)) {
        this.blurProgram = blur
        for (const name of ['uScene', 'uBlur', 'uSize']) this.blurUniforms[name] = gl.getUniformLocation(blur, name)
        this.target2 = gl.createTexture(); this.target2Size = ''; gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.target2)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        this.fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.target2, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.useProgram(blur); gl.uniform1i(this.blurUniforms.uScene, 2); gl.useProgram(program)
      } else if (blur) gl.deleteProgram(blur)
      this.gl = gl
      if (this.options.twins) this.twinRenderer = TwinRenderer.create(gl, this.vao)
      if (this.options.logo) {
        // The galaxy draws the glow; the mark itself is a vector over the canvas, at the
        // screen's full resolution (see WordmarkOverlay).
        this.logo = new LogoRenderer(gl, { particles: logoBudget(this.options.logo()?.level ?? 0).particles, drawMark: false })
        this.markOverlay = new WordmarkOverlay(); canvas.after(this.markOverlay.element)
        if (!this.logo.ok) { this.logo.dispose(); this.logo = null }
        else if (this.logoSeen || this.reduced.matches || this.options.still?.()) this.logo.skipIntro()
        this.prepareWordmarkPass()
      }
      this.acquireAbort?.abort()
      const sessionAbort = this.acquireAbort = new AbortController()
      const signal = sessionAbort.signal, options = { signal }
      // Only once it is playing: a tap while loading, or the tap that begins it (TapToBegin.ts), is not a skip.
      // A press that skips it also keeps where the worlds were shown, so lifting it on a world
      // in flight still picks that world (up), not whatever settled under the finger.
      for (const type of ['pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(type, event => {
        if (!this.opening || veiled()) return
        // Minimal may show the lobby before its first animation frame. Enter can
        // skip immediately. Pointer picking still needs a drawn frame.
        if (this.opening.start === null && !(event instanceof KeyboardEvent && event.key === 'Enter')) return
        if (event instanceof PointerEvent) this.skipped = { pointer: event.pointerId, screen: this.screen, sun: this.sunScreen }
        clearOpeningCue(); this.opening = null; this.chrome(null); this.wake = 2
      }, { capture: true, passive: true, signal })
      canvas.addEventListener('webglcontextlost', event => {
        if (this.canvas !== canvas || this.gl !== gl) return
        this.finishDivePresentation(false)
        this.glass?.dispose(); this.glass = undefined
        this.clearTwinLayout()
        event.preventDefault(); cancelAnimationFrame(this.frame); this.options.onLogo?.(false); this.markOverlay?.hide()
        // Until the context comes back (then the name in the scene returns with it), the page's own SVG mark shows.
        startupTiming.wordmarkFallback = 'the lobby WebGL2 context was lost'
      }, options)
      canvas.addEventListener('webglcontextrestored', () => {
        if (!this.active || this.canvas !== canvas || this.gl !== gl) return
        const selected = this.options.worlds[this.chosen]?.id
        this.release(); this.acquire()
        if (startupTiming.wordmarkFallback === 'the lobby WebGL2 context was lost') startupTiming.wordmarkFallback = undefined
        if (selected) this.choose(selected)
      }, options)
      const label = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>('.galaxy-label')?.dataset.world
      this.host.addEventListener('pointerdown', event => {
        const caption = label(event.target)
        if (event.button === 0 && (event.target === canvas || (caption && this.live))) this.down(event, caption)
      }, options)
      canvas.addEventListener('pointermove', event => { this.point(event) }, options)
      // Track active pointers on window in capture phase: WebKit touch pointers started on a
      // .galaxy-label child keep delivering pointermove/pointerup/pointercancel to the original
      // target instead of canvas even after canvas.setPointerCapture().
      window.addEventListener('pointermove', event => {
        if (!this.pointers.has(event.pointerId)) return
        this.move(event)
        if (this.drag?.moved) this.pointAt(undefined)
      }, { capture: true, signal })
      this.host.addEventListener('pointermove', event => {
        const caption = label(event.target)
        if (caption && event.pointerType === 'mouse') this.point(event, caption)
      }, options)
      this.host.addEventListener('pointerout', event => {
        if (this.drag || event.pointerType !== 'mouse') return
        const from = label(event.target), to = label(event.relatedTarget)
        if (event.target !== canvas && (!from || from === to)) return
        if (event.relatedTarget === canvas || to) this.point(event, to)
        else this.pointAt(undefined)
      }, options)
      this.host.addEventListener('focusin', event => this.focusCaption(label(event.target) ?? null), options)
      this.host.addEventListener('focusout', () => this.focusCaption(null), options)
      for (const type of ['pointerup', 'pointercancel'] as const) {
        window.addEventListener(type, event => {
          if (!this.pointers.has(event.pointerId) && this.skipped?.pointer !== event.pointerId) return
          this.up(event, type === 'pointerup')
        }, { capture: true, signal })
      }
      canvas.addEventListener('wheel', event => { event.preventDefault(); this.handled = performance.now(); this.wake = 2; this.cancelFollowSearch(); this.selectionManual = true; if (this.chosen < 0) { this.overviewInput = this.handled; this.distance = Math.min(this.farthest, Math.max(6, this.distance * Math.exp(event.deltaY * 0.0012))) } }, { signal, passive: false })
      // The first view is the arrival view for this screen (arrivalPose).
      if (!this.framed) {
        this.framed = true
        const { width, height } = this.host.getBoundingClientRect()
        const bodies = this.options.worlds.map(bodyOf)
        const home = arrivalPose(bodies, width, height)
        const sky = this.options.landscapeSky?.()
        const top = Math.max(this.options.safeTop?.() ?? 0, this.options.topInset?.() ?? 0)
        const frame = this.options.frame?.() ?? [0.5, FRAME_Y, 1 - Math.min(0.3, top / Math.max(1, height))]
        const bounds = { left: 12, right: (sky?.width ?? width) - 12, top: (sky?.top ?? top) + 8, bottom: height - 24 }
        const time = this.clockHold ? this.clock : this.orbitClock
        // The formation repeats every LOBBY_ORBIT_PERIOD: frame the whole lap once at arrival,
        // sampling one set of display paths rather than rebuilding them for each moment.
        const paths = orbitalPaths(bodies, false, 'lobby-display')
        const cycle = Array.from({ length: 24 }, (_, k) => placesAt(paths, time + LOBBY_ORBIT_PERIOD * k / 24))
        const squeeze = sky === undefined && width < height && portraitSqueeze.value > 0
        const pose = chooseLobbyOverviewPose(placesAt(paths, time), home, {
          width, height, frame, bounds, blockers: this.options.overviewBlockers?.() ?? [], landscape: sky !== undefined, squeeze,
        }, cycle)
        this.overviewHome = pose
        this.overviewZoomScale = pose.distance / home.distance
        this.applyPose(pose); this.reach = this.distance
      }
      this.show()
      flushWarmed(gl)
    } finally {
      cancelAnimationFrame(this.prepareFrame); this.prepareFrame = 0
      // Drop any unused prepared contexts (especially on early return or disabled crisp pass).
      if (this.prepared?.galaxy && this.prepared.galaxy.canvas !== this.canvas) {
        if (this.prepared.galaxy.gl) flushWarmed(this.prepared.galaxy.gl)
        this.prepared.galaxy.gl?.getExtension('WEBGL_lose_context')?.loseContext()
      }
      if (this.prepared?.crisp && this.markCrisp?.canvas !== this.prepared.crisp.canvas) {
        if (this.prepared.crisp.gl) flushWarmed(this.prepared.crisp.gl)
        this.prepared.crisp.gl?.getExtension('WEBGL_lose_context')?.loseContext()
      }
      this.prepared = null
    }
  }
  /**
   * Each showing, on a new context or a kept one: the opening or the name's return, the maps,
   * the canvas at the screen's size, the glass, and the first frame.
   */
  private show(): void {
    // The opening: the first showing after the page loads, unless motion is reduced. Any tap,
    // click, wheel or key goes straight to the settled lobby.
    const intro = Math.round(introMode.value)
    // Every load plays the Big Bang in full. Coming back from a world is not a load: only the
    // name fades in again (returningMark).
    if (intro > 0 && !openingPlayed && !this.reduced.matches) { this.opening = { start: null, mode: intro as OpeningMode }; openingPlayed = true }
    else if (openingPlayed && !this.reduced.matches) this.returning = this.present.now
    this.paintMaps(); this.resize()
    this.refreshGlass()
    this.last = -Infinity
    this.present.resume(performance.now())
    this.loop(performance.now(), true)
  }
  refreshGlass() {
    this.wake = 2
    if (!liquidSelected()) { this.glass?.draw(false); return }
    if (!this.gl || this.gl.isContextLost() || this.glass) return
    try { this.glass = createGalaxyGlass?.(this.gl, this.canvas) }
    catch (error) { console.warn('Lobby glass unavailable; keeping CSS.', error) }
  }
  private release(): void {
    this.pointAt(undefined)
    this.acquireAbort?.abort(); this.acquireAbort = undefined
    this.dropPrepared()
    this.glass?.dispose(); this.glass = undefined
    this.twinRenderer?.dispose(); this.twinRenderer = undefined
    this.clearTwinLayout()
    this.markStart = null; this.markRig.pose = null; this.leaving = null
    clearTimeout(this.chromeTimer); this.chromeTimer = undefined
    // An opening cut short here must not leave the lobby's controls held back.
    if (this.opening) { clearOpeningCue(); this.opening = null; this.chrome(null) }
    // A finished or abandoned drop does not outlive the context: the next showing starts clean.
    this.home()
    this.logo?.dispose(); this.logo = null; this.options.onLogo?.(false)
    this.markOverlay?.remove(); this.markOverlay = null
    this.markCrisp?.dispose(); this.markCrisp = null
    cancelAnimationFrame(this.frame); this.worker?.terminate(); this.worker = null; this.queue.length = 0; this.painting = false
    const gl = this.gl
    if (gl && !gl.isContextLost()) {
      for (const texture of [this.array, this.close, this.reliefArray, this.reliefClose, this.target2]) if (texture) gl.deleteTexture(texture)
      if (this.fbo) gl.deleteFramebuffer(this.fbo)
      if (this.vao) gl.deleteVertexArray(this.vao)
      for (const program of [this.program, this.blurProgram]) if (program) gl.deleteProgram(program)
      flushWarmed(gl)
    }
    this.array = this.close = null; this.paintingJob = undefined; this.reliefArray = this.reliefClose = null; this.reliefLayers = []; this.reliefCloseKey = undefined; this.reliefCloseIndex = -1; this.reliefFrame = NO_RELIEF; this.fbo = null; this.target2 = null; this.target2Size = ''; this.program = null; this.blurProgram = null; this.vao = null
    gl?.getExtension('WEBGL_lose_context')?.loseContext(); this.gl = null; this.canvas.remove(); this.pointers.clear(); this.drag = null
  }
  /** Each world's small map, painted off the main thread, one after another. */
  private paintMaps(): void {
    for (const world of this.options.worlds.slice(0, MAX)) if (!world.forming) this.request(world, SMALL)
  }
  /** Ask for a map. `first` jumps the queue: the world being flown to. */
  /** Whether relief heights are wanted now: only while the lobby's tier marches any world. */
  private reliefWanted(): boolean { return (this.options.quality?.()?.relief.worlds ?? 0) > 0 }
  private request(world: GalaxyWorld, size: readonly [number, number], first = false): void {
    const key = this.mapKey(world, size), relief = this.reliefWanted()
    const have = this.maps.get(key)
    // A map already painted stays; it is painted again only to add relief it lacks (once: a reply without usable
    // relief is not asked for again), keeping the old one meanwhile.
    if (have && (have.relief || !relief || this.reliefRefused.has(key))) return
    // The job being painted now covers this request, unless it was asked without relief that is now wanted:
    // then one relief job waits in the queue behind it, and the find below keeps it single.
    const painting = this.paintingJob
    if (painting && painting.key === key && (painting.relief || !relief)) return
    const queued = this.queue.find(job => job.key === key)
    if (queued) { if (relief) queued.relief = true; return }
    const job = { kind: 'planetMap' as const, key, worldId: world.id, id: world.recipe ?? world.id, seed: world.seed, width: size[0], height: size[1], overrides: world.overrides, relief }
    if (first) this.queue.unshift(job); else this.queue.push(job)
    this.next()
  }
  private next(): void {
    if (this.painting || typeof Worker !== 'function') return
    const job = this.queue.shift()
    if (!job) { this.worker?.terminate(); this.worker = null; return }
    try {
      if (!this.worker) {
        const worker = this.worker = new Worker(new URL('../../world/terrain/terrainWorker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = event => {
          if (this.worker !== worker) return
          const { key, data, width, height, site, relief } = event.data
          // Relief is kept only in the agreed shape: half the colour map's size, one byte a texel.
          const ok = relief && relief.data instanceof Uint8Array && relief.width === width >> 1 && relief.height === height >> 1 && relief.data.length === relief.width * relief.height
          // A repaint that only adds relief keeps the map's first painted time, so its site glow does not fade in again.
          const before = this.maps.get(key)
          const job = this.paintingJob
          if (job && job.key === key && job.relief && !ok) this.reliefRefused.add(key)
          this.paintingJob = undefined
          const matched = this.options.worlds.find(world => !world.forming && this.mapKey(world, [width, height]) === key)
          if (matched) {
            this.maps.set(key, { data, width, height, site, paintedAt: before?.paintedAt ?? performance.now(), relief: ok ? relief : before?.relief })
            // Evict superseded seed/variant maps of the same world and size once the replacement arrives
            // so rolling seeds or switching rooms never accumulates unbounded map/relief buffers.
            if (!this.savedTarget) {
              const prefix = `${matched.id}:`, suffix = `:${width}`
              for (const oldKey of this.maps.keys()) {
                if (oldKey !== key && oldKey.startsWith(prefix) && oldKey.endsWith(suffix)) {
                  this.maps.delete(oldKey)
                  this.reliefRefused.delete(oldKey)
                }
              }
            }
          }
          this.painting = false; this.wake = 2; this.next()
        }
        worker.onerror = () => { if (this.worker !== worker) return; worker.terminate(); this.worker = null; this.painting = false; this.paintingJob = undefined; this.queue.length = 0 }
      }
      this.painting = true; this.paintingJob = { key: job.key, relief: !!job.relief }; this.worker.postMessage(job)
    } catch { this.worker = null; this.painting = false; this.paintingJob = undefined }
  }
  /** Upload what has been painted: small maps into their layers, the chosen world's close map. */
  /**
   * Hand painted maps to the GPU: the chosen world's close map first, then at most one small
   * map per frame, so a context that has just been made (leaving a world) does not upload
   * every map in one frame. True when anything was uploaded.
   */
  private upload(gl: WebGL2RenderingContext): boolean {
    const worlds = this.options.worlds
    let changed = false
    const world = this.chosen >= 0 ? worlds[this.chosen] : undefined
    const key = world && !world.forming ? this.mapKey(world, CLOSE) : undefined, map = key ? this.maps.get(key) : undefined
    if (map && key !== this.closeKey) {
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.close)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, map.width, map.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(map.data.buffer, map.data.byteOffset, map.data.byteLength))
      this.closeKey = key; changed = true
      // Keep the CPU copies of close maps few: the newest two.
      const closes = [...this.maps.keys()].filter(k => k.endsWith(`:${CLOSE[0]}`) && k !== key)
      if (!this.savedTarget) for (const old of closes.slice(0, Math.max(0, closes.length - 1))) this.maps.delete(old)
    }
    this.closeIndex = map && key === this.closeKey ? this.chosen : -1
    if (changed) return true
    for (const [i, world] of worlds.slice(0, MAX).entries()) {
      const key = this.mapKey(world, SMALL), map = this.maps.get(key)
      if (!map || this.layers[i] === key || map.width !== SMALL[0] || map.height !== SMALL[1]) continue
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.array)
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, SMALL[0], SMALL[1], 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(map.data.buffer, map.data.byteOffset, map.data.byteLength))
      this.layers[i] = key
      // Another may be waiting: keep frames coming until all are up.
      this.wake = Math.max(this.wake, 2)
      return true
    }
    return this.uploadRelief(gl)
  }
  /**
   * Relief heights for worlds whose colour map is already up: the chosen world's close one first, then at most
   * one small layer a frame. Each upload carries its own mip chain (planetRelief.ts reliefMips), so the array's
   * other layers are never regenerated. Nothing is made or uploaded while the quality tier has relief off.
   */
  private uploadRelief(gl: WebGL2RenderingContext): boolean {
    const tier = this.options.quality?.()?.relief
    if (!tier || tier.worlds <= 0) return false
    const half = [SMALL[0] >> 1, SMALL[1] >> 1] as const, closeHalf = [CLOSE[0] >> 1, CLOSE[1] >> 1] as const
    // Find the one upload due, without touching GL state: most frames there is none.
    const world = this.chosen >= 0 ? this.options.worlds[this.chosen] : undefined
    const closeKey = world && !world.forming ? this.mapKey(world, CLOSE) : undefined
    const closeMap = closeKey ? this.maps.get(closeKey) : undefined
    let due: { relief: PlanetRelief; layer: number; key: string } | undefined
    if (closeKey && closeMap?.relief && closeKey !== this.reliefCloseKey && closeMap.relief.width === closeHalf[0] && closeMap.relief.height === closeHalf[1]) {
      due = { relief: closeMap.relief, layer: -1, key: closeKey }
    } else {
      // Relief switched on after maps were painted without it: ask for each (request keeps it to one job).
      if (world && closeMap && !closeMap.relief) this.request(world, CLOSE, true)
      for (const [i, key] of this.layers.entries()) {
        if (!key || this.reliefLayers[i] === key) continue
        const relief = this.maps.get(key)?.relief, w = this.options.worlds[i]
        if (!relief) { if (w && !w.forming) this.request(w, SMALL); continue }
        if (relief.width !== half[0] || relief.height !== half[1]) continue
        due = { relief, layer: i, key }; break
      }
    }
    if (!due) return false
    const setParams = (target: number) => {
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    }
    if (!this.reliefArray) {
      gl.activeTexture(gl.TEXTURE3); this.reliefArray = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.reliefArray)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, mipCount(half[0], half[1]), gl.R8, half[0], half[1], MAX); setParams(gl.TEXTURE_2D_ARRAY)
      gl.activeTexture(gl.TEXTURE4); this.reliefClose = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.reliefClose)
      gl.texStorage2D(gl.TEXTURE_2D, mipCount(closeHalf[0], closeHalf[1]), gl.R8, closeHalf[0], closeHalf[1]); setParams(gl.TEXTURE_2D)
    }
    // Narrow mip levels (1 to 3 bytes a row) need byte alignment; the previous setting is put back after.
    const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT) as number
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    try {
      const mips = reliefMips(due.relief.data, due.relief.width, due.relief.height)
      if (due.layer < 0) {
        gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.reliefClose)
        for (const [level, mip] of mips.entries()) gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, mip.width, mip.height, gl.RED, gl.UNSIGNED_BYTE, mip.data)
        this.reliefCloseKey = due.key
      } else {
        gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.reliefArray)
        for (const [level, mip] of mips.entries()) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, due.layer, mip.width, mip.height, 1, gl.RED, gl.UNSIGNED_BYTE, mip.data)
        this.reliefLayers[due.layer] = due.key
      }
    } finally { gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment) }
    this.wake = Math.max(this.wake, 2)
    return true
  }
  /** Sizes the canvas to the host; true when its size changed (which clears it). */
  private resize(): boolean {
    if (!this.gl) return false
    // Reuse ResizeObserver dimensions so ladder/policy resizes inside loop() never force layout.
    if (this.hostWidth <= 1 || this.hostHeight <= 1) {
      const width = this.host.clientWidth, height = this.host.clientHeight
      if (width <= 0 || height <= 0) return false
      this.hostWidth = width; this.hostHeight = height
    }
    // Graphics level, thermal cap, and ladder scale: whole steps, applied with the redraw so no blank frame shows.
    const policy = this.options.quality?.()
    const cap = policy?.ratioCap ?? 1.5
    const scale = Math.min(devicePixelRatio || 1, cap) * qualityScale()
    this.shownScale = qualityScale(); this.shownRatioCap = cap; this.wake = 2
    const width = Math.max(1, Math.round(this.hostWidth * scale)), height = Math.max(1, Math.round(this.hostHeight * scale))
    // Setting even the same size clears the canvas: only when it changes.
    const changed = width !== this.canvas.width || height !== this.canvas.height
    if (changed) { this.canvas.width = width; this.canvas.height = height }
    // The blur's target is made 1 by 1 with the context (a restore too): sized here.
    const sized = `${width}x${height}`
    if (this.target2 && this.target2Size !== sized) {
      this.target2Size = sized
      const gl = this.gl; gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.target2); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.canvas.width, this.canvas.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    }
    return changed
  }
  private target2Size = ''
  /** The host's CSS size as of the last resize (resize), for the frame loop. */
  private hostWidth = 1
  private hostHeight = 1
  private shownRatioCap = 1.5
  /** How each world looks from space besides its map, by recipe, seed and snapshot. */
  private readonly looks = new Map<string, LobbyLook>()
  private lookOf(world: GalaxyWorld): LobbyLook {
    const key = this.mapKey(world, SMALL)
    let look = this.looks.get(key)
    if (!look) {
      // A world still forming has no recipe yet: molten, airless and cloudless.
      look = world.forming ? { land: world.land, sea: world.sea, landShare: 1, air: [1, 0.5, 0.2], airDepth: 0.3, cloud: 0, cloudTint: [1, 1, 1], gloss: 0, night: 0 } : lobbyLook(world.recipe ?? world.id.split('~')[0], world.overrides)
      this.looks.set(key, look)
    }
    return look
  }
  /** Where the worlds are now: see orbitLayout. */
  private places(): OrbitPlace[] {
    const bodies = this.options.worlds.map(bodyOf)
    const study = this.lobbyMotionStudy
    const clock = this.orbitClock
    let phase: LobbyStudyPhase | undefined
    if (study) {
      const elapsed = study.orbitAt === undefined ? 0 : Math.max(0, clock - study.orbitAt)
      study.orbitAt = clock
      if (this.clockHold) study.orbit.clear()
      else if (hasMotionStudy() || study.orbit.active) {
        const physical = bodies.some(body => body.id && getMotionStudy(body.id, 'orbit')?.mode === 'world-clock')
          ? this.studyOrbitClock(study) : undefined
        const weight = this.motionStudyWeight()
        phase = (id, baseline, rate) => {
          const path = physical?.paths.get(id)
          const target = physical && path?.phaseAt
            ? path.phaseAt(path.parent === undefined ? physical.primaryTime : this.clock) : baseline
          return study.orbit.sample(id, getMotionStudy(id, 'orbit'), baseline, target % (2 * Math.PI), rate, elapsed, weight)
        }
      }
    }
    return this.orbitMotion.sample(bodies, clock, this.present.now, this.clockHold, true, phase)
  }
  /** The farthest the view may pull back: far enough to see the whole system with room round it. */
  private get farthest(): number { return Math.max(26, fitDistance(this.options.worlds.map(bodyOf)) * 1.5) }
  private camera(places: OrbitPlace[]) {
    // Ease toward the chosen world; arriving is the camera settling close above it.
    const goal: Vec = this.chosen >= 0 ? places[this.chosen].position : [0, 0, 0]
    // The return home (stepReturn) carries the centre and the reach on its own clock. Eased here
    // as well, they ran ahead of it: the first frame after the climb out of a world pulled the
    // view from the world's air to four times as far in one step (issue 89).
    const carried = this.returnTo !== null
    const wantDistance = this.chosen >= 0 ? places[this.chosen].radius * (this.diving ? 1.03 : 3.1) : this.distance
    const dt = Math.min(0.25, Math.max(0, this.step))
    if (carried || this.flight || this.reduced.matches) {
      if (!carried && !this.flight && this.reduced.matches) {
        this.target = [goal[0], goal[1], goal[2]]
        this.reach = wantDistance
      }
      this.targetSpring = [c2Rest(this.target[0]), c2Rest(this.target[1]), c2Rest(this.target[2])]
      this.reachLogSpring = c2Rest(Math.log(Math.max(1e-3, this.reach)))
    } else {
      const targetOmega = this.chosen >= 0 ? 5.2 : 6.0
      const ts = this.targetSpring ?? (this.targetSpring = [c2Rest(this.target[0]), c2Rest(this.target[1]), c2Rest(this.target[2])])
      for (let i = 0; i < 3; i++) {
        if (Math.abs(ts[i].value - this.target[i]) > 1e-4) ts[i] = c2Rest(this.target[i])
        ts[i] = c2SpringStep(ts[i], goal[i], targetOmega, dt)
        if (c2Settled(ts[i], goal[i], 1e-4, 4e-4)) ts[i] = c2Rest(goal[i])
      }
      this.target = [ts[0].value, ts[1].value, ts[2].value]
      const reachOmega = this.diving ? 5.4 : this.chosen >= 0 ? 5.0 : 8.5
      const curLog = Math.log(Math.max(1e-3, this.reach))
      const wantLog = Math.log(Math.max(1e-3, wantDistance))
      let rs = this.reachLogSpring ?? c2Rest(curLog)
      if (Math.abs(rs.value - curLog) > 1e-4) rs = c2Rest(curLog)
      rs = c2SpringStep(rs, wantLog, reachOmega, dt)
      if (c2Settled(rs, wantLog, 3e-4, 1e-3)) rs = c2Rest(wantLog)
      this.reachLogSpring = rs
      this.reach = Math.exp(rs.value)
    }
    const latitude = this.face(places)
    if (this.flight) {
      // The drop, by the clock: across to the world in the first four fifths, round to its
      // lit side on the way, and in toward its air on a C2 smootherstep. The dive's light
      // rises over the last third.
      const f = this.flight, now = this.present.now, raw = Math.max(0, Math.min(1, (now - f.start) / f.duration)), t = f.reverse ? 1 - raw : raw
      const travel = smootherstep(t / 0.80), close = smootherstep(t)
      this.target = [mix(f.from[0], goal[0], travel), mix(f.from[1], goal[1], travel), mix(f.from[2], goal[2], travel)]
      this.reach = Math.exp(mix(Math.log(f.reach), Math.log(wantDistance), close))
      this.yaw = f.yaw + turn(f.yaw, this.facing) * travel; this.pitch = mix(f.pitch, latitude, travel)
      this.dive = smootherstep((t - 0.66) / 0.34)
      // Smear in proportion to how fast the view is closing: the change in log distance per second.
      const seconds = Math.max(0.001, (now - f.at) / 1000)
      this.blur = mix(this.blur, Math.min(0.16, Math.abs(Math.log(f.last / this.reach)) / seconds * 0.05), 0.5)
      f.last = this.reach; f.at = now
      if (raw >= 1) this.flightDone = true
    }
    // Close enough that a held-still view can stop drawing; it snaps the last step so the
    // frame left on screen is where the camera was going.
    const tdx = this.target[0] - goal[0], tdy = this.target[1] - goal[1], tdz = this.target[2] - goal[2]
    const settleTol = 0.01 * wantDistance
    this.settled = Math.abs(this.reach - wantDistance) < settleTol && tdx * tdx + tdy * tdy + tdz * tdz < settleTol * settleTol
    if (this.settled && this.holding) {
      this.target = goal; this.reach = wantDistance
      this.targetSpring = [c2Rest(goal[0]), c2Rest(goal[1]), c2Rest(goal[2])]
      this.reachLogSpring = c2Rest(Math.log(Math.max(1e-3, wantDistance)))
    }
    if (!this.flight) {
      this.dive = Math.max(0, this.dive - 1.5 * this.step)
      if (this.dive <= 0 && this.chosen < 0) this.diveLook = null
    }
    const cp = Math.cos(this.pitch), eye: Vec = [this.target[0] + Math.sin(this.yaw) * cp * this.reach, this.target[1] + Math.sin(this.pitch) * this.reach, this.target[2] + Math.cos(this.yaw) * cp * this.reach]
    const forward = unit(sub(this.target, eye)), right = unit(cross(forward, [0, 1, 0])), up = cross(right, forward)
    return { eye, forward, right, up, // The short side of the screen always spans the same slice of space, so the system fills
    // a phone held upright as well as it fills a wide monitor.
    tan: VIEW_TAN }
  }
  private reach = 13
  private targetSpring?: [C2State, C2State, C2State]
  private reachLogSpring?: C2State
  private faceYawSpring?: C2State
  private facePitchSpring?: C2State
  private framingSpring?: [C2State, C2State, C2State]
  private compressionSpring?: C2State
  private detailsPanSpring?: C2State
  private lensSpring?: C2State
  private liftSpring?: C2State
  private framingMoving = false
  /** Seconds since the last drawn frame, for the eases. */
  private step = 1 / 30
  /** Where the camera settles round a chosen world: an angle, a quarter turn off the sun. */
  private facing = 0
  private facingSettled = true
  /** The side of the sun the camera took round the chosen world, kept until another is chosen. */
  private facingSide: 1 | -1 = 1
  /** Current local solar hour [0, 24) on `id`'s island from its live orbital position and spin. */
  solarHour(id: string): number | null {
    const recipe = id.split('~')[0]
    let index = this.options.worlds.findIndex(world => world.id === id)
    if (index < 0) index = this.options.worlds.findIndex(world => world.id === recipe || world.recipe === recipe)
    if (index < 0 || index >= MAX) return null
    return this.worldHour(this.options.worlds[index], dayNow())
  }
  private worldHour(world: GalaxyWorld, time: number): number {
    const recipe = world.recipe ?? world.id.split('~')[0]
    if (this.roomPlanet === world.id && currentPlanet().id === recipe) return currentHour(time)
    const saved = world.overrides
    if (saved && ('sun.dayLength' in saved || 'sun.dayEpoch' in saved || 'sun.timeOfDay' in saved)) {
      const seconds = effectiveDayLength(Number(saved['sun.dayLength'] ?? -1), recipe)
      return hourAt(Number(saved['sun.timeOfDay'] ?? sunTimeOfDay.def.default), Number(saved['sun.dayEpoch'] ?? 0), seconds, time)
    }
    return utcSolarHour(recipe, time)
  }
  /** Each world's slow turn on its axis. Nothing else turns a world. */
  private departure = { longitude: 0, latitude: 0 }
  private roomPlanet: string | undefined
  private readonly lobbySpin = {
    angles: new MotionStudyAngles(), hours: new Map<string, number>(), at: undefined as number | undefined, roster: '',
  }
  private readonly lobbyMotionStudy = import.meta.env.DEV ? {
    orbit: new MotionStudyAngles(), orbitAt: undefined as number | undefined,
    sky: undefined as { key: string; paths: OrbitPath[]; byId: Map<string, OrbitPath> } | undefined,
  } : undefined

  private motionStudyWeight(): number {
    const flight = this.flight
    if (flight) {
      const progress = (this.present.now - flight.start) / flight.duration
      return flight.reverse ? smootherstep((progress - 0.78) / 0.22) : 1 - smootherstep(progress / 0.75)
    }
    if (this.chosen < 0) return 1
    return this.diving ? 0 : 1 - smootherstep(this.arriving / 1.2)
  }

  private studyOrbitClock(study: NonNullable<Galaxy['lobbyMotionStudy']>) {
    const bodies = this.surfaceBodies(false)
    const key = JSON.stringify([bodies.map(({ id, size, heat, parent }) => [id, size, heat, parent]),
      lobbyResonantOrbits.value, orbitOuterTightness.value, orbitInnerRadius.value, orbitMinGap.value, orbitGapTaper.value])
    let sky = study.sky
    if (sky?.key !== key) {
      const paths = orbitalPaths(bodies)
      const byId = new Map<string, OrbitPath>()
      for (const [i, body] of bodies.entries()) {
        if (body.id && paths[i]) byId.set(body.id, paths[i])
      }
      sky = study.sky = { key, paths, byId }
    }
    // The shared sky paths run on UTC. A selected room's sky views the same paths at its own
    // seasonal phase (the equinox by default). The lunar month keeps running either way.
    const landed = this.roomPlanet ? sky.byId.get(this.roomPlanet) : undefined
    const primaryTime = landed && this.roomPlanet?.split('~')[0] === currentPlanet().id
      ? seasonOrbitTime(this.clock, sunPath(sky.paths, landed)) : this.clock
    return { paths: sky.byId, primaryTime }
  }

  private stepLobbySpin(): void {
    const spin = this.lobbySpin
    const elapsed = spin.at === undefined ? 0 : Math.max(0, this.spinClock - spin.at)
    spin.at = this.spinClock
    spin.hours.clear()
    if (this.clockHold) { spin.angles.clear(); return }
    const worlds = this.options.worlds
    const roster = worlds.map(world => world.id).join('|')
    if (roster !== spin.roster) {
      const ids = new Set(worlds.map(world => world.id))
      spin.angles.retain(ids)
      this.lobbyMotionStudy?.orbit.retain(ids)
      spin.roster = roster
    }
    const weight = this.motionStudyWeight(), radiansPerHour = Math.PI / 12
    for (const world of worlds) {
      const recipe = world.recipe ?? world.id.split('~')[0]
      const period = lobbyWhimsySpinPeriod(recipe)
      const setting = lobbySpinSetting(recipe, getMotionStudy(world.id, 'spin'))
      const baseline = this.worldHour(world, this.spinClock) * radiansPerHour
      const expected = setting?.mode === 'world-clock' ? this.worldHour(world, this.clock) * radiansPerHour : baseline
      const rate = period === undefined ? PLANET_SPIN_RATE : 2 * Math.PI / period
      const angle = spin.angles.sample(world.id, setting, baseline, expected, rate, elapsed, weight)
      spin.hours.set(world.id, angle / radiansPerHour)
    }
  }

  private spin(i: number, position: readonly [number, number, number]): number {
    const world = this.options.worlds[i]
    const hour = this.lobbySpin.hours.get(world.id) ?? this.worldHour(world, this.spinClock)
    return spinForSolarHour(position, hour)
  }
  /**
   * Flying to a world, only the camera moves: the world keeps its own slow turn and is never
   * turned to meet the view. The camera swings round the world as it falls, a curving,
   * deorbiting approach, toward the side its island is on (the map's longitude 0, latitude 0,
   * where the game spawns), kept within the lit side: see approach.
   */
  private face(places: OrbitPlace[]): number {
    this.facingSettled = true
    if (this.chosen < 0 || this.options.worlds[this.chosen].forming) return this.pitch
    // The island turns slowly with its world and the world moves along its orbit: follow both.
    const at = places[this.chosen].position
    const spin = this.spin(this.chosen, at)
    if (this.flight) {
      const observer = this.flight.reverse ? this.departure : surfaceObserver
      const angle = observer.longitude - spin
      const flat = Math.cos(observer.latitude)
      const x = flat * Math.sin(angle), y = Math.sin(observer.latitude), z = flat * Math.cos(angle)
      this.facing = Math.atan2(x, Math.cos(TILT) * z - Math.sin(TILT) * y)
      return Math.asin(Math.max(-1, Math.min(1, Math.cos(TILT) * y + Math.sin(TILT) * z)))
    }
    const { facing, latitude } = approach(Math.atan2(-at[0], -at[2]), spin, this.yaw, this.facingSide)
    this.facing = facing
    if (!this.drag) {
      if (this.reduced.matches) {
        this.yaw = this.facing; this.pitch = latitude
        this.faceYawSpring = c2Rest(this.yaw); this.facePitchSpring = c2Rest(this.pitch)
        this.facingSettled = true
      } else {
        const dt = Math.min(0.25, Math.max(0, this.step))
        const targetYaw = this.yaw + turn(this.yaw, this.facing)
        let ys = this.faceYawSpring ?? c2Rest(this.yaw)
        let ps = this.facePitchSpring ?? c2Rest(this.pitch)
        if (Math.abs(ys.value - this.yaw) > 1e-4) ys = c2Rest(this.yaw)
        if (Math.abs(ps.value - this.pitch) > 1e-4) ps = c2Rest(this.pitch)
        ys = c2SpringStep(ys, targetYaw, 5.0, dt)
        ps = c2SpringStep(ps, latitude, 5.0, dt)
        this.yaw = ys.value; this.pitch = ps.value
        this.faceYawSpring = ys; this.facePitchSpring = ps
        this.facingSettled = c2Settled(ys, targetYaw, 0.003, 0.01) && c2Settled(ps, latitude, 0.003, 0.01)
      }
    } else {
      this.faceYawSpring = c2Rest(this.yaw); this.facePitchSpring = c2Rest(this.pitch)
    }
    return latitude
  }
  private readingController = false
  /** One animation frame; `force` draws it even inside the frame budget (a resize, see the constructor). */
  private loop = (now: number, force = false, snapBannerFit = false): void => {
    this.syncPresence()
    if (!this.active || document.hidden) return
    this.frame = requestAnimationFrame(this.loop)
    const policy = this.options.quality?.()
    if (policy) setQualityFloor(policy.ladderFloor)
    const stillNow = Boolean(this.options.still?.()) || Boolean(policy?.still) || this.reduced.matches || this.backdrop < 1
    // Skip frame-pacing ladder samples while the lobby is held still and resting so background
    // load or idle rAF jitter never drops render scale or triggers spurious resize redraws.
    if (!stillNow || this.drag !== null || !this.swingResting) qualityFrame(now)
    // The return home (returnHome, frameName) swings the whole view in 1.6 s: at thirty frames a
    // second on a 120 Hz screen the worlds crossed it in steps of up to 170 px (issue 89).
    const busy = this.opening !== null || !!this.flight || this.returnTo !== null || this.framingMoving || !this.settled || this.drag !== null || this.pointers.size > 0 || !this.swingResting || this.motionEasing || (this.chosen >= 0 && !this.arrived)
    if (!force && !frameDue(now - this.last, busy, policy?.idleMs ?? 33, frameCapMs())) return
    // Eases and springs step by the presentation clock too: a late frame is one ordinary step.
    const elapsed = this.present.advance(performance.now()) / 1000
    this.last = now; this.step = elapsed
    this.readingController = true
    try { this.controller(elapsed) } finally { this.readingController = false }
    const gl = this.gl, u = this.uniforms
    if (!gl || gl.isContextLost()) return
    if (this.shownScale !== qualityScale() || this.shownRatioCap !== (policy?.ratioCap ?? 1.5)) this.resize()
    // Behind an open panel the galaxy is a backdrop: dimmed, and held still once it has dimmed.
    this.dim = Math.abs(this.dim - this.backdrop) < 0.01 ? this.backdrop : mix(this.dim, this.backdrop, perFrame(0.18, elapsed))
    // The worlds fade with the sky, a touch faster, so they are gone before the panel's contents arrive.
    this.worldsShown = Math.abs(this.worldsShown - this.worlds) < 0.01 ? this.worlds : mix(this.worldsShown, this.worlds, perFrame(0.24, elapsed))
    const still = Boolean(this.options.still?.()) || Boolean(policy?.still) || this.reduced.matches || this.backdrop < 1
    // The live system follows room UTC. Captures may hold a particular orbital alignment.
    if (!this.clockHold) this.clock = dayNow()
    if (still !== this.holding) this.wake = 2
    // Reading a planet: the orbits and the drift ease to rest and back (motionGoal). A capture's held
    // clock places the worlds itself; otherwise the orbits run on their own clock at the eased share.
    const motion = motionGoal(this.pointed, this.pinned, this.drag !== null, this.chosen, this.selectedBiome !== undefined)
    this.motionScale = this.reduced.matches ? motion : stepMotionScale(this.motionScale, motion, elapsed)
    this.motionEasing = this.motionScale !== motion
    if (this.clockHold) {
      this.orbitClock = this.spinClock = this.clock
    } else if (!still) {
      const step = Math.max(0, Math.min(0.25, elapsed))
      this.spinClock += step
      this.orbitClock += step * this.motionScale
    }
    const time = this.orbitClock; this.holding = still
    this.stepLobbySpin()
    // The view keeps a little of the last drag's swing, and drifts very slowly when left alone.
    // Not during the opening: it lands on the fresh-load pose (freshPose), the pose a return
    // from a world eases to, and the drift and the resting tilt take over only once it has.
    this.swing(elapsed, !this.drag && this.chosen < 0 && !still && !this.clockHold && this.opening === null)
    // Use the same central anchor on both sides of the loading veil.
    const behindVeil = veiled()
    const baseFrameY = lobbyFrameY(this.hostWidth, this.hostHeight)
    const topInset = this.options.topInset?.() ?? 0
    const inset = Math.min(0.3, Math.max(0, topInset) / Math.max(1, this.hostHeight))
    const usableTop = Math.max(this.options.safeTop?.() ?? 0, topInset)
    // The short landscape layout (Shell, SHORT_LANDSCAPE) supplies its own frame.
    const frame = this.options.frame?.() ?? [0.5, baseFrameY, 1 - inset]
    const places = this.places(), worlds = this.options.worlds
    const liveView = this.camera(places)
    const bannerTop = this.options.bannerTop?.()
    const landscapeSky = this.options.landscapeSky?.()
    const compactLandscape = landscapeSky !== undefined
    const landscapeOverview = compactLandscape && !behindVeil && !this.opening && !this.editing &&
      this.chosen < 0 && !this.flight && !this.diving
    const lensGoal = landscapeOverview ? 1 : 0
    const frameOmega = c2Omega(cameraEaseTime.value)
    const frameDt = Math.min(0.25, Math.max(0, elapsed))
    // The lens change belongs to opening/closing the overview, not to orbit speed.
    let lensMoves = false
    if (snapBannerFit || this.reduced.matches || behindVeil) {
      this.landscapeLens = lensGoal
      this.lensSpring = c2Rest(lensGoal)
    } else {
      let ls = this.lensSpring ?? c2Rest(this.landscapeLens)
      if (Math.abs(ls.value - this.landscapeLens) > 1e-4) ls = c2Rest(this.landscapeLens)
      if (c2Settled(ls, lensGoal, 0.0005, 0.002)) {
        this.landscapeLens = lensGoal
        this.lensSpring = c2Rest(lensGoal)
      } else {
        ls = c2SpringStep(ls, lensGoal, frameOmega, frameDt)
        this.landscapeLens = Math.max(0, Math.min(1, ls.value))
        this.lensSpring = ls
        lensMoves = true
      }
    }
    const view = this.landscapeLens > 0
      ? shortLandscapeOrbitView({ yaw: this.yaw, pitch: this.pitch, reach: this.reach, target: this.target }, this.landscapeLens)
      : liveView
    const fitBottom = compactLandscape ? this.hostHeight - 16 : bannerTop
    const fitOverview = !behindVeil && !this.opening && !this.editing && this.chosen < 0 && !this.flight && !this.diving
    const fitBanner = fitOverview && fitBottom !== undefined && (compactLandscape || this.hostWidth <= 650 && this.hostHeight > this.hostWidth)
    // The rail hides the notice. Keep its sky reservation through both states.
    const fitTop = landscapeSky?.top ?? usableTop
    // On desktop and portrait cards, the name's real ink above the Sun at the settled selection pose
    // (#747, #779) prevents top-edge clipping as the solar system slides up for the banner.
    this.seatLiftGoal = fitOverview && !compactLandscape && !fitBanner && bannerTop !== undefined
      ? this.seatMarkLift(frame[2], fitTop, bannerTop) : 0
    const cardMark = fitOverview && !compactLandscape && this.selectedBiome !== undefined && this.selectionPose
      ? this.selectedMarkAbove(frame[2])?.(this.selectionPose.pitch) : undefined
    const fitAt = (detailsTop: number | undefined, at: ReturnType<typeof poseView> = view) => {
      const bottom = compactLandscape ? fitBottom : detailsTop
      const portrait = fitBanner && bottom !== undefined
        ? this.frameForBanner(frame, places, at, fitTop, bottom, cardMark, compactLandscape ? undefined : this.seatedExtent()) : undefined
      const fitted: Readonly<Vec> = behindVeil ? [0.5, baseFrameY, 1] : this.editing
        ? (this.hostWidth <= 700 ? [0.5, 0.75, 0.55] : [0.28, 0.45, 0.8]) : (portrait?.frame ?? frame)
      const compression = portrait?.compression ?? 1
      const details = fitOverview && detailsTop !== undefined
        ? this.detailsPan(fitted, places, at, detailsTop, fitTop, compression, compactLandscape, cardMark) : undefined
      return { fitted, compression, details }
    }
    const fitPortraitCard = fitBanner && !compactLandscape && this.selectedBiome !== undefined
    const heldFit = this.portraitBannerFit
    const reuseFit = heldFit && fitPortraitCard && !snapBannerFit && bannerTop !== undefined
    let appliedTop = reuseFit ? heldFit.targetTop : bannerTop
    let fit = fitAt(appliedTop)
    // Keep the first open target through directory loading and recipe switches. Re-evaluate
    // clearance with the current pose and the real panel edge before drawing it again.
    if (reuseFit && fit.details) {
      const safeTop = portraitBannerFitTop(heldFit.targetTop, fit.details.bottom, bannerTop)
      if (safeTop !== appliedTop) {
        appliedTop = safeTop
        fit = fitAt(appliedTop)
      }
    }
    const { fitted: fittedFrame, compression: compressionGoal, details } = fit
    // A new automatic portrait selection: the card is placed from the scene the view will land on, in
    // the first frame that can fit it (the card's fitting top measured), not from the overview framing
    // still drawn at the tap. The same fit, details pan and name reserve as the frame's own goal, at the
    // selected pose; reported once, so the card does not step up when the ease lands (#747).
    if (this.sceneBottomPending) {
      // Eligible: desktop or portrait bottom card layout, whether or not the card's top is measured yet.
      // Ready: measured, so the frame's own fit can be evaluated at the selected landing pose once (#747, #779).
      const eligible = fitOverview && !compactLandscape
      const pose = this.selectionPose
      this.settlePendingSceneBottom(eligible, pose && appliedTop !== undefined ? () => {
        const landing = fitAt(appliedTop, poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN))
        const pan = landing.details?.pan ?? 0
        return { framing: pan > 0 ? [landing.fitted[0], landing.fitted[1] + pan / this.hostHeight, landing.fitted[2]] : landing.fitted, compression: landing.compression }
      } : undefined)
    }
    const extraPan = details?.pan ?? 0
    // Full-width centered lobby sheets (Welcome, Updates, Keep Mira) center the lifted MIRA
    // wordmark horizontally even in short landscape where the idle sky shifts left for the rail (#779).
    const frameX = this.markLift > 0 ? 0.5 : fittedFrame[0]
    const frameGoal: Readonly<Vec> = extraPan > 0
      ? [frameX, fittedFrame[1] + extraPan / this.hostHeight, fittedFrame[2]]
      : [frameX, fittedFrame[1], fittedFrame[2]]
    const detailsPanGoal = fitOverview && bannerTop !== undefined
      ? extraPan + (compactLandscape ? 0 : Math.max(0, (fittedFrame[1] - frame[1]) * this.hostHeight)) : 0
    const snapFraming = snapBannerFit || behindVeil || this.reduced.matches
    let framingMoves = false
    if (snapFraming) {
      this.framing = [frameGoal[0], frameGoal[1], frameGoal[2]]
      this.orbitCompression = compressionGoal
      this.detailsPanShown = detailsPanGoal
      this.framingSpring = [c2Rest(frameGoal[0]), c2Rest(frameGoal[1]), c2Rest(frameGoal[2])]
      this.compressionSpring = c2Rest(compressionGoal)
      this.detailsPanSpring = c2Rest(detailsPanGoal)
      this.seatLiftShown = this.seatLiftGoal
      this.seatLiftSpring = c2Rest(this.seatLiftGoal)
    } else {
      const fs = this.framingSpring ?? (this.framingSpring = [c2Rest(this.framing[0]), c2Rest(this.framing[1]), c2Rest(this.framing[2])])
      for (let i = 0; i < 3; i++) {
        if (Math.abs(fs[i].value - this.framing[i]) > 1e-4) fs[i] = c2Rest(this.framing[i])
        if (c2Settled(fs[i], frameGoal[i], 0.0004, 0.002)) fs[i] = c2Rest(frameGoal[i])
        else { fs[i] = c2SpringStep(fs[i], frameGoal[i], frameOmega, frameDt); framingMoves = true }
      }
      this.framing = [fs[0].value, fs[1].value, fs[2].value]
      let cs = this.compressionSpring ?? c2Rest(this.orbitCompression)
      if (Math.abs(cs.value - this.orbitCompression) > 1e-4) cs = c2Rest(this.orbitCompression)
      if (c2Settled(cs, compressionGoal, 0.0004, 0.002)) cs = c2Rest(compressionGoal)
      else { cs = c2SpringStep(cs, compressionGoal, frameOmega, frameDt); framingMoves = true }
      this.compressionSpring = cs
      this.orbitCompression = cs.value
      let ds = this.detailsPanSpring ?? c2Rest(this.detailsPanShown)
      if (Math.abs(ds.value - this.detailsPanShown) > 0.05) ds = c2Rest(this.detailsPanShown)
      if (c2Settled(ds, detailsPanGoal, 0.05, 0.5)) ds = c2Rest(detailsPanGoal)
      else { ds = c2SpringStep(ds, detailsPanGoal, frameOmega, frameDt); framingMoves = true }
      this.detailsPanSpring = ds
      this.detailsPanShown = ds.value
      let rs = this.seatLiftSpring ?? c2Rest(this.seatLiftShown)
      if (c2Settled(rs, this.seatLiftGoal, 0.0004, 0.002)) rs = c2Rest(this.seatLiftGoal)
      else { rs = c2SpringStep(rs, this.seatLiftGoal, frameOmega, frameDt); framingMoves = true }
      this.seatLiftSpring = rs
      this.seatLiftShown = rs.value
    }
    this.framingMoving = framingMoves || lensMoves
    // How far the framing still is from its goal, for the selected view's heading choice.
    const framingLag = framingMoves ? Math.max(Math.abs(this.orbitCompression - compressionGoal),
      Math.abs(this.detailsPanShown - detailsPanGoal) / Math.max(1, this.hostHeight),
      ...this.framing.map((v, i) => Math.abs(v - frameGoal[i]))) : 0
    // On desktop and portrait bottom cards, while the selection's ease is still steeper the name
    // stands higher over the Sun: lower the Sun and name together just enough to keep the star tip
    // clear of the top inset (lobbyInkSunFloor), converging exactly on the settled goal (#747, #779).
    const markFrame = this.markFrame
    if (this.returnTo?.framing && cardMark !== undefined && fitOverview && !compactLandscape && appliedTop !== undefined && !behindVeil &&
      markFrame && markFrame.mode > 0) {
      const live = markInkAbove(markFrame, markFrame.correction + this.overviewMarkRise + this.seatLiftShown, view, this.hostWidth, this.hostHeight, this.framing[2])
      if (live > cardMark) {
        const depth = Math.max(0.001, -dot(view.eye, view.forward))
        const rise = dot(view.eye, view.up) / (depth * view.tan) * Math.min(this.hostWidth, this.hostHeight) / 2
        const sunAt = (f: Readonly<Vec>) => this.hostHeight * (1 - f[1]) + rise * f[2]
        const sun = sunAt(this.framing), floor = lobbyInkSunFloor(sun, sunAt(frameGoal), fitTop + 14, appliedTop - 6, live, cardMark)
        if (floor > sun) {
          this.framing = [this.framing[0], this.framing[1] - (floor - sun) / this.hostHeight, this.framing[2]]
          if (this.framingSpring) this.framingSpring[1].value = this.framing[1]
        }
      }
    }
    // The banner fit's inputs as this frame used them (fitAt), for the heading choice to model per view.
    const fitBottomUsed = compactLandscape ? fitBottom : appliedTop
    const bannerFit = fitBanner && fitBottomUsed !== undefined
      ? { frame, top: fitTop, bannerTop: fitBottomUsed, pan: extraPan, extent: compactLandscape ? undefined : this.seatedExtent() } : undefined
    this.stepFollowSearch({ lag: framingLag, framing: frameGoal, compression: compressionGoal, banner: bannerFit }, elapsed)
    const skyWidth = fitBanner ? landscapeSky?.width : undefined
    // The short landscape sky column, or a portrait screen's width (lobby.portraitSqueeze).
    // The squeeze belongs to views of the system round the Sun, the lobby and a world's card among them. A flight
    // to a world and its close view look at that world instead: the squeeze eases out as the flight leaves and
    // back in as a return arrives, so nothing jumps.
    const towardWorld = this.chosen >= 0 || this.flight !== undefined
    const squeezeGoal = towardWorld ? 0 : 1
    this.squeezeShare = Math.abs(this.squeezeShare - squeezeGoal) < 0.001 ? squeezeGoal : mix(this.squeezeShare, squeezeGoal, perFrame(0.18, elapsed))
    const squeezeWanted = skyWidth ?? (this.hostWidth < this.hostHeight && portraitSqueeze.value > 0 ? this.hostWidth : undefined)
    const squeezeWidth = this.squeezeShare > 0 ? squeezeWanted : undefined
    this.drawnSqueezeWidth = squeezeWidth
    let orbitTransform = lobbyOrbitTransform(places, view, this.hostWidth, this.hostHeight, this.framing, squeezeWidth)
    if (squeezeWidth !== undefined && this.squeezeShare < 1) orbitTransform = { ...orbitTransform, horizontal: 1 - (1 - orbitTransform.horizontal) * this.squeezeShare }
    const horizontalCompression = orbitTransform.horizontal, orbitAxisX = orbitTransform.axisX, orbitAxis = orbitTransform.axis
    // The continuous opening (opening.ts): held at the point of light while loading, then by the clock.
    // The lowest graphics level holds the lobby still, as reduced motion does: no opening there.
    if (still && this.opening && this.openingAt === null) { this.opening = null; this.chrome(null) }
    // The planet glow: none while the opening plays or behind a panel; the chosen world keeps its own.
    const lobby = this.opening === null && this.backdrop >= 1 && hoverGlowIntensity.value > 0
    const selected = this.selectedBiome
    const glowChanging = this.glow.step(lobby ? glowTarget({
      pressed: selected, hovered: this.pointed, focused: this.focusId,
      chosen: selected ?? (this.chosen >= 0 ? worlds[this.chosen]?.id : undefined),
    }) : null, elapsed)
    const glowMoving = glowChanging || (this.glow.strength > 0 && !this.reduced.matches && hoverGlowSpeed.value > 0 && !this.glow.chosen)
    // The lobby at rest (idlePulse.ts): after a while with no input, each world breathes its own
    // glow. Not behind a panel, while flying, in a hidden tab (no frames), held still or under
    // reduced motion; any input fades it out and starts the wait again.
    const resting = lobby && !selected && !still && !this.reduced.matches && this.chosen < 0 && !this.flight && idleAfter.value > 0 && (performance.now() - this.lastInput) / 1000 >= idleAfter.value
    this.rest.fade(resting, elapsed)
    if (this.rest.envelope > 0) this.restClock += elapsed
    const glowing = this.glow.strength > 0 ? this.glow.id : null
    this.pulses = this.rest.envelope > 0 ? this.rest.at(this.restClock).map((v, i) => worlds[i]?.id === glowing ? 0 : v * this.rest.envelope * idlePeak.value) : this.pulses.fill(0)
    let reveal = this.stepOpening(places)
    // Reduced motion: the name goes at once rather than being swept away.
    if (this.leaving !== null) reveal = { ...reveal, ...leavingMark(this.reduced.matches ? 1e3 : (this.present.now - this.leaving) / 1000) }
    // While returnHome eases the view the name stays dark until the swing's last tenth, where
    // it is within a few pixels of its place, then fades in as the view lands (returningMark).
    else if (this.returnTo && !this.returnTo.framing) reveal = { ...reveal, ...returningMark((this.present.now - this.returnTo.start - RETURN_MARK_FROM * RETURN_MS) / 1000) }
    else if (this.returning !== null) {
      const t = (this.present.now - this.returning) / 1000
      if (t > RETURN_SECONDS) this.returning = null; else reveal = { ...reveal, ...returningMark(t) }
    }
    if (reveal.reach !== 1) view.eye = [this.target[0] + (view.eye[0] - this.target[0]) * reveal.reach, this.target[1] + (view.eye[1] - this.target[1]) * reveal.reach, this.target[2] + (view.eye[2] - this.target[2]) * reveal.reach]
    const lanes = this.lanes(places)
    const nPlaces = Math.min(MAX, places.length)
    const nWorlds = Math.min(MAX, worlds.length)
    const arrival = this.uArriveScratch
    for (let i = 0; i < nPlaces; i++) arrival[i] = reveal.arrive[lanes[i]] ?? 1
    // The Big Bang flings each world out from the sun on a spiral: turned back along its way by
    // up to SPIRAL_TURN radians and drawn in toward the sun, passing its place a little, then settling.
    // Drawn, picked and labelled where it is shown, so a tap lands on what is seen.
    // Each also leaves a short fading trail, from where it was TRAIL_SECONDS ago (uTrail).
    const trailBuf = this.uTrailBuf
    if (this.opening) {
      for (let i = 0; i < nPlaces; i++) {
        const place = places[i]
        const lane = lanes[i], f = reveal.fling[lane] ?? 1, behind = reveal.flingBehind[lane] ?? 1
        const px = place.position[0], py = place.position[1], pz = place.position[2]
        const turnB = -(1 - Math.min(1, behind)) * SPIRAL_TURN, cB = Math.cos(turnB), sB = Math.sin(turnB)
        const fx = (px * cB - pz * sB) * behind, fy = py * behind, fz = (px * sB + pz * cB) * behind
        if (f !== 1) {
          const turnF = -(1 - Math.min(1, f)) * SPIRAL_TURN, cF = Math.cos(turnF), sF = Math.sin(turnF)
          place.position = [(px * cF - pz * sF) * f, py * f, (px * sF + pz * cF) * f]
        }
        // Bright while it travels, gone as it lands: by how far it moved in the trail's span.
        const mdx = place.position[0] - fx, mdy = place.position[1] - fy, mdz = place.position[2] - fz
        const moved = Math.sqrt(mdx * mdx + mdy * mdy + mdz * mdz)
        const o = i * 4
        trailBuf[o] = fx; trailBuf[o + 1] = fy; trailBuf[o + 2] = fz
        trailBuf[o + 3] = Math.min(1, moved / Math.max(0.05, place.radius * 1.5))
      }
    } else {
      for (let i = 0; i < nPlaces; i++) {
        const p = places[i].position, o = i * 4
        trailBuf[o] = p[0]; trailBuf[o + 1] = p[1]; trailBuf[o + 2] = p[2]; trailBuf[o + 3] = 0
      }
    }
    const drawnPositions = lobbyDrawnPositions(places, view, orbitTransform, this.orbitCompression, squeezeWidth !== undefined)
    for (const [i, place] of places.entries()) place.position = drawnPositions[i]
    // Settled: the framing within framingMoves' 0.001 of its goal, even while that goal creeps as the view follows.
    const mark = this.stepMark(elapsed, still, view, usableTop, places, arrival, framingLag === 0)
    this.markView = view; this.markPlaced = mark.placement; this.markBox = mark.box
    const visibleWipe = import.meta.env.DEV ? mix(1, mark.wipe, this.markStudyBlend.dissolve) : mark.wipe
    this.markShown = mark.placement ? mark.opacity * visibleWipe * reveal.mark * (1 - this.dive) : 0
    const pathShift = this.uPathShiftBuf
    pathShift.fill(0)
    // The display orbits are fixed, separated ellipses with coordinated phases (#747), so the
    // drawn planets stay on their orbits. Overlaps on screen are honest occlusion: the arrival
    // pose (chooseLobbyOverviewPose) frames them clearly once, and nothing nudges a planet per
    // frame. Only the bottom-right control dock still keeps a limb's clearance below.
    const avoid = false
    const captureSeek = this.clockHold && this.overviewClock !== time
    this.overviewClock = time
    const dock = this.hostWidth > 650 && this.controllable && !behindVeil && !this.opening && !this.editing
      ? this.options.overviewDock?.() : undefined
    if (avoid || dock || this.overviewOffsets.active) {
      const wordmark = this.markShown > 0 ? this.wordmarkScreenBox() : null
      const blockers = [...(this.options.overviewBlockers?.() ?? [])]
      if (wordmark) blockers.push({ left: wordmark.x, top: wordmark.y, right: wordmark.x + wordmark.width,
        bottom: wordmark.y + wordmark.height })
      const viewport: OverviewViewport = {
        width: this.hostWidth, height: this.hostHeight, frame: this.framing, blockers, landscape: skyWidth !== undefined, dock,
        bounds: { left: 8, right: (skyWidth ?? this.hostWidth) - 8, top: fitTop + 8, bottom: this.hostHeight - 16 },
      }
      const { project, sun, half } = overviewProjection(view, viewport)
      if (skyWidth !== undefined) {
        const markHalf = Math.max(mark.layout?.box.height ?? 0, wordmark?.height ?? 0) / 2
        const reservedMarkBottom = lobbyWordmarkCenter(fitTop, sun.y) + markHalf
        viewport.bounds.top = Math.max(fitTop, reservedMarkBottom + 4, wordmark ? wordmark.y + wordmark.height + 4 : 0)
      }
      const disks = places.map((place, i) => ({
        id: worlds[i].id, ...project(place.position, place.radius, dock ? this.lookOf(worlds[i]).airDepth : 0),
      }))
      const before = disks.map(({ x, y }) => [x, y])
      this.overviewOffsets.step(disks, viewport, sun, elapsed, avoid, snapBannerFit || captureSeek || this.frames === 0)
      for (let i = 0; i < disks.length; i++) {
        const { x, y, depth, visible } = disks[i]
        if (!visible) continue
        const worldPerPixel = depth * view.tan / half
        const dx = (x - before[i][0]) * worldPerPixel, dy = (before[i][1] - y) * worldPerPixel
        if (dx === 0 && dy === 0) continue
        const centre = [...places[i].position] as Vec, o = i * 3
        for (let axis = 0; axis < 3; axis++) {
          centre[axis] += view.right[axis] * dx + view.up[axis] * dy
          // The shader traces the original ellipse through the inverse compression.
          pathShift[o + axis] = view.right[axis] * dx / horizontalCompression + view.up[axis] * dy / this.orbitCompression
        }
        places[i].position = centre
      }
    }
    // Held still, draw only while something is moving; the last frame stays on the canvas.
    const moving = this.overviewOffsets.moving || this.orbitMotion.moving || glowMoving || this.opening !== null || this.returning !== null || (this.leaving !== null && this.present.now - this.leaving < LEAVING_SECONDS * 1000 + 100) || mark.moving || this.resting || this.motionEasing || framingMoves || lensMoves || !this.facingSettled || this.dim !== this.backdrop || this.worldsShown !== this.worlds || this.drag !== null || this.pointers.size > 0 || !this.swingResting || this.diving || this.dive > 0 || (this.chosen >= 0 && !this.arrived) || !this.settled
    const glassBackdrop = !!this.glass?.available && liquidSelected()
    const glassChanged = glassBackdrop !== this.drewGlassBackdrop
    const twinsVisible = !!this.twinRenderer && this.controllable && !veiled() && this.opening === null
    if (still && !moving && twinsVisible === this.twinsVisible && !glassChanged && !this.glass?.dirty && this.wake <= 0) { this.idle++; return }
    // A flight held before launch (leaving a world, waiting behind the game) shows one still
    // frame of the world's air: draw it, and the maps as they arrive, and nothing more.
    const held = this.flight?.start === Infinity
    if (held && !glassChanged && this.wake <= 0 && this.shownHeld) { if (this.upload(gl)) this.wake = 1; this.idle++; return }
    this.shownHeld = held
    this.wake = Math.max(0, this.wake - 1)
    // The letters at full device resolution, in their own pass, when the screen is finer than the galaxy's canvas.
    // Glass samples this framebuffer. A separate high-resolution logo plane would
    // cover the finished material wherever a card or button overlaps the mark.
    const crispRatio = Math.min(policy?.crispMaxDpr ?? 3, devicePixelRatio || 1)
    const smear = this.flight && this.blurProgram && this.blur > 0.003 && qualityShed(2) < 1
    const crisp = !smear && this.dive <= 0 && !glassBackdrop && (policy?.crispAllowed ?? true) && this.markCrisp?.ok && mark.placement && visibleWipe > 0 && wordmarkCrispPass.value && crispRatio > this.canvas.width / Math.max(1, this.hostWidth) + 0.05 ? this.markCrisp : null
    // The wordmark's field is baked (first, and if drawn much larger) before the frame starts.
    // When the crisp pass draws the letters at full DPR, the main pass only needs the soft outer
    // halo (HALO_FIELD_DENSITY = 64, 9x fewer texels); a later non-crisp frame upgrades cleanly.
    if (mark.placement && (visibleWipe > 0 || this.logo!.distanceField!.density === 0)) {
      this.logo!.distanceField!.ensure(mark.pixelsPerUnit, null, crisp || visibleWipe <= 0 ? HALO_FIELD_DENSITY : undefined)
    }
    gl.useProgram(this.program); this.upload(gl)
    // Pack per-world uniform arrays once into reusable typed scratch buffers (shared by main and crisp passes).
    const popBuf = this.uPopBuf, worldBuf = this.uWorldBuf, orbitBuf = this.uOrbitBuf, pulseBuf = this.uPulseBuf
    const landBuf = this.uLandBuf, seaBuf = this.uSeaBuf, airBuf = this.uAirBuf, cloudBuf = this.uCloudBuf
    const lookBuf = this.uLookBuf, pathNBuf = this.uPathNBuf, pathPBuf = this.uPathPBuf
    const siteBuf = this.uSiteBuf, rotBuf = this.uRotBuf, kindBuf = this.uKindBuf
    const paintedNow = performance.now()
    const glowVal = siteGlow.value
    const activeScale = sunSpatialScale.value, defaultScale = sunSpatialScale.def.default
    const activeTilt = sunTilt.value, defaultTilt = sunTilt.def.default
    let hasPulse = false
    for (let i = 0; i < nWorlds; i++) {
      const w = worlds[i]
      popBuf[i] = w.id === 'custom' || w.mapVariant?.startsWith('saved:') ? -1 : this.population.get(w.recipe ?? w.id)?.active ?? -1
      const p = this.pulses[i] ?? 0
      pulseBuf[i] = p
      if (p > 0) hasPulse = true
      const l = this.lookOf(w), o3 = i * 3, o4 = i * 4
      const lc = rgb(l.land), sc = rgb(l.sea)
      landBuf[o3] = lc[0]; landBuf[o3 + 1] = lc[1]; landBuf[o3 + 2] = lc[2]
      seaBuf[o3] = sc[0]; seaBuf[o3 + 1] = sc[1]; seaBuf[o3 + 2] = sc[2]
      airBuf[o4] = l.air[0]; airBuf[o4 + 1] = l.air[1]; airBuf[o4 + 2] = l.air[2]; airBuf[o4 + 3] = l.airDepth
      cloudBuf[o3] = l.cloudTint[0]; cloudBuf[o3 + 1] = l.cloudTint[1]; cloudBuf[o3 + 2] = l.cloudTint[2]
      lookBuf[o4] = l.cloud; lookBuf[o4 + 1] = l.gloss; lookBuf[o4 + 2] = l.night; lookBuf[o4 + 3] = l.landShare
      const map = this.maps.get(this.layers[i] ?? '') ?? (i === this.closeIndex && this.closeKey ? this.maps.get(this.closeKey) : undefined)
      if (!map || w.forming) {
        rotBuf[o4] = 0; rotBuf[o4 + 1] = 0; rotBuf[o4 + 2] = 0; rotBuf[o4 + 3] = 1
        siteBuf[o4] = 0; siteBuf[o4 + 1] = 0; siteBuf[o4 + 2] = 0; siteBuf[o4 + 3] = 0
      } else {
        const active = this.roomPlanet === w.id
        const scale = active ? activeScale : Number(w.overrides?.['sun.spatialScale'] ?? defaultScale)
        const tilt = active ? activeTilt : Number(w.overrides?.['sun.tilt'] ?? defaultTilt)
        if (!map.alignment || map.alignment.scale !== scale || map.alignment.tilt !== tilt) {
          map.alignment = { scale, tilt, rotation: siteMapRotation(map.site, scale, tilt) }
        }
        const rot = map.alignment.rotation
        rotBuf[o4] = rot[0]; rotBuf[o4 + 1] = rot[1]; rotBuf[o4 + 2] = rot[2]; rotBuf[o4 + 3] = rot[3]
        const fade = Math.min(1, (paintedNow - map.paintedAt) / 300)
        if (fade < 1) this.wake = 2
        siteBuf[o4] = map.site[0]; siteBuf[o4 + 1] = map.site[1]; siteBuf[o4 + 2] = map.site[2]; siteBuf[o4 + 3] = glowVal * fade
      }
      kindBuf[o4] = w.forming ? 2 : w.glow ? 1 : 0
      kindBuf[o4 + 1] = this.layers[i] || i === this.closeIndex ? 1 : 0
      kindBuf[o4 + 2] = this.spin(i, places[i].position)
      kindBuf[o4 + 3] = (w.seed % 97) + i * 3.1
    }
    for (let i = 0; i < nPlaces; i++) {
      const p = places[i], o4 = i * 4
      worldBuf[o4] = p.position[0]; worldBuf[o4 + 1] = p.position[1]; worldBuf[o4 + 2] = p.position[2]
      worldBuf[o4 + 3] = Math.max(1e-3, p.radius * arrival[i])
      orbitBuf[i] = reveal.orbits[lanes[i]] ?? 1
      if (p.path) {
        pathNBuf[o4] = p.path.normal[0]; pathNBuf[o4 + 1] = p.path.normal[1]; pathNBuf[o4 + 2] = p.path.normal[2]; pathNBuf[o4 + 3] = p.orbit
        pathPBuf[o4] = p.path.nearest[0]; pathPBuf[o4 + 1] = p.path.nearest[1]; pathPBuf[o4 + 2] = p.path.nearest[2]; pathPBuf[o4 + 3] = p.path.eccentricity
      } else {
        pathNBuf[o4] = 0; pathNBuf[o4 + 1] = 1; pathNBuf[o4 + 2] = 0; pathNBuf[o4 + 3] = 0
        pathPBuf[o4] = 1; pathPBuf[o4 + 1] = 0; pathPBuf[o4 + 2] = 0; pathPBuf[o4 + 3] = 0
      }
    }
    if (hasPulse) {
      const pcBuf = this.uPulseColBuf
      for (let i = 0; i < MAX; i++) {
        const w = worlds[i], o3 = i * 3
        if (w) { const gc = glowColour(w.land, w.sea, w); pcBuf[o3] = gc[0]; pcBuf[o3 + 1] = gc[1]; pcBuf[o3 + 2] = gc[2] }
        else { pcBuf[o3] = 0; pcBuf[o3 + 1] = 0; pcBuf[o3 + 2] = 0 }
      }
    }
    const orbitStretch = 1 / this.orbitCompression - 1
    const orbitStretchX = 1 / horizontalCompression - 1
    const activeDiveLook = this.diveLook ?? (this.chosen >= 0 && worlds[this.chosen] ? this.lookOf(worlds[this.chosen]) : { air: [0.62, 0.8, 1.0] as [number, number, number], airDepth: 1 })
    const diveTint = diveWarpColours(activeDiveLook)
    const glowAt = this.glow.id ? worlds.findIndex(w => w.id === this.glow.id) : -1, glowWorld = worlds[glowAt]
    const glowCol = glowWorld ? glowColour(glowWorld.land, glowWorld.sea, glowWorld) : null
    const shed1 = qualityShed(1), shed2 = qualityShed(2), shed3 = qualityShed(3)
    const trailView = nPlaces > 0 ? trailBuf.subarray(0, nPlaces * 4) : ZERO_VEC4
    const popView = popBuf.subarray(0, nWorlds)
    const worldView = worldBuf.subarray(0, nPlaces * 4)
    const orbitView = nPlaces > 0 ? orbitBuf.subarray(0, nPlaces) : ONE_VEC1
    const arriveView = nPlaces > 0 ? arrival.subarray(0, nPlaces) : ONE_VEC1
    const pulseView = pulseBuf.subarray(0, nWorlds)
    const landView = landBuf.subarray(0, nWorlds * 3)
    const seaView = seaBuf.subarray(0, nWorlds * 3)
    const airView = airBuf.subarray(0, nWorlds * 4)
    const cloudView = cloudBuf.subarray(0, nWorlds * 3)
    const lookView = lookBuf.subarray(0, nWorlds * 4)
    const pathNView = pathNBuf.subarray(0, nPlaces * 4)
    const pathPView = pathPBuf.subarray(0, nPlaces * 4)
    const siteView = siteBuf.subarray(0, nWorlds * 4)
    const rotView = rotBuf.subarray(0, nWorlds * 4)
    const kindView = kindBuf.subarray(0, nWorlds * 4)
    // Planet skylines and cloud tufts (planetRelief.ts): which worlds, how strongly. Relief is used only where it
    // belongs to the colour map now drawn, so a world swapped, chosen or restored never shows a stale skyline.
    {
      const tier = policy?.relief
      const chosenClose = this.chosen >= 0 && worlds[this.chosen] && !worlds[this.chosen].forming ? this.mapKey(worlds[this.chosen], CLOSE) : undefined
      this.reliefCloseIndex = chosenClose && this.reliefCloseKey === chosenClose && this.closeIndex === this.chosen ? this.chosen : -1
      if (!tier || tier.worlds <= 0 || !this.reliefArray) this.reliefFrame = NO_RELIEF
      else {
        const candidates: ReliefCandidate[] = []
        for (let i = 0; i < Math.min(nWorlds, nPlaces); i++) {
          const w = worlds[i], layer = this.layers[i]
          const relief = i === this.reliefCloseIndex ? this.maps.get(chosenClose!)?.relief
            : layer && this.reliefLayers[i] === layer ? this.maps.get(layer)?.relief : undefined
          candidates.push({
            index: i, centre: places[i].position as unknown as [number, number, number], radius: worldBuf[i * 4 + 3],
            ready: !w.forming && arrival[i] >= 0.999, relief, cloud: this.lookOf(w).cloud,
          })
        }
        this.reliefFrame = chooseRelief(candidates, {
          eye: view.eye as unknown as [number, number, number], forward: view.forward as unknown as [number, number, number],
          right: view.right as unknown as [number, number, number], up: view.up as unknown as [number, number, number], tan: view.tan,
          centre: [this.framing[0] * this.canvas.width, this.framing[1] * this.canvas.height], size: [this.canvas.width, this.canvas.height],
          halfPixels: 0.5 * Math.min(this.canvas.width, this.canvas.height) * this.framing[2],
          scale: this.canvas.width / Math.max(1, this.hostWidth),
        }, tier, lobbyReliefExaggeration.value, shed3, this.dive, this.chosen)
      }
    }
    const relief = this.reliefFrame
    // The frame's uniforms, for this pass and the wordmark's own full-resolution one.
    const setFrame = (gl: WebGL2RenderingContext, u: Record<string, WebGLUniformLocation | null>, width: number, height: number, bindField: () => void, crisp: number) => {
      gl.uniform1i(u.uCloseIndex, this.closeIndex); gl.uniform1f(u.uRays, sunRays.value); gl.uniform2f(u.uBurst, reveal.burst[0], reveal.burst[1]); gl.uniform4fv(u.uTrail, trailView); gl.uniform1f(u.uSpread, reveal === SETTLED ? 1 : reveal.spread)
      gl.uniform1i(u.uMarkMode, mark.placement ? mark.mode : 0); gl.uniform1f(u.uMarkCrisp, crisp); gl.uniform2f(u.uMarkOrigin, 0, 0); gl.uniform1f(u.uMarkSolid, wordmarkSolid.value ? 1 : 0); { const m = metalUniforms(); gl.uniform4fv(u.uMetalA, m[0]); gl.uniform4fv(u.uMetalB, m[1]); gl.uniform4fv(u.uMetalC, m[2]); gl.uniform4fv(u.uMetalD, m[3]) }
      if (mark.placement) {
        const p = mark.placement
        gl.uniform3f(u.uMarkCentre, p.centre[0], p.centre[1], p.centre[2]); gl.uniform3f(u.uMarkRight, p.right[0], p.right[1], p.right[2]); gl.uniform3f(u.uMarkUp, p.up[0], p.up[1], p.up[2])
        // Back from a world the name returns by its dissolve, not a plain fade (issue 446): the return's own
        // 0 to 1 drives the wipe, and the opacity stays whole. The opening keeps its fade.
        const backFromWorld = (this.returnTo !== null && !this.returnTo.framing) || this.returning !== null
        gl.uniform1f(u.uMarkOpacity, mark.opacity * (backFromWorld ? 1 : reveal.mark) * (1 - this.dive)); gl.uniform1f(u.uMarkSun, p.sunDistance)
        gl.uniform1f(u.uMarkWipe, (backFromWorld ? reveal.mark : 1) * visibleWipe)
        if (import.meta.env.DEV) {
          const pitch = p.pitch ?? 0
          gl.uniform2f(u.uMarkStudyPitch, Math.sin(pitch), Math.cos(pitch))
          gl.uniform1f(u.uMarkStudyPlane, this.markStudyBlend.dissolve)
        }
        gl.uniform4f(u.uMarkShape, p.shape.kind, p.shape.radius, p.shape.bearing, p.shape.size); gl.uniform4f(u.uMarkShape2, p.shape.offset, p.shape.flip, p.shape.axisX, p.shape.axisZ)
        bindField()
      }
      gl.uniform3f(u.uFrame, this.framing[0], this.framing[1], this.framing[2])
      gl.uniform2f(u.uSize, width, height); gl.uniform1f(u.uTime, this.present.now / 1000); gl.uniform1f(u.uScale, width / Math.max(1, this.hostWidth))
      gl.uniform3f(u.uEye, view.eye[0], view.eye[1], view.eye[2]); gl.uniform3f(u.uRight, view.right[0], view.right[1], view.right[2]); gl.uniform3f(u.uUp, view.up[0], view.up[1], view.up[2]); gl.uniform3f(u.uForward, view.forward[0], view.forward[1], view.forward[2]); gl.uniform1f(u.uTan, view.tan)
      gl.uniform3f(u.uOrbitStretch, orbitAxis[0] * orbitStretch, orbitAxis[1] * orbitStretch, orbitAxis[2] * orbitStretch)
      gl.uniform3f(u.uOrbitStretchX, orbitAxisX[0] * orbitStretchX, orbitAxisX[1] * orbitStretchX, orbitAxisX[2] * orbitStretchX)
      gl.uniform2f(u.uShed, shed2, shed3); gl.uniform1f(u.uAmbience, 1 - shed1); gl.uniform1f(u.uDive, this.dive); gl.uniform3f(u.uDiveVeil, diveTint.veil[0], diveTint.veil[1], diveTint.veil[2]); gl.uniform3f(u.uDiveStreak, diveTint.streak[0], diveTint.streak[1], diveTint.streak[2]); gl.uniform1f(u.uDim, this.dim); gl.uniform1f(u.uWorlds, this.worldsShown)
      gl.uniform1i(u.uOnly, this.editing ? this.chosen : -1)
      if (nWorlds > 0) gl.uniform1fv(u.uPopulation, popView)
      gl.uniform1i(u.uCount, nWorlds)
      if (nPlaces > 0) gl.uniform4fv(u.uWorld, worldView)
      const settled = reveal === SETTLED
      gl.uniform4f(u.uReveal, reveal.sun, settled ? 99 : reveal.front, reveal.stars, reveal.sun > 0 ? 0 : reveal.swell); gl.uniform1f(u.uRevealMark, settled ? 99 : reveal.markFront)
      gl.uniform1fv(u.uOrbit, orbitView)
      gl.uniform1f(u.uOrbitLine, orbitLineOpacity.value)
      gl.uniform1fv(u.uArrive, arriveView)
      gl.uniform1i(u.uGlowIndex, glowAt < MAX ? glowAt : -1); gl.uniform1f(u.uGlowTime, (paintedNow / 1000) % 1000)
      gl.uniform4f(u.uGlow, this.glow.strength, hoverGlowSpeed.value, this.reduced.matches ? 1 : this.glow.chosen ? 0.55 : 0, hoverGlowIntensity.value * (this.glow.chosen ? 1.25 : 1))
      if (glowCol) gl.uniform3f(u.uGlowColour, glowCol[0], glowCol[1], glowCol[2])
      if (nWorlds > 0) gl.uniform1fv(u.uPulse, pulseView)
      gl.uniform1f(u.uNight, nightSide.value)
      gl.uniform2i(u.uReliefIdx, relief.index[0], relief.index[1]); gl.uniform1i(u.uReliefCloseIndex, this.reliefCloseIndex)
      gl.uniform4f(u.uReliefShape, relief.shape[0], relief.shape[1], relief.shape[2], relief.shape[3])
      gl.uniform4f(u.uReliefFade, relief.fade[0], relief.fade[1], relief.fade[2], relief.fade[3])
      gl.uniform2f(u.uReliefSteps, relief.steps[0], relief.steps[1])
      if (hasPulse) gl.uniform3fv(u.uPulseColour, this.uPulseColBuf)
      // The veil's point at full progress is about 6.6 CSS pixels in radius; the sun's core is
      // half its peak at 0.0374 of its size in units of the short side.
      gl.uniform1f(u.uSunPoint, Math.min(1, Math.max(0.02, 6.6 * (width / Math.max(1, this.hostWidth)) / (Math.min(width, height) * this.framing[2] * 0.0374))))
      if (nWorlds > 0) {
        gl.uniform3fv(u.uLand, landView); gl.uniform3fv(u.uSea, seaView)
        gl.uniform4fv(u.uAir, airView); gl.uniform3fv(u.uCloud, cloudView)
        gl.uniform4fv(u.uLook, lookView)
        gl.uniform4fv(u.uSite, siteView); gl.uniform4fv(u.uMapRotation, rotView)
        gl.uniform4fv(u.uKind, kindView)
      }
      if (nPlaces > 0) {
        gl.uniform4fv(u.uPathN, pathNView); gl.uniform4fv(u.uPathP, pathPView); gl.uniform3fv(u.uPathShift, pathShift.subarray(0, nPlaces * 3))
      }
    }
    setFrame(gl, u, this.canvas.width, this.canvas.height, () => { this.logo!.distanceField!.bind(name => u[name]); gl.useProgram(this.program) }, crisp ? 1 : 0)
    if (relief.index[0] >= 0 && this.reliefArray) {
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.reliefArray)
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.reliefClose)
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    if (smear) gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    if (smear) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.useProgram(this.blurProgram)
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.target2)
      gl.uniform1f(this.blurUniforms.uBlur, this.blur); gl.uniform2f(this.blurUniforms.uSize, this.canvas.width, this.canvas.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3); gl.useProgram(this.program)
    }
    const width = this.hostWidth, height = this.hostHeight, short = Math.min(width, height) * this.framing[2]
    const cx = width * this.framing[0], cy = height * (1 - this.framing[1]), halfShort = short * 0.5
    const projected = places.map((place, i) => {
      const d = sub(place.position, view.eye), z = dot(d, view.forward)
      const invZTan = halfShort / (Math.max(z, 0.001) * view.tan)
      return { id: worlds[i].id, x: cx + dot(d, view.right) * invZTan, y: cy - dot(d, view.up) * invZTan, radius: place.radius * invZTan, visible: z > 0 && (i < nPlaces ? arrival[i] : 1) >= 0.3, labelled: reveal.labels[lanes[i]] ?? true, depth: z }
    })
    this.screen = projected
    if (this.revealHold) this.stepRevealHold(places, view)
    this.portraitBannerFit = fitPortraitCard && appliedTop !== undefined
      ? { targetTop: reuseFit ? heldFit.targetTop : appliedTop, appliedTop } : undefined
    this.screenDetailsPan = this.detailsPanShown
    // The sun's bright core, which labels keep clear of.
    const toSun = sub([0, 0, 0], view.eye), sunZ = Math.max(dot(toSun, view.forward), 0.001)
    this.sunScreen = { x: width * this.framing[0] + (dot(toSun, view.right) / (sunZ * view.tan)) * short / 2, y: height * (1 - this.framing[1]) - (dot(toSun, view.up) / (sunZ * view.tan)) * short / 2, radius: Math.max(6, short * 0.02), depth: sunZ }
    // The open card's scene edge (onSceneBottom), worked out again only when the screen or its frame changes.
    if (this.selectedBiome !== undefined) {
      // A drag re-fits the portrait frame as it goes: the card holds still until the view rests
      // again on the selected world's framing, or the screen itself changes size.
      const sceneFit = restingSceneFit(fitOverview && !compactLandscape && appliedTop !== undefined && !this.selectionManual,
        { framing: frameGoal, compression: compressionGoal }, { framing: this.framing, compression: this.orbitCompression })
      const key = sceneBottomKeyOf(width, height, sceneFit.framing, sceneFit.compression)
      const rest = this.selectionPose ?? this.overviewHome
      const resting = !this.drag && this.pointers.size === 0 && !this.returnTo && !this.pendingEase && (!rest || Math.abs(this.pitch - rest.pitch) < 0.01)
      const resized = !this.sceneBottomKey.startsWith(`${width.toFixed(3)},${height.toFixed(3)},`)
      if (key !== this.sceneBottomKey && (resting || resized)) this.reportSceneBottom(this.selectionPose ?? this.freshPose(), sceneFit.framing, sceneFit.compression)
    } else if (this.selectedBiome === undefined && this.sceneBottom !== undefined) { this.sceneBottom = undefined; this.options.onSceneBottom?.(undefined) }
    if (twinsVisible && this.twinRenderer) {
      this.twinsVisible = true
      this.twinScreen = projectTwins(this.screen, this.sunScreen, width, height, id => {
        const world = worlds.find(world => world.id === id)
        return !!world && !world.forming && (world.recipe ?? world.id) === id && !world.mapVariant?.startsWith('saved:')
      })
      this.twinRenderer.draw(this.twinScreen, this.screen, this.sunScreen, width, height, this.vao)
      gl.useProgram(this.program)
    } else this.clearTwinLayout(false)
    // The main galaxy pass has reached the canvas, through the blur composite if used.
    if (this.frames === 0) recordStartupLobbyFrame()
    if (this.markCrisp) {
      const box = crisp ? this.wordmarkScreenBox() : null
      this.markCrisp.draw(box, this.hostWidth, this.hostHeight, crispRatio, mark.cssPixelsPerUnit, (g, l, w, h, bind) => setFrame(g, l, w, h, bind, 0))
    }
    const logo = this.logo, layout = mark.layout
    if (mark.placement) { this.options.onLogo?.(true); if (layout) this.markOverlay?.update(layout.box, 0) }
    else if (logo && layout) {
      const budget = logoBudget(layout.level), held = this.reduced.matches || budget.still || this.backdrop < 1
      // The opening and a return carry the fade themselves (reveal.mark): the logo's own would
      // only delay it further.
      if (held || this.opening || this.returnTo || this.returning !== null) logo.skipIntro()
      // Behind the loading veil the logo waits at nothing: its fade starts as the veil lifts.
      else if (veiled()) logo.replayIntro()
      logo.setLook({ drawMark: glassBackdrop, particles: Math.round(budget.particles * (1 - qualityShed(1) * 0.65)), sway: held ? 0 : 0.07, opacity: (1 - this.dive) * reveal.mark })
      const sx = this.canvas.width / this.hostWidth, sy = this.canvas.height / this.hostHeight, box = layout.box
      logo.draw(held ? STILL_SECONDS : time, { x: box.x * sx, y: box.y * sy, width: box.width * sx, height: box.height * sy })
      this.markOverlay?.update(box, glassBackdrop ? 0 : logo.markOpacity)
      this.logoSeen = true; this.options.onLogo?.(true)
    }
    this.glass?.draw(glassBackdrop)
    this.drewGlassBackdrop = glassBackdrop
    this.frames++
    this.afterDiveDraw()
    // Tell the labels where the worlds are, and notice arrival.
    this.options.onLayout?.(projected, this.chosen >= 0 ? worlds[this.chosen].id : undefined)
    if (this.options.twins) this.options.onTwinLayout?.(this.twinScreen)
    this.options.onRest?.(this.pulses)
    // Arrival: a second and a half after choosing, whatever the frame rate.
    if (this.chosen >= 0 && !this.arrived && (this.arriving += this.step) > 1.5) { this.arrived = true; this.options.onArrive(worlds[this.chosen].id) }
  }
  private clearTwinLayout(notify = true): void {
    this.twinsVisible = false
    if (!this.twinScreen.length) return
    this.twinScreen = []
    if (notify) this.options.onTwinLayout?.(this.twinScreen)
  }
  private screen: { id: string; x: number; y: number; radius: number; visible: boolean; depth: number; labelled?: boolean }[] = []
  /** Where the worlds were shown when a press skipped the opening: that press picks from these. */
  private skipped: { pointer: number; screen: Galaxy['screen']; sun: ScreenDisc } | null = null
  /** Where the sun's core is on screen, as of the last frame drawn. */
  sunScreen: { x: number; y: number; radius: number; depth?: number } = { x: -1e4, y: -1e4, radius: 0 }
  private readonly markRig = new WordmarkRig()
  /** The planet glow (hoverGlow.ts), and what asks for it: the pointer, keyboard focus, a finger. */
  private readonly glow = new GlowState()
  /** The lobby at rest: each world's pulse this frame, 0 to idlePeak, and their clock and generator. */
  pulses: number[] = new Array(MAX).fill(0)
  private readonly uArriveScratch = new Float32Array(MAX)
  private readonly uTrailBuf = new Float32Array(MAX * 4)
  private readonly uPopBuf = new Float32Array(MAX)
  private readonly uWorldBuf = new Float32Array(MAX * 4)
  private readonly uOrbitBuf = new Float32Array(MAX)
  private readonly uPulseBuf = new Float32Array(MAX)
  private readonly uPulseColBuf = new Float32Array(MAX * 3)
  private readonly uLandBuf = new Float32Array(MAX * 3)
  private readonly uSeaBuf = new Float32Array(MAX * 3)
  private readonly uAirBuf = new Float32Array(MAX * 4)
  private readonly uCloudBuf = new Float32Array(MAX * 3)
  private readonly uLookBuf = new Float32Array(MAX * 4)
  private readonly uPathNBuf = new Float32Array(MAX * 4)
  private readonly uPathShiftBuf = new Float32Array(MAX * 3)
  private readonly uPathPBuf = new Float32Array(MAX * 4)
  private readonly uSiteBuf = new Float32Array(MAX * 4)
  private readonly uRotBuf = new Float32Array(MAX * 4)
  private readonly uKindBuf = new Float32Array(MAX * 4)
  private readonly rest = new IdlePulse(REST_SEED, MAX)
  private restClock = 0
  /** When the lobby last had any input: a pointer moving or pressed, a key, a wheel. */
  lastInput = performance.now()
  private _clockHold = false
  /** For screenshots only: holds the orbits where they are and the view's slow drift. */
  get clockHold(): boolean { return Boolean(this._clockHold) }
  set clockHold(hold: boolean) {
    // Freeze at the drawn orbitClock so enabling clockHold holds planets in place instead of
    // jumping them forward to wall-clock `clock` after sheets, hovers, or slow frames; callers
    // that want a specific alignment set `galaxy.clock = ...` right after enabling clockHold.
    if (hold && !this._clockHold && Number.isFinite(this.orbitClock)) this.clock = this.orbitClock
    this._clockHold = Boolean(hold)
  }
  private focusId: string | null = null
  private focusCaption(id: string | null): void { if (this.focusId !== id) { this.focusId = id; this.wake = 2 } }
  /** The presentation time (ms) when a world was chosen, while the name un-reveals; null in the lobby. */
  private leaving: number | null = null
  /** The presentation time (ms) when the lobby came back from a world, while the name kindles again. */
  private returning: number | null = null
  /** The continuous opening, while it plays: started when loading ends (null until then). */
  private opening: { start: number | null; mode: OpeningMode } | null = null
  /** For screenshots only: holds the opening at this many seconds in. */
  openingAt: number | null = null
  /** Plays the opening again now (for screenshots and checks). */
  replayOpening(mode: number): void { if (mode > 0 && !this.reduced.matches) { clearOpeningCue(); this.opening = { start: performance.now(), mode: mode as OpeningMode }; this.wake = 2 } }
  /**
   * Holds the lobby's own controls (the hint, the links, the preview menu) while the opening
   * plays and fades them in as it settles: index.html's html[data-opening] rules. A skip
   * shows them at once.
   */
  private chrome(state: 'playing' | 'settling' | null): void {
    const root = document.documentElement
    clearTimeout(this.chromeTimer)
    if (state) { if (root.dataset.opening !== state) root.dataset.opening = state }
    else delete root.dataset.opening
  }
  private chromeTimer: ReturnType<typeof setTimeout> | undefined
  private stepOpening(places: readonly { orbit: number }[]): OpeningState {
    const o = this.opening
    if (!o) {
      if (openingCue.firstFrame && !veiled()) clearOpeningCue()
      return SETTLED
    }
    // Held while the veil is up: loading, then waiting for the tap that begins it (TapToBegin.ts).
    if (o.start === null && !veiled()) {
      if (this.openingAt === null && introMode.value > 0) resolveOpeningCue()
      else openingCue.firstFrame = undefined
      o.start = openingCue.at ?? performance.now(); openingCue.at = null
    }
    const at = this.openingAt ?? (o.start === null ? -1 : (performance.now() - o.start) / 1000)
    const state = openingState(at, o.mode, places.length)
    if (state.done) {
      this.opening = null
      // The lobby's idle time (the resting tilt's delay) counts from here, not from the load.
      this.handled = performance.now()
      // Let the controls' fade in finish, then drop the attribute.
      this.chromeTimer = setTimeout(() => this.chrome(null), 600)
      return SETTLED
    }
    if (state.chrome > 0) { if (document.documentElement.dataset.opening !== 'settling') this.chrome('settling') }
    else this.chrome('playing')
    return state
  }
  private laneCache: number[] = []
  /** Each world's lane, innermost first: the order the opening brings them in. */
  private lanes(places: readonly { orbit: number; parent?: number }[]): number[] {
    if (this.laneCache.length !== places.length) {
      // A moon shares its planet's orbit: it comes in just after its planet.
      const order = places.map((p, i) => i).sort((a, b) => places[a].orbit - places[b].orbit || (places[a].parent !== undefined ? 1 : 0) - (places[b].parent !== undefined ? 1 : 0))
      this.laneCache = []; order.forEach((index, lane) => { this.laneCache[index] = lane })
    }
    return this.laneCache
  }
  /** The flat wordmark, drawn by the browser over the canvas (see WordmarkOverlay). */
  private markOverlay: WordmarkOverlay | null = null
  private markCrisp: WordmarkCrisp | null = null
  private crispWanted(): boolean {
    const policy = this.options.quality?.()
    const maxDpr = policy?.crispMaxDpr ?? 3
    return !!this.options.logo && Math.min(maxDpr, devicePixelRatio || 1) > 1.05 && wordmarkCrispPass.value && (this.markStudyActive || placementOf(wordmarkPlacement.value) !== 0) && (policy?.crispAllowed ?? true)
  }
  /** Compile during setup or an explicit tuning change, before the next lobby draw. */
  private prepareWordmarkPass(): void {
    if (this.markCrisp || !this.canvas || !this.logo?.distanceField?.ok) return
    if (!this.crispWanted()) return
    const crisp = this.prepared?.crisp
    const pass = crisp ? new WordmarkCrisp(VERTEX, FRAGMENT, UNIFORMS, crisp) : new WordmarkCrisp(VERTEX, FRAGMENT, UNIFORMS)
    if (!pass.ok) { pass.dispose(); return }
    this.markCrisp = pass
    this.canvas.after(this.markCrisp.canvas)
  }
  /** The presentation time (ms) when the in-space wordmark was first drawn this showing, for its fade in. */
  private markStart: number | null = null
  private markMode = 0
  private markStudyBlend: Readonly<WordmarkStudyBlend> = WORDMARK_STUDY_REST
  private get markStudyActive(): boolean {
    return import.meta.env.DEV && (getWordmarkStudy() !== null ||
      this.markStudyBlend.depth !== 1 || this.markStudyBlend.facing !== 0 || this.markStudyBlend.dissolve !== 1)
  }
  private orbitCompression = 1
  private landscapeLens = 0
  private detailsPanShown = 0
  private screenDetailsPan = 0
  private portraitBannerFit?: { targetTop: number; appliedTop: number }
  private detailsPan(frame: Readonly<Vec>, places: readonly OrbitPlace[], view: ReturnType<typeof poseView>,
    bannerTop: number, top: number, compression: number, sideRail: boolean, markAbove?: number,
  ): { pan: number; bottom: number } {
    const width = this.hostWidth, height = this.hostHeight
    const { project, sun } = overviewProjection(view, { width, height, frame })
    let sceneTop = sun.y - sun.radius, sceneBottom = sun.y + sun.radius
    for (const place of places) {
      const disc = project(place.position, place.radius)
      if (!disc.visible || (!sideRail && (disc.x + disc.limb <= 0 || disc.x - disc.limb >= width))) continue
      const centre = mix(sun.y, disc.y, compression)
      sceneTop = Math.min(sceneTop, centre - disc.limb)
      sceneBottom = Math.max(sceneBottom, centre + disc.limb)
    }
    // With a world seated (#1030) the scene's reach is everything the open card's view will show,
    // read once, not where the worlds stand this frame: the centring then holds still while they move.
    const held = sideRail ? undefined : this.seatedReach(frame[2], compression)
    if (held) { sceneTop = sun.y - Math.max(sun.radius, held.above); sceneBottom = sun.y + Math.max(sun.radius, held.below) }
    const markHeight = this.options.logo?.()?.box.height ?? 0
    // The name and the worlds as one group, centred in the room above the card (#1030). With a card
    // open the name stands a fixed height over the Sun (markAbove), so the pan moves the two together.
    // Without that height (the player turned the view) the name is taken to stand just over the globes.
    const balance = sideRail ? 0 : lobbyDetailsBalancePan({
      usableTop: top, markAbove: markAbove ?? sun.y - sceneTop + 12 + markHeight,
      sunY: sun.y, sceneBelow: sceneBottom - sun.y + SCENE_LABEL_ROOM, cardTop: bannerTop,
    })
    let pan = lobbyDetailsPan(height, bannerTop, sceneTop, sceneBottom, top, markHeight, sideRail, balance)
    // The pan lifts the Sun and the name together: never past the name's real ink (#747, #779).
    const topPad = sideRail ? 0 : 14
    if (markAbove !== undefined) pan = Math.min(pan, Math.max(0, sun.y - markAbove - (top + topPad)))
    return { pan, bottom: sceneBottom - pan }
  }
  /** The card opened now takes its world to a seat (lobby.select.seatSpeed above 0). Set by frameSelection. */
  private seatOpen = false
  private seatReachHeld?: { key: string; above: [number, number][]; below: [number, number][] }
  private seatExtentHeld?: { key: string; extent: [number, number, number] }
  /**
   * The open card's view is the seated one (#1030), so its centring is held, not read from where
   * the worlds stand each frame. Not without a card, with the seat off, after the player's own
   * turn or a clock jump, under reduced motion or an orbit study, or for a world the view could
   * not keep in sight.
   */
  private get seatHolds(): boolean {
    return this.selectionPose !== undefined && this.seatOpen && this.selectedBiome !== undefined && this.followSelected &&
      !this.selectionManual && !this.followCancelled && !this.reduced.matches && selectSeatSpeed.value > 0 && this.displayFormation()
  }
  /** What a held figure was read for: the screen, the selected tilt and distance, and the rings. */
  private seatHeldKey(pose: OverviewPose, more: readonly number[] = []): string {
    return [this.hostWidth, this.hostHeight, pose.pitch, pose.distance, this.options.worlds.length,
      ringInnerRadius.value, ringInnerGap.value, ringGap.value, ringTaper.value, ringMoonRoom.value, ringTilt.value, ...more].map(v => v.toFixed(4)).join()
  }
  /**
   * How far the worlds reach above and below the Sun, host px, over everything an open card's view
   * can show (#1030): the worlds' whole lap and the Moon's month at every heading, the view turning
   * with the formation. Every heading, not only this world's turn, so the Sun, the name and the
   * worlds rest at the same height whichever world is open. Sampled once for a screen, at the
   * selected tilt and distance, and kept as the few discs that can be the lowest or
   * the highest at any orbit compression, so a frame only scales them. Undefined when the view is
   * not the seated one (seatHolds).
   */
  private seatedReach(scale: number, compression: number): { above: number; below: number } | undefined {
    const pose = this.selectionPose
    if (!pose || !this.seatHolds) return undefined
    const width = this.hostWidth, height = this.hostHeight
    const key = this.seatHeldKey(pose)
    let reach = this.seatReachHeld
    if (reach?.key !== key) {
      const paths = orbitalPaths(this.options.worlds.map(bodyOf), false, 'lobby-display')
      const moons = paths.map(path => path.parent !== undefined)
      const steps = Math.ceil(2 * Math.PI / SEAT_REACH_STEP)
      // Each disc as its centre's height under the Sun and its limb, px at a frame scale of 1.
      const discs: [number, number][] = []
      // Where the worlds stand does not depend on the heading, so each moment's places are laid
      // out once (the Moon at each part of its month) and only seen again from every heading.
      const lap = Array.from({ length: SEAT_REACH_LAP }, (_, k) => {
        const clock = this.orbitClock + LOBBY_ORBIT_PERIOD * k / SEAT_REACH_LAP
        return { clock, months: Array.from({ length: SEAT_REACH_MONTH }, (_, m) =>
          placesAt(paths, clock, undefined, moons.map(moon => moon ? m * 2 * Math.PI / SEAT_REACH_MONTH : undefined))) }
      })
      for (let i = 0; i < steps; i++) for (const { clock, months } of lap) {
        const view = poseView({ yaw: 2 * Math.PI * i / steps - LOBBY_FOLLOW_RATE * clock, pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN)
        const { project, sun } = overviewProjection(view, { width, height, frame: [0.5, 0.5, 1] })
        months.forEach((places, m) => places.forEach((place, body) => {
          // Only a moon stands elsewhere at another part of its month.
          if (m > 0 && !moons[body]) return
          const disc = project(place.position, place.radius)
          if (disc.visible) discs.push([disc.y - sun.y, disc.limb])
        }))
      }
      // Only a disc that no other is both lower and larger than can be the lowest at some compression.
      const outer = (sign: number): [number, number][] => {
        const kept: [number, number][] = []
        let largest = -Infinity
        for (const [dy, limb] of discs.map(([y, r]) => [sign * y, r] as [number, number]).sort((a, b) => b[0] - a[0] || b[1] - a[1])) {
          if (limb > largest) { kept.push([dy, limb]); largest = limb }
        }
        return kept
      }
      reach = this.seatReachHeld = { key, above: outer(-1), below: outer(1) }
    }
    const most = (list: readonly [number, number][]) => list.reduce((best, [dy, limb]) => Math.max(best, dy * compression + limb), 0) * scale
    return { above: most(reach.above), below: most(reach.below) }
  }
  /**
   * The orbits' extent (lobbyOrbitExtent) held for a seated view's card fit (#1030): the most it
   * reaches at any heading of the view round the orbits' tilted planes, which the view passes
   * through once a lap as it turns with the formation. Read once for a screen and the selected tilt
   * and distance, so the fit and its compression hold still. Undefined when the view is not seated.
   */
  private seatedExtent(): readonly [number, number, number] | undefined {
    const pose = this.selectionPose
    if (!pose || !this.seatHolds) return undefined
    const key = this.seatHeldKey(pose)
    if (this.seatExtentHeld?.key !== key) {
      const places = orbitLayout(this.options.worlds.map(bodyOf), this.orbitClock, false, 'lobby-display')
      const extent: [number, number, number] = [0, 0, 0]
      for (let i = 0; i < 48; i++) {
        const view = poseView({ yaw: i * Math.PI / 24, pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN)
        lobbyOrbitExtent(places, view, Math.min(this.hostWidth, this.hostHeight) / 2).forEach((v, k) => { extent[k] = Math.max(extent[k], v) })
      }
      this.seatExtentHeld = { key, extent }
    }
    return this.seatExtentHeld.extent
  }
  private frameForBanner(frame: Readonly<Vec>, places: readonly OrbitPlace[], view: ReturnType<typeof poseView>,
    top: number, bannerTop: number, markAbove?: number, extent?: readonly [number, number, number],
  ): ReturnType<typeof lobbyBannerFrame> {
    const markHalf = (this.options.logo?.()?.box.height ?? 0) / 2
    return lobbyBannerFit(frame, places, view, this.hostWidth, this.hostHeight, top, bannerTop, markHalf, markAbove, extent)
  }
  /**
   * The name's ink above the Sun at a tilt of the selected view (lobbyMarkInkAbove), for the
   * automatic portrait card: where the name stands once the rig catches up, at the selected distance,
   * with the rise held while a world is selected. Undefined after the player moves the view, while
   * a lobby study shapes the name, or before the name has been placed.
   */
  private selectedMarkAbove(scale: number): ((pitch: number) => number) | undefined {
    const f = this.markFrame, pose = this.selectionPose
    if (!f || f.mode <= 0 || !pose || this.selectionManual || this.selectedBiome === undefined) return undefined
    if (import.meta.env.DEV && this.markStudyActive) return undefined
    // Captured now, so a search spread over frames scores every tilt with the same name and screen.
    const rise = f.correction + this.overviewMarkRise + this.seatLiftGoal, yaw = this.yaw, width = this.hostWidth, height = this.hostHeight
    return pitch => {
      const view = poseView({ yaw, pitch, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN)
      return markInkAbove(f, rise, view, width, height, scale)
    }
  }
  private overviewMarkRise = 0
  /** The name's extra height over the Sun while a world is seated (seatMarkLift): where it is going, and where it is. */
  private seatLiftGoal = 0
  private seatLiftShown = 0
  private seatLiftSpring?: ReturnType<typeof c2Rest>
  /**
   * How much higher than at the overview's rest the name must stand, in the world, to stay whole
   * while a world is seated (#1030). A card's flatter view brings the far worlds up under the name,
   * and a globe nearer than MARK_GLOBE_CLEARANCE starts its dissolve: on a 2560 px window the name
   * came apart and back each time the farthest world rose a few pixels on its tilted ring. The
   * height clears the highest any world reaches (seatedReach), so it holds still, and takes no more
   * than the room the card leaves. A portrait card's fit makes this room itself (lobbyBannerFit).
   */
  private seatMarkLift(scale: number, top: number, cardTop: number): number {
    const f = this.markFrame, pose = this.selectionPose
    const reach = f && f.mode >= 4 && pose ? this.seatedReach(scale, 1) : undefined
    if (!f || !pose || !reach || !(this.framing[2] > 0)) return 0
    const view = poseView({ yaw: this.yaw, pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN)
    const base = raisePlacement(placeWordmark(f.mode, view, f.screen, f.system), f.correction)
    const rested = raisePlacement(base, this.overviewMarkRise)
    // The name's box as this pose draws it, px above the frame's centre at `scale`.
    const box = this.projectMarkBox(rested, view), share = scale / this.framing[2]
    const centre = (this.hostHeight * (1 - this.framing[1]) - box.y - box.height / 2) * share, tall = box.height * share
    const halfShort = Math.min(this.hostWidth, this.hostHeight) * scale / 2
    const sun = -dot(view.eye, view.up) / (Math.max(0.001, -dot(view.eye, view.forward)) * view.tan) * halfShort
    const short = reach.above + tall * MARK_GLOBE_CLEARANCE - (centre - tall / 2 - sun)
    const ink = lobbyMarkInkAbove(rested, view, this.hostWidth, this.hostHeight, scale)
    const room = cardTop - reach.below - SCENE_LABEL_ROOM - (top + 14) - ink
    const lift = Math.min(short, room)
    if (!(lift > 0)) return 0
    const riseTo = (y: number) => wordmarkRiseToViewY(base, view, y / halfShort * view.tan, ASPECT, this.markSamples)
    return Math.max(0, riseTo(centre + lift) - riseTo(centre))
  }
  /** Set by a rotation with a world's card open: the rise belongs to the other layout (#747). */
  private markRiseLayoutStale = false
  /**
   * The name's height above the Sun as stepMark solves it at the overview's rest, for this layout: in
   * the pose closing the card returns to (freshPose without the selection, at the current heading),
   * with the overview's own frame, lens and anchor (#747). Read once on a rotation; nothing tracks it.
   */
  private layoutRestRise(mode: number, box: PixelRect, system: number, correction: number, usableTop: number,
    orbits: readonly OrbitPlace[], arrival: Float32Array, dest?: { yaw: number; pitch: number; distance: number }): number {
    const width = this.hostWidth, height = this.hostHeight
    const home = arrivalPose(this.options.worlds.map(bodyOf), width, height), resting = this.overviewHome
    const pose = dest
      ? { yaw: dest.yaw, pitch: dest.pitch, reach: dest.distance, target: [0, 0, 0] as Vec }
      : { yaw: this.yaw, pitch: resting?.pitch ?? home.pitch, reach: home.distance * (resting ? this.overviewZoomScale : 1), target: [0, 0, 0] as Vec }
    const plain = poseView(pose, VIEW_TAN)
    const view = this.options.landscapeSky?.() !== undefined ? shortLandscapeOrbitView(pose) : plain
    const inset = Math.min(0.3, Math.max(0, this.options.topInset?.() ?? 0) / Math.max(1, height))
    const frame = this.options.frame?.() ?? [0.5, lobbyFrameY(width, height), 1 - inset]
    const halfShort = Math.min(width, height) * frame[2] / 2, frameY = height * (1 - frame[1]), cx = width * frame[0]
    const sunZ = Math.max(0.001, -dot(view.eye, view.forward))
    const sunY = frameY + dot(view.eye, view.up) / (sunZ * view.tan) * halfShort
    const discs: WordmarkDisc[] = []
    for (let i = 0; i < Math.min(MAX, orbits.length); i++) {
      const shown = arrival[i] ?? 1
      if (shown < 0.3) continue
      const delta = sub(orbits[i].position, view.eye), depth = dot(delta, view.forward)
      if (depth <= 0) continue
      const scale = halfShort / (depth * view.tan), radius = Math.max(1e-3, orbits[i].radius * shown) * scale
      const x = cx + dot(delta, view.right) * scale, y = frameY - dot(delta, view.up) * scale
      if (x + radius > 0 && x - radius < width && y + radius > 0 && y - radius < height) discs.push({ x, y, radius })
    }
    const anchor = lobbyDetailsWordmarkY(wordmarkOverviewAnchor(usableTop, sunY, discs, box.height), 0, usableTop, box.height)
    const cw = this.canvas.width, ch = this.canvas.height, sx = cw / Math.max(1, width), sy = ch / Math.max(1, height)
    const minSide = Math.min(cw, ch) * frame[2]
    const screen = { x: ((box.x + box.width / 2) * sx - frame[0] * cw) / minSide * 2, y: (ch - (box.y + box.height / 2) * sy - frame[1] * ch) / minSide * 2, unit: box.height * sy / minSide * 2 }
    const base = raisePlacement(placeWordmark(mode, plain, screen, system), correction)
    return wordmarkRiseToViewY(base, view, (frameY - anchor) / halfShort * view.tan, ASPECT, this.markSamples)
  }
  private overviewMarkAnchor?: number
  private overviewMarkWidth = 0
  private overviewMarkHeight = 0
  private markBox: WordmarkBox | null | undefined
  private readonly markSamples = new Float64Array(36)
  private wordmarkDiscs(places: readonly OrbitPlace[], arrival: Float32Array, view: ReturnType<typeof poseView>, halfShort: number): WordmarkDisc[] {
    const width = this.hostWidth, height = this.hostHeight
    const visible = ({ x, y, radius }: WordmarkDisc) =>
      radius > 0 && x + radius > 0 && x - radius < width && y + radius > 0 && y - radius < height
    // The landscape rail displaces globes after the mark has been placed. Use its last drawn screen.
    if (this.landscapeLens > 0 && this.overviewMarkWidth === width && this.overviewMarkHeight === height && this.screen.length) {
      const panChange = this.detailsPanShown - this.screenDetailsPan
      const discs = this.screen.filter(disc => disc.visible)
      return (panChange === 0 ? discs : discs.map(disc => ({ ...disc, y: disc.y - panChange }))).filter(visible)
    }
    const discs: WordmarkDisc[] = []
    const cx = width * this.framing[0], cy = height * (1 - this.framing[1])
    for (let i = 0; i < Math.min(MAX, places.length); i++) {
      const shown = arrival[i] ?? 1
      if (shown < 0.3) continue
      const delta = sub(places[i].position, view.eye)
      const depth = dot(delta, view.forward)
      if (depth <= 0) continue
      const scale = halfShort / (depth * view.tan)
      const disc = { x: cx + dot(delta, view.right) * scale, y: cy - dot(delta, view.up) * scale,
        radius: Math.max(1e-3, places[i].radius * shown) * scale }
      if (visible(disc)) discs.push(disc)
    }
    return discs
  }
  /**
   * The wordmark in space (lobby.wordmark above 0): where it stands this frame, seen from a
   * rig that trails the camera, how large it is on screen, and whether it is still moving
   * (the rig catching up, or the fade in), which keeps frames coming.
   */
  private stepMark(elapsed: number, still: boolean, view: ReturnType<typeof poseView>, usableTop: number, orbits: readonly OrbitPlace[], arrival: Float32Array, framingSettled: boolean): { mode: number; placement: ReturnType<typeof placeWordmark> | null; box?: WordmarkBox; pixelsPerUnit: number; cssPixelsPerUnit: number; opacity: number; wipe: number; moving: boolean; layout: { box: PixelRect; level: number } | undefined } {
    const sunZ = Math.max(0.001, -(view.eye[0] * view.forward[0] + view.eye[1] * view.forward[1] + view.eye[2] * view.forward[2]))
    const sunScreenY = -(view.eye[0] * view.up[0] + view.eye[1] * view.up[1] + view.eye[2] * view.up[2]) / (sunZ * view.tan)
    const halfShort = Math.min(this.hostWidth, this.hostHeight) * this.framing[2] / 2
    const frameY = this.hostHeight * (1 - this.framing[1])
    const overview = this.chosen < 0 && !this.flight && !this.diving && this.dive === 0
    const study = import.meta.env.DEV && overview ? getWordmarkStudy() : null
    const previousStudy = this.markStudyBlend
    if (import.meta.env.DEV && this.markStudyActive) {
      this.markStudyBlend = stepWordmarkStudy(previousStudy, study, elapsed, this.reduced.matches)
    }
    const studyMoving = previousStudy !== this.markStudyBlend
    const mode = study || (overview && this.markStudyActive) ? 7 : placementOf(wordmarkPlacement.value), layout = this.options.logo?.()
    // Whether wordmarkDiscs below reads the short landscape rail's drawn globes (the layout drawn last frame at this size).
    const railDiscs = this.landscapeLens >= 1 && this.overviewMarkWidth === this.hostWidth && this.overviewMarkHeight === this.hostHeight && this.screen.length > 0
    const discs = overview || mode >= 4 ? this.wordmarkDiscs(orbits, arrival, view, halfShort) : []
    const pan = overview ? this.detailsPanShown : 0
    const markHeight = layout?.box.height ?? 0
    // Track the unpanned midpoint, then apply half of the pan already drawn on the globes.
    const goalAnchor = wordmarkOverviewAnchor(usableTop - pan, frameY - sunScreenY * halfShort, discs, markHeight) + pan
    const dragging = this.drag !== null || this.pointers.size > 0
    let anchorMoving = false
    if (overview) {
      const resized = this.overviewMarkWidth !== this.hostWidth || this.overviewMarkHeight !== this.hostHeight
      this.overviewMarkWidth = this.hostWidth; this.overviewMarkHeight = this.hostHeight
      // While returning from a world (`this.returningHome`), overviewMarkRise is solved directly at
      // the destination pose; chasing mid-return planet discs or an off-axis sun would poison
      // overviewMarkAnchor and push --lobby-wordmark-center off-screen (#791).
      if (!this.returningHome) {
        this.overviewMarkAnchor = resized || this.overviewMarkAnchor === undefined ? goalAnchor
          : followWordmarkAnchor(this.overviewMarkAnchor, goalAnchor, elapsed, dragging, this.reduced.matches)
        anchorMoving = !dragging && this.overviewMarkAnchor !== goalAnchor
      }
    }
    const anchor = lobbyDetailsWordmarkY(this.overviewMarkAnchor ?? goalAnchor, pan, usableTop, markHeight)
    if (overview && !this.returningHome) this.options.onWordmarkAnchor?.(anchor)
    const none = { mode: 0, placement: null, pixelsPerUnit: 0, cssPixelsPerUnit: 0, opacity: 0, wipe: 1, moving: anchorMoving, layout }
    if (mode !== this.markMode) { this.markMode = mode; this.markStart = null; this.markRig.pose = null; this.markWipe = NaN; this.wake = 2 }
    // The name in space needs only the field's shader to have built. Without it (the device's
    // WebGL2 cannot compile or link it) the flat vector mark stands in, and the reason is kept
    // in the startup diagnostics. Neither time nor precision decides this: an 8-bit field
    // draws the name as well (wordmarkField.ts), and a slow bake is a one-off cost.
    const field = this.logo?.distanceField
    if (mode > 0 && this.canvas && !field?.ok) noteWordmarkFallback(!this.logo ? 'the lobby logo could not start (WebGL2 shader failed)' : 'the wordmark field shader failed to build')
    if (mode <= 0 || !field?.ok || !layout || !this.canvas) return none
    const goal = { yaw: this.yaw, pitch: this.pitch, reach: this.reach, target: [...this.target] as [number, number, number] }
    const held = still || this.reduced.matches
    // During a return the rig keeps up with the view exactly: trailing it, the name would lag
    // its place as it fades in at the end of the swing.
    const rigMoving = this.markRig.step(goal, elapsed, held || this.returnTo !== null)
    // The HTML logo box, in the shader's q units.
    const sx = this.canvas.width / Math.max(1, this.hostWidth), sy = this.canvas.height / Math.max(1, this.hostHeight)
    const minSide = Math.min(this.canvas.width, this.canvas.height) * this.framing[2], box = layout.box
    const fx = (box.x + box.width / 2) * sx, fy = this.canvas.height - (box.y + box.height / 2) * sy
    const screen = { x: (fx - this.framing[0] * this.canvas.width) / minSide * 2, y: (fy - this.framing[1] * this.canvas.height) / minSide * 2, unit: box.height * sy / minSide * 2 }
    // The system's size, out to the far edge of the outermost world: what the in-system placements are sized by.
    const system = Math.max(...orbits.map(p => p.reach + p.radius), INNER)
    const outer = orbits.reduce<OrbitPlace | undefined>((best, p) => p.path && (!best || best.orbit < p.orbit) ? p : best, undefined)
    // A panel open: the name eases up and a little smaller (liftPlacement), and back on close.
    const liftGoal = this.markLift > 0 ? 1 : 0
    // (Not `held`: behind a panel the galaxy holds still, and the name must still glide there.)
    if (this.reduced.matches) {
      this.liftShown = liftGoal
      this.liftSpring = c2Rest(liftGoal)
    } else {
      let ls = this.liftSpring ?? c2Rest(this.liftShown)
      if (Math.abs(ls.value - this.liftShown) > 1e-3) ls = c2Rest(this.liftShown)
      if (c2Settled(ls, liftGoal, 0.001, 0.004)) {
        this.liftShown = liftGoal
        this.liftSpring = c2Rest(liftGoal)
      } else {
        ls = c2SpringStep(ls, liftGoal, 7.5, Math.min(0.25, Math.max(0, elapsed)))
        this.liftShown = Math.max(0, Math.min(1, ls.value))
        this.liftSpring = ls
      }
    }
    const lift = this.liftShown * this.liftShown * (3 - 2 * this.liftShown)
    const markView = poseView(this.markRig.pose!, VIEW_TAN)
    const correction = mode === 7 && outer ? this.restMarkRise(system, outer) : 0
    // The name stands at its resting height whatever the view's side of the plane (issue 446): it no longer
    // slides down to the plane and back up. It goes and comes by its dissolve alone (the wipe below).
    const base = raisePlacement(placeWordmark(mode, markView, screen, system), correction)
    // The name stands at a height above the sun found at the overview's rest view, and keeps it
    // in the world elsewhere (#747, the owner: "positioning the logo in actual world place relative
    // to the central Sun"): tilting down carries it up and out with the planets, and a selected
    // world's flatter view sees it where it stands. Only at rest is the height solved again.
    // Kept current while a sheet lifts the name too: frameName can change the tilt under a sheet,
    // and a rise left from before it made the name jump when the sheet closed (#758).
    // After a rotation with a world's card open, the height is solved once for the new layout, as at
    // rest (layoutRestRise), then held in the world like any other: the portrait height stood the name
    // some 360 px above a landscape screen (#747).
    if (this.selectedBiome === undefined) this.markRiseLayoutStale = false
    else if (this.markRiseLayoutStale && overview && !lift && halfShort > 0) {
      const rail = this.options.landscapeSky?.() !== undefined
      // The selection's own framing ease (frameName or easeTo, or one waiting for the tap's finger to lift)
      // still tilting the view to the selected pitch: wait for it to land rather than read the moving
      // pitch as the player's. An ease to another pitch, a yaw-only turn and a drag (which drops the
      // pending ease) do not wait.
      const ease = this.returnTo?.framing ? this.returnTo.to : this.pendingEase
      const tilting = ease !== undefined && this.selectionPose !== undefined &&
        Math.abs(ease.pitch - this.selectionPose.pitch) < 1e-3 && Math.abs(this.pitch - ease.pitch) >= 1e-3
      const automatic = !dragging && this.selectionPose !== undefined && Math.abs(this.pitch - this.selectionPose.pitch) < 1e-3
      if (rail && tilting) {
        // Held stale until the tilt lands; the readiness below is checked again then.
      } else if (automatic && rail) {
        // Into the short landscape rail with the automatic view: the overview's own height would stand
        // the name among the rail's globes, where their wipe dissolves it. Solve it once in the drawn
        // layout instead, by the overview's anchor rule against the rail's drawn globes and this frame's
        // anchor (not the eased one), on the first frame the rail has drawn at the new size with the
        // framing settled (its ease done; the goal may still creep as the view follows the formation).
        if (railDiscs && framingSettled) {
          this.markRiseLayoutStale = false
          const target = (frameY - lobbyDetailsWordmarkY(goalAnchor, pan, usableTop, markHeight)) / halfShort * view.tan
          this.overviewMarkRise = wordmarkRiseToViewY(base, view, target, ASPECT, this.markSamples)
        }
      } else {
        this.markRiseLayoutStale = false
        this.overviewMarkRise = this.layoutRestRise(mode, layout.box, system, correction, usableTop, orbits, arrival)
      }
    }
    const atRest = !dragging && this.selectedBiome === undefined && !this.returnTo &&
      Math.abs(this.pitch - (this.overviewHome?.pitch ?? REST.pitch)) < 0.02
    if (overview && halfShort > 0) {
      if (this.returningHome) {
        // Solve the resting rise at the return destination pose rather than holding a stale
        // pre-exit rise, so the fading-in wordmark never snaps when returningHome settles (#791).
        this.overviewMarkRise = this.layoutRestRise(mode, layout.box, system, correction, usableTop, orbits, arrival, this.returnTo!.to)
      } else if (atRest || this.overviewMarkRise === 0 || lift > 0) {
        const target = (frameY - anchor) / halfShort * view.tan
        this.overviewMarkRise = wordmarkRiseToViewY(base, view, target, ASPECT, this.markSamples)
      }
    }
    // Aim the lifted name in the view it is drawn and measured in. In short landscape that is the
    // orbit lens (shortLandscapeOrbitView), not the rig's plain view: aimed in the plain view, the
    // name landed hundreds of pixels above the screen whenever a sheet opened (#758).
    const rise = this.overviewMarkRise + this.seatLiftShown
    const rest = raisePlacement(base, rise)
    const lifted = this.aimLift(liftPlacement(raisePlacement(base, rise * (1 - lift)), lift), view, lift, lift > 0 && lift < 1 ? this.markTop(rest, view) : undefined)
    const placement = import.meta.env.DEV && this.markStudyActive
      ? this.studyMarkPlacement(lifted, markView, view, lift, system, correction)
      : lifted
    const projectedBox = mode >= 4 ? this.projectMarkBox(placement, view) : undefined
    // Ease the tilt trigger in both directions. Globe approach still responds on the live projection.
    const tiltWipe = projectedBox ? lobbyWordmarkWipe(placement, view, sunScreenY) : 1
    this.markWipe = chaseWipe(this.markWipe, tiltWipe, elapsed, held)
    // Globes keep clear of the part the plane dissolve still draws, by its own eased wipe (whole
    // when a study turns the plane dissolve off), never this combined wipe.
    const planeDrawn = import.meta.env.DEV ? mix(1, this.markWipe, this.markStudyBlend.dissolve) : this.markWipe
    const wipe = projectedBox ? Math.min(this.markWipe, wordmarkGlobeWipe(projectedBox, discs, wordmarkDrawnShare(planeDrawn))) : 1
    this.markFrame = { mode, screen, system, correction }
    const now = this.present.now
    if (this.markStart === null) this.markStart = held ? now - 1e6 : now
    // The opening and a return carry their own fade (opening.ts); otherwise (a placement
    // changed, the context restored) the same curve runs from the first frame here.
    const opacity = this.opening || (this.returnTo && !this.returnTo.framing) || this.returning !== null ? 1 : wordmarkFade((now - this.markStart) / 1000)
    return { mode, placement, box: projectedBox, pixelsPerUnit: box.height * sy * 1.1, cssPixelsPerUnit: box.height * 1.1,
      opacity, wipe, moving: studyMoving || rigMoving || anchorMoving || this.markWipe !== tiltWipe || opacity < 1 || this.liftShown !== liftGoal, layout }
  }
  private studyMarkPlacement(p: Placement, rig: ReturnType<typeof poseView>, live: ReturnType<typeof poseView>, lift: number, system: number, correction: number): Placement {
    const { depth, facing } = this.markStudyBlend
    // Deepen about a stable reference: the resting view's tilt and reach at the mark's own heading,
    // not the live camera, so a tilt or drag never pulls the distant mark along (#747). The heading
    // is the mark's, so it keeps its place above the Sun as the view turns, as at depth 1.
    const resting = this.freshPose(), heading = this.markRig.pose?.yaw ?? this.yaw
    const anchorView = poseView({ yaw: heading, pitch: resting.pitch, reach: resting.distance, target: [0, 0, 0] }, VIEW_TAN)
    const distant = deepenWordmark(p, anchorView.eye, depth)
    const rest = this.restMarkCache?.view
    if (!rest || facing === 0 || lift >= 1) return distant
    // Keep the corrected shape at the resting view. Follow the change in the live camera's
    // elevation around the same horizontal axis, fading the extra tilt out for panel lift.
    const reference = raisePlacement(placeWordmark(7, rest, { x: 0, y: 0, unit: 1 }, system), correction + this.overviewMarkRise * (1 - lift))
    const neutral = wordmarkCameraElevation(reference, rest.eye)
    const elevation = wordmarkCameraElevation(distant, live.eye)
    return pitchWordmark(distant, Math.max(-1.25, Math.min(1.25, neutral - elevation)) * facing * (1 - lift))
  }
  private restMarkCache?: { key: string; rise: number; view: ReturnType<typeof poseView> }
  /** Solve once in the arrival view so a camera drag cannot pin the name to the screen. */
  private restMarkRise(system: number, outer: OrbitPlace): number {
    const key = [system, outer.sweepOrbit ?? outer.orbit, this.hostWidth, this.hostHeight,
      this.overviewHome?.yaw, this.overviewHome?.pitch, this.overviewZoomScale,
      lobbyZoom.value, lobbyZoomPortrait.value, wordmarkSize.value, wordmarkCurvature.value].join(',')
    if (this.restMarkCache?.key === key) return this.restMarkCache.rise
    const pose = this.freshPose()
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, VIEW_TAN)
    const base = placeWordmark(7, view, { x: 0, y: 0, unit: 1 }, system, false, wordmarkRise.def.default)
    // Keep the mark's foot anchored flush on the y = 0 galactic plane (minRise) so the
    // holographic dissolve always runs directly along the horizontal planet/sun line at pitch = 0
    // on both desktop (1440x900) and portrait phone (390x844) across all 8 worlds (#466, #472),
    // without sliding vertically (#446).
    const markSize = base.shape.kind !== 0 ? base.shape.size : Math.hypot(base.up[0], base.up[1], base.up[2])
    const rise = (0.5 + MARK_PLANE_FEATHER - wordmarkRise.def.default) * markSize
    this.restMarkCache = { key, rise, view }
    return rise
  }
  /** For checks: the in-space wordmark's opacity as last drawn (0 when hidden). */
  markShown = 0
  /** For tests and screenshots: the in-space wordmark's state. */
  private markView: { eye: Vec; forward: Vec; right: Vec; up: Vec; tan: number } | null = null
  private markPlaced: ReturnType<typeof placeWordmark> | null = null
  /** The inputs stepMark last placed the name from, for wordmarkEdges' prediction. */
  private markFrame: { mode: number; screen: { x: number; y: number; unit: number }; system: number; correction: number } | null = null
  /** 1 while a lobby panel is open: the name moves up and a little smaller to stand over it (LobbySheet). */
  markLift = 0
  /** The eased lift drawn this frame, 0 to 1; 1 when the name has finished moving. */
  liftShown = 0
  /**
   * The lifted name raised further, so its top stands at liftTop() (CSS px from the host's top),
   * in proportion to `lift`. A tall viewport can require lowering the smaller name to that line.
   */
  private aimLift(p: Placement, v: ReturnType<typeof poseView>, lift: number, restTop?: number): Placement {
    const liftTop = lift > 0 ? this.options.liftTop?.() : undefined
    if (liftTop === undefined) return p
    // Part way, the top eases on screen from where the name rests to the lift line and the solved
    // raise applies in full. Easing the raise in world units instead swung the name above the
    // screen part way through in the short landscape lens (#758).
    const goal = restTop === undefined ? liftTop : restTop + (liftTop - restTop) * lift
    const top = (q: Placement) => this.markTop(q, v)
    // A few Newton steps: the perspective makes the rise slightly non-linear, and the slope
    // stays strictly positive as d increases, so it converges cleanly from either side of goal.
    let d = 0, y = top(p)
    if (Math.abs(y - goal) < 0.05) return p
    const eps = Math.max(0.2, Math.sqrt(p.up[0] * p.up[0] + p.up[1] * p.up[1] + p.up[2] * p.up[2]) * 0.2)
    for (let i = 0; i < 8 && Math.abs(y - goal) > 0.5; i++) {
      const y1 = top(raisePlacement(p, d + eps))
      const slope = (y - y1) / eps
      if (!(slope > 1e-4)) break
      d += (y - goal) / slope
      y = top(raisePlacement(p, d))
    }
    return raisePlacement(p, restTop === undefined ? d * lift : d)
  }
  /** The drawn top of the name on screen, CSS px: the star stands above the letters' top line by MARK_STAR of their height. */
  private markTop(q: Placement, v: ReturnType<typeof poseView>): number {
    const t = Math.min(...this.projectLine(q, v, 0.5, 6).map(pt => pt[1])), b = Math.max(...this.projectLine(q, v, -0.5, 6).map(pt => pt[1]))
    return t - (b - t) * MARK_STAR
  }
  /** A line across the name (`along` from -0.5 bottom to 0.5 top) on screen, CSS px of the host. */
  private projectLine(p: Placement, v: ReturnType<typeof poseView>, along: number, steps: number): [number, number][] {
    const width = this.hostWidth, height = this.hostHeight, short = Math.min(width, height) * this.framing[2]
    return Array.from({ length: steps + 1 }, (_, i): [number, number] => {
      const w = surfacePoint(p, (i / steps - 0.5) * ASPECT, along), d = sub(w, v.eye), z = Math.max(0.001, dot(d, v.forward))
      return [width * this.framing[0] + dot(d, v.right) / (z * v.tan) * short / 2, height * (1 - this.framing[1]) - dot(d, v.up) / (z * v.tan) * short / 2]
    })
  }
  /** Where the in-space wordmark is on screen now, in CSS pixels of the host (its bounding box), or null. */
  wordmarkScreenBox(): { x: number; y: number; width: number; height: number } | null {
    if (this.markBox !== undefined) return this.markBox
    const p = this.markPlaced, view = this.markView
    if (!p || !view) return this.markBox = null
    return this.markBox = this.projectMarkBox(p, view)
  }

  private projectMarkBox(p: Placement, view: ReturnType<typeof poseView>): WordmarkBox {
    const width = this.hostWidth, height = this.hostHeight
    const scale = Math.min(width, height) * this.framing[2] / (2 * view.tan)
    const cx = width * this.framing[0], cy = height * (1 - this.framing[1])
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
    for (let edge = -1; edge <= 1; edge += 2) {
      for (let i = 0; i <= 8; i++) {
        const d = sub(surfacePoint(p, (i / 8 - 0.5) * ASPECT, edge / 2), view.eye)
        const k = scale / Math.max(0.001, dot(d, view.forward))
        const x = cx + dot(d, view.right) * k, y = cy - dot(d, view.up) * k
        left = Math.min(left, x); right = Math.max(right, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y)
      }
    }
    return { x: left, y: top, width: right - left, height: bottom - top }
  }
  /**
   * The in-space wordmark's top, middle and bottom lines on screen, left to right, `steps` + 1
   * points each, in CSS pixels of the host. The wordmark stands on a cylinder round the sun, so
   * these are arcs: the lobby's panels bend on the same cylinder (LobbySheet.ts). Null when
   * the name is not in space. While frameName's ease runs these are where the name will land,
   * unless `now`.
   */
  wordmarkEdges(steps = 8, now = false): { top: [number, number][]; middle: [number, number][]; bottom: [number, number][] } | null {
    let p = this.markPlaced, v = this.markView
    if (!p || !v) return null
    // While frameName eases the view, where the name will stand when it lands: a sheet opened
    // from far above is laid out once under the name's place, not dragged down after it.
    const r = this.returnTo, f = this.markFrame
    if (r?.framing && f && !now) {
      const landing = { yaw: r.to.yaw, pitch: r.to.pitch, reach: r.to.distance, target: [0, 0, 0] as Vec }
      // The name is placed from the plain view and drawn through the short landscape lens, as in stepMark.
      const rig = poseView(landing, VIEW_TAN)
      v = this.landscapeLens > 0 ? shortLandscapeOrbitView(landing, this.landscapeLens) : rig
      const lift = this.markLift > 0 ? 1 : 0
      p = this.aimLift(liftPlacement(raisePlacement(placeWordmark(f.mode, rig, f.screen, f.system), f.correction), lift), v, lift)
      if (import.meta.env.DEV && this.markStudyActive) p = this.studyMarkPlacement(p, rig, v, lift, f.system, f.correction)
    }
    const width = this.hostWidth, height = this.hostHeight, short = Math.min(width, height) * this.framing[2]
    const line = (along: number) => Array.from({ length: steps + 1 }, (_, i): [number, number] => {
      const w = surfacePoint(p, (i / steps - 0.5) * ASPECT, along), d = sub(w, v.eye), z = Math.max(0.001, dot(d, v.forward))
      return [width * this.framing[0] + dot(d, v.right) / (z * v.tan) * short / 2, height * (1 - this.framing[1]) - dot(d, v.up) / (z * v.tan) * short / 2]
    })
    return { top: line(0.5), middle: line(0), bottom: line(-0.5) }
  }
  wordmarkStats() { const f = this.logo?.distanceField; return { mode: this.markMode, fieldDensity: f?.density ?? 0, fieldBakes: f?.bakes ?? 0, fieldBakeMs: f?.lastBakeMs ?? 0, rig: this.markRig.pose } }
  /** Fly to a world, as a tap on it does. */
  choose(id: string): void { this.pinned = undefined; this.handled = performance.now();
    this.wake = 2; const index = this.options.worlds.findIndex(world => world.id === id)
    if (index < 0 || index >= MAX) return
    // Without a context there is no flight to wait for: arrive at once.
    if (!this.gl) { this.options.onArrive(id); return }
    this.chosen = index; this.arriving = 0; this.arrived = false; this.settleTilt()
    // The name goes the way it came, from this instant: see leavingMark.
    clearOpeningCue(); this.leaving ??= this.present.now; this.returning = null; this.opening = null; this.chrome(null)
    // Settle on the lit side, a quarter turn off the sun, on whichever side the view is now.
    const at = this.places()[index].position, sun = Math.atan2(-at[0], -at[2])
    const settle = approach(sun, this.spin(index, at), this.yaw); this.facing = settle.facing; this.facingSide = settle.side
    // Its full-size map, ahead of anything else waiting, for the close view and the dive.
    const world = this.options.worlds[index]
    if (!world.forming) this.request(world, CLOSE, true)
  }
  private padButtons: boolean[] = []
  private focusIndex = -1
  /** The view controls are active only on the unobstructed galaxy. */
  private get controllable(): boolean { return this.active && this.backdrop === 1 && !this.flight && this.chosen < 0 }
  private orbit(x: number, y: number, zoom: number): void { this.overviewInput = this.handled = performance.now(); this.cancelFollowSearch(); this.selectionManual = true
    // Keys and sticks move the aim; the view eases after it as it does after a finger.
    this.wake = 2; this.adopt()
    const yaw = this.swingYaw, pitch = this.swingPitch
    yaw.aim += x; yaw.aimSpeed = 0
    pitch.aim = Math.min(PITCH_HIGH, Math.max(PITCH_LOW, pitch.aim + y)); pitch.aimSpeed = 0
    this.distance = Math.min(this.farthest, Math.max(6, this.distance * Math.exp(zoom)))
  }
  /** Shown turn and tilt as last stepped: anything else that writes them is in control. */
  private shown = { yaw: NaN, pitch: NaN }
  /**
   * Take over the view as it is if something else moved it since the last step: a flight, the
   * settle round a chosen world, the first framing. Whatever was coasting stops, so the spring
   * never fights the camera's own moves.
   */
  private adopt(): void {
    if (this.yaw === this.shown.yaw && this.pitch === this.shown.pitch) return
    this.swingYaw = { aim: this.yaw, aimSpeed: 0, view: this.yaw, viewSpeed: 0 }
    this.swingPitch = { aim: this.pitch, aimSpeed: 0, view: this.pitch, viewSpeed: 0 }
    this.shown = { yaw: this.yaw, pitch: this.pitch }
  }
  /** Stop any coast; a tilt left past its limit still springs back onto it. */
  private settleTilt(): void { this.swingYaw.aimSpeed = 0; this.swingPitch.aimSpeed = 0 }
  private get swingResting(): boolean { return swingResting(this.swingYaw) && swingResting(this.swingPitch) }
  /** Step the view's spring and coast by the real time since the last frame. */
  private swing(elapsed: number, drift: boolean, restElapsed = elapsed): void {
    // While a card is open the view turns with the display formation by the orbit clock's own signed
    // change (#747), in place of the drift, so its framing holds as the worlds circle. Only where the
    // drift would run (no drag, held clock, opening or reduced motion), and never across a clock jump.
    // The clock is read every frame, the frames of an ease included: a frame's own time (at most a
    // quarter second) is never a jump, however long the ease ran.
    const clockStep = this.orbitClock - (this.followClock ?? this.orbitClock)
    this.followClock = this.orbitClock
    const jump = Math.abs(clockStep) >= 1
    if (jump && this.selectedBiome !== undefined) this.cancelFollowSearch()
    const following = drift && this.followSelected && this.selectionPose !== undefined && this.selectedBiome !== undefined && this.displayFormation()
    // The slow turn to the seat rides on the formation's turn (#1030): the same places it reaches,
    // an ease's two ends included, so nothing else has to know of it. It rests with the orbits
    // (motionScale), and after the card closes it only brakes to a stop.
    let seatStep = 0
    const glide = this.seatGlide
    if (glide && !(selectSeatSpeed.value > 0)) this.seatGlide = null
    else if (glide && drift && !jump) {
      const step = seatGlideStep(glide.remaining, glide.speed, selectSeatSpeed.value * LOBBY_FOLLOW_RATE, selectSeatEase.value, Math.min(0.25, elapsed) * this.motionScale)
      glide.remaining -= step.turn; glide.speed = step.speed; seatStep = step.turn
      if (glide.remaining === 0 && step.speed === 0) this.seatGlide = null
      this.wake = 2
    }
    const followTurn = (following && !jump ? -LOBBY_FOLLOW_RATE * clockStep : 0) + seatStep
    // An ease into or within the selected view turns with the formation as well: both of its ends move
    // by the same turn, so the view's turn beyond the formation's stays between its two ends throughout.
    // So does an ease still waiting for the tap's finger to lift (pendingEase), so it does not undo the
    // turn the view followed while the finger was down.
    const ease = this.returnTo
    if (followTurn !== 0 && ease?.framing) {
      ease.from.yaw += followTurn; ease.to.yaw += followTurn
      if (ease.spring) ease.spring.yaw.value += followTurn
    }
    if (followTurn !== 0 && this.pendingEase) this.pendingEase = { ...this.pendingEase, yaw: this.pendingEase.yaw + followTurn }
    // Returning to the fresh-load view after leaving a world writes the view itself.
    if (this.stepReturn(elapsed)) return
    // A flight or the settle round a chosen world writes the view itself; adopt() hands it over.
    this.adopt()
    // Left alone, the view drifts very slowly round, aim and view together.
    // (Held still with the orbits while a planet is being read: motionScale.)
    if (following) { this.swingYaw.aim += followTurn; this.swingYaw.view += followTurn }
    else if (drift) { const turn = 0.018 * Math.min(0.1, elapsed) * this.motionScale + seatStep; this.swingYaw.aim += turn; this.swingYaw.view += turn }
    const dt = Math.min(0.25, elapsed), held = this.drag !== null
    // Left alone on the whole system, the tilt settles to the resting view: aim and view
    // together, as the drift moves them, so the spring stays at rest and nothing fights.
    // Never under reduced motion, never round a chosen world, never while anything else moves.
    this.resting = false
    const idle = (performance.now() - this.handled) / 1000
    if (!this.reduced.matches && this.chosen < 0 && !this.flight && !held && this.pointers.size === 0 && this.backdrop === 1 && this.swingResting && this.opening === null) {
      // It settles on the arrival view (arrivalPose): the same tilt and distance every arrival lands on.
      const rest = this.freshPose(), home = rest.distance
      if (this.options.still?.()) {
        // Low-end devices: the quick exponential settle, snapping the last step, so they can idle.
        const tilt = restStep(this.swingPitch.view, idle, restElapsed, { ...REST_LOW, pitch: rest.pitch })
        if (tilt !== this.swingPitch.view) { this.swingPitch.aim = this.swingPitch.view = tilt; this.resting = true }
        const far = restStep(Math.log(this.distance), idle, restElapsed, { ...REST_LOW, pitch: Math.log(home), snap: 1e-3 })
        if (far !== Math.log(this.distance)) { this.distance = Math.exp(far); this.resting = true }
      } else if (idle >= returnDelay.value) {
        // The slow return (cameraRest.ts): tilt and zoom on one critically damped spring rate,
        // from rest, no overshoot; the heading is left where the player put it.
        const omega = returnOmega(returnTime.value), dt = Math.min(0.25, restElapsed)
        const [pitch, pitchSpeed] = springStep(this.swingPitch.view, this.restSpeed.pitch, rest.pitch, omega, dt)
        const [far, farSpeed] = springStep(Math.log(this.distance), this.restSpeed.zoom, Math.log(home), omega, dt)
        const done = Math.abs(pitch - rest.pitch) < 2e-4 && Math.abs(pitchSpeed) < 1e-4 && Math.abs(far - Math.log(home)) < 5e-4 && Math.abs(farSpeed) < 1e-4
        this.swingPitch.aim = this.swingPitch.view = done ? rest.pitch : pitch
        this.distance = done ? home : Math.exp(far)
        this.restSpeed = done ? { pitch: 0, zoom: 0 } : { pitch: pitchSpeed, zoom: farSpeed }
        this.resting = !done
      } else this.restSpeed = { pitch: 0, zoom: 0 }
    } else this.restSpeed = { pitch: 0, zoom: 0 }
    // Let go of the whole system and the tilt returns to the resting one at once, on the spin-down's
    // own time (pitchReturn times SWING.coast), so a diagonal flick's turn and tilt settle together.
    // Never while a finger is down, round a chosen world, behind a sheet or under reduced motion.
    if (!this.reduced.matches && !held && this.pointers.size === 0 && this.chosen < 0 && !this.flight && this.opening === null && this.backdrop === 1) {
      // Past a tilt limit too (a drag stretches it there): the limit's own spring and this pull the same way, toward rest.
      // With a world's card open the rest is its framed view (selectedWorldPose), not the overview's.
      const restPitch = this.selectedBiome !== undefined && this.selectionPose ? this.selectionPose.pitch : this.overviewHome?.pitch ?? REST.pitch
      this.swingPitch = pitchHome(this.swingPitch, dt, restPitch, pitchReturn.value * SWING.coast)
    }
    if (this.reduced.matches) {
      // No spring, coast or stretch: the view is where the finger or key put it, within limits.
      const pitch = Math.min(PITCH_HIGH, Math.max(PITCH_LOW, this.swingPitch.aim))
      this.swingYaw = { aim: this.swingYaw.aim, aimSpeed: 0, view: this.swingYaw.aim, viewSpeed: 0 }
      this.swingPitch = { aim: pitch, aimSpeed: 0, view: pitch, viewSpeed: 0 }
    } else if (!this.swingResting) {
      this.swingYaw = swingStep(this.swingYaw, dt, held)
      this.swingPitch = swingStep(this.swingPitch, dt, held, PITCH_LOW, PITCH_HIGH)
    }
    this.yaw = this.swingYaw.view; this.pitch = this.swingPitch.view
    this.shown = { yaw: this.yaw, pitch: this.pitch }
  }
  private key(event: KeyboardEvent): void {
    if (!this.controllable || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target
    if (target instanceof HTMLElement && (target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(target.tagName))) return
    const moves: Record<string, [number, number, number]> = {
      ArrowLeft: [-0.08, 0, 0], ArrowRight: [0.08, 0, 0],
      ArrowUp: [0, 0.06, 0], ArrowDown: [0, -0.06, 0],
      '+': [0, 0, -0.08], '=': [0, 0, -0.08], '-': [0, 0, 0.08],
    }
    const move = moves[event.key]
    if (move) { event.preventDefault(); this.orbit(...move) }
  }
  private controller(seconds: number): void {
    const pad = readGamepads().find(p => p?.connected && p.mapping === 'standard')
    if (!pad) { this.padButtons = []; return }
    const buttons = pad.buttons.map(button => button.pressed)
    const pressed = (index: number) => buttons[index] && !this.padButtons[index]
    if (this.controllable) {
      const axis = (index: number) => { const v = pad.axes[index] ?? 0; return Math.abs(v) > 0.18 ? v : 0 }
      const x = axis(0), y = axis(1), zoom = axis(3)
      if (x || y || zoom) this.orbit(x * seconds * 1.6, -y * seconds * 1.2, zoom * seconds)
      const count = Math.min(MAX, this.options.worlds.length)
      if (count && (pressed(14) || pressed(15) || pressed(4) || pressed(5))) {
        const next = pressed(15) || pressed(5)
        this.focusIndex = this.focusIndex < 0 ? (next ? 0 : count - 1) : (this.focusIndex + (next ? 1 : -1) + count) % count
        for (let tries = 0; tries < count - 1 && !this.screen.find(p => p.id === this.options.worlds[this.focusIndex].id)?.visible; tries++) this.focusIndex = (this.focusIndex + (next ? 1 : -1) + count) % count
        this.options.onFocus?.(this.options.worlds[this.focusIndex].id)
      }
      if (count && (pressed(0) || (this.twinScreen.length > 0 && pressed(2)))) {
        const index = this.focusIndex < 0 ? 0 : this.focusIndex, id = this.options.worlds[index].id
        if (pressed(0)) this.activate(id)
        else if (this.twinScreen.some(twin => twin.id === id)) this.options.onTwinAction?.(id, 'private')
      }
    }
    this.padButtons = buttons
  }
  /** Which world a pointer is over (on its disc, or just off it as a tap would pick), told to the labels when it changes. */
  private pointed: string | undefined
  /** The world whose detail card is open, if any. */
  private pinned: string | undefined
  private selectedBiome: string | undefined
  selectBiome(id: string | undefined): void {
    if (id === this.selectedBiome) return
    this.releaseRevealHold()
    if (id === undefined || this.selectedBiome === undefined) this.portraitBannerFit = undefined
    else if (this.portraitBannerFit) this.portraitBannerFit.targetTop = this.portraitBannerFit.appliedTop
    const previous = this.selectedBiome
    this.selectedBiome = id
    this.selectionManual = false
    this.wake = 2
    // Frame the selected world once, at selection (no per-frame correction), and go back on close.
    this.followSearch = null; this.followChoice = null; this.followCancelled = false; this.followRecheck = false
    // A turn to the last world's seat only brakes from here: closing the card leaves the view where
    // it is, and a switch turns again from there once the new world's seat is chosen.
    this.brakeSeatGlide()
    this.followAnchor = id !== undefined ? this.yaw + LOBBY_FOLLOW_RATE * this.orbitClock : null
    this.followSelected = id !== undefined
    if (id === undefined) { this.followPending = false; this.sceneBottomPending = false }
    if (id !== undefined) this.frameSelection()
    else if (previous !== undefined && (this.selectionPose || this.pendingEase)) {
      this.pendingEase = undefined
      this.selectionPose = undefined
      this.easeTo({ ...this.freshPose(), yaw: this.yaw })
    } else this.selectionPose = undefined
  }
  /**
   * Hold the open card's first reveal while the selected globe, still easing into its selected view,
   * is in the way of the card's drawn (lifted) top (#747). Only for an automatic portrait selection with
   * its ease under way and frames running; `release` is called once, from the frame loop, when the
   * selected globe's drawn limb clears that edge, or on any exit: the ease ends, the globe is not drawn,
   * manual control, another selection, a rotation, reduced motion, a hidden page or the lobby closing.
   * Returns false when nothing is held (the caller reveals at once).
   */
  holdFirstReveal(release: () => void): boolean {
    const id = this.selectedBiome
    const portrait = this.options.landscapeSky?.() === undefined && this.hostWidth <= 650 && this.hostHeight > this.hostWidth
    if (id === undefined || !portrait || this.reduced.matches || !this.active || (typeof document !== 'undefined' && document.hidden) || this.selectionManual) return false
    if (!this.returnTo?.framing && !this.pendingEase) return false
    this.releaseRevealHold()
    this.revealHold = { id, release }
    this.wake = 2
    return true
  }
  private releaseRevealHold(): void {
    const hold = this.revealHold
    this.revealHold = null
    hold?.release()
  }
  private stepRevealHold(places: readonly OrbitPlace[], view: ReturnType<typeof poseView>): void {
    const hold = this.revealHold
    if (!hold) return
    if (this.selectedBiome !== hold.id || this.selectionManual || this.followCancelled || this.reduced.matches) { this.releaseRevealHold(); return }
    const easing = Boolean(this.returnTo?.framing || this.pendingEase)
    const index = this.screen.findIndex(disc => disc.id === hold.id)
    if (index < 0 || !this.screen[index].visible) { this.releaseRevealHold(); return }
    const top = this.options.bannerDrawnTop?.()
    // Not measured yet: not known to be clear while the view still eases; the ease's end releases it.
    if (top === undefined) { if (!easing) this.releaseRevealHold(); return }
    const { project } = overviewProjection(view, { width: this.hostWidth, height: this.hostHeight, frame: this.framing })
    const disc = project(places[index].position, places[index].radius)
    if (!disc.visible || disc.y + disc.limb <= top || !easing) this.releaseRevealHold()
  }
  /** The worlds move as the plain display formation: no orbit study (World Clock or another) is shaping them. */
  private displayFormation(): boolean {
    if (this.lobbyMotionStudy?.orbit.active) return false
    return !this.options.worlds.some(world => { const id = bodyOf(world).id; return id !== undefined && getMotionStudy(id, 'orbit') !== null })
  }
  /** Manual camera input while a card is open: no heading choice for this selection after it. */
  private cancelFollowSearch(): void { this.followSearch = null; this.followFit = null; this.followPending = false; this.followRecheck = false; this.followCancelled = true; this.seatGlide = null }
  /** Let a turn to the seat run out: what is left becomes just the room it needs to stop gently. */
  private brakeSeatGlide(): void {
    const glide = this.seatGlide
    if (!glide) return
    const rate = selectSeatSpeed.value * LOBBY_FOLLOW_RATE
    if (!(rate > 0) || glide.speed === 0) { this.seatGlide = null; return }
    glide.remaining = Math.sign(glide.speed) * glide.speed * glide.speed / (2 * rate / Math.max(0.1, selectSeatEase.value))
  }
  /**
   * The turn of the view, rad, that would stand the open world at its nearer seat now (seatTurn),
   * or at its other one (seatOtherTurn): from its bearing round the Sun as the camera sees it. 0
   * with the seat off (lobby.select.seatSpeed).
   */
  private seatTurnNow(index: number, other = false): number {
    if (!(selectSeatSpeed.value > 0)) return 0
    const places = orbitLayout(this.options.worlds.map(bodyOf), this.orbitClock, false, 'lobby-display')
    // A moon is seated by its planet, so the seat does not swing with the moon's own month.
    const place = places[places[index]?.parent ?? index]
    if (!place) return 0
    return (other ? seatOtherTurn : seatTurn)(Math.atan2(place.position[0], place.position[2]) - this.yaw, selectSeatAngle.value)
  }
  /**
   * The seat this card's heading choice is centred on, and the heading the choice in flight starts
   * from, both as the view's heading beyond the formation's turn (yaw + LOBBY_FOLLOW_RATE x clock).
   * The first choice starts from the seat; a choice made again after a rotation starts from the
   * heading the view is turning to, and its turn still counts from the seat.
   */
  private followSeat = 0
  private followFrom = 0
  /** The other seat's heading for the choice in flight, the same measure; undefined when it is not tried. */
  private followOther: number | undefined = undefined
  /**
   * A rotation with a settled automatic choice (#747): the chosen pose was judged in the other layout. Check it
   * once in the new one and choose again, from the tap's own budget, only if it fails there. Never after manual
   * control, a clock jump or a study, under reduced motion, or while a choice is still pending.
   */
  private recheckOnRotation(): void {
    if (this.followCancelled || this.followPending || !this.followChoice || !this.followSelected) return
    if (this.selectedBiome === undefined || !this.selectionPose || this.reduced.matches || !this.displayFormation()) return
    this.followSearch = null; this.followFit = null
    this.followPending = true; this.followRecheck = true
  }
  /** The view's turn beyond the formation's since the tap, rad: what the one turn budget has spent. */
  private get followTurned(): number { return this.followAnchor === null ? 0 : this.yaw + LOBBY_FOLLOW_RATE * this.orbitClock - this.followAnchor }
  /**
   * The selected view's heading (#747): once its card has settled (framing still, the selection's ease
   * done, no drag, a running clock, motion allowed), followHeadingSearch runs a few candidates a frame
   * with the framing, compression, squeeze and card the frame draws with; then the view eases once to
   * the chosen turn and tilt, allowing for the formation's turn during the ease. A choice that would
   * hide the selected world stops the view from following.
   */
  private stepFollowSearch(fit: { lag: number; framing: Readonly<Vec>; compression: number; banner?: FollowBannerFit }, elapsed: number): void {
    if (!this.followPending || !this.selectionPose || this.selectedBiome === undefined) return
    if (!this.displayFormation()) { this.cancelFollowSearch(); return }
    if (this.reduced.matches || this.clockHold || this.drag || this.pointers.size > 0) return
    const landscape = this.options.landscapeSky?.() !== undefined
    const cardTop = landscape ? undefined : this.options.bannerDrawnTop?.()
    // The framing moving again (the card or the screen changed) makes a search in progress stale. A
    // framing that only creeps within the tolerance (an easing pan, a goal that drifts with the worlds)
    // does not: restarting on every such frame never let a phone's search finish.
    const scored = this.followSearch ? this.followFit : null
    // With a banner fit the search draws each moment's own fit, which turns with the view; what makes it
    // stale is a change of the fit's inputs (the card's fitting top, the frame, the pan), not of its result.
    const px = FOLLOW_FIT_TOLERANCE * this.hostHeight
    const fitMoved = (a: FollowBannerFit | undefined, b: FollowBannerFit | undefined) => (a === undefined) !== (b === undefined) ||
      (a !== undefined && b !== undefined && (a.frame.some((v, i) => Math.abs(v - b.frame[i]) > FOLLOW_FIT_TOLERANCE) ||
        Math.abs(a.top - b.top) > px || Math.abs(a.bannerTop - b.bannerTop) > px || Math.abs(a.pan - b.pan) > px ||
        (a.extent === undefined) !== (b.extent === undefined) || (a.extent ?? []).some((v, i) => Math.abs(v - b.extent![i]) > px)))
    const moved = fit.lag > FOLLOW_FIT_TOLERANCE || (scored !== null && (
      (scored.banner ? fitMoved(scored.banner, fit.banner) : fit.banner !== undefined ||
        scored.framing.some((v, i) => Math.abs(v - fit.framing[i]) > FOLLOW_FIT_TOLERANCE) ||
        Math.abs(scored.compression - fit.compression) > FOLLOW_FIT_TOLERANCE) ||
      (scored.cardTop === undefined) !== (cardTop === undefined) ||
      Math.abs((scored.cardTop ?? 0) - (cardTop ?? 0)) > px))
    if (this.followSearch && moved) { this.followSearch = null; this.followFit = null }
    if (!this.followSearch) {
      if (moved || this.returnTo || this.pendingEase) return
      const index = this.options.worlds.findIndex(world => world.id === this.selectedBiome)
      if (index < 0) { this.followPending = false; return }
      // A small steeper tilt only from the default flat one, never over a chosen lobby.select.pitch.
      const atDefault = Math.abs(selectPitch.value - selectPitch.def.default) < 1e-9 && Math.abs(this.pitch - selectPitch.value) < 1e-3
      // Scored at the framing's goal, the one the frame settles on and draws the lap with.
      this.followFit = { framing: [...fit.framing], compression: fit.compression, cardTop, banner: fit.banner }
      // The mark's half height, read once here (frameForBanner reads it each frame) for the modelled fit.
      const bannerFit = fit.banner ? { ...fit.banner, markHalf: (this.options.logo?.()?.box.height ?? 0) / 2,
        markAbove: landscape ? undefined : this.selectedMarkAbove(fit.banner.frame[2]) } : undefined
      // With the seat on, the headings tried are those round the seat, lobby.select.yawMax either
      // side of it, whatever the view has turned since the tap: the seat is the budget's centre.
      // After a rotation the heading checked first is the one the view is turning to.
      const seated = selectSeatSpeed.value > 0
      const ahead = !seated ? 0 : this.followRecheck ? this.seatGlide?.remaining ?? 0 : this.seatTurnNow(index)
      this.followFrom = this.yaw + ahead + LOBBY_FOLLOW_RATE * this.orbitClock
      if (!this.followRecheck) this.followSeat = this.followFrom
      // The first choice for a card may look round the other seat too (followSeatSearch). A choice
      // made again after a rotation keeps the seat already taken.
      const otherAhead = seated && !this.followRecheck && selectSeatOther.value > 0 ? this.seatTurnNow(index, true) : undefined
      this.followOther = otherAhead === undefined ? undefined : this.yaw + otherAhead + LOBBY_FOLLOW_RATE * this.orbitClock
      const input: FollowHeadingInput = {
        bodies: this.options.worlds.map(bodyOf), index, clock: this.orbitClock,
        pose: { yaw: this.yaw + ahead, pitch: this.pitch, distance: this.distance }, yawMax: selectYawMax.value,
        turned: seated ? this.followFrom - this.followSeat : this.followTurned,
        pitchMax: atDefault ? LOBBY_FOLLOW_MAX_PITCH : this.pitch, width: this.hostWidth, height: this.hostHeight,
        framing: fit.framing, compression: fit.compression, squeezeWidth: this.drawnSqueezeWidth, landscape, cardTop, bannerFit,
      }
      this.followSearch = this.followRecheck ? followRecheckSearch(input)
        : followSeatSearch(input, otherAhead === undefined ? undefined : this.yaw + otherAhead)
    }
    const started = performance.now()
    const budget = Math.min(FOLLOW_SEARCH_MAX_MS, Math.max(FOLLOW_SEARCH_MS, elapsed * 1000 * FOLLOW_SEARCH_SHARE))
    while (performance.now() - started < budget) {
      const step = this.followSearch.next()
      if (!step.done) continue
      this.followSearch = null; this.followFit = null
      const choice = step.value
      // The budget is spent from the tap: if the view has turned since the search began (a frame that
      // did not follow), choose again from here rather than exceed it.
      const seated = selectSeatSpeed.value > 0
      if (!seated && Math.abs(this.followTurned + choice.turn) > selectYawMax.value + 1e-9 && choice.turn !== 0) return
      this.followPending = false; this.followRecheck = false
      this.followChoice = choice
      this.followSelected = choice.selectedShown
      if (seated) {
        if (!choice.selectedShown) return
        // Chosen round the other seat: that seat is now this card's, and the turn is counted from it.
        if (choice.other && this.followOther !== undefined) this.followFrom = this.followSeat = this.followOther
        // The heading chosen stands `choice.turn` from the one the search started from. The view
        // has turned with the formation meanwhile, so the way there is read from where it is now,
        // and the turn is the slow one: it keeps whatever speed a turn before it still had.
        const remaining = this.followFrom + choice.turn - (this.yaw + LOBBY_FOLLOW_RATE * this.orbitClock)
        this.seatGlide = Math.abs(remaining) > 1e-6 || this.seatGlide?.speed ? { remaining, speed: this.seatGlide?.speed ?? 0 } : null
        if (Math.abs(choice.pitch - this.pitch) >= 1e-6) {
          this.selectionPose = { ...this.selectionPose, pitch: choice.pitch }
          this.easeTo({ yaw: this.yaw, pitch: choice.pitch, distance: this.distance })
        }
        return
      }
      if (!choice.selectedShown || (choice.turn === 0 && Math.abs(choice.pitch - this.pitch) < 1e-6)) return
      // The view has been following meanwhile, so the turn applies from where it is now; the ease
      // turns with the formation on its own (swing), so its end is the chosen turn exactly.
      const to = { yaw: this.yaw + choice.turn, pitch: choice.pitch, distance: this.distance }
      this.selectionPose = { ...this.selectionPose, pitch: choice.pitch }
      this.easeTo(to)
      return
    }
  }
  /**
   * Choose and ease to the view for the open card: on selection, on a switch, and when a framing
   * control changes (lobby.select.*), never from a planet's motion. With framing off, an open
   * card's view goes back to the overview tilt.
   */
  private frameSelection(): void {
    const id = this.selectedBiome
    if (id === undefined || !this.controllable) return
    if (selectFraming.value <= 0) {
      if (this.selectionPose) { this.selectionPose = undefined; this.easeTo({ ...this.freshPose(), yaw: this.yaw }) }
      return
    }
    const index = this.options.worlds.findIndex(world => world.id === id)
    if (index < 0) return
    const width = this.hostWidth, height = this.hostHeight
    const home = arrivalPose(this.options.worlds.map(bodyOf), width, height)
    const distance = home.distance * this.overviewZoomScale * selectZoom.value
    const places = orbitLayout(this.options.worlds.map(bodyOf), this.orbitClock, false, 'lobby-display')
    const landscape = this.options.landscapeSky?.() !== undefined
    // With motion on the plain formation, the heading is chosen once the card settles
    // (stepFollowSearch) and spends the whole turn budget there; this pose keeps the heading.
    // Under an orbit study (World Clock or another) the display paths are not what is drawn, so
    // the view keeps the player's heading; reduced motion keeps today's turn for a blocked world.
    const formation = this.displayFormation(), search = !this.reduced.matches && formation
    this.followSearch = null
    this.followPending = search
    this.followRecheck = false
    this.seatOpen = search && selectSeatSpeed.value > 0
    this.selectionPose = selectedWorldPose(places, index, { yaw: this.yaw, pitch: selectPitch.value, distance }, search || !formation ? 0 : selectYawMax.value,
      { width, height, frame: this.framing, landscape, squeeze: !landscape && width < height && portraitSqueeze.value > 0 })
    // Tell the host where the scene will end in the view being eased to, so the card is placed
    // once, before it shows, rather than moving when the ease lands.
    this.reportSceneBottom(this.selectionPose)
    // Where the card's fit can be computed, the first frame replaces this with the landing scene.
    this.sceneBottomPending = true
    this.easeTo(this.selectionPose)
  }
  /**
   * The lowest edge any orbit reaches in a pose (its whole lap: orbit motion never moves it), sent
   * to the host for the open card. From the chosen pose, never the live view, so a drag or a
   * planet's motion does not move the card; again only when the screen or its frame changes.
   */
  /**
   * A new selection's one first-open report (#747), from the render loop. Kept while the selection is
   * automatic and the screen keeps the portrait card layout; made once, with `landing` (the frame's goal
   * fit at the selected pose), as soon as the card's fitting top is measured. Dropped on leaving that
   * layout, deselecting or a manual camera move, and when the view rests before any measurement (its
   * resting report then stands in, as before). Returns whether it reported.
   */
  private settlePendingSceneBottom(eligible: boolean, landing: (() => { framing: Readonly<Vec>; compression: number }) | undefined): boolean {
    if (!this.sceneBottomPending) return false
    const pose = this.selectionPose
    if (!eligible || !pose || this.selectedBiome === undefined || this.selectionManual) { this.sceneBottomPending = false; return false }
    if (landing) {
      const { framing, compression } = landing()
      this.sceneBottomPending = false
      this.reportSceneBottom(pose, framing, compression)
      return true
    }
    if (!this.returnTo && !this.pendingEase) this.sceneBottomPending = false
    return false
  }
  private reportSceneBottom(pose: OverviewPose, framing: Readonly<Vec> = this.framing, compression = this.orbitCompression): void {
    const width = this.hostWidth, height = this.hostHeight
    const at = { ...pose, reach: pose.distance, target: [0, 0, 0] as Vec }
    const view = this.options.landscapeSky?.() !== undefined ? shortLandscapeOrbitView(at) : poseView(at, VIEW_TAN)
    const { project, sun } = overviewProjection(view, { width, height, frame: framing })
    // The lowest any globe actually reaches over a whole lap in this view (sampled from one set of
    // display paths), plus room for its name below it: static for the pose, so the card never
    // follows a planet and no planet later runs into it. The orbits' silhouette overstated this.
    const paths = orbitalPaths(this.options.worlds.map(bodyOf), false, 'lobby-display')
    let lowest = sun.y + sun.radius
    // A seated view turns with the worlds, so its lowest reach is the one its centring holds, not a
    // lap seen from one heading: the card, the Sun and the name then rest on the same figure (#1030).
    const held = this.options.landscapeSky?.() !== undefined ? undefined : this.seatedReach(framing[2], compression)
    if (held) lowest = sun.y + Math.max(sun.radius, held.below) + SCENE_LABEL_ROOM
    // Sampled finely enough that a globe's lowest moment is not missed between samples (#747: a
    // label reached 4 px into a phone card between 24 samples). Run only when the pose or screen changes.
    for (let k = 0; !held && k < SCENE_BOTTOM_SAMPLES; k++) for (const place of placesAt(paths, this.orbitClock + LOBBY_ORBIT_PERIOD * k / SCENE_BOTTOM_SAMPLES)) {
      const disc = project(place.position, place.radius)
      if (disc.visible) lowest = Math.max(lowest, sun.y + (disc.y - sun.y) * compression + disc.radius + SCENE_LABEL_ROOM)
    }
    this.sceneBottom = lowest
    this.sceneBottomKey = sceneBottomKeyOf(width, height, framing, compression)
    this.options.onSceneBottom?.(this.sceneBottom)
  }
  get pinnedWorld(): string | undefined { return this.pinned }
  pin(id: string): void {
    if (this.pinned === id) return
    this.pinned = id; this.wake = 2; this.pointAt(id)
  }
  /** Let the held card go. */
  unpin(): void { if (this.pinned !== undefined) { this.pinned = undefined; this.wake = 2; this.pointAt(undefined) } }
  private pointAt(id: string | undefined): void { const to = this.pinned ?? id; if (to !== this.pointed) { this.pointed = to; this.wake = 2; this.options.onPoint?.(to) } }
  private point(event: PointerEvent, caption?: string): void {
    // A mouse hovers; a finger only points while it is down. A drag is not pointing.
    if (event.pointerType !== 'mouse' && event.type !== 'pointerdown' && !this.pointers.has(event.pointerId)) return
    if (this.drag?.moved) { this.pointAt(undefined); return }
    if (this.drag?.caption) { this.pointAt(this.drag.target); return }
    const margin = event.pointerType === 'mouse' ? 6 : 16
    this.pointAt((caption ? undefined : this.twinTarget(event, margin))?.id ?? this.pointerTarget(event, margin, caption))
  }
  private twinTarget(event: PointerEvent, margin: number): ReturnType<typeof pickTwin> {
    if (this.skipped || !this.controllable || !this.options.onTwinAction || !this.twinScreen.length) return
    const box = this.canvas.getBoundingClientRect()
    return pickTwin(this.screen, this.twinScreen, this.sunScreen, event.clientX - box.left, event.clientY - box.top, margin, event.pointerType === 'touch')
  }
  private pointerTarget(event: PointerEvent, margin: number, caption?: string): string | undefined {
    const box = this.canvas.getBoundingClientRect()
    const skipped = this.skipped?.pointer === event.pointerId ? this.skipped : null
    return pickLobbyTarget(skipped?.screen ?? this.screen, skipped?.sun ?? this.sunScreen, event.clientX - box.left, event.clientY - box.top, margin, caption, sunPortal.value && this.controllable)
  }
  refreshCaptions(): void { this.wake = 2 }
  /** Draw and publish hit geometry in the same turn as a synchronous lobby layout change. */
  redrawNow(): void {
    if (!this.active || document.hidden) return
    this.wake = 2
    // Controller activation can change the card before this frame reads its new bounds.
    if (this.readingController) return
    cancelAnimationFrame(this.frame)
    this.loop(performance.now(), true)
  }
  activate(id: string, pointer = false): void { if (!this.options.onTap?.(id, pointer)) this.choose(id) }
  private down(event: PointerEvent, caption?: string): void {
    this.handled = performance.now()
    this.point(event, caption)
    try { this.canvas.setPointerCapture(event.pointerId) } catch {}
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (this.pointers.size === 1) {
      // A finger stops a coast where it is, and picks up a stretched tilt where it shows.
      this.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, caption, target: caption ? this.pointerTarget(event, 0, caption) : undefined }; this.adopt()
      const pitch = this.swingPitch; pitch.aim = pitch.view; pitch.aimSpeed = 0; this.swingYaw.aim = this.swingYaw.view; this.swingYaw.aimSpeed = 0
      const edge = pitch.aim > PITCH_HIGH ? PITCH_HIGH : pitch.aim < PITCH_LOW ? PITCH_LOW : pitch.aim
      this.pull = { pitch: edge + rubberPull(pitch.aim - edge), yaw: 0 }
      this.trail = [{ t: event.timeStamp, yaw: 0, pitch: this.pull.pitch }]
    }
    else if (this.pointers.size === 2) { const [a, b] = [...this.pointers.values()]; const pdx = a.x - b.x, pdy = a.y - b.y; this.pinch = Math.sqrt(pdx * pdx + pdy * pdy); this.drag = null; this.settleTilt() }
  }
  private move(event: PointerEvent): void {
    const point = this.pointers.get(event.pointerId); if (!point) return
    // A pointer that is down, not one merely passing over, counts as handling the view.
    this.wake = 2; this.handled = performance.now()
    const dx = event.clientX - point.x, dy = event.clientY - point.y; point.x = event.clientX; point.y = event.clientY
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()], pdx = a.x - b.x, pdy = a.y - b.y, gap = Math.sqrt(pdx * pdx + pdy * pdy)
      if (this.pinch > 0 && this.chosen < 0) {
        this.overviewInput = this.handled
        this.cancelFollowSearch(); this.selectionManual = true
        this.distance = Math.min(this.farthest, Math.max(6, this.distance * this.pinch / Math.max(1, gap)))
      }
      this.pinch = gap; return
    }
    if (!this.drag || this.drag.id !== event.pointerId) return
    const ddx = event.clientX - this.drag.x, ddy = event.clientY - this.drag.y
    if (ddx * ddx + ddy * ddy > 49) { if (!this.drag.moved) { this.cancelFollowSearch(); this.selectionManual = true } this.drag.moved = true }
    if (!this.drag.moved) return
    this.overviewInput = this.handled
    this.adopt()
    const yaw = this.swingYaw, pitch = this.swingPitch, turn = -dx * 0.006, tilt = dy * 0.005
    this.pull.pitch += tilt; this.pull.yaw += turn; yaw.aim += turn
    // Where the finger has been lately, for its speed when it lets go.
    this.trail.push({ t: event.timeStamp, yaw: this.pull.yaw, pitch: this.pull.pitch })
    while (this.trail.length > 2 && this.trail[1].t < event.timeStamp - 150) this.trail.shift()
    if (this.reduced.matches) this.pull.pitch = Math.min(PITCH_HIGH, Math.max(PITCH_LOW, this.pull.pitch))
    pitch.aim = softLimit(this.pull.pitch, PITCH_LOW, PITCH_HIGH)
  }
  private up(event: PointerEvent, tap: boolean): void { this.handled = performance.now(); if (event.pointerType !== 'mouse') this.pointAt(undefined);
    this.pointers.delete(event.pointerId)
    const drag = this.drag; if (!drag || drag.id !== event.pointerId) { if (this.skipped?.pointer === event.pointerId) this.skipped = null; return }
    this.drag = null
    // Let go: the aim coasts at the finger's speed, faded if the finger had paused. Past a
    // tilt limit it springs back instead. Reduced motion has no coast.
    if (drag.moved && !this.reduced.matches) {
      const at = event.timeStamp, pitch = this.swingPitch
      const yawSpeed = releaseSpeed(this.trail.map(s => ({ t: s.t, value: s.yaw })), at), pitchSpeed = releaseSpeed(this.trail.map(s => ({ t: s.t, value: s.pitch })), at)
      this.swingYaw.aimSpeed = Math.max(-8, Math.min(8, yawSpeed * 0.7))
      const inside = pitch.aim <= PITCH_HIGH && pitch.aim >= PITCH_LOW
      pitch.aimSpeed = inside ? Math.max(-4, Math.min(4, pitchSpeed * 0.7)) : 0
    }
    const udx = event.clientX - drag.x, udy = event.clientY - drag.y
    if (drag.moved || !tap || udx * udx + udy * udy > 49) {
      this.skipped = null
      if (drag.moved) this.unpin()
      return
    }
    const twin = drag.caption ? undefined : this.twinTarget(event, 22)
    const found = drag.caption ? drag.target : twin?.id ?? this.pointerTarget(event, 22)
    this.skipped = null
    if (drag.caption) {
      const hit = document.elementFromPoint(event.clientX, event.clientY)
      if (hit !== this.canvas && !hit?.closest('.galaxy-label')) return
    }
    if (found) {
      if (twin && twin.action !== 'public') this.options.onTwinAction?.(found, twin.action)
      else this.activate(found, true)
    }
    else if (!drag.caption) {
      this.unpin()
      this.options.onEmptyTap?.()
      if (this.chosen >= 0 && !this.flight) this.home()
    }
  }
  dispose(): void {
    this.presence.dispose(); this.active = false; this.abort.abort(); this.resizeObserver.disconnect(); this.release()
    this.maps.clear(); this.reliefRefused.clear(); this.layers = []; this.reliefLayers = []
  }
}
