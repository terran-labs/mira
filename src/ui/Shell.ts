import type { NoticeAction } from './parallelUniverse'
import { noticeIcon } from '../core/noticeAction'
import { postAAMode, postTaauPreset, postTemporal } from "../fx/post/params"
import { formatWorldRowSummary, localHourOr, solarClockMinute } from "../world/sky/localHour"
import { cameraMediumFor } from "../world/water/underwater"
import { activeWhaleSharks } from "../world/water/whaleSharks/active"
import { onRescue } from "../core/rescueLog"
import { composeBugshot, bugshotSections } from "./bugshot"
import { formatInt } from './formatNumber'
import { readGamepads } from '../../shared/gamepad'
import { recordInvitedPlay, reportInvite } from '../net/analytics'
import { FpsMeter } from './FpsMeter'
import { chatLink } from './chat/chatLink'
import { setLiveText } from './liveText'
import { clipSearchResults } from './panelGlass'
import { liquidSelected } from './glassMaterial'
import { CREATOR_KEY_EVENT } from '../core/creatorKey'
import { VEHICLE_ACCESS_EVENT } from '../vehicles/available'
import { PORTAL_OPENED, PORTAL_TITLE } from './creatorKeyRow'
import { bindPortalHeading, matchesPortalSearch, openPortal, PORTAL_SEARCH_DETAIL, PORTAL_SEARCH_ID } from './creatorReveal'
import { longFrames } from '../core/longFrames'
import { cancelStartupPlayRequest, recordEntryStep, recordStartupPlayRequest, recordStartupReveal } from '../core/diagnostics'
import { clearShaderCoveredPredicate, markShaderReveal, setShaderCoveredPredicate } from '../core/diagnosticShaders'
import { frozenResourceURL } from '../core/frozenResources'
import { LobbyAddress } from './LobbyAddress'
import { DEFAULT_ROOM, isDefaultRoom, roomFromQuery } from '../core/roomAddress'
import { onCurrentAlpineGround } from '../core/alpineRooms'
import { PublicPreviews, dailyPublicPlanetFor, isNamedWorldRoom, nextUtcMidnightMs, publicRecipeOf, publicRoomFor, publicRoomSlot } from '../core/publicWorlds'
import { UTC_DAY_MS } from '../../shared/publicWorldIdentity'
import { modeChoices, modeName } from './modeAvailability'
import { GEAR_LABELS, type GearRack, type GearId } from '../gear/Gear'
import { persistGatewayGun } from '../gear/portal/preference'
import { GearSelector, type GearSource } from './gear/GearSelector'
import { tagModeFor } from './tagStick'
import { postTier } from '../fx/post/gate'
import { PerformancePanel } from './PerformancePanel'
import type { PauseControl } from './pauseControl'
import { HeightAboveGround } from './heightAboveGround'
import { altitudeAboveSea } from './altitude'
import { distanceText, speedUnit, speedValue } from './units'
import type { PerformanceSource } from '../core/performance'
import { SavedWorldStore, VillageStore, SAVED_WORLDS_KEY, savedName, savedWorldIsNewer, savedWorldPlan, worldIdentity, type SavedWorld } from './galaxy/savedWorlds'
import { forgetNewerWorld, noteNewerWorld } from '../core/newerLink'
import { SavedMoons } from './galaxy/SavedMoons'
import type { Game, System } from '../core/Game'
import type { NetClient } from '../net'
import { botCount, botsKeepCount, botsSpawnNearPlayer } from '../bots/params'
import { vehicleDetail, type Vehicle } from '../vehicles/Vehicle'
import type { SpawnPoint, Terrain } from '../world/Terrain'
import { MAX_WORLD_BOTS, params, worldNameSeed, worldSeed, type Param } from '../../shared/params'
import { GameAudio } from '../audio'
// Registers the audio settings the lobby's Sound card shows.
import '../audio/params'
import { applySkyPreset, SKY_PRESET_NAMES, type SkyPresetName } from '../world/sky/presets'
import { TouchControls } from './TouchControls'
import { heightFullScale, speedFullScale } from './inspector/instrumentScales'
import { mountSidebarResize } from './sidebarWidth'
import { VEHICLE_GLYPHS, configOption, createTintControls, readVehicleChoice, resetTintFor, saveVehicleChoice, setTintFor, tintFor, vehicleConfigFor, vehicleOption, PLAY_VEHICLES, playVehicles, type PlayerTint, type TintKey, type VehicleChoice } from './VehicleChoice'
import { resolveVehicleConfig, vehicleConfigs, type VehicleConfig } from '../vehicles/configs'
import { SlidingPanels } from './SlidingPanels'
import { activePlayersLabel, populationLabel, type Populations } from './galaxy/presence'
import { BiomeBanner, type BiomeBannerDestination } from './galaxy/BiomeBanner'
import { setBannerHologramPaused } from './brand/hologramReveal'
import { appearModal, cancelModalDissolve, dissolveModalOut, prepareHudDissolve, setHudDissolvePaused } from './hudScan'
import { mountLobbyTotals } from './galaxy/LobbyTotals'
import type { LobbyPopulationSnapshot } from '../../shared/lobbyPopulation'
import { createdPublicRoom, exactPublicBase, exactPublicRoom, MAX_PUBLIC_ROOMS, MEET_ROOM_SOFT_CAP, PUBLIC_EMPTY_MS, publicRoomAddress, publicRoomId, type PublicRoomRow } from '../../shared/publicRooms'
import { BIOME_CHOICE_NAMES, RECIPE_IDS, cleanRecipeId, type RecipeId } from '../../shared/recipes'
import { lookupPublicWorld, PublicWorldError } from '../net/publicWorlds'
import { parallelRoomName } from '../net/parallel'
import { linkedPublicSlot, PublicDirectoryFeed, rankedRoomJoinable } from './galaxy/publicDirectory'
import { proposeNewWorld, type ClaimedPublicWorld, type createNewWorldForMe, type NewWorldProposal } from './galaxy/newWorldForMe'
import { extraPlanetName, publicPlanetIdentity } from '../../shared/publicPlanetNames'
import { nextTwinControl, twinWorldCode, type TwinAction } from './galaxy/twinActions'
import { lobbyTwinsEnabled } from '../core/twinPreview'
import { wordmarkSvg } from './brand/logo'
import { Galaxy, GALAXY_MAX, compactLandscapeSky, pickLobbyTarget, shortLandscapeLayout, type GalaxyOptions, type GalaxyWorld, type LobbyFailure } from './galaxy/Galaxy'
import { lobbyQualityPolicy } from './galaxy/lobbyQuality'
import { deviceClassSync } from '../core/device'
import { onThermal, setNativeGameState, thermalStatus } from '../core/thermal'
import { CAPTION_INSET, captionBlocked, captionFadeHeld, captionNeedsSnap, captionKey, captionLayout, captionMove, captionOptions, compactCaptionReturn, dockButtonBounds, preferPrevious, type CaptionCandidate, type CaptionOption, type CaptionSize, type CaptionSpace, type LabelPlace, type ScreenBox } from './galaxy/labels'
import { captionScale } from './galaxy/captionScale'
import { glowColour } from './galaxy/hoverGlow'
import { lobbyLook } from '../world/lobbyLook'
import { LobbySettings } from './LobbySettings'
import { LobbySpotlight, type SpotlightResult } from './galaxy/LobbySpotlight'
import { SEARCH_TOOLS, bindSearchClear } from './searchField'
import { preventPanelZoom } from './panelZoom'
import { fullscreenButton, canToggleFullscreen, toggleFullscreen } from './fullscreen'
import { command, callFriends, searchText, type SearchAction } from './searchVocabulary'
import { accessoriesOf, newAccessoryState } from '../vehicles/accessories'
import { WorldGuide } from './finder/WorldGuide'
import { GuideArrow } from '../world/guide/GuideArrow'
import { isBelow, offsetTo, toGo, whereWord } from '../world/guide/worldIndex'
import { inEditable, isSearchShortcut } from './searchShortcut'
import type { PublicSearchResult } from './galaxy/publicSearch'
import { CARD_CLOSE, trackFocusModality } from './cardClose'
import { ColorPaletteModal } from './ColorPaletteModal'
import { PauseGestureTracker, attachPauseGestures } from './pauseGesture'
import { PauseOrbitController, attachPauseOrbit } from './pauseOrbit'
import { installTooltips } from './tooltip'
import { Inspector, type ExtraCardOptions } from './inspector/Inspector'
import { buggyForwardHeld, FocusHud, omegaRideDriveTelemetry } from './inspector/FocusHud'
import { bindSwitch, switchWord } from './inspector/switch'
import { RaceHud, type RaceRole } from './RaceHud'
import { DEFAULT_SKIN, DEFAULT_TRIM, MAX_NAME_LENGTH, MODE_KOTH, type RaceState } from '../../shared/protocol'
import { diagnostics, interfaceMode } from './inspector/params'
import { confirmedMapAdmin, mapNorthUp, mapVisible as showMinimap } from './minimapLayers'
import { effectiveMapShow } from '../../shared/mapParams'
import { hasCreatorAccess, isVehicleSelectable } from '../vehicles/available'
import { resetButton } from './resetControl'
import { InterfaceVeil, INTERFACE_KEY, nextInterfaceMode, setInterfaceMode } from './interfaceMode'
import { RESUME_KEY } from '../core/resume'
import { qualityLevel } from './quality/ladder'
import { glassBlur, uiFrostState } from './hudFrost'
import { Vector3 } from 'three/webgpu'
import { mountHornTap } from './hornTap'
import { LOBBY_ORBIT_HIDDEN, lobbyOrbitPlanets } from '../world/planets'
import { graphicsLevel, levelNumber, qualityBudget, qualityLevel as qualityParam, thermalGuard, LEVELS, type QualityLevel } from '../core/quality'
import { CockpitZoomHud } from './CockpitZoomHud'
import { cockpitZoomDial, camMode, camDistance, camFov, camHeight, camOffset, cameraModeName, normalizeCameraMode } from '../core/ChaseCamera'
import { CAMERA_MODE, CAMERA_MODE_CHOICES } from '../core/cameraModes'
import { rideVehicleVisibility, rideVisibilityMix } from '../vehicles/effects/rideVisibility'
import { ARRIVAL_START_FOV, arrivalPath } from '../core/arrival'
import { recipeKeys, applyPlanet, biomeLine, currentPlanet, currentWorldName, encodeWorld, freshAlpineSettings, freshAlpineWorldCode, hasAlpineWorldSettings, planetById, randomSeed } from '../world/planets'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { terrainKey } from '../world/terrain/bootTerrain'
import type { HandWork } from '../world/terrain/handWork'
import { TERRAIN_PARAMS, TERRAIN_PARAM_IDS, currentTerrainSettings, type TerrainSettings } from '../world/terrain/settings'
import { nameSeedKeptAcross, randomNameSeed, worldName, worldNameCore } from '../world/worldName'
import { currentHour, formatDayLength, planetDayLength } from '../world/sky/dayCycle'
import { InviteView, inviteUrl } from './InviteView'
import { Scoreboard, parseScoreRow, type PlayerRoster, type SessionPlayer } from './Scoreboard'
import { markedText } from './playerMarks'
import { canEditWorld, canManageBots, hostControls, resetRefusal, resetWorld } from './worldPermissions'
import type { ParamPanel } from './ParamPanel'
import { MatchHud, type MatchState } from './MatchHud'
import { aboutHtml, fillUpdates, githubReleasesHtml, showAboutTab, updatesSheetHtml, type AboutTab } from './updates/about'
import { mountWelcome, WELCOME_WIDTH, type Welcome } from './welcome/welcome'
import { KEEP_WIDTH, mountKeep, starField, type KeepView } from './keep/keep'
import { mountMobileNudge, type MobileNudgeView } from './keep/mobileNudge'
import { isMobilePwaPlatform, pwaInstall } from './pwa/install'
import { LobbySheet } from './LobbySheet'
import { UpdateNotice, rejoinPlan } from './updates/UpdateNotice'
import { hasPendingUpdateReload, rememberLocalReloadView, type LocalReloadView } from './updates/updateReload'
import { rollPlayerName } from './data/names'
import { cleanPlayerName, loadPlayerName, savePlayerName, type NameSource } from './playerName'
import { TintTransition, randomTintPair, type TintPair } from '../vehicles/tints'
import { Minimap, cameraHeading, type MapEntity } from './Minimap'
import { AccessoryControls } from './AccessoryControls'
import { ContextHelp, FirstUse, helpEntries, type HelpAction } from './ContextHelp'
import { ChatRow } from './ChatRow'
import { bootLoading } from './LoadingScreen'
import { tapToBegin } from './TapToBegin'
import { fillHelpLine, renderHelp, touchHelp } from './VehicleHelp'
import { PilotingHints } from './PilotingHints'
import { PlayHints, type Hint } from './PlayHints'
import type { VehicleKind } from '../vehicles'
import { mountScrollBoundaryFades } from './scrollBoundaryFade'
import { flashSwitches } from '../core/flashSwitches'
import { loadPreviewBuild, previewEnabled } from './previewBuild'
import './label-plate.css'
import { CARD_MARGIN, PlanetTooltip, cardCovers } from './galaxy/PlanetTooltip'
import { SkyPlanetTooltip, type SkyPlanetTooltipFrame } from './SkyPlanetTooltip'
import type { Environment } from '../world/Environment'
import { nameplateMode } from './nameplates/preferences'
import { hoverStrafeThrust, lobbyPlanetCards, skyPlanetTooltips } from '../../shared/previewParams'
import { isVehicleAvailable } from '../vehicles/available'
import { zorbSpeed } from '../vehicles/zorb'
import { clearMushroomTrips } from '../world/terrain/sanctuaryVisit'
import { arrivalLeadDue, materializeArrivalLead } from '../vehicles/effects/materializeParams'
import { headlightsEnabled } from '../vehicles/effects/headlights'
import { carryOverVehicleConfig } from './vehicleLoadoutCarryover'
import { DEFAULT_DURATION_MS, ToastStack, cameraModeToastText, headlightsToastText, vehicleSwitchToastText, type ToastOptions } from './ToastStack'
import './shell.css'
import './exploration.css'
import './theme-halo.css'
import './toast.css'
import './hud-column.css'
import './glass.css'
import './phone-panels.css'
import './pause-screen.css'
import './card-chrome.css'
import './biome-modals.css'
import './bottom-stack.css'
import { applyWorldBiomePalette } from './biomePalette'
import { watchBottomNotice, syncExitAsking } from './noticeFlags'
import './room-notice.css'
import { PlayerPanel, type PlayerPanelActions } from './players/PlayerPanel'
import { BanishedList, type Banish } from './players/BanishedList'
import './players/shareLocation'
import { shareLocation } from './players/shareLocation'
import { DRIVE_KEYS, deliverShotFromGesture, encodeShot, pausedKeyAction, shareShot, shotDeliveryMessage, shotFileName, shouldTriggerBugshotKey, shouldTriggerPauseKey } from './screenshot'
import { LivePhotoInputController, attachLivePhotoInput } from './livePhoto'
import type { LivePhotoAxes } from '../core/livePhotoCamera'
import { drawShotWatermark } from './shotWatermark'
import { ReportSheet, chatOnPage } from './report/ReportSheet'
import { REPORT_ICON } from './report/sheetHtml'
import { Lessons, type TipInput, type TipLine } from './help/lessons'
import { welcomeOnEntry } from './help/spatialGuide'
import { keyFor } from './help/bindings'
import { keycap } from './keycap'
import { nearestImage, wrapDelta } from '../../shared/wrap'
import { controlTips, disableContextTips } from './help/params'
import './help/help.css'
import { FirstLook } from './firstLook'
import { clearHudReady, prepareHudReveal, startHudReveal } from './hudReveal'
/** Set a property only when it differs: see the lobby block in Shell.update. */
function assign<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void { if (target[key] !== value) target[key] = value }

/**
 * Whether the lobby offers the "Shape your own" Custom planet. Off at the owner's direction,
 * 15 November 2026: "hide the 'Shape Your Own' option for now. I want the lobby simple,
 * elegant, and visually stunning." Everything it needs is still in place here and in the
 * galaxy, so turning this on brings it back. Worlds are shaped in play, in the World card.
 */
const OFFER_CUSTOM_PLANET: boolean = false
/** A hidden planet name returns only after its place has stayed free this long, ms. */
const CAPTION_SHOW_HOLD_MS = 450
/** Allow the .35 s fade in shell.css to finish before relocating the button. */
const CAPTION_FADE_MS = 400
/**
 * Time after which a 0.35 s ease-in-out/ease-out fade-out is strictly below 0.5 opacity (#1349).
 * Once past this mark, a fading box stops blocking neighbours so they can fade in cleanly without
 * two names ever overlapping at >= 0.5 opacity.
 */
const CAPTION_BLOCK_MS = 220
/** On slow frames a fade is drawn later than the clock says: how long past its time a name may still finish it, ms. */
const CAPTION_LATE_MS = 1500
/** A planet that moves further than this in one layout has leapt, px: orbits move a few px a frame. */
const CAPTION_TELEPORT_PX = 40
/** A clamped or fallback anchor can jump even when its globe barely moves. */
const CAPTION_LOCAL_STEP = 8
const clampTo = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))
/** How bright the galaxy stays behind a lobby sheet: faintly there, and held still. */
const SHEET_BACKDROP = 0.7
const BIOME_LOWER_CONTROLS = '.lobby-gear-dock, .lobby-version-dock, .galaxy-links, .galaxy-totals-footer, .lobby-footer'
/** Point the licence disclosures in `root` at the captured entry version's copies. Only those links, never invite or networking links. */
function pinLicenses(root: ParentNode): void {
  for (const anchor of root.querySelectorAll<HTMLAnchorElement>('a[href^="/brand/licenses/"]')) anchor.setAttribute('href', frozenResourceURL(anchor.getAttribute('href')!))
}

/** The space in a name that splits it most evenly in two, or -1 for a name of one word. */
function evenWordBreak(text: string): number {
  let best = -1, longest = Infinity
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) {
    const line = Math.max(i, text.length - i - 1)
    if (line < longest) { longest = line; best = i }
  }
  return best
}

/**
 * A planet's name in its caption (#747). Its most even word break is a space marked
 * .galaxy-name-break: one line as ever, and a line break only on a chip marked is-name-wrapped,
 * the last resort when no single line has room (labels.ts CaptionOption.wrap). A hidden twin
 * caption after it holds the name in one line and in its two, and every rule that sets the name's
 * type sets theirs (shell.css): all three are measured whatever the drawn name does, so a wrap,
 * a rotation or a new name while wrapped can never leave a stale size or feed back into the layout.
 */
function writeCaptionName(chip: HTMLElement, text: string): void {
  const name = chip.querySelector<HTMLElement>('.galaxy-caption-text:not(.galaxy-name-lines) > strong')
  if (!name) return
  let twin = chip.querySelector<HTMLElement>(':scope > .galaxy-name-lines')
  if (!twin) {
    twin = document.createElement('span')
    twin.className = 'galaxy-caption-text galaxy-name-lines'
    twin.setAttribute('aria-hidden', 'true')
    for (let i = 0; i < 3; i++) twin.append(Object.assign(document.createElement('span'), { className: 'galaxy-name-line' }))
    chip.append(twin)
  }
  const at = evenWordBreak(text)
  const [whole, first, second] = twin.children
  whole.textContent = text
  if (at < 0) {
    name.textContent = text
    first.textContent = second.textContent = ''
    return
  }
  const gap = document.createElement('span')
  gap.className = 'galaxy-name-break'
  gap.textContent = ' '
  name.replaceChildren(text.slice(0, at), gap, text.slice(at + 1))
  first.textContent = text.slice(0, at)
  second.textContent = text.slice(at + 1)
}
/** Keys that mean "I want to drive": they resume a pause and capture the cursor. */
/**
 * The lobby's bottom buttons: none today. Multiplayer was removed (the invite lives in the
 * sidebar and on J), and About and Updates are icons above the settings gear in the lower
 * right corner (LobbySettings and LobbySheet). Worlds returns here with OFFER_CUSTOM_PLANET;
 * while the row is empty it is hidden.
 */
/**
 * The two lines of a planet label: the planet's name, then its biome in lower case ("Velmora"
 * over "alpine"). The name is the world's own setting (world.nameSeed, see worldName.ts), and
 * the biome is its recipe's label, so a renamed biome changes here with it.
 */
export function planetLabelText(world: { id?: string; recipe?: string; label: string; seed: number; nameSeed?: number; forming?: boolean }): { name: string; biome: string } {
  if (world.forming) return { name: world.label, biome: 'shape your own' }
  const recipe = planetById(world.recipe ?? world.id?.split('~')[0])
  return { name: worldName(world.nameSeed ?? 0, world.seed), biome: recipe ? biomeLine(recipe) : world.label.toLowerCase() }
}
/**
 * A planet label's tint: the colour its world shows from space, lava's glow for a lava world,
 * lifted toward white until it reads on the dark plate. CSS colour string.
 */
export function plateTint(recipeId: string): string {
  const look = lobbyLook(recipeId)
  return readableHex([16, 8, 0].map(k => ((look.night === 1 ? 0xff7a1a : look.land) >> k & 255) / 255) as [number, number, number])
}
/** A colour (0 to 1 channels) lifted toward white until its relative luminance is at least 0.42, so it reads over dark space. */
function readableHex([r, g, b]: [number, number, number]): string {
  for (let i = 0; i < 12 && 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.42; i++) { r += (1 - r) * 0.15; g += (1 - g) * 0.15; b += (1 - b) * 0.15 }
  const hex = (v: number) => Math.round(Math.min(1, v) * 255).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`
}
/**
 * A planet caption's colour while its planet is pointed at, focused or chosen: the planet's own
 * corona, the colour of the glow the galaxy draws round it then (glowColour), lifted only as far
 * as it needs to read (readableHex).
 */
export function captionAccent(world: { land: number; sea: number; glow?: boolean; forming?: boolean }): string {
  return readableHex(glowColour(world.land, world.sea, world))
}
/** The sidebar's phone layout, upright or on its side (inspector/motion.css uses the same). */
const PHONE_SIDEBAR = '(max-width: 700px), (max-height: 500px)'
/** Small desktop windows match touch single-card expansion so one open card uses the full stack. */
const COMPACT_SIDEBAR = '(max-width: 1100px), (max-height: 780px)'
/**
 * Phones' Show panels and Close panels glyphs (phone-panels.css): two chevrons drawn as one
 * vector path, nothing to fetch. Up opens, down closes.
 */
const PANELS_CHEVRONS_UP = '<svg class="nav-chevrons" viewBox="0 0 20 16" aria-hidden="true" focusable="false"><path d="M4 8.5l6-5 6 5M4 13.5l6-5 6 5"/></svg>'
/** Must match the short landscape block in shell.css. */
const SHORT_LANDSCAPE = '(orientation: landscape) and (max-height: 480px)'
const LOBBY_LINKS = OFFER_CUSTOM_PLANET ? '<button data-goto="worlds">Worlds</button>' : ''
const back = '<button type="button" class="panel-back link-button" data-goto="index"><span aria-hidden="true">←</span><span>Back</span></button>'
/** `__MIRA_BUILD__` is an optional build-time constant (a date or tag) from the bundler. */
declare const __MIRA_BUILD__: string | undefined
const build = typeof __MIRA_BUILD__ === 'string' && __MIRA_BUILD__ ? __MIRA_BUILD__ : undefined
/** Controls the shell wires, shown in the lobby settings panel (LobbySettings). */
// On/off settings are the standard switch (inspector/switch.ts); bindSwitch gives them role and state.
/**
 * The top row's icons, drawn as strokes on a 24 unit grid like the lobby's gear, About and
 * Updates icons (no image files). Leave world is a gravitational slingshot (the owner,
 * 22 November 2026: "a planet with an arrow away from it or some kind of gravitational
 * slingshot"): a small planet and a path that swings round it and flies off. A plain arrow
 * leaving a planet's rim read as the male symbol at button size.
 */
export const PAUSE_ICON = 'M9.2 6.8v10.4M14.8 6.8v10.4'
export const PLAY_ICON = 'M9 6.4v11.2l8.6-5.6Z'
const HELP_ICON = 'M8 8.5C8.25 4 16 3.9 16 8.3C16 11.6 12 11 12 14.3M12 18.2v.2'
/**
 * Exit world: a slingshot off the planet (the owner chose it, 25 November 2026). The tail
 * leaves the planet's left side, swings round it in one curve that turns one way only, and
 * releases up and to the right at 40 degrees into the open chevron. Planet radius 3 (15% larger
 * than before); 1.3 stroke and round caps from .rail-icon and .pause-icon. Generated by a
 * cubic whose handles lie on the launch and release lines, so it never kinks or hooks.
 */
export const LEAVE_WORLD_ICON = 'M9.52 16.57a3 3 0 1 0 6 0a3 3 0 1 0 -6 0M9.53 16.31C7.46 13.84 9.56 10.28 16.54 4.43M12.54 4.43L16.54 4.43L15.84 8.37'
/** How long PAUSED and its resume line stay before fading, with nothing moving (ms). */
const PAUSE_WHISPER_MS = 2500
/** How long going back to a player-made planet waits to hear whether it still exists (goBack). */
const RETURN_ANSWER_MS = 1500
/** How long a visit straight into a world waits for its entry before the lobby paints its planets after all (#1477). */
const STRAIGHT_IN_MAPS_MS = 8000
/** Pause actions use the same line icons as the rail. */
const WELCOME_ICON = 'M12 20.2a8.2 8.2 0 1 0 0-16.4 8.2 8.2 0 0 0 0 16.4ZM12 11v5.2M12 7.9v.1'
const DAYDREAM_ICON = 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10ZM17 4.2v3.6M15.2 6h3.6'
type ShotKind = "shot" | "ultrashot" | "bugshot"
const BUGSHOT_ICON = "M3 8h4l2-3h6l2 3h4v12H3ZM9 12a3 3 0 0 1 6 0v2a3 3 0 0 1-6 0ZM7 12h2m6 0h2m-10 3h2m6 0h2"
const ULTRASHOT_ICON = 'M12 3a9 9 0 1 0 9 9M7 5l6 10m-8-4h12m-9 8 6-10m4-8 1.1 3.9L23 6l-3.9 1.1L18 11l-1.1-3.9L13 6l3.9-1.1Z'
const SHOT_ICON = 'M4.5 8.6A1.6 1.6 0 0 1 6.1 7h2.1l1.4-2h4.8l1.4 2h2.1a1.6 1.6 0 0 1 1.6 1.6v8.8a1.6 1.6 0 0 1-1.6 1.6H6.1a1.6 1.6 0 0 1-1.6-1.6ZM12 16.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z'
const PHOTO_CAM_ICON = 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M12 15a3 3 0 1 0 0-6a3 3 0 0 0 0 6Z'
const HIDE_HUD_ICON = 'M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6ZM12 14.5a2.5 2.5 0 1 0 0-5a2.5 2.5 0 0 0 0 5Z'
const EXIT_PHOTO_ICON = 'M6 6l12 12M18 6 6 18'
const SAVED_ICON = 'M6 12.5l4 4 8-9'
/**
 * Seconds the music takes to slow and fade as a dive begins (issue 453): a first dive
 * (2.4 s of flight) and a quicker later one (1.7 s). Both end before the cloud covers the view,
 * so the world's building, which can block frames, starts in silence.
 */
const DESCENT_AUDIO_FIRST = 1.65, DESCENT_AUDIO_QUICK = 1.35
const pauseIcon = (path: string) => `<svg class="pause-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`
/** The Buggy's side view from the vehicle picker's own glyphs (VehicleChoice.ts), filled as there (#560). */
const pauseVehicleIcon = () => {
  const glyph = (VEHICLE_GLYPHS.find(v => v.id === 'buggy-syn3h') ?? VEHICLE_GLYPHS[0])?.glyph ?? ''
  return `<svg class="pause-icon pause-vehicle-icon" viewBox="0 0 24 14" aria-hidden="true" focusable="false"><path d="${glyph}"/></svg>`
}
const railIcon = (path: string) => `<svg class="rail-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`
const switchHtml = (className: string, text: string, inputAttributes = '') => `<label class="s3-switch-field ${className}"><span class="s3-switch-text">${text}</span><input type="checkbox"${inputAttributes}><span class="s3-switch-word" aria-hidden="true">off</span></label>`
const presentationHtml = switchHtml('presentation-toggle', 'Presentation mode · P')
const hostHtml = `<fieldset class="host-controls"><legend>Host</legend>${switchHtml('host-lock', 'Lock shared sliders', ' id="host-lock"')}<p class="host-note"></p><button class="world-reset" type="button">Reset world to defaults</button></fieldset>`
const heading = (text: string) => `<h2 tabindex="-1">${text}</h2>`

/** A camera that can be posed from outside, used by the descent from the galaxy, paused photo framing (#487), and live photo camera (#597). */
export interface CinematicCamera {
  readonly arrivalYaw?: number
  setCinematicPose(position: Vector3, target: Vector3): void
  clearCinematicPose(): void
  /** The lens a link's first picture is held at (`?meet=`), null on every other visit. */
  readonly linkLens?: { x: number; y: number; z: number; yaw: number; pitch: number; under?: true } | null
  /** The field of view that picture borrows on this screen, undefined where it keeps the player's. */
  readonly linkFov?: number
  orbitWhilePaused?(dx: number, dy: number): boolean
  zoomWhilePaused?(deltaY: number, deltaMode?: number, source?: 'wheel' | 'pinch'): boolean
  readonly isScopeHeld?: boolean
  readonly livePhotoActive?: boolean
  enterLivePhoto?(): boolean
  exitLivePhoto?(blendSeconds?: number): boolean
  setLivePhotoAxes?(axes: LivePhotoAxes): void
  livePhotoLook?(dx: number, dy: number): boolean
  livePhotoPan?(dx: number, dy: number): boolean
  livePhotoDolly?(deltaY: number, deltaMode?: number, source?: 'wheel' | 'pinch'): boolean
  stepLivePhotoPaused?(dt: number): boolean
}
/** The release whose in-world apart notice the player closed, for this tab's session (#902). */
const APART_DISMISSED = 'mira.apart.dismissed'

export class Shell implements System {
  readonly element = document.createElement('div')
  onPlay?: (entry?: { automatic?: boolean }) => void
  hasWorldToResume = false
  selectedFreshAlpine = false
  private alpineSwitchRoom?: string
  /** A dive has begun: the planet, and the seed its landing will set if it sets one. */
  onPreconnect?: (galaxyId: string, seed?: number) => void
  /** What this player has made by hand in a world they are not in yet (#542). */
  handWorkOf?: (planetId: string, seed: number) => HandWork
  onCancelPreconnect?: () => void
  onSettleLandingHour?: () => void
  onChooseWorld?: () => void
  /** A planet changed in this session without going through a first join or a public room switch. */
  onNewWorld?: () => void
  onLeaveWorld?: () => void
  onSwitchPublicWorld?: (recipeId: string, address?: string, preset?: { seed: number; nameSeed: number }, currentGround?: boolean) => boolean
  onPrivateTwin?: (recipeId: string, worldCode: string) => void
  private readonly twins = lobbyTwinsEnabled()
  private twinChooser?: HTMLDialogElement
  private twinChooserWorld?: string
  private twinChooserOpener?: HTMLElement
  private twinPadButtons: readonly boolean[] = []
  private readonly abort = new AbortController()
  private creationOpen = false
  onForgeCover: ((covered: boolean) => void) | undefined
  private readonly nameInput: HTMLInputElement
  private readonly roomInput: HTMLInputElement
  private readonly overlay: HTMLElement
  private readonly speed: HTMLElement
  private readonly choice: VehicleChoice = readVehicleChoice()
  private lastActivity = performance.now()
  private readonly invite: InviteView
  private inviteOpen = false
  private inviteFromGame = false
  private playerCount = 0
  private sessionBotCount = 0
  private sessionLines: readonly string[] = []
  private sessionRosterKey = ''
  private sessionPeers?: NetClient['players']
  private sessionPlayers?: readonly SessionPlayer[]
  private sessionBotsKey = ''
  private readonly sessionCard: HTMLElement
  private sessionChatUnsubscribe?: () => void
  private readonly sessionBots: {
    input: HTMLInputElement
    output: HTMLOutputElement
    minus: HTMLButtonElement
    plus: HTMLButtonElement
  }
  /** What had focus when the invite view opened, to return to when it closes. */
  private joinOpener?: HTMLElement
  private readonly matchHud: MatchHud
  private minimap?: Minimap
  private mapAdmin = false
  /** The camera's heading across the ground, kept for when it looks straight down. */
  private viewHeading = 0
  private readonly panels: SlidingPanels
  private readonly board: Scoreboard
  private readonly hudBoard: Scoreboard
  /** The player panel the Players card's rows open (src/ui/players). */
  private playerPanel!: PlayerPanel
  private banished!: BanishedList
  /**
   * What the panel does that needs the room's server (main.ts fills these in once joined);
   * until then the moderation controls show as unavailable.
   */
  private playerHooks: Partial<Pick<PlayerPanelActions, 'muteForAll' | 'moderation' | 'eject' | 'botTraits' | 'setBotTrait' | 'resetBotTraits' | 'setBotKind' | 'canReport' | 'report'>> = {}
  private paramPanel?: ParamPanel
  /** Slider groups the advanced panel is limited to, when it was opened from the custom planet. */
  private advancedGroups?: readonly string[]
  private worldDirty = true
  private readonly inspector: Inspector
  private readonly focusHud: FocusHud
  private readonly forwardHold: HTMLElement
  private readonly launchPlate: HTMLElement
  private readonly launchWord: HTMLElement
  /** The frame rate meter (Settings > Diagnostics), over everything in the lower right. */
  private readonly fpsMeter: FpsMeter
  private readonly raceHud: RaceHud
  /** Search in the world and the marker it sets (#1155). */
  readonly guide: WorldGuide
  onRaceLeave?: () => void
  onRaceCancel?: () => void
  private telemetry: { speed: number; altitude: number; thrust?: number; thrustHeld?: boolean; seaAltitude: number } = { speed: 0, altitude: 0, seaAltitude: 0 }
  /** Owns the lobby renderer, including recovery when graphics are unavailable. */
  private galaxy?: Galaxy
  /** Arrived by an invite link that names a world: that world is the one to enter. */
  private invited = new URLSearchParams(location.search).has('world')
  private readonly entryRoom = roomFromQuery(new URL(location.href).searchParams)
  private started = false
  private menuVisible = true
  private lobbyAddress?: LobbyAddress
  /** Installed after main's startup URL readers, including this constructor. */
  setLobbyAddress(address: LobbyAddress): void {
    this.lobbyAddress = address
    if (!this.menuVisible) address.showPlay(this.sessionNet()?.room ?? this.room)
    else if (!this.creationOpen || !address.playURL().searchParams.has('forge')) address.arriveInLobby()
    this.updateInvite()
  }
  private readonly previousSuspended: boolean
  private helpTimer?: ReturnType<typeof setTimeout>
  /** Listeners that dismiss the short controls card on the player's first input. */
  private helpInput?: AbortController
  private activeVehicleKind: VehicleKind = this.choice.vehicleKind
  private activeVehicleConfig = vehicleConfigFor(this.choice, this.choice.vehicleKind)
  private readonly toastStack: ToastStack
  private toastParamUnsub?: () => void
  private lastCamModeToast = normalizeCameraMode(camMode.value)
  /** The game is about to change the camera itself (build mode, #542), so no toast says the player did. */
  cameraFollows(mode: number): void { this.lastCamModeToast = normalizeCameraMode(mode) }
  private lastHeadlightsToast = Boolean(headlightsEnabled.value)
  private readonly vehicleToastState = { vehicle: null as Vehicle | null, wings: false, zorbed: false, hover: false, roofOpen: false }
  readonly touch: TouchControls
  private readonly lobbySettings: LobbySettings
  private readonly lobbySpotlight: LobbySpotlight
  /** Search is open over a world: driving is held until it closes (openSearch). */
  private searchInPlay = false
  private welcomePaused = false
  private welcomePending = true
  /** Dimensional portal is open over a world: driving and panels are held until it closes (#1367). */
  private portalInPlay = false
  private logoStudyEscape?: (event: KeyboardEvent) => boolean
  /** The presentation-mode switch field; its input is the switch. */
  private readonly presentationToggle: HTMLLabelElement
  private readonly switches = new Map<string, (on: boolean) => void>()
  private readonly hostControls: HTMLFieldSetElement
  /** Latest thermal status reported by a native host (null in browsers). */
  private hostThermal: number | null = thermalStatus()
  private readonly isMobileDevice = deviceClassSync() !== 'desktop'
  private planetCards?: PlanetTooltip
  private readonly lobbyTotals: ReturnType<typeof mountLobbyTotals>
  private lastWorldBiome = ''

  /** Touch controls mount beside the shell, so neither root inherits the other's palette. */
  private syncWorldBiome(recipe = currentPlanet().id): void {
    if (recipe === this.lastWorldBiome) return
    this.lastWorldBiome = recipe
    applyWorldBiomePalette(this.element, recipe)
    if (this.touch?.element) applyWorldBiomePalette(this.touch.element, recipe)
  }
  onNewWorldForMe?: ReturnType<typeof createNewWorldForMe>

  private openDestinationBanner(destination: BiomeBannerDestination): void {
    if (!this.biomeBanner || !this.menuVisible || this.overlay.inert || this.transitioning || this.creationOpen ||
        this.lobbySettings.isOpen || this.lobbySheets.some(sheet => sheet.isOpen)) return
    this.biomeEntryPending?.abort()
    this.biomeEntryPending = undefined
    this.selectedBiome = undefined
    this.galaxy?.selectBiome(cleanRecipeId(destination.recipe) ?? undefined)
    this.biomeBanner.showDestination(destination)
    this.trackBiomeSelection()
    this.refreshOpenBiomeBanner?.()
  }
  /** Cached MediaQueryList instances to avoid per-frame matchMedia() allocations. */
  private readonly mqCompact = matchMedia(COMPACT_SIDEBAR)
  private readonly mqPhone = matchMedia(PHONE_SIDEBAR)
  private readonly mqShortLandscape = matchMedia(SHORT_LANDSCAPE)
  private readonly mqReduced = matchMedia('(prefers-reduced-motion: reduce)')
  private readonly mqCoarse = matchMedia('(pointer: coarse)')
  /** Cached DOM handles read in Shell.update() behind the lobby. */
  private readonly lobbyDom: {
    seed: HTMLInputElement
    skyTime: HTMLInputElement
    skyTimeValue: HTMLElement
    skyLocalValue: HTMLElement
    planetCurrent: HTMLElement
    worldControlInputs: NodeListOf<HTMLInputElement | HTMLButtonElement>
    worldLockNotes: NodeListOf<HTMLElement>
    worldReset: HTMLButtonElement
    hostLock: HTMLElement
    hostNote: HTMLElement
    botsRow: HTMLElement
    botsInput: HTMLInputElement
    botsOutput: HTMLElement
    keepRow: HTMLElement
    keepInput: HTMLInputElement
    nearRow: HTMLElement
    nearInput: HTMLInputElement
  }
  private lastGalaxyLabelKey = ''
  private readonly chipPulseCache = new Map<string, string>()
  private lastDiagnostics: boolean | null = null
  private lastWorldName = ''
  private lastPlanetLabel = ''
  private lastWorldTitle = ''
  private readonly focusHudState: {
    speed: number; speedScale: number; heightScale: number; altitude: number
    thrust?: number; thrustHeld?: boolean; drive?: number; driveOpacity?: number
    heading: number; world: string; hour: number
  } = {
    speed: 0, speedScale: 1, heightScale: 1, altitude: 0, thrust: undefined, thrustHeld: undefined, drive: undefined, driveOpacity: undefined, heading: 0, world: '', hour: 0,
  }

  private readonly shaderCovered: () => boolean

  /** Whether shader work runs behind opaque cover (a quality veil or a world's loading screen), not in view (#719, #1079). */
  isShaderCovered(): boolean {
    return ((this.game.isApplyingQuality || !!this.changingWorld) && Boolean(this.qualityVeil?.isConnected && this.qualityVeil.matches('.quality-change-veil')))
      || (this.game.holdDraws && Boolean(this.overlay && !this.overlay.hidden && this.overlay.style?.opacity !== '0'))
  }

  constructor(private readonly game: Game, readonly audio: GameAudio, entryName?: string | null, private readonly previews = new PublicPreviews(), private readonly straightIn = false) {
    // Covered while quality work runs behind a mounted veil (#719) or while a world prepares behind its loading cover (#1079).
    this.shaderCovered = () => this.isShaderCovered()
    setShaderCoveredPredicate(this.shaderCovered)
    this.previousSuspended = game.input.suspended; game.input.suspended = true
    this.element.className = 'mira-shell exploration-ui'
    this.element.innerHTML = `<section class="shell-overlay" role="dialog" aria-modal="true" aria-label="Mira lobby">
      <div class="lobby-stage">
      <header class="lobby-brand">${wordmarkSvg('shell-logo')}</header>
      <div class="lobby-panels" hidden>
        <section data-panel="explore">${heading('Prepare to Explore')}
          <form class="shell-form"><div class="wi-pill-field shell-pill-field"><label class="wi-pill-label" for="shell-name">Name</label><input class="wi-pill-input" id="shell-name" name="playerName" maxlength="24" autocomplete="nickname" placeholder="Explorer"></div>
          <div class="input-action"><div class="wi-pill-field shell-pill-field"><label class="wi-pill-label" for="shell-room">Room</label><input class="wi-pill-input" id="shell-room" name="room" maxlength="64" autocomplete="off" placeholder="Public room"></div><button class="shell-invite" type="button">Copy invite</button></div>
          <div class="shell-controls"><span><b>WASD / arrows</b> Drive</span><span><b>Space</b> Wings</span><span><b>Shift</b> Brake</span><span><b>L / click</b> Plasma Tag</span></div><p class="shell-touch-hint">Left thumb to drive. Right thumb for wings, brake and tag.</p>
          <button class="shell-play is-primary" type="submit">Enter World ›</button></form>${back}
        </section>
        <section data-panel="worlds">${heading('Worlds to Explore')}
          <p class="planet-current"></p><fieldset class="world-controls"><legend>World</legend><label for="world-seed">Seed</label><div class="input-action"><input id="world-seed" type="number" min="1" max="999999" step="1"><button id="new-world" type="button">New world</button></div><label class="bots-control" hidden>Bots <output></output><input id="bots-count" type="range" step="1"></label><label class="bots-keep" hidden><input id="bots-keep" type="checkbox"> Keep this many bots whatever the frame rate<small>Off, bots leave a slow device to keep play smooth.</small></label><label class="bots-near" hidden><input id="bots-near" type="checkbox"> Materialize bots near player<small>Off, bots arrive at the planet’s materialization point and stack vertically.</small></label></fieldset>
          <fieldset class="world-controls"><legend>Sky</legend><div class="sky-presets">${SKY_PRESET_NAMES.map(name => `<button type="button" data-sky="${name}">${name}</button>`).join('')}</div><label for="sky-time">Planet time (UTC) <output id="sky-time-value"></output></label><input id="sky-time" type="range" min="0" max="24" step="0.05"><p class="sky-local">Your local time <output id="sky-local-value"></output></p></fieldset>
          <p class="world-lock-note" hidden>Sliders locked by host.</p><button data-goto="explore">Explore this world ›</button>${back}
        </section>
        <section data-panel="advanced">${heading('Advanced Settings')}<p class="world-lock-note" hidden>Sliders locked by host.</p><div class="advanced-host"></div>${back}</section>
      </div>
      <footer class="lobby-footer"><span class="shell-message" role="status" aria-live="polite"></span></footer>
      </div>
      <div class="galaxy-ui" hidden><div class="galaxy-labels" role="group" aria-label="Worlds. Drag to look around; choose a world to go there."></div><nav class="lobby-links galaxy-links" aria-label="Lobby"${LOBBY_LINKS ? '' : ' hidden'}>${LOBBY_LINKS}</nav></div>
    </section>
    <dialog class="in-play-about" tabindex="-1" aria-label="Welcome to Mira"><header><button type="button" class="about-back card-close" aria-label="Close" data-tip="Close">${CARD_CLOSE}</button></header><div class="in-play-about-body">${aboutHtml()}</div></dialog>
    <aside class="shell-hud" hidden><div class="shell-speed"><strong>0</strong><span>MPH</span></div><div class="hud-scoreboard"></div></aside>
    <small class="buggy-forward-hold" role="status" hidden>Forward throttle held</small>
    <div class="launch-plate" role="status" data-phase="0"><b>LAUNCH</b><span>ARMED</span></div>
    <nav class="hud-navigation" aria-label="Game menu" hidden><button class="shell-menu-button inspector-toggle" type="button" aria-label="Open the controls" aria-pressed="false"><span class="nav-glyph" aria-hidden="true">≡</span>${PANELS_CHEVRONS_UP}<span class="nav-label"> Controls</span></button></nav>
    <div class="exit-confirm" role="alertdialog" aria-modal="true" aria-labelledby="exit-confirm-title" aria-describedby="exit-confirm-text" hidden><div class="exit-confirm-card"><strong id="exit-confirm-title">Leave this world?</strong><p id="exit-confirm-text">You will return to the galaxy.</p><div class="exit-confirm-actions"><button type="button" class="panel-action exit-stay">Stay</button><button type="button" class="panel-action exit-leave">Leave world</button></div></div></div>
    <div class="pause-actions" role="group" aria-label="Paused" hidden>
      <div class="pause-captures">
        <button type="button" class="pause-photo liquid-glass" aria-label="Open Photo Camera" data-tip="Frame shots freely with the photo camera while paused (Shift+P)">${pauseIcon(PHOTO_CAM_ICON)}<span>Photo camera</span></button>
        <button type="button" class="pause-bugshot liquid-glass" data-shot-preview data-shot="bugshot" aria-label="Save a Bugshot with diagnostics" data-tip="Save a Bugshot with diagnostics (B copies to clipboard)">${pauseIcon(BUGSHOT_ICON)}<span>Bugshot</span></button>
        <button type="button" class="pause-ultrashot liquid-glass" data-shot-preview data-shot="ultrashot" aria-label="Save an Ultrashot">${pauseIcon(ULTRASHOT_ICON)}<span>Ultrashot</span></button>
        <div class="pause-capture-status">
          <span class="pause-shot-hint" role="status" aria-live="polite" hidden></span>
          <span class="pause-shot-keys" id="pause-shot-keys" aria-hidden="true">S saves a screenshot. W, A, D or the arrows resume.</span>
        </div>
      </div>
      <div class="pause-utility">
        <button type="button" class="pause-exit liquid-glass" aria-label="Exit world" aria-haspopup="dialog">${pauseIcon(LEAVE_WORLD_ICON)}<span>Exit world</span></button>
        <button type="button" class="pause-about liquid-glass" aria-haspopup="dialog" aria-label="Help and controls">${pauseIcon(WELCOME_ICON)}<span>Help</span></button>
        <button type="button" class="pause-switch liquid-glass" aria-label="Switch vehicles" aria-haspopup="dialog">${pauseVehicleIcon()}<span>Switch Vehicles</span></button>
        <button type="button" class="pause-shot liquid-glass" data-shot-preview data-shot="shot" aria-label="Save a screenshot" aria-describedby="pause-shot-keys">${pauseIcon(SHOT_ICON)}<span>Screenshot <kbd class="keycap">S</kbd></span></button>
        <button type="button" class="pause-report liquid-glass" aria-haspopup="dialog" aria-label="Report a bug" data-tip="Report a bug">${pauseIcon(REPORT_ICON)}<span class="pause-long">Report a bug</span></button>
        <button type="button" class="pause-daydream liquid-glass" aria-label="Start Daydream" data-tip="Start Daydream">${pauseIcon(DAYDREAM_ICON)}<span class="pause-long">Daydream</span></button>
      </div>
    </div>
    <div class="live-photo-bar" role="group" aria-label="Live Photo Camera" hidden>
      <span class="live-photo-status" role="status" aria-live="polite"></span>
      <div class="live-photo-controls">
        <button type="button" class="live-photo-shot liquid-glass" aria-label="Take a live screenshot">${pauseIcon(SHOT_ICON)}<span>Capture <kbd class="keycap">C</kbd></span></button>
        <button type="button" class="live-photo-ultra liquid-glass" aria-label="Take an Ultrashot">${pauseIcon(ULTRASHOT_ICON)}<span>Ultrashot <kbd class="keycap">U</kbd></span></button>
        <button type="button" class="live-photo-hide liquid-glass" aria-label="Hide photo interface">${pauseIcon(HIDE_HUD_ICON)}<span>Hide UI <kbd class="keycap">H</kbd></span></button>
        <button type="button" class="live-photo-exit liquid-glass" aria-label="Exit Live Photo Camera">${pauseIcon(EXIT_PHOTO_ICON)}<span>Done <kbd class="keycap">Esc</kbd></span></button>
      </div>
    </div>
    <div class="live-photo-restore" hidden>
      <button type="button" class="live-photo-restore-shot liquid-glass" aria-label="Take a live screenshot">${pauseIcon(SHOT_ICON)}<span>Capture</span></button>
      <button type="button" class="live-photo-restore-ui liquid-glass" aria-label="Show photo interface">${pauseIcon(HIDE_HUD_ICON)}<span>Show UI</span></button>
    </div>
    <button type="button" class="pause-veil" hidden><strong>Paused</strong><span class="pause-hints"><span class="pause-how">Click to resume</span><span class="pause-how pause-drag-hint">Repositioning camera for screenshot</span></span><small hidden>The world carries on without you.</small></button>
    <div class="resume-status" role="status"></div>
    <aside class="spawn-help" role="status" hidden><strong>Controls</strong><div></div><small></small></aside>
    <div class="shell-toast" role="status" aria-live="polite" hidden></div>`
    // Rewrite only the two guide disclosures, never invite or networking links.
    pinLicenses(this.element.querySelector('.in-play-about')!)
    document.body.append(this.element); document.body.classList.add('has-game-shell')
    this.fpsMeter = new FpsMeter(this.element, game.performance, game.profiler)
    this.invite = new InviteView(this.element, () => this.closeJoin(), () => { void this.copyInvite() })
    this.matchHud = new MatchHud(this.element, () => audio.cue('tick'))
    this.overlay = this.element.querySelector('.shell-overlay')!
    this.nameInput = this.element.querySelector('#shell-name')!; this.roomInput = this.element.querySelector('#shell-room')!
    // The room caps UTF-16 length. Keep link names within that limit without cutting a character.
    const linkedName = cleanPlayerName(entryName ?? '').slice(0, MAX_NAME_LENGTH).replace(/[\ud800-\udbff]$/, '').trimEnd()
    const identity = linkedName ? { name: linkedName, source: 'link' as const } : loadPlayerName()
    this.nameInput.value = identity.name
    this.nameSource = identity.source
    this.speed = this.element.querySelector('.shell-speed strong')!
    this.forwardHold = this.element.querySelector('.buggy-forward-hold')!
    this.launchPlate = this.element.querySelector('.launch-plate')!
    this.launchWord = this.launchPlate.querySelector('span')!
    this.panels = new SlidingPanels(this.element.querySelector('.lobby-panels')!)
    const shellMsgEl = this.element.querySelector<HTMLElement>('.shell-message')!
    const totals = document.createElement('footer')
    totals.className = 'galaxy-totals-footer'
    this.element.querySelector('.galaxy-ui')!.append(totals)
    this.lobbyTotals = mountLobbyTotals(totals)
    this.abort.signal.addEventListener('abort', () => this.lobbyTotals.dispose(), { once: true })
    this.game.input.onHorn = down => { if (down) this.audio.hornDown(); else this.audio.hornUp() }
    this.toastStack = new ToastStack(this.element.querySelector<HTMLElement>('.shell-toast')!, text => { shellMsgEl.textContent = text })
    // The world's composition, named once as its music comes in (#848). Keyed, so a change of world replaces it.
    this.audio.onNowPlaying = title => this.firstLook.tell([`Now playing: ${title}`, { key: 'music', durationMs: 5000 }])
    // Unified gameplay action toasts for camera mode (C) and headlights toggles (#540).
    this.toastParamUnsub = params.onChange((id, _value, source) => {
      if (!this.started || this.transitioning || source === 'preset') return
      if (id === camMode.def.id) {
        const mode = normalizeCameraMode(camMode.value)
        if (mode !== this.lastCamModeToast) {
          this.lastCamModeToast = mode
          this.toast(cameraModeToastText(mode), { key: 'camera', durationMs: 2600 })
        }
      } else if (id === headlightsEnabled.def.id) {
        const on = Boolean(headlightsEnabled.value)
        if (on !== this.lastHeadlightsToast) {
          this.lastHeadlightsToast = on
          this.toast(headlightsToastText(on), { key: 'headlights', durationMs: 2200 })
        }
      }
    })
    // The lobby's Multiplayer panel, which drew this board, is gone (the in-play board is the
    // Players card's). The board stays, detached, for its join and leave messages.
    this.board = new Scoreboard(document.createElement('div'), text => {this.firstLook.tell([text],DEFAULT_DURATION_MS/1000);if(/joined/i.test(text))audio.cue('join');else if(/left/i.test(text))audio.cue('leave');else if(/tagged| is it/i.test(text))audio.cue('tag')})
    this.hudBoard = new Scoreboard(this.element.querySelector('.hud-scoreboard')!, () => {}, {
      pick: (id, button, keyboard) => this.playerPanel.pick(id, button, keyboard),
      hoverRow: (id, button) => this.playerPanel.hoverRow(id, button),
      leave: () => this.playerPanel.leave(),
      openId: () => this.playerPanel?.openId ?? null,
    })
    this.abort.signal.addEventListener('abort', persistGatewayGun(), { once: true })
    this.touch = new TouchControls(game.input); this.element.classList.toggle('has-touch', this.touch.layout)
    this.syncWorldBiome()
    // TAG reads the gear in hand: Plasma Tag streams while held, other gear sends on the lift,
    // and Cancel drops a charge or carry the way the in-play guide does (src/ui/tagStick.ts).
    this.touch.tag = {
      mode: () => {
        const rack = (window as unknown as { miraNet?: { gear?: GearRack } }).miraNet?.gear
        if (!rack) return 'stream'
        const controls = rack.controls()
        return tagModeFor(controls.gear, controls.actions[0])
      },
      tap: () => {
        const rack = (window as unknown as { miraNet?: { gear?: GearRack } }).miraNet?.gear
        if (rack) rack.tap(); else game.input.external.fire = true
      },
      cancel: () => { this.cancelActions?.(); game.input.external.fire = false },
    }
    // The gear drum at the centre-left edge, in both cursor states: the gear in hand, its
    // neighbours, and the controls that apply right now. On touch it adds buttons for the
    // gear's extra actions (the Grapple's Let out and Let go).
    this.gearSelector = new GearSelector(this.element, () => this.gearSource(), {
      touch: this.touch.layout, thumbs: this.touch.available ? () => this.touch.inUse : undefined, onSelect: () => this.audio.cue('click'),
    })
    // Under the drum, the driven vehicle's accessories (Zorb, wings, jet mode...), each with its
    // key and its state (src/vehicles/accessories.ts). Part of the left column, hud-column.css.
    this.accessories = new AccessoryControls(this.element, game.input, () => this.audio.cue('click'), this.abort.signal)
    // Under them, the column's Chat row: opens chat and shows its unread count through chatLink.
    new ChatRow(this.element, this.abort.signal)
    // Below them, the contextual help: the vehicle's keys and situational prompts (ContextHelp.ts, issue 82).
    this.help = new ContextHelp(this.element, action => this.helpAction(action))
    const signal = this.abort.signal
    preventPanelZoom(this.element, signal)
    this.followPointer(signal)
    this.menuVisible = true; this.overlay.hidden = false; this.overlay.inert = false; if (this.galaxy) this.galaxy.enabled = true
    setBannerHologramPaused(this.straightIn)
    setHudDissolvePaused(this.straightIn)
    if (!this.straightIn) prepareHudDissolve(this.element, 'radial')
    setNativeGameState(false, 'none')
    this.releaseCursor()
    // The world inspector and the display for when the cursor is captured (inspector/).
    this.inspector = new Inspector(this.element, {
      summary: id => this.inspectorSummary(id),
      // Vehicles are chosen in play only (the lobby offers planets). One design each.
      vehicles: () => {
        const out = this.inspectorVehicles
        out.options = playVehicles()
        out.current = this.activeVehicleKind === 'buggy' ? 'buggy-syn3h' : this.activeVehicleKind
        out.pending = this.pendingVehicle
        const cfgs = vehicleConfigs(this.activeVehicleKind)
        out.configs = cfgs.length > 1 ? cfgs : undefined
        out.config = this.activeVehicleConfig
        return out
      },
      onVehicle: id => this.switchVehicle(id as VehicleKind),
      onVehicleConfig: id => this.switchVehicleConfig(id),
      playerName: () => this.playerName,
      onRename: name => this.setPlayerName(name),
      rollName: () => rollPlayerName().name,
      colors: () => this.currentColors(),
      onColor: (key, value) => this.setTint(key, value),
      onRandomizeColors: () => this.randomizeTint(),
      onOpenPalette: () => this.openColorPalette(),
      onSaveWorld: () => this.saveWorld(),
      // Phones keep one card open at a time; the query matches the sidebar's phone layout
      // (inspector/motion.css). Which cards are open survives a reload.
      oneOpen: () => this.touch.layout || this.mqCompact.matches,
      // Single-panel view applies to touch screens and compact desktop windows; phone motion/close X stay touch-only.
      closePanels: () => this.returnToDriving(),
      singlePanel: () => this.touch.layout || this.mqCompact.matches,
      phonePanels: () => this.touch.layout,
      cursorCaptured: () => document.pointerLockElement === this.game.canvas,
      rememberOpen: 'mira.sidebar.open',
      // Under the Control tips switch: bring every tip back, for a player who wants them again.
      groupActions: group => {
        if (group !== 'Input') return null
        const row = document.createElement('div'); row.className = 'card-actions'; row.dataset.search = 'control tips show again help keys'
        const again = document.createElement('button'); again.type = 'button'; again.className = 'panel-action'; again.textContent = 'Show tips again'
        again.addEventListener('click', () => { this.tips.forget(); this.inspector.setStatus('Tips will show again for each vehicle.') })
        row.append(again); return row
      },
      searchActions: () => this.searchCommands(),
      // A new player: Game open on a desktop; touch screens and compact desktops start from the list.
      startOpen: this.touch.layout || this.mqCoarse.matches || this.mqCompact.matches ? [] : ['game'],
      startClosed: true,
    })
    // The owner's rule, 15 November 2026: "Panels being open or closed should be a simple
    // function of cursor locking." With the cursor captured you are driving and only the
    // display shows; with it free the panels are open. There is no stored open or closed
    // state: `syncPanels` derives it from the real lock, every frame and on every lock event.
    this.inspector.open = false
    clipSearchResults(this.inspector.element, signal)
    const railTop = this.inspector.element.querySelector('.wi-top')!
    const players = document.createElement('div')
    players.innerHTML = `<div class="rail-player-body" data-search="players roster room invite welcome about how to play help connection diagnostics mute bots bot count keep full count materialize near player spawn point">
      <div class="rail-universe" hidden></div>
      <div class="rail-session-bots">
        <div class="rail-bot-heading"><label for="session-bot-count">Bots</label><output for="session-bot-count"></output></div>
        <div class="rail-bot-controls">
          <button type="button" class="rail-bot-step" data-step="-1" aria-label="Fewer bots">−</button>
          <input id="session-bot-count" type="range" aria-label="Requested bot count">
          <button type="button" class="rail-bot-step" data-step="1" aria-label="More bots">+</button>
        </div>
      </div>
      <p class="rail-bot-note" hidden></p>
      ${switchHtml('rail-bots-keep', 'Keep full count')}
      ${switchHtml('rail-bots-near', 'Materialize near player')}
      ${switchHtml('rail-diagnostics', 'Connection diagnostics')}
      <div class="rail-banished" hidden></div>
      <div class="card-actions rail-actions rail-session-actions"><button type="button" class="panel-action rail-invite">Invite players</button><button type="button" class="panel-action rail-about" aria-haspopup="dialog">About Mira</button></div>
    </div>`
    players.querySelector('.rail-player-body')!.prepend(this.element.querySelector('.hud-scoreboard')!)
    // Players-card rows open the player panel, beside the sidebar (src/ui/players).
    this.playerPanel = new PlayerPanel(this.element, () => this.inspector.element, {
      muteForMe: (id, muted) => this.sessionNet()?.chat.mute(id, muted),
      muteForAll: (id, muted) => this.playerHooks.muteForAll?.(id, muted),
      moderation: id => this.playerHooks.moderation?.(id) ?? { ok: false, reason: 'unknown' },
      eject: (id, stop) => this.playerHooks.eject?.(id, stop),
      botTraits: id => this.playerHooks.botTraits?.(id) ?? null,
      setBotTrait: (id, trait, value) => this.playerHooks.setBotTrait?.(id, trait, value),
      resetBotTraits: (id, traits) => this.playerHooks.resetBotTraits?.(id, traits),
      setBotKind: (id, kind) => this.playerHooks.setBotKind?.(id, kind),
      canReport: () => this.playerHooks.canReport?.() ?? false,
      report: (id, reason, note) => this.playerHooks.report?.(id, reason, note) ?? Promise.resolve({ ok: false, status: 'unavailable' }),
      sharesLocation: () => shareLocation.value,
      phone: () => this.mqPhone.matches,
      changed: () => this.hudBoard.syncExpanded(),
      ejectVisibilityChanged: () => this.syncThrottleBlock(),
    })
    this.playerPanel.setRoster(() => this.sessionPlayers)
    this.banished = new BanishedList(players.querySelector<HTMLElement>('.rail-banished')!)
    const botControls = players.querySelector<HTMLElement>('.rail-session-bots')!
    const botInput = botControls.querySelector('input')!
    const [minus, plus] = botControls.querySelectorAll('button')
    // The bot count's only control in play, so it carries the shared reset (resetControl.ts), as
    // Connection diagnostics does. The current host owns the count even in an unlocked room.
    this.sessionBotsReset = resetButton(() => this.setRequestedBots(botCount.def.default))
    botControls.dataset.settingId = botCount.def.id; botControls.classList.add('has-reset'); botControls.append(this.sessionBotsReset.element)
    this.sessionBots = { input: botInput, output: botControls.querySelector('output')!, minus, plus }
    this.sessionBotsNote = players.querySelector<HTMLElement>('.rail-bot-note')!
    const keepField = players.querySelector<HTMLElement>('.rail-bots-keep')!, keepReset = resetButton(() => { if (canManageBots()) params.set(botsKeepCount.def.id, botsKeepCount.def.default, 'local') })
    keepField.dataset.settingId = botsKeepCount.def.id; keepField.classList.add('has-reset'); keepField.append(keepReset.element)
    const keepInput = keepField.querySelector<HTMLInputElement>('input')!
    const setKeep = this.bindField(keepField, signal)
    keepInput.addEventListener('change', event => {
      if (canManageBots()) params.set(botsKeepCount.def.id, (event.target as HTMLInputElement).checked)
    }, { signal })
    this.sessionBotsKeep = {
      field: keepField,
      input: keepInput,
      set: on => { setKeep(on); keepReset.set({ changed: canManageBots() && on !== botsKeepCount.def.default, defaultText: switchWord(botsKeepCount.def.default), name: 'Keep full count' }) },
    }
    const nearField = players.querySelector<HTMLElement>('.rail-bots-near')!, nearReset = resetButton(() => { if (canManageBots()) params.set(botsSpawnNearPlayer.def.id, botsSpawnNearPlayer.def.default, 'local') })
    nearField.dataset.settingId = botsSpawnNearPlayer.def.id; nearField.classList.add('has-reset'); nearField.append(nearReset.element)
    const nearInput = nearField.querySelector<HTMLInputElement>('input')!
    const setNear = this.bindField(nearField, signal)
    nearInput.addEventListener('change', event => {
      if (canManageBots()) params.set(botsSpawnNearPlayer.def.id, (event.target as HTMLInputElement).checked)
    }, { signal })
    this.sessionBotsNear = {
      field: nearField,
      input: nearInput,
      set: on => { setNear(on); nearReset.set({ changed: canManageBots() && on !== botsSpawnNearPlayer.def.default, defaultText: switchWord(botsSpawnNearPlayer.def.default), name: 'Materialize near player' }) },
    }
    botInput.min = String(botCount.def.min)
    botInput.max = String(botCount.def.max)
    botInput.step = String(botCount.def.step)
    botInput.addEventListener('input', () => this.setRequestedBots(botInput.value), { signal })
    for (const button of [minus, plus]) {
      button.addEventListener('click', () => this.setRequestedBots(botCount.value + Number(button.dataset.step) * Number(botInput.step)), { signal })
    }
    const unsubscribeBots = params.onChange(id => {
      if (id === botCount.def.id || id === botsKeepCount.def.id || id === botsSpawnNearPlayer.def.id || id === qualityParam.def.id || id === graphicsLevel.def.id) this.syncSessionBots()
      if (id === qualityParam.def.id || id === graphicsLevel.def.id || id === thermalGuard.def.id) this.galaxy?.syncQuality()
    })
    signal.addEventListener('abort', unsubscribeBots)
    const unsubscribeThermal = onThermal(status => {
      if (this.hostThermal === status) return
      this.hostThermal = status
      this.galaxy?.syncQuality()
    })
    signal.addEventListener('abort', unsubscribeThermal)
    this.syncSessionBots()
    this.sessionCard = this.inspector.addCard('players', 'Players', players, () => {
      const people = this.playerCount, bots = this.sessionBotCount
      return people || bots ? `${formatInt(people)} ${people === 1 ? 'player' : 'players'}, ${formatInt(bots)} ${bots === 1 ? 'bot' : 'bots'}` : ''
    }, { after: 'game', owns: () => [botCount.def.id, botsKeepCount.def.id, botsSpawnNearPlayer.def.id, diagnostics.def.id] })
    // Performance follows World; its controls remain part of the searchable card stack.
    if (game.quality) {
      game.quality.manualChange = (level, apply) => {
        // First entry prepares the chosen preset during descent. An existing session
        // can resume directly from Settings, so prepare a cold preset under its veil.
        if (!this.started || this.transitioning || game.quality.isUltraCapturing) { apply(); return }
        if (!this.qualityVeil && game.manualQualityReady(level)) { apply(); return }
        this.queuedQuality = { level, apply }
        if (!this.qualityVeil) void this.applyQualityBehindVeil()
      }
      game.quality.needsPostWarm = (shedOverride?: number) => game.postGraphNeedsBuild(shedOverride)
      game.quality.preparePostChange = (label, apply, rollback) => this.queuePostChange(label, apply, rollback)
    }
    // The bottom-centre strip has one owner (bottom-stack.css): a column that lays out everything
    // that wants that place, so two can never overlap. The pause bar, the driving notices (the
    // slow-frames offer, race status), the entry's "Preparing world" line and the dev server's
    // "New build available" button all live in it, in a fixed order.
    this.bottomStack.append(this.cockpitZoom.element)
    const noticeStack = this.bottomStack
    noticeStack.className = 'bottom-stack drive-notices'
    this.element.append(noticeStack)
    // `has-bottom-notice` on the shell replaces the root-anchored :has(> .bottom-stack > :not([hidden])) rules.
    watchBottomNotice(this.element, noticeStack, this.abort.signal)
    noticeStack.append(this.element.querySelector('.pause-actions')!)
    // tools/manual-reload.mjs appends its button to <body> on mira:new-build: adopt it here.
    const adoptBuildNotice = () => { if (signal.aborted) return; const notice = document.getElementById('mira-build-notice'); if (notice && notice.parentElement !== noticeStack) noticeStack.prepend(notice) }
    adoptBuildNotice()
    let buildNoticeTimer: ReturnType<typeof setTimeout> | undefined
    window.addEventListener('mira:new-build', () => { clearTimeout(buildNoticeTimer); buildNoticeTimer = setTimeout(adoptBuildNotice) }, { signal })
    signal.addEventListener('abort', () => clearTimeout(buildNoticeTimer), { once: true })
    this.performancePanel = new PerformancePanel(this.element, () => this.showPanels(), this.game.quality, this.inspector, noticeStack, this.game.profiler)
    // The lobby's settings: Settings above Welcome and Updates in the lower right of the galaxy,
    // the running version in the lower left, and a right-hand card of what acts in the lobby
    // (LobbySettings). The presentation toggle and host controls are built here and wired below.
    const holder = document.createElement('div'); holder.innerHTML = presentationHtml + hostHtml
    this.presentationToggle = holder.querySelector('.presentation-toggle')!; this.hostControls = holder.querySelector('.host-controls')!
    this.lobbySettings = new LobbySettings(this.element, {
      quality: this.game.quality, host: this.hostControls, build,
      playerName: () => this.playerName, rename: name => this.setPlayerName(name),
      menuOpening: () => this.biomeBanner?.close(false),
      // The card and a sheet never show together: the card takes over from an open sheet.
      opening: () => { for (const sheet of this.lobbySheets) sheet.close(false); this.mobileNudge?.sync() },
      onPortalOpen: () => this.closeOpenPanelsForPortal(),
      onPortalClose: () => this.mobileNudge?.sync(),
      canReplayOpening: () => !!this.galaxy && !this.playing && !this.dropping && this.panels.active === 'index' && levelNumber(graphicsLevel.value) > 0,
      replayOpening: mode => this.galaxy?.replayOpening(mode),
      gameInspector: () => this.inspector.element,
      hostSummary: () => this.hostControls.querySelector('.host-note')!.textContent ?? '', inRoom: () => { const net = hostControls(); return net?.connected === true && (net.isHost || canEditWorld()) }, cue: () => this.audio.cue('click'),
    })
    const lobby = this.element.querySelector<HTMLElement>('.galaxy-ui')!
    lobby.append(this.lobbySettings.dock, this.lobbySettings.versionDock)
    if (previewEnabled(location.hostname, flashSwitches.capture)) void loadPreviewBuild(lobby, signal)
    this.lobbySpotlight = new LobbySpotlight(this.element, signal, {
      // A hybrid's fixed panel layout can outlast the last touch. Teach the input in use.
      touch: () => this.touch.inUse,
      guideVehicle: () => ({
        kind: this.activeVehicleKind, config: this.activeVehicleConfig, subMode: this.hoverSubMode,
        zorbed: this.drivenVehicle?.zorbed,
        jumpOnSpace: 'jumpOnSpace' in game.input && game.input.jumpOnSpace === true,
      }),
      leftHanded: () => Boolean(params.get('touch.leftHanded')?.value),
      closed: () => {
        if (this.galaxy?.backdrop === SHEET_BACKDROP) this.galaxy.backdrop = 1
        if (this.searchInPlay) {
          // Back to the world as after the guide: driving resumes on the next press, nothing held over.
          this.searchInPlay = false
          if (this.welcomePaused && this.userPaused) {
            if (this.pauseControl) this.pauseControl.resume('user')
            else this.applyPause(false, null)
          }
          this.welcomePaused = false
          this.game.input.suspended = this.userPaused || this.menuVisible || this.inviteOpen || this.exitAsking || this._livePhotoOpen || Boolean(this.portalInPlay)
          this.touch.enabled = !this.game.input.suspended
          this.syncPanels()
        }
      },
      settings: () => {
        const results = this.lobbySettings.spotlightSettings()
        if (this.playing) this.inspector.addSearchSettings(results, (id, query) => this.showCard(id, query))
        return results
      },
      actions: () => this.searchCommands(),
      places: query => this.placeResults(query),
      worldFinder: () => (this.playing ? this.guide?.source ?? null : null),
      controlsMounted: () => this.lobbySettings.syncSearchControls(),
      savedWorlds: () => {
        // Saved and public worlds can only be opened from the lobby.
        if (this.playing) return []
        try {
          return this.savedWorlds.read().entries.map(entry => ({
            kind: 'saved', id: entry.id, label: savedName(entry),
            detail: planetById(entry.recipeId)?.label ?? entry.recipeId,
            ...(entry.recipeId === 'ares' || entry.recipeId === 'badlands' ? { keywords: 'mars' } : {}),
            activate: () => this.showSavedPlanetDetails(entry, this.lobbySettings.search),
          }))
        } catch {
          return []
        }
      },
      publicResults: async (query, request) => {
        if (this.playing) return []
        if (!this.galaxy || !this.publicDirectoryVisible()) throw new Error('Public search is unavailable')
        const { searchPublicRooms } = await import('./galaxy/publicSearch')
        request.throwIfAborted()
        const results = await searchPublicRooms(query, request)
        if (!this.publicDirectoryVisible()) throw new Error('Public search is unavailable')
        return results.flatMap(result => {
          const address = publicRoomAddress(result.room.room)
          const world = this.galaxyWorlds.find(world => world.id === result.room.recipeId)
          if (!address || !world) return []
          return [{
            ...result,
            activate: () => this.inspectSpotlightRoom(result, world, address),
            confirm: result.kind === 'player' ? async (signal: AbortSignal) => {
              if (!this.publicDirectoryVisible()) throw new Error('Public search is unavailable')
              const fresh = await searchPublicRooms(result.label, signal)
              if (!this.publicDirectoryVisible()) throw new Error('Public search is unavailable')
              const match = fresh.find(hit => hit.kind === 'player' &&
                hit.label === result.label && publicRoomAddress(hit.room.room) === address)
              return match ? () => this.inspectSpotlightRoom(match, world, address) : undefined
            } : undefined,
          }]
        })
      },
    })
    this.lobbySettings.search.addEventListener('click', () => { if (this.menuVisible) this.openSearch(this.lobbySettings.search) }, { signal })
    window.addEventListener(PORTAL_OPENED, () => this.setPlayerName('Aubrey'), { signal })
    // The version beside the lobby's settings gear opens What's new.
    this.lobbySettings.version.addEventListener('click', () => { this.audio.cue('click'); this.showUpdates() }, { signal })
    // About and Updates, each its own sheet from its icon above the gear. Their content is
    // built on first open, so nothing in them is requested before the player asks.
    const edges = () => this.galaxy?.wordmarkEdges() ?? null
    // Behind a sheet the galaxy dims a little and holds still, as behind a panel; it comes back once both are closed.
    // ...and the name moves back down from over it (Galaxy.markLift).
    const closed = () => {
      if (this.lobbySheets.some(s => s.isOpen)) return
      this.lobbySettings.about.classList.remove('is-current'); this.lobbySettings.about.removeAttribute('aria-current')
      this.lobbySettings.keep.classList.remove('is-current'); this.lobbySettings.keep.removeAttribute('aria-current')
      if (this.galaxy) { this.galaxy.markLift = 0; this.galaxy.worlds = 1 }
      if (this.galaxy && this.panels.active === 'index' && !this.playing) this.galaxy.backdrop = 1
      this.mobileNudge?.sync()
    }
    // While the name rises to stand over an open sheet, the sheet follows it (LobbySheet).
    // (While the view eases to bring the name into view, Galaxy.frameName, the edges are where
    // it will land, so the sheet holds still.)
    const following = () => !!this.galaxy && this.galaxy.liftShown !== (this.galaxy.markLift > 0 ? 1 : 0)
    // The Welcome guide's content (src/ui/welcome): mounted on first open, its images loading on each.
    this.aboutSheet = new LobbySheet(this.element, { name: 'about', title: 'Welcome to Mira', width: WELCOME_WIDTH, bleed: true, balance: true, edges, following, home: () => this.lobbySettings.about, closed, cue: () => this.audio.cue('click'), fill: body => { this.lobbyWelcome = mountWelcome(body, { where: 'lobby', signal }) }, opened: () => this.lobbyWelcome?.opened() })
    const aboutHeading = this.aboutSheet.element.querySelector('h2')!
    bindPortalHeading(aboutHeading, signal, () => {
      openPortal(aboutHeading, signal, {
        onBeforeOpen: () => this.closeOpenPanelsForPortal(),
        onClose: () => this.mobileNudge?.sync(),
      })
    })
    this.keepSheet = new LobbySheet(this.element, { name: 'keep', title: 'Keep Mira', width: KEEP_WIDTH, balance: true, edges, following, home: () => this.lobbySettings.keep, closed, cue: () => this.audio.cue('click'), fill: body => { this.lobbyKeep = mountKeep(body) }, opened: () => this.lobbyKeep?.refresh() })
    this.updatesSheet = new LobbySheet(this.element, {
      name: 'updates', title: 'Updates', edges, following, home: () => this.lobbySettings.version, closed, cue: () => this.audio.cue('click'),
      fill: (body, panel) => {
        panel.querySelector('.lobby-sheet-close')!.insertAdjacentHTML('beforebegin', githubReleasesHtml())
        body.insertAdjacentHTML('beforeend', updatesSheetHtml())
      },
      opened: body => {
        const list = body.querySelector<HTMLElement>('.about-updates')!
        list.scrollTop = 0
        void fillUpdates(list)
      },
    })
    this.lobbySettings.about.addEventListener('click', () => this.openLobbySheet(this.aboutSheet), { signal })
    this.lobbySettings.keep.addEventListener('click', () => this.openLobbySheet(this.keepSheet), { signal })
    // Settings opens its own right-hand card (LobbySettings handles its button).
    // The top row (the owner, 17 November 2026): controls side by side with no
    // plate around them, sized like a card's title row so the row reads as the first of the
    // stack. Search takes the free width. The world's name is in the World card's summary.
    const command = document.createElement('div'); command.className = 'rail-command'
    command.innerHTML = `<button type="button" class="rail-pause wi-glass" aria-label="Pause" data-tip="Pause">${railIcon(PAUSE_ICON)}</button>
      <button type="button" class="rail-help wi-glass" aria-label="Help and controls" data-tip="Help and controls" aria-haspopup="dialog">${railIcon(HELP_ICON)}</button>
      <button type="button" class="exit-world wi-glass" aria-label="Leave world" data-tip="Leave world">${railIcon(LEAVE_WORLD_ICON)}</button>`
    const search = railTop.querySelector<HTMLInputElement>('.wi-search')!; search.classList.add('wi-glass'); command.prepend(search)
    search.insertAdjacentHTML('afterend', SEARCH_TOOLS)
    bindSearchClear(command, search, signal)
    const pause = command.querySelector<HTMLButtonElement>('.rail-pause')!
    pause.before(fullscreenButton('rail', signal))
    const railHelp = command.querySelector<HTMLButtonElement>('.rail-help')!
    railHelp.addEventListener('click', () => this.openSearch(railHelp, 'rail'), { signal })
    // Under the stack, only what docks there now and then: the update chip and a slow-frames
    // recommendation (PerformancePanel). Empty, it takes no space.
    const foot = document.createElement('div'); foot.className = 'rail-foot'
    railTop.remove()
    const cards = this.inspector.element.querySelector('.wi-cards')!
    cards.before(command); cards.after(foot)
    // What Search finds in the world stands between the field and the settings it filters.
    this.guide = new WorldGuide(search, this.element, { picked: pinned => this.guidePicked(pinned) }, signal)
    command.after(this.guide.finder.element)
    noticeStack.prepend(this.guide.chip.element)
    // The column's width and its grab handle (sidebarWidth.ts). Mounted before the shell's own
    // keydown listener, so the handle's arrow keys resize instead of driving.
    mountSidebarResize({ shell: this.element, rail: this.inspector.element, signal })
    // Phones: Close panels, at the foot of the panels under the thumb, back to driving.
    // No glass: a label and chevrons with the HUD's own drop shadow (the owner, 26 November 2026).
    const closeAll = document.createElement('button'); closeAll.type = 'button'; closeAll.className = 'panels-close'
    closeAll.innerHTML = '<span aria-hidden="true" class="nav-chevrons">»</span><span>Close controls</span>'
    this.inspector.element.append(closeAll)
    closeAll.addEventListener('click', () => this.returnToDriving(), { signal })
    const refreshOpenSwitcher = () => {
      if (this.vehicleSwitcher?.open) this.fillVehiclePicker(this.vehicleSwitcher)
    }
    window.addEventListener(CREATOR_KEY_EVENT, refreshOpenSwitcher, { signal })
    window.addEventListener(VEHICLE_ACCESS_EVENT, refreshOpenSwitcher, { signal })
    // Phones: a tap on the open game beside the panels closes them (the owner, 26 November 2026:
    // "tapping anywhere left of the panels ... should, of course, close the panels"), and does
    // nothing else: the touch never reaches the game, so no shot and no steer. Only a tap: a
    // drag, or a touch that started inside the panels, closes nothing.
    let outside: { id: number; x: number; y: number; at: number; scrolls: boolean } | null = null
    // All touch screens (phones, foldables, tablets) show Close controls and allow tapping any
    // non-button area outside the open controls to close them and return to driving.
    // On a laptop's desktop layout a finger does the same; its mouse captures the cursor there instead (#972).
    const panelsUp = () => (this.touch.layout || this.touch.inUse) && this.playing && this.inspector.open && !this.worldInUse()
    /** Whether a press is beside the panels; 'scroll' when the list has the touch and may still scroll by it. */
    const beside = (event: PointerEvent): boolean | 'scroll' => {
      const target = event.target
      if (!(target instanceof Element)) return false
      // Chrome hands a finger that only came near a button to that button. Left of the cards' drawn
      // edge it closes the panels all the same (#1463). The width handle there is not among these.
      if (event.pointerType === 'touch' && this.inspector.element.contains(target) && target.closest('.wi-cards, .rail-command, .rail-foot, .panels-close')) {
        const card = target.closest('.wi-card') ?? [...cards.querySelectorAll('.wi-card')].find(card => card.clientWidth) ?? command
        if (event.clientX < card.getBoundingClientRect().left) return 'scroll'
      }
      // The inspector extends below Close panels. Its bare layout boxes are backdrop.
      if (target === this.inspector.element || target === command || target === foot) return true
      if (target === cards) {
        // The list's empty area, and any point off the list that Chrome handed to it. A native
        // scrollbar owns its gutter.
        const box = cards.getBoundingClientRect(), x = event.clientX - box.left - cards.clientLeft
        const off = event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom
        return off ? 'scroll' : x >= 0 && x < cards.clientWidth
      }
      // Never swallow taps on another interactive button or control (including Close controls itself).
      if (target.closest('button, a, input, select, textarea, label, [role="button"]')) return false
      return !target.closest('.world-inspector, .wi-tooltip, #player-panel, dialog, [aria-modal="true"], .exit-confirm, .chat-menu, .lobby-sheet, .bottom-stack > *, .pause-veil, .in-play-about, .report-sheet, .join-card')
    }
    const swallow = (event: Event) => { event.stopImmediatePropagation(); if (event.cancelable) event.preventDefault() }
    window.addEventListener('pointerdown', event => {
      const press = panelsUp() && beside(event)
      outside = press ? { id: event.pointerId, x: event.clientX, y: event.clientY, at: performance.now(), scrolls: press === 'scroll' } : null
      if (outside) swallow(event)
    }, { capture: true, signal })
    for (const type of ['pointermove', 'touchstart', 'touchmove', 'touchend', 'mousedown', 'mouseup', 'click'] as const) {
      window.addEventListener(type, event => {
        if (!outside) return
        // Refusing the start or a move of a touch would keep it from scrolling the list.
        if (outside.scrolls && (type === 'touchstart' || type === 'touchmove')) event.stopImmediatePropagation()
        else swallow(event)
      }, { capture: true, passive: false, signal })
    }
    window.addEventListener('pointerup', event => {
      const tap = outside; if (!tap || tap.id !== event.pointerId) return
      swallow(event)
      // The click that follows is swallowed too; then the next touch starts fresh.
      setTimeout(() => { outside = null }, 0)
      const tdx = event.clientX - tap.x, tdy = event.clientY - tap.y
      if (tdx * tdx + tdy * tdy < 144 && performance.now() - tap.at < 600) this.returnToDriving()
    }, { capture: true, signal })
    window.addEventListener('pointercancel', () => { outside = null }, { capture: true, signal })
    // Exit world asks first (the owner, 15 November 2026): one stray click on the panels must
    // not throw the player back to the galaxy. Code that calls openMenu() itself is not asked.
    command.querySelector('.exit-world')!.addEventListener('click', () => this.askExit(), { signal })
    const exitConfirm = this.element.querySelector<HTMLElement>('.exit-confirm')!
    exitConfirm.addEventListener('click', event => { if (event.target === exitConfirm) this.answerExit(false) }, { signal })
    exitConfirm.querySelector('.exit-stay')!.addEventListener('click', () => this.answerExit(false), { signal })
    exitConfirm.querySelector('.exit-leave')!.addEventListener('click', () => this.answerExit(true), { signal })
    players.querySelector('.rail-invite')!.addEventListener('click', () => this.openJoin(), { signal })
    players.querySelector('.rail-about')!.addEventListener('click', () => this.openAbout(), { signal })
    // About and Updates as two tabs in the in-play guide; the lobby gives each its own sheet.
    // The Welcome guide fills the About pane now; its pictures wait until the player shows it.
    const aboutPane = this.element.querySelector<HTMLElement>('.in-play-about [data-about-pane="about"]')!
    this.playWelcome = mountWelcome(aboutPane, { where: 'play', signal })
    // In play the Welcome sheet has no title. Its opening line takes the same five taps.
    const welcome = aboutPane.querySelector<HTMLElement>('.welcome-lede')!
    bindPortalHeading(welcome, signal, () => openPortal(welcome, signal, {
      onBeforeOpen: () => this.closeOpenPanelsForPortal(),
    }))
    // A newer live version gets a lobby banner, a sidebar chip in play and a mark by Updates.
    this.updateNotice = new UpdateNotice(signal, () => { this.updateBand(); this.lobbySettings.markUpdate(this.updateNotice.version); this.mobileNudge?.sync() }, undefined,
      (current, pinned) => { this.apartFrom = { current, pinned }; if (this.playing) this.sayApart() }, () => this.rejoinCurrent())
    // A desktop player's pointer is held by the game, so the notice's button cannot be clicked
    // until Esc frees it: show the notice again then, with its full time to be read.
    // Once only, and only if it was first shown while the pointer was held: the issue says once.
    document.addEventListener('pointerlockchange', () => {
      if (!this.apartHeld || !this.playing || document.pointerLockElement) return
      this.apartHeld = false; this.sayApartSoon()
    }, { signal })
    if (import.meta.env.DEV) {
      let hiddenView: { href: string; view: LocalReloadView | undefined } | undefined
      // Capture before the lobby closes its biome card when the document becomes hidden.
      document.addEventListener('visibilitychange', () => {
        hiddenView = document.hidden ? { href: location.href, view: this.localReloadView() } : undefined
      }, { capture: true, signal })
      window.addEventListener('pagehide', event => {
        if (event.persisted || hasPendingUpdateReload()) return
        const snapshot = hiddenView ?? { href: location.href, view: this.localReloadView() }
        rememberLocalReloadView(snapshot.href, snapshot.view)
      }, { signal })
    }
    // With the galaxy, so it goes when a panel opens, play starts or the descent begins. It
    // sits just under the wordmark, and the galaxy leaves it that band (updateBand).
    this.element.querySelector('.galaxy-ui')!.prepend(this.updateNotice.banner)
    foot.append(this.updateNotice.chip)
    const pauseHelp = this.element.querySelector<HTMLButtonElement>('.pause-about')!
    pauseHelp.addEventListener('click', () => this.openSearch(pauseHelp, 'pause'), { signal })
    this.element.querySelector('.pause-daydream')!.addEventListener('click', () => this.startDaydreamFromPause(), { signal })
    this.element.querySelector('.pause-switch')!.addEventListener('click', () => this.openVehicleSwitcher(), { signal })
    // The pause actions sit beside the veil so their clicks never also resume.
    this.element.querySelector('.pause-exit')!.addEventListener('click', () => this.askExit(), { signal })
    signal.addEventListener("abort", onRescue(() => { this.rescueCount++ }), { once: true })
    this.element.querySelector(".pause-bugshot")!.addEventListener("click", () => { void this.takeShot("bugshot") }, { signal })
    this.element.querySelector('.pause-ultrashot')!.addEventListener('click', () => { void this.takeShot("ultrashot") }, { signal })
    this.element.querySelector('.pause-shot')!.addEventListener('click', () => { void this.takeShot() }, { signal })
    this.element.querySelector('.pause-photo')!.addEventListener('click', () => { this.enterLivePhoto() }, { signal })
    this.element.querySelector('.live-photo-shot')!.addEventListener('click', () => { void this.takeLivePhotoShot(false) }, { signal })
    this.element.querySelector('.live-photo-ultra')!.addEventListener('click', () => { void this.takeLivePhotoShot(true) }, { signal })
    this.element.querySelector('.live-photo-hide')!.addEventListener('click', () => { this.setLivePhotoHudHidden(true) }, { signal })
    this.element.querySelector('.live-photo-exit')!.addEventListener('click', () => { this.exitLivePhoto() }, { signal })
    this.element.querySelector('.live-photo-restore-shot')!.addEventListener('click', () => { void this.takeLivePhotoShot(false) }, { signal })
    this.element.querySelector('.live-photo-restore-ui')!.addEventListener('click', () => { this.setLivePhotoHudHidden(false) }, { signal })
    this.livePhotoInput = new LivePhotoInputController({
      onAxes: axes => {
        this.cinematic?.setLivePhotoAxes?.(axes)
        this.syncPausedPhotoPump(axes)
      },
      onLook: (dx, dy) => {
        if (this.cinematic?.livePhotoLook?.(dx, dy) && this.userPaused) this.requestPausedPhotoRedraw()
      },
      onPan: (dx, dy) => {
        if (this.cinematic?.livePhotoPan?.(dx, dy) && this.userPaused) this.requestPausedPhotoRedraw()
      },
      onDolly: (deltaY, deltaMode, source) => {
        if (this.cinematic?.livePhotoDolly?.(deltaY, deltaMode, source) && this.userPaused) this.requestPausedPhotoRedraw()
      },
    })
    // Report a bug (src/ui/report): the same picture and diagnostics, ready to post. Diagnostics' own button pauses first.
    this.reportSheet = new ReportSheet(this.element, { capture: () => this.captureShot(), report: () => this.performanceSource?.diagnosticReport?.(), secrets: () => { const chat = chatOnPage(this.element); return { room: this.room, chat: chat.chat, names: [this.nameInput.value, ...(chat.names ?? [])] } }, fileName: () => shotFileName(this.placeName(), currentPlanet().label, new Date()), touch: () => this.touch.available, closed: () => {} }, signal)
    this.element.querySelector('.pause-report')!.addEventListener('click', () => { void this.reportSheet.open() }, { signal })
    document.addEventListener('mira:report-bug', () => { this.requestPause(); if (this.userPaused) void this.reportSheet.open() }, { signal })
    const guide = this.element.querySelector<HTMLDialogElement>('.in-play-about')!
    guide.querySelector('.about-back')!.addEventListener('click', () => this.closeAbout(), { signal })
    // The dialog's own Escape (cancel) and any other close route through closeAbout.
    guide.addEventListener('cancel', event => { event.preventDefault(); this.closeAbout() }, { signal })
    guide.addEventListener('close', () => this.closeAbout(), { signal })
    // The setting's only control in play, so it carries the shared reset (resetControl.ts).
    const diagnosticsField = players.querySelector<HTMLElement>('.rail-diagnostics')!, diagnosticsReset = resetButton(() => params.set(diagnostics.def.id, diagnostics.def.default, 'local'))
    diagnosticsField.dataset.settingId = diagnostics.def.id; diagnosticsField.classList.add('has-reset'); diagnosticsField.append(diagnosticsReset.element)
    const setDiagnostics = this.bindField(diagnosticsField, signal)
    this.switches.set('diagnostics', on => { setDiagnostics(on); diagnosticsReset.set({ changed: on !== diagnostics.def.default, defaultText: switchWord(diagnostics.def.default), name: 'Connection diagnostics' }) })
    players.querySelector('.rail-diagnostics input')!.addEventListener('change', event => params.set(diagnostics.def.id, (event.target as HTMLInputElement).checked), { signal })
    // Mute audio is a personal setting: the Me card's Audio group has it (audio.muted, the first
    // row there), not this card (the owner, 22 November 2026).
    this.focusHud = new FocusHud(this.element)
    this.raceHud = new RaceHud(this.element, { leave: () => this.onRaceLeave?.(), cancel: () => this.onRaceCancel?.() })
    noticeStack.prepend(this.raceHud.element)
    // Touch has no cursor to capture, so one control switches between driving and the panels. A mouse
    // may have left one captured; showing the panels lets it go.
    const toggle = this.element.querySelector<HTMLButtonElement>('.inspector-toggle')!
    toggle.addEventListener('click', () => { if (this.inspector.open) { this.touchPanels = false; this.syncPanels() } else this.showPanels() }, { signal })
    pause.addEventListener('click', () => { if (this.userPaused) this.requestResume(); else this.requestPause() }, { signal })
    const pauseVeil = this.element.querySelector<HTMLElement>('.pause-veil')!
    this.pauseOrbit = new PauseOrbitController({
      isPaused: () => this.userPaused && !this.aboutOpen && !this.reportSheet?.isOpen && !this.exitAsking,
      onOrbit: (dx, dy) => Boolean(this.cinematic?.orbitWhilePaused?.(dx, dy)),
      onZoom: (deltaY, deltaMode, source) => Boolean(this.cinematic?.zoomWhilePaused?.(deltaY, deltaMode, source)),
      onRedraw: () => this.game.redrawPaused(),
      onFramingChange: framing => this.element.classList.toggle('is-pause-framing', framing),
      onDragChange: dragging => {
        this.element.classList.toggle('is-pause-dragging', dragging)
        if (!dragging && this.userPaused && !signal.aborted) this.whisper(true)
      },
    })
    attachPauseOrbit(pauseVeil, this.pauseOrbit, signal)
    pauseVeil.addEventListener('click', (event) => {
      const now = event.timeStamp > 0 ? event.timeStamp : performance.now()
      if (this.pauseGestures.shouldIgnoreVeilClick(now) || this.pauseOrbit.shouldIgnoreVeilClick(now)) return
      this.requestResume()
    }, { signal })
    this.pauseGestures = new PauseGestureTracker({
      canPause: () => this.canPauseByGesture(),
      isPaused: () => this.userPaused,
      onPause: () => this.requestPause(),
      onTouchCancel: () => this.touch.cancelActive(),
    })
    attachPauseGestures(this.pauseGestures, () => this.canPauseByGesture(), signal)
    // Follow the lock itself, not what was asked for: the browser can drop it on its own
    // (Escape, a switch of window, a system dialog) and can refuse a request.
    // Losing the lock (Escape) also returns the interface to Full, so nobody is left without panels.
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement === this.game.canvas) {
        this.daydreamScenicUnlocked = false; this.daydreamLockGraceUntil = 0
      } else {
        this.daydreamScenicUnlocked = false; this.daydreamLockGraceUntil = 0
        setInterfaceMode(0)
      }
      this.syncPanels()
    }, { signal })
    document.addEventListener('pointerlockerror', () => this.syncPanels(), { signal })
    window.addEventListener('mira:daydream', ((event: CustomEvent<{ active: boolean }>) => {
      const active = Boolean(event.detail?.active)
      this.element.classList.toggle('is-daydream', active)
      if (!active && (this.daydreamScenicUnlocked || this.daydreamLockGraceUntil > 0)) {
        this.daydreamScenicUnlocked = false
        this.daydreamLockGraceUntil = 0
        this.syncPanels()
      }
    }) as EventListener, { signal })
    const unsubscribeInterface = params.onChange(id => {
      if (id === interfaceMode.def.id) this.syncPanels()
      if (id === 'world.arch') this.inspector.rebuild()
      if ((id === skyPlanetTooltips.def.id && !skyPlanetTooltips.value) ||
          (id === nameplateMode.def.id && nameplateMode.value === 2) ||
          (id === interfaceMode.def.id && interfaceMode.value === 2)) this.skyTooltip?.hide()
    })
    signal.addEventListener('abort', () => { unsubscribeInterface(); this.interfaceVeil.dispose() })
    mountScrollBoundaryFades(this.element, signal)
    this.glass(signal)
    this.mobileNudge = mountMobileNudge(this.element.querySelector('.galaxy-ui')!, {
      onOpenKeep: () => { this.audio.cue('click'); this.showLobbyKeep() },
      isSuppressed: () => this.playing
        || this.dropping
        || this.savedEntering
        || this.inviteOpen
        || this.panels.active !== 'index'
        || this.lobbySettings.isOpen
        || this.lobbySheets.some(s => s.isOpen)
        || Boolean(this.element.querySelector('dialog.creator-portal[open]'))
        || !this.updateNotice.banner.hidden
        // A world's card open (#747): the selected view raises the wordmark to the top edge,
        // under the prompt's glass, and holds its height there. The prompt waits and returns on
        // close while still due.
        || !!this.biomeBanner?.open
        || document.documentElement.dataset.opening === 'playing',
    })
    if (isMobilePwaPlatform(pwaInstall.snapshot().platform)) {
      this.mobileNudgeTimer = setTimeout(() => {
        if (!this.playing && this.menuVisible && !this.dropping) this.mobileNudge.notifyWorldReturn()
      }, 15000)
    }
    installTooltips(signal)
    trackFocusModality(signal)
    for (const slider of this.element.querySelectorAll<HTMLInputElement>('[data-param]')) slider.addEventListener('input', () => params.set(slider.dataset.param!, Number(slider.value)), { signal })
    this.lobbyDom = {
      seed: this.element.querySelector<HTMLInputElement>('#world-seed')!,
      skyTime: this.element.querySelector<HTMLInputElement>('#sky-time')!,
      skyTimeValue: this.element.querySelector<HTMLElement>('#sky-time-value')!,
      skyLocalValue: this.element.querySelector<HTMLElement>('#sky-local-value')!,
      planetCurrent: this.element.querySelector<HTMLElement>('.planet-current')!,
      worldControlInputs: this.element.querySelectorAll<HTMLInputElement | HTMLButtonElement>('.world-controls input, .world-controls button'),
      worldLockNotes: this.element.querySelectorAll<HTMLElement>('.world-lock-note'),
      worldReset: this.hostControls.querySelector<HTMLButtonElement>('.world-reset')!,
      hostLock: this.hostControls.querySelector<HTMLElement>('.host-lock')!,
      hostNote: this.hostControls.querySelector<HTMLElement>('.host-note')!,
      botsRow: this.element.querySelector<HTMLElement>('.bots-control')!,
      botsInput: this.element.querySelector<HTMLInputElement>('#bots-count')!,
      botsOutput: this.element.querySelector<HTMLElement>('.bots-control output')!,
      keepRow: this.element.querySelector<HTMLElement>('.bots-keep')!,
      keepInput: this.element.querySelector<HTMLInputElement>('#bots-keep')!,
      nearRow: this.element.querySelector<HTMLElement>('.bots-near')!,
      nearInput: this.element.querySelector<HTMLInputElement>('#bots-near')!,
    }
    this.startGalaxy()
    if (import.meta.env.DEV) {
      void import('../dev/miraLogoStudyPanel').then(({ mountMiraLogoStudyPanel }) => {
        this.logoStudyEscape = mountMiraLogoStudyPanel(this.element, signal)
      })
    }
    this.mountSavedWorlds()
    window.addEventListener('storage', event => { if (event.key === SAVED_WORLDS_KEY || event.key === null) this.refreshSavedWorlds() }, { signal })
    const unsubscribeWorld = params.onChange(id => {
      if (TERRAIN_PARAM_IDS.has(id)) this.coverBiomeChange(id)
      if (params.get(id)?.def.scope === 'world') { this.worldDirty = true; this.refreshCustomPlanet() }
    })
    signal.addEventListener('abort', unsubscribeWorld)
    // Saved as it is typed, so a reload before Play keeps it (an empty field saves nothing).
    this.nameInput.addEventListener('input', () => { this.nameSource = 'typed'; savePlayerName(this.nameInput.value, 'typed') }, { signal })
    // The public room is an empty field (placeholder "Public room"), never its internal name.
    this.roomInput.value = isDefaultRoom(this.entryRoom) ? '' : this.entryRoom
    this.roomInput.addEventListener('input', () => this.updateRoomLabels(), { signal }); this.updateRoomLabels()
    this.roomInput.addEventListener('change', () => this.onRoomNamed?.(this.room), { signal })
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-goto]')) button.addEventListener('click', () => this.showPanel(button.dataset.goto!), { signal })
    this.overlay.addEventListener('click', event => {
      const target = event.target as Element
      if (this.panels.active !== 'index' && !target.closest('.lobby-panels, .galaxy-links, .update-banner') && !this.inviteOpen) this.showPanel('index')
    }, { signal })
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-open]')) button.addEventListener('click', () => this.openMenu(button.dataset.open!), { signal })
    this.element.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); this.play(true) }, { signal })
    for (const button of this.element.querySelectorAll('.shell-invite')) button.addEventListener('click', () => { void this.copyInvite() }, { signal })
    const presentationInput = this.presentationToggle.querySelector('input')!
    this.switches.set('presentation', this.bindField(this.presentationToggle, signal))
    presentationInput.addEventListener('change', () => this.setPresentation(presentationInput.checked), { signal })
    for (const slider of this.element.querySelectorAll<HTMLInputElement>('[data-param]')) if (document.activeElement !== slider) slider.value = String(params.get(slider.dataset.param!)?.value ?? 0)
    this.element.querySelector('#world-seed')!.setAttribute('value', String(worldSeed.value))
    this.element.querySelector('#world-seed')!.addEventListener('input', event => { (event.target as HTMLInputElement).dataset.dirty = 'true' }, { signal })
    this.element.querySelector('#new-world')!.addEventListener('click', () => {
      if (!canEditWorld()) return
      const input = this.element.querySelector<HTMLInputElement>('#world-seed')!
      const seed = Number(input.value)
      if (!Number.isInteger(seed) || seed < 1 || seed > 999999) { this.toast('Choose a seed from 1 to 999999.'); return }
      // A new seed reshapes the world; its name stays (see world.nameSeed).
      params.set(worldNameSeed.def.id, nameSeedKeptAcross(worldNameSeed.value, worldSeed.value))
      params.set(worldSeed.def.id, seed); delete input.dataset.dirty
    }, { signal })
    for (const button of this.element.querySelectorAll<HTMLButtonElement>('[data-sky]')) button.addEventListener('click', () => { if (canEditWorld()) applySkyPreset(button.dataset.sky as SkyPresetName) }, { signal })
    this.element.querySelector('#sky-time')!.addEventListener('input', event => { if (canEditWorld()) params.set('sun.timeOfDay', (event.target as HTMLInputElement).value) }, { signal })
    this.element.querySelector('#bots-count')!.addEventListener('input', event => this.setRequestedBots((event.target as HTMLInputElement).value), { signal })
    this.element.querySelector('#bots-keep')!.addEventListener('change', event => { if (canEditWorld()) params.set('bots.keepCount', (event.target as HTMLInputElement).checked) }, { signal })
    this.element.querySelector('#bots-near')!.addEventListener('change', event => { if (canEditWorld()) params.set(botsSpawnNearPlayer.def.id, (event.target as HTMLInputElement).checked) }, { signal })
    // Two presses: the first asks, the second (within four seconds) does it. No modal dialog.
    const reset = this.hostControls.querySelector<HTMLButtonElement>('.world-reset')!
    let resetArmed: ReturnType<typeof setTimeout> | undefined
    const disarm = () => { clearTimeout(resetArmed); resetArmed = undefined; reset.textContent = 'Reset world to defaults'; reset.classList.remove('is-confirming') }
    reset.addEventListener('click', () => {
      if (!canEditWorld()) return
      if (!resetArmed) {
        reset.textContent = hostControls() ? 'Press again to reset for everyone' : 'Press again to reset this world'
        reset.classList.add('is-confirming'); resetArmed = setTimeout(disarm, 4000); return
      }
      disarm(); this.toast(resetWorld() ? 'World reset to defaults.' : resetRefusal(), { key: 'world-reset' })
    }, { signal })
    signal.addEventListener('abort', () => clearTimeout(resetArmed))
    this.switches.set('host-lock', this.bindField(this.hostControls.querySelector('.host-lock')!, signal))
    this.hostControls.querySelector('#host-lock')!.addEventListener('change', event => { const net = hostControls(); if (net?.isHost) net.setLocked((event.target as HTMLInputElement).checked) }, { signal })
    const activity = (event: Event) => {
      this.lastActivity = performance.now()
    }
    for (const type of ['keydown', 'pointerdown', 'wheel', 'pointermove']) window.addEventListener(type, activity, { capture: true, signal, passive: false })
    window.addEventListener('keydown', event => this.keydown(event), { capture: true, signal })
    // Native controls keep their defaults and local handlers, but must not drive or fire.
    // Let keyup reach Input even when focus moved while a driving key was held.
    // A focused button or summary only owns its activation keys (Space and Enter). Every other
    // key still drives: focus rests on a button after an automatic start and after any click
    // on the rail, and the drive keys must not go dead until the player clicks elsewhere.
    this.element.addEventListener('keydown', event => {
      if (!(event.target instanceof Element)) return
      if (event.target.closest('input, select, textarea, [contenteditable=true]')) event.stopPropagation()
      else if (event.target.closest('button, summary') && (event.code === 'Space' || event.code === 'Enter' || event.code === 'NumpadEnter')) event.stopPropagation()
    }, { signal })
    this.bindCanvas(game.canvas)
    // Where sound is blocked, the veil waits for the tap that begins (TapToBegin.ts).
    this.updateHelp(); bootLoading?.finish(tapToBegin(this.audio))
    void this.panels.show('index', true); this.update()
  }
  private boundCanvas?: HTMLCanvasElement
  private canvasAbort?: AbortController
  /** The vehicle the player drives, for the tap that sounds its horn on touch (#847). Set by main. */
  hornVehicle?: () => { object: { position: Vector3 }; hullPlanRadius(): number } | null
  private readonly hornTapTarget = { position: new Vector3(), radius: 0 }
  /** Attach pointer/input listeners to the active game canvas (re-run if Game.init replaced it for WebGL 2). */
  bindCanvas(canvas: HTMLCanvasElement = this.game.canvas): void {
    if (this.boundCanvas === canvas) return
    this.canvasAbort?.abort()
    this.boundCanvas = canvas
    const canvasAbort = this.canvasAbort = new AbortController()
    const signal = AbortSignal.any ? AbortSignal.any([this.abort.signal, canvasAbort.signal]) : canvasAbort.signal
    if (!AbortSignal.any) this.abort.signal.addEventListener('abort', () => canvasAbort.abort(), { once: true })
    canvas.addEventListener('pointerdown', event => {
      if (!this.started || this.menuVisible || this.game.input.suspended || this.game.input.typing || event.pointerType === 'touch' || event.button !== 0) return
      // The first click in play captures the cursor: from then on moving the mouse swings the
      // camera round the vehicle (ChaseCamera reads the locked pointer), and Escape lets the
      // cursor go again, which the browser does itself. That first click only captures.
      // (Networking also listens for clicks here, after this listener; stop it hearing this one.)
      if (this.userPaused) return
      if (this.capturesCursor && document.pointerLockElement !== canvas) {
        void this.captureCursor()
        // A tablet's browser may refuse every time. Its mouse must still fire, as it did before it could ask (#972).
        if (!this.cursorRefused || !this.touch.available) { event.stopImmediatePropagation(); return }
      }
      this.game.input.mouseFire = true
      if (document.pointerLockElement !== canvas) canvas.setPointerCapture(event.pointerId)
    }, { signal })
    // Losing the capture (Escape, a switch of window) must not leave a beam held down.
    document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas) this.game.input.mouseFire = false }, { signal })
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(name, () => { this.game.input.mouseFire = false }, { signal })
    window.addEventListener('blur', () => { this.game.input.mouseFire = false }, { signal })
    // On touch, a finger on your own vehicle sounds its horn for as long as it stays (#847, #1039).
    mountHornTap(canvas, {
      active: () => this.playing && !this.userPaused && !this.game.input.suspended && !this.game.input.typing,
      camera: () => this.game.camera,
      vehicle: () => {
        const v = this.hornVehicle?.()
        if (!v) return null
        const target = this.hornTapTarget
        target.position = v.object.position; target.radius = v.hullPlanRadius()
        return target
      },
      horn: down => { if (down) this.game.input.pressHorn('touch'); else this.game.input.releaseHorn('touch') },
    }, signal, new Vector3())
  }
  private updateRoomLabels(): void {
    this.updateInvite()
  }
  private updateInvite(): void {
    const room = this.inviteRoom(), world = encodeWorld()
    const url = this.lobbyAddress?.inviteURL(room, world) ?? inviteUrl(location.origin, room, world)
    const generatedTitle = createdPublicRoom(room) || exactPublicRoom(room) ? this.placeName() : undefined
    this.invite.update(url, room, this.playerCount, generatedTitle)
  }
  private place?: { asked: string; seat: string; room: string; recipe: string; nameSeed: number; name: string | null }
  /**
   * What the planet the player is on is called: an extra public planet by its own name, every other
   * world by its name setting. Read every frame, so it is worked out only when the room or the world
   * changes. The seat is remembered through a dropped connection: the name must not change with it.
   */
  placeName(): string {
    const p = this.place ??= { asked: '', seat: '', room: '', recipe: '', nameSeed: -1, name: null }, net = this.sessionNet(), asked = net?.room ?? this.room, recipe = currentPlanet().id
    if (asked !== p.asked) { p.asked = asked; p.seat = '' }
    if (net?.actualRoomName) p.seat = net.actualRoomName
    const room = p.seat || asked
    if (room !== p.room || recipe !== p.recipe || worldNameSeed.value !== p.nameSeed) {
      p.room = room; p.recipe = recipe; p.nameSeed = worldNameSeed.value
      const name = extraPlanetName(room, recipe, p.nameSeed)
      if (name !== p.name) { p.name = name; this.worldDirty = true }
    }
    return p.name ?? currentWorldName()
  }
  private inviteRoom(): string {
    const net = this.sessionNet(), actual = net?.actualRoomName
    return (actual && publicRoomAddress(actual)) || net?.room || this.room
  }
  openJoin(): void {
    this.stopAttract()
    if (this.inviteOpen || this.aboutOpen) return
    this.inviteFromGame = this.started && !this.menuVisible
    this.joinOpener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined
    if (this.inviteFromGame) { this.releaseCursor(); this.game.input.suspended = true; this.game.input.mouseFire = false; this.touch.enabled = false }
    this.skyTooltip?.hide()
    this.inviteOpen = true; this.overlay.inert = true; this.invite.show(); this.updateInvite()
    reportInvite('shown')
    if (this.invite.element.querySelector('.invite-qr svg')) reportInvite('qr')
    this.mobileNudge.sync()
  }
  private aboutOpen = false
  private aboutOpener?: HTMLElement
  private cancelActions?: () => void
  /** Main binds this before play: it drops charged or held gear without firing it. */
  setActionCancellation(cancel: () => void): void { this.cancelActions = cancel }
  /**
   * The lobby's About guide, over the running world. The room, the URL and the pause state
   * stay as they are. Gear in hand is cancelled first, so the input going quiet is not read
   * as a release (a Big Red send or a Yoink fling); then input is suspended, which also drops
   * held keys, so a key still down when the guide closes does nothing until pressed again.
   */
  readonly updateNotice: UpdateNotice
  private localReloadView(): LocalReloadView | undefined {
    if (!this.menuVisible || this.transitioning || this.creationOpen) return
    const pose = this.galaxy?.captureOverviewPose()
    if (this.lobbySettings.isOpen) return { pose, panel: 'settings' }
    if (this.aboutSheet.isOpen) return { pose, panel: 'welcome' }
    if (this.keepSheet.isOpen) return { pose, panel: 'keep' }
    const active = this.panels.active
    if (active === 'explore' || active === 'worlds' || active === 'advanced') return { pose, panel: active }
    return { pose, destination: this.selectedBiome?.recipe ?? this.biomeBanner?.destinationId }
  }
  /** Reopen the current lobby surface through its normal entry point after a dev reload. */
  restoreLocalReloadView({ pose, panel, destination }: LocalReloadView): void {
    if (!this.menuVisible || this.transitioning || this.creationOpen) return
    if (panel === 'settings') this.lobbySettings.open()
    else if (panel === 'welcome') this.showLobbyAbout()
    else if (panel === 'keep') this.showLobbyKeep()
    else if (panel) this.showPanel(panel)
    else if (destination) {
      const world = this.galaxyWorlds.find(world => world.id === destination)
      const saved = destination.startsWith('saved:')
        ? this.savedWorlds.read().entries.find(world => `saved:${world.id}` === destination)
        : undefined
      if (world) this.activateGalaxyWorld(world)
      else if (saved) this.showSavedPlanetDetails(saved)
    }
    if (pose) this.galaxy?.restoreOverviewPose(pose)
  }
  private bandTop = ''
  /**
   * Place the update banner at the top centre of the screen and return the height the galaxy
   * keeps clear for it, so no world, label or the wordmark (which now stands in the scene,
   * src/ui/brand/wordmarkScene.ts) sits under it. 0 when the banner is not on screen.
   */
  private updateBand(): number {
    const banner = this.updateNotice?.banner
    if (!banner || banner.hidden || !this.menuVisible && this.started || banner.offsetParent === null) return 0
    const top = 'max(12px, env(safe-area-inset-top))'
    if (top !== this.bandTop) { this.bandTop = top; banner.style.top = top }
    return banner.offsetTop + banner.offsetHeight + 12
  }
  /** Updates: the in-play guide at its Updates tab while playing, else the lobby's Updates sheet. */
  showUpdates(): void {
    if (this.playing) { this.openAbout('updates'); return }
    this.openLobbySheet(this.updatesSheet)
  }
  /** The lobby's About sheet, as its icon opens it. */
  showLobbyAbout(): void { this.openLobbySheet(this.aboutSheet) }
  /** The lobby's Keep Mira sheet for PWA pinning and newsletter signup. */
  showLobbyKeep(): void { this.openLobbySheet(this.keepSheet) }
  private readonly aboutSheet: LobbySheet
  private readonly keepSheet: LobbySheet
  private lobbyWelcome?: Welcome
  private lobbyKeep?: KeepView
  private readonly mobileNudge: MobileNudgeView
  private mobileNudgeTimer?: ReturnType<typeof setTimeout>
  private readonly playWelcome: Welcome
  private readonly updatesSheet: LobbySheet
  private get lobbySheets(): LobbySheet[] { return [this.aboutSheet, this.keepSheet, this.updatesSheet] }
  /** Build from live choices. The same commands serve the rail and Search Mira. */
  private searchCommands(): SearchAction[] {
    const showGuide = () => {
      // The sidebar shares these commands with the already open Search dialog.
      if (this.lobbySpotlight.open || this.openSearch(this.inspector.element.querySelector<HTMLInputElement>('.wi-search')!)) {
        this.lobbySpotlight.showHelp()
      }
    }
    const actions: SearchAction[] = [
      { id: PORTAL_SEARCH_ID, label: PORTAL_TITLE, detail: PORTAL_SEARCH_DETAIL,
        match: matchesPortalSearch, activate: () => this.openPortalFromSearch() },
      command('settings', 'Settings', query => this.playing ? this.showCard('performance', query) : this.lobbySettings.open(query)),
      command('help', 'Help & Controls', showGuide),
      command('scope', 'Quick Ride Scope', showGuide, 'Hold T and scroll to zoom'),
      command('about', 'Welcome / About', () => this.playing ? this.openAbout() : this.showLobbyAbout()),
      command('updates', 'Updates', () => this.showUpdates()),
      command('invite', 'Invite players', () => this.openJoin()),
      command('presentation', 'Presentation', () => this.setPresentation(!this.presentation)),
    ]
    for (const [key, name, id] of [['audio', 'audio', 'audio.muted'], ['music', 'music', 'audio.musicMuted']]) {
      const setting = params.get(id)
      if (setting) actions.push(command(key, setting.value ? 'Unmute ' + name : 'Mute ' + name, () => params.set(id, !setting.value)))
    }
    if (canToggleFullscreen()) actions.push(command('fullscreen', 'Fullscreen', () => void toggleFullscreen()))
    if (!this.playing) {
      actions.push(command('keep', 'Keep Mira', () => this.showLobbyKeep()))
      for (const world of this.galaxyWorlds) {
        if (world.forming || world.id !== world.recipe) continue
        actions.push(command('planet-' + world.id, world.label, () => {
          if (this.twins) this.actOnTwin(world.id, 'choose')
          else if (this.galaxy) this.galaxy.activate(world.id)
          else this.activateGalaxyWorld(world, this.lobbySettings.search)
        }, 'Choose planet'))
      }
      return actions
    }

    const locked = () => !canEditWorld()
    const pauseThen = (run: () => void) => { this.requestPause(); if (this.userPaused) run() }
    // "friends" can also mean Invite. A plain Enter in a world always calls first.
    actions.unshift(callFriends)
    actions.push(
      command('vehicles', 'Switch vehicle', () => this.openVehicleSwitcher()),
      command('palette', 'Palette', () => this.openColorPalette()),
      command('randomize', 'Randomize colors', () => this.randomizeTint()),
      command('pause', 'Pause', () => this.requestPause()),
      command('daydream', 'Daydream', () => pauseThen(() => this.startDaydreamFromPause())),
      command('photo', 'Photo Camera', () => this.enterLivePhoto()),
      command('shot', 'Screenshot', () => pauseThen(() => void this.takeShot())),
      command('ultrashot', 'UltraShot', () => pauseThen(() => void this.takeShot('ultrashot'))),
      command('bugshot', 'BugShot', () => pauseThen(() => void this.takeShot('bugshot'))),
      command('report', 'Report a bug', () => pauseThen(() => void this.reportSheet.open())),
      command('players', 'Players', () => this.showCard('players')),
      command('game', 'Game', () => this.showCard('game')),
      command('world', 'World', () => this.showCard('world')),
      command('save', 'Save current world', () => this.saveWorld()),
      command('leave', 'Leave world', () => this.askExit()),
    )
    if (chatLink.available && params.get('chat.show')?.value) {
      if (params.get('chat.on')?.value) actions.push(command('chat', 'Chat', () => chatLink.open()))
      if (chatLink.voice) actions.push(command('voice', 'Voice chat', chatLink.voice))
    }
    for (const { value, label } of CAMERA_MODE_CHOICES) {
      actions.push(command('camera-' + value, 'View from ' + label, () => params.set(camMode.def.id, value),
        'View', undefined, 'view-' + label.toLowerCase()))
    }
    for (const { label, value } of modeChoices) {
      actions.push(command('mode-' + value, label, () => params.set('game.mode', value),
        locked() ? 'Locked by host' : 'Game mode', locked, label.toLowerCase()))
    }
    const race = params.get('race.auto')
    if (race) actions.push(command('race', 'Landmark races', () => params.set('race.auto', !race.value),
      locked() ? 'Locked by host' : race.value ? 'Turn off automatic races' : 'Turn on automatic races', locked))

    for (const { id, label } of playVehicles()) {
      const unavailable = () => !playVehicles().some(vehicle => vehicle.id === id)
      actions.push(command(id, label, () => this.switchVehicle(id), 'Switch vehicle', unavailable))
      for (const build of vehicleConfigs(id)) {
        const config = command(id + '-' + build.id, build.name, () => this.switchVehicle(id, build.id),
          label, unavailable, build.name.toLowerCase())
        actions.push({ ...config, match: query => {
          const q = searchText(query), prefix = searchText(label) + ' '
          return config.match(q.startsWith(prefix) ? q.slice(prefix.length) : q)
        } })
      }
    }
    const vehicle = this.drivenVehicle
    if (vehicle) for (const item of accessoriesOf(vehicle.kind)) {
      if (item.shown && !item.shown(vehicle)) continue
      const unavailable = () => vehicle !== this.drivenVehicle || item.shown?.(vehicle) === false ||
        !!item.read(vehicle, this.game.input.state, newAccessoryState()).unavailable
      if (item.id === 'crab') {
        // Q and E are holds. A search press is a short tap and never latches steering.
        for (const direction of [-1, 1] as const) {
          const side = direction < 0 ? 'left' : 'right'
          actions.push(command('crab-' + side, 'Crab Walk ' + side, () => this.game.input.tapCrab(direction),
            direction < 0 ? 'Hold Q' : 'Hold E', unavailable, 'crab'))
        }
      } else {
        actions.push(command(item.id, item.id === 'flip' ? 'Flip upright' : item.name,
          () => item.toggle(this.game.input), item.cap, unavailable))
      }
    }
    const rack = this.gearSource()
    if (rack) for (const id of rack.list()) {
      const label = rack.labelOf?.(id) ?? id
      actions.push(command('gear-' + id, id === 'portal' ? 'Equip ' + label : label, () => rack.select(id),
        'Equip', () => !rack.list().includes(id), id === 'portal' ? 'portal-gun' : id))
    }
    return actions
  }
  /** Open the Dimensional portal from Lobby or in-world Search, suspending in-play controls while open (#1367). */
  private openPortalFromSearch(): void {
    const inPlay = this.playing
    openPortal(this.element, this.abort.signal, {
      onBeforeOpen: () => {
        this.closeOpenPanelsForPortal()
        if (inPlay) {
          this.portalInPlay = true
          this.touchPanels = false
          this.cancelActions?.()
          this.skyTooltip?.hide()
          this.releaseCursor()
          this.game.input.releaseHeld()
          this.game.input.suspended = true
          this.game.input.poll()
          this.touch.enabled = false
          this.syncThrottleBlock()
          this.syncPanels()
        }
      },
      onClose: () => {
        if (this.portalInPlay) {
          this.portalInPlay = false
          this.game.input.suspended = this.userPaused || this.menuVisible || this.inviteOpen || this.exitAsking || this._livePhotoOpen || this.searchInPlay
          this.touch.enabled = !this.game.input.suspended
          this.syncThrottleBlock()
          this.syncPanels()
        }
        this.mobileNudge?.sync()
      },
    })
  }
  /** Close Settings, sheets, and any open lobby panels when the Dimensional portal opens. */
  private closeOpenPanelsForPortal(): void {
    this.lobbySpotlight?.close(false)
    this.inspector.clearSearch()
    this.lobbySettings.close(false, true)
    for (const sheet of this.lobbySheets) sheet.close(false)
    if (this.twinChooser?.open) this.closeTwinChooser(false)
    if (this.panels.active !== 'index') {
      this.advancedGroups = undefined
      this.paramPanel?.hide()
      void this.panels.show('index', true)
      this.galaxyFor('index')
    }
    if (this.inviteOpen) this.closeJoin()
    if (this.aboutOpen) this.closeAbout()
    this.colorPalette?.close()
    this.reportSheet?.close()
    if (this.vehicleSwitcher?.open) this.vehicleSwitcher.close()
    this.playerPanel?.close(false)
    this.biomeBanner?.close(false)
    if (this.galaxy) {
      this.galaxy.markLift = 0
      this.galaxy.worlds = 1
      if (!this.playing) this.galaxy.backdrop = 1
    }
    this.mobileNudge?.sync()
  }

  /** One lobby sheet at a time, over the galaxy; the settings card closes first. */
  private openLobbySheet(sheet: LobbySheet): void {
    if (this.playing) return
    // Its own button again: close it, as the gear always has.
    if (sheet.isOpen) { sheet.close(); return }
    const home = sheet === this.aboutSheet ? this.lobbySettings.about : sheet === this.keepSheet ? this.lobbySettings.keep : this.lobbySettings.version
    this.biomeBanner?.close(false)
    this.lobbySettings.close(false)
    const opener = this.lobbySettings.footerOpener(document.activeElement instanceof HTMLElement && document.activeElement !== document.body && !document.activeElement.closest('dialog.lobby-sheet') ? document.activeElement : home)
    this.lobbySettings.closeMenu()
    // Another sheet already up: it hands over and this one takes its place, so the panel stays
    // and only its contents change (a morph, not a close and reopen).
    const current = this.lobbySheets.find(s => s.isOpen)
    if (current) current.handOff()
    // The worlds fade out, the sky dims a little and the name rises over the contents (LobbySheet).
    // Wherever the player had swiped, the view eases to where the name reads well, so it stands
    // over the sheet and is already in place when the sheet closes (Galaxy.frameName).
    if (this.galaxy) { this.galaxy.backdrop = SHEET_BACKDROP; this.galaxy.markLift = 1; this.galaxy.worlds = 0; this.galaxy.frameName() }
    // The lobby's buttons stay in their corner, hidden and behind the modal sheet until it closes
    // (the owner, 17 December 2026, #758; lobby-sheet.css). The open one is still marked for when they return.
    const about = this.lobbySettings.about, isAbout = sheet === this.aboutSheet
    about.classList.toggle('is-current', isAbout); if (isAbout) about.setAttribute('aria-current', 'true'); else about.removeAttribute('aria-current')
    const keep = this.lobbySettings.keep, isKeep = sheet === this.keepSheet
    keep.classList.toggle('is-current', isKeep); if (isKeep) keep.setAttribute('aria-current', 'true'); else keep.removeAttribute('aria-current')
    sheet.open(opener, !!current)
    this.mobileNudge.sync()
  }
  openAbout(tab?: AboutTab): void {
    if (!this.playing || this.aboutOpen || this.inviteOpen || this.exitAsking || this.dropping) return
    this.cancelActions?.()
    this.aboutOpener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    this.skyTooltip?.hide()
    this.aboutOpen = true
    this.releaseCursor()
    this.game.input.suspended = true; this.game.input.poll(); this.touch.enabled = false
    // The player's own pause while it is open (the owner, 25 November 2026: "ensure that the player
    // is paused when the welcome modal is open"), the same as the Pause button: others see them
    // paused; the world goes on for everyone else. Resumed on close unless they had paused first.
    this.aboutPaused = !this.userPaused
    if (this.aboutPaused) { if (this.pauseControl) this.pauseControl.pause('user'); else this.applyPause(true, 'user') }
    const guide = this.element.querySelector<HTMLDialogElement>('.in-play-about')!
    const view = tab ?? 'about'
    showAboutTab(guide, view)
    // No visible title: its name is said to screen readers.
    guide.setAttribute('aria-label', view === 'updates' ? 'Updates' : 'Welcome to Mira')
    if (view === 'about') this.playWelcome.opened()
    guide.showModal()
    guide.scrollTop = 0
    guide.focus?.({ preventScroll: true })
    appearModal(guide, { shell: this.element, key: 'in-play-about' })
    this.syncPanels()
  }
  closeAbout(): void {
    if (!this.aboutOpen) return
    this.aboutOpen = false
    const guide = this.element.querySelector<HTMLDialogElement>('.in-play-about')!
    if (guide.open) {
      dissolveModalOut(guide, { shell: this.element, key: 'in-play-about' })
      guide.close()
    }
    // Opening it paused the player: resume them, unless they had paused before opening it.
    if (this.aboutPaused && this.userPaused) { if (this.pauseControl) this.pauseControl.resume('user'); else this.applyPause(false, null) }
    this.aboutPaused = false
    this.game.input.suspended = this.userPaused || this.menuVisible || this.inviteOpen || this.exitAsking
    this.touch.enabled = !this.game.input.suspended
    this.syncPanels()
    // Back to where the player opened it. The cursor is not captured on this click or key:
    // the next click on the world resumes driving, as after any panel.
    const opener = this.aboutOpener
    this.aboutOpener = undefined
    const focus = opener?.isConnected && !opener.closest('[hidden], [inert]') ? opener : this.element.querySelector<HTMLElement>(this.userPaused ? '.pause-veil' : '.rail-about')
    focus?.focus({ preventScroll: true })
  }
  closeJoin(): void {
    if (!this.inviteOpen) return
    this.inviteOpen = false; this.invite.hide(); this.overlay.inert = false
    if (this.inviteFromGame) this.closeMenu()
    else {
      // Back to what had focus; opened by J from nowhere in particular, focus goes nowhere, so J
      // (ignored while a button has focus) toggles the view again.
      const opener = this.joinOpener
      if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
      else (document.activeElement as HTMLElement | null)?.blur()
    }
    this.joinOpener = undefined
    this.mobileNudge.sync()
  }
  get vehicleKind(): VehicleChoice['vehicleKind'] { return this.choice.vehicleKind }
  private resumedSkin?: string
  get skinColor(): string { return this.resumedSkin ?? this.choice.skinColor ?? DEFAULT_SKIN }
  private resumedTint: Required<TintPair> | null = null
  private get tintKind(): VehicleKind { return this.started ? this.activeVehicleKind : this.choice.vehicleKind }
  private get chosenTint(): Required<TintPair> { return this.resumedTint ?? tintFor(this.choice, this.tintKind) }
  get bodyColor(): string { return this.chosenTint.body }
  get accentColor(): string { return this.chosenTint.accent }
  /** The trim colour (issue 529): gloss black until chosen. */
  get trimColor(): string { return this.chosenTint.trim }
  /** Set the entry swatches for the vehicle that actually spawned without changing preferences. */
  entryTint(resume?: PlayerTint): Required<TintPair> {
    this.resumedSkin = resume ? resume.skin ?? DEFAULT_SKIN : undefined
    this.resumedTint = resume ? { ...resume, trim: resume.trim ?? DEFAULT_TRIM } : null
    const tint = this.resumedTint ?? tintFor(this.choice, this.activeVehicleKind)
    this.tintTransition.jump({ body: tint.body, accent: tint.accent })
    return tint
  }
  /** The colours showing now: body and accent as they ease (tintTransition), and the trim, which changes at once. */
  private readonly shownColors = { body: '', accent: '', trim: DEFAULT_TRIM, skin: DEFAULT_SKIN }
  private currentColors(): Required<PlayerTint> {
    const c = this.tintTransition.current, out = this.shownColors
    out.body = c.body; out.accent = c.accent; out.trim = this.trimColor; out.skin = this.skinColor
    return out
  }
  get playerName(): string { return cleanPlayerName(this.nameInput.value) || 'Explorer' }
  /** A link supplies the name for this session until the player chooses one. */
  private nameSource: NameSource | 'link'
  /** Set by initGameShell: the name changed in play, so the vehicle and the room follow. */
  onRename?: (name: string) => void
  /** The player renamed themselves in the Me card: saved at once, and the room told. */
  private setPlayerName(raw: string): void {
    const name = cleanPlayerName(raw)
    if (!name || name === this.playerName) return
    this.nameInput.value = name; this.nameSource = 'typed'
    savePlayerName(name, 'typed')
    this.lobbySettings.setPlayerName(name)
    this.inspector.setPlayerName(name)
    this.onRename?.(name)
  }
  get room(): string { return this.roomInput.value.trim().slice(0, 64) || DEFAULT_ROOM }
  get playing(): boolean { return this.started && !this.menuVisible }
  /** True once the player has entered a world at least once this session (remains true while returning to menus). */
  get hasEnteredWorld(): boolean { return this.started }
  /** Keep world labels beside the inspector, but never over a modal or paused game. */
  get vehicleLabelsVisible(): boolean { return this.playing && !this.userPaused && !this.inviteOpen && !this.exitAsking }
  get menuOpen(): boolean { return this.menuVisible }
  /** Idle driving must not take control while the player uses panels or enters text. */
  get daydreamBlocked(): boolean {
    const focused = document.activeElement
    const editing = typeof HTMLElement !== 'undefined' && focused instanceof HTMLElement && (focused.matches('input, textarea, select') || focused.isContentEditable)
    return !this.playing || this.panelsWanted || this.userPaused || this.inviteOpen || this.exitAsking || this.aboutOpen || editing
  }
  get activePanel(): string { return this.panels.active }
  get presentation(): boolean { return this.element.classList.contains('is-presentation') }
  setPresentation(enabled: boolean): void { this.element.classList.toggle('is-presentation', enabled); this.switches.get('presentation')?.(enabled) }
  /** Make a switchHtml field live: the switch role and state, and the on/off word beside it. */
  private bindField(field: HTMLElement, signal: AbortSignal): (on: boolean) => void {
    const input = field.querySelector('input')!, word = field.querySelector('.s3-switch-word')!
    const set = bindSwitch(input, { signal })
    const show = () => { word.textContent = switchWord(input.checked); field.classList.toggle('is-checked', input.checked) }
    input.addEventListener('change', show, { signal })
    return on => { if (input.checked === on && word.textContent === switchWord(on)) return; set(on); show() }
  }
  setPlayerCount(count: number): void { this.playerCount = Math.max(0, Math.floor(count)); this.updateInvite() }
  private lastMatch: MatchState | null = null
  setRace(snapshot: Readonly<RaceState> | null, roomNow: () => number, role: Readonly<RaceRole>): void {
    this.raceHud.setState(snapshot, roomNow, role)
  }
  setMatchState(state: MatchState | null): void {
    const prev=this.lastMatch
    if(state?.mode==='koth'){
      if(state.winner && state.winner!==prev?.winner)this.audio.cue('win')
      else if(state.contested&&!prev?.contested)this.audio.cue('contested')
      else if(state.holderIsYou&&!state.contested&&(!prev?.holderIsYou||prev.contested))this.audio.cue('capture')
      else if(prev?.holderIsYou&&!state.holderIsYou)this.audio.cue('lost')
      else if(state.holderName&&state.holderName!==prev?.holderName&&!state.contested)this.audio.cue('capture')
    }
    // The adaptive score follows the match: your share of the target, and whether you hold the hill.
    const mine=state?.scores.find(score=>score.you)
    this.audio.setMatch(state&&!state.winner?{holding:state.holderIsYou&&!state.contested,contested:state.contested&&state.holderIsYou,progress:mine&&state.target>0?mine.score/state.target:0}:null)
    this.lastMatch=state?{...state}:null
    this.matchHud.setState(state)
  }
  private skyTooltip?: SkyPlanetTooltip
  private skyTooltipFrame?: SkyPlanetTooltipFrame
  private skyEnvironment?: () => Environment
  setSkyTooltipSource(terrain: Terrain, environment: () => Environment): void {
    this.skyEnvironment = environment
    const camera = this.game.camera
    this.skyTooltipFrame = {
      camera,
      get bodies() { return environment().celestialBodies },
      get limbY() { return -Math.max(0.005, environment().celestialLimb) },
      get submerged() { return camera.position.y < 0 },
      get size() { return terrain.size },
      heightAt: (x, z) => terrain.heightAt(x, z),
    }
  }

  private updateSkyTooltip(now: number): void {
    if (!skyPlanetTooltips.value || !this.skyTooltipFrame || !this.vehicleLabelsVisible ||
        interfaceMode.value === 2 || nameplateMode.value === 2 || this.transitioning || this.qualityVeil || this.aboutOpen ||
        this.reportSheet?.isOpen || this.vehicleSwitcher?.open || this.colorPalette?.isOpen || this.playerPanel?.dialog.open ||
        this.game.input.suspended || this.game.holdDraws || this.game.quality.isLoading || this.game.isPaused) {
      this.skyTooltip?.hide()
      return
    }
    this.skyTooltip ??= new SkyPlanetTooltip(this.element, this.game.canvas, id => {
      const world = this.galaxyWorlds.find(w => w.id === id)
      return world && !world.forming ? planetLabelText(world).name : undefined
    }, () => this.inspector.open ? this.inspector.element.getBoundingClientRect() : undefined)
    this.skyTooltip.update(this.skyTooltipFrame, now)
  }

  private padDirty = true
  private padX = 0
  private padZ = 0
  private padUnsub?: () => void
  setTerrain(terrain: Terrain): void {
    this.padUnsub?.()
    this.ground = terrain
    this.padDirty = true
    this.padUnsub = terrain.onRegenerate?.(() => { this.padDirty = true })
    this.minimap?.dispose()
    this.minimap = new Minimap(terrain, this.element)
    this.guide.setTerrain(terrain)
    this.minimap.setVisible(showMinimap.value && effectiveMapShow(hasCreatorAccess()))
  }
  /** Overlap the deferred minimap terrain bake with entry pipeline compilation (#151). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (!this.minimap?.needsTerrainBake) return
    this.minimap.warmTerrain()
    await yieldFrame('Minimap terrain')
  }
  /** The camera the descent from the galaxy drives. */
  setCinematicCamera(camera: CinematicCamera): void { this.cinematic = camera }
  /**
   * The idle volcano tour is gone (owner, 15 November 2026: it must never show). These two
   * remain only because browser test scripts still call them; remove both with those calls.
   */
  stopAttract(): void { this.lastActivity = performance.now() }
  get attracting(): boolean { return false }
  setMapEntities(entities: readonly MapEntity[]): void { this.minimap?.setEntities(entities) }
  /** Search in the world for the shortcut's own card (LobbySpotlight). */
  private placeResults(query: string): SpotlightResult[] {
    const { guide, self } = this
    if (!this.playing || !self) return []
    const size = this.ground?.wrapSize ?? this.ground?.size ?? 1
    return guide.find(query).slice(0, 6).map(find => {
      const to = offsetTo(self, find, size), rise = find.y - (self.y ?? 0), kind = find.kind === find.name ? '' : `${find.kind} · `
      return {
        kind: 'place', id: find.id, label: find.name,
        detail: `${kind}${distanceText(toGo(find, to.distance, rise))} ${whereWord(isBelow(find, to.distance, rise), to.x, to.z)}`,
        // Chosen by name here, so it is always marked, never let go.
        activate: () => { if (!guide.waypoint.isPinned(find)) guide.pick(find) },
      }
    })
  }
  /** Something was picked in the world: give the keys back to driving, and on touch the view. */
  private guidePicked(pinned: boolean): void {
    this.audio.cue('click')
    const field = this.inspector.element.querySelector<HTMLInputElement>('.wi-search')!
    field.blur()
    if (!pinned || !(this.touch.layout || this.touch.inUse) || !this.inspector.open) return
    if (field.value) { field.value = ''; field.dispatchEvent(new Event('input', { bubbles: true })) }
    this.returnToDriving()
  }
  setMapSelf(entity: MapEntity): void { this.self = entity; this.minimap?.setSelf(entity) }
  /**
   * The player's speed (m/s), height above the ground (m, for the arrival camera) and height
   * above sea level (m, which the focus display's ALT readout shows).
   */
  setTelemetry(speed: number, altitude: number, thrust?: number, seaAltitude = altitude, thrustHeld = false): void { this.telemetry.speed = speed; this.telemetry.altitude = altitude; this.telemetry.thrust = thrust; this.telemetry.thrustHeld = thrustHeld; this.telemetry.seaAltitude = seaAltitude }
  private readonly inspectorVehicles: { options: ReturnType<typeof playVehicles>; current: string; pending?: VehicleKind; configs?: readonly VehicleConfig[]; config?: number } = { options: PLAY_VEHICLES, current: 'buggy-syn3h', pending: undefined }
  private lastWorldSumMin = -1
  private lastWorldSumName = ''
  private lastWorldSumPlanet = ''
  private lastWorldSumText = ''
  private lastGameSumName = ''
  private lastGameSumVehicle = ''
  private lastGameSumConfig = -1
  private lastGameSumMode = -1
  private lastGameSumText = ''

  private inspectorSummary(id: string): string {
    if (id === 'world') {
      const planetHour = currentHour()
      const minKey = solarClockMinute(localHourOr(planetHour))
      const wn = this.placeName(), pl = currentPlanet().label
      if (minKey !== this.lastWorldSumMin || wn !== this.lastWorldSumName || pl !== this.lastWorldSumPlanet) {
        this.lastWorldSumMin = minKey; this.lastWorldSumName = wn; this.lastWorldSumPlanet = pl
        this.lastWorldSumText = formatWorldRowSummary(wn, pl, planetHour)
      }
      return this.lastWorldSumText
    }
    // Game: who you are and what is being played, "Ada · Buggy · Explore".
    if (id === 'game') {
      const current = this.activeVehicleKind === 'buggy' ? 'buggy-syn3h' : this.activeVehicleKind
      const playing = Number(params.get('game.mode')?.value ?? 2)
      if (this.playerName !== this.lastGameSumName || current !== this.lastGameSumVehicle || this.activeVehicleConfig !== this.lastGameSumConfig || playing !== this.lastGameSumMode) {
        this.lastGameSumName = this.playerName; this.lastGameSumVehicle = current; this.lastGameSumConfig = this.activeVehicleConfig; this.lastGameSumMode = playing
        const vLabel = playVehicles().find(vehicle => vehicle.id === current)?.label ?? ''
        const cfgName = this.activeVehicleConfig ? vehicleConfigs(this.activeVehicleKind).find(c => c.id === this.activeVehicleConfig)?.name : undefined
        this.lastGameSumText = [this.playerName, cfgName ? `${vLabel} (${cfgName})` : vLabel, modeName(playing)].filter(Boolean).join(' · ')
      }
      return this.lastGameSumText
    }
    return ''
  }
  /**
   * Change vehicle (or live configuration) in play. Swaps in place when the game offers it;
   * otherwise saves the choice and reloads straight back into the same room.
   */
  private switchVehicle(kind: VehicleKind, requestedConfig?: number): void {
    // Recheck after async preparation too. A portal can close while a body is loading.
    if (!isVehicleSelectable(kind)) return
    const family = (name: string): string => name === 'jet' || name === 'hovercraft' || ((name === 'tank' || name === 'cyber' || name === 'omega' || name === 'rey') && isVehicleAvailable(name)) ? name : 'buggy'
    const canonical = family(kind) as VehicleKind
    const sameKind = kind === this.activeVehicleKind || (kind === 'buggy-syn3h' && this.activeVehicleKind === 'buggy')
    const savedTarget = vehicleConfigFor(this.choice, kind)
    // Preserve matching loadout/config names when switching vehicles (e.g. Cyber Leviathan -> Omega Leviathan, #544).
    const config = requestedConfig !== undefined
      ? resolveVehicleConfig(canonical, requestedConfig)
      : carryOverVehicleConfig(this.activeVehicleKind, this.activeVehicleConfig, canonical, savedTarget)
    // A vehicle whose body is still on its way is built parked first, and the switch follows once
    // the body has mounted out of sight: the player never drives a stand-in that then changes
    // (#1025). The latest choice wins; an earlier one still waiting is dropped.
    const turn = ++this.vehiclePrepareTurn
    if (sameKind && config === this.activeVehicleConfig) return
    // Inside a seabed dome a vehicle that could not get back out is not offered (#542).
    const refused = this.swapRefusal?.(kind)
    if (refused) { this.toast(refused, { key: 'vehicle', durationMs: 4200 }); return }
    const body = this.vehicleSwap ? this.vehiclePrepare?.(kind, config) : null
    if (body) {
      void body.then(ready => {
        if (turn !== this.vehiclePrepareTurn) return
        if (ready) this.switchVehicle(kind, requestedConfig)
        else this.toast?.('Vehicle unavailable. Try again.', { key: 'vehicle', durationMs: 2600 })
      })
      return
    }
    const nextConfigs = { ...(this.choice.vehicleConfigs ?? {}) }
    if (config > 0) nextConfigs[kind] = config; else delete nextConfigs[kind]
    const savedConfigs = Object.keys(nextConfigs).length ? nextConfigs : undefined
    saveVehicleChoice({ ...this.choice, vehicleKind: kind, ...(savedConfigs ? { vehicleConfigs: savedConfigs } : { vehicleConfigs: undefined }) })
    if (this.vehicleSwap) {
      try {
        const worn = this.chosenTint
        const next = config ? this.vehicleSwap(kind, config) : this.vehicleSwap(kind)
        // A blocked boarding leaves Rey on foot. Reloading would discard that spot.
        if (canonical !== 'rey' && next?.kind === 'rey') {
          saveVehicleChoice(this.choice)
          this.toast?.('No room here. Try a clearer spot.', { key: 'vehicle', durationMs: 2600 })
          return
        }
        if (next && family(next.kind) === canonical) {
          this.choice.vehicleKind = kind
          this.choice.vehicleConfigs = savedConfigs
          this.activeVehicleConfig = next.config ?? config
          if (!sameKind) { this.resumedTint = null; this.lobbyAddress?.dropVehicle() }
          // Paint the vehicle in its own resolved colours when switching into or out of a signature vehicle.
          const own = this.resumedTint ?? tintFor(this.choice, kind)
          const nextTrim = next.colors?.trim ?? own.trim
          if (own.body !== worn.body || own.accent !== worn.accent || own.trim !== worn.trim || nextTrim !== own.trim) {
            clearTimeout(this.tintTimer)
            this.tintTransition.jump({ body: own.body, accent: own.accent })
            this.onTint?.(own.body, own.accent, false, own.trim)
            this.onTint?.(own.body, own.accent, true, own.trim)
            this.vehicleSwitcherTintSync?.()
          }
          if (this.colorPalette?.isOpen) this.colorPalette.syncLiveColors()
          if (this.started && !this.transitioning) {
            const lookupId = canonical === 'buggy' ? 'buggy-syn3h' : canonical
            const label = playVehicles().find(vehicle => vehicle.id === lookupId)?.label ?? canonical
            const cfgName = this.activeVehicleConfig ? vehicleConfigs(canonical).find(c => c.id === this.activeVehicleConfig)?.name : undefined
            this.toast?.(vehicleSwitchToastText(label, cfgName), { key: 'vehicle', durationMs: 2600 })
          }
          this.audio.cue('click')
          return
        }
      } catch (error) { console.warn('Vehicle swap failed; reloading instead', error) }
    }
    try { sessionStorage.removeItem(RESUME_KEY) } catch { /* Storage is optional. */ }
    const forget = () => { try { sessionStorage.removeItem(RESUME_KEY) } catch { /* Storage is optional. */ } }
    if (typeof window !== 'undefined') window.addEventListener('pagehide', forget, { signal: this.abort.signal })
    document.addEventListener('visibilitychange', forget, { signal: this.abort.signal })
    const room = this.sessionNet()?.room ?? this.room
    const address = this.lobbyAddress ?? new LobbyAddress(location, history)
    const url = address.vehicleReloadURL(room, currentPlanet().id)
    url.searchParams.delete('vehicle')
    this.pendingVehicle = kind
    location.replace(url)
  }
  private switchVehicleConfig(config: number): void {
    this.switchVehicle(this.activeVehicleKind, config)
  }
  /** A vehicle being switched to by a reload, shown as pending in the picker. */
  private pendingVehicle?: VehicleKind
  private vehicleSwap?: (kind: VehicleKind, config?: number) => Vehicle | null
  /** main.ts hands over the in-place vehicle swap. Without it the selector reloads the page. */
  setVehicleSwap(swap: (kind: VehicleKind, config?: number) => Vehicle | null): void { this.vehicleSwap = swap }
  private swapRefusal?: (kind: VehicleKind) => string | null
  /** main.ts says why a vehicle cannot be switched to where the player is, or null when it can. */
  setSwapRefusal(refuse: (kind: VehicleKind) => string | null): void { this.swapRefusal = refuse }
  private vehiclePrepare?: (kind: VehicleKind, config?: number) => Promise<boolean> | null
  private vehiclePrepareTurn = 0
  /** How the game readies a vehicle before a switch: null when it can be shown now (VehicleSwapper.prepare). */
  setVehiclePrepare(prepare: (kind: VehicleKind, config?: number) => Promise<boolean> | null): void { this.vehiclePrepare = prepare }
  setLoadingMessages(messages: string[]): void { bootLoading?.setMessages(messages) }
  setParamPanel(panel: ParamPanel): void { this.paramPanel = panel }
  showPanel(id: string): void {
    if(id!==this.panels.active)this.audio.cue('click')
    this.lastActivity = performance.now()
    if (id !== 'index') this.galaxyFor(id)
    if (id !== 'advanced') this.advancedGroups = undefined
    if (id === 'advanced') {
      const panel = this.paramPanel ?? (window as unknown as { mira?: { panel?: ParamPanel } }).mira?.panel
      panel?.show(this.element.querySelector('.advanced-host')!); panel?.setGroups(this.advancedGroups); this.paramPanel = panel
    } else this.paramPanel?.hide()
    void this.panels.show(id).then(() => {
      if (this.panels.active === id && id === 'index') {
        this.galaxyFor(id)
        ;(this.element.querySelector<HTMLElement>('.galaxy-links button') ?? this.lobbySettings.about).focus({ preventScroll: true })
      }
      this.mobileNudge.sync()
    })
    this.mobileNudge.sync()
  }
  /**
   * Enter the world. From the lobby's own button (`descend`), with the galaxy up, the entry is
   * a descent: the view falls toward the chosen world until its air fills the screen, then
   * the game's camera comes down out of that brightness from high above the spawn point to
   * its place behind the vehicle, and the blur clears. The room is joined under the cloud
   * after the flight. Called from code (tests, autoplay, Return to Game) it is
   * shown without a flight, as it is for reduced motion. Entry still waits for graphics.
   */
  /**
   * `automatic`: a start nobody asked for in this page (?autoplay=1, the reload after a vehicle
   * switch). It never asks for the cursor. Chrome can still report the page's user activation as
   * active then, with no tap, click or key in it (seen in headless Chrome, 24 November 2026), and
   * the cursor taken then left the Test flash control unclickable.
   */
  /**
   * Set while the world cannot be entered yet (the physics engine is still arriving, or the
   * first world is still being built: createLobby). An entry asked for meanwhile is handed here
   * and made again once it can be; returns true when it took the entry.
   */
  deferEntry?: (enter: () => void, flying?: boolean) => boolean
  /** Available only while the first terrain is being built, after engine startup. */
  firstFlight?: (cover: Promise<boolean>) => void
  /**
   * While an entry waits, the first world is still being built: `apply` sets the world this entry
   * is for, from the settings the page opened with, so that world is the one built (firstWorld.ts).
   * `own`: a saved world, which no public room replaces.
   */
  chooseFirstWorld?: (apply: () => void, own?: boolean) => void
  /** The player named another room in the lobby, or cleared it. */
  onRoomNamed?: (room: string) => void
  /** The galaxy world already applied for a waiting tap. */
  private chosenWorld?: string

  private chooseFirst(apply?: () => void, own = false): void {
    this.chooseFirstWorld?.(() => {
      this.chosenWorld = undefined
      this.selectedFreshAlpine = false
      apply?.()
    }, own)
  }
  private releaseDeferredEntryAudio?: () => void

  resumeDeferredEntry(enter: () => void, releaseAudio?: () => void): void {
    this.releaseDeferredEntryAudio = releaseAudio
    try { enter() } finally { this.releaseDeferredEntryHold() }
  }

  private releaseDeferredEntryHold(): void {
    const release = this.releaseDeferredEntryAudio
    this.releaseDeferredEntryAudio = undefined
    release?.()
  }

  play(descend = false, automatic = false, galaxyId = currentPlanet().id): void {
    if (this.dropping) return
    this.stopAttract()
    if (this.started) {
      if (this.returnIsGone) { this.tapWorld(currentPlanet().id); return }
      if (this.leftWorld && descend && this.galaxy?.live && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.goBack(() => void this.descent(galaxyId))
      } else this.closeMenu()
      return
    }
    if (this.deferEntry?.(() => this.play(descend, automatic, galaxyId))) { this.chooseFirst(); return }
    recordStartupPlayRequest()
    if (!automatic) this.requestEntryCursor()
    this.syncWorldBiome(galaxyId.split('~')[0])
    this.unlockAudio()
    const join = () => { this.begin(automatic); this.onPlay?.({ automatic }) }
    if (descend && this.galaxy?.live && this.menuVisible && !matchMedia('(prefers-reduced-motion: reduce)').matches) { void this.descent(galaxyId, join, undefined, undefined, false); return }
    const releaseAudio = this.audio.holdLoadingAudio()
    try {
      this.galaxy?.setSurfaceWorld(galaxyId)
      // A direct join publishes its world before covered preparation stages any terrain.
      join(); void this.enterWithoutFlight(undefined, false, { arrivalCue: !automatic, warpId: galaxyId })
    } finally { releaseAudio() }
  }
  /** Audio may only start inside a tap or a key press: call this from one. */
  private unlockAudio(): void {
    void this.audio.unlock().catch(() => this.toast('Audio is unavailable. You can still play.'))
  }
  /** The session starts: the name is kept and the choices that cannot change in play are fixed. */
  private begin(automatic = false): void {
    longFrames.event('Join world')
    // A world the player chose replaces the link that could not be opened (#1036). One the tab resumed
    // by itself does not: Reload still takes them to what they asked for.
    if (!automatic) forgetNewerWorld()
    // Play has begun: from here the cursor request made at the entering gesture (if any) is
    // judged like any other.
    this.enteringByGesture = false
    if (this.nameSource !== 'link') savePlayerName(this.playerName, this.nameSource)
    this.started = true; this.worldDirty = true; this.nameInput.disabled = true; this.roomInput.disabled = true
    this.element.querySelector<HTMLButtonElement>('.shell-play')!.textContent = 'Return to Game ›'
    const linkedEntry = this.element.querySelector<HTMLButtonElement>('.galaxy-linked-entry')
    if (linkedEntry) {
      const nav = linkedEntry.parentElement!
      linkedEntry.remove()
      nav.hidden = nav.childElementCount === 0
    }
  }
  private canSwitchPublicPlanet(id: string): boolean {
    const netRoom = this.sessionNet()?.room
    return this.started && this.isPublicSession && (netRoom !== publicRoomFor(id) || id !== currentPlanet().id) && Boolean(this.onSwitchPublicWorld)
  }

  /**
   * Begin a drop after Enter World. Returns true when an entry starts or is refused.
   */
  private tapWorld(galaxyId: string): boolean {
    const id = galaxyId.split('~')[0], current = currentPlanet().id
    if (this.dropping) return true
    if (id === 'custom') return false
    if (this.invited && !this.started && id !== current) { this.say('You were invited to another world. You can change it once you are in, if the host allows.'); return true }
    if (!canEditWorld() && id !== current && !this.canSwitchPublicPlanet(id)) { this.say('The host has locked this world.'); return true }
    const fly = id === 'volcanic' && !!this.firstFlight && this.galaxy?.live && !matchMedia('(prefers-reduced-motion: reduce)').matches
    let ready: Promise<void> | undefined, resume: (() => void) | undefined
    if (this.deferEntry?.(() => { if (resume) resume(); else this.tapWorld(galaxyId) }, fly)) {
      this.chooseFirst(() => {
        if (!this.changesWorld(galaxyId)) return
        this.applyGalaxyWorld(galaxyId)
        this.chosenWorld = galaxyId
      })
      if (!fly) return true
      // The request is already posted. Resume this same flight when the
      // player and camera exist instead of replaying the tap from orbit.
      ready = new Promise(resolve => { resume = resolve })
    }
    if (!this.started && !ready) recordStartupPlayRequest()
    this.stopAttract()
    // No galaxy to fly through (or no motion wanted): straight in.
    if (!this.galaxy?.live || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.enterGalaxyWithoutFlight(galaxyId)
      return true
    }
    if (!this.started) { this.requestEntryCursor(); this.unlockAudio() }
    const currentGround = this.canSwitchPublicPlanet(id) ? onCurrentAlpineGround(publicRoomFor(id)) : undefined
    void this.descent(galaxyId, () => {
      // Under the light, where a hitch cannot be seen: the world is built and the room joined.
      if (this.canSwitchPublicPlanet(id) && this.onSwitchPublicWorld?.(id, undefined, undefined, currentGround)) return
      // A same-world return is never a request to change a peer's intervening edit.
      if (this.started && id === 'alpine' && id === current) return
      if (this.changesWorld(galaxyId)) {
        if (!this.applyGalaxyWorld(galaxyId)) return false
      }
      if (!this.started) { this.begin(); this.onPlay?.() }
    }, undefined, currentGround, this.changesWorld(galaxyId), ready)
    return true
  }
  private enterGalaxyWithoutFlight(galaxyId: string): void {
    if (this.dropping) return
    const id = galaxyId.split('~')[0]
    const changed = this.changesWorld(galaxyId)
    if (this.started) {
      this.galaxy?.setSurfaceWorld(galaxyId)
      if (changed || this.canSwitchPublicPlanet(id)) void this.enterWithoutFlight(() => {
        if (this.onSwitchPublicWorld?.(id, undefined, undefined, onCurrentAlpineGround(publicRoomFor(id)))) return
        return this.applyGalaxyWorld(galaxyId)
      })
      else this.closeMenu()
    } else {
      const releaseAudio = this.audio.holdLoadingAudio()
      try {
        if (changed) this.applyGalaxyWorld(galaxyId)
        this.play(false, false, galaxyId)
      } finally { releaseAudio() }
    }
  }
  /** Holds off other transitions during a flight or a change of planet in play. */
  private dropping = false
  private leftWorld = false
  /**
   * The player-made public planet the room service said is gone, when asked on the way back. It keeps one for a
   * week after the last person left (#1443). After that the lobby offers the standing planet of that kind (#974).
   */
  private retiredRoom?: string
  private get returnIsGone(): boolean {
    return this.leftWorld && this.retiredRoom !== undefined && this.sessionNet()?.room === this.retiredRoom
      && this.canSwitchPublicPlanet(currentPlanet().id)
  }
  private askingReturn = false
  /**
   * Go back to the world this player left. A player-made planet may be gone after a long time in the lobby
   * (#1131), so ask the room service first. With no answer in time, go back anyway.
   */
  private goBack(enter: () => void): void {
    const room = this.sessionNet()?.room
    if (room && this.leftWorld && this.isPublicSession && !createdPublicRoom(room)) {
      const actual = this.sessionNet()?.actualRoomName
      const pair = this.previews.get(actual ?? room)
      if (pair.seed !== worldSeed.value || pair.nameSeed !== worldNameSeed.value) {
        const currentGround = onCurrentAlpineGround(actual ? publicRoomAddress(actual) ?? room : room)
        applyPlanet(currentPlanet().id, pair.seed, { nameSeed: pair.nameSeed, source: 'preset', resetWorld: true, currentGround })
        this.onNewWorld?.()
      }
      enter()
      return
    }
    if (!room || !createdPublicRoom(room) || !this.canSwitchPublicPlanet(currentPlanet().id)) { enter(); return }
    if (this.askingReturn) return
    this.askingReturn = true
    void lookupPublicWorld(room, AbortSignal.timeout(RETURN_ANSWER_MS)).catch((error: unknown) => {
      if (error instanceof PublicWorldError && error.code === 'unavailable') this.retiredRoom = room
    }).then(() => {
      this.askingReturn = false
      // The player chose another world while waiting.
      if (!this.leftWorld || this.transitioning || this.sessionNet()?.room !== room) return
      if (this.returnIsGone) this.tapWorld(currentPlanet().id); else enter()
    })
  }
  /** True while a descent into a world or an ascent out of one is running. */
  get transitioning(): boolean { return this.dropping || this.savedEntering }
  /** A saved world is being entered (enterSavedWorld): it opens in a private room of its own. */
  get enteringSavedWorld(): boolean { return this.savedEntering }
  openMenu(panel = 'index'): void {
    if (!this.started) return
    if (this._livePhotoOpen) this.exitLivePhoto(false)
    const fromPlay = !this.menuVisible
    this.closeAbout()
    this.lobbyAddress?.showLobby()
    if (this.exitAsking) {
      cancelModalDissolve(this.element.querySelector<HTMLElement>('.exit-confirm-card'), 'exit-confirm')
      this.setExitAsking(false)
    }
    const enter = this.element.querySelector<HTMLButtonElement>('.shell-play')
    if (enter) enter.textContent = this.returnIsGone ? 'Enter World ›' : 'Return to Game ›'
    this.element?.classList?.remove?.('is-entry-warp')
    this.galaxy?.clearWarp?.()
    this.menuVisible = true; this.overlay.hidden = false; this.overlay.inert = false; if (this.galaxy) this.galaxy.enabled = true
    setBannerHologramPaused(false)
    setHudDissolvePaused(false)
    this.biomeBanner?.prepareHologram()
    prepareHudDissolve(this.element, 'radial')
    setNativeGameState(false, 'none')
    this.releaseCursor()
    this.game.input.suspended = true; this.game.input.mouseFire = false; this.game.input.poll(); this.touch.enabled = false
    this.audio.enabled = false; this.audio.setLobbyVisible(true); this.element.classList.remove('is-playing', 'is-daydream'); this.showPanel(panel)
    this.hidePlayControls()
    if (fromPlay) {
      clearMushroomTrips()
      this.mobileNudge.notifyWorldReturn()
    }
    else this.mobileNudge.sync()
  }
  /**
   * The in-play controls go with play: left attached, the Panels control rose over the lobby
   * whenever the lobby's settings card (a .world-inspector too) opened on a touch screen, and it
   * stayed on screen, tappable, through the whole climb out of a world as the galaxy faded in
   * (the owner, 23 November 2026, on an iPhone). The touch thumb controls go with touch.enabled.
   */
  private hidePlayControls(): void {
    this.skyTooltip?.hide()
    this.playerPanel?.close(false)
    for (const selector of ['.shell-hud', '.hud-navigation']) this.element.querySelector<HTMLElement>(selector)!.hidden = true
    // Clear shader-drawn glass stamps synchronously across both shell and body-mounted touch
    // controls so leaving from pause (while GlassButton was suspended) never exposes a 1-frame
    // stale glass surface during ascent.
    for (const root of [this.element, this.touch?.element]) {
      if (!root) continue
      for (const el of root.querySelectorAll<HTMLElement>(
        '.hud-navigation[data-glass-surface="shader"], .hud-navigation [data-glass-surface="shader"], .shell-hud [data-glass-surface="shader"], .touch-actions [data-glass-surface="shader"], .gear-actions [data-glass-surface="shader"], .daydream-pill[data-glass-surface="shader"]',
      )) {
        delete el.dataset.glassSurface
      }
    }
  }
  /** A room welcome may replace the selected planet. Compile against the settled world. */
  private async waitForEntryWorld(rejoined = false) {
    recordEntryStep('before world wait')
    // The view is covered from here. Build the parked Cyber and Omega while the room answers and the
    // ground is made; a dive has made their shapes already. Never runs in the lobby.
    this.game.prefetchEntryFleet?.()
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const joinBy = performance.now() + 8000
    const net = this.sessionNet()
    if (this.leftWorld && !rejoined) net?.returnToWorld(true)
    while (net && (!net.connected || net.arrivalPlacementPending) && !net.joinStatus && !net.offlineSolo && performance.now() < joinBy) await frame()
    // Match the loop's exit order even if the last frame crossed the deadline.
    recordEntryStep(!net || net.offlineSolo ? 'join skipped' : (net.connected && !net.arrivalPlacementPending) ? 'join connected' : net.joinStatus ? 'join failed' : 'join timed out')
    await frame()
    recordEntryStep('required frame')
    while (this.ground?.ready === false) await this.ground.whenReady?.()
    recordEntryStep('ground wait')
  }

  private async warmEntryGraphics() {
    const progress = document.createElement('div')
    progress.className = 'entry-warm-progress liquid-glass'
    progress.setAttribute('role', 'status')
    progress.textContent = 'Preparing world'
    // The lobby controls are inert during entry. Keep the status accessible outside them, in the
    // bottom-centre stack (bottom-stack.css).
    ;(this.bottomStack?.isConnected ? this.bottomStack : this.element).append(progress)
    try {
      // Give the ground photographs their last second before covered shader preparation.
      await this.ground?.entryGround?.()
      recordEntryStep('ground files')
      await this.game.precompile(label => {
        if (progress.textContent !== label) progress.textContent = label
        // After late shader discovery, while the pipeline batch is pending. A timed-out
        // batch may still report progress after this entry has ended.
        if (progress.isConnected && label === 'Compiling graphics pipelines') {
          prepareHudReveal(this.element, this.overlay)
          // Prepare the desktop rail while parked. Leave visibility and the
          // order of the entrance to syncPanels and startHudReveal.
          if (this.capturesCursor && !this.touch.layout && !this.drivingView && !this.cursorPending) this.inspector.ensureBuilt()
          if (this.element.hasAttribute('data-hud-ready')) this.updateReadouts()
        }
      }, this.onSettleLandingHour)
      // The room may have changed the world since the tap: keep them for the one that was built.
      this.game.keepEntryPipelines?.(currentPlanet().id, worldSeed.value)
    } finally { progress.remove() }
  }

  private engageEntryWarp(galaxyId = currentPlanet().id): boolean {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false
    if (!this.galaxy) return false
    this.element?.classList?.add?.('is-entry-warp')
    const recipe = galaxyId.split('~')[0]
    this.galaxy.holdWarp?.(galaxyId, lobbyLook(recipe, params.snapshot('world')))
    return true
  }

  private releaseEntryWarp(restoreLobby = false): void {
    this.element?.classList?.remove?.('is-entry-warp')
    if (restoreLobby) this.galaxy?.home?.()
    else this.galaxy?.clearWarp?.()
  }

  /** Reduced motion, direct play and autoplay use the same covered production draws. */
  private async enterWithoutFlight(
    changeWorld?: () => void | boolean,
    switchingRoom = false,
    { arrivalCue = true, warpId }: { arrivalCue?: boolean; warpId?: string } = {},
  ) {
    if (this.dropping) return
    const releaseAudio = this.audio.holdLoadingAudio()
    setNativeGameState(true, 'content')
    this.dropping = true
    this.galaxy?.stopMaps?.()
    this.game.holdDraws = true
    this.overlay.inert = true
    // Stage the replacement terrain before publishing its recipe to world listeners.
    const ground = changeWorld ? this.ground : undefined
    const staged = ground?.staged
    let entering = true
    let prepared = false
    let warped = this.element?.classList?.contains?.('is-entry-warp') === true
    try {
      if (ground) ground.staged = true
      entering = changeWorld?.() !== false
      if (!entering) return
      if (this.menuVisible && this.galaxy?.live) {
        warped = this.engageEntryWarp(warpId ?? currentPlanet().id) || warped
      }
      this.game.requestTapPipelines?.(currentPlanet().id, worldSeed.value, true)
      this.ground?.beginEntry?.()
      await this.waitForEntryWorld(switchingRoom)
      await this.warmEntryGraphics()
      await this.onSettleWorldArrival?.()
      prepared = true
    } catch (error) {
      console.warn('World preparation failed; entering anyway.', error)
    } finally {
      if (ground) ground.staged = staged
      this.game.stopTapPipelines?.()
      this.game.holdDraws = false
      this.dropping = false
      if (!entering) {
        setNativeGameState(false, 'none')
        this.overlay.inert = false
        if (warped) this.releaseEntryWarp(true)
        this.galaxy?.resumeMaps?.()
        releaseAudio()
      } else {
        try {
          this.onPrepareWorldArrival?.()
          this.leftWorld = false
          this.element?.classList?.remove?.('is-entry-warp')
          this.closeMenu(); startHudReveal(this.element, this.inspector?.element)
          this.scheduleRadialDissolveWarmup()
        } finally {
          clearHudReady(this.element)
          if (!this.playing) setNativeGameState(false, 'none')
          releaseAudio()
        }
        let playArrival = false
        if (arrivalCue && prepared && this.playing && !this.abort.signal.aborted) {
          const room = this.sessionNet()
          // The existing wait can time out into solo fallback. A network arrival needs a welcome
          // and completed placement, which onPrepareWorldArrival finishes before the reveal.
          playArrival = !room || (room.connected && !room.arrivalPlacementPending && !room.joinStatus)
        }
        if (playArrival) this.audio.roomArrival(() => this.onWorldArrival?.())
        else this.onWorldArrival?.()
        this.showHelp(false)
      }
    }
  }

  /**
   * The drop, one unbroken motion. The galaxy flies across the system to the world and down
   * into its air, with motion blur (Galaxy.descend). Under the light at the bottom of the
   * dive `underLight` builds the world and joins the room, and the drop holds there only as
   * long as the room takes to answer (a slow join can rebuild the world and move the spawn
   * point). Then the game shows through, blurred, its camera falling from 520 m and easing
   * into the follow camera's own place behind the vehicle, which takes over from there. A
   * player who has seen it before gets a quicker drop; a tap, click or key lands at once.
   */
  private async descent(galaxyId: string, underLight?: () => void | boolean, exactSeed?: number, freshAlpine = this.isFreshAlpineSelection(galaxyId), setsWorld = this.changesWorld(galaxyId), ready?: Promise<void>): Promise<void> {
    if (this.dropping) return
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const game = document.getElementById('game'), root = this.element, galaxy = this.galaxy!
    let seen = 0
    try { seen = Number(localStorage.getItem('mira.descents')) || 0; localStorage.setItem('mira.descents', String(seen + 1)) } catch { /* Storage is optional. */ }
    // The flight needs the first hold to schedule its warp. Direct entry still overlaps
    // the pending hold with its own silent loading hold.
    this.releaseDeferredEntryHold()
    // The music slows and fades over the dive (issue 453), ending before the cloud covers the view.
    const releaseAudio = this.audio.holdLoadingAudio({ descentSeconds: seen > 0 ? DESCENT_AUDIO_QUICK : DESCENT_AUDIO_FIRST })
    this.game.holdDraws = true
    this.dropping = true; root.classList.add('is-descending'); this.overlay.inert = true
    setBannerHologramPaused(true)
    setHudDissolvePaused(true)
    setNativeGameState(true, 'content')
    const skipping = new AbortController()
    let skip = false
    const fly = () => {
      // Listen from the next frame, so the tap that started the drop does not also end it.
      requestAnimationFrame(() => { for (const type of ['pointerdown', 'keydown'] as const) addEventListener(type, () => { skip = true; galaxy.skipDescent(); this.audio.cutLoadingFade() }, { signal: skipping.signal, capture: true }) })
      return galaxy.descend(galaxyId, seen > 0)
    }
    let covered = false, entering = false, landed = false, revealed = false
    let stopFollowingWorld: (() => void) | undefined
    let preconnected = false, rejoined = false
    let camera = this.cinematic
    try {
      const flight = ready && fly()
      if (flight) {
        this.firstFlight?.(flight)
        await ready
        camera = this.cinematic
      }
      // Overlap the entry fleet's files and shapes (in the spare time of the dive's frames) and off-thread
      // terrain worker preparation (when switching planets/seeds) with the galaxy dive. The
      // vehicles themselves are built under the cloud (waitForEntryWorld), never in the dive (#866).
      // Runs strictly after Play / planet tap, never in the idle lobby (#151).
      this.game.shapeEntryFleet?.()
      this.prepareDescentTerrain(galaxyId, exactSeed, freshAlpine)
      // The browser's shader compilers are idle for the whole dive. With gfx.entryTapPipelines on, hand
      // them what this planet's last entry asked for (#904). Off by default: this does nothing.
      this.game.requestTapPipelines?.(galaxyId.split('~')[0], exactSeed ?? this.galaxyWorlds.find(w => w.id === galaxyId)?.seed)
      // Overlap non-visual room WebSocket handshake (first Play) or rejoin (revisit) with the galaxy
      // dive so roomWaitMs finishes while flying down; strictly after Play click, zero lobby traffic (#151).
      const targetPlanet = galaxyId.split('~')[0]
      if (exactSeed === undefined && !this.started) {
        this.onPreconnect?.(galaxyId, setsWorld ? this.galaxyWorlds?.find(w => w.id === galaxyId)?.seed : undefined)
        preconnected = true
      } else if (exactSeed === undefined && this.leftWorld && targetPlanet === currentPlanet().id && !this.canSwitchPublicPlanet(targetPlanet)) {
        this.sessionNet?.()?.returnToWorld(true)
        rejoined = true
      }
      covered = await (flight ?? fly())
      if (!covered) return
      this.game.coverTapPipelines?.()
      galaxy.setSurfaceWorld(galaxyId)
      // Only now can a recipe or a room welcome start rebuilding the world. Keep the
      // game camera over the latest spawn while both the terrain and its draws settle.
      const view = (this.game as unknown as { camera?: { position: Vector3 } }).camera
      let pose: (progress: number) => void
      const lift = (start?: SpawnPoint) => {
        pose = this.descentPose(this.game.holdDraws, start)
        if (this.descentStill) camera?.clearCinematicPose()
        pose(0)
        if (view && this.descentTop) view.position.copy(this.descentTop)
      }
      lift()
      // The main world listener has already moved the vehicle. Update in that same
      // turn, before the renderer can expose a frame over the previous spawn.
      stopFollowingWorld = this.ground?.onRegenerate?.(() => lift())
      const ground = this.ground
      if (ground) ground.staged = true
      entering = underLight?.() !== false
      if (!entering) return
      lift()
      preconnected = false
      const prepareStart = performance.now()
      await this.waitForEntryWorld(rejoined || exactSeed !== undefined)
      // Regeneration can precede the room's move from the pad to the canyon.
      // Aim the existing covered draws at the actual start, including a spot
      // beside another driver. Offline, placement only happens at reveal.
      const canyon = this.canyonArrival?.()
      if (canyon) {
        camera?.clearCinematicPose()
        lift(this.sessionNet()?.connected ? undefined : canyon)
      }
      await this.warmEntryGraphics()
      await this.onSettleWorldArrival?.()
      try { performance.measure('mira:descent preparation', { start: prepareStart, end: performance.now() }) } catch { /* Older engines. */ }
      this.onPrepareWorldArrival?.()
      this.game.arrivalView = undefined
      if (ground) ground.staged = false
      this.game.holdDraws = false
      setNativeGameState(false, 'gameplay')
      lift(); stopFollowingWorld?.(); stopFollowingWorld = undefined
      // Through the air: the lobby fades off the top of the game, which arrives blurred and clears.
      const length = skip ? 0 : seen > 0 ? 1700 : 2400
      this.game.flyIn?.(length)
      if (game) { game.style.transition = 'none'; game.style.filter = skip ? 'none' : 'blur(12px) brightness(1.3)' }
      this.overlay.style.transition = `opacity ${skip ? 0.2 : 0.6}s ease-out`
      if (this.started && recordStartupReveal()) markShaderReveal()
      // Faded out, the galaxy is drawn for nobody (#904). Its own event, not a time: a slow frame moves the fade.
      this.overlay.addEventListener('transitionend', event => {
        if (event.target === this.overlay && event.propertyName === 'opacity') galaxy.restUnseen()
      }, { signal: skipping.signal })
      this.overlay.style.opacity = '0'
      await frame()
      if (game && !skip) { game.style.transition = `filter ${(length * 0.7 / 1000).toFixed(2)}s cubic-bezier(.1,.6,.3,1)`; game.style.filter = 'none' }
      const started = performance.now()
      // The vehicle starts to materialize while the camera is still on its way in (materialize.arrivalLead, issue 423).
      await new Promise<void>((resolve, reject) => {
        let rafId = 0
        const onAbort = () => { cancelAnimationFrame(rafId); resolve() }
        if (this.abort.signal.aborted) { resolve(); return }
        this.abort.signal.addEventListener('abort', onAbort, { once: true })
        const finish = (err?: unknown) => {
          this.abort.signal.removeEventListener('abort', onAbort)
          if (err !== undefined) reject(err); else resolve()
        }
        const step = () => {
          if (this.abort.signal.aborted) { finish(); return }
          try {
            const t = skip || length === 0 ? 1 : Math.min(1, (performance.now() - started) / length)
            ;(pose = this.descentPose())(t)
            if (!revealed && t < 1) {
              const lead = arrivalLeadDue(t, length, materializeArrivalLead.value)
              if (lead >= 0) { revealed = true; releaseAudio(); this.onWorldArrival?.(lead) }
            }
            if (t < 1) rafId = requestAnimationFrame(step); else finish()
          } catch (error) { finish(error) }
        }
        step()
      })
      if (this.abort.signal.aborted) return
      // Hand over smoothly to the follow camera as soon as the aerial dive finishes (#151).
      if (camera) (camera.clearCinematicPose as (blendSeconds?: number) => void).call(camera, skip ? 0 : 0.9)
      landed = true
    } catch (error) {
      console.warn('World descent failed', error)
      this.say('The flight was interrupted. You can continue playing or choose a world again.')
    } finally {
      // Whatever happened on the way (a world that failed to build, say), never leave the
      // lobby inert, blurred or half faded: put everything back and let the player in.
      stopFollowingWorld?.(); skipping.abort()
      if (preconnected) this.onCancelPreconnect?.()
      if (rejoined && !covered && this.leftWorld) this.sessionNet?.()?.leaveWorld()
      if (covered && this.ground) this.ground.staged = false
      this.game.stopTapPipelines?.()
      this.game.arrivalView = undefined
      this.game.holdDraws = false
      if (!landed) { this.onCancelWorldArrival?.(); camera?.clearCinematicPose() }
      this.overlay.style.removeProperty('transition'); this.overlay.style.removeProperty('opacity'); root.classList.remove('is-descending')
      if (game) { game.style.removeProperty('transition'); game.style.removeProperty('filter'); game.style.removeProperty('visibility') }
      this.dropping = false; this.enteringByGesture = false
      try {
        if (this.started && covered && entering) {
          this.leftWorld = false
          this.closeMenu(); startHudReveal(this.element, this.inspector?.element); this.showHelp(false)
          this.scheduleRadialDissolveWarmup()
        }
        else if (!this.abort.signal.aborted) { setNativeGameState(false, 'none'); cancelStartupPlayRequest(); this.releaseCursor(); this.overlay.inert = false; galaxy.home() }
        else { setNativeGameState(false, 'none') }
      } finally { clearHudReady(root); releaseAudio() }
      if (landed && !revealed) this.onWorldArrival?.()
    }
  }
  /**
   * Leaving a world: the drop played backwards, as one motion. The camera rises from its place
   * behind the vehicle along the descent's own path, slowly at first, then fast into the air
   * 520 m up, while the view blurs and brightens; the galaxy fades in over it at the world's
   * air, with the dive's light full; then it climbs out of the air, back across the system,
   * and settles on the whole view, where the lobby appears. The world and the room carry on
   * behind, as they always have: nothing is torn down, so nothing has to be sliced.
   */
  private async ascent(): Promise<void> {
    const galaxy = this.galaxy
    if (!this.started || this.menuVisible) return
    // Every way out of a world ends at the fresh-load lobby view (Galaxy.returnHome).
    if (!galaxy || this.dropping || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.openMenu(); galaxy?.returnHome(); return }
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const game = document.getElementById('game'), root = this.element, camera = this.cinematic
    this.skyTooltip?.hide()
    this.dropping = true
    let quick = false
    try { quick = (Number(localStorage.getItem('mira.descents')) || 0) > 1 } catch { /* Storage is optional. */ }
    const length = quick ? 1700 : 2400
    try {
      // Controls let go at once, as when the menu opens; the HUD fades with the lobby's rules.
      this.closeAbout(); this.lobbyAddress?.showLobby()
      this.releaseCursor()
      this.game.input.suspended = true; this.game.input.mouseFire = false; this.game.input.poll(); this.touch.enabled = false
      this.hidePlayControls()
      this.audio.enabled = false; this.audio.setLobbyVisible(true)
      this.menuVisible = true
      setNativeGameState(false, 'none')
      root.classList.add('is-descending'); root.classList.remove('is-playing', 'is-daydream')
      // The galaxy wakes behind the game, transparent, in the world's air: its first frames
      // are drawn before anyone can see them.
      this.overlay.style.transition = 'none'; this.overlay.style.opacity = '0'
      this.overlay.hidden = false; this.overlay.inert = true
      galaxy.backdrop = 1; galaxy.worlds = 1; galaxy.markLift = 0
      // The lobby's contexts are made now and their shaders compile in the background while the
      // climb plays (Galaxy.prepare, issue 89); the galaxy wakes once they are ready, or at the
      // fade in at the latest. Made and compiled at once here, they held the climb's first frame
      // for 60 to 130 ms, and up to 650 ms with the game on WebGL 2.
      const planet = currentPlanet().id
      const exitLook = lobbyLook(planet, params.snapshot('world'))
      let flight: ReturnType<typeof galaxy.ascend> | undefined
      const wake = () => { if (flight || !this.dropping) return; galaxy.enabled = true; flight = galaxy.ascend(planet, quick, exitLook) }
      void galaxy.prepare().then(wake)
      // Every vehicle keeps its close look on the way up (see vehicleDetail).
      vehicleDetail.holdNear = true
      // Up through the air: the descent's path from its end back to its top.
      const path = this.descentPose()
      if (game) { game.style.transition = `filter ${(length * 0.7 / 1000).toFixed(2)}s cubic-bezier(.7,0,.9,.4) ${(length * 0.3 / 1000).toFixed(2)}s`; game.style.filter = 'blur(12px) brightness(1.3)' }
      let faded = false
      const started = performance.now()
      await new Promise<void>((resolve, reject) => {
        let rafId = 0
        const onAbort = () => { cancelAnimationFrame(rafId); resolve() }
        if (this.abort.signal.aborted) { resolve(); return }
        this.abort.signal.addEventListener('abort', onAbort, { once: true })
        const finish = (err?: unknown) => {
          this.abort.signal.removeEventListener('abort', onAbort)
          if (err !== undefined) reject(err); else resolve()
        }
        const step = () => {
          if (this.abort.signal.aborted) { finish(); return }
          try {
            const raw = Math.min(1, (performance.now() - started) / length)
            path(1 - raw)
            // The galaxy comes in over the last stretch of the climb, as the lobby left on the way down.
            if (!faded && raw >= 1 - 600 / length) { wake(); faded = true; this.overlay.style.transition = 'opacity .6s ease-in'; this.overlay.style.opacity = '1' }
            if (raw < 1) rafId = requestAnimationFrame(step); else finish()
          } catch (error) { finish(error) }
        }
        step()
      })
      if (this.abort.signal.aborted) return
      wake()
      // Covered now: the game goes back to its few frames a second behind the galaxy.
      await frame()
      // The galaxy covers the game now: stop compositing it and stop drawing it. A full-screen
      // WebGPU canvas under a blur filter, composited behind an opaque WebGL galaxy, stalled
      // the GPU for 0.6 to 1.8 s at High once the galaxy's flight began; hidden but still drawn
      // (the covered lobby's two frames a second, the first of them back at the vehicle after
      // the climb), it still stalled 0.6 to 1.2 s. Both resume when the lobby takes over.
      if (game) { game.style.removeProperty('transition'); game.style.removeProperty('filter'); game.style.visibility = 'hidden' }
      this.game.holdDraws = true
      // From the world's air the galaxy eases home on its own (the lobby's drift), rather than
      // flying its close-up of the world back out: that fly-out, the first close-up a freshly
      // made galaxy context drew, stalled the GPU for up to 2 s in some exits at High. Without
      // it no exit frame passed 100 ms, and leaving is shorter. The name kindles once, here.
      galaxy.returnHome(true)
      root.classList.remove('is-descending')
      camera?.clearCinematicPose()
      await flight?.done
    } catch (error) {
      console.warn('World ascent failed', error)
      galaxy.returnHome()
    } finally {
      this.overlay.style.removeProperty('transition'); this.overlay.style.removeProperty('opacity')
      root.classList.remove('is-descending')
      if (game) { game.style.removeProperty('transition'); game.style.removeProperty('filter'); game.style.removeProperty('visibility') }
      this.game.holdDraws = false
      // However leaving ends, vehicles go back to choosing their look by distance: the lobby's
      // Return to game, a world entered without a descent, or an ascent that failed.
      vehicleDetail.holdNear = false
      this.dropping = false
      // The lobby as Leave world has always left it, from the view the flight settled on.
      this.menuVisible = false
      this.openMenu()
    }
  }
  /** The last look for where to arrive, under the cover and in pieces. */
  onSettleWorldArrival?: () => Promise<void> | undefined
  /** Start the visible arrival after the world is ready to draw. */
  onPrepareWorldArrival?: () => void
  onCancelWorldArrival?: () => void
  /** The vehicle's arrival starts. `lead` is seconds before the camera lands, when it starts early (issue 423). */
  onWorldArrival?: (lead?: number) => void
  arrivalVehicle?: () => { x: number; z: number; heading: number; altitude: number }
  canyonArrival?: () => SpawnPoint | undefined
  private descentTop?: Vector3
  /** The view opens where it is to stay: at a link's lens under water. */
  private descentStill = false
  /**
   * The descent's camera path over where the player is now: t from 0 (520 m up, looking down
   * at the spawn point) to 1 (where the follow camera sits: behind the vehicle by its arm,
   * raised by its height ratio, looking level along the vehicle's heading). It falls fast at
   * first, carrying on the dive's speed, and slows into place.
   */
  private descentPose(preparing = false, start?: SpawnPoint): (t: number) => void {
    if (preparing) this.game.arrivalView = undefined
    const ground = this.ground, camera = this.cinematic
    const live = start ? { x: start.position.x, z: start.position.z, heading: start.heading, altitude: 0 } : this.arrivalVehicle?.()
    const self = live ?? this.self
    if (!self || !camera) { this.descentTop = undefined; this.descentStill = false; return () => {} }
    // A link's first picture is where the fall ends, in the copy of a repeating world that the vehicle stands in.
    const lens = camera.linkLens, size = ground?.wrapSize ?? 0
    const under = !!lens && ground?.liquidKindAt?.(lens.x, lens.z) !== 'lava' && (lens.under || lens.y < (ground?.liquidHeightAt?.(lens.x, lens.z) ?? -Infinity))
    this.descentStill = under
    // The path itself is src/core/arrival.ts, built from where the vehicle is now.
    const fov = camera.linkFov ?? camFov.value
    const path = arrivalPath({ x: self.x, z: self.z, heading: camera.arrivalYaw ?? self.heading, floor: ground?.heightAt(self.x, self.z) ?? 0, altitude: live?.altitude ?? this.telemetry.altitude,
      arm: camOffset.value + camDistance.value, heightRatio: camHeight.value, fov,
      ...(lens ? { lens: { ...lens, x: nearestImage(lens.x, self.x, size), z: nearestImage(lens.z, self.z, size), under } } : {}) })
    if (preparing) {
      this.game.arrivalView = { top: path.top, end: path.end, startFov: under ? fov : ARRIVAL_START_FOV, endFov: fov }
    }
    this.descentTop = path.top
    const position = new Vector3(), look = new Vector3()
    return t => {
      // The field of view goes from about the galaxy's (64 degrees) to the follow camera's own, or to the one a link's picture is held at.
      const fov = path.pose(t, position, look)
      ;(camera.setCinematicPose as (position: Vector3, target: Vector3, fov?: number) => void).call(camera, position.clone(), look.clone(), fov)
    }
  }
  /** Where the camera will be over the ground when a tap first shows it the world: at the top of the fall, or at the vehicle with no dive. */
  entryEye(vehicle: { x: number; z: number }): { x: number; z: number } {
    if (!this.galaxy?.live || matchMedia('(prefers-reduced-motion: reduce)').matches) return vehicle
    this.descentPose()
    return this.descentTop ?? vehicle
  }
  /** What the lobby leaves to other work: all it wants, nothing while the galaxy is being turned, and no more once an entry begins. */
  get lobbyTime(): 'free' | 'held' | 'over' {
    if (this.started || this.transitioning) return 'over'
    return this.galaxy?.held ? 'held' : 'free'
  }
  private ground?: Terrain
  private cinematic?: CinematicCamera
  private self?: MapEntity
  closeMenu(): void {
    // Not while a descent or an ascent is running: Escape mid-descent used to start play with
    // the world's draws still held (driving a frozen picture for up to 15 s), and mid-ascent
    // flipped to playing just before the ascent hid the game and reopened the lobby. Each
    // transition ends by putting the menu where it belongs.
    if (!this.started || this.dropping) return
    this.lobbySpotlight?.close(false)
    if (this.returnIsGone) { this.tapWorld(currentPlanet().id); return }
    if (this.leftWorld) { this.goBack(() => void this.enterWithoutFlight(undefined, false, { arrivalCue: false })); return }
    recordInvitedPlay()
    // A welcome may have replaced the proposed recipe. Only replace the previous
    // vehicle reload intent once we actually enter the new private Alpine world.
    if (this.lobbyAddress) {
      const room = this.sessionNet()?.room ?? this.room
      const switched = this.alpineSwitchRoom === room && currentPlanet().id === 'alpine'
        && params.get('terrain.alpineAscent')?.value === 1
        && params.get('terrain.alpineRelief')?.value === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief']
      this.lobbyAddress.showPlay(room, switched ? encodeWorld() : undefined)
    }
    this.alpineSwitchRoom = undefined
    this.sessionNet()?.returnToWorld()
    this.biomeBanner?.close(false)
    if (this.menuVisible && recordStartupReveal()) markShaderReveal()
    if (this.twins) this.closeTwinChooser()
    this.releaseEntryWarp(false)
    this.menuVisible = false; this.overlay.hidden = true; this.overlay.inert = true; if (this.galaxy) this.galaxy.enabled = false
    setBannerHologramPaused(true)
    setHudDissolvePaused(true)
    setNativeGameState(false, 'gameplay')
    this.lobbySettings.close(); for (const sheet of this.lobbySheets) sheet.close()
    clearTimeout(this.mobileNudgeTimer); this.mobileNudgeTimer = undefined
    this.mobileNudge.sync()
    this.game.input.suspended = false; this.touch.enabled = true; this.audio.enabled = true; this.audio.setLobbyVisible(false); this.paramPanel?.hide()
    this.element.classList.add('is-playing')
    if (this.element.dataset.glass !== '1') this.element.dataset.glass = '1'
    // Apply the play blur budget with the menu change. Otherwise the first
    // driving update restyles the glass across the document a second time.
    this.syncFrost()
    this.element.querySelector<HTMLElement>('.shell-hud')!.hidden = false
    this.sayApart()
    this.element.querySelector<HTMLElement>('.hud-navigation')!.hidden = false
    this.touchPanels = false; this.syncPanels()
    if (this.welcomePending) {
      this.welcomePending = false
      welcomeOnEntry(() => this.openSearch(this.element, 'welcome'))
    }
  }
  get lobbyGlassContextLost() { return this.galaxy?.glassContextLost === true }
  refreshLobbyGlass() { this.galaxy?.refreshGlass() }

  private queuedGlass?: () => Promise<void>
  applyGlassMaterial(load: () => Promise<void>) {
    if (this.game.quality?.isUltraCapturing) return
    this.queuedGlass = load
    if (!this.qualityVeil) void this.applyQualityBehindVeil()
  }

  private changingWorld?: { ground: Terrain; pending: boolean; arriving: boolean; suspended: boolean; releaseAudio: () => void }

  /** A room or inspector can replace the biome without a flight. Take cover before the
   * terrain's rebuild microtask so it can use the worker and the entry pipeline batch (#1445). */
  private coverBiomeChange(id: string): void {
    if (this.changingWorld) { this.changingWorld.pending = true; return }
    const ground = this.ground
    if (id !== TERRAIN_PARAMS.look.def.id || !this.playing || this.transitioning || !ground?.whenReady || ground.staged || this.game.holdDraws) return
    this.changingWorld = {
      ground, pending: true, arriving: false, suspended: this.game.input.suspended, releaseAudio: this.audio.holdLoadingAudio(),
    }
    this.dropping = true
    this.game.input.suspended = true
    this.game.holdDraws = true
    ground.staged = true
    if (!this.qualityVeil) void this.applyQualityBehindVeil()
  }

  /** Keep the player at the new pad, but let the arrival light start when it can be seen. */
  arriveInPlay(): void {
    if (this.transitioning && !this.changingWorld) return
    this.onPrepareWorldArrival?.()
    if (this.changingWorld) this.changingWorld.arriving = true
    else this.onWorldArrival?.()
  }

  private qualityVeil: HTMLDivElement | null = null
  /** True while a change of graphics is made behind its veil: the world is not drawn, though it goes on. */
  get veiled(): boolean { return this.qualityVeil !== null }
  private vehicleSwitcher: HTMLDialogElement | null = null
  private colorPalette: ColorPaletteModal | null = null
  private colorPaletteWasLocked = false

  private syncThrottleBlock(): void {
    const blocked = !!this.qualityVeil || !!this.vehicleSwitcher?.open || !!this.colorPalette?.isOpen || !!this.playerPanel?.dialog.open || this.portalInPlay
    if (blocked) this.skyTooltip?.hide()
    if (this.game?.input) this.game.input.throttleBlocked = blocked
  }
  private queuedQuality?: { level: QualityLevel; apply: () => void }
  private queuedPost?: { label: string; apply: () => void; onShadingTimeout?: () => void }
  private queuePostChange(label: string, apply: () => void, rollbackShading?: () => void): void {
    if (!this.started || this.transitioning || this.game.quality?.isUltraCapturing) { apply(); return }
    const prev = this.queuedPost?.apply
    // Mixed batches keep the normal level fallback. For successive shading edits
    // only the first snapshot could be warm. Its revision guard protects newer intent.
    const onShadingTimeout = !rollbackShading ? undefined : prev ? this.queuedPost?.onShadingTimeout : () => {
      rollbackShading()
      // A pending post change already covers the latest materials. Otherwise run
      // one full preparation under this veil, with no further rollback on timeout.
      if (!this.queuedPost) this.queuedPost = { label, apply: () => {}, onShadingTimeout: () => {} }
      else if (this.queuedPost.onShadingTimeout) {
        // The in-flight edit failed. Never restore that unprepared intermediate look.
        this.queuedPost.onShadingTimeout = () => {}
      }
    }
    this.queuedPost = { label, apply: () => { prev?.(); apply() }, onShadingTimeout }
    if (!this.qualityVeil) void this.applyQualityBehindVeil()
  }
  qualityCheckSignal?: AbortSignal
  private async applyQualityBehindVeil(): Promise<void> {
    const veil = document.createElement('div')
    veil.className = 'quality-change-veil'
    const title = document.createElement('strong')
    const status = document.createElement('span')
    status.setAttribute('role', 'status')
    const meter = document.createElement('div')
    meter.className = 'quality-progress'
    meter.setAttribute('role', 'progressbar')
    meter.append(document.createElement('span'))
    meter.setAttribute('aria-label', 'Graphics preparation')
    veil.append(title, status, meter)
    this.qualityVeil = veil
    this.syncThrottleBlock()
    this.element.append(veil)
    try {
      while ((this.changingWorld?.pending || this.queuedQuality || this.queuedPost || this.queuedGlass) && !this.abort.signal.aborted) {
        if (this.changingWorld?.pending) {
          const change = this.changingWorld
          title.textContent = 'Changing worlds'
          status.textContent = 'Preparing terrain'
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          while (change.ground.ready === false && !this.abort.signal.aborted) await change.ground.whenReady?.()
          if (this.abort.signal.aborted) break
          // Another room update during compilation owes a sweep of the newer ground.
          change.pending = false
          try {
            await this.game.precompile(label => { status.textContent = label })
            await change.ground.settleHalls?.()
          } catch (error) { console.warn('World preparation failed. Entering anyway.', error) }
          continue
        }
        if (!this.queuedQuality && !this.queuedPost && this.queuedGlass) {
          const load = this.queuedGlass
          this.queuedGlass = undefined
          title.textContent = 'Applying Liquid glass'
          status.textContent = 'Preparing glass surfaces'
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
          try {
            await load()
            if (this.playing && liquidSelected()) await this.game.prepareManualQuality(() => {}, this.abort.signal,
              phase => { status.textContent = phase }, true)
          } catch (error) { console.warn('Glass preparation failed', error) }
          continue
        }
        if (this.queuedPost) {
          const { label, apply, onShadingTimeout } = this.queuedPost
          this.queuedPost = undefined
          title.textContent = label
          status.textContent = 'Preparing post effects'
          await this.game.prepareManualQuality(apply, this.qualityCheckSignal ?? this.abort.signal,
            phase => { status.textContent = phase }, false, onShadingTimeout)
          continue
        }
        if (!this.queuedQuality) break
        const { level, apply } = this.queuedQuality
        this.queuedQuality = undefined
        title.textContent = 'Applying ' + LEVELS[level].name
        status.textContent = 'Updating graphics settings'
        await this.game.prepareManualQuality(apply, this.qualityCheckSignal ?? this.abort.signal,
          phase => { status.textContent = phase })
        if (!this.abort.signal.aborted) await this.ground?.settleHalls?.()
      }
    } finally {
      const change = this.changingWorld
      if (change) {
        this.changingWorld = undefined
        change.ground.staged = false
        this.game.holdDraws = false
        this.dropping = false
        if (!this.abort.signal.aborted) this.game.input.suspended = change.suspended
        change.releaseAudio()
      }
      veil.remove()
      this.qualityVeil = null
      this.syncThrottleBlock()
      if (change?.arriving && !this.abort.signal.aborted) this.onWorldArrival?.()
    }
  }

  private performancePanel!: PerformancePanel
  /** The one owner of the bottom-centre strip (bottom-stack.css). */
  private readonly cockpitZoom = new CockpitZoomHud()
  readonly bottomStack = document.createElement('div')
  /** The room line in the bottom stack (a full room, a parallel universe): see showRoomNotice. */
  private roomNotice?: HTMLElement
  private roomNoticeTimer?: ReturnType<typeof setTimeout>
  /** Waiting for a sign that the player is there to read the notice (showRoomNotice, untilSeen). */
  private roomNoticeSeen?: AbortController
  /**
   * One calm line about where the player is, with round pills, in the bottom stack (bottom-stack.css,
   * order 0: the top of the column, so nothing already there moves). It fades in, stays 20 seconds
   * and goes; the Players card keeps the same actions (setUniverse). With `untilSeen` the 20 seconds
   * start at the player's next move, press or key, so someone away from the screen still reads it (#988).
   */
  showRoomNotice(text: string, actions: NoticeAction[], untilSeen = false): void {
    const notice = this.roomNotice ??= document.createElement('aside')
    notice.className = 'room-notice'
    notice.setAttribute('role', 'status')
    notice.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }))
    if (actions.length) {
      const row = document.createElement('div'); row.className = 'room-notice-actions'
      for (const action of actions) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'panel-action'
        b.innerHTML = noticeIcon(action.icon)
        b.append(action.label)
        b.addEventListener('click', () => action.run())
        row.append(b)
      }
      notice.append(row)
    }
    if (notice.parentElement !== this.bottomStack) this.bottomStack.append(notice)
    notice.hidden = false
    // The lobby's player count steps aside while the notice stands over it (room-notice.css).
    this.element.classList.add('has-room-notice')
    clearTimeout(this.roomNoticeTimer); this.roomNoticeSeen?.abort()
    const expire = () => { this.roomNoticeTimer = setTimeout(() => { notice.hidden = true; this.element.classList.remove('has-room-notice') }, 20000) }
    if (!untilSeen) { expire(); return }
    const seen = this.roomNoticeSeen = new AbortController()
    for (const type of ['pointermove', 'pointerdown', 'keydown']) {
      window.addEventListener(type, () => { seen.abort(); expire() }, { capture: true, passive: true, signal: seen.signal })
    }
  }
  /**
   * The Players card's room block. In the public room: Enter a parallel universe and
   * what that is. In a parallel universe: that it is one, Copy link and Return to the main world.
   */
  setUniverse(state: { kind: 'public'; enter(): void } | { kind: 'parallel'; copy(): void; back(): void } | null): void {
    const block = this.inspector.element.querySelector<HTMLElement>('.rail-universe')
    if (!block) return
    block.hidden = !state
    if (!state) { block.replaceChildren(); return }
    const note = Object.assign(document.createElement('p'), { className: 'rail-universe-note' })
    const row = document.createElement('div'); row.className = 'card-actions rail-actions'
    const button = (label: string, run: () => void) => { const b = Object.assign(document.createElement('button'), { type: 'button', className: 'panel-action', textContent: label }); b.addEventListener('click', run); row.append(b) }
    if (state.kind === 'public') {
      button('Enter a parallel universe', state.enter)
      note.textContent = 'Your own copy of this planet. Only people with your link can join.'
      block.replaceChildren(row, note)
    } else {
      note.textContent = "You're in a parallel universe of this planet. Only people with your link can join."
      button('Copy link', state.copy)
      button('Return to the main world', state.back)
      block.replaceChildren(note, row)
    }
  }
  /** Copy this room's invite link, as the invite view's Copy does. */
  copyRoomLink(): void { void this.copyInvite() }
  configurePerformance(source: PerformanceSource): void { this.performanceSource = source; this.performancePanel.configure(source) }
  private performanceSource?: PerformanceSource
  private reportSheet!: ReportSheet
  /** True from the click or key press that enters a world until play begins or the entry is abandoned. */
  private enteringByGesture = false
  /**
   * Entering a world is the start of driving. The cursor is asked for here, inside the click
   * or key press itself, and held through the descent. Play begins seconds later, under the
   * descent, and by then a browser may no longer count the gesture: asking at that point made
   * the result depend on how long the descent took. An automatic start (?autoplay=1, the
   * reload after a vehicle switch) has no gesture and is not asked for, so it always arrives
   * with the cursor free and the panels open, in every browser.
   */
  private requestEntryCursor(): void {
    if (this.started || !this.capturesCursor) return
    const gesture = (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true
    if (!gesture) return
    this.enteringByGesture = true
    void this.captureCursor(true)
  }
  private radialWarmupTimer?: ReturnType<typeof setTimeout>
  private scheduleRadialDissolveWarmup(): void {
    clearTimeout(this.radialWarmupTimer)
    this.radialWarmupTimer = setTimeout(() => {
      this.radialWarmupTimer = undefined
      if (!this.abort?.signal?.aborted) prepareHudDissolve(this.element, 'radial')
    }, 2000)
  }
  private exitAsking = false
  /** The one writer of the leave dialog's visibility; `is-exit-asking` mirrors it for pause-screen.css. */
  private setExitAsking(asking: boolean): void {
    if (asking) this.skyTooltip?.hide()
    this.exitAsking = asking
    if (asking) this.syncWorldBiome()
    this.element.querySelector<HTMLElement>('.exit-confirm')!.hidden = !asking
    syncExitAsking(this.element)
  }
  /** Show "Leave this world?". Stay has the focus, so Enter, Escape and a click outside all stay. */
  private askExit(): void {
    // From the pause screen too: the question then stands above the veil (pause-screen.css).
    if (!this.started || this.menuVisible || this.exitAsking || this.aboutOpen) return
    const dialog = this.element.querySelector<HTMLElement>('.exit-confirm')!
    const card = dialog.querySelector<HTMLElement>('.exit-confirm-card')
    // Finish an interrupted Stay before showing and focusing the same card again.
    cancelModalDissolve(card, 'exit-confirm')
    this.setExitAsking(true)
    this.game.input.suspended = true; this.game.input.mouseFire = false
    dialog.querySelector<HTMLButtonElement>('.exit-stay')!.focus({ preventScroll: true })
    appearModal(card, { backdrop: dialog, shell: this.element, key: 'exit-confirm' })
  }
  private answerExit(leave: boolean): void {
    if (!this.exitAsking) return
    const dialog = this.element?.querySelector?.<HTMLElement>('.exit-confirm')
    const card = dialog?.querySelector?.<HTMLElement>('.exit-confirm-card')
    // Ascent drops is-playing immediately. Keep the card inside its themed wrapper until
    // the last frame, but release input and prevent a second answer synchronously.
    this.exitAsking = false
    if (dialog) dialog.inert = true
    dissolveModalOut(card, {
      shell: this.element, key: 'exit-confirm',
      hideInPlace: () => {
        this.setExitAsking(false)
        if (dialog) dialog.inert = false
      },
    })
    this.game.input.suspended = this.userPaused || this.menuVisible || this.inviteOpen
    // Leaving from the pause screen ends the pause first, without taking the cursor: the
    // ascent needs the world running, and the lobby must not open under the veil.
    if (leave && this.userPaused) { if (this.pauseControl) this.pauseControl.resume('user'); else this.applyPause(false, null) }
    if (leave) {
      this.leaveForLobby()
      clearMushroomTrips()
      this.onLeaveWorld?.()
      this.retiredRoom = undefined
      const net = this.sessionNet()
      const room = net?.actualRoomName ?? net?.room
      if (room && this.isPublicSession && !createdPublicRoom(room)) {
        const now = Date.now()
        const recipe = publicRecipeOf(room)
        const slot = publicRoomSlot(room) ?? 1
        const pair = { seed: worldSeed.value, nameSeed: worldNameSeed.value }
        const today = recipe ? dailyPublicPlanetFor(recipe, now, slot) : null
        const yesterday = recipe ? dailyPublicPlanetFor(recipe, now - UTC_DAY_MS, slot) : null
        const staleYesterday = Boolean(today && yesterday && pair.seed === yesterday.seed && pair.nameSeed === yesterday.nameSeed
          && (pair.seed !== today.seed || pair.nameSeed !== today.nameSeed))
        const until = staleYesterday ? 0 : Math.min(now + PUBLIC_EMPTY_MS, nextUtcMidnightMs(now))
        clearTimeout(this.previewExpiry)
        if (until > now) {
          this.previews.show(room, pair, until)
          this.previewExpiry = setTimeout(() => {
            this.paintPublicPreviews()
            this.biomeBanner?.nameMeet()
          }, Math.max(1, until - now))
        } else {
          this.paintPublicPreviews()
          this.biomeBanner?.nameMeet()
        }
      }
      net?.leaveWorld()
      void this.ascent()
    }
    else this.element.querySelector<HTMLButtonElement>(this.userPaused ? '.pause-exit' : '.exit-world')?.focus({ preventScroll: true })
  }
  /** NetClient keeps the last room for Return to Game. The lobby makes a new choice. */
  private leaveForLobby(): void {
    this.leftWorld = true
    this.roomInput.value = ''
    this.invited = false
    this.linkCard = undefined
    this.linkGuest = undefined
    this.lobbyAddress?.leaveWorld()
  }
  /**
   * Vehicle colours are chosen in play, beside the vehicle selector (the lobby offers only
   * planets). The vehicle repaints on every movement of the picker; the choice is saved and
   * announced to the room once the picker has been still for a moment, not on every step.
   * Set by initGameShell: `commit` is true for that settled call.
   */
  onTint?: (body: string, accent: string, commit: boolean, trim?: string) => void
  /** The colours showing now, easing towards the chosen ones (src/vehicles/tints.ts). */
  private readonly tintTransition = new TintTransition((({ body, accent }) => ({ body, accent }))(tintFor(this.choice)))
  private tintTimer?: ReturnType<typeof setTimeout>
  private vehicleSwitcherTintSync: (() => void) | null = null
  private setTint(key: TintKey, value: string): void {
    if (!/^#[0-9a-f]{6}$/i.test(value)) return
    if (key === 'skin') {
      this.resumedSkin = undefined
      this.choice.skinColor = value.toLowerCase()
    } else {
      const next = { ...this.chosenTint, [key]: value.toLowerCase() }
      this.resumedTint = null
      setTintFor(this.choice, next, this.tintKind)
      this.tintTransition.jump({ body: next.body, accent: next.accent })
    }
    // A skin change during Randomize preserves the paint animation.
    const now = this.tintTransition.current
    this.onTint?.(now.body, now.accent, false, this.trimColor)
    this.vehicleSwitcherTintSync?.()
    clearTimeout(this.tintTimer)
    this.tintTimer = setTimeout(() => { saveVehicleChoice(this.choice); this.onTint?.(this.bodyColor, this.accentColor, true, this.trimColor) }, 200)
  }
  /**
   * A new pleasing pair (src/vehicles/tints.ts). The vehicle, swatches and header dots ease to
   * it over about a second; a press mid-change turns from the colours showing now. The room
   * is told the target once, at once, and every client eases to it on its own.
   */
  private randomizeTint(): void {
    const pair = randomTintPair(crypto.getRandomValues(new Uint32Array(1))[0])
    // Randomize picks a pair; the trim the player chose stays.
    const trim = this.trimColor
    this.resumedTint = null
    setTintFor(this.choice, { body: pair.body, accent: pair.accent, trim }, this.tintKind)
    this.tintTransition.set({ body: pair.body, accent: pair.accent })
    this.vehicleSwitcherTintSync?.()
    clearTimeout(this.tintTimer)
    saveVehicleChoice(this.choice)
    this.onTint?.(pair.body, pair.accent, true, this.trimColor)
    this.audio.cue('click')
  }
  /**
   * Apply a saved or signature `(body, accent, trim)` set immediately across vehicle, room profile,
   * and storage. A saved palette from before the trim (issue 529) carries none: gloss black.
   */
  private applyTintPair(body: string, accent: string, signatureKind?: string, trim?: string): void {
    if (!/^#[0-9a-f]{6}$/i.test(body) || !/^#[0-9a-f]{6}$/i.test(accent)) return
    const t = trim && /^#[0-9a-f]{6}$/i.test(trim) ? trim.toLowerCase() : DEFAULT_TRIM
    this.resumedTint = null
    const next = signatureKind && signatureKind === this.tintKind
      ? resetTintFor(this.choice, this.tintKind)
      : { body: body.toLowerCase(), accent: accent.toLowerCase(), trim: t }
    if (signatureKind !== this.tintKind) setTintFor(this.choice, next, this.tintKind)
    this.tintTransition.jump({ body: next.body, accent: next.accent })
    clearTimeout(this.tintTimer)
    saveVehicleChoice(this.choice)
    // Paint the live 3D vehicle immediately before announcing the settled profile to the room (#502).
    this.onTint?.(next.body, next.accent, false, next.trim)
    this.onTint?.(next.body, next.accent, true, next.trim)
    this.vehicleSwitcherTintSync?.()
    if (this.colorPalette?.isOpen) this.colorPalette.syncLiveColors()
    this.audio.cue('click')
  }
  private openColorPalette(): void {
    if (this.colorPalette?.isOpen) return
    this.colorPaletteWasLocked = document.pointerLockElement === this.game.canvas
    this.releaseCursor()
    this.colorPalette ??= new ColorPaletteModal({
      host: this.element,
      getColors: () => this.currentColors(),
      onColor: (key, value) => this.setTint(key, value),
      onApplyPair: (body, accent, signatureKind, trim) => this.applyTintPair(body, accent, signatureKind, trim),
      onRandomize: () => this.randomizeTint(),
      onVisibilityChange: open => {
        this.syncThrottleBlock()
        if (!open && this.colorPaletteWasLocked && !this.vehicleSwitcher && this.playing && !this.menuVisible && !this.userPaused) {
          this.colorPaletteWasLocked = false
          void this.captureCursor()
        }
      },
    })
    this.colorPalette.open()
  }
  /** Instant Daydream trigger from the Pause screen (wired to bots.daydream.engageNow in main.ts). */
  onStartDaydream?: () => boolean | void
  /** Keeps scenic driving view open across async pointerLock or unlocked-drag Daydream entered from Pause. */
  private daydreamScenicUnlocked = false
  private daydreamLockGraceUntil = 0
  /** Touch only: the panels are showing rather than the driving view. Never stored. */
  private touchPanels = false
  /**
   * The driving view: the cursor is captured, or a desktop player chose the Driving or Hidden
   * interface (hud.mode). The one decision behind the panels and the focus display, so the
   * chosen view is exactly the captured one. Never under a finger, even if a mouse left the
   * cursor captured: this view hides the Controls button and the tools (#972).
   */
  private get drivingView(): boolean {
    return this.capturesCursor
      && (document.pointerLockElement === this.game.canvas || interfaceMode.value >= 1 || this.daydreamScenicUnlocked || performance.now() < this.daydreamLockGraceUntil)
  }
  private readonly interfaceVeil = new InterfaceVeil()
  /**
   * Panels are wanted exactly when not in the driving view (or, on touch, when the menu state is on).
   * The touch layout keeps to its menu state under keys and a mouse too: its browser may refuse the
   * cursor, and the panels would then stand over the game for good (#972).
   */
  private get panelsWanted(): boolean {
    if (!this.started || this.menuVisible || this._livePhotoOpen || this.portalInPlay) return false
    if (!this.capturesCursor || this.touch.layout) return this.touchPanels && !this.drivingView
    // While the cursor is being asked for, closed panels wait for the answer instead of flashing open.
    return !this.drivingView && (this.inspector.open || this.touchPanels || !this.cursorPending)
  }
  private lastFocusLocked = false
  private syncPanels(): boolean {
    const wanted = this.panelsWanted
    // A finger that takes over from the mouse finds the panels as the mouse left them (#972).
    if (this.capturesCursor && !this.touch.layout) this.touchPanels = wanted
    if (this.inspector.open !== wanted) {
      this.inspector.hideTooltip(); this.inspector.open = wanted
      if (!wanted) this.playerPanel?.close(false)
      // Phones fade Show panels out as the panels grow from it (phone-panels.css).
      this.element.classList.toggle('is-panels', wanted)
      this.element.querySelector('.inspector-toggle')!.setAttribute('aria-pressed', String(wanted))
    }
    const locked = this.started && !this.menuVisible && !this.game.input.suspended && this.drivingView
    // Keep hidden in-play inspector and HUD controls synchronously inert while paused so Tab from
    // .pause-veil lands directly on .pause-actions instead of invisible fading controls.
    this.inspector.element.inert = this.userPaused || !this.inspector.open
    this.gearSelector.element.inert = this.userPaused
    for (const sel of ['.hud-navigation', '.hud-accessories', '.hud-chat'] as const) {
      const el = this.element.querySelector<HTMLElement>(sel)
      if (el) el.inert = this.userPaused || locked
    }
    this.interfaceVeil.update(this.started && !this.menuVisible && !this.game.input.suspended)
    if (this.lastFocusLocked !== locked) {
      this.lastFocusLocked = locked
      this.element.classList.toggle('is-focus', locked)
      // A gear picked with the cursor leaves focus on the drum, where the arrow keys step
      // through gear. Once driving, they must drive.
      const focused = document.activeElement
      if (locked && focused instanceof HTMLElement && this.gearSelector.element.contains(focused)) focused.blur()
    }
    return locked
  }
  /** Add a card to the end of the sidebar's stack (Players, Chat). */
  addCard(id: string, title: string, body: HTMLElement, summary: () => string, options?: ExtraCardOptions): HTMLElement { return this.inspector.addCard(id, title, body, summary, options) }
  /** Take an added card out of the stack. */
  removeCard(id: string): void { this.inspector.removeCard(id) }
  /** Refit an open card after an internal view or tab switch. */
  refitCard(id: string): void { this.inspector.refitCard(id) }
  /**
   * Show the panels with this card open (Y and the left column's Chat row). Freeing the cursor
   * returns the interface to Full; the mode the player had comes back with returnToDriving.
   */
  showCard(id: string, query?: string): void {
    if (!this.playing) return
    if (!this.inspector.open) this.modeBeforeCard = Math.round(interfaceMode.value)
    // Full now, not when the cursor is let go: the card's field must be focusable at once.
    if (Math.round(interfaceMode.value) !== 0) setInterfaceMode(0)
    this.showPanels()
    if (query !== undefined) this.inspector.filterSettings(query)
    this.inspector.revealCard(id)
  }
  /** Whether a card is open and the panels are showing it. */
  cardShown(id: string): boolean { return this.inspector.open && this.inspector.isCardOpen(id) }
  /**
   * True while the open world takes presses for something other than driving (build mode, #542): a drive key then
   * leaves the cursor free, and a tap beside the panels is the world's and does not close them.
   */
  worldInUse: () => boolean = () => false
  private modeBeforeCard: number | null = null
  /** True while the sidebar is showing. */
  get panelsOpen(): boolean { return this.inspector.open }
  /** Hide the panels and go back to driving: on a desktop, capture the cursor. */
  returnToDriving(): void {
    this.drive()
    if (this.modeBeforeCard !== null) { setInterfaceMode(this.modeBeforeCard); this.modeBeforeCard = null }
  }
  /** Show the panels: on a desktop that is letting the cursor go. */
  private showPanels(): void { this.daydreamScenicUnlocked = false; this.daydreamLockGraceUntil = 0; this.touchPanels = true; this.releaseCursor(); this.syncPanels() }
  /** Return to driving: on a desktop that is capturing the cursor, which needs a gesture. */
  private drive(): void { this.touchPanels = false; if (this.capturesCursor) void this.captureCursor(); this.syncPanels() }

  // Pause. One state shared with the page lifecycle (src/core/pause.ts, the integrator's):
  // 'user' is a second Escape or the Pause button, 'hidden' is a background tab. Audio fades
  // and stops for both; the message shows for the player's own pause only. The game loop is
  // stopped while paused, so nothing here relies on frames.
  private pauseControl?: PauseControl
  private pauseUnsubscribe?: () => void
  private readonly pauseGestures!: PauseGestureTracker
  private readonly pauseOrbit!: PauseOrbitController
  private userPaused = false
  private pauseFade?: Animation
  /** True while Welcome, opened in play, is what paused the player (openAbout). */
  private aboutPaused = false
  setPauseControl(control: PauseControl): void {
    this.pauseUnsubscribe?.(); this.pauseControl = control
    this.pauseUnsubscribe = control.subscribe((paused, reason) => this.applyPause(paused, reason))
    if (control.paused) this.applyPause(true, control.reason)
  }
  setVisualResuming(active: boolean): void {
    this.element.querySelector<HTMLElement>('.resume-status')!.textContent = active && this.playing ? 'Resuming' : ''
  }
  /** True when active gameplay can be frozen via 4+ finger tap or quick middle-click (#481). */
  private canPauseByGesture(): boolean {
    return this.started
      && !this.menuVisible
      && !this.userPaused
      && !this.game?.input?.typing
      && !this.transitioning
      && !this.dropping
      && !this.inviteOpen
      && !this.aboutOpen
      && !this.exitAsking
      && !this.qualityVeil
      && !this.reportSheet?.isOpen
      && !this.vehicleSwitcher?.open
      && !this.colorPalette?.isOpen
      && !this.playerPanel?.dialog.open
      && !document.querySelector('dialog[open], .exit-confirm:not([hidden])')
  }
  private requestPause(): void {
    if (!this.started || this.menuVisible || this.inviteOpen || this.aboutOpen) return
    this.daydreamScenicUnlocked = false; this.daydreamLockGraceUntil = 0
    this.touch.cancelActive()
    this.releaseCursor()
    if (this.pauseControl) this.pauseControl.pause('user'); else this.applyPause(true, 'user')
  }
  private requestResume(): void {
    if (!this.userPaused || this.shooting || this.aboutOpen || this.reportSheet?.isOpen) return
    if (this.pauseControl) this.pauseControl.resume('user'); else this.applyPause(false, null)
    // The click, tap or key that resumes is a gesture: go straight back to driving.
    this.drive()
  }
  /** Dismiss Pause and drop straight into scenic Daydream (works even when idle Daydream is off). */
  startDaydreamFromPause(): void {
    if (!this.userPaused || this.shooting || this.aboutOpen || this.reportSheet?.isOpen) return
    this.daydreamLockGraceUntil = performance.now() + 1000
    this.daydreamScenicUnlocked = true
    this.touchPanels = false
    if (this.pauseControl) this.pauseControl.resume('user'); else this.applyPause(false, null)
    if (typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const started = this.onStartDaydream?.()
    if (started === false) { this.daydreamScenicUnlocked = false; this.daydreamLockGraceUntil = 0 }
    if (this.capturesCursor) void this.captureCursor()
    this.syncPanels()
  }
  private applyPause(paused: boolean, reason: 'user' | 'hidden' | null): void {
    if (paused && reason === 'user' && this._livePhotoOpen) this.exitLivePhoto(false)
    if (paused) { this.skyTooltip?.hide(); this.touch?.cancelActive?.() }
    if (paused) this.audio.pause(0.5); else this.audio.resume(0.3)
    const user = paused && reason === 'user'
    const changed = user !== this.userPaused
    this.userPaused = user
    this.syncSessionRoster(true)
    if (!changed) return
    const veil = this.element.querySelector<HTMLButtonElement>('.pause-veil')!
    this.pauseFade?.cancel()
    this.pauseFade = undefined
    const opacity = !paused && !this.element.matches('.is-whisper, .is-exit-asking') && !matchMedia('(prefers-reduced-motion: reduce)').matches
      ? Number(getComputedStyle(veil).opacity) : 0
    veil.classList.toggle('is-fading', opacity > 0)
    veil.inert = !user
    veil.hidden = !user && opacity === 0
    if (opacity > 0) {
      const fade = this.pauseFade = veil.animate([{ opacity }, { opacity: 0 }], { duration: 140, easing: 'ease-out' })
      fade.onfinish = () => {
        if (this.pauseFade !== fade) return
        veil.hidden = true
        this.pauseFade = undefined
      }
    }
    this.element.classList.toggle('is-paused', user)
    if (user) this.element.classList.remove('is-daydream')
    // Release Daydream synchronously before the paused loop halts Daydream.update(),
    // so Resume never returns to half-Daydream with HUD overlapping the Daydream pill.
    if (user && typeof window !== 'undefined') window.dispatchEvent(new Event('mira:driveActivity'))
    // The sidebar's Pause shows play while paused, and resumes.
    const pause = this.element.querySelector<HTMLButtonElement>('.rail-pause')
    if (pause) { const word = user ? 'Resume' : 'Pause'; pause.setAttribute('aria-label', word); pause.dataset.tip = word; pause.querySelector('path')!.setAttribute('d', user ? PLAY_ICON : PAUSE_ICON) }
    this.element.querySelector<HTMLElement>('.pause-actions')!.hidden = !user
    if (!user) {
      this.stopPausedPhotoPump?.()
      this.pauseOrbit?.reset?.()
      this.reportSheet?.close()
      this.shotReady = null
      const hint = this.element.querySelector<HTMLElement>('.pause-shot-hint')
      if (hint) hint.hidden = true
      if (this._livePhotoOpen) this.setLivePhotoStatus(this.livePhotoDefaultHint())
    }
    this.whisper(user)
    this.game.input.suspended = user || this.menuVisible || this.inviteOpen || this.exitAsking || this.aboutOpen || this._livePhotoOpen || Boolean(this.portalInPlay)
    if (user) {
      this.game.input.mouseFire = false
      veil.querySelector('.pause-how')!.textContent = this.touch.inUse ? 'Tap to resume' : 'Click to resume'
      veil.querySelector('small')!.hidden = this.playerCount < 2
      if (!this.aboutOpen) veil.focus({ preventScroll: true })
    }
    this.syncPanels()
  }
  /**
   * The pause screen goes quiet: PAUSED and how to resume show for a moment, then fade to
   * nothing until the pointer moves, a key goes down or the screen is touched, so the view is
   * clean to look at. The pause actions stay visible.
   */
  private whisper(on: boolean): void {
    this.whisperWatch?.abort(); this.whisperWatch = undefined; clearTimeout(this.whisperTimer)
    this.element.classList.remove('is-whisper')
    if (!on) return
    const watch = this.whisperWatch = new AbortController()
    const wake = () => {
      clearTimeout(this.whisperTimer)
      this.element.classList.remove('is-whisper')
      this.whisperTimer = setTimeout(() => this.element.classList.add('is-whisper'), PAUSE_WHISPER_MS)
    }
    for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const) window.addEventListener(type, wake, { signal: watch.signal, passive: true, capture: true })
    wake()
  }
  private _livePhotoOpen = false
  private livePhotoInput!: LivePhotoInputController
  private livePhotoSession?: AbortController
  private livePhotoStatusTimer?: ReturnType<typeof setTimeout>
  private pausedPhotoRaf: number | null = null
  private pausedPhotoLastMs = 0
  private pausedPhotoMoving = false
  private pausedPhotoRedrawPending = false
  /** True while the optional Photo Camera mode (#597, #1694) is active. */
  get livePhotoOpen(): boolean { return this._livePhotoOpen }

  private livePhotoDefaultHint(): string {
    const controls = this.touch.inUse
      ? 'Drag to look · Pinch to zoom · Two-finger drag to pan'
      : 'Drag to look · WASD / Arrows move · E / Q up & down · Scroll zoom · H hide UI · C capture · Esc exit'
    return this.userPaused ? `Paused · ${controls}` : controls
  }

  private schedulePausedPhotoFrame(): void {
    if (this.pausedPhotoRaf !== null || typeof requestAnimationFrame !== 'function') return
    this.pausedPhotoRaf = requestAnimationFrame((now) => {
      this.pausedPhotoRaf = null
      if (!this._livePhotoOpen || !this.userPaused) {
        this.pausedPhotoMoving = false
        this.pausedPhotoRedrawPending = false
        this.pausedPhotoLastMs = 0
        return
      }
      const stepMs = this.pausedPhotoLastMs > 0 ? Math.max(0, Math.min(50, now - this.pausedPhotoLastMs)) : 16
      this.pausedPhotoLastMs = now
      let dirty = this.pausedPhotoRedrawPending
      this.pausedPhotoRedrawPending = false
      if (this.pausedPhotoMoving && this.cinematic?.stepLivePhotoPaused?.(stepMs * 0.001)) dirty = true
      if (dirty) this.game?.redrawPaused?.()
      if (this.pausedPhotoMoving || this.pausedPhotoRedrawPending) this.schedulePausedPhotoFrame()
      else this.pausedPhotoLastMs = 0
    })
  }

  private requestPausedPhotoRedraw(): void {
    if (!this._livePhotoOpen || !this.userPaused) return
    this.pausedPhotoRedrawPending = true
    this.schedulePausedPhotoFrame()
  }

  private syncPausedPhotoPump(axes: LivePhotoAxes): void {
    const moving = Boolean(axes.forward || axes.right || axes.up)
    this.pausedPhotoMoving = moving
    if (moving && this._livePhotoOpen && this.userPaused) this.schedulePausedPhotoFrame()
  }

  private stopPausedPhotoPump(): void {
    this.pausedPhotoMoving = false
    this.pausedPhotoRedrawPending = false
    this.pausedPhotoLastMs = 0
    if (this.pausedPhotoRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.pausedPhotoRaf)
    }
    this.pausedPhotoRaf = null
  }

  private setLivePhotoStatus(text: string, temporary = false): void {
    const el = this.element.querySelector<HTMLElement>('.live-photo-status')
    if (!el) return
    clearTimeout(this.livePhotoStatusTimer)
    el.textContent = text
    if (temporary) {
      this.livePhotoStatusTimer = setTimeout(() => {
        if (this._livePhotoOpen) el.textContent = this.livePhotoDefaultHint()
      }, 2200)
    }
  }

  /**
   * Enter Photo Camera (#597, #1694): detaches camera from vehicle orbit center, suspends
   * driving input without moving the vehicle, and binds per-session mouse/touch/keyboard photo
   * controls. When entered while paused, keeps the game and every animal, NPC, bot, and world
   * clock strictly frozen while framing; when entered from live play, leaves the world live.
   */
  enterLivePhoto(): boolean {
    if (this._livePhotoOpen || !this.started || this.menuVisible || this.transitioning || this.aboutOpen || this.inviteOpen || this.exitAsking || this.reportSheet?.isOpen) return false
    if (!this.cinematic?.enterLivePhoto?.()) return false
    this._livePhotoOpen = true
    if (this.userPaused) {
      this.pauseOrbit?.reset?.()
      this.whisper?.(false)
      const veil = this.element.querySelector<HTMLButtonElement>('.pause-veil')
      if (veil) veil.inert = true
    }
    this.releaseCursor()
    this.game.input.releaseHeld()
    this.game.input.suspended = true
    this.game.input.mouseFire = false
    this.game.input.poll()
    this.touch.cancelActive()
    this.touch.enabled = false
    this.livePhotoInput.reset()
    this.livePhotoSession?.abort()
    const session = this.livePhotoSession = new AbortController()
    attachLivePhotoInput(this.game.canvas, this.livePhotoInput, session.signal)
    window.addEventListener('keyup', (event: KeyboardEvent) => {
      if (this._livePhotoOpen) this.livePhotoInput.onKeyUp(event.code)
    }, { capture: true, signal: session.signal })
    this.element.classList.add('is-live-photo')
    this.element.classList.remove('is-photo-hud-hidden', 'is-daydream')
    this.element.querySelector<HTMLElement>('.live-photo-bar')!.hidden = false
    this.element.querySelector<HTMLElement>('.live-photo-restore')!.hidden = true
    this.setLivePhotoStatus(this.livePhotoDefaultHint())
    if (typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    this.syncPanels()
    if (this.userPaused) this.game?.redrawPaused?.()
    return true
  }

  /** Hide or show the Live Photo Camera dock so the player can compose an uncluttered frame (#597). */
  setLivePhotoHudHidden(hidden: boolean): void {
    if (!this._livePhotoOpen) return
    this.livePhotoInput.setHudHidden(hidden)
    this.element.classList.toggle('is-photo-hud-hidden', hidden)
    this.element.querySelector<HTMLElement>('.live-photo-restore')!.hidden = !hidden
  }

  /** Exit Photo Camera cleanly, restoring prior camera mode (or staying paused when entered from Pause) without moving the vehicle (#597, #1694). */
  exitLivePhoto(restoreControls = true): void {
    if (!this._livePhotoOpen) return
    this._livePhotoOpen = false
    this.stopPausedPhotoPump?.()
    this.livePhotoShotReady = null
    clearTimeout(this.livePhotoStatusTimer)
    this.livePhotoSession?.abort()
    this.livePhotoSession = undefined
    this.livePhotoInput.reset()
    this.cinematic?.exitLivePhoto?.(0.35)
    this.element.classList.remove('is-live-photo', 'is-photo-hud-hidden')
    this.element.querySelector<HTMLElement>('.live-photo-bar')!.hidden = true
    this.element.querySelector<HTMLElement>('.live-photo-restore')!.hidden = true
    if (this.userPaused) {
      const veil = this.element.querySelector<HTMLButtonElement>('.pause-veil')
      if (veil) {
        veil.inert = false
        if (restoreControls && !this.aboutOpen) veil.focus?.({ preventScroll: true })
      }
      if (restoreControls) this.whisper?.(true)
      this.syncPanels()
      if (restoreControls) this.game?.redrawPaused?.()
      return
    }
    if (restoreControls && this.started && !this.menuVisible && !this.userPaused && !this.inviteOpen && !this.exitAsking && !this.aboutOpen) {
      this.game.input.suspended = false
      this.touch.enabled = true
      this.syncPanels()
    }
  }

  private livePhotoShotReadyKind: ShotKind = 'shot'
  private livePhotoShotReady: { file: File; copied: boolean } | null = null

  /** Capture a live still or paused-accumulation Ultrashot through Mira's existing screenshot pipeline (#597, #560, #796). */
  private async takeLivePhotoShot(ultra = false): Promise<void> {
    if (!this._livePhotoOpen || this.shooting) return
    this.shooting = true
    const kind: ShotKind = ultra ? 'ultrashot' : 'shot'
    const controls = this.element.querySelectorAll<HTMLButtonElement>('.live-photo-bar button, .live-photo-restore button')
    for (const c of controls) c.disabled = true
    let pausedForUltra = false
    try {
      // A picture already made, waiting for the fresh tap Safari asked for: share it now inside this gesture.
      const ready = this.livePhotoShotReadyKind === kind ? this.livePhotoShotReady : null
      this.livePhotoShotReady = null
      // Start clipboard delivery synchronously inside the user gesture before yielding for Ultrashot preparation.
      const result = ready
        ? { outcome: await shareShot(ready.file), file: ready.file, copied: ready.copied }
        : await deliverShotFromGesture((async () => {
            if (ultra) {
              this.setLivePhotoStatus('Preparing Ultrashot…')
              await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
              if (!this._livePhotoOpen) return null
              if (!this.game.isPaused) { this.game.pause(); pausedForUltra = true }
            }
            return this.captureShot(ultra)
          })(), shotFileName(this.placeName(), currentPlanet().label, new Date()), this.touch.available)
      if (!this._livePhotoOpen) return
      if (!result) {
        this.setLivePhotoStatus('The view could not be captured', true)
        return
      }
      const waiting = result.outcome === 'blocked' && Boolean(result.file)
      if (waiting && result.file) {
        this.livePhotoShotReadyKind = kind
        this.livePhotoShotReady = { file: result.file, copied: result.copied }
      }
      this.setLivePhotoStatus(shotDeliveryMessage(result.outcome, result.copied), !waiting)
    } catch {
      if (this._livePhotoOpen) this.setLivePhotoStatus('The view could not be captured', true)
    } finally {
      if (pausedForUltra && this.game.isPaused && !this.userPaused && !document.hidden) this.game.resume(true)
      for (const c of controls) c.disabled = false
      this.shooting = false
    }
  }

  private whisperWatch?: AbortController
  private whisperTimer?: ReturnType<typeof setTimeout>
  private shooting = false
  private rescueCount = 0
  /**
   * Save what the player is looking at (src/ui/screenshot.ts). Only on the pause screen: the
   * loop is stopped there, so the extra frame and the encode cost nothing in play. The picture
   * is the canvas alone, with the paused camera, so no interface and no pause shade are in it.
   * The Screenshot button says how it went, quietly, in place.
   */
  private async takeShot(kind: ShotKind = "shot"): Promise<void> {
    if (!this.userPaused || this.shooting) return
    this.shooting = true
    clearTimeout(this.shotTimer)
    const icons = { shot: SHOT_ICON, ultrashot: ULTRASHOT_ICON, bugshot: BUGSHOT_ICON }
    const buttons = this.element.querySelectorAll<HTMLButtonElement>('.pause-actions [data-shot]')
    for (const control of buttons) {
      control.disabled = true
      if (control.classList.contains('is-saved')) {
        control.classList.remove('is-saved')
        control.querySelector('path')!.setAttribute('d', icons[control.dataset.shot as ShotKind])
      }
    }
    const button = this.element.querySelector<HTMLButtonElement>('.pause-' + kind)!, hint = this.element.querySelector<HTMLElement>('.pause-shot-hint')!
    const say = (text: string, done: boolean) => {
      hint.textContent = text; hint.hidden = !text
      button.classList.toggle('is-saved', done); button.querySelector('path')!.setAttribute('d', done ? SAVED_ICON : icons[kind])
    }
    let waiting = false
    try {
      // A picture already made, waiting for the tap Safari asked for: share it now, in this tap.
      const ready = this.shotReadyKind === kind ? this.shotReady : null; this.shotReady = null
      const result = ready
        ? { outcome: await shareShot(ready.file), file: ready.file, copied: ready.copied }
        : await deliverShotFromGesture((async () => {
        // The device's full resolution, whatever Auto resolution chose for play (Game.snapshot).
        if (kind === "ultrashot") {
          say('Preparing Ultrashot…', false)
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
          if (!this.userPaused) return null
        }
        return kind === "bugshot" ? this.captureBugshot() : this.captureShot(kind === "ultrashot")
      })(), shotFileName(kind === "bugshot" ? "bugshot-" + (build ?? "dev") : this.placeName(), currentPlanet().label, new Date()), this.touch.available)
      if (!result) { say('The view could not be captured', false); return }
      if (result.outcome === 'blocked' && result.file) {
        this.shotReadyKind = kind
        this.shotReady = { file: result.file, copied: result.copied }
        waiting = true
      }
      say(shotDeliveryMessage(result.outcome, result.copied), result.outcome === 'saved')
    } catch { say('The view could not be captured', false) } finally {
      for (const control of buttons) control.disabled = false
      this.shooting = false
      clearTimeout(this.shotTimer)
      if (!waiting) this.shotTimer = setTimeout(() => say('', false), 2200)
    }
  }
  private deliverBugshot(): void {
    if (this.shooting) return
    this.shooting = true
    const ready = this.shotReadyKind === 'bugshot' ? this.shotReady : null
    if (ready) this.shotReady = null
    const delivery = ready
      ? shareShot(ready.file).then(outcome => ({ outcome, copied: ready.copied, file: ready.file }))
      : deliverShotFromGesture(this.captureBugshot(), shotFileName('bugshot-' + (build ?? 'dev'), currentPlanet().label, new Date()), this.touch.available)
    void (async () => {
      try {
        const result = await delivery
        if (!result) {
          this.showShotFeedback('The view could not be captured.')
          return
        }
        if (result.outcome === 'blocked' && result.file) {
          this.shotReadyKind = 'bugshot'
          this.shotReady = { file: result.file, copied: result.copied }
        }
        this.showShotFeedback(shotDeliveryMessage(result.outcome, result.copied))
      } catch {
        this.showShotFeedback('The view could not be captured.')
      } finally {
        this.shooting = false
      }
    })()
  }
  private showShotFeedback(text: string): void {
    if (this.userPaused) {
      const hint = this.element.querySelector<HTMLElement>('.pause-shot-hint')
      if (hint) {
        hint.textContent = text
        hint.hidden = false
        clearTimeout(this.shotTimer)
        this.shotTimer = setTimeout(() => { hint.textContent = ''; hint.hidden = true }, 2200)
      }
      const message = this.element.querySelector('.shell-message')
      if (message) message.textContent = text
      return
    }
    this.toast(text, { urgent: true })
  }
  private async captureBugshot(): Promise<Blob | null> {
    const vehicle = this.drivenVehicle
    const pos = vehicle?.body.translation()
    const camera = this.game.camera.position
    const lens = cameraMediumFor(this.game.camera)
    const environment = this.skyEnvironment?.()
    const profiler = this.game.profiler
    const sections = bugshotSections(this.performanceSource?.getPerformanceSnapshot() ?? null, [
      this.placeName() + " · " + currentPlanet().label,
      "Seed " + worldSeed.value + " · local solar hour " + (environment?.hour.toFixed(2) ?? "unavailable") +
        " · room hour " + currentHour().toFixed(2) + " · sunY " + (environment?.sunDirection.y.toFixed(3) ?? "unavailable"),
      "Camera " + cameraModeName(camMode.value).toLowerCase() + " · XYZ " + camera.toArray().map(n => n.toFixed(1)).join(", "),
      "Vehicle " + this.activeVehicleKind + (vehicle?.zorbed ? " · Zorb" : "") + (vehicle?.wingsOpen ? (this.activeVehicleKind === 'hovercraft' ? " · sub" : this.activeVehicleKind === 'rey' ? " · hoverboard" : " · wings") : ""),
      "Yaw / pitch (rad): " + this.game.camera.rotation.y.toFixed(2) + " / " + this.game.camera.rotation.x.toFixed(2),
      "Camera medium: " + (lens ? lens.kind ?? "air" : "unavailable") + (lens?.kind ? " · depth " + lens.depth.toFixed(1) : ""),
      "Ground contacts: " + (vehicle?.wheelsGrounded ?? "unavailable") + " · rescues: " + this.rescueCount,
      "Immersed: " + (vehicle?.liquidState.wasImmersed ?? "unavailable") + " · lava depth " + (vehicle?.lavaDepth.toFixed(1) ?? "unavailable"),
      "Players " + this.playerCount + " · bots " + this.sessionBotCount,
      "Player XYZ " + (pos ? [pos.x, pos.y, pos.z].map(n => n.toFixed(1)).join(", ") : "unavailable"),
      this.telemetry.speed.toFixed(1) + " m/s · altitude " + this.telemetry.altitude.toFixed(1) + " m",
    ], new Date(), { ...this.game.performance, build, postTier: this.game.drawnPostTier })
    sections[2].push("Render buffer " + this.game.canvas.width + " × " + this.game.canvas.height,
      "AA selection: " + (["preset", "TAAU velocity", "edge AA", "TAAU depth"][postAAMode.value] ?? "unknown"),
      "Temporal " + postTemporal.value + " · TAAU preset " + postTaauPreset.value)
    if (profiler.passCount) sections[1].push("GPU passes (ms): " + Array.from(profiler.gpuPasses.slice(0, profiler.passCount), n => n.toFixed(1)).join(", "))
    const frame = this.game.snapshot({ full: true })
    return frame ? encodeShot(composeBugshot(frame, sections)) : null
  }
  /** The pause screen's picture, encoded: Screenshot's and Report a bug's one capture. */
  private async captureShot(ultra = false): Promise<Blob | null> { const frame = ultra ? await this.game.ultrashot() : this.game.snapshot({ full: true }); return frame ? encodeShot(frame, drawShotWatermark) : null }
  /** A picture made but refused by the share sheet for want of a fresh tap: the next tap shares it. Dropped on resume. */
  private shotReadyKind: ShotKind = "shot"
  private shotReady: { file: File; copied: boolean } | null = null
  private shotTimer?: ReturnType<typeof setTimeout>
  /**
   * Open Search (#747): in the lobby from its button or the shortcut, in a world from the shortcut.
   * Not over another dialog, a transition or a card being entered. In a world it holds driving as
   * the guide does: every held key and the throttle are let go first (Input.releaseHeld), the cursor
   * is freed and touch controls rest; closing gives them back (the spotlight's closed()).
   */
  private openSearch(opener: HTMLElement, guide?: 'welcome' | 'pause' | 'rail'): boolean {
    if (guide && !this.playing) return false
    if (this.lobbySpotlight.open || (this.transitioning && guide !== 'welcome') || this.creationOpen || this.element.querySelector('dialog[open]')) return false
    if (this.menuVisible) {
      // The lobby's own overlay is inert under the invite or a descent; in a world it always is.
      if (this.overlay.inert || this.biomeBanner?.open || this.lobbySettings.isOpen) return false
      this.lobbySettings.closeMenu()
      this.audio.cue('click')
      this.lobbySpotlight.show(opener)
      if (this.galaxy) this.galaxy.backdrop = SHEET_BACKDROP
      return true
    }
    if (!this.playing || this.dropping || this.aboutOpen || this.inviteOpen || this.exitAsking || this.qualityVeil || this._livePhotoOpen || this.reportSheet?.isOpen || this.colorPalette?.isOpen || this.vehicleSwitcher?.open || this.playerPanel?.dialog.open) return false
    this.searchInPlay = true
    this.cancelActions?.()
    this.skyTooltip?.hide()
    this.releaseCursor()
    this.game.input.releaseHeld()
    this.game.input.suspended = true
    this.game.input.poll()
    this.touch.enabled = false
    if (guide !== 'welcome') this.audio.cue('click')
    if (guide === 'welcome' && !this.userPaused) {
      this.welcomePaused = true
      if (this.pauseControl) this.pauseControl.pause('user')
      else this.applyPause(true, 'user')
    }
    if (guide) this.lobbySpotlight.showHelp(guide, opener)
    else this.lobbySpotlight.show(opener)
    return true
  }
  private keydown(event: KeyboardEvent): void {
    if (this.lobbySpotlight?.open) return
    if (this.creationOpen) return
    // The rail handles navigation on its own buttons. This listener runs in capture
    // phase, before their Escape handler and before arrows can capture the cursor.
    if (event.target instanceof Element && event.target.closest('.creator-portal, .wi-search-actions, .preview-issues')) return
    if (event.code === 'Escape' && event.target instanceof HTMLElement && this.guide.finder.element.contains(event.target)) {
      event.preventDefault(); event.stopImmediatePropagation()
      this.inspector.clearSearch()
      event.target.blur()
      return
    }
    // Waiting for the tap that begins (TapToBegin.ts): that press only begins.
    if (document.documentElement.dataset.boot === 'ready') return
    // Search's shortcut (searchShortcut.ts), in the lobby and in a world; never from a text field,
    // where Ctrl or Command K keeps its own meaning, and never over another dialog (openSearch).
    if (isSearchShortcut(event) && !this.game?.input?.typing && !inEditable(event.target) && !this.lobbySheets.some(sheet => sheet?.isOpen)) {
      const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : this.lobbySettings.search
      if (this.openSearch(opener)) { event.preventDefault(); event.stopImmediatePropagation() }
      return
    }
    if (this.biomeBanner?.open && event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); this.biomeBanner.close(); return
    }
    if (this.twinChooser?.open) {
      event.stopImmediatePropagation()
      if (event.key === 'Escape') { event.preventDefault(); this.closeTwinChooser(true) }
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault()
        this.focusTwinControl(this.twinControls(), event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
      }
      return
    }
    if (this.twins && this.element.classList.contains('galaxy-flat') && event.target instanceof Element
      && event.target.closest('.galaxy-labels') && /^Arrow(Left|Right|Up|Down)$/.test(event.key)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.focusTwinControl(this.twinControls(), event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1)
      return
    }
    // A lobby sheet is open: it owns the keyboard (LobbySheet), and no shortcut fires behind it.
    if (this.lobbySheets.some(sheet => sheet?.isOpen)) return
    // Report a bug owns the keyboard as the guide does; Escape closes it directly.
    if (this.reportSheet?.isOpen) {
      if (event.code === 'Escape' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); this.reportSheet.close() }
      event.stopImmediatePropagation()
      return
    }
    // Color Palette modal owns the keyboard while open; Escape closes it directly.
    if (this.colorPalette?.isOpen) {
      if (event.code === 'Escape' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); this.colorPalette.close() }
      event.stopImmediatePropagation()
      return
    }
    if (this.aboutOpen) {
      // The guide owns the keyboard: Tab, links and disclosures work natively inside it, and
      // no shortcut or driving key reaches the game. Escape closes it and does nothing else.
      event.stopImmediatePropagation()
      if (event.code === 'Escape') { event.preventDefault(); this.closeAbout() }
      return
    }
    const chatTyping = Boolean(this.game?.input?.typing)
    const editing = chatTyping || (event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(event.target.tagName)))
    const inField = chatTyping || (event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)))
    const switchKey = event.code === 'KeyV' && !event.repeat && !inField && !event.ctrlKey && !event.metaKey && !event.altKey
    const helpDialog = this.element.querySelector<HTMLDialogElement>('.play-help-dialog[open]')
    if (helpDialog) {
      if ((event.code === 'Escape' && !event.isComposing && event.keyCode !== 229) || (switchKey && helpDialog.getAttribute('aria-labelledby') === 'vehicle-switcher-title')) {
        event.preventDefault()
        helpDialog.close()
        this.syncThrottleBlock()
      }
      event.stopImmediatePropagation()
      return
    }
    if (switchKey && this.playing && !this.transitioning && !this.userPaused &&
        !this.inviteOpen && !this.exitAsking && !document.querySelector('dialog[open], .exit-confirm:not([hidden])')) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.openVehicleSwitcher()
      return
    }
    // Live Photo Camera (#597): owns movement, capture, HUD toggle, and Escape while active.
    if (this._livePhotoOpen) {
      if (inField) return
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.code === 'Escape' || (event.shiftKey && event.code === 'KeyP' && !event.repeat)) {
          event.preventDefault(); event.stopImmediatePropagation()
          this.exitLivePhoto()
          return
        }
        if (event.code === 'KeyH' && !event.repeat && !event.shiftKey) {
          event.preventDefault(); event.stopImmediatePropagation()
          this.setLivePhotoHudHidden(!this.livePhotoInput.hudHidden)
          return
        }
        if (this.livePhotoInput.onKeyDown(event.code)) {
          event.preventDefault(); event.stopImmediatePropagation()
          return
        }
        if ((event.code === 'KeyC' || event.code === 'Enter') && !event.repeat && !event.shiftKey) {
          event.preventDefault(); event.stopImmediatePropagation()
          void this.takeLivePhotoShot(false)
          return
        }
        if (event.code === 'KeyU' && !event.repeat && !event.shiftKey) {
          event.preventDefault(); event.stopImmediatePropagation()
          void this.takeLivePhotoShot(true)
          return
        }
      }
      return
    }
    // Shift+P enters Live Photo Camera from play or pause when not typing in a field (#597).
    if (!inField && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat && event.code === 'KeyP'
        && this.started && !this.menuVisible && !this.inviteOpen && !this.exitAsking && !this.aboutOpen
        && !document.querySelector('dialog[open], .exit-confirm:not([hidden])')) {
      if (this.enterLivePhoto()) { event.preventDefault(); event.stopImmediatePropagation() }
      return
    }
    // Ctrl or Command with a letter is a shortcut (the browser's, or Search's), never one of these (#747).
    const plainKey = !event.ctrlKey && !event.metaKey
    if (!editing && plainKey && !event.shiftKey && !event.repeat && event.code === 'KeyP') { event.preventDefault(); event.stopImmediatePropagation(); this.setPresentation(!this.presentation); return }
    // The invite view holds only buttons, and its Back says "J": J closes it from any of them
    // (Copy keeps focus after a click). Space and Enter still press the focused button, and J
    // typed into a text field elsewhere is never taken.
    if (this.inviteOpen && !inField && !event.repeat && event.code === 'KeyJ' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); event.stopImmediatePropagation(); this.closeJoin(); return }
    if (!editing && plainKey && !event.repeat && event.code === 'KeyJ') { event.preventDefault(); event.stopImmediatePropagation(); this.inviteOpen ? this.closeJoin() : this.openJoin(); return }
    if (this.exitAsking) {
      // The question owns the keyboard: Escape means stay, Tab moves between its two buttons,
      // Enter or Space presses the focused one, and nothing reaches driving, pause or shortcuts.
      if (event.code === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); this.answerExit(false) }
      else if (event.key === 'Tab') { event.preventDefault(); const buttons = [...this.element.querySelectorAll<HTMLButtonElement>('.exit-confirm button')]; buttons[document.activeElement === buttons[0] ? 1 : 0].focus() }
      return
    }
    if (this.inviteOpen) {
      event.stopImmediatePropagation()
      if (event.code === 'Escape') { event.preventDefault(); this.closeJoin() }
      else if (event.key === 'Tab') { event.preventDefault(); const buttons = [...this.invite.element.querySelectorAll<HTMLButtonElement>('button')]; buttons[document.activeElement === buttons[0] ? 1 : 0].focus() }
      return
    }
    if (this.logoStudyEscape && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229
        && !document.querySelector('dialog[open]') && this.logoStudyEscape(event)) return
    if (shouldTriggerBugshotKey({
      code: event.code,
      repeat: event.repeat,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      inField,
      started: this.started,
      menuVisible: this.menuVisible,
      shooting: this.shooting,
      modalOpen: Boolean(document.querySelector('dialog[open], .exit-confirm:not([hidden])')),
    })) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.deliverBugshot()
      return
    }
    if (shouldTriggerPauseKey({
      code: event.code,
      repeat: event.repeat,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      inField,
      started: this.started,
      menuVisible: this.menuVisible,
      modalOpen: Boolean(this.inviteOpen || this.aboutOpen || this.exitAsking || this.qualityVeil || this.reportSheet?.isOpen || this.vehicleSwitcher?.open || this.colorPalette?.isOpen || this.playerPanel?.dialog.open || document.querySelector('dialog[open], .exit-confirm:not([hidden])')),
    })) {
      // During play, let the selected Grapple receive X. A paused player can always resume.
      const net = this.sessionNet()
      if (!this.userPaused && net?.gear.current === 'bungee' && net.bungee.attached) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (this.userPaused) this.requestResume()
      else this.requestPause()
      return
    }
    if (this.started && !this.menuVisible && this.inspector.open && !event.repeat && (event.ctrlKey || event.metaKey) && event.code === 'KeyF') {
      event.preventDefault(); event.stopImmediatePropagation()
      if (this.inspector.element.classList.contains('is-single')) this.inspector.collapseAll()
      this.inspector.element.querySelector<HTMLInputElement>('.wi-search')!.focus()
      return
    }
    if (!editing && plainKey && this.started && !this.menuVisible && !event.repeat && event.key === '?') { event.preventDefault(); this.toggleHelp(); return }
    if (!editing && plainKey && this.started && !this.menuVisible && !this.userPaused && !event.repeat && event.code === INTERFACE_KEY && this.capturesCursor) { event.preventDefault(); setInterfaceMode(nextInterfaceMode(interfaceMode.value)); return }
    // A drive key outside any field means the player wants to drive: resume if paused, and
    // capture the cursor (a key press is a gesture). This is also the keyboard-only way back.
    // While paused, focus rests on the pause message, which is a button, so a drive key
    // counts wherever focus is: it resumes. That press does not also drive.
    // S is the one exception: on the pause screen it saves a screenshot (the Screenshot button's
    // hint says so). pausedKeyAction is null whenever the player's own pause does not hold, so
    // S never does this in play, where it reverses and brakes as always.
    const typingHere = chatTyping || (event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)))
    const paused = pausedKeyAction(event.code, { paused: this.userPaused, repeat: event.repeat, typing: typingHere })
    if (paused === 'shot') { event.preventDefault(); void this.takeShot(); return }
    if (paused === 'resume') { event.preventDefault(); this.requestResume(); return }
    if (this.userPaused && event.code === 'KeyS') { event.preventDefault(); return }
    // A drive key means the player wants to drive, unless it is being typed into a field or
    // moving a slider or select. A focused button or summary does not count: it only owns
    // Space and Enter, and focus rests on one after any click on the panels.
    const field = (element: unknown) => element instanceof HTMLElement && (element.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName) || element.closest('[role=listbox]') !== null)
    // The vehicle picker owns the arrow keys while it has focus (a radiogroup), as a list does.
    const typing = chatTyping || field(event.target) || field(document.activeElement) || (event.target instanceof Element && event.target.closest('[role=radiogroup], [role=slider]') !== null)
    if (!typing && !event.repeat && this.started && !this.menuVisible && DRIVE_KEYS.has(event.code) && this.capturesCursor && !this.worldInUse() && document.pointerLockElement !== this.game.canvas) void this.captureCursor()
    if (event.code === 'Escape') {
      if (event.target instanceof HTMLSelectElement) return
      // The eject dialog, player panel, and chat mute menu close before Escape frees the cursor or pauses.
      if (this.playerPanel?.escape() || chatLink.escape()) { event.preventDefault(); event.stopImmediatePropagation(); return }
      // Escape in a text field only leaves the field (chat closes itself): it takes another to
      // pause or resume, and IME composition keeps its own Escape first.
      const target = event.target
      if (this.started && !this.menuVisible && target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !/^(range|checkbox|radio|button|color)$/.test(target.type)))) {
        if (event.isComposing || event.keyCode === 229) return
        target.blur()
        return
      }
      setInterfaceMode(0)
      event.preventDefault(); event.stopImmediatePropagation()
      // Escape with the cursor captured frees it, which shows the panels. Escape again pauses.
      // Escape while paused resumes. There is no panel-closing step in between.
      if (this.userPaused) { this.requestResume(); return }
      if (document.pointerLockElement === this.game.canvas) { this.releaseCursor(); return }
      if (this.menuVisible && this.panels.active !== 'index') this.showPanel('index')
      else if (this.started) {
        if (this.menuVisible) this.closeMenu()
        else this.requestPause()
      }
    } else if (this.menuVisible && event.key === 'Tab') {
      const targets = [...this.overlay.querySelectorAll<HTMLElement>('button, input, select, summary, a[href], [tabindex="0"]')].filter(el => !el.closest('[hidden], [inert]') && !(el as HTMLInputElement).disabled && el.tabIndex >= 0)
      const first = targets[0], last = targets[targets.length - 1]
      if (event.shiftKey && (document.activeElement === first || !targets.includes(document.activeElement as HTMLElement))) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && (document.activeElement === last || !targets.includes(document.activeElement as HTMLElement))) { event.preventDefault(); first?.focus() }
    }
  }
  /** Set when the room server seated this build apart from the current release (#836). */
  private apartFrom: { current: string; pinned: string | null } | null = null
  private apartSaid = false
  /**
   * In a world the update banner is not shown, so a player who followed an invitation on an
   * older build would wait in an empty room with no word why (#902). Said once per page, in one
   * place: the side panel's own row when the panel is open and the row in view, otherwise a
   * toast that fades, with the one tap back to the friend and the shared X. The toast is laid
   * over the view by the toast stack, so nothing on screen moves when it appears, and it only
   * fades. Dismissed stays dismissed for that release, for the rest of the session.
   */
  private sayApart(): void {
    if (!this.apartFrom || this.apartSaid || !this.toastStack) return
    this.apartSaid = true
    this.sayApartSoon()
  }
  /** Set when the notice was shown while the game held the pointer, so its button could not be clicked. */
  private apartHeld = false
  /**
   * Which place says it is decided a moment later, not now: the server's word arrives before the
   * side panel's row is unhidden, entry calls this before the panels are synced, and Esc frees the
   * pointer before the panel opens. Deciding in the same tick put the notice on screen twice.
   */
  private sayApartSoon(): void {
    const timer = setTimeout(() => { if (this.playing) this.showApart(); else this.apartSaid = false }, 0)
    this.abort.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  }
  private apartDismissed(current: string): boolean {
    try { return sessionStorage.getItem(APART_DISMISSED) === current } catch { return false }
  }
  /**
   * The side panel is open with its update row in it: then the row is the notice. Read from the
   * panel's own state, not from what is painted, which is mid-fade when this is asked. On a phone
   * an open panel also hides toasts, so the row is the only place it could be read.
   */
  private updateRowSeen(): boolean {
    return this.inspector.open && !this.updateNotice.chip.hidden
  }
  private showApart(): void {
    const apart = this.apartFrom
    if (!apart || !this.toastStack || this.apartDismissed(apart.current) || this.updateRowSeen()) return
    const held = document.pointerLockElement === this.game.canvas
    if (held) this.apartHeld = true
    const said = (apart.pinned ? UpdateNotice.APART_PLAY_PINNED : UpdateNotice.APART_PLAY) + (held ? ' Press Esc for the button.' : '')
    const words = document.createElement('span'); words.className = 'toast-apart-text'
    const version = document.createElement('span'); version.className = 'toast-apart-version'; version.textContent = `v${apart.current}`
    words.append(said + ' ', version)
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'toast-action'
    button.textContent = apart.pinned ? 'Open' : 'Reload'
    button.addEventListener('click', () => this.rejoinCurrent())
    const close = document.createElement('button')
    close.type = 'button'; close.className = 'card-close toast-close'; close.setAttribute('aria-label', 'Dismiss'); close.innerHTML = CARD_CLOSE
    close.addEventListener('click', () => {
      try { sessionStorage.setItem(APART_DISMISSED, apart.current) } catch { /* Hidden for this page only. */ }
      this.toastStack?.dismissKey('apart')
    })
    this.toastStack.show(said, { key: 'apart', durationMs: 14_000, sticky: true, nodes: [words, button, close] })
  }
  /** The apart notice's button, in the lobby and in a world: the same room on the release being served. */
  private rejoinCurrent(): void {
    // The lobby's address bar shows neither room nor planet, and the kept entry address does not
    // know a planet picked in the lobby: build it from the room joined now, as a vehicle reload does.
    // From the public lobby, strip stale room/world parameters so update reloads return cleanly (#1668).
    const room = this.sessionNet()?.room ?? this.room
    const entry = (this.lobbyAddress ?? new LobbyAddress(location, history)).vehicleReloadURL(room, currentPlanet().id)
    if (!this.playing) {
      entry.searchParams.delete('autoplay')
      if (this.leftWorld || (this.isPublicSession && (this.started || !this.invited))) {
        for (const key of ['room', 'world', 'planet', 'seed']) entry.searchParams.delete(key)
      }
    }
    const plan = rejoinPlan(this.playing, location.href, entry.href)
    if (!plan.reload) { location.assign(plan.href); return }
    if (plan.href !== location.href) history.replaceState(history.state, '', plan.href)
    location.reload()
  }
  /** The notices nobody asked for. They wait while a link's first picture stands (#1229). */
  readonly firstLook = new FirstLook<[text: string, options?: ToastOptions]>(notice => this.toast(...notice))
  private toast(text: string, options?: ToastOptions): void {
    if (!this.toastStack) return
    // A bot named in the toast carries its mark, as everywhere else (playerMarks.ts).
    this.toastStack.show(text, { ...options, nodes: markedText(text, this.roster()) })
  }
  private async copyInvite(): Promise<void> {
    const room = this.inviteRoom(), world = encodeWorld()
    const url = new URL(this.lobbyAddress?.inviteURL(room, world) ?? inviteUrl(location.origin, room, world))
    try { await navigator.clipboard.writeText(url.href); reportInvite('copied'); this.toast('Invite link copied.'); this.invite.element.querySelector('.join-copy')!.textContent = 'Copied' }
    catch { this.element.querySelector('.shell-message')!.textContent = `Invite link: ${url.href}` }
  }
  /**
   * The 2017 lobby hung in 3D and leaned toward the cursor. Here the pointer sets two CSS
   * variables that tilt the stage a degree or two and slides the star depths against each
   * other. Mouse only, and not at all for people who ask for reduced motion.
   */
  private followPointer(signal: AbortSignal): void {
    const stage = this.element.querySelector<HTMLElement>('.lobby-stage')!
    let frame = 0, x = 0, y = 0
    this.overlay.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      x = event.clientX / innerWidth * 2 - 1; y = event.clientY / innerHeight * 2 - 1
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (signal.aborted) return
        stage.style.setProperty('--tilt-y', `${(x * 1.6).toFixed(2)}deg`); stage.style.setProperty('--tilt-x', `${(-y * 1.2).toFixed(2)}deg`)
      })
    }, { signal, passive: true })
    signal.addEventListener('abort', () => { cancelAnimationFrame(frame); frame = 0 }, { once: true })
  }
  /**
   * Choosing a planet. A different kind becomes the world for everyone in the room, with a
   * fresh seed, through the shared sliders; the kind already in play is left as it is. From
   * the index either choice leads on to the name and room form.
   */
  /** True after Custom is first opened; later world edits keep its preview current. */
  private shapingCustom = false
  private suspendCustomRefresh = false
  private customMapTimer?: ReturnType<typeof setTimeout>
  private refreshCustomPlanet(): void {
    if (!this.shapingCustom || this.suspendCustomRefresh) return
    clearTimeout(this.customMapTimer)
    this.customMapTimer = setTimeout(() => this.galaxy?.updateCustom(currentPlanet().id, worldSeed.value, params.snapshot('world')), 120)
  }
  /** Terraform mode: only the sliders that shape a world, opened. */
  private openCustomPlanet(): void {
    this.suspendCustomRefresh = false
    this.shapingCustom = true
    this.refreshCustomPlanet()
    this.advancedGroups = ['Terrain', 'World', 'Sky', 'Sun', 'Weather', 'Lava']
    this.showPanel('advanced')
  }
  /** A short notice that shows in the lobby and, while playing, as a toast. */
  private say(text: string): void { this.toast(text) }
  /**
   * The galaxy lobby: in place of the index panel, the worlds orbit a
   * sun in 3D. Drag to look around, tap a world to fly to it, and the name form follows. The
   * other panels open over it as before. Needs WebGL 2. At the lowest graphics level the system
   * is held still and redrawn only while it moves, so weak devices keep it at almost no cost.
   */
  private readonly savedWorlds = new SavedWorldStore(() => params.all().map(p => p.def))
  private savedMoons?: SavedMoons
  private savedList?: HTMLElement
  private readonly villages = new VillageStore(() => params.all().map(p => p.def))
  private villageNoted = { sign: '', at: 0 }
  /** Build mode has kept what the player made in this world. The way back to it is written down when that is news, and at most once a minute. */
  keepVillage(stands: boolean): void {
    const sign = `${currentPlanet().id}:${worldSeed.value}:${worldNameSeed.value}:${stands}`, at = Date.now()
    if (sign === this.villageNoted.sign && at - this.villageNoted.at < 60_000) return
    this.villageNoted = { sign, at }
    try { this.villages.note(params.snapshot('world'), stands) } catch { /* A full or forbidden store loses the way back, never the session. */ }
  }
  private saveWorld(): void {
    try {
      const result = this.savedWorlds.save(params.snapshot('world'))
      this.refreshSavedWorlds()
      this.inspector.setStatus(result.duplicate ? 'This world is already saved on this device.' : 'World saved on this device.')
    } catch (error) { this.inspector.setStatus(`World was not saved. ${error instanceof Error ? error.message : 'Storage is unavailable.'}`) }
  }
  private mountSavedWorlds(): void {
    const section = document.createElement('section'); section.className = 'saved-worlds'
    const title = document.createElement('h3'); title.textContent = 'Saved on this device'
    this.savedList = document.createElement('div'); this.savedList.setAttribute('aria-label', 'Saved worlds')
    section.append(title, this.savedList)
    this.element.querySelector('[data-panel="worlds"]')!.append(section)
    this.savedMoons = new SavedMoons(this.element.querySelector('.galaxy-ui')!, entry => {
      const opener = this.savedMoons?.element.querySelector<HTMLButtonElement>(`[data-saved-world="${entry.id}"]`) ?? undefined
      this.showSavedPlanetDetails(entry, opener)
    })
    this.refreshSavedWorlds()
  }
  private refreshSavedWorlds(): void {
    if (!this.savedList) return
    this.savedList.replaceChildren()
    try {
      const library = this.savedWorlds.read()
      this.savedMoons?.set(library.entries)
      for (const button of this.savedMoons?.element.querySelectorAll('button') ?? []) {
        const title = button.getAttribute('title')
        if (title) button.setAttribute('aria-label', `View ${title}`)
        button.setAttribute('aria-haspopup', 'dialog')
      }
      if (!library.entries.length || library.notice) {
        const note = document.createElement('p'); note.textContent = library.notice ?? 'Use Save current world in the World card.'
        this.savedList.append(note)
      }
      for (const entry of library.entries) {
        const row = document.createElement('div'); row.className = 'input-action'
        const enter = document.createElement('button'); enter.type = 'button'; enter.dataset.savedWorld = entry.id
        enter.textContent = `${savedName(entry)} · ${planetById(entry.recipeId)?.label ?? entry.recipeId}`
        enter.setAttribute('aria-haspopup', 'dialog')
        enter.addEventListener('click', () => this.showSavedPlanetDetails(entry, enter))
        const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Delete'
        remove.setAttribute('aria-label', `Delete saved ${savedName(entry)}`)
        remove.addEventListener('click', () => {
          try { this.savedWorlds.remove(entry.id); this.refreshSavedWorlds(); this.say('Saved world deleted from this device.') }
          catch { this.say('The saved world could not be deleted. Storage is unavailable.') }
        })
        row.append(enter, remove); this.savedList.append(row)
      }
    } catch {
      this.savedMoons?.set([])
      this.savedList.textContent = 'Saved worlds could not be read. Existing storage has been left unchanged.'
    }
    if (this.galaxy && !this.dropping && !this.savedEntering) this.galaxy.home()
  }
  private showSavedPlanetDetails(entry: SavedWorld, opener?: HTMLElement): void {
    this.openDestinationBanner({
      id: `saved:${entry.id}`, recipe: entry.recipeId, name: savedName(entry), detail: 'Saved world', opener,
      enter: () => { void this.enterSavedWorld(entry) },
    })
  }
  private savedEntering = false
  private async enterSavedWorld(entry: SavedWorld, store: SavedWorldStore = this.savedWorlds): Promise<void> {
    if (this.dropping || this.savedEntering) return
    this.savedOutcomeStop?.()
    let applied = false, deferred = false, release: (() => void) | undefined, releaseAudio: (() => void) | undefined
    try {
      // Read again: another tab may have deleted or changed the record after rendering it.
      const latest = store.read().entries.find(saved => saved.id === entry.id)
      if (!latest) { this.say('That saved world is no longer available.'); this.refreshSavedWorlds(); return }
      // Saved by a newer Mira (#1036): not opened on lowered ground. The update notice offers the reload.
      if (savedWorldIsNewer(latest)) { noteNewerWorld(); return }
      const plan = savedWorldPlan(latest, params.all().map(p => p.def))
      const allowed = () => worldIdentity(plan) === worldIdentity(params.snapshot('world')) || (canEditWorld() && !(this.invited && !this.started))
      if (!allowed()) { this.say('This room controls its world settings. The saved world was not applied.'); return }
      if (this.deferEntry?.(() => { void this.enterSavedWorld(entry, store) })) {
        deferred = true
        this.chooseFirst(() => params.applySnapshot(plan, 'local'), true)
        return
      }
      this.skyTooltip?.hide()
      this.savedEntering = true
      // Only the entry without a flight is cut here: a dive holds the sound itself and fades it over its length (issue 453).
      const flight = !!this.galaxy?.live && !LOBBY_ORBIT_HIDDEN.has(latest.recipeId) &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      if (!flight) releaseAudio = this.audio.holdLoadingAudio()
      if (!this.started) recordStartupPlayRequest()
      this.stopAttract()
      this.suspendCustomRefresh = true; clearTimeout(this.customMapTimer)
      const apply = () => {
        if (!allowed()) throw new Error('The room no longer allows changing this world.')
        params.applySnapshot(plan, 'local'); applied = true
        if (!this.started) { this.begin(); this.onPlay?.() }
      }
      this.requestEntryCursor()
      if (!this.started) this.unlockAudio()
      let arrival: Promise<void>
      if (!flight) {
        apply(); arrival = this.enterWithoutFlight()
      } else {
        release = this.galaxy!.savedWorldTarget(latest.recipeId, latest.seed, plan, latest.id)
        await this.panels.show('index', true); this.galaxyFor('index')
        arrival = this.descent(latest.recipeId, apply)
      }
      // Both entry paths now hold their own gate through the visible arrival.
      releaseAudio?.(); releaseAudio = undefined
      await arrival
      if (applied) this.reportSavedOutcome(plan)
    } catch (error) { this.say(`Saved world was not entered. ${error instanceof Error ? error.message : 'Please try again.'}`) }
    finally {
      if (!deferred && !this.started) cancelStartupPlayRequest()
      releaseAudio?.(); release?.(); this.savedEntering = false
    }
  }
  /** A room welcome can replace a local plan. Never claim a restore until authority settles. */
  private savedOutcomeStop?: () => void
  private reportSavedOutcome(plan: Record<string, import('../../shared/params').ParamValue>): void {
    const report = () => {
      const net = (window as { miraNet?: { connected?: boolean } }).miraNet
      if (!net?.connected) return false
      this.say(worldIdentity(params.snapshot('world')) === worldIdentity(plan)
        ? 'Saved world settings applied.' : 'The current room’s settings replaced the saved world settings.')
      return true
    }
    if (report()) return
    this.say('Saved settings applied locally. Waiting for the room’s settings.')
    const stop = () => { clearInterval(timer); this.abort.signal.removeEventListener('abort', stop); this.savedOutcomeStop = undefined }
    const timer = setInterval(() => { if (report()) stop() }, 500)
    this.savedOutcomeStop = stop
    this.abort.signal.addEventListener('abort', stop, { once: true })
  }
  private lobbyPresenceVisible(): boolean {
    return this.menuVisible && !this.attracting && !this.inviteOpen && !this.dropping
  }

  private directoryFeed?: PublicDirectoryFeed
  private previewExpiry?: ReturnType<typeof setTimeout>

  private paintPublicPreviews(): void {
    if (!this.menuVisible || this.dropping || (!this.started && (!this.isPublicSession || this.invited))) return
    let changed = false
    for (const world of this.galaxyWorlds) {
      if (world.id !== world.recipe || world.forming) continue
      const pair = this.previews.get(publicRoomFor(world.id))
      if (world.nameSeed !== pair.nameSeed || world.seed !== pair.seed) changed = true
      world.nameSeed = pair.nameSeed
      if (this.galaxy) this.galaxy.setSeed(world.id, pair.seed)
      else world.seed = pair.seed
    }
    if (changed) {
      this.lastGalaxyLabelKey = ''
      this.refreshGalaxyLabels(this.panels.active === 'index')
      this.galaxy?.refreshCaptions()
      const selected = this.selectedBiome
      const preview = selected && this.galaxyWorlds.find(world => world.id === selected.recipe)
      if (selected && preview) {
        const previewName = worldName(preview.nameSeed ?? 0, preview.seed)
        if (selected.proposal.seed === preview.seed || selected.proposal.name === previewName
            || worldNameCore(selected.proposal.name) === worldNameCore(previewName)) {
          selected.proposal = proposeNewWorld(preview, undefined, undefined, selected.proposal, this.biomeAvoidNames(selected.recipe))
          this.biomeBanner?.setSuggestedName(selected.proposal.name)
        }
      }
    }
    clearTimeout(this.previewExpiry)
    const until = this.previews.nextExpiry()
    if (until !== Infinity) this.previewExpiry = setTimeout(() => {
      this.paintPublicPreviews()
      this.biomeBanner?.nameMeet()
    }, Math.max(1, until - Date.now()))
  }

  private biomeAvoidNames(recipe: RecipeId, rows: readonly PublicRoomRow[] = []): string[] {
    const names: string[] = []
    const village = this.villages?.of(recipe)
    if (village) names.push(savedName(village))
    for (const row of rows) names.push(this.publicPlanetName(row))
    return names
  }

  private biomeBanner?: BiomeBanner
  private selectedBiome?: { recipe: RecipeId; proposal: NewWorldProposal }
  private readonly inertForBiome = new Set<HTMLElement>()

  private get isPublicSession(): boolean {
    const room = this.sessionNet()?.room ?? this.room
    return isDefaultRoom(room) || exactPublicBase(room) !== null
  }

  private publicPlanetName(room: PublicRoomRow): string {
    if (room.name) return room.name
    if (room.seed !== undefined && room.nameSeed !== undefined) return worldName(room.nameSeed, room.seed)
    const named = room.slot <= MAX_PUBLIC_ROOMS ? publicPlanetIdentity(room.recipeId, room.slot) : null
    if (named) return named.name
    const pair = this.previews.get(room.room)
    return worldName(pair.nameSeed, pair.seed)
  }

  private destinationBannerVisible(): boolean {
    return this.lobbyPresenceVisible() && !document.hidden && this.element.classList.contains('galaxy-open') &&
      !this.overlay.inert && !this.lobbySettings.isOpen && !this.lobbySheets.some(sheet => sheet.isOpen)
  }

  private publicDirectoryVisible(): boolean {
    if (!this.destinationBannerVisible()) return false
    // The disconnected room still identifies the return trip, never the directory.
    const privateInvite = !this.started && !this.isPublicSession && (this.invited || this.room === this.entryRoom)
    return !privateInvite
  }

  private inspectSpotlightRoom(result: PublicSearchResult, world: GalaxyWorld, address: string): void {
    if (!this.publicDirectoryVisible()) return
    const { room } = result
    this.openDestinationBanner({
      id: address, recipe: room.recipeId,
      name: result.kind === 'world' ? result.label : result.detail,
      detail: result.kind === 'player' ? result.label : undefined,
      opener: this.lobbySettings.search,
      enter: () => {
        this.activateGalaxyWorld(world, this.lobbySettings.search)
        void this.enterPublicInstance(room)
      },
    })
  }

  /** Into the room of `row`. `anySeat`: into the planet's own public world, whichever of its rooms the server has a seat in, so a full first room is no closed door. */
  private async enterPublicInstance(row: Pick<PublicRoomRow, 'room' | 'recipeId' | 'slot' | 'joinable' | 'seed' | 'nameSeed'>, anySeat = false): Promise<boolean> {
    if (this.dropping || this.savedEntering) return false
    const selected = this.selectedBiome
    if (selected?.recipe !== row.recipeId || !this.biomeBanner?.open || !this.publicDirectoryVisible() || this.biomeEntryPending) return false
    const address = publicRoomAddress(row.room)
    const created = createdPublicRoom(address)
    const valid = created
      ? created.recipeId === row.recipeId && created.slot === row.slot
      : row.room === publicRoomId(publicRoomFor(row.recipeId), row.slot)
    if (!address || !valid || !row.joinable) {
      this.say('That public planet is full or unavailable.'); return false
    }
    const { recipeId } = row
    if (!created && row.seed !== undefined && row.nameSeed !== undefined) {
      this.previews.show(row.room, { seed: row.seed, nameSeed: row.nameSeed })
    }
    let preset = this.previews.get(row.room)
    // The preview, descent and entry all use the same ground until the room answers.
    const currentGround = onCurrentAlpineGround(anySeat ? row.room : address)
    if (this.deferEntry?.(() => {
      if (this.selectedBiome === selected) void this.enterPublicInstance(row, anySeat)
    })) {
      this.chooseFirst(created ? undefined
        : () => applyPlanet(recipeId, preset.seed, { nameSeed: preset.nameSeed, source: 'preset', currentGround }))
      return true
    }
    const net = this.started ? this.sessionNet() : undefined, here = net?.actualRoomName
    const inOwn = anySeat && currentPlanet().id === recipeId &&
      (net?.room === row.room || !!here && !createdPublicRoom(here) && exactPublicBase(publicRoomAddress(here) ?? '') === row.room)
    if (here === row.room || inOwn || (this.leftWorld && net?.room === address)) {
      this.biomeBanner.close(false)
      if (this.leftWorld && this.galaxy?.live && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.goBack(() => void this.descent(recipeId))
      } else this.closeMenu()
      return true
    }
    if (created) {
      const request = this.biomeEntryPending = new AbortController()
      try {
        preset = await lookupPublicWorld(address, request.signal)
      } catch (error) {
        if (!request.signal.aborted && this.selectedBiome === selected && this.biomeBanner.open) {
          const message = error instanceof PublicWorldError && error.code === 'unavailable'
            ? 'That public planet is no longer available. Try refreshing the list.'
            : 'That public planet could not be reached. Please try again.'
          if (!this.biomeBanner.showEntryNotice(row.room, message)) this.say(message)
        }
        return false
      } finally {
        if (this.biomeEntryPending === request) this.biomeEntryPending = undefined
      }
      if (this.selectedBiome !== selected || !this.biomeBanner.open || !this.publicDirectoryVisible()) return false
    }
    const flight = !!this.galaxy?.live && this.menuVisible && !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (this.started) {
      this.stopAttract()
      this.biomeBanner.close(false)
      const switchWorld = () => {
        if (!this.onSwitchPublicWorld?.(recipeId, anySeat ? undefined : address, preset, currentGround)) {
          this.say('This session cannot switch public planets.'); return false
        }
        if (!flight) this.galaxy?.setSurfaceWorld(recipeId)
        return true
      }
      if (flight) void this.descent(recipeId, switchWorld, preset.seed, currentGround)
      else void this.enterWithoutFlight(switchWorld, true)
      return true
    }
    // Fly the full planetary entry dive (radial blur, rushing light streaks, and aerial fall) when
    // entering a public planet or ?meet= link from the lobby (#1275), matching enterClaimedPublicWorld.
    if (flight) {
      recordStartupPlayRequest()
      this.stopAttract()
      this.requestEntryCursor()
      this.syncWorldBiome(recipeId)
      this.unlockAudio()
      this.biomeBanner.close(false)
      void this.descent(recipeId, () => {
        this.roomInput.value = anySeat ? row.room : address
        applyPlanet(recipeId, preset.seed, { nameSeed: preset.nameSeed, source: 'preset', currentGround })
        this.begin(false)
        this.onPlay?.({ automatic: false })
      }, preset.seed, currentGround)
      return true
    }
    this.biomeBanner.close(false)
    this.roomInput.value = anySeat ? row.room : address
    applyPlanet(recipeId, preset.seed, { nameSeed: preset.nameSeed, source: 'preset', currentGround })
    this.play(false, false, recipeId)
    return true
  }

  private async enterClaimedPublicWorld(recipe: RecipeId, world: ClaimedPublicWorld): Promise<boolean> {
    const address = publicRoomAddress(world.room)
    if (!address || createdPublicRoom(address)?.recipeId !== recipe || this.dropping || this.savedEntering) return false
    const flight = !!this.galaxy?.live && !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!this.started) {
      recordStartupPlayRequest()
      this.requestEntryCursor()
    }
    this.stopAttract()
    this.biomeBanner?.close(false)
    let entered = false
    const join = () => {
      if (this.started) {
        entered = this.onSwitchPublicWorld?.(recipe, address, world) === true
        if (!entered) this.say('This session cannot switch public planets.')
        return entered
      }
      this.roomInput.value = address
      applyPlanet(recipe, world.seed, { nameSeed: world.nameSeed, source: 'preset', fresh: true })
      this.begin()
      this.onPlay?.()
      entered = true
      return true
    }
    if (flight) {
      // The claim is a known new target. Borrow the globe for the flight, then restore its public map.
      const release = recipe === 'alpine' ? this.galaxy?.savedWorldTarget(recipe, world.seed, freshAlpineSettings(), address) : undefined
      try { await this.descent(recipe, join, world.seed, recipe === 'alpine') } finally { release?.() }
    } else {
      this.galaxy?.setSurfaceWorld(recipe)
      await this.enterWithoutFlight(join, true)
    }
    return entered
  }

  /**
   * Launch a proposed biome world locally in solo mode with bots when the backend cannot
   * reserve a public world (offline, unreachable, or broken server, #1332).
   */
  private async enterOfflineSoloWorld(recipe: RecipeId, proposal: NewWorldProposal): Promise<boolean> {
    if (this.dropping || this.savedEntering) return false
    const room = parallelRoomName()
    const flight = !!this.galaxy?.live && !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!this.started) {
      recordStartupPlayRequest()
      this.requestEntryCursor()
    }
    this.stopAttract()
    this.biomeBanner?.close(false)
    let entered = false
    const join = () => {
      if (this.started) {
        const net = this.sessionNet()
        const open = () => {
          applyPlanet(recipe, proposal.seed, { nameSeed: proposal.nameSeed, source: 'preset', fresh: true, resetWorld: true })
          this.onNewWorld?.()
        }
        if (net) {
          net.switchRoom(room, open)
          net.enterOfflineSolo()
        } else open()
        this.roomInput.value = room
        this.lobbyAddress?.showPlay(room, encodeWorld())
        entered = true
        return true
      }
      this.roomInput.value = room
      applyPlanet(recipe, proposal.seed, { nameSeed: proposal.nameSeed, source: 'preset', fresh: true })
      this.begin()
      this.onPlay?.()
      this.sessionNet()?.enterOfflineSolo()
      this.lobbyAddress?.showPlay(room, encodeWorld())
      entered = true
      return true
    }
    if (flight) {
      const release = recipe === 'alpine' ? this.galaxy?.savedWorldTarget(recipe, proposal.seed, freshAlpineSettings(), room) : undefined
      try { await this.descent(recipe, join, proposal.seed, recipe === 'alpine') } finally { release?.() }
    } else {
      this.galaxy?.setSurfaceWorld(recipe)
      await this.enterWithoutFlight(join, true)
    }
    if (entered) this.say('Playing solo with bots while offline.')
    return entered
  }

  private biomeEntryPending?: AbortController
  private openingPublicWorld = false
  private refreshOpenBiomeBanner?: () => void
  private syncLandscapeLayout?: () => void

  /** `tapped`: a pointer tap on the globe itself, whose first card reveal may wait for the globe to clear the card (#747). */
  private activateGalaxyWorld(world: GalaxyWorld, opener?: HTMLElement, tapped = false): void {
    const recipe = cleanRecipeId(world.recipe)
    const galaxy = this.galaxy
    const holdReveal = tapped && galaxy ? (release: () => void) => galaxy.holdFirstReveal(release) : undefined
    if (recipe && world.id === recipe && this.biomeBanner && this.publicDirectoryVisible()) {
      if (this.selectedBiome?.recipe !== recipe) {
        this.biomeEntryPending?.abort()
        this.biomeEntryPending = undefined
        this.selectedBiome = { recipe, proposal: proposeNewWorld(world, undefined, undefined, undefined, this.biomeAvoidNames?.(recipe)) }
      }
      this.galaxy?.selectBiome(recipe)
      // A fresh exact public link still offers the friend's seat alongside the directory (#1668).
      const target = !this.started && (this.invited || exactPublicBase(this.room)) ? currentPlanet() : undefined
      this.biomeBanner.show(recipe, opener, this.selectedBiome.proposal.name, holdReveal, target && {
        id: target.id, recipe: target.id, enterLabel: `Enter ${target.label}`, detail: 'Invited world',
        enter: () => { this.tapWorld(target.id) },
      })
      this.trackBiomeSelection()
      this.refreshOpenBiomeBanner?.()
      return
    }
    const worldId = world.id.split('~')[0]
    const current = currentPlanet()
    if (this.invited && !this.started && worldId !== current.id) {
      this.openDestinationBanner({
        id: world.id,
        recipe: world.recipe ?? world.id,
        name: planetLabelText(world).name,
        notice: `This invite opens ${current.label}. You can change worlds once you are in, if the host allows.`,
        enterLabel: `Enter ${current.label}`,
        opener,
        holdReveal,
        enter: () => { this.tapWorld(current.id) },
      })
      return
    }
    this.openDestinationBanner({
      id: world.id,
      recipe: world.recipe ?? world.id,
      name: planetLabelText(world).name,
      opener,
      holdReveal,
      enter: () => { this.tapWorld(world.id) },
    })
  }

  /** What a visitor's link says about a planet, for its card (`?meet=`, world/linkStart.ts). Set by main.ts; absent, nothing is said. */
  linkGuest?: (recipe: RecipeId) => string | undefined
  linkYeti = false
  /** Optional custom CTA label for the planet card's primary arrival button. */
  linkCta?: (recipe: RecipeId) => string | undefined
  /** The planet of such a link: its card opens by itself, once, when the lobby stands complete. Never over anything the visitor has opened. */
  linkCard?: RecipeId
  /** Asked by `lobbyUpdate`, the only tick a lobby over an unentered world has, and by `update` in a lobby without the galaxy. */
  private openLinkCard(): void {
    const recipe = this.linkCard
    if (!recipe) return
    if (this.started || this.selectedBiome || this.biomeBanner?.open || this.lobbySettings.isOpen || this.inviteOpen || this.creationOpen ||
      this.lobbySpotlight.open || this.twinChooser?.open || this.lobbySheets.some(sheet => sheet.isOpen)) { this.linkCard = undefined; return }
    if (!this.publicDirectoryVisible() || this.galaxy && !this.galaxy.awaitsChoice) return
    this.linkCard = undefined
    const world = this.galaxyWorlds.find(world => world.id === recipe)
    if (world) {
      this.activateGalaxyWorld(world, undefined, true)
      return
    }
    // Defensive fallback when a linked planet is not currently orbiting in the lobby (e.g. gated world):
    // open the BiomeBanner in single-destination mode with capacity-aware public seating.
    this.openDestinationBanner({
      id: recipe,
      recipe,
      name: this.linkGuest?.(recipe),
      enterLabel: this.linkCta?.(recipe) ?? 'Start Beside Them',
      enter: () => {
        if (!this.openingPublicWorld) {
          void this.enterPublicInstance({ room: publicRoomFor(recipe), recipeId: recipe, slot: 1, joinable: true }, true)
        }
      },
    })
  }

  private trackBiomeSelection(): void {
    const open = Boolean(this.biomeBanner?.open)
    const selected = this.selectedBiome?.recipe ?? (open ? this.biomeBanner?.selectedRecipe : undefined)
    this.element.classList.toggle('biome-banner-open', open)
    this.syncLandscapeLayout?.()
    if (open) {
      for (const control of this.overlay.querySelectorAll<HTMLElement>(BIOME_LOWER_CONTROLS)) {
        if (control.inert) continue
        control.inert = true
        this.inertForBiome.add(control)
      }
    } else {
      for (const control of this.inertForBiome) control.inert = false
      this.inertForBiome.clear()
    }
    for (const controls of [this.galaxyChips, this.galaxyWorldKeys]) {
      for (const [id, control] of controls) {
        if (!cleanRecipeId(id)) continue
        control.setAttribute('aria-expanded', String(id === selected))
      }
    }
  }

  private makePrivateTwinCaption(world: GalaxyWorld): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'galaxy-private-caption'
    button.dataset.twinFor = world.id
    button.disabled = true
    const caption = document.createElement('span')
    caption.className = 'galaxy-caption-text'
    const label = document.createElement('strong')
    label.id = `twin-private-${world.id}`
    label.textContent = `Your ${planetLabelText(world).name} · Private to you`
    const detail = document.createElement('small')
    detail.textContent = 'Friends can join by link'
    detail.id = `twin-invite-${world.id}`
    caption.append(label, detail)
    button.append(caption)
    button.setAttribute('aria-labelledby', label.id)
    button.setAttribute('aria-describedby', detail.id)
    button.title = detail.textContent
    const options = { signal: this.abort.signal }
    button.addEventListener('click', () => this.actOnTwin(world.id, 'private'), options)
    button.addEventListener('focus', () => this.galaxy?.refreshCaptions(), options)
    this.chipSizes.observe(button)
    this.chipSizes.observe(caption)
    for (const row of caption.children) this.chipSizes.observe(row)
    return button
  }

  private updateTwinPresence(values: Populations): void {
    for (const world of this.galaxyWorlds) {
      const chip = this.galaxyChips.get(world.id)
      const count = chip?.querySelector('.galaxy-population')
      if (!chip || !count) continue
      const value = values.get(world.recipe ?? world.id) ?? null
      const detail = populationLabel(value)
      const text = value ? (value.active ? activePlayersLabel(value.active) : '') : detail
      if (count.textContent !== text) count.textContent = text
      const spoken = document.getElementById(`twin-count-${world.id}`)
      if (spoken && spoken.textContent !== detail) spoken.textContent = detail
      chip.title = detail
      this.labelCaption(chip, this.galaxyCaptionText(world))
    }
  }

  private installTwinChooser(): void {
    const chooser = this.twinChooser = document.createElement('dialog')
    chooser.className = 'galaxy-twin-chooser modal-card wi-glass'
    chooser.setAttribute('aria-labelledby', 'twin-chooser-title')
    chooser.innerHTML = `<header><h2 id="twin-chooser-title"></h2><button type="button" class="card-close" aria-label="Close">${CARD_CLOSE}</button></header>
      <div class="galaxy-twin-actions">
        <button type="button" data-action="public">Join public</button>
        <button type="button" data-action="private">Enter private</button>
      </div>`
    const options = { signal: this.abort.signal }
    chooser.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest('button') : null
      if (!button) return
      const action = button.dataset.action
      const id = this.twinChooserWorld
      if (id && (action === 'public' || action === 'private')) this.actOnTwin(id, action)
      else this.closeTwinChooser(true)
    }, options)
    chooser.addEventListener('cancel', event => { event.preventDefault(); this.closeTwinChooser(true) }, options)
    this.overlay.append(chooser)
  }

  private actOnTwin(id: string, action: TwinAction): void {
    if (!this.menuVisible || !this.element.classList.contains('galaxy-open') || this.overlay.inert
      || this.transitioning || this.inviteOpen || this.lobbySheets.some(sheet => sheet.isOpen)) return
    const world = this.galaxyWorlds.find(world => world.id === id)
    if (!world || world.forming) return
    if (action === 'choose') {
      const chooser = this.twinChooser
      if (!chooser || chooser.open) return
      this.twinChooserWorld = id
      this.twinChooserOpener = this.galaxyChips.get(id)
      this.biomeBanner?.close(false)
      chooser.querySelector('h2')!.textContent = `How do you want to play ${planetLabelText(world).name}?`
      if (this.galaxy) this.galaxy.backdrop = SHEET_BACKDROP
      chooser.showModal()
      appearModal(chooser, { shell: this.element, key: 'twin-chooser' })
      this.twinPadButtons = this.readTwinPad()
      chooser.querySelector<HTMLButtonElement>('[data-action=public]')?.focus()
      return
    }
    this.closeTwinChooser()
    if (action === 'public') {
      if (this.galaxy) this.galaxy.activate(id)
      else this.activateGalaxyWorld(world, this.galaxyChips.get(id))
    }
    else {
      const recipe = world.recipe ?? world.id
      const privateId = `${id}:private`
      const opener = document.activeElement === this.galaxyWorldKeys.get(privateId)
        ? this.galaxyWorldKeys.get(privateId) : this.galaxyChips.get(privateId)
      this.openDestinationBanner({
        id: privateId, recipe, name: `Your ${planetLabelText(world).name}`, detail: 'Private to you · Friends can join by link', opener,
        enter: () => this.onPrivateTwin?.(recipe, freshAlpineWorldCode(twinWorldCode(recipe, world.seed, world.nameSeed))),
      })
    }
  }

  private closeTwinChooser(restoreFocus = false): void {
    if (!this.twinChooser?.open) return
    const opener = this.twinChooserOpener
    if (restoreFocus) dissolveModalOut(this.twinChooser, { shell: this.element, key: 'twin-chooser' })
    else cancelModalDissolve(this.twinChooser, 'twin-chooser')
    this.twinChooser.close()
    this.twinChooserWorld = undefined
    this.twinChooserOpener = undefined
    if (this.galaxy) this.galaxy.backdrop = 1
    if (restoreFocus && opener?.tabIndex === 0 && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
  }

  /** The existing caption buttons keep their world actions and keyboard access during an outage. */
  private showLobbyRecovery(reason?: LobbyFailure): void {
    const labels = this.element.querySelector<HTMLElement>('.galaxy-labels')!
    if (!reason && !this.element.classList.contains('galaxy-flat')) return
    this.element.classList.toggle('galaxy-flat', !!reason)
    labels.classList.toggle('modal-card', !!reason)
    if (!reason) {
      this.overlay.querySelector('.recovery-sky')?.remove()
      labels.querySelector('.lobby-recovery')?.remove()
      labels.setAttribute('aria-label', 'Worlds. Drag to look around.')
      return
    }
    if (!labels.querySelector('.lobby-recovery')) {
      // Use the same seeded stars as Keep Mira. No GPU context or network request.
      this.overlay.insertAdjacentHTML('afterbegin', `<svg class="recovery-sky" aria-hidden="true" viewBox="0 0 1200 900" preserveAspectRatio="xMidYMid slice">${starField(37, 1250, 0, 0, 1200, 900)}</svg>`)
      labels.insertAdjacentHTML('afterbegin', `<div class="lobby-recovery">
        <p role="status"></p>
        <button type="button" class="panel-action is-primary">Retry 3D Lobby</button>
        <span>Or choose a world</span>
      </div>`)
      labels.querySelector('.lobby-recovery button')!.addEventListener('click', () => this.galaxy?.retryLobby())
    }
    labels.querySelector('.lobby-recovery p')!.textContent = reason === 'shader'
      ? 'Your browser couldn’t draw the solar system.'
      : 'Your browser couldn’t start WebGL 2 for the lobby.'
    labels.setAttribute('aria-label', 'Worlds')
    for (const chip of this.galaxyChips.values()) {
      chip.hidden = chip.disabled = false
      chip.classList.remove('is-suppressed', 'is-reflowing', 'is-reanchoring', 'is-card-open')
      chip.tabIndex = 0
    }
    for (const key of this.galaxyWorldKeys.values()) {
      key.disabled = true
      key.tabIndex = -1
    }
  }

  private twinControls(): HTMLButtonElement[] {
    const root = this.twinChooser?.open ? this.twinChooser : this.overlay.querySelector('.galaxy-labels')!
    return [...root.querySelectorAll('button')].filter(button => !button.disabled && button.tabIndex >= 0 && !button.closest('[hidden], [inert]'))
  }

  private focusTwinControl(controls: HTMLButtonElement[], direction: -1 | 1): void {
    const index = controls.findIndex(control => control === document.activeElement)
    controls[nextTwinControl(index, controls.length, direction)]?.focus()
  }

  private readTwinPad(): boolean[] {
    return readGamepads().find(pad => pad?.connected && pad.mapping === 'standard')
      ?.buttons.map(button => button.pressed) ?? []
  }

  private updateTwinController(): void {
    if (!this.menuVisible || document.hidden) { this.twinPadButtons = []; return }
    const buttons = this.readTwinPad()
    const pressed = (index: number) => buttons[index] && !this.twinPadButtons[index]
    const accept = pressed(0), back = pressed(1), privateEntry = pressed(2)
    const next = pressed(13) || pressed(15) || pressed(5)
    const prev = pressed(12) || pressed(14) || pressed(4)
    this.twinPadButtons = buttons
    if (this.overlay.inert || this.transitioning || this.inviteOpen || this.lobbySheets.some(sheet => sheet.isOpen)) return
    if (!this.twinChooser?.open && (!this.element.classList.contains('galaxy-flat') || !this.element.classList.contains('galaxy-open'))) return
    if (back && this.twinChooser?.open) { this.closeTwinChooser(true); return }
    if (!next && !prev && !accept && !privateEntry) return
    if (this.twinChooser?.open) {
      if ((accept || privateEntry) && this.twinChooserWorld) this.actOnTwin(this.twinChooserWorld, accept ? 'public' : 'private')
      return
    }
    const controls = this.twinControls()
    const worlds = controls.filter(control => control.dataset.world)
    const focused = controls.find(control => control === document.activeElement)
    const id = focused?.dataset.world ?? focused?.dataset.twinFor
    if (next || prev) {
      const index = worlds.findIndex(control => control.dataset.world === id)
      worlds[nextTwinControl(index, worlds.length, next ? 1 : -1)]?.focus()
    } else {
      const selected = id ?? worlds[0]?.dataset.world
      if (selected) this.actOnTwin(selected, accept ? 'public' : 'private')
    }
  }

  private startGalaxy(): void {
    const current = currentPlanet().id, labels = this.element.querySelector<HTMLElement>('.galaxy-labels')!
    // Every planet recipe, up to the galaxy's limit with room for Custom. In development,
    // ?worlds=N repeats the recipes to rehearse a crowded system before new ones land.
    const rehearse = import.meta.env.DEV ? Number(new URLSearchParams(location.search).get('worlds')) || 0 : 0
    const orbitPlanets = lobbyOrbitPlanets()
    const recipes = Array.from({ length: Math.max(orbitPlanets.length, rehearse - 1) }, (_, i) => ({ recipe: orbitPlanets[i % orbitPlanets.length], copy: Math.floor(i / orbitPlanets.length) })).slice(0, GALAXY_MAX - 1)
    const worlds: GalaxyWorld[] = recipes.map(({ recipe, copy }) => {
      const own = recipe.id === current && !isDefaultRoom(this.room)
      const pair = copy ? { seed: randomSeed(), nameSeed: randomNameSeed() }
        : own ? { seed: worldSeed.value, nameSeed: worldNameSeed.value } : this.previews.get(publicRoomFor(recipe.id))
      return {
        id: copy ? `${recipe.id}~${copy}` : recipe.id, recipe: recipe.id, label: copy ? `${recipe.label} ${copy + 1}` : recipe.label,
        land: recipe.swatch[0], sea: recipe.swatch[1], glow: recipe.values['world.seaKind'] === 0, ...pair,
      }
    })
    // The custom planet is a world still forming: tap it to shape it with the sliders.
    // Hidden for now (see OFFER_CUSTOM_PLANET): the lobby offers planets only.
    if (OFFER_CUSTOM_PLANET) worlds.push({ id: 'custom', label: 'Custom', land: 0x31507a, sea: 0x0a1630, glow: false, seed: 7, forming: true })
    const chips = this.galaxyChips, keys = this.galaxyWorldKeys
    const ring = document.createElement('span')
    ring.className = 'galaxy-world-focus-ring'
    ring.setAttribute('aria-hidden', 'true')
    ring.hidden = true
    labels.append(ring)
    let focusedKey: HTMLButtonElement | undefined
    let projected: readonly LabelPlace[] = []
    const sunKey = document.createElement('button')
    sunKey.type = 'button'
    sunKey.className = 'galaxy-world-key'
    sunKey.setAttribute('aria-haspopup', 'dialog')
    sunKey.textContent = 'Enter SolarForge'
    sunKey.hidden = sunKey.disabled = !hasCreatorAccess()
    sunKey.addEventListener('click', () => this.galaxy?.activate('sun'))
    sunKey.addEventListener('focus', () => { focusedKey = sunKey; updateRing() })
    sunKey.addEventListener('blur', () => { focusedKey = undefined; ring.hidden = true })
    labels.append(sunKey)
    let pointingSun = false
    const updateRing = () => {
      const sun = this.galaxy?.sunScreen
      if (sun && !sunKey.disabled && (focusedKey === sunKey || (!focusedKey && pointingSun))) {
        ring.style.translate = `${sun.x}px ${sun.y}px`
        ring.style.setProperty('--world-focus-diameter', `${2 * sun.radius + 12}px`)
        ring.classList.add('sun')
        ring.hidden = false
        return
      }
      ring.classList.remove('sun')
      const place = focusedKey && projected.find(place => place.id === focusedKey?.dataset.world)
      if (!place?.visible || !sun || place.x < 0 || place.x >= innerWidth || place.y < 0 || place.y >= innerHeight) {
        ring.hidden = true
        return
      }
      const publicPlaces = projected.filter(p => !p.id.endsWith(':private'))
      if (!place.id.endsWith(':private') && pickLobbyTarget(publicPlaces, sun, place.x, place.y, 0) !== place.id) {
        ring.hidden = true
        return
      }
      ring.style.translate = `${place.x}px ${place.y}px`
      ring.style.setProperty('--world-focus-diameter', `${Math.max(20, 2 * place.radius + 8)}px`)
      ring.hidden = false
    }
    const syncSunHover = () => {
      const canvas = this.galaxy?.canvas
      const active = pointingSun && !sunKey.disabled
      if (canvas) {
        if (active) canvas.title = 'SolarForge'
        else canvas.removeAttribute('title')
      }
      this.overlay.classList.toggle('pointing-sun', active)
      updateRing()
    }
    const syncSunAccess = () => {
      sunKey.hidden = sunKey.disabled = !hasCreatorAccess()
      syncSunHover()
    }
    window.addEventListener(CREATOR_KEY_EVENT, syncSunAccess, { signal: this.abort.signal })
    window.addEventListener(VEHICLE_ACCESS_EVENT, syncSunAccess, { signal: this.abort.signal })
    // `line` and `lines` are the name's hidden twin (writeCaptionName): in one line, and in two.
    const rows = new Map<string, { name: HTMLElement; biome: HTMLElement; count: HTMLElement | null; moon: boolean; line?: HTMLElement; lines?: readonly [HTMLElement, HTMLElement] }>()
    this.galaxyWorlds = worlds
    if (this.twins) {
      this.element.classList.add('lobby-twins')
      this.installTwinChooser()
    }
    const installCaption = (world: GalaxyWorld) => {
      // A globe names its biome. The directory names the individual worlds in it.
      const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'galaxy-label'; chip.dataset.world = world.id
      chip.addEventListener('transitionend', event => {
        if (event.target === chip && event.propertyName === 'opacity') chip.classList.remove('is-caption-arriving')
      })
      // A live caption becomes interactive once its first placement succeeds.
      chip.disabled = true
      this.chipSizes.observe(chip)
      chip.innerHTML = '<span class="galaxy-caption-text"><strong></strong><small class="galaxy-biome"></small></span>'
      const caption = chip.firstElementChild!
      this.chipSizes.observe(caption)
      const text = this.galaxyCaptionText(world), name = chip.querySelector('strong')!, biome = chip.querySelector('small')!
      writeCaptionName(chip, text.name); biome.textContent = text.biome
      let count: HTMLElement | null = null
      // A whisper of the planet's own colour in the near-white type.
      if (!world.forming) chip.style.setProperty('--caption-tint', plateTint(world.recipe ?? world.id.split('~')[0]))
      chip.style.setProperty('--caption-accent', captionAccent(world))
      if (world.id !== 'custom') { count = document.createElement('small'); count.className = 'galaxy-population'; caption.append(count) }
      if (!world.forming) chip.title = `A day lasts ${formatDayLength(planetDayLength(world.recipe ?? world.id))}.`
      if (this.twins && !world.forming) {
        name.id = `twin-world-${world.id}`
        biome.textContent = '· Public and shared'
        biome.id = `twin-public-${world.id}`
        const spoken = document.createElement('span')
        spoken.hidden = true
        spoken.id = `twin-count-${world.id}`
        spoken.textContent = count!.textContent = chip.title = populationLabel(null)
        chip.append(spoken)
        chip.setAttribute('aria-labelledby', `${name.id} ${biome.id} ${spoken.id}`)
      }
      const key = document.createElement('button')
      key.type = 'button'; key.className = 'galaxy-world-key'; key.dataset.world = world.id
      key.disabled = true; key.tabIndex = -1
      if (!world.forming) {
        key.setAttribute('aria-haspopup', 'dialog')
        chip.setAttribute('aria-haspopup', 'dialog')
      }
      key.addEventListener('click', () => this.galaxy?.activate(world.id))
      key.addEventListener('focus', () => { focusedKey = key; updateRing() })
      key.addEventListener('blur', () => {
        focusedKey = undefined
        ring.hidden = true
        if (!chip.disabled) {
          key.disabled = true; key.tabIndex = -1
          chip.tabIndex = 0
        }
      })
      keys.set(world.id, key)
      this.labelCaption(chip, text)
      const moon = planetById(world.recipe ?? world.id)?.body?.parent
      const [line, ...lines] = chip.querySelectorAll<HTMLElement>(':scope > .galaxy-name-lines > .galaxy-name-line')
      rows.set(world.id, { name, biome, count, moon: !!moon, line, lines: lines as [HTMLElement, HTMLElement] })
      for (const row of caption.children) this.chipSizes.observe(row)
      for (const twin of [line, ...lines]) this.chipSizes.observe(twin)
      chip.addEventListener('click', event => {
        // Galaxy handles pointer gestures, including drags that begin on a caption.
        if (event.detail === 0 || !this.galaxy?.live) {
          if (this.galaxy) this.galaxy.activate(world.id)
          else this.activateGalaxyWorld(world, chip)
        }
      })
      labels.append(chip, key); chips.set(world.id, chip)
      if (this.twins && !world.forming && world.id === world.recipe) {
        const privateId = `${world.id}:private`
        const privateCaption = this.makePrivateTwinCaption(world)
        const privateKey = document.createElement('button')
        privateKey.type = 'button'; privateKey.className = 'galaxy-world-key'; privateKey.dataset.world = privateId
        privateKey.setAttribute('aria-haspopup', 'dialog')
        privateKey.disabled = true; privateKey.tabIndex = -1
        const privateLabel = `Your ${text.name} · Private to you`
        privateKey.textContent = privateLabel
        privateKey.setAttribute('aria-label', `${privateLabel}, Friends can join by link`)
        privateKey.addEventListener('click', () => this.actOnTwin(world.id, 'private'))
        privateKey.addEventListener('focus', () => { focusedKey = privateKey; updateRing() })
        privateKey.addEventListener('blur', () => {
          focusedKey = undefined
          ring.hidden = true
          if (!privateCaption.disabled) {
            privateKey.disabled = true; privateKey.tabIndex = -1
            privateCaption.tabIndex = 0
          }
        })
        keys.set(privateId, privateKey)
        rows.set(privateId, { name: privateCaption.querySelector('strong')!, biome: privateCaption.querySelector('small')!, count: null, moon: false })
        labels.append(privateCaption, privateKey)
        chips.set(privateId, privateCaption)
      }
    }
    for (const world of worlds) installCaption(world)
    const updatePublicPresence = (values: Populations, total: LobbyPopulationSnapshot | null) => {
      this.lobbyTotals.setPopulation(total)
      if (this.twins) { this.updateTwinPresence(values); return }
      for (const world of worlds) {
        if (world.forming || world.id === 'custom') continue
        const chip = chips.get(world.id)!, value = values.get(world.recipe ?? world.id) ?? null
        const text = value && value.active > 0 ? activePlayersLabel(value.active) : ''
        const count = chip.querySelector('.galaxy-population')!
        if (count.textContent !== text) count.textContent = text
        chip.title = `${populationLabel(value)}. A day lasts ${formatDayLength(planetDayLength(world.recipe ?? world.id))}.`
        this.labelCaption(chip, this.galaxyCaptionText(world))
      }
    }
    this.directoryFeed?.setActive(false)
    this.directoryFeed = new PublicDirectoryFeed(summary => {
      if (!summary || this.dropping) return
      this.previews.update(summary)
      this.paintPublicPreviews()
      this.biomeBanner?.nameMeet()
    })
    this.abort.signal.addEventListener('abort', () => { this.directoryFeed?.setActive(false); clearTimeout(this.previewExpiry) }, { once: true })
    let redrawClosedBanner: (() => void) | undefined
    const banner = this.biomeBanner = new BiomeBanner(this.overlay, this.abort.signal, {
      deferHologram: this.straightIn,
      // The drawn logo's height, from the box its last frame projected (Distance included); none while hidden.
      markHeight: () => this.galaxy?.markShown ? this.galaxy.wordmarkScreenBox()?.height : undefined,
      name: row => this.publicPlanetName(row),
      guest: recipe => this.linkGuest?.(recipe),
      meetOnly: () => this.linkYeti,
      meetLabel: recipe => this.linkCta?.(recipe),
      meetName: (recipe, rows) => {
        const base = publicRoomFor(recipe), slot = linkedPublicSlot(base, rows, MEET_ROOM_SOFT_CAP)
        const targetRoom = publicRoomId(base, slot)
        const row = rows.find(row => row.room === targetRoom)
        if (slot === 1 && row?.seed !== undefined && row.nameSeed !== undefined) {
          this.previews.show(base, { seed: row.seed, nameSeed: row.nameSeed })
          this.paintPublicPreviews()
        }
        if (row) return this.publicPlanetName(row)
        const pair = this.previews.get(targetRoom)
        return worldName(pair.nameSeed, pair.seed)
      },
      onRows: (recipe, rows) => {
        const selected = this.selectedBiome
        if (selected?.recipe !== recipe) return
        const preview = worlds.find(world => world.id === recipe)
        if (!preview) return
        const avoid = this.biomeAvoidNames(recipe, rows)
        const proposalCore = worldNameCore(selected.proposal.name)
        const collides = avoid.some(name => name === selected.proposal.name || worldNameCore(name) === proposalCore)
        if (!collides) return
        selected.proposal = proposeNewWorld(preview, undefined, undefined, selected.proposal, avoid)
        banner.setSuggestedName(selected.proposal.name)
      },
      meet: recipe => { if (!this.openingPublicWorld) void this.enterPublicInstance({ room: publicRoomFor(recipe), recipeId: recipe, slot: 1, joinable: true }, true) },
      enter: row => { if (!this.openingPublicWorld) void this.enterPublicInstance(row) },
      villageName: recipe => { const village = this.villages.of(recipe); return village && savedName(village) },
      village: (recipe, rows) => {
        const village = this.villages.of(recipe)
        if (!village || this.openingPublicWorld) return
        // Friends may be there still: with them, and not in a copy of it.
        const there = rows.find(row => row.recipeId === recipe && row.seed === village.seed && rankedRoomJoinable(row))
        if (there) void this.enterPublicInstance(there)
        else void this.enterSavedWorld(village, this.villages)
      },
      newWorld: recipe => {
        const selected = this.selectedBiome
        if (selected?.recipe !== recipe || !banner.open || !this.publicDirectoryVisible() ||
          !this.onNewWorldForMe || this.openingPublicWorld || this.biomeEntryPending) return
        const stillSelected = () => this.selectedBiome === selected && banner.open && this.publicDirectoryVisible()
        this.unlockAudio()
        const open = () => {
          if (!stillSelected() || !this.onNewWorldForMe || this.openingPublicWorld) return
          this.openingPublicWorld = true
          void this.onNewWorldForMe(recipe, selected.proposal, stillSelected,
            world => this.enterClaimedPublicWorld(recipe, world)).catch(error => {
            if (!stillSelected()) return
            if (error instanceof PublicWorldError && (error.code === 'proposal-conflict' || error.code === 'attempt-mismatch')) {
              const preview = worlds.find(world => world.id === recipe)
              if (preview) {
                selected.proposal = proposeNewWorld(preview, undefined, undefined, selected.proposal, this.biomeAvoidNames(recipe))
                banner.show(recipe, undefined, selected.proposal.name)
                this.refreshOpenBiomeBanner?.()
                this.say('That suggestion is already in use. A new one is ready.')
                return
              }
            }
            if (error instanceof PublicWorldError && error.code === 'capacity') {
              this.say('This biome has no room for a new public world right now.')
              return
            }
            // Backend is offline, unreachable, or broken: never trap the player in the lobby (#1332).
            return this.enterOfflineSoloWorld(recipe, selected.proposal)
          }).finally(() => { this.openingPublicWorld = false })
        }
        if (this.deferEntry?.(open)) this.chooseFirst()
        else open()
      },
      close: () => {
        this.biomeEntryPending?.abort()
        this.biomeEntryPending = undefined
        this.selectedBiome = undefined
        this.trackBiomeSelection()
        this.galaxy?.selectBiome(undefined)
        redrawClosedBanner?.()
      },
    })
    this.trackBiomeSelection()
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) banner.close(false)
      else this.paintPublicPreviews()
    }, { signal: this.abort.signal })
    // Safe areas in a home-screen app, measured once per resize.
    let safeEdges: { top: number; right: number } | undefined
    const safeArea = () => {
      if (!safeEdges) {
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;top:0;height:env(safe-area-inset-top,0px);width:env(safe-area-inset-right,0px);visibility:hidden;pointer-events:none'
        document.body.append(probe)
        const { width, height } = probe.getBoundingClientRect()
        safeEdges = { top: height, right: width }
        probe.remove()
      }
      return safeEdges
    }
    const safeTop = () => safeArea().top
    window.addEventListener('resize', () => { safeEdges = undefined }, { signal: this.abort.signal })
    const brand = this.element.querySelector<HTMLElement>('.lobby-brand')!
    const nav = this.element.querySelector<HTMLElement>('.galaxy-links')!
    // A link can still name a retired world. Enter it directly because it has no globe to descend to.
    if (!this.started && LOBBY_ORBIT_HIDDEN.has(current)) {
      const enter = document.createElement('button')
      enter.type = 'button'
      enter.className = 'galaxy-linked-entry'
      // Name the world the player will be in, with its region for a merged world (#1093).
      enter.textContent = `Enter ${BIOME_CHOICE_NAMES[RECIPE_IDS.indexOf(current as RecipeId)] ?? currentPlanet().label}`
      enter.addEventListener('click', () => this.play(), { signal: this.abort.signal })
      nav.append(enter)
      nav.hidden = false
    }
    const coarsePointer = this.mqCoarse
    const dock = this.lobbySettings.dock
    const dockUI = labels.parentElement
    const controls = [this.lobbySettings.menuPanel, this.lobbySettings.versionDock, this.updateNotice.banner, this.mobileNudge.element, nav, banner.element, this.element.querySelector<HTMLElement>('.galaxy-totals-footer')!]
    let settings: HTMLElement | null = null, measureFrame = 0
    let space: CaptionSpace | undefined, overviewDock: ScreenBox | undefined
    let bannerTop: number | undefined
    let compactLandscape: ReturnType<typeof compactLandscapeSky>
    let landscapeSky: ReturnType<typeof compactLandscapeSky>
    let landscapeMetrics: { width: number; height: number; scale: number } | undefined
    let wordmarkAnchor: number | undefined
    let cachedLogoBox: { x: number; y: number; width: number; height: number } | null = null
    const applyLandscapeLayout = () => {
      if (this.mqShortLandscape.matches && landscapeMetrics) {
        const next = shortLandscapeLayout(
          landscapeMetrics.width,
          landscapeMetrics.height,
          landscapeMetrics.scale,
          compactLandscape,
          Boolean(this.selectedBiome || banner.open),
        )
        landscapeSky = next.sky
        if (next.skyCenterPx !== undefined) this.overlay.style.setProperty('--lobby-landscape-sky-x', `${next.skyCenterPx}px`)
        else this.overlay.style.removeProperty('--lobby-landscape-sky-x')
        this.galaxyFrame = next.frame
      } else {
        landscapeSky = undefined
        this.overlay.style.removeProperty('--lobby-landscape-sky-x')
        this.galaxyFrame = undefined
      }
      cachedLogoBox = null
    }
    this.syncLandscapeLayout = applyLandscapeLayout
    // The open card sits centred in the free band below the scene (#747). The lift is held while
    // the card stays open: it is set when the lobby reports where its scene ends, never from the
    // card's own size changing, so new rows grow the card in place instead of moving it.
    let sceneBottom: number | undefined, cardLift = 0, cardFrame = 0, cardShrinkOnly = false
    const setCardLift = (lift: number) => {
      if (Math.abs(lift - cardLift) < 2 && !(lift === 0 && cardLift !== 0)) return
      cardLift = lift
      if (lift) banner.element.style.setProperty('--planet-card-lift', `${lift}px`)
      else banner.element.style.removeProperty('--planet-card-lift')
    }
    const centreCard = () => {
      cardFrame = 0
      const shrinkOnly = cardShrinkOnly
      cardShrinkOnly = false
      if (!banner.open || landscapeSky || sceneBottom === undefined) { setCardLift(0); return }
      const layer = labels.getBoundingClientRect(), rect = banner.element.getBoundingClientRect()
      if (!layer.height || !rect.height) return
      // Measured without the current lift: the card's resting bottom edge, as the scene fit sees it.
      const restingBottom = rect.bottom - layer.top + cardLift
      const lift = Math.max(0, Math.floor((restingBottom - (sceneBottom + 12) - rect.height) / 2))
      // The card's own growth (new rows) may only lower the lift, so it never rises into the scene.
      setCardLift(shrinkOnly ? Math.min(lift, cardLift) : lift)
    }
    const queueCentreCard = (shrinkOnly: boolean) => {
      cardShrinkOnly = cardFrame ? cardShrinkOnly && shrinkOnly : shrinkOnly
      if (!cardFrame) cardFrame = requestAnimationFrame(centreCard)
    }
    // The card's size changing, and the screen's (a turn to landscape onto the side rail).
    const cardResize = new ResizeObserver(entries => {
      if (!banner.open || sceneBottom === undefined) return
      queueCentreCard(entries.every(entry => entry.target === banner.element))
    })
    cardResize.observe(banner.element); cardResize.observe(labels)
    this.abort.signal.addEventListener('abort', () => { cancelAnimationFrame(cardFrame); cardFrame = 0; cardResize.disconnect() }, { once: true })
    const measure = (immediate = false) => {
      if (measureFrame && !immediate) return
      const read = () => {
        measureFrame = 0
        const layer = labels.getBoundingClientRect()
        if (!layer.width || !layer.height) { space = overviewDock = undefined; bannerTop = undefined; return }
        const edges = safeArea()
        compactLandscape = compactLandscapeSky(layer.width, layer.height, coarsePointer.matches, edges.top, edges.right)
        if (compactLandscape) {
          const clearTop = Math.max(safeTop() + 10, this.updateBand())
          this.element.style.setProperty('--lobby-compact-clear-top', `${clearTop}px`)
        } else this.element.style.removeProperty('--lobby-compact-clear-top')
        const blockers: ScreenBox[] = []
        // Both the caption planner and GPU avoidance use the same occupied dock.
        // Measure the actual controls, including the quick controls above the stack.
        const dockButtons = banner.open || dock.parentElement !== dockUI
          ? [] : Array.from(dock.querySelectorAll('button')).filter(button =>
            !button.closest('.lobby-menu-panel') && getComputedStyle(button).visibility === 'visible')
        const occupied = dockButtonBounds(dockButtons.map(button => button.getBoundingClientRect()))
        overviewDock = occupied && {
          left: occupied.left - layer.left, top: occupied.top - layer.top,
          right: occupied.right - layer.left, bottom: occupied.bottom - layer.top,
        }
        if (overviewDock) blockers.push(overviewDock)
        bannerTop = undefined
        for (const control of settings ? [...controls, settings] : controls) {
          if (banner.open && control.closest(BIOME_LOWER_CONTROLS)) continue
          const style = getComputedStyle(control)
          if (style.visibility === 'hidden' || style.display === 'none') continue
          const rect = control.getBoundingClientRect()
          if (!rect.width || !rect.height) continue
          let { left, top, width, height } = rect
          // The fit reads the card's resting edge, not its lifted one, so the two never chase.
          if (control === banner.element && banner.open) bannerTop = top - layer.top + cardLift
          if (control === settings) {
            // The settings card scales down around its foot while entering or leaving.
            // Reserve its open bounds through the entire animation.
            width = control.offsetWidth; height = control.offsetHeight
            const [x, y] = getComputedStyle(control).transformOrigin.split(' ').map(parseFloat)
            if (width && height) {
              left -= (1 - rect.width / width) * x
              top -= (1 - rect.height / height) * y
            }
          }
          const box = { left: left - layer.left, top: top - layer.top, right: left + width - layer.left, bottom: top + height - layer.top }
          blockers.push(box)
        }
        space = { width: layer.width, height: layer.height, blockers }
        this.brandBottom = brand.getBoundingClientRect().bottom
        if (this.mqShortLandscape.matches) {
          // In landscape the controls stand beside the scene. Keep its full height below the mark.
          this.linksTop = innerHeight - 8
          const top = this.brandBottom + 4
          const scale = 1.5 * (this.linksTop - top) / innerHeight
          landscapeMetrics = { width: layer.width, height: layer.height, scale }
        } else {
          const navTop = nav.getBoundingClientRect().top
          landscapeMetrics = undefined
          this.linksTop = navTop > innerHeight / 2 ? navTop - 24 : innerHeight - 152
        }
        applyLandscapeLayout()
        this.element.style.setProperty('--lobby-footer-space', `${innerHeight - this.linksTop}px`)
        this.galaxy?.refreshCaptions()
      }
      if (immediate) {
        cancelAnimationFrame(measureFrame)
        read()
      } else measureFrame = requestAnimationFrame(read)
    }
    const reducedBannerGalaxy = () => {
      if (!this.mqReduced.matches || !this.galaxy?.live || document.hidden || this.overlay.inert || this.dropping) return
      return this.galaxy
    }
    redrawClosedBanner = () => {
      const galaxy = reducedBannerGalaxy()
      if (!galaxy) { measure(); return }
      measure(true)
      galaxy.redrawNow()
    }
    this.refreshOpenBiomeBanner = () => {
      const galaxy = reducedBannerGalaxy()
      if (!galaxy) { measure(); return }
      const previousTop = bannerTop, previousSky = landscapeSky
      measure(true)
      if (bannerTop === previousTop && landscapeSky === previousSky) return
      const frames = galaxy.frames
      // If the controller opened the card inside a draw, that draw already sees the new
      // banner top. Otherwise publish the fitted sky and its hit targets before paint.
      queueMicrotask(() => {
        if (banner.open && galaxy === reducedBannerGalaxy() && galaxy.frames === frames) galaxy.redrawNow()
      })
    }
    const logoMark = this.element.querySelector<SVGElement>('.shell-logo')!
    const readLogoBox = () => {
      if (!cachedLogoBox) {
        const box = logoMark.getBoundingClientRect(), host = this.overlay.getBoundingClientRect()
        if (box.width > 0 && box.height > 0) cachedLogoBox = { x: box.x - host.x, y: box.y - host.y, width: box.width, height: box.height }
        else return { x: box.x - host.x, y: box.y - host.y, width: box.width, height: box.height }
      }
      return cachedLogoBox
    }
    const captionSpace = new ResizeObserver(entries => {
      if (banner.open && entries.some(entry => entry.target === banner.element)) this.refreshOpenBiomeBanner?.()
      else measure()
    })
    for (const element of [labels, brand, logoMark, this.overlay, dock, ...controls]) captionSpace.observe(element)
    const captionControls = new MutationObserver(() => {
      const next = this.element.querySelector<HTMLElement>('#lobby-settings')
      if (settings !== next) {
        if (settings) captionSpace.unobserve(settings)
        settings = next
        if (settings) captionSpace.observe(settings)
      }
      measure()
    })
    captionControls.observe(this.element, { childList: true })
    // Visibility and reparenting can change occupied bounds without resizing the dock.
    const dockVisibilityClasses = ['galaxy-open', 'biome-banner-open']
    const dockVisibility = new MutationObserver(records => {
      if (records.some(record => record.target !== this.element || dockVisibilityClasses.some(name =>
        this.element.classList.contains(name) !== (record.oldValue ?? '').split(/\s+/).includes(name)))) measure()
    })
    dockVisibility.observe(this.element, { attributes: true, attributeFilter: ['class'], attributeOldValue: true })
    dockVisibility.observe(dock, { attributes: true, attributeFilter: ['class', 'hidden'], childList: true })
    if (dockUI) dockVisibility.observe(dockUI, { attributes: true, attributeFilter: ['hidden', 'inert'], childList: true })
    // The lobby opening hides and reveals the dock without changing its size.
    dockVisibility.observe(document.documentElement, { attributes: true, attributeFilter: ['data-opening'] })
    dock.addEventListener('transitionend', event => { if (event.propertyName === 'visibility') measure() }, { signal: this.abort.signal })
    addEventListener('resize', () => measure(), { signal: this.abort.signal })
    coarsePointer.addEventListener('change', () => measure(), { signal: this.abort.signal })
    this.abort.signal.addEventListener('abort', () => {
      cancelAnimationFrame(measureFrame); captionSpace.disconnect(); captionControls.disconnect(); dockVisibility.disconnect()
      this.syncLandscapeLayout = undefined
    }, { once: true })
    measure()
    type WorldPlaces = Parameters<NonNullable<GalaxyOptions['onLayout']>>[0]
    let basePlaces: WorldPlaces = [], chosenWorld: string | undefined
    const chipStrength = new WeakMap<HTMLButtonElement, string>()
    const chipScale = new WeakMap<HTMLButtonElement, string>()
    const layoutGalaxyCaptions = (
      basePlaces: WorldPlaces,
      chosen: string | undefined,
      twins: Parameters<NonNullable<GalaxyOptions['onTwinLayout']>>[0],
    ) => {
      if (this.twins && !this.galaxy?.live) return
      const places: WorldPlaces = this.twins ? [...basePlaces, ...twins.flatMap(twin => {
        const base = basePlaces.find(place => place.id === twin.id)
        const id = `${twin.id}:private`
        return base && chips.has(id) ? [{ ...base, ...twin, id, depth: base.depth + 1e-3 }] : []
      })] : basePlaces
      projected = places
      // Snapshot viewport dimensions once before any DOM style/class writes so computeAt never
      // triggers repeated Blink viewport/style checks mid-frame.
      const viewW = innerWidth, viewH = innerHeight
      if (!space) return
      const scene = this.galaxy
      const vectorBox = cachedLogoBox
      const mark = scene?.markShown
        ? scene.wordmarkScreenBox()
        : !this.element.classList.contains('has-animated-logo') && vectorBox && wordmarkAnchor !== undefined
          ? { ...vectorBox, y: wordmarkAnchor - vectorBox.height / 2 }
          : null
      const activeSpace = mark ? {
        ...space,
        blockers: [...space.blockers, { left: mark.x, top: mark.y, right: mark.x + mark.width, bottom: mark.y + mark.height }],
      } : space
      const current = currentPlanet().id, short = Math.min(viewW, viewH)
      // Quieter with distance, a step brighter for the world in play (v26.11.2504's strength).
      let near = Infinity, far = -Infinity
      for (let i = 0; i < places.length; i++) {
        const p = places[i]
        if (!p.visible) continue
        if (p.depth < near) near = p.depth
        if (p.depth > far) far = p.depth
      }
      const sun = this.galaxy?.sunScreen
      const visible = new Set<string>()
      const now = performance.now(), still = this.mqReduced.matches || levelNumber(graphicsLevel.value) === 0
      const reserved = this.drawnReservations(now)
      const byId = new Map(places.map(place => [place.id, place]))
      // A planet that leapt (the clock set, a resize, the galaxy reframed) is a teleport, not an
      // orbit: its name goes straight to its new place, with no glide, hold or wait to return.
      const leapt = new Set<string>()
      const leapSq = CAPTION_TELEPORT_PX * CAPTION_TELEPORT_PX
      for (const place of places) {
        const last = this.planetDrawn.get(place.id)
        if (last) {
          const pdx = place.x - last.x, pdy = place.y - last.y
          if (pdx * pdx + pdy * pdy > leapSq) leapt.add(place.id)
          last.x = place.x; last.y = place.y; last.dx = pdx; last.dy = pdy
        } else {
          this.planetDrawn.set(place.id, { x: place.x, y: place.y, dx: 0, dy: 0 })
        }
      }
      const candidateFor = (place: WorldPlaces[number], obstacles: WorldPlaces): CaptionCandidate | undefined => {
        const chip = chips.get(place.id)!
        if (place.visible) visible.add(place.id)
        chip.classList.toggle('is-chosen', place.id === chosen)
        if (place.labelled === false) this.captionUnlabelled.add(place.id)
        if (!place.visible || (chosen && place.id !== chosen) || place.labelled === false) return
        const depth = far > near ? (place.depth - near) / (far - near) : 0
        const strength = (1 - 0.25 * depth + (place.id === current ? 0.2 : 0)).toFixed(2)
        if (chipStrength.get(chip) !== strength) { chipStrength.set(chip, strength); chip.style.setProperty('--caption-strength', strength) }
        const cssScale = captionScale(place.radius, short).toFixed(2)
        const scale = Number(cssScale)
        const row = rows.get(place.id)!
        // Measured on the hidden twin in one line, never on the drawn name, which may be wrapped.
        const name = this.chipSize.get(row.line ?? row.name)
        const biome = row.biome.textContent ? this.chipSize.get(row.biome) : { width: 0, height: 0 }
        if (!name?.width || !name.height || !biome || (row.biome.textContent && (!biome.width || !biome.height))) return
        const count = row.count?.textContent ? this.chipSize.get(row.count) : undefined
        const baseId = this.twins && place.id.endsWith(':private') ? place.id.slice(0, -8) : undefined
        const twinOf = baseId ? byId.get(baseId) : undefined
        // The name's two lines (writeCaptionName): both measured, so it has a word break to wrap at.
        const lineSizes = row.lines?.map(line => this.chipSize.get(line))
        const wrap = lineSizes?.every(size => size?.width && size.height) ? lineSizes as [CaptionSize, CaptionSize] : undefined
        const options = captionOptions(place, { scale, name, biome, count, moon: row.moon, twinOf, wrap }, activeSpace, obstacles, sun)
        if (!options.length) return
        const priority = place.id === chosen ? 4 : chip.classList.contains('is-pointed') ? 3 : chip.contains(document.activeElement) ? 2 : place.id === current || baseId === current ? 1 : 0
        return { id: place.id, options, priority, moon: row.moon }
      }
      const candidates = places.flatMap(place => candidateFor(place, places) ?? [])
      // A caption fading out in place must stay clear of lobby controls and screen edges (and
      // other shown captions via captionOccupied), but crossing the 8 px approach cushion, a
      // passing planet disc, or placeChip's 0.5 px deadband must not cut the 350 ms fade short
      // with an instant snap (lobby-label-motion).
      const oldSafe = (box: ScreenBox) => !captionBlocked(box, activeSpace.blockers, 0) &&
        box.left >= CAPTION_INSET - 0.5 && box.top >= CAPTION_INSET - 0.5 &&
        box.right <= viewW - CAPTION_INSET + 0.5 && box.bottom <= viewH - CAPTION_INSET + 0.5
      const ordered = preferPrevious(candidates, this.captionKeys)
      let layout = captionLayout(ordered, undefined, reserved)
      // Any currently-visible caption about to leave or switch anchors keeps its old drawn box
      // in soft `reserved` while it fades out, so neighbours avoid it whenever another slot exists
      // without ever forcing an unnamed cascade (#1349).
      for (let pass = 0; pass < 2; pass++) {
        let added = false
        for (const [id, chip] of chips) {
          if (reserved.has(id) || chip.hidden || chip.classList.contains('is-suppressed') || chip.classList.contains('is-reflowing')) continue
          const next = layout.get(id)
          let leaving = !next
          if (!leaving && next) {
            const at = this.chipDrawn.get(chip), step = this.planetDrawn.get(id)
            const anchor = { x: (next.box.left + next.box.right) / 2, y: next.box.top }
            const shifted = !!(at && step && Math.hypot(anchor.x - at.x - step.dx, anchor.y - at.y - step.dy) > CAPTION_LOCAL_STEP)
            leaving = leapt.has(id) || shifted || captionNeedsSnap(false, at, anchor, short) || this.captionKeys.get(id) !== captionKey(next)
          }
          if (!leaving) continue
          const box = this.drawnBox(id, chip)
          if (box && oldSafe(box)) { reserved.set(id, box); added = true }
        }
        if (!added) break
        layout = captionLayout(ordered, undefined, reserved)
      }
      const canChoose = !chosen && !this.dropping && !this.overlay.inert && this.element.classList.contains('galaxy-open')
      const hitsReservedFade = (id: string, box: ScreenBox): boolean => {
        for (const [other, rbox] of reserved) if (other !== id && captionBlocked(box, [rbox], 0)) return true
        return this.hitsBlockingReservation(id, box, now, 0)
      }
      const placedChips: { box: ScreenBox }[] = []
      for (const [id, chip] of chips) {
        let placement = layout.get(id)
        const unlabelled = byId.get(id)?.labelled === false
        const fromOpening = !unlabelled && this.captionUnlabelled.delete(id)
        // A hidden name comes back only once its place has stayed free a moment, so a name at
        // the edge of a rule does not blink as the planets orbit (the owner: "graceful motion only").
        if (placement && chip.classList.contains('is-suppressed')) {
          const since = this.captionFree.get(id) ?? now
          this.captionFree.set(id, since)
          if (now - since < CAPTION_SHOW_HOLD_MS && !leapt.has(id) && !fromOpening && !still) {
            const candidate = candidates.find(candidate => candidate.id === id)
            placement = canChoose && candidate && !candidate.moon
              ? compactCaptionReturn(id, candidate.options, layout, box => this.captionOccupied(id, box, undefined, 0))
              : undefined
            if (placement) layout.set(id, placement)
          } else if (this.captionOccupied(id, placement.box, layout) || hitsReservedFade(id, placement.box)) {
            // A neighbour may still be fading at its old anchor.
            placement = undefined
          }
        } else if (placement && chip.hidden && hitsReservedFade(id, placement.box)) {
          placement = undefined
        } else if (!placement) this.captionFree.delete(id)
        const suppressed = !placement
        const own = byId.get(id)
        // Leaving: its drawn box stays reserved while it fades, so nothing lands on it.
        if (suppressed && !chip.classList.contains('is-suppressed') && !chip.hidden) {
          const box = this.drawnBox(id, chip)
          if (box && oldSafe(box) && !this.captionOccupied(id, box, undefined, 0, false, short)) {
            const prev = this.captionReserve.get(id)
            this.captionReserve.set(id, { box, until: prev?.until ?? now + CAPTION_FADE_MS, blockUntil: prev?.blockUntil ?? now + CAPTION_BLOCK_MS, late: prev?.late ?? now + CAPTION_LATE_MS })
          } else if (box) chip.classList.add('is-reanchoring')
          chip.classList.remove('is-reflowing')
          chip.classList.remove('is-caption-arriving')
        }
        const reservedBox = suppressed ? this.captionReserve.get(id)?.box : undefined
        if (reservedBox && !oldSafe(reservedBox)) {
          chip.classList.add('is-reanchoring')
          this.captionReserve.delete(id)
        }
        const key = keys.get(id)!
        // Move focus before hiding its current button. If the caption returns while the
        // fallback has focus, keep that focus until the player leaves the world choice.
        const useKey = canChoose && (suppressed || focusedKey === key)
        if (key.disabled === useKey) key.disabled = !useKey
        const keyTabIndex = useKey ? 0 : -1
        if (key.tabIndex !== keyTabIndex) key.tabIndex = keyTabIndex
        if (suppressed && useKey && document.activeElement === chip) key.focus({ preventScroll: true })
        // Written only on a change: Blink invalidates style for an attribute set to its own value,
        // and the galaxy's next layout read then recalculated every label every frame (50 ms a
        // second of forced layout on a Galaxy Z Fold8, 4 December 2026).
        const returning = !!chip.hidden || chip.classList.contains('is-suppressed')
        const hide = !visible.has(id)
        if (chip.hidden !== hide) chip.hidden = hide
        chip.classList.toggle('is-suppressed', suppressed)
        if (chip.disabled !== suppressed) chip.disabled = suppressed
        const tabIndex = suppressed || useKey ? -1 : 0
        if (chip.tabIndex !== tabIndex) chip.tabIndex = tabIndex
        if (!placement) continue
        const { box } = placement
        const anchor = { x: (box.left + box.right) / 2, y: box.top }
        const drawn = this.chipDrawn.get(chip), step = this.planetDrawn.get(id)
        const shifted = drawn && step && Math.hypot(anchor.x - drawn.x - step.dx, anchor.y - drawn.y - step.dy) > CAPTION_LOCAL_STEP
        const jumped = leapt.has(id) || !!shifted || captionNeedsSnap(false, drawn, anchor, short)
        // If this already-visible caption stayed on its anchor via held-box fallback and its new
        // orbital step would physically enter a still-visible (>= 0.5 opacity) fading neighbour,
        // hold its current clear drawn box until the neighbour fades below half opacity (or fade
        // out cleanly if it cannot stay clear), preventing any >= 0.5 opacity overlap (#1349).
        const hitsBlockingFade = !returning && !fromOpening && !chip.classList.contains('is-reflowing') &&
          hitsReservedFade(id, box)
        if (hitsBlockingFade) {
          const currentDrawn = this.drawnBox(id, chip)
          if (currentDrawn && oldSafe(currentDrawn) && !hitsReservedFade(id, currentDrawn) &&
            !this.captionOccupied(id, currentDrawn, layout, 0, false, short) &&
            !jumped && this.captionKeys.get(id) === captionKey(placement)) {
            placedChips.push({ box: currentDrawn })
            scene?.refreshCaptions()
            continue
          }
        }
        if (this.holdCaption(id, chip, placement, now, returning || fromOpening, jumped || hitsBlockingFade, oldSafe, layout, short)) {
          const held = this.captionReserve.get(id)
          if (held) placedChips.push(held)
          scene?.refreshCaptions()
          continue
        }
        const cssScale = captionScale(own!.radius, short).toFixed(2)
        if (chipScale.get(chip) !== cssScale) { chipScale.set(chip, cssScale); chip.style.setProperty('--caption-scale', cssScale) }
        if (chip.dataset.captionContent !== placement.content) chip.dataset.captionContent = placement.content
        const inline = placement.inline ?? 'center'
        if (chip.dataset.captionInline !== inline) chip.dataset.captionInline = inline
        chip.classList.toggle('is-caption-bottom-aligned', placement.blockEnd === true)
        chip.classList.toggle('is-name-wrapped', placement.wrap === true)
        this.placeChip(chip, anchor.x, anchor.y)
        if (chip.classList.contains('is-reanchoring')) {
          // Apply the destination while invisible before starting the fade there.
          chip.classList.remove('is-caption-arriving')
          void getComputedStyle(chip).opacity
          chip.classList.remove('is-reanchoring')
          chip.classList.add('is-caption-arriving')
        }
        placedChips.push({ box })
      }
      this.savedMoons?.layout(places, { width: viewW, top: this.brandBottom ?? 220, bottom: this.linksTop ?? viewH - 128 },
        !!chosen || this.dropping || this.panels.active !== 'index', activeSpace.blockers, placedChips, sun)
      if (focusedKey || pointingSun) updateRing()
    }
    // Hover previews the planet. Selection always opens BiomeBanner (#1668).
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
    let lobbyVersionDock: HTMLElement | null = null
    const planetCards = this.planetCards = new PlanetTooltip(this.overlay, {
      enabled: () => lobbyPlanetCards.value === true && !this.biomeBanner?.open,
      recipeOf: id => {
        const world = worlds.find(w => w.id === id)
        return world && !world.forming ? world.recipe ?? world.id : undefined
      },
      onShown: shownId => {
        for (const [key, chip] of chips) chip.classList.toggle('is-card-open', key === shownId)
      },
      descending: () => this.dropping || this.element.classList.contains('is-descending') || this.element.classList.contains('is-entry-warp'),
      coarse: () => this.isMobileDevice || coarsePointer.matches,
      reducedMotion: () => reducedMotion.matches || !this.galaxy?.live || this.panels.active !== 'index',
      // Clear top banners (home screen prompt, update notice, safe area).
      topInset: () => {
        const o = this.overlay.getBoundingClientRect()
        const safe = safeTop()
        let top = Math.max(CARD_MARGIN, safe + CARD_MARGIN)
        const band = this.updateBand()
        if (band > top) top = band
        const nudge = this.mobileNudge.element
        const nudgeReserve = Math.ceil(Math.max(CARD_MARGIN, safe) + 64 + CARD_MARGIN)
        if (!nudge.hidden) {
          const r = nudge.getBoundingClientRect()
          if (r.height > 0) top = Math.max(top, Math.ceil(r.bottom - o.top) + CARD_MARGIN, nudgeReserve)
        } else if (this.mobileNudge.pending) {
          top = Math.max(top, nudgeReserve)
        }
        return top
      },
      onCardRect: rect => {
        if (!rect) { this.element.classList.remove('card-over-version'); return }
        const dock = lobbyVersionDock ??= this.element.querySelector<HTMLElement>('.galaxy-ui > .lobby-version-dock')
        if (!dock || dock.hidden) { this.element.classList.remove('card-over-version'); return }
        const d = dock.getBoundingClientRect(), o = this.overlay.getBoundingClientRect()
        const box = d.width > 0 && d.height > 0 ? { x: d.left - o.left, y: d.top - o.top, width: d.width, height: d.height } : undefined
        this.element.classList.toggle('card-over-version', cardCovers(rect, rect, box))
      },
    })
    this.galaxy = new Galaxy(this.overlay, {
      worlds,
      ...(this.twins ? {
        twins: true,
        onTwinAction: (id, action) => this.actOnTwin(id, action),
        onTwinLayout: twinPlaces => {
          layoutGalaxyCaptions(basePlaces, chosenWorld, twinPlaces)
          planetCards.layout(basePlaces, chosenWorld)
        },
      } satisfies Pick<GalaxyOptions, 'twins' | 'onTwinAction' | 'onTwinLayout'> : {}),
      logo: () => ({ box: readLogoBox(), level: levelNumber(qualityParam.value) }),
      quality: () => lobbyQualityPolicy(levelNumber(qualityParam.value), this.hostThermal, this.isMobileDevice, thermalGuard.value),
      // With a lobby sheet open, raise the name to the top of the screen (clear of any notch or
      // safe area) on every viewport so the sheet contents scroll freely below it.
      safeTop,
      bannerTop: () => bannerTop,
      bannerDrawnTop: () => bannerTop === undefined ? undefined : bannerTop - cardLift,
      measureOpenBannerOnResize: (rotated = false) => {
        if (!banner.open && !rotated) return false
        safeEdges = undefined
        measure(true)
        return true
      },
      landscapeSky: () => landscapeSky,
      overviewBlockers: () => space?.blockers,
      overviewDock: () => overviewDock,
      onSceneBottom: y => {
        sceneBottom = y
        if (y === undefined) { setCardLift(0); return }
        queueCentreCard(false)
      },
      onWordmarkAnchor: y => {
        const next = Math.round(y * 4) / 4
        if (next === wordmarkAnchor) return
        wordmarkAnchor = next
        this.overlay.style.setProperty('--lobby-wordmark-center', `${next}px`)
      },
      liftTop: () => safeTop() + 12,
      presenceVisible: () => this.lobbyPresenceVisible(),
      onRecovery: reason => this.showLobbyRecovery(reason),
      onPresence: updatePublicPresence,
      onLogo: drawn => this.element.classList.toggle('has-animated-logo', drawn),
      topInset: () => this.updateBand(),
      still: () => levelNumber(graphicsLevel.value) === 0,
      onEmptyTap: () => { if (banner.open) banner.close() },
      onTap: (chosen, pointer = false) => {
        if (this.creationOpen) return true
        if (chosen === 'sun') { this.biomeBanner?.close(false); void this.enterSun(sunKey); return true }
        const world = worlds.find(w => w.id === chosen)
        if (!world) return true
        if (world.forming) { this.biomeBanner?.close(false); return false }
        const key = keys.get(chosen)
        const opener = document.activeElement === key ? key : chips.get(chosen)
        // Only the galaxy's confirmed pointer pick may hold the first card reveal (#747); every other
        // activation (keys, a caption's keyboard click, the gamepad, programmatic) reveals at once.
        this.activateGalaxyWorld(world, opener, pointer)
        return true
      },
      onFocus: id => {
        const chip = chips.get(id), key = keys.get(id)
        const control = key && !key.disabled ? key : chip
        control?.focus({ preventScroll: true })
      },
      // A hovered or pressed world gets first claim on caption space.
      onPoint: id => {
        if (pointingSun !== (id === 'sun')) {
          pointingSun = id === 'sun'
          syncSunHover()
        }
        for (const [key, chip] of chips) chip.classList.toggle('is-pointed', key === id)
        planetCards.point(id)
      },
      // The lobby at rest: a planet breathing its glow lifts its caption the same way a hover does,
      // by the same amount at its peak share (shell.css --caption-pulse), as in v26.11.2504.
      onRest: pulses => worlds.forEach((world, i) => {
        const chip = chips.get(world.id)
        if (!chip) return
        const p = pulses[i] ?? 0
        const value = p > 0 ? (Math.round(p * 50) / 50).toFixed(2) : '0.00'
        if (this.chipPulseCache.get(world.id) !== value) {
          this.chipPulseCache.set(world.id, value)
          chip.style.setProperty('--caption-pulse', value)
          chip.classList.toggle('is-resting-pulse', p > 0)
        }
      }),
      onArrive: chosen => {
        const id = chosen.split('~')[0]
        if (id === 'custom') {
          if (!canEditWorld() || (this.invited && !this.started)) { this.say('This world is not yours to reshape yet.'); this.galaxy?.home(); return }
          this.openCustomPlanet(); return
        }
        if (this.invited && !this.started && id !== currentPlanet().id) { this.say('You were invited to another world. You can change it once you are in, if the host allows.'); this.galaxy?.home(); return }
        if (!canEditWorld() && id !== currentPlanet().id) { this.say('The host has locked this world.'); this.galaxy?.home(); return }
        // Programmatic flights already chose their destination.
        this.enterGalaxyWithoutFlight(chosen)
      },
      // Compact landscape already reserves space for the notice in its sky column.
      // Wider windows keep the short landscape inset around the ordinary centered scene.
      frame: () => {
        if (!this.mqShortLandscape.matches) return undefined
        const frame = this.galaxyFrame
        if (!frame || landscapeSky) return frame
        const inset = Math.min(0.3, this.updateBand() / Math.max(1, innerHeight))
        return inset > 0 ? [frame[0], frame[1] - inset / 2, frame[2] * (1 - inset)] as const : frame
      },
      onLayout: (places, chosen) => {
        if (this.twins) { basePlaces = places; chosenWorld = chosen }
        else {
          layoutGalaxyCaptions(places, chosen, [])
          planetCards.layout(places, chosen)
        }
      },
    })
    // Straight into a world: show the falling-glow star-zoom warp from frame 0 and defer lobby
    // planet maps until the player first opens the lobby (#1477, #1736).
    if (this.straightIn) {
      this.holdMapsForEntry()
      this.engageEntryWarp(currentPlanet().id)
    }
    this.element.classList.add('is-galaxy'); this.galaxy.enabled = true
    this.galaxyFor(this.panels.active || 'index')
  }
  /** An entry that has not begun by then (the engine did not arrive, a slow line) leaves the player in the lobby: paint it. */
  private holdMapsForEntry(): void {
    this.galaxy?.stopMaps()
    setTimeout(() => { if (!this.transitioning) this.galaxy?.resumeMaps() }, STRAIGHT_IN_MAPS_MS)
  }
  /**
   * Move a planet label. Called every frame, so it writes only what moved by
   * more than half a pixel and reads nothing from the page. x is the label's centre, y its top.
   */
  private placeChip(chip: HTMLButtonElement, x: number, y: number): void {
    const last = this.chipDrawn.get(chip) ?? { x: NaN, y: NaN }
    this.chipDrawn.set(chip, last)
    if (!(Math.abs(x - last.x) <= .5 && Math.abs(y - last.y) <= .5)) { last.x = x; last.y = y; chip.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px` }
  }
  /** ResizeObserver measures each caption before the CSS scale is applied. */
  private readonly chipSize = new WeakMap<Element, { width: number; height: number }>()
  private readonly chipSizes = new ResizeObserver(entries => {
    let rowsChanged = false
    for (const entry of entries) {
      const box = entry.borderBoxSize?.[0]
      this.chipSize.set(entry.target, box ? { width: box.inlineSize, height: box.blockSize } : { width: entry.contentRect.width, height: entry.contentRect.height })
      rowsChanged ||= entry.target.matches('.galaxy-caption-text > *')
    }
    if (rowsChanged) this.galaxy?.refreshCaptions()
  })
  private readonly chipDrawn = new WeakMap<HTMLButtonElement, { x: number; y: number }>()
  /** Each name's last placement decision, so the next frame prefers it (labels.ts preferPrevious). */
  private readonly captionKeys = new Map<string, string>()
  /** When a hidden name's place first came free, ms. */
  private readonly captionFree = new Map<string, number>()
  /** Captions suppressed while their globe waited for the opening reveal. */
  private readonly captionUnlabelled = new Set<string>()
  /** Keep the old button in place until invisible, unless it already obstructs the scene. */
  private holdCaption(id: string, chip: HTMLButtonElement, placement: CaptionOption, now: number, returning: boolean,
    jumped: boolean, oldSafe: (box: ScreenBox) => boolean, layout: ReadonlyMap<string, CaptionOption>, short = 0): boolean {
    const key = captionKey(placement)
    const fading = chip.classList.contains('is-reflowing')
    if (returning || jumped || fading || this.captionKeys.get(id) !== key) {
      const from = returning ? undefined : this.drawnBox(id, chip)
      // Hidden captions already wait for the old name to vacate their target, and neighbours
      // entering this box via soft-held fallback are deferred by hitsReservedFade until blockUntil.
      // Only a currently-drawn caption already sitting on `from` while >= 0.5 opacity cuts the fade short.
      const reserve = this.captionReserve.get(id)
      const pastHalfFade = fading && reserve !== undefined && reserve.blockUntil <= now
      const safe = !!from && oldSafe(from) && (pastHalfFade || !this.captionOccupied(id, from, undefined, 0, false, short))
      const until = reserve?.until
      const move = captionMove(!!from, safe, fading ? (until ?? now) - now : undefined)
      if (move === 'fade' && from) {
        if (!fading) {
          this.captionReserve.set(id, { box: from, until: now + CAPTION_FADE_MS, blockUntil: now + CAPTION_BLOCK_MS, late: now + CAPTION_LATE_MS })
          chip.classList.remove('is-caption-arriving')
          chip.classList.add('is-reflowing')
        }
        return true
      }
      if (fading && (until ?? now) <= now && this.captionOccupied(id, placement.box, undefined, 2, false)) {
        // Hold invisible at opacity 0 while a neighbour is still visibly vacating the destination.
        return true
      }
      if (move === 'reanchor' || returning) chip.classList.add('is-reanchoring')
      this.captionReserve.delete(id)
      chip.classList.remove('is-reflowing')
    }
    this.captionKeys.set(id, key); this.lastPlacement.set(id, placement)
    return false
  }
  private readonly lastPlacement = new Map<string, CaptionOption>()
  /** Each planet's screen position on the last layout, to tell an orbit from a leap. */
  private readonly planetDrawn = new Map<string, { x: number; y: number; dx: number; dy: number }>()
  /** Drawn boxes held for names that are fading out or waiting to move, until fade and half-opacity deadlines. */
  private readonly captionReserve = new Map<string, { box: ScreenBox; until: number; blockUntil: number; late: number; underHalf?: boolean }>()
  /** A name's box where it is drawn now: its last placement's size at its drawn position. */
  private drawnBox(id: string, chip: HTMLButtonElement): ScreenBox | undefined {
    const placement = this.lastPlacement.get(id), at = this.chipDrawn.get(chip)
    if (!placement || !at || !Number.isFinite(at.x)) return undefined
    const half = (placement.box.right - placement.box.left) / 2
    return { left: at.x - half, right: at.x + half, top: at.y, bottom: at.y + placement.box.bottom - placement.box.top }
  }
  /** Boxes no other name should take while a caption is still visibly fading out (>= 0.5 opacity). */
  private drawnReservations(now: number): Map<string, ScreenBox> {
    const out = new Map<string, ScreenBox>()
    for (const [id, held] of this.captionReserve) {
      // A fade runs on drawn frames: where they come slowly it is still half way when its time is
      // over, and the name would be cut (#1129). Reading its opacity makes the browser work out
      // styles, so that is done once at each deadline and then every 50 ms, not every layout.
      const due = held.until <= now || !held.underHalf && held.blockUntil <= now
      const chip = due && now < held.late ? this.galaxyChips?.get(id) : undefined
      if (chip && !chip.hidden) captionFadeHeld(held, now, Number(getComputedStyle(chip).opacity))
      if (held.until <= now) this.captionReserve.delete(id)
      else if (held.blockUntil > now) out.set(id, held.box)
    }
    return out
  }
  /** True when `box` overlaps another caption's still-visible (>= 0.5 opacity) fading reservation. */
  private hitsBlockingReservation(id: string, box: ScreenBox, now: number, margin = 0): boolean {
    for (const [other, held] of this.captionReserve) {
      if (other !== id && held.blockUntil > now && captionBlocked(box, [held.box], margin)) return true
    }
    return false
  }
  /** The fade must leave room for both drawn and planned captions. */
  private captionOccupied(id: string, box: ScreenBox, layout?: ReadonlyMap<string, CaptionOption>, margin = 2, hiddenTargets = true, short = 0): boolean {
    const chips = this.galaxyChips
    if (!chips) return false
    const now = performance.now()
    for (const [other, chip] of chips) {
      if (other === id) continue
      const shown = !chip.hidden && !chip.classList.contains('is-suppressed')
      const reflowing = chip.classList.contains('is-reflowing')
      const reflowDone = reflowing && (this.captionReserve.get(other)?.blockUntil ?? 0) <= now
      const drawn = shown && !reflowDone ? this.drawnBox(other, chip) : undefined
      const planned = shown || hiddenTargets ? layout?.get(other) : undefined
      // A neighbour changing anchor, shifting past the local step, or mid-fade stays at its old
      // box to fade out first rather than jumping to `planned.box` this frame, so ignoring its
      // future target lets both fade smoothly.
      let otherShifted = false
      if (shown && planned && !hiddenTargets && !reflowing) {
        const at = this.chipDrawn.get(chip), step = this.planetDrawn.get(other)
        const anchor = { x: (planned.box.left + planned.box.right) / 2, y: planned.box.top }
        otherShifted = !!(at && step && Math.hypot(anchor.x - at.x - step.dx, anchor.y - at.y - step.dy) > CAPTION_LOCAL_STEP) ||
          (short > 0 && captionNeedsSnap(false, at, anchor, short))
      }
      const moving = shown && !!planned && !hiddenTargets && (
        reflowing ? !reflowDone
          : otherShifted || (this.captionKeys.get(other) !== undefined && this.captionKeys.get(other) !== captionKey(planned))
      )
      const target = moving ? undefined : planned?.box
      if ((drawn && captionBlocked(box, [drawn], margin)) || (target && captionBlocked(box, [target], margin))) return true
    }
    for (const [other, held] of this.captionReserve) if (other !== id && held.blockUntil > now && captionBlocked(box, [held.box], margin)) return true
    return false
  }
  /** The galaxy's world captions, by world id. */
  private readonly galaxyChips = new Map<string, HTMLButtonElement>()
  private readonly galaxyWorldKeys = new Map<string, HTMLButtonElement>()
  /** Short landscape: the galaxy's framing (see SHORT_LANDSCAPE). */
  private galaxyFrame?: readonly [number, number, number]
  /** Where the wordmark ends, measured once per window size. */
  private brandBottom?: number
  private linksTop = 0
  /** The worlds the galaxy shows, each with the seed and name picking it leads to. */
  private galaxyWorlds: GalaxyWorld[] = []
  private prepareDescentTerrain(galaxyId: string, exactSeed: number | undefined, sierra: boolean): void {
    const prepare = (this.ground as { prepare?(seed: number, settings?: TerrainSettings, work?: HandWork): Promise<void> } | undefined)?.prepare
    if (typeof prepare !== 'function') return
    const world = this.galaxyWorlds?.find(w => w.id === galaxyId)
    if (!world || world.forming) return
    const targetSeed = exactSeed ?? world.seed
    if (typeof targetSeed !== 'number' || !Number.isFinite(targetSeed)) return
    const targetId = galaxyId.split('~')[0]
    if (targetId === currentPlanet().id && targetSeed === worldSeed.value && !sierra) {
      // Already built behind the lobby: only its own files are still to come.
      this.ground?.beginEntry?.()
      return
    }
    const recipe = planetById(targetId)
    if (!recipe) return
    const leavingAlpine = hasAlpineWorldSettings()
    const target = { ...currentTerrainSettings() } as Record<keyof TerrainSettings, number>
    for (const [field, param] of Object.entries(TERRAIN_PARAMS) as [keyof TerrainSettings, Param<number>][]) {
      const id = param.def.id
      if (recipeKeys.has(id) || id === 'world.spaceBases' || ((sierra || leavingAlpine) && Object.hasOwn(ALPINE_SIERRA_SETTINGS, id))) {
        const value = (sierra ? ALPINE_SIERRA_SETTINGS[id] : undefined) ?? recipe.values[id]
        target[field] = typeof value === 'number' ? value : param.def.default
      }
    }
    this.ground?.beginEntry?.(target as TerrainSettings)
    // Its own hills, roads and plants, never those of the world left behind: made with those, it is made a second time under the dive.
    const work = this.handWorkOf?.(targetId, targetSeed)
    // A waiting tap has already built this world.
    if (targetSeed === worldSeed.value && terrainKey(targetSeed, target, work) === terrainKey(targetSeed, currentTerrainSettings())) return
    void prepare.call(this.ground, targetSeed, target as TerrainSettings, work)
  }

  /** Entering this galaxy world sets world settings, even when a waiting tap has set most of them already. */
  private changesWorld(galaxyId: string): boolean {
    return galaxyId.split('~')[0] !== currentPlanet().id || this.isFreshAlpineSelection(galaxyId) || this.chosenWorld === galaxyId
  }

  private isFreshAlpineSelection(galaxyId: string): boolean {
    if (galaxyId.split('~')[0] !== 'alpine' || this.savedEntering) return false
    if (this.started) {
      // A private room keeps its identity across planet changes. During a lobby
      // departure canEditWorld permits offline edits, but the last lock still matters.
      const net = this.sessionNet()
      return !this.isPublicSession && currentPlanet().id !== 'alpine' && canEditWorld()
        && !(net?.locked && !net.connected && !net.lastKnownHost)
    }
    return !this.invited
      && !this.hasWorldToResume && (isDefaultRoom(this.room) || isNamedWorldRoom(this.room))
  }

  /**
   * Make a galaxy world the world: its recipe, and the seed and name its sphere and label
   * showed, so what the player saw is where they land.
   */
  private applyGalaxyWorld(galaxyId: string): boolean {
    const world = this.galaxyWorlds.find(w => w.id === galaxyId)
    const id = galaxyId.split('~')[0]
    const fresh = this.isFreshAlpineSelection(galaxyId)
    if (this.started && id === 'alpine') {
      // Recheck after the flight. A peer may have changed or locked the world.
      if (currentPlanet().id === id) return true
      if (!fresh) { this.say('This room controls its world settings.'); return false }
    }
    this.onChooseWorld?.()
    this.selectedFreshAlpine = fresh
    this.chosenWorld = undefined
    applyPlanet(id, world?.seed, {
      fresh,
      ...(world?.nameSeed !== undefined ? { nameSeed: world.nameSeed } : {}),
    })
    if (this.started) this.onNewWorld?.()
    if (this.started && fresh) this.alpineSwitchRoom = this.sessionNet()?.room ?? this.room
    return true
  }
  private galaxyCaptionText(world: GalaxyWorld): { name: string; biome: string } {
    return planetLabelText(world)
  }
  private labelCaption(chip: HTMLButtonElement, text: { name: string; biome: string }): void {
    const key = this.galaxyWorldKeys.get(chip.dataset.world!)
    if (this.twins) {
      if (key) {
        key.textContent = text.name
        key.setAttribute('aria-label', `${text.name} · Public and shared${chip.title ? ` ${chip.title}` : ''}`)
      }
      return
    }
    const label = `${text.name}${text.biome ? `, ${text.biome}` : ''}${chip.title ? `: ${chip.title}` : ''}`
    chip.setAttribute('aria-label', label)
    if (key) { key.textContent = text.name; key.setAttribute('aria-label', label) }
  }
  /** Labels follow the world in play: its name and seed, and which worlds can be chosen now. */
  private refreshGalaxyLabels(open: boolean): void {
    const current = currentPlanet().id
    const key = `${open ? 1 : 0}|${current}|${this.started ? 1 : 0}|${this.room}|${worldSeed.value}|${worldNameSeed.value}`
    if (key === this.lastGalaxyLabelKey) return
    this.lastGalaxyLabelKey = key
    for (const [id, chip] of this.galaxyChips) {
      if (chip.dataset.twinFor) continue
      // The world in play is whatever the room says it is: its sphere and label follow.
      const world = this.galaxyWorlds.find(w => w.id === id)
      if (world && id === current && !world.forming && (this.started || !isDefaultRoom(this.room))
          && !this.leftWorld) {
        world.nameSeed = worldNameSeed.value
        if (world.seed !== worldSeed.value) {
          if (this.galaxy) this.galaxy.setSeed(id, worldSeed.value)
          else world.seed = worldSeed.value
        }
      }
      const name = chip.querySelector('strong')!, biomeEl = chip.querySelector<HTMLElement>('.galaxy-biome'), text = world && this.galaxyCaptionText(world)
      const biomeChanged = !this.twins && Boolean(text && biomeEl && biomeEl.textContent !== text.biome)
      if (text && (name.textContent !== text.name || biomeChanged)) {
        writeCaptionName(chip, text.name)
        if (!this.twins && biomeEl) biomeEl.textContent = text.biome
        this.labelCaption(chip, text)
        const privateId = `${id}:private`
        const privateChip = this.galaxyChips.get(privateId)
        const twinName = privateChip?.querySelector('strong')
        const privateLabel = `Your ${text.name} · Private to you`
        if (twinName) twinName.textContent = privateLabel
        const privateKey = this.galaxyWorldKeys.get(privateId)
        if (privateKey) {
          privateKey.textContent = privateLabel
          privateKey.setAttribute('aria-label', `${privateLabel}, Friends can join by link`)
        }
      }
      chip.classList.toggle('is-current', id === current); chip.classList.toggle('is-selected', id === current)
      chip.classList.toggle('is-locked', !open && id !== current)
    }
  }
  /** The same portal the Sun opens, before world loading can trigger autoplay. */
  openForgeLink(address: LobbyAddress): boolean {
    const entry = address.playURL()
    if (!entry.searchParams.has('forge') || !hasCreatorAccess() || !this.menuVisible || this.transitioning) return false
    void this.enterSun(undefined, entry).finally(() => address.closeForge())
    return true
  }
  private async enterSun(opener?: HTMLButtonElement, entry?: URL): Promise<void> {
    const galaxy = this.galaxy
    if (!hasCreatorAccess() || (!entry && !galaxy?.live) || this.creationOpen || this.transitioning ||
      !this.menuVisible || this.overlay.inert || (!entry && !this.element.classList.contains('galaxy-open')) ||
      this.lobbySheets.some(sheet => sheet.isOpen)) return
    this.creationOpen = true
    const restoreKey = document.activeElement === opener
    this.overlay.inert = true
    const signal = this.abort.signal
    const output = entry ? Promise.resolve(undefined) : this.audio.unlock().then(() => this.audio.cueOutput).catch(() => undefined)
    let covered = false
    try {
      const { visitCreationVoid } = await import('./galaxy/creationPortal')
      if (signal.aborted || !hasCreatorAccess()) return
      const origin = entry ?? this.lobbyAddress?.playURL() ?? new URL(location.href)
      if (!entry) origin.searchParams.delete('forge')
      const sun = galaxy?.sunScreen
      const disc = sun && sun.radius > 0 ? sun : { x: innerWidth / 2, y: innerHeight / 2, radius: 8 }
      this.audio.setLabAudioDuck(true)
      const url = await visitCreationVoid(disc, output, origin, signal, () => {
        covered = true
        if (galaxy) galaxy.enabled = false
        this.onForgeCover?.(true)
      })
      if (url && !signal.aborted) location.assign(url.href)
    } catch {
      if (!signal.aborted) this.say('SolarForge could not open. Try the Sun again.')
    } finally {
      this.audio.setLabAudioDuck(false)
      this.creationOpen = false
      if (!signal.aborted && this.menuVisible) {
        this.overlay.inert = false
        if (covered && galaxy) galaxy.enabled = true
        if (restoreKey) opener?.focus({ preventScroll: true })
      }
      if (covered && !signal.aborted) this.onForgeCover?.(false)
    }
  }

  /** The galaxy is the index; any other panel opens over it. */
  private galaxyFor(panel: string): void {
    if (!this.galaxy && !this.twins) return
    const open = panel === 'index', editing = panel === 'advanced' && this.shapingCustom && this.advancedGroups !== undefined
    if (!open) this.biomeBanner?.close(false)
    this.element.classList.toggle('is-shaping-world', editing)
    this.element.classList.toggle('galaxy-open', open)
    this.element.querySelector<HTMLElement>('.galaxy-labels')!.inert = !open
    const ui = this.element.querySelector<HTMLElement>('.galaxy-ui')!
    ui.hidden = false
    if (this.twins) {
      ui.inert = !open
      if (!open) this.closeTwinChooser()
    }
    if (!this.galaxy) return
    this.galaxy.editing = editing
    if (open && !this.galaxy.warping) this.galaxy.home()
    // Behind a panel the galaxy dims and holds still; behind the name form a little less,
    // since the world just chosen is the picture there.
    this.galaxy.backdrop = open ? 1 : editing ? 0.85 : panel === 'explore' ? 0.7 : 0.35
  }
  /** What the lobby's own graphics are doing, for the phone checks. */
  get graphics(): { galaxyLive: boolean; galaxyFrames: number; planetMaps: number } {
    return { galaxyLive: this.galaxy?.live ?? false, galaxyFrames: this.galaxy?.frames ?? 0, planetMaps: this.galaxy?.painted ?? 0 }
  }
  /**
   * Every button is the game's glass button (.liquid-glass in glass.css), except the quiet text
   * links, the Paused veil (a full-screen button), the panels' rows and switches, and the gear
   * drum and left column, which are floating text. This also carries that site's GlassShine: while the pointer is over a
   * glass button, the bright side of its one-pixel rim turns to face the pointer, and settles
   * back when the pointer leaves. Nothing is drawn on the face of the button.
   */
  private glass(signal: AbortSignal): void {
    const buttons = [...this.element.querySelectorAll<HTMLElement>('button'), ...this.touch.element.querySelectorAll<HTMLElement>('button')]
    for (const button of buttons) if (!button.matches('.link-button, .pause-veil, .lobby-version, .lobby-close, .card-close, .welcome-ring-dot, .lobby-links *, .lobby-quick-controls *, .mira-advanced *, .world-inspector *, .performance-recommendation *, .race-controls *, .update-banner-actions *, .exit-confirm-actions *, .join-view *, .gear-selector *, .hud-accessories *, .hud-chat *, .hud-help *')) button.classList.add('liquid-glass')
    // Touch screens have no hover, so there is nothing to face.
    if (!matchMedia('(hover: hover)').matches) return
    // Upper left, where the light strikes at rest (glass.css).
    const REST = 315
    let current: HTMLElement | null = null
    // Kept unwrapped (it may pass 360) so the CSS transition always takes the short way round.
    let angle = REST
    document.addEventListener('pointermove', event => {
      const target = event.target instanceof Element ? event.target : null
      const button = target?.closest<HTMLElement>('.liquid-glass') ?? null
      if (button !== current) { current?.style.removeProperty('--rim-angle'); current = button; angle = REST }
      if (!button) return
      const box = button.getBoundingClientRect()
      const dx = event.clientX - (box.left + box.width / 2), dy = event.clientY - (box.top + box.height / 2)
      // CSS conic angles start at the top and run clockwise.
      const facing = (Math.atan2(dx, -dy) * 180) / Math.PI
      angle += ((((facing - angle) % 360) + 540) % 360) - 180
      button.style.setProperty('--rim-angle', `${angle.toFixed(1)}deg`)
    }, { signal, passive: true })
  }
  /** With a mouse only: on a touchscreen the thumb controls steer the camera. */
  private get capturesCursor(): boolean { return !this.touch.inUse && typeof this.game.canvas.requestPointerLock === 'function' }
  private cursorRequest = 0
  private cursorPending = false
  /** The browser's last answer was no. */
  private cursorRefused = false
  private async captureCursor(entering = false): Promise<void> {
    if (this.cursorPending || this.aboutOpen) return
    this.cursorPending = true
    const requestId = ++this.cursorRequest
    // While entering a world the menu is still up and the descent is running, and play may not
    // have begun yet: the entry itself is enough to keep the cursor.
    const active = () => requestId === this.cursorRequest && !this.abort.signal.aborted && (entering ? (this.started || this.enteringByGesture) && !this.userPaused : this.started && !this.menuVisible && !this.game.input.suspended)
    try {
      try {
        await (this.game.canvas.requestPointerLock as (options?: { unadjustedMovement?: boolean }) => Promise<void> | void).call(this.game.canvas, { unadjustedMovement: true })
      } catch {
        // Some browsers reject raw motion. A denied fallback must not reject unhandled.
        if (active()) await this.game.canvas.requestPointerLock()
      }
      if (document.pointerLockElement === this.game.canvas) this.cursorRefused = false
    } catch { this.cursorRefused = true /* A denied capture leaves the native cursor available. */ }
    finally {
      this.cursorPending = false
      if (!active() && document.pointerLockElement === this.game.canvas) document.exitPointerLock()
    }
  }
  private releaseCursor(): void {
    ++this.cursorRequest
    this.game.input.mouseFire = false
    if (document.pointerLockElement === this.game.canvas) document.exitPointerLock()
  }
  private updateHelp(): void {
    this.element.querySelector('.shell-touch-hint')!.textContent = touchHelp(this.choice.vehicleKind)
    renderHelp(this.element.querySelector('.shell-controls')!, this.choice.vehicleKind)
  }
  /** Call after an actual spawn so query overrides and future respawns show the right controls. */
  private readonly gearSelector: GearSelector
  private readonly accessories: AccessoryControls
  private readonly help: ContextHelp
  private readonly pilotingHints = new PilotingHints()
  /** Touch: the jet's first-use list of thumb buttons, once per device. */
  private readonly jetIntro = new FirstUse()
  /** What floats a sunk vehicle out (PlayHints.sunk); set every frame by the bridge. */
  private sunk: 'zorb' | 'wings' | null = null
  /** Driven and going nowhere (PlayHints.wedged); set every frame by the bridge. */
  private wedged = false
  /** Until when the lift-off prompt shows (performance.now ms); 0 when not. */
  private liftOffUntil = 0
  /** The vehicle being driven, for the accessory controls; set every frame by the bridge. */
  private drivenVehicle: Vehicle | null = null
  private gearRack?: GearRack
  private gearView?: GearSource
  /** The rack, wrapped once so the drum gets every gear's player-facing name. */
  private gearSource(): GearSource | undefined {
    const rack = (window as unknown as { miraNet?: { gear?: GearRack } }).miraNet?.gear
    if (!rack) return undefined
    if (rack !== this.gearRack) {
      this.gearRack = rack
      this.gearView = {
        list: () => rack.list(),
        get current() { return rack.current },
        select: id => rack.select(id as GearId),
        labelOf: id => GEAR_LABELS[id as GearId],
        controls: () => rack.controls(),
      }
    }
    return this.gearView
  }
  /** Gear selection and touch actions live in the HUD drum. */
  private updateGear(): void {
    const rack = (window as unknown as { miraNet?: { gear?: GearRack } }).miraNet?.gear
    this.hasSeveralGear = (rack?.list().length ?? 0) > 1
  }
  private lastGIOn = false
  private lastGIVal = NaN
  private lastGILevel = ''
  private lastGITier = ''
  private lastGIBudgetQ = -1

  private postGiParam = params.get('post.gi')
  private postOnParam = params.get('post.on')
  private hoverSubModeParam = params.get('hover.subMode')
  private touchLeftHandedParam = params.get('touch.leftHanded')
  private laserAllowedParam = params.get('laser.allowed')

  private updateGI(): void {
    // Match the post gate: lite and full allow effects selected by their strength.
    if (!this.postGiParam) this.postGiParam = params.get('post.gi')
    if (!this.postOnParam) this.postOnParam = params.get('post.on')
    const value = Number(this.postGiParam?.value ?? 0), on = Boolean(this.postOnParam?.value)
    const state = this.game.quality.getQualityState(), level = state.name
    const budget = Math.min(1, Math.max(0, this.game.quality.postBudget))
    const budgetQ = Math.round(budget * 100)
    if (on === this.lastGIOn && value === this.lastGIVal && level === this.lastGILevel && state.postTier === this.lastGITier && budgetQ === this.lastGIBudgetQ) return
    this.lastGIOn = on; this.lastGIVal = value; this.lastGILevel = level; this.lastGITier = state.postTier; this.lastGIBudgetQ = budgetQ
    const tier = postTier({ on, tier: state.postTier, shed: 1 - budget })
    const eligible = tier === 'lite' || tier === 'full'
    let status: string
    if (!on) status = `GI is off: post effects are turned off at ${level}. Turn Post effects on to use it.`
    else if (state.postTier === 'off' || state.postTier === 'base') status = `GI is unavailable at ${level}. Choose Medium or higher to enable indirect light.`
    else if (budget <= 0) status = `GI is paused while ${level} eases its post effects to keep the frame rate.`
    else if (value === 0) status = `GI is off at ${level}. Raise this strength, or choose Ultra, to turn on indirect light.`
    else status = budget < .99 ? `GI is on at reduced strength while ${level} eases its post effects.` : `GI is on at ${level}: indirect light from visible surfaces.`
    this.inspector.setGIStatus(status, eligible)
  }
  private hasSeveralGear = false
  /** The vehicle being driven, read by the accessory controls each frame. */
  setDrivenVehicle(vehicle: Vehicle | null): void {
    this.drivenVehicle = vehicle
    const st = this.vehicleToastState
    if (!vehicle) { st.vehicle = null; return }
    const v = vehicle as Vehicle & { hoverMode?: boolean; roofOpen?: number }
    const wings = v.kind === 'rey' ? v.input.special : Boolean(v.wingsOpen)
    const zorbed = Boolean(v.zorbed)
    const hover = v.kind === 'jet' ? !v.input.special : Boolean(v.hoverMode)
    const roofOpen = typeof v.roofOpen === 'number' ? v.roofOpen > 0.5 : false
    if (st.vehicle !== vehicle) {
      st.vehicle = vehicle
      st.wings = wings; st.zorbed = zorbed; st.hover = hover; st.roofOpen = roofOpen
      return
    }
    if (!this.started || this.transitioning) {
      st.wings = wings; st.zorbed = zorbed; st.hover = hover; st.roofOpen = roofOpen
      return
    }
    if (wings !== st.wings) {
      st.wings = wings
      const modeToast = vehicleModeToast(v.kind, wings)
      if (modeToast) this.toast(modeToast.message, { key: modeToast.key, durationMs: 2200 })
    }
    // The words come with the ball, not a picture ahead of it; the button's light answers the press.
    if (zorbed !== st.zorbed && (!zorbed || v.zorb.shown)) {
      st.zorbed = zorbed
      this.toast(zorbed ? 'Zorb engaged' : 'Zorb disengaged', { key: 'zorb', durationMs: 2200 })
    }
    if (v.kind === 'jet' && hover !== st.hover && !zorbed) {
      st.hover = hover
      this.toast(hover ? 'Hover mode' : 'Flight mode', { key: 'flight-mode', durationMs: 2200 })
    }
    if (typeof v.roofOpen === 'number' && roofOpen !== st.roofOpen) {
      st.roofOpen = roofOpen
      this.toast(roofOpen ? 'Roof open' : 'Roof closed', { key: 'roof', durationMs: 2200 })
    }
  }
  setVehicleKind(kind: VehicleKind, config = 0): void {
    this.pilotingHints.reset()
    this.helpStateCache.init = false
    if (kind !== this.activeVehicleKind) this.game.input.hoverSubTrim = false
    this.activeVehicleKind = kind
    // Rey jumps on Space and switches his board on Z (Input.jumpOnSpace).
    this.game.input.jumpOnSpace = kind === 'rey'
    this.game.input.hoverStrafeEnabled = kind === 'hovercraft' && hoverStrafeThrust.value > 0
    this.activeVehicleConfig = resolveVehicleConfig(kind, config)
    this.touch.setVehicleKind(kind, this.activeVehicleConfig)
    if (this.started) this.showHelp(false)
  }
  /**
   * The controls card, in the lower left so it never covers the vehicle. After Play it is the
   * short version: it leaves after five seconds or on the first key, click or touch, but stays
   * at least a second and a half so an eager driver still gets to read it. ? opens the
   * full list, which stays for its whole time because the player asked for it.
   */
  showHelp(full = true): void {
    const hint = this.element.querySelector<HTMLElement>('.spawn-help')!, touch = this.touch.inUse
    // The first look is the control tips (updateTips), taught by use: keys on a keyboard, the
    // on-screen buttons' names on touch.
    // Entering or changing vehicle: the tips when they are on; otherwise no card at all, so the
    // phone's own first-run hint (TouchControls, "Drag on the left to drive") shows again.
    if (!full) { if (controlTips.value) this.tips.restart(); if (!controlTips.value || !hint.classList.contains('is-tips')) this.hideHelp(); return }
    this.updateGear()
    if (!this.hoverSubModeParam) this.hoverSubModeParam = params.get('hover.subMode')
    renderHelp(hint.querySelector('div')!, this.activeVehicleKind, touch, !full, this.hasSeveralGear, Boolean(this.hoverSubModeParam?.value))
    hint.classList.remove('is-tips', 'is-fading'); this.tipsShown = ''
    hint.classList.toggle('is-full', full); this.touch.highlight(null)
    fillHelpLine(hint.querySelector('small')!, touch ? '' : '?: hide')
    hint.hidden = false; clearTimeout(this.helpTimer); this.helpInput?.abort(); this.helpInput = undefined
    const hide = () => this.hideHelp()
    this.helpTimer = setTimeout(hide, full ? 8500 : 5000)
    if (full) return
    const shown = performance.now(), input = this.helpInput = new AbortController()
    const dismiss = (event: Event) => {
      if (event instanceof KeyboardEvent && (event.repeat || event.key === '?')) return
      input.abort(); clearTimeout(this.helpTimer)
      this.helpTimer = setTimeout(hide, Math.max(0, 1500 - (performance.now() - shown)))
    }
    for (const type of ['keydown', 'pointerdown', 'touchstart']) window.addEventListener(type, dismiss, { capture: true, passive: true, signal: input.signal })
  }
  private hideHelp(): void {
    clearTimeout(this.helpTimer); this.helpInput?.abort(); this.helpInput = undefined
    this.touch.highlight(null)
    const card = this.element.querySelector<HTMLElement>('.spawn-help')!
    card.hidden = true; card.classList.remove('is-tips', 'is-fading', 'is-full'); this.tipsShown = ''
  }
  /** The bands need measuring again: something that can move them changed (watchBands). */
  private bandsDirty = true
  private bandsWatch?: ResizeObserver
  /**
   * Keep the bands current without reading layout on a timer (the frame-cost profile, 26 November
   * 2026: a 4 Hz read forced an 8 ms whole-document layout, 1.6 to 2 ms a frame). A ResizeObserver
   * on what the bands are made of (the gear list and its status line, the two readouts) and on the
   * viewport (resize, orientation) measures from its callback, where layout is already fresh, so it
   * forces nothing. A change that moves them without resizing them (handedness, the shell's layout
   * classes: panels, match, focus) only marks them dirty; updateTips reads them once, and only
   * while tips are drawn.
   */
  private watchBands(): void {
    if (this.bandsWatch || typeof ResizeObserver === 'undefined') return
    this.bandsWatch = new ResizeObserver(() => { this.bandsDirty = false; this.measureBands() })
    const gear = this.gearSelector.element
    for (const el of [gear, ...gear.querySelectorAll('.gs-meter, .gs-drum'), ...this.element.querySelectorAll('.focus-hud .fh-read.fh-left, .focus-hud .fh-read.fh-right, .spawn-help'), document.documentElement]) this.bandsWatch.observe(el)
    const moved = new MutationObserver(() => { this.bandsDirty = true })
    moved.observe(document.documentElement, { attributes: true, attributeFilter: ['data-touch-hand'] })
    moved.observe(this.element, { attributes: true, attributeFilter: ['class'] })
    this.abort.signal.addEventListener('abort', () => { this.bandsWatch?.disconnect(); moved.disconnect() }, { once: true })
  }
  /**
   * The free bands the tips, chat and full sheet fit between (help.css, chat.css), as CSS
   * variables on the shell: the lowest visible line of the gear list (a Grapple's cord status
   * included), and the top, centre and bottom of the speed and altitude readouts (their THRUST
   * line included). Called from watchBands, never on a timer. Only a change is written.
   */
  private measureBands(): void {
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' ? r : null }
    const gear = this.gearSelector.element, boxes = [gear, ...gear.querySelectorAll('.gs-meter, .gs-status, .gs-release, .gs-drum')].map(visible).filter((r): r is DOMRect => !!r)
    const reads = [...this.element.querySelectorAll('.focus-hud .fh-read.fh-left, .focus-hud .fh-read.fh-right')].map(visible).filter((r): r is DOMRect => !!r)
    const vars: Record<string, number | null> = {
      '--gear-bottom': boxes.length ? Math.max(...boxes.map(r => r.bottom)) : null,
      '--readouts-top': reads.length ? Math.min(...reads.map(r => r.top)) : null,
      '--readouts-mid': reads.length ? Math.max(...reads.map(r => (r.top + r.bottom) / 2)) : null,
      '--readouts-bottom': reads.length ? Math.max(...reads.map(r => r.bottom)) : null,
      '--help-top': null,
    }
    // Touch: the contextual help's slot under the drum, and under the controls card when that
    // stands in the same corner (an upright phone with control tips on), so the two never cross.
    if (this.touch.layout) {
      let top = vars['--gear-bottom'] ?? 84
      const card = visible(this.element.querySelector('.spawn-help')!), left = document.documentElement.dataset.touchHand === 'left'
      if (card && (left ? card.right > innerWidth - 240 : card.left < 240) && card.top < top + 120 && card.bottom > top - 10) top = card.bottom
      vars['--help-top'] = top + 10
    }
    // Only these fixed HUD groups use the bands. Inheriting them from the shell
    // restyled the entire lobby and inspector on every change of readout size.
    const groups = this.element.querySelectorAll<HTMLElement>('.spawn-help, .hud-help, .shell-toast, .chat-strip, .match-hud, .match-announcement')
    for (const [name, value] of Object.entries(vars)) {
      const text = value === null ? '' : `${Math.round(value)}px`
      for (const { style } of groups) {
        if (style.getPropertyValue(name) !== text) { if (text) style.setProperty(name, text); else style.removeProperty(name) }
      }
    }
  }
  /** The control tips (help/lessons.ts): what each vehicle's keys do, until the player has used them. */
  readonly tips = new Lessons()
  /** The lines last drawn, to touch the DOM only when they change. */
  private tipsShown = ''
  private readonly tipArgsScratch: TipInput = {
    kind: 'buggy', x: 0, y: 0, z: 0, brakes: false, special: false, fire: false, zorbed: false,
    touch: false, leftHanded: false, tagAllowed: true,
  }
  /** The controls card, found once (no DOM queries in the frame loop). */
  private tipsCard?: HTMLElement
  private tipsFade?: ReturnType<typeof setTimeout>
  private readonly emptyTips: TipLine[] = []
  private portraitQuery?: MediaQueryList | null
  /**
   * Every frame: draw the tips the lessons give, in the controls card's place, unless the full
   * sheet (?) or a stuck hint holds it. On touch the lines name the on-screen buttons.
   */
  updateTips(dt: number, input: Omit<TipInput, 'touch' | 'tagAllowed'>): void {
    const touch = this.touch.inUse
    const card = this.tipsCard ??= this.element.querySelector<HTMLElement>('.spawn-help')!
    // Tips off (the default): nothing is drawn, measured or observed for them. A phone still keeps
    // its bands: its upright chat line is placed below the readouts (chat.css); that observer
    // measures in the layout's own pass and costs no frame time.
    if (disableContextTips.value || !controlTips.value) {
      if (touch) this.watchBands()
      if (!card.hidden && card.classList.contains('is-tips')) this.hideHelp()
      return
    }
    this.watchBands()
    // An upright phone in a match: the match HUD (game state) takes the band the tips use, so the
    // tips wait, unseen and with their lessons and cap paused, and come back when it goes
    // (phone-layout.mjs, King of the Hill: they overlapped it).
    if (touch && this.element.classList.contains('has-match')) {
      if (this.portraitQuery === undefined) this.portraitQuery = typeof matchMedia === 'function' ? matchMedia('(orientation: portrait)') : null
      if (this.portraitQuery?.matches) {
        if (!card.hidden && card.classList.contains('is-tips')) { card.hidden = true; card.classList.remove('is-fading'); this.tipsShown = '' }
        return
      }
    }
    const busy = !card.hidden && !card.classList.contains('is-tips')
    const on = controlTips.value && this.started && this.playing && !this.menuVisible && !busy
    if (touch && !this.touchLeftHandedParam) this.touchLeftHandedParam = params.get('touch.leftHanded')
    const leftHanded = touch && Boolean(this.touchLeftHandedParam?.value)
    let lines: TipLine[] = this.emptyTips
    if (on) {
      if (!this.laserAllowedParam) this.laserAllowedParam = params.get('laser.allowed')
      const a = this.tipArgsScratch
      a.kind = input.kind; a.x = input.x; a.y = input.y; a.z = input.z
      const controls = this.game.input
      a.strafe = controls.hoverStrafeEnabled && !controls.hoverSubTrim ? controls.hoverStrafeAxis : undefined
      a.brakes = input.brakes; a.special = input.special; a.fire = input.fire; a.zorbed = input.zorbed
      a.touch = touch; a.leftHanded = leftHanded; a.tagAllowed = Boolean(this.laserAllowedParam?.value ?? true)
      lines = this.tips.update(dt, a)
    }
    if (busy) return
    // Something moved the bands without resizing them: read them once, and only while tips show.
    if (this.bandsDirty && lines.length) { this.bandsDirty = false; this.measureBands() }
    let key = leftHanded ? 'L ' : ''
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (i > 0) key += ' '
      key += l.learned ? `${l.id}+` : l.id
    }
    if (key === this.tipsShown) return
    this.tipsShown = key
    if (!lines.length) {
      // Nothing left to teach: the box fades where it stands, then leaves.
      if (!card.classList.contains('is-tips') || card.hidden) return
      card.classList.add('is-fading'); clearTimeout(this.tipsFade)
      this.tipsFade = setTimeout(() => { if (card.classList.contains('is-fading')) this.hideHelp() }, 450)
      return
    }
    clearTimeout(this.tipsFade)
    const body = card.querySelector('div')!
    body.replaceChildren(...lines.map(line => {
      const row = document.createElement('div'); row.dataset.tip = line.id; row.classList.toggle('is-learned', line.learned)
      if (touch) { row.textContent = line.text; return row }
      for (const part of line.parts) {
        // Keys as the shared keycap (keycap.ts), with a plain space after each, as the cap has no margin.
        if ('key' in part) { row.append(keycap(keyFor(part.key)), ' ') }
        else row.append(`${part.text} `)
      }
      return row
    }))
    const foot = card.querySelector('small')!; foot.replaceChildren()
    if (!touch) foot.append(keycap('?'), ' vehicle controls')
    card.classList.remove('is-full', 'is-fading'); card.classList.add('is-tips'); card.hidden = false
  }
  /**
   * A player who seems stuck (PlayHints), for example pushing W on a parked jet: the lift-off
   * prompt in the contextual help for five seconds, and on touch the button it names pulses.
   * Sinking is a level, not a moment: the help reads it each frame (setSunk).
   */
  showHint(hint: Hint): void {
    if (disableContextTips.value || !this.started || this.menuVisible || hint.id !== 'liftoff') return
    this.liftOffUntil = performance.now() + 5000
    this.touch.highlight(hint.touchAction ?? null)
  }
  /** What floats a sunk vehicle out, or null: PlayHints.sunk, every frame. */
  setSunk(sunk: 'zorb' | 'wings' | null): void { this.sunk = sunk }
  /** Driven and going nowhere: PlayHints.wedged, every frame. */
  setWedged(wedged: boolean): void { this.wedged = wedged }
  /** The Grapple cord is on something, so holding still under power is towing. */
  get towing(): boolean { return this.helpStateCache.grappleAttached }
  /**
   * Every frame: the contextual help's rows for what is driven and what is happening, placed
   * under the column (desktop, cursor free), under the gear drum (cursor captured, and the touch
   * layout), or at the top of the corner while Daydream hides the drum (#1084). A finger on a
   * laptop leaves the column's rows up, so the help stays under them (#972).
   */
  private readonly helpStateCache: {
    init: boolean; kind: string | null; touch: boolean; locked: boolean; zorbed: boolean; flight: boolean;
    nearPad: boolean; grappleAttached: boolean; tipsDisabled: boolean; canFlip: boolean; canLift: boolean; sunk: 'zorb' | 'wings' | null; wedged: boolean; liftOff: boolean; toFly: boolean; jetIntro: boolean
    subMode: 'dive' | 'sub' | null; whaleSharkInvite: boolean; daydream: boolean
  } = {
    init: false, kind: null, touch: false, locked: false, zorbed: false, flight: false,
    nearPad: false, grappleAttached: false, tipsDisabled: false, canFlip: false, canLift: false, sunk: null, wedged: false, liftOff: false, toFly: false, jetIntro: false,
    subMode: null, whaleSharkInvite: false, daydream: false,
  }
  private learnedCount = 0
  private wasMaterializing = false
  private cachedHelpEntries: ReturnType<typeof helpEntries> = []
  private hoverSubMode: 'dive' | 'sub' | null = null
  private updateContextHelp(dt: number, knownNow?: number): void {
    const now = knownNow ?? performance.now(), touch = this.touch.inUse, vehicle = this.drivenVehicle
    const locked = !touch && document.pointerLockElement === this.game.canvas
    if (this.liftOffUntil && (now >= this.liftOffUntil || !vehicle || vehicle.kind !== 'jet' || vehicle.zorbed || this.game.input.state.special || this.telemetry.altitude >= 2.5)) {
      this.liftOffUntil = 0; this.touch.highlight(null)
    }
    const on = this.playing && !!vehicle
    // The control tips, when a player turns them on, already teach the jet's buttons.
    const jetTouch = on && touch && vehicle!.kind === 'jet' && !vehicle!.zorbed && !controlTips.value
    const kind = on ? vehicle.kind : null
    const zorbed = Boolean(vehicle?.zorbed)
    const flight = this.game.input.state.special
    const nearPad = on && !this.menuVisible && this.nearVehiclePad()
    const net = this.sessionNet()
    const grappleAttached = Boolean(net?.gear.current === 'bungee' && net.bungee.attached)
    const tipsDisabled = disableContextTips.value
    const canFlip = Boolean(vehicle?.canFlip)
    const canLift = Boolean(vehicle?.canLift)
    const subMode = this.hoverSubMode
    const materializing = vehicle?.object.userData.materializing === true
    if (materializing && !this.wasMaterializing) this.pilotingHints.reset()
    this.wasMaterializing = materializing
    if (on && !this.transitioning && !zorbed && !vehicle.object.userData.autopilot &&
        !materializing && !this.game.input.suspended && !this.game.input.typing) {
      this.pilotingHints.observe(vehicle.kind, vehicle.input, vehicle.throttleLatchState, subMode === 'sub')
    } else this.pilotingHints.suspend()
    const performed = this.pilotingHints.performed
    const sunk = subMode === 'sub' ? null : this.sunk
    const wedged = this.wedged
    const liftOff = this.liftOffUntil > 0
    const toFly = this.telemetry.speed < 8 && this.telemetry.altitude < 12
    const jetIntro = jetTouch && this.jetIntro.pending(dt, !this.inspector.open)
    const whaleSharkInvite = Boolean(on && !this.menuVisible && !grappleAttached && activeWhaleSharks?.inviteActive)
    // The one Daydream switch (#499): the class the rest of the Daydream HUD hides by.
    const daydream = on && this.element.classList.contains('is-daydream')
    const c = this.helpStateCache
    if (
      !c.init || this.learnedCount !== performed.size || c.kind !== kind || c.touch !== touch || c.locked !== locked || c.zorbed !== zorbed ||
      c.flight !== flight || c.nearPad !== nearPad || c.grappleAttached !== grappleAttached || c.tipsDisabled !== tipsDisabled || c.canFlip !== canFlip || c.canLift !== canLift ||
      c.sunk !== sunk || c.wedged !== wedged || c.liftOff !== liftOff || c.toFly !== toFly || c.jetIntro !== jetIntro || c.subMode !== subMode || c.whaleSharkInvite !== whaleSharkInvite || c.daydream !== daydream
    ) {
      c.init = true; c.kind = kind; c.touch = touch; c.locked = locked; c.zorbed = zorbed
      c.flight = flight; c.nearPad = nearPad; c.grappleAttached = grappleAttached; c.tipsDisabled = tipsDisabled; c.canFlip = canFlip; c.canLift = canLift
      c.sunk = sunk; c.wedged = wedged; c.liftOff = liftOff; c.toFly = toFly; c.jetIntro = jetIntro
      c.subMode = subMode; c.whaleSharkInvite = whaleSharkInvite; c.daydream = daydream
      this.learnedCount = performed.size
      this.cachedHelpEntries = helpEntries({ ...c, performed })
    }
    this.help.update(this.cachedHelpEntries, daydream ? 'corner' : this.touch.layout || locked ? 'drum' : 'column', now)
  }
  /** A tap or click on a help row: the same as the key or button it names. */
  private nearVehiclePad(): boolean {
    if (!this.ground || !this.self) return false
    if (this.padDirty) {
      this.padDirty = false
      const pad = (this.ground.materializationPoint?.() ?? this.ground.spawnPoint(0)).position
      this.padX = pad.x
      this.padZ = pad.z
    }
    const dx = wrapDelta(this.self.x, this.padX, this.ground.size)
    const dz = wrapDelta(this.self.z, this.padZ, this.ground.size)
    const alt = this.telemetry.altitude
    return dx * dx + dz * dz + alt * alt < 35 * 35
  }

  private fillVehiclePicker(dialog: HTMLDialogElement): void {
    const current = this.activeVehicleKind === 'buggy' ? 'buggy-syn3h' : this.activeVehicleKind
    const picker = dialog.querySelector('.wi-vehicle-picker')!
    picker.replaceChildren(...playVehicles().map(vehicle => {
      const button = vehicleOption(vehicle, vehicle.id === current)
      button.onclick = () => { this.switchVehicle(vehicle.id); dialog.close() }
      return button
    }))
  }

  private openVehicleSwitcher(): void {
    if (this.element.querySelector('.play-help-dialog')) return
    const wasLocked = document.pointerLockElement === this.game.canvas
    const opener = typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined
    this.releaseCursor()
    const dialog = document.createElement('dialog')
    dialog.className = 'play-help-dialog modal-card wi-glass'
    dialog.tabIndex = -1
    dialog.setAttribute('closedby', 'any')
    dialog.setAttribute('aria-labelledby', 'vehicle-switcher-title')
    dialog.innerHTML = `<header data-scroll-header-rule><h2 id="vehicle-switcher-title">Vehicle Switcher</h2><button type="button" class="card-close" aria-label="Close">${CARD_CLOSE}</button></header>
      <section data-scroll-header-body><p>Choose a vehicle. ${this.touch.inUse ? "You can also switch in the Game card." : "Press V to switch again."}</p>
      <div class="wi-vehicle-picker" role="radiogroup" aria-label="Vehicle"></div></section>`
    const closeSwitcher = () => {
      if (!dialog.open) return
      dissolveModalOut(dialog, { shell: this.element, key: 'vehicle-switcher' })
      dialog.close()
    }
    dialog.querySelector('button')!.onclick = closeSwitcher
    dialog.addEventListener?.('cancel', event => { event.preventDefault(); closeSwitcher() })
    dialog.addEventListener?.('click', event => { if (event.target === dialog) closeSwitcher() })
    this.fillVehiclePicker(dialog)
    const section = dialog.querySelector('section')
    const configs = vehicleConfigs(this.activeVehicleKind)
    if (configs.length > 1) {
      const cfgPicker = document.createElement('div')
      cfgPicker.className = 'wi-config-picker'
      cfgPicker.setAttribute('role', 'radiogroup')
      cfgPicker.setAttribute('aria-label', 'Vehicle configuration')
      for (const cfg of configs) {
        const button = configOption(cfg, cfg.id === this.activeVehicleConfig)
        button.onclick = () => { this.switchVehicleConfig(cfg.id); closeSwitcher() }
        cfgPicker.append(button)
      }
      section?.append(cfgPicker)
    }
    const tintControls = createTintControls({
      initial: this.tintTransition ? this.currentColors() : tintFor(this.choice),
      onColor: (key, value) => this.setTint(key, value),
      onRandomize: () => this.randomizeTint(),
      onOpenPalette: () => this.openColorPalette(),
    })
    section?.append(tintControls.element)
    this.vehicleSwitcherTintSync = () => tintControls.sync(this.tintTransition ? this.currentColors() : tintFor(this.choice))
    dialog.onclose = () => {
      this.vehicleSwitcher = null
      this.vehicleSwitcherTintSync = null
      this.syncThrottleBlock()
      dialog.remove()
      if (wasLocked && this.playing && !this.menuVisible && !this.userPaused) void this.captureCursor()
      else if (opener?.isConnected && !opener.closest('[hidden], [inert]')) opener.focus({ preventScroll: true })
    }
    this.element.append(dialog)
    dialog.showModal()
    dialog.focus?.({ preventScroll: true })
    appearModal(dialog, { shell: this.element, key: 'vehicle-switcher' })
    this.vehicleSwitcher = dialog
    this.syncThrottleBlock()
  }

  private helpAction(action: HelpAction): void {
    if (action === 'vehicles') { this.openVehicleSwitcher(); return }
    if (action === 'dismiss') { this.jetIntro.done(); return }
    if (action === 'flight') this.game.input.pressSpecial()
    else if (action === 'zorb') this.game.input.toggleZorb()
    else this.game.input.requestFlip()
    this.audio.cue('click')
  }
  /**
   * The Zorb control to pulse: the ZORB thumb button on touch, or the Zorb row of the left
   * column. The row fades while the cursor is captured; the help's Zorb prompt says it then.
   */
  private zorbControl(): HTMLElement | null {
    return this.touch.inUse ? this.touch.element.querySelector<HTMLElement>('[data-action="zorb"]') : this.accessories.element.querySelector<HTMLElement>('.acc-row[data-id="zorb"]')
  }
  private zorbCue: { on: boolean; el: HTMLElement | null } = { on: false, el: null }
  /**
   * Pulse the Zorb control while a sunk buggy should reach for it (PlayHints.zorbCue). Runs every
   * frame; looks for the control only when the cue starts, and touches the DOM only on a change.
   */
  cueZorb(on: boolean): void {
    on = on && !disableContextTips.value
    if (on === this.zorbCue.on) { if (on && this.zorbCue.el?.classList.contains('acc-row')) this.accessories.wake(); return }
    this.zorbCue.el?.classList.remove('is-cued')
    this.zorbCue = { on, el: on ? this.zorbControl() : null }
    this.zorbCue.el?.classList.add('is-cued')
  }
  private toggleHelp(): void {
    const hint = this.element.querySelector<HTMLElement>('.spawn-help')!
    if (!hint.hidden && hint.classList.contains('is-full')) this.hideHelp(); else this.showHelp()
  }
  /**
   * The room's side of the player panel (main.ts, once joined): mute for everyone, who may
   * moderate whom, eject with a banish, bot traits. Call again with {} on leaving.
   */
  setPlayerHooks(hooks: Shell['playerHooks']): void {
    this.playerHooks = hooks
    this.syncSessionRoster(true)
  }
  /** The room's active banishes, for moderators (an empty list hides the Banished fold). */
  setBanishes(list: readonly Banish[], lift: ((id: string) => void) | null): void { this.banished.set(list, lift) }
  /**
   * The room's host changed (the server's 'game' host event): one clear line in the bottom
   * stack. `moderates` is whether the new host may mute and eject in this kind of world.
   */
  announceHost(name: string, self: boolean, moderates: boolean): void {
    this.showRoomNotice(self
      ? `You are now the host of this world.${moderates ? ' You can mute and eject players.' : ''}`
      : `${name} is now the host.`, [])
  }
  /**
   * This player was ejected (the server closed the socket): back to the lobby, with one clear
   * line saying who did it and when they may return.
   */
  ejected(by: string, banish: string, seconds: number | null): void {
    const when = banish === 'none' ? 'You can go back in any time.'
      : seconds === null ? 'You cannot return to it.'
      : `You can return in ${seconds >= 3600 ? `${formatInt(Math.round(seconds / 3600))} hours` : `${formatInt(Math.max(1, Math.round(seconds / 60)))} minutes`}.`
    this.playerPanel?.close(false)
    this.showRoomNotice(`You were ejected from this world by ${by}. ${when}`, [], true)
    if (this.started) {
      // As in answerExit: the pause ends first, or the lobby opens under the pause veil (#988).
      if (this.userPaused) { if (this.pauseControl) this.pauseControl.resume('user'); else this.applyPause(false, null) }
      this.leaveForLobby()
      clearMushroomTrips()
      this.onLeaveWorld?.()
      void this.ascent()
    }
  }
  /** Who is in the room, as names are shown (main.ts). */
  setPlayerRoster(roster: PlayerRoster): void {
    this.roster = roster
    this.matchHud.setRoster(roster)
    this.sessionChatUnsubscribe?.()
    this.sessionChatUnsubscribe = this.sessionNet()?.chat.onChange(() => this.syncSessionRoster(true))
    this.syncSessionRoster(true)
  }
  private roster: PlayerRoster = () => []

  private sessionNet(): NetClient | undefined {
    return (window as unknown as { miraNet?: NetClient }).miraNet
  }

  private setRequestedBots(value: number | string): void {
    if (canManageBots()) params.set(botCount.def.id, value)
    this.syncSessionBots()
  }

  private sessionBotsReset?: ReturnType<typeof resetButton>
  private sessionBotsNote?: HTMLElement
  private sessionBotsKeep?: { field: HTMLElement; input: HTMLInputElement; set(on: boolean): void }
  private sessionBotsNear?: { field: HTMLElement; input: HTMLInputElement; set(on: boolean): void }
  private localBotStatus?: { count(): number; cap(): { reason: 'quality' | 'room' | 'performance'; limit: number } | null }
  setLocalBotStatus(hooks: { count(): number; cap(): { reason: 'quality' | 'room' | 'performance'; limit: number } | null }): void {
    this.localBotStatus = hooks
    this.syncSessionRoster(true)
  }
  private syncSessionBots(): void {
    const { input, output, minus, plus } = this.sessionBots
    const net = this.sessionNet()
    const count = botCount.value, editable = canManageBots(), keep = botsKeepCount.value, near = botsSpawnNearPlayer.value
    const cap = (!net?.connected || net.isHost) ? (this.localBotStatus?.cap() ?? null) : null
    const capKey = cap ? `${cap.reason}:${cap.limit}:${qualityBudget().name}` : ''
    const key = `${count}:${this.sessionBotCount}:${editable}:${keep}:${near}:${capKey}`
    if (input.value !== String(count)) input.value = String(count)
    if (key === this.sessionBotsKey) return
    this.sessionBotsKey = key
    const label = count === this.sessionBotCount ? formatInt(count) : `${formatInt(count)} requested · ${formatInt(this.sessionBotCount)} in room`
    if (output.textContent !== label) output.textContent = label
    input.disabled = !editable
    output.classList.toggle('is-disabled', !editable)
    this.sessionBotsReset?.set({ changed: editable && count !== botCount.def.default, defaultText: String(botCount.def.default), name: 'Bots' })
    minus.disabled = !editable || count <= Number(input.min)
    plus.disabled = !editable || count >= Number(input.max)
    if (this.sessionBotsKeep) {
      this.sessionBotsKeep.field.classList.toggle('is-locked', !editable)
      this.sessionBotsKeep.input.disabled = !editable
      this.sessionBotsKeep.set(keep)
    }
    if (this.sessionBotsNear) {
      this.sessionBotsNear.field.classList.toggle('is-locked', !editable)
      this.sessionBotsNear.input.disabled = !editable
      this.sessionBotsNear.set(near)
    }
    if (this.sessionBotsNote) {
      let note = ''
      if (cap && count !== this.sessionBotCount) {
        if (cap.reason === 'quality') note = `Capped at ${cap.limit} by ${qualityBudget().name} quality. Turn on Keep full count to override.`
        else if (cap.reason === 'room') note = `Limited to ${cap.limit} by room capacity (12 vehicles max).`
        else note = `Paced to ${cap.limit} for frame rate. Turn on Keep full count to override.`
      }
      this.sessionBotsNote.textContent = note
      this.sessionBotsNote.hidden = !note
    }
  }

  private syncSessionRoster(force = false): void {
    const net = this.sessionNet()
    // Ping and delay move independently of the roster. Keep stable identities and marks until
    // its row text or membership changes; pause and chat settings can refresh it independently.
    const rows = this.sessionLines.filter(line => /^([ >]) /.test(line)).join('\n')
    const peers = net?.connected ? net.players : undefined
    const localCount = !net?.connected ? (this.localBotStatus?.count() ?? 0) : ''
    const key = `${peers ? net?.id : ''}:${net?.hostId ?? 0}:${net?.micsRevision ?? 0}:${localCount}\n${rows}`
    let membershipChanged = peers?.size !== this.sessionPeers?.size
    if (!membershipChanged && peers) {
      for (const [id, peer] of peers) {
        if (this.sessionPeers?.get(id) !== peer) { membershipChanged = true; break }
      }
    }
    if (membershipChanged) this.sessionPeers = peers && new Map(peers)
    if (force || membershipChanged || key !== this.sessionRosterKey) {
      this.sessionRosterKey = key
      this.refreshSessionPlayers(net)
    }
    this.hudBoard.setStatus(this.sessionLines, this.sessionPlayers,
      diagnostics.value && this.inspector.open && this.sessionCard.classList.contains('is-open'))
    this.syncSessionBots()
  }

  private refreshSessionPlayers(net: NetClient | undefined): void {
    let players: SessionPlayer[] | undefined
    if (net?.connected) {
      players = this.roster().map(player => {
        const self = player.id === net.id
        const king = net.mode === MODE_KOTH && player.id === net.game.koth.holder
        return {
          ...player, self, king, host: player.id === net.game.host,
          score: net.game.scores[player.id] ?? 0,
          it: king || (net.mode !== MODE_KOTH && player.id === net.game.it),
          paused: !player.bot && (self ? (this.pauseControl?.paused ?? this.userPaused) : net.pausedOf(player.id)),
          micOpen: net.micOpenOf(player.id),
          muted: !self && net.chat.muted.has(player.id),
        }
      }).sort((a, b) => Number(a.bot) - Number(b.bot) ||
        (net.players.get(a.id)?.slot ?? 0) - (net.players.get(b.id)?.slot ?? 0) || a.id - b.id)
    }
    this.sessionPlayers = players
    const reconnecting = Boolean(net && !net.connected && this.started && !this.menuVisible)
    this.playerPanel?.update(players, id => this.hudBoard.nameButton(id), reconnecting)
    this.sessionBotCount = players ? players.filter(player => player.bot).length : (this.localBotStatus?.count() ?? 0)
    const people = players ? players.length - this.sessionBotCount : this.sessionLines.filter(line => parseScoreRow(line)).length
    if (people !== this.playerCount) { this.playerCount = people; this.updateInvite() }
  }

  setStatus(lines: readonly string[]): void {
    this.sessionLines = lines
    this.board.setStatus(lines)
    this.syncSessionRoster()
  }
  /**
   * The bearing the compass readout shows, the same as the minimap's top: the camera's
   * heading when the map is heading up, your vehicle's when it is north up.
   */
  private compassHeading(): number { return mapNorthUp.value || !this.minimap ? this.self?.heading ?? 0 : this.minimap.turn }
  private launchPhase = 0
  /** Launch mode (#922): 0 off, 1 armed, 2 spinning up, 3 ready. The plate over the reticle says so, whatever the
   *  instruments and the cursor are doing, and touch relabels BRAKE. The plate's word stays through its fade out. */
  private setLaunchPhase(phase: number): void {
    if (phase === this.launchPhase) return
    this.launchPhase = phase
    this.touch.setLaunchArmed(phase > 0)
    if (phase > 0) this.launchWord.textContent = phase === 3 ? 'READY' : phase === 2 ? 'SPIN UP' : 'ARMED'
    this.launchPlate.dataset.phase = String(phase)
  }
  private lastSpeedInt = NaN
  private lastSpeedUnit = ''
  private speedUnitEl?: HTMLElement | null
  setSpeed(metresPerSecond: number): void {
    const rounded = Math.round(speedValue(metresPerSecond))
    if (rounded !== this.lastSpeedInt) {
      this.lastSpeedInt = rounded
      setLiveText(this.speed, formatInt(rounded))
    }
    const unit = speedUnit()
    if (unit !== this.lastSpeedUnit) {
      this.lastSpeedUnit = unit
      const el = this.speedUnitEl ?? (this.speedUnitEl = this.speed.nextElementSibling as HTMLElement | null)
      if (el) setLiveText(el, unit.toUpperCase())
    }
  }
  // Installed only by the opt-in renderer. Eligibility belongs to the shell
  // because it owns both the entry transition and the manual quality veil.
  driveGlassFrame?: (playing: boolean, eligible: boolean) => void
  private lastUiFrost = ''
  private lastDocGfxNum = -1
  private lastQualityLevel = -1
  private lastGfxLevelVal: unknown = null
  private lastFrostLevel = -1
  private lastGlassBlur: boolean | null = null
  private lastFrostPlaying = false
  private bootSettled = false
  private lastLobbySeed: number | null = null
  private lastLobbyTime = NaN
  private lastLobbyClockMin = -1
  private lastLobbyLocalMin = -1

  /** Lightweight pre-entry lobby tick while world physics/rendering are deferred (#505). */
  lobbyUpdate(): void {
    this.directoryFeed?.setActive(this.publicDirectoryVisible())
    if (this.biomeBanner?.open && (this.biomeBanner.isDirectory ? !this.publicDirectoryVisible() : !this.destinationBannerVisible())) {
      this.biomeBanner.close(false)
    }
    if (!this.menuVisible) return
    if (this.linkCard) this.openLinkCard()
    this.lobbySettings.update()
    this.mobileNudge.sync()
  }

  private updateCockpitZoom(): void {
    const visible = cockpitZoomDial.value && this.vehicleLabelsVisible && !this.aboutOpen && !this.transitioning && !this.qualityVeil && !this.game.input.suspended
    const mode = this.cinematic?.isScopeHeld ? CAMERA_MODE.ride : normalizeCameraMode(camMode.value)
    this.cockpitZoom.update(visible, mode, this.game.camera.fov)
  }

  private updateReadouts(): void {
    const wn = this.placeName(), pl = currentPlanet().label
    if (wn !== this.lastWorldName || pl !== this.lastPlanetLabel) {
      this.lastWorldName = wn; this.lastPlanetLabel = pl; this.lastWorldTitle = `${wn} · ${pl}`
    }
    const st = this.focusHudState
    st.speed = this.telemetry.speed
    st.speedScale = speedFullScale(this.activeVehicleKind)
    st.heightScale = heightFullScale(this.activeVehicleKind)
    st.altitude = this.telemetry.seaAltitude
    st.thrust = this.telemetry.thrust
    st.thrustHeld = this.telemetry.thrustHeld
    const rideDrive = omegaRideDriveTelemetry(
      this.drivenVehicle as { kind?: string; zorbed?: boolean; driveReadout?: number; object?: { userData?: { materializing?: boolean } } } | null,
      normalizeCameraMode(camMode.value) === CAMERA_MODE.ride,
      rideVisibilityMix(rideVehicleVisibility.value).solid,
    )
    st.drive = rideDrive?.drive
    st.driveOpacity = rideDrive?.opacity
    st.world = this.lastWorldTitle
    this.focusHud.update(true, st)
  }

  private syncFrost(): void {
    const qLevel = qualityLevel()
    const gfxVal = graphicsLevel.value
    const liveLevel = levelNumber(qualityParam.value)
    if (qLevel !== this.lastQualityLevel || gfxVal !== this.lastGfxLevelVal || liveLevel !== this.lastFrostLevel || glassBlur.value !== this.lastGlassBlur || this.playing !== this.lastFrostPlaying) {
      this.lastQualityLevel = qLevel
      this.lastGfxLevelVal = gfxVal
      this.lastFrostLevel = liveLevel
      this.lastGlassBlur = glassBlur.value
      this.lastFrostPlaying = this.playing
      const gfxNum = qLevel >= 2 ? 0 : levelNumber(gfxVal)
      // In play below High the glass drops its blur (#810, hudFrost.ts). GlassPost reads the same setting.
      const frost = uiFrostState({ budgetFrost: qualityBudget().uiFrost, ladderStep: qLevel, blurInPlay: glassBlur.value, playing: this.playing })
      if (this.lastUiFrost !== frost) { this.lastUiFrost = frost; this.element.dataset.uiFrost = frost }
      if (this.lastDocGfxNum !== gfxNum) { this.lastDocGfxNum = gfxNum; document.documentElement.dataset.gfx = String(gfxNum) }
    }
  }

  update(dt = 0): void {
    this.directoryFeed?.setActive(this.publicDirectoryVisible())
    if (this.biomeBanner?.open && (this.biomeBanner.isDirectory ? !this.publicDirectoryVisible() : !this.destinationBannerVisible())) {
      this.biomeBanner.close(false)
    }
    if (this.linkCard) this.openLinkCard()
    if (this.firstLook.stands) this.firstLook.update(dt, this.playing && !this.transitioning && !/^(loading|ready)$/.test(document.documentElement.dataset.boot ?? ''))
    if (this.twins) this.updateTwinController()
    if (this.tintTransition.update(dt)) {
      this.onTint?.(this.tintTransition.current.body, this.tintTransition.current.accent, false, this.trimColor)
      this.vehicleSwitcherTintSync?.()
      if (this.colorPalette?.isOpen) this.colorPalette.syncLiveColors()
    }
    const hover = this.drivenVehicle
    if (hover?.kind === 'hovercraft' && !this.hoverSubModeParam) this.hoverSubModeParam = params.get('hover.subMode')
    const subEnabled = hover?.kind === 'hovercraft' && Boolean(this.hoverSubModeParam?.value)
    const subActive = subEnabled && hover.wingsOpen && !hover.zorbed
    const canDive = subEnabled && !subActive && !hover.zorbed && 'canEnterSub' in hover && Boolean(hover.canEnterSub)
    this.hoverSubMode = subActive ? 'sub' : canDive ? 'dive' : null
    this.game.input.hoverSubTrim = subActive
    this.game.input.hoverStrafeEnabled = this.activeVehicleKind === 'hovercraft' && hoverStrafeThrust.value > 0
    this.touch.setHoverSub(subEnabled, subActive, canDive)
    this.touch.setJetThrottleLatch(hover?.kind === 'jet' && !hover.zorbed ? hover.throttleLatchState : null)
    this.touch.update()
    this.updateCockpitZoom()
    const now = performance.now()
    this.updateSkyTooltip(now)
    const mapAdmin = confirmedMapAdmin()
    if (this.mapAdmin !== mapAdmin) {
      this.mapAdmin = mapAdmin
      this.minimap?.refreshMapAccess()
      this.inspector.rebuild()
    }
    // The camera has moved for this frame already (the chase camera updates before the shell).
    const inWorld = this.playing && !this.menuVisible && !this.transitioning
    if (!this.menuVisible) this.viewHeading = cameraHeading(this.game.camera.quaternion, this.viewHeading)
    this.guide.update(dt, this.self, this.viewHeading, inWorld, interfaceMode.value === 2 || (this.touch.layout && this.inspector.open), this.inspector.open)
    if (this.lobbySpotlight.open) this.lobbySpotlight.update(dt)
    if (this.minimap) {
      const mapVisible = showMinimap.value && effectiveMapShow(hasCreatorAccess())
      this.minimap.setVisible(mapVisible)
      if (!this.menuVisible && mapVisible) {
        this.minimap.setNorthUp(mapNorthUp.value)
        this.minimap.setView(this.viewHeading)
        this.minimap.setGuide(this.guide.waypoint.target ? this.guide.waypoint.at : null, this.guide.waypoint.shown)
        this.minimap.update(now)
      }
    }
    // A captured cursor alone is insufficient while a menu or another flow suspends input.
    const focus = this.syncPanels()
    const activePlay = this.started && !this.menuVisible && !this.game.input.suspended
    const held = activePlay && !this.game.input.typing && buggyForwardHeld(this.drivenVehicle)
    if (held === this.forwardHold.hidden) this.forwardHold.hidden = !held
    this.performancePanel.setContext(activePlay, focus)
    this.raceHud.update(activePlay, focus, this.self, this.ground?.size)
    const diag = diagnostics.value
    if (diag !== this.lastDiagnostics) {
      this.lastDiagnostics = diag
      this.element.classList.toggle('show-diagnostics', diag)
      this.switches.get('diagnostics')!(diag)
    }
    this.gearSelector.update(focus)
    this.accessories.update(this.drivenVehicle, now)
    this.updateContextHelp(dt, now)
    this.touch.setFlipReady(this.drivenVehicle?.canFlip ? 'flip' : this.drivenVehicle?.canLift ? 'lift' : null)
    const airLift = this.drivenVehicle?.kind === 'cyber'
      && 'thrusterAirborne' in this.drivenVehicle
      && Boolean((this.drivenVehicle as { thrusterAirborne?: boolean }).thrusterAirborne)
    this.touch.setAirLiftReady(airLift)
    this.setLaunchPhase(activePlay ? this.drivenVehicle?.launch?.phase ?? 0 : 0)
    if (this.inspector.open) this.updateGI()
    if (this.started && !this.menuVisible) {
      if (!focus && this.inspector.open) this.inspector.update()
      this.updateReadouts()
    }
    // The stylesheet drops frost at the lowest graphics level.
    // Frost goes at the lowest graphics level, and when the quality ladder is shedding post effects.
    if (this.driveGlassFrame) {
      let bootOk = this.bootSettled
      if (!bootOk) {
        const boot = document.documentElement.dataset.boot
        bootOk = boot !== 'loading' && boot !== 'ready'
        if (bootOk) this.bootSettled = true
      }
      this.driveGlassFrame(this.playing, !this.transitioning && !this.qualityVeil && !this.userPaused &&
        !this.game.holdDraws && !this.game.quality.isLoading && !document.hidden && bootOk)
    }
    this.syncFrost()
    if (!this.menuVisible) return
    this.lobbySettings.update()
    this.mobileNudge.sync()
    const dom = this.lobbyDom
    const seedVal = worldSeed.value
    if (document.activeElement !== dom.seed && dom.seed.dataset.dirty !== 'true' && seedVal !== this.lastLobbySeed) {
      this.lastLobbySeed = seedVal
      assign(dom.seed, 'value', String(seedVal))
    }
    const time = currentHour()
    // This block runs every frame while the lobby shows, so each write below happens only on a
    // change: a same-value write of a reflected attribute (disabled, hidden, min, max) still counts
    // as an attribute change and restyles the page through the shell's :has() rules (liveText.ts).
    if (time !== this.lastLobbyTime) {
      this.lastLobbyTime = time
      assign(dom.skyTime, 'value', String(time))
      const hh = Math.floor(time) % 24, mm = Math.floor((time % 1) * 60), clockMin = hh * 60 + mm
      if (clockMin !== this.lastLobbyClockMin) {
        this.lastLobbyClockMin = clockMin
        setLiveText(dom.skyTimeValue, `${hh < 10 ? '0' : ''}${hh}:${mm < 10 ? '0' : ''}${mm}`)
      }
    }
    // The hour where the camera stands on the round planet (#651), the planet's hour before a
    // world's sky has run; formatted like the slider's.
    const local = localHourOr(time)
    const lh = Math.floor(local) % 24, lm = Math.floor((local % 1) * 60), localMin = lh * 60 + lm
    if (localMin !== this.lastLobbyLocalMin) {
      this.lastLobbyLocalMin = localMin
      setLiveText(dom.skyLocalValue, `${lh < 10 ? '0' : ''}${lh}:${lm < 10 ? '0' : ''}${lm}`)
    }
    const editable = canEditWorld(), connection = hostControls()
    const net = connection?.connected ? connection : undefined
    const planet = currentPlanet()
    this.syncWorldBiome(planet.id)
    // A guest who came by an invite link is shown that world and no other until they are in
    // the room, where the host's lock decides.
    const invitedOnly = this.invited && !this.started
    if (this.worldDirty) {
      this.worldDirty = false
      dom.planetCurrent.textContent = `${this.placeName()}, ${/^[aeiou]/i.test(planet.label) ? 'an' : 'a'} ${planet.label.toLowerCase()} world. ${planet.centre}.${invitedOnly ? ' You were invited to this world.' : ''}`
      this.updateInvite()
    }
    this.refreshGalaxyLabels(editable && !invitedOnly)
    const controlsDisabled = !editable || invitedOnly
    for (const input of dom.worldControlInputs) assign(input, 'disabled', controlsDisabled)
    for (const note of dom.worldLockNotes) assign(note, 'hidden', editable)
    this.paramPanel?.setWorldEditable(editable)
    assign(dom.worldReset, 'disabled', !editable)
    this.switches.get('host-lock')!(net?.locked ?? false)
    assign(dom.hostLock, 'hidden', !net?.isHost)
    setLiveText(dom.hostNote, !net ? 'Join a room to manage shared settings.' : !editable ? 'Sliders locked by host.' : net.isHost ? 'You are the host.' : 'Shared sliders are open.')
    const mode = params.get('game.mode')
    // Explore is the default and has no game: no scores, nobody "it". The player list stays.
    this.element.classList.toggle('is-explore', !mode || Number(mode.value) === 2)
    const bots = params.get('bots.count')
    assign(dom.botsRow, 'hidden', !bots)
    if (bots) { assign(dom.botsInput, 'disabled', !canManageBots() || invitedOnly); assign(dom.botsInput, 'min', String(bots.def.min ?? 0)); assign(dom.botsInput, 'max', String(bots.def.max ?? MAX_WORLD_BOTS)); assign(dom.botsInput, 'value', String(bots.value)); setLiveText(dom.botsOutput, formatInt(Number(bots.value))) }
    const keep = params.get('bots.keepCount')
    assign(dom.keepRow, 'hidden', !bots || !keep)
    if (keep && dom.keepInput.checked !== (keep.value === true)) dom.keepInput.checked = keep.value === true
    const near = params.get(botsSpawnNearPlayer.def.id)
    assign(dom.nearRow, 'hidden', !bots || !near)
    if (near && dom.nearInput.checked !== (near.value === true)) dom.nearInput.checked = near.value === true
  }
  dispose(): void {
    clearShaderCoveredPredicate(this.shaderCovered)
    this.padUnsub?.(); this.padUnsub = undefined
    this.sessionChatUnsubscribe?.(); this.sessionChatUnsubscribe = undefined
    this.pauseFade?.cancel()
    this.whisper(false)
    this.biomeEntryPending?.abort(); this.biomeEntryPending = undefined
    clearTimeout(this.roomNoticeTimer); this.roomNoticeSeen?.abort(); clearTimeout(this.shotTimer); clearTimeout(this.tipsFade); clearTimeout(this.livePhotoStatusTimer)
    this.livePhotoSession?.abort(); this.livePhotoSession = undefined
    if (this.twinChooser?.open) this.closeTwinChooser(false)
    if (this.vehicleSwitcher?.open) this.vehicleSwitcher.close()
    this.qualityVeil?.remove(); this.qualityVeil = null
    this.skyTooltip?.dispose()
    this.colorPalette?.dispose(); this.colorPalette = null
    this.toastParamUnsub?.(); this.toastParamUnsub = undefined
    this.toastStack.dispose()
    this.exitLivePhoto(false); this.abort.abort(); this.chipSizes.disconnect(); this.releaseCursor(); this.pauseUnsubscribe?.(); this.pauseUnsubscribe = undefined; clearTimeout(this.tintTimer); clearTimeout(this.mobileNudgeTimer); clearTimeout(this.radialWarmupTimer); cancelModalDissolve(null, 'exit-confirm'); cancelModalDissolve(null, 'in-play-about'); cancelModalDissolve(null, 'vehicle-switcher'); cancelModalDissolve(null, 'twin-chooser'); this.performancePanel.dispose(); this.lobbySettings.dispose(); this.aboutSheet.dispose(); this.keepSheet.dispose(); this.lobbyKeep?.dispose(); this.mobileNudge.dispose(); this.updatesSheet.dispose(); this.gearSelector.dispose(); this.accessories?.dispose(); this.cockpitZoom?.dispose(); clearTimeout(this.customMapTimer); clearTimeout(this.helpTimer); this.helpInput?.abort(); this.help.dispose(); (this.playerPanel as { dispose?(): void } | undefined)?.dispose?.(); (this.banished as { dispose?(): void } | undefined)?.dispose?.(); (this.board as { dispose?(): void } | undefined)?.dispose?.(); (this.hudBoard as { dispose?(): void } | undefined)?.dispose?.(); this.inspector.dispose(); this.focusHud.dispose(); this.fpsMeter.dispose(); this.raceHud.dispose(); this.savedMoons?.dispose(); this.planetCards?.dispose(); this.galaxy?.dispose();  this.matchHud.dispose(); this.invite.dispose(); this.minimap?.dispose(); this.panels.dispose(); this.touch.dispose(); this.element.remove()
    this.game.input.throttleBlocked = false
    document.body.classList.remove('has-game-shell'); this.game.input.suspended = this.previousSuspended; this.game.input.mouseFire = false
  }
}

/** What the lobby needs to know about the physics engine's download (src/core/physicsGate.ts). */
export interface EngineGate {
  readonly state: 'loading' | 'waiting' | 'failed' | 'ready'
  readonly attempts: number
  readonly nextDelayMs: number
  retryNow(): void
  onChange(listener: () => void): () => void
}

/**
 * The lobby, built before the game has its renderer, physics engine or world, so it is drawn
 * and usable while they arrive (the veil lifts when the Shell is built). Entering a world
 * before they are ready waits: the request is kept, the same "Preparing world" line a normal
 * entry shows says so in `.bottom-stack`, and the entry is made the moment `ready` is called.
 * If the physics download fails, the line says so calmly, counts down to the automatic retry,
 * or shows the connection message after persistent failure, with Try again now. Nothing is lost
 * and the page never needs a reload.
 */
export function createLobby(game: Game, gate: EngineGate, entryName?: string | null, onWaiting?: () => void, previews?: PublicPreviews, straightIn = false): { shell: Shell; audio: GameAudio; ready(): void; dispose(): void } {
  const audio = new GameAudio(game.camera)
  const shell = new Shell(game, audio, entryName, previews, straightIn)
  const stack = shell.bottomStack
  const line = document.createElement('div')
  line.className = 'entry-warm-progress entry-wait liquid-glass'
  line.setAttribute('role', 'status')
  const text = document.createElement('span')
  const retry = document.createElement('button')
  retry.type = 'button'; retry.className = 'entry-wait-retry liquid-glass'; retry.innerHTML = noticeIcon('reload') + 'Try again now'; retry.hidden = true
  retry.addEventListener('click', () => gate.retryNow())
  line.append(text, retry)
  let pending: (() => void) | undefined, countdown: ReturnType<typeof setInterval> | undefined
  let releasePendingAudio: (() => void) | undefined
  const events = new AbortController()

  // Keep lobby settings and generated score ticking while Game.init awaits physics and renderer.
  let preLoop = true, frameId = 0, prevAt = performance.now()
  const stopPreLoop = () => {
    if (!preLoop) return
    preLoop = false
    cancelAnimationFrame(frameId)
  }
  const preTick = (now: number) => {
    if (!preLoop) return
    const dt = Math.min(0.25, Math.max(0, (now - prevAt) / 1000))
    prevAt = now
    shell.update(dt)
    audio.update()
    frameId = requestAnimationFrame(preTick)
  }
  frameId = requestAnimationFrame(preTick)

  let stackLayoutDirty = false
  const resetStackLayout = () => {
    if (!stackLayoutDirty) return
    stackLayoutDirty = false
    for (const prop of ['bottom', 'left', 'max-width']) stack.style.removeProperty(prop)
  }
  // Keep `.bottom-stack` clear of the lobby's corner docks while `.entry-wait` is showing:
  // between them where wide enough (>= 300 px), else above them (upright phones).
  const clearControls = () => {
    resetStackLayout()
    if (!pending || !line.isConnected || shell.playing) return
    const box = stack.getBoundingClientRect()
    let top = innerHeight, from = 0, to = innerWidth, hit = false
    for (const el of shell.element.querySelectorAll<HTMLElement>('.lobby-gear-dock, .lobby-version-dock')) {
      if (getComputedStyle(el).visibility === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height || r.top >= box.bottom || r.bottom <= box.top) continue
      top = Math.min(top, r.top)
      if (r.left < box.right && r.right > box.left) hit = true
      if (r.left + r.width / 2 < innerWidth / 2) from = Math.max(from, r.right); else to = Math.min(to, r.left)
    }
    if (!hit) return
    const room = to - from - 32
    stackLayoutDirty = true
    if (room >= 300) { stack.style.left = `${Math.round(from + 16 + room / 2)}px`; stack.style.maxWidth = `${Math.round(room)}px` }
    else stack.style.bottom = `${Math.round(innerHeight - top + 12)}px`
  }
  addEventListener('resize', () => { if (pending && line.isConnected) clearControls() }, { signal: events.signal })

  const show = () => {
    clearInterval(countdown); countdown = undefined
    if (!pending) { line.remove(); resetStackLayout(); return }
    if (line.parentElement !== stack) stack.append(line)
    const waiting = gate.state === 'waiting', failed = gate.state === 'failed'
    retry.hidden = !waiting && !failed
    if (failed) {
      text.textContent = 'The physics engine could not be downloaded. Check your connection, then try again.'
      clearControls(); requestAnimationFrame(() => { if (line.isConnected) clearControls() })
      return
    }
    if (!waiting) {
      text.textContent = gate.attempts > 1 ? 'Fetching the physics engine again' : 'Preparing world'
      clearControls(); requestAnimationFrame(() => { if (line.isConnected) clearControls() })
      return
    }
    const due = performance.now() + gate.nextDelayMs
    const say = () => { text.textContent = `The physics engine has not arrived. Trying again in ${Math.max(1, Math.ceil((due - performance.now()) / 1000))} s.` }
    say(); clearControls(); requestAnimationFrame(() => { if (line.isConnected) clearControls() })
    countdown = setInterval(say, 500)
  }
  const stopGate = gate.onChange(show)
  shell.deferEntry = (enter, flying) => {
    if (flying) {
      recordStartupPlayRequest()
      releasePendingAudio?.()
      releasePendingAudio = undefined
      pending = enter
      line.remove()
      resetStackLayout()
      return true
    }
    if (!pending) {
      releasePendingAudio = audio.holdLoadingAudio()
      recordStartupPlayRequest()
    }
    void audio.unlock().catch(() => {})
    pending = enter
    show()
    onWaiting?.()
    return true
  }
  return {
    shell, audio,
    ready() {
      stopPreLoop(); stopGate(); events.abort(); shell.deferEntry = shell.chooseFirstWorld = undefined
      const enter = pending
      const releaseAudio = releasePendingAudio
      pending = undefined; releasePendingAudio = undefined
      shell.resumeDeferredEntry(() => { show(); enter?.() }, releaseAudio)
    },
    dispose() {
      stopPreLoop(); stopGate(); events.abort(); clearInterval(countdown); line.remove(); resetStackLayout()
      shell.dispose(); audio.dispose()
    },
  }
}

/** Call after creating the player, before constructing ParamPanel. Adds the lobby built by createLobby to the game. */
export function attachGameShell(game: Game, player: Vehicle, terrain: Terrain, shell: Shell, audio: GameAudio): { shell: Shell; audio: GameAudio; setPlayer: (player: Vehicle) => void; dispose: () => void } {
  shell.bindCanvas(game.canvas)
  game.add(shell, 'Shell and lobby')
  shell.setVehicleKind(player.kind, player.config); shell.setTerrain(terrain); audio.setPlayer(player,terrain)
  let activePlayer = player
  activePlayer.name = shell.playerName
  // Read the body directly: the HUD snapshot can still describe the previous world
  // when a room rebuild moves the spawn between animation frames.
  shell.arrivalVehicle = () => {
    const p = activePlayer.body.translation(), q = activePlayer.body.rotation()
    return { x: p.x, z: p.z, heading: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)), altitude: p.y - terrain.heightAt(p.x, p.z) }
  }
  const hints = new PlayHints(); let height = new HeightAboveGround()
  // A colour picked in play repaints the local vehicle at once and, once settled, tells the room.
  shell.onTint = (body, accent, commit, trim) => {
    // A commit only announces: the vehicle already shows these colours, or is easing to them.
    if (!commit) activePlayer.setColors(body, accent, trim, shell.skinColor)
    if (commit) (window as unknown as { miraNet?: { setProfile?(profile: { colors: PlayerTint }): void } }).miraNet?.setProfile?.({ colors: { body, accent, trim, skin: shell.skinColor } })
  }
  // A rename in the Me card: this vehicle's own label and the room follow at once.
  shell.onRename = name => {
    activePlayer.name = name
    ;(window as unknown as { miraNet?: { setName?(name: string): void } }).miraNet?.setName?.(name)
  }
  const selfMark: MapEntity = { x: 0, z: 0, heading: 0, color: '#ffffff', zorbed: false, self: true }
  const audioMotion = { speed: 0, throttle: 0, airborne: false }
  const hintInput = {
    kind: activePlayer.kind, touch: false, altitude: 0, speed: 0, steer: 0, pitch: 0, throttle: 0,
    hoverMode: true, canLiftOut: false, canLift: false, zorbed: false, zorbAvailable: true, x: 0, z: 0, drives: false,
  }
  const tipInput: Omit<TipInput, 'touch' | 'tagAllowed'> = {
    kind: activePlayer.kind, x: 0, y: 0, z: 0, brakes: false, special: false, fire: false, zorbed: false,
  }
  // Over the player's own roof, so after the camera and the vehicle have moved this frame.
  const guideArrow = game.add(new GuideArrow(game, shell.guide.waypoint, () => shell.playing && !shell.transitioning && interfaceMode.value !== 2 ? activePlayer : null), 'Guide arrow')
  const bridge = game.add({ update(dt = 0) {
    const v = activePlayer.body.linvel(), p = activePlayer.body.translation(), speed = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
    shell.setSpeed(speed)
    const q = activePlayer.body.rotation()
    const heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
    selfMark.x = p.x; selfMark.y = p.y; selfMark.z = p.z; selfMark.heading = heading; selfMark.color = activePlayer.colors.body; selfMark.zorbed = activePlayer.zorbed
    shell.setMapSelf(selfMark)
    shell.setDrivenVehicle(activePlayer)
    // Sample ground height once per frame and reuse across telemetry, audio motion, and play hints.
    const groundY = terrain.heightAt(p.x, p.z)
    const clearance = p.y - groundY
    // Height above ground (contact surfaces, 0 when resting) for the arrival camera; the ALT
    // readout shows the contact surfaces' height above sea level instead.
    const jet = activePlayer as { thrustReadout?: number; throttleLatchState?: 0 | 1 | null }
    const latched = activePlayer.kind === 'jet' && !activePlayer.zorbed && (jet.throttleLatchState === 0 || jet.throttleLatchState === 1)
    shell.setTelemetry(speed, height.read(activePlayer, p.y, groundY), activePlayer.kind === 'jet' && !activePlayer.zorbed ? (jet.thrustReadout ?? activePlayer.input.z) : undefined, altitudeAboveSea(activePlayer.contactHeight()), latched)
    const input = activePlayer.input
    audioMotion.speed = speed
    audioMotion.throttle = activePlayer.kind === 'jet' ? input.z : input.y
    audioMotion.airborne = clearance > 2
    audio.motion = audioMotion
    // Only the player's own driving teaches: the arrival's descent sets the jet's throttle itself.
    let hint: Hint | null = null
    if (shell.playing && !shell.transitioning) {
      hintInput.kind = activePlayer.kind; hintInput.touch = shell.touch.inUse; hintInput.altitude = clearance
      hintInput.speed = speed; hintInput.steer = input.x; hintInput.pitch = input.y; hintInput.throttle = input.z
      hintInput.hoverMode = !input.special; hintInput.canLiftOut = activePlayer.canLiftOut; hintInput.canLift = activePlayer.canLift
      hintInput.zorbed = activePlayer.zorbed; hintInput.zorbAvailable = activePlayer.kind !== 'rey' && zorbSpeed.value > 0
      hintInput.x = p.x; hintInput.z = p.z
      hintInput.drives = !input.brakes && !shell.towing && !activePlayer.object.userData.autopilot && !activePlayer.body.isKinematic()
      hint = hints.update(dt, hintInput)
    }
    if (hint) shell.showHint(hint)
    shell.setSunk(hints.sunk)
    shell.setWedged(hints.wedged)
    shell.cueZorb(hints.zorbCue)
    tipInput.kind = activePlayer.kind; tipInput.x = input.x; tipInput.y = input.y; tipInput.z = input.z
    tipInput.brakes = input.brakes; tipInput.special = input.special; tipInput.fire = input.fire; tipInput.zorbed = activePlayer.zorbed
    shell.updateTips(dt, tipInput)
  } }, 'Telemetry and hints')
  game.add(audio, 'Game audio')
  return { shell, audio, setPlayer(next) { activePlayer = next; height = new HeightAboveGround(); hints.reset(); audio.setPlayer(next,terrain); shell.setVehicleKind(next.kind, next.config) }, dispose() { game.remove(guideArrow); game.remove(bridge); game.remove(shell); game.remove(audio) } }
}

/** Mode toggle toast copy for vehicles that expose their secondary mode through `wingsOpen` (#716). */
export function vehicleModeToast(kind: string, wingsOpen: boolean): { message: string; key: string } | null {
  if (kind === 'hovercraft') return { message: wingsOpen ? 'Sub mode' : 'Hover mode', key: 'sub-mode' }
  if (kind === 'rey') return { message: wingsOpen ? 'Hoverboard' : 'On foot', key: 'hoverboard' }
  // Jet announces mode switches directly via its dedicated Hover mode / Flight mode toast.
  if (kind === 'jet') return null
  return { message: wingsOpen ? 'Wings deployed' : 'Wings folded', key: 'wings' }
}

/** Call after creating the player, before constructing ParamPanel. */
export function initGameShell(game: Game, player: Vehicle, terrain: Terrain, entryName?: string | null): { shell: Shell; audio: GameAudio; setPlayer: (player: Vehicle) => void; dispose: () => void } {
  const audio = new GameAudio(game.camera), shell = new Shell(game, audio, entryName)
  return attachGameShell(game, player, terrain, shell, audio)
}
