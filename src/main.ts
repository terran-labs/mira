/**
 * Composition root. Builds the world from the four seams and starts the loop.
 * Keep this file small: features belong behind the seams, not here.
 */
// First: takes a #creator= key out of the address before any other module can read it.
import './core/creatorKey'
// Resolve the registry defaults before game modules read them during evaluation.
import './core/clientDefaults'
import { setLiveText } from './ui/liveText'
import './core/legacyWindowNames'
import { recipeIdForLook } from '../shared/recipes'
import { installCrashReporting, installPerfReporting, recordRoomEntry, reportCrash, reportEvent, setReportContext } from './net/analytics'
import { perfFacts } from './net/deviceFacts'
import { levelNumber, qualityLevel, resolvedQualityProfile } from './core/quality'
import { deviceClassSync } from './core/device'
import { physicsLoadEvents, setPhysicsRetryNotice } from './core/physicsWasm'
import { PhysicsGate } from './core/physicsGate'
import { initPhysics, RAPIER } from './core/physics'
import { initializeFrozenResources } from './core/frozenResources'
import { ResumeSession, RESUME_KEY } from './core/resume'
import { applyStartWorld, isDirectSeededPlanetLink, refuseNewerLink } from './core/startWorld'
import { createWorldEntry, freshVehicle, headingOf, seatAfterRebuild, settleAfterReshape, worldIdentity } from './core/worldEntry'
import { applyPlanet, currentPlanet, currentWorldName, encodeWorld, freshAlpineWorldCode, randomSeed } from './world/planets'
import { lobbyTwinsEnabled } from './core/twinPreview'
import { privateTwinURL } from './ui/galaxy/privateTwinInvite'
import { createNewWorldForMe } from './ui/galaxy/newWorldForMe'
import { PublicPreviews, canonicalNameSeed, joinRoom, proposesNamedAlpine, publicRoomFor } from './core/publicWorlds'
import { type PublicPlanetSeeds, createdPublicRoom, exactPublicBase, exactPublicRoom, publicRoomAddress } from '../shared/publicRooms'
import { createPublicWorld, publicWorldClaim, resolvePublicWorldLink } from './net/publicWorlds'
import { twinWorldCode } from './ui/galaxy/twinActions'
import { ParallelUniverses, gameOnScreen, holdVeil, moveVeilLine, nextPlanetLine } from './ui/parallelUniverse'
import { PageLifecycle } from './core/lifecycle'
import { PauseState, type PauseControl } from './core/pause'
import { cssGlassLine, glassShaderSelected, liquidEligible, liquidSelected, restoreGlassMaterial, liquidQualityHint, setGlassForVisit } from './ui/glassMaterial'
import { glassStyle } from './ui/inspector/params'
import { params, worldNameSeed, worldSeed } from '../shared/params'
import { buildModeEnabled, worldSpaceBases } from '../shared/previewParams'
import { BuildMode, buildWorkLight } from './build/BuildMode'
import { STAND, WAY_CELL, WAY_REACH, WayOut, climbOf } from './build/wayOut'
import { buildKey, landFor, landInPlay } from './build/landStore'
import { pathsFor, pathsInPlay } from './build/pathStore'
import { groundIsHeld } from './world/terrain/heldGround'
import { pondRefusal, setSculptSource } from './world/terrain/sculpt'
import { roomBuild } from './build/roomBuild'
import { Quaternion, Vector3 } from 'three/webgpu'
import { currentKeepOut, scatterKindsFor, setScatterKeepOutSource, setScatterSource, treeComesBack, treeInsideKeepOut } from './world/terrain/scatter'
import { makesRoom, pieceMissed } from './world/terrain/madeGround'
import { hasGroundFlora } from './world/terrain/flora'
import { currentTerrainSettings } from './world/terrain/settings'
import { keepOutFor, scatterFor, scatterInPlay } from './build/scatterStore'
import { setPathsSource } from './world/terrain/playerPaths'
import { shareLocation } from './ui/players/shareLocation'
import { pwaInstall } from './ui/pwa/install'
import { BotManager } from './bots/BotManager'
import { resolveVehicleConfig } from './vehicles/configs'
import { needsVehicleModel, resolveInitialVehicleKind } from './vehicles/available'
import { botCount, botsKeepCount } from './bots/params'
import { CAMERA_MODE, camMode, ChaseCamera, normalizeCameraMode } from './core/ChaseCamera'
import { linkCameraHold, type LinkCameraHold } from './core/linkCamera'
import { readLinkStart, settleGeckoView, settleVisitLight } from './world/linkStart'
import { LandingHour } from './world/landingHour'
import { canEditWorld, hostControls } from './ui/worldPermissions'
import { flashSwitches, sunShadowsLine } from './core/flashSwitches'
import { recordBlankFrames } from './core/blankFrames'
import { startFlashCounter } from './ui/flashCounter'
import { fieldSwitchLine, setFieldSwitchHooks } from './core/fieldSwitches'
import { diagnosticReport, gpuResourceLine } from './core/diagnosticReport'
import { refractionState } from './world/water/refraction'
import { applyCaptureLimits, CAPTURE_4K_PRESET, captureLimitsState, restoreCaptureLimits } from './core/captureLimits'
import { setCutoutSubject } from './world/water/vehicleCutout'
import { depthEffectsState } from './core/midPassCopy'
import { Game } from './core/Game'
import { createNoticeAction } from './core/noticeAction'
import { showStartFailure, startupTiming } from './core/diagnostics'
import { canCreateWebGL2, startFailure } from './core/graphicsSupport'
import { botColors, closePreconnectedSocket, forgetPublicSeat, loadSavedPublicSeat, net, preconnectRoom, ROOM_FULL_STATUS, startNetworking } from './net'
import { floeAuthority } from './net/floeSync'
import { mountWhaleSharks } from './world/water/whaleSharks/mount'
import { floeStartSteps, mountFloes, type FloeWorld } from './world/terrain/floes/mount'
import type { FloeRider } from './world/terrain/floes/Floes'
import type { LeadPlan } from './world/terrain/seaLeads'
import { mountMurmur } from './world/murmur/mount'
import { mountSkyFloor } from './world/seabed/skyFloor/mount'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles, worldPeople, type WorldPerson } from './world/people'
import { setActiveShots } from './world/disturbance'
import { setCreatureRoom } from './world/creatures/events'
import type { TerrainData } from './world/terrain/generate'
import type { ProceduralTerrain } from './world/terrain/ProceduralTerrain'
import { BOT_ID_BASE, DEFAULT_TRIM, isBotId } from '../shared/protocol'
import { ChatCard } from './ui/chat/ChatCard'
import { voiceSwitches } from './voice/switches'
import { HostBanter } from './bots/banter/HostBanter'
import { HornBand } from './bots/HornBand'
import { ParamPanel } from './ui/ParamPanel'
import { LobbyAddress } from './ui/LobbyAddress'
import { DEFAULT_ROOM, isDefaultRoom, roomFromQuery } from './core/roomAddress'
import { botIdentity, generateName } from './ui/data/names'
import { attachGameShell, createLobby } from './ui/Shell'
import { bootLoading } from './ui/LoadingScreen'
import { readVehicleChoice, tintFor } from './ui/VehicleChoice'
import { type VehicleKind, VEHICLE_KINDS, canonicalVehicleKind, createVehicle } from './vehicles'
import { buggyTemplateSteps } from './vehicles/skins/MiraBuggySkin'
import { canLeaveAirPocket } from './vehicles/buoyancy'
import { DRY_POCKETS, pocketSurface } from './world/water/dryPocket'
import { setSeabedVisitors } from './build/playerBase'
import { PlayerSlot } from './vehicles/PlayerSlot'
import { capturePlayerSwap, createVehicleSwapper } from './vehicles/swap'
import { Materialize, worldEntryMaterializeOptions } from './vehicles/effects/Materialize'
import { onZorbPulse, warmZorbShields } from './vehicles/zorb'
import type { Vehicle } from './vehicles/Vehicle'
import { createEnvironment } from './world/Environment'
import { VehicleShade } from './world/vehicleShade'
import { PostChain } from './fx/post/PostChain'
import { beginWorldAtStart, type createTerrain, terrainSteps } from './world'
import { FirstWorld } from './world/terrain/firstWorld'
import { EntryWorld } from './core/entryWorld'
import { FirstVisit } from './core/firstVisit'
// World arch (#993): the crossing.
import { archDestinationRoom, archGroupRecipe, archHomeWorld, archRoomName, exitingArch, inArchDoorway } from './world/arch/archCrossing'
import { archHour, BroughtHour } from './world/arch/archClock'
import { archWorldSea, archWorldSettings } from './world/arch/archGround'
import { ARCH_DRIVE_SLICE_MS, ARCH_HOLD_SLICE_MS, ArchTransit, keepPicks, withoutVeil } from './world/arch/archTransit'
import type { ArchDestination, ArchSite, PortalPose } from './world/arch/contract'
import { ArchLink } from './world/arch/archLink'
import { ArchClocks } from './world/arch/archClocks'
import { ArchSeats } from './world/arch/archSeats'
import { ArchSlot } from './world/arch/archSlot'
import { worldArch } from './world/arch/params'
import { UnseenCars } from './world/arch/unseenCars'
import { nearestImage } from '../shared/wrap'
import * as planets from './world/planets'
import { holdTerrainPbrPacks } from './world/terrain/pbrTerrainPacks'
import { WaterEffects } from './world/water/WaterEffects'
import { ThermalPlumes } from './world/weather/ThermalPlumes'
import { WeatherSystem, applyWeatherQuery, setWeatherClock } from './world/weather'
import { applyCelebrationQuery } from './world/creatures/celebrations'
import { DustDevils } from './world/weather/dustDevils'
import { SandGusts } from './world/weather/SandGusts'
import { Spindrift } from './world/weather/Spindrift'
import { SpaceCrabs, type CrabVehicleThreat } from './world/terrain/SpaceCrabs'
import { ChimePlates } from './world/chime/ChimePlates'
import { applyWordmarkQuery } from './ui/brand/wordmarkFlags'
import { dayNow, effectiveDayLength, hourAt, setDayClock } from './world/sky/dayCycle'
import { sunDayEpoch, sunTimeOfDay } from './world/sky/skyParams'
import { screenEdgesLine } from './ui/screenEdges'
import type { Color } from 'three/webgpu'
import { restoreHeadlightPreferences, headlightBrightness, headlightsEnabled } from './vehicles/effects/headlights'
import { headlightLevel } from './world/headlightDaylight'
import { seaLevel } from './world/seaLevel'
import { ToroidalDDGI, type DdgiHeadlightProxy, type DdgiVehicleProxy, type DdgiWorldSource } from './fx/gi/ToroidalDDGI'
import { sessionStore } from './core/safeStorage'
import { takeUfoVisit } from './world/ufo/motion/opalVisitSwitch'
import { phoneHome } from './world/ufo/phoneHome'

import { consumeLocalReloadView, consumeUpdateReload, openUpdatesWhenReady } from './ui/updates/updateReload'
import { airVolumeStats } from './world/weather/airVolume'
import { resolveVanityAlias, stripVanityPath } from '../shared/vanityAliases'

/** People in this room besides this player. Set once the room is joined; build mode is for solo worlds (#542). */
let roomHumans: () => number = () => 0

async function main(): Promise<void> {
  initializeFrozenResources(location.href)
  pwaInstall.init()
  restoreHeadlightPreferences()
  const canvas = document.getElementById('game') as HTMLCanvasElement
  const hud = document.getElementById('hud') as HTMLDivElement
  const query = new URLSearchParams(location.search)
  applyCelebrationQuery(location.search)
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const reloaded = navigation?.type === 'reload'
  // ?meet=yeti and ?meet=polar-bear (world/linkStart.ts) as well as vanity URLs (/yeti, /geckos, shared/vanityAliases.ts):
  // a visit that opens the link starts beside them and not on the pad. A reload resumes where the player drove to.
  // Read once here; the start is asked for once, at the first arrival, when the room's clock is known.
  const vanityAlias = resolveVanityAlias(location.pathname)
  const linkStart = readLinkStart(query, undefined, reloaded, undefined, vanityAlias)
  let linkHold: LinkCameraHold | undefined, linkFollows: string | undefined
  const linkWorld = (others: readonly { x: number; y: number; z: number }[], again: boolean | 'lifting') => {
    const room = hostControls()
    return {
      terrain,
      // The visitor who opens the room, or plays alone, sets its hour, as the sky card's slider would.
      opens: (!room || room.connected === false || room.isHost) && canEditWorld(),
      setHour: (hour: number) => params.set('sun.timeOfDay', hour),
      slot: sessionNetwork?.slot,
      ...(again ? { mine: slot.current.body.translation() } : {}),
      aspect: game.camera.aspect,
      planet: currentPlanet().id,
      others,
      lifting: again === 'lifting',
    }
  }
  // The room clock and the vehicle must use the same landing. The original URL
  // belongs to the first room only. A return to the same room keeps its pad.
  const useCanyonStart = () => preparedArrival
    ? sessionNetwork?.room !== preparedRoom
    : !linkStart.asks && entry.freshLanding()
  const canyonArrival = () => useCanyonStart() ? terrain.canyonStart?.() : undefined
  const arrivalStart = (others: readonly { x: number; y: number; z: number }[], again: boolean | 'lifting' = false) => {
    // Nobody is moved once they can see the world.
    if (again && game.worldInView) return undefined
    const start = linkStart[again ? 'again' : 'take'](linkWorld(others, again))
    // No room for one more beside it: the first answer's picture goes, and the visit begins as any other does.
    if (start === null) { camera.releaseArm(); linkHold = linkFollows = undefined; bots.daydream.waitsForDriver = false; return null }
    if (!start) {
      if (again) return
      return canyonArrival()
    }
    const lens = start.pose
    const submerged = Boolean(lens && terrain.liquidKindAt?.(lens.x, lens.z) !== 'lava' &&
      (lens.under || lens.y < (terrain.liquidHeightAt?.(lens.x, lens.z) ?? -Infinity) && lens.y > terrain.heightAt(lens.x, lens.z)))
    linkHold = linkCameraHold(camera, () => terrain.wrapSize ?? 0, {
      ground: (x, z) => submerged ? terrain.heightAt(x, z) : Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity),
      ...(submerged ? { ceiling: (x: number, z: number) => (terrain.liquidHeightAt?.(x, z) ?? Infinity) - 0.3 } : {}),
      clear: (x, z, r) => terrain.meetClear?.(x, z, r) ?? true,
      still: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    })
    linkHold.take(start, slot.current.teleportSeq)
    bots.daydream.waitsForDriver = true
    linkFollows = start.follow
    return start
  }
  const turnLinkCamera = (dt: number) => {
    if (!linkHold?.held) return
    const p = slot.current.body.translation(), pad = game.input.state
    const touched = pad.x !== 0 || pad.y !== 0 || pad.z !== 0 || pad.w !== 0
    linkHold.step(dt, slot.current.teleportSeq, p.x, p.z, touched, linkFollows ? terrain.meetWhere?.(linkFollows) : undefined)
  }
  // UFO Studies' "See on a world" (#630): a one-shot ?ufo= switch, taken out of this query and the
  // address now, before anything captures the URL, so no reload, saved session or shared link
  // carries it. Kept only for a deliberate playtest visit with an allowed shape and finish.
  const ufoVisit = takeUfoVisit(query)
  // A link from a newer Mira than this one is set aside whole, room included, before anything reads
  // the address: the player stays in the ordinary lobby with the notice (#1036, core/startWorld.ts).
  refuseNewerLink(query)
  let ufoSession: ReturnType<typeof phoneHome.mount> | undefined
  /** The visit's craft is here: automatic idle cruising waits, so a hands-off visitor still watches it. */
  let ufoVisitHold = false
  /** True while the player is in build mode (#542). Their vehicle is parked: idle cruising must not drive it off. */
  let isBuilding = () => false
  let cameBackToBuild = (_at: { x: number; y: number; z: number }) => {}
  // A link's world, else this tab's resumed session, else a fresh random planet. Automated
  // browsers (navigator.webdriver: the smoke tests, frame profiles and shot tools) keep the
  // old fixed seed 1, so their measurements compare from run to run.
  const showUpdates = consumeUpdateReload()
  const localView = !showUpdates && import.meta.env.DEV ? consumeLocalReloadView(location.href, reloaded) : undefined
  const room = exactPublicRoom(roomFromQuery(query)) ?? ''
  const returnLobbyURL = () => {
    const url = new URL(location.href)
    url.pathname = stripVanityPath(url.pathname)
    for (const key of ['room', 'world', 'planet', 'seed', 'autoplay']) url.searchParams.delete(key)
    return url
  }
  let destination
  try {
    destination = await resolvePublicWorldLink(room, query)
  } catch {
    showStartFailure({ kind: 'failed', text: 'This public world could not be reached.', steps: [], reload: true, details: '' })
    document.getElementById('fatal')?.append(createNoticeAction(document, {
      label: 'Return to the lobby', icon: 'lobby', href: returnLobbyURL().href,
    }))
    return
  }
  let recoveredRoom = destination.recovered ? destination.room : undefined
  // Match a reload's saved pose against the old address only when we recovered its terrain.
  const resumeQuery = recoveredRoom && destination.world ? new URLSearchParams(query) : query
  if (destination.recovered) {
    for (const key of ['room', 'world', 'planet', 'seed']) query.delete(key)
    if (destination.world) {
      query.set('room', destination.room)
      query.set('world', twinWorldCode(destination.recovered, destination.world.seed, destination.world.nameSeed))
    } else {
      // A seed without a room would open a private parallel universe.
      query.set('planet', destination.recovered)
    }
    const url = new URL(location.href)
    url.search = query.toString()
    history.replaceState(history.state, '', url)
  }
  const { saved, source, freshAlpineSelection } = applyStartWorld(resumeQuery, reloaded && !localView && !query.has('forge') ? sessionStore() : null,
    navigator.webdriver ? () => 1 : randomSeed, destination.world, Boolean(publicWorldClaim(destination.room)))
  if (saved && recoveredRoom && destination.world?.seed === saved.seed) saved.room = recoveredRoom
  // Expand the invitation only in memory. A reload keeps the vehicle the driver switched to.
  const direct = !saved && linkStart.direct
  if (direct) {
    query.set('autoplay', '1')
    query.set('vehicle', direct.vehicle)
  }
  // ?arch=1 (#993): the arch is part of the first ground built, in a room this visit opens.
  const archLink = new ArchLink(flashSwitches.arch)
  archLink.start(query, currentPlanet().id, Boolean(saved))
  // Whether this visit starts with an arch is known here, so the arch's own file loads beside the rest of the start.
  const archSlot = new ArchSlot(() => import('./world/arch/WorldArch'), () => shell.playing && !shell.transitioning)
  // Prebuilding and playing must use the same draw, even when the tap beats the first build.
  const previews = new PublicPreviews()
  if (saved && !createdPublicRoom(saved.room)) {
    previews.offer(saved.room, { seed: worldSeed.value, nameSeed: worldNameSeed.value })
  } else if (!saved && source === 'link' && !query.has('world') && !query.has('seed') && !query.has('room')) {
    previews.offer(publicRoomFor(currentPlanet().id), { seed: worldSeed.value, nameSeed: worldNameSeed.value })
  }
  const firstVisit = source === 'fresh' && !query.has('forge') && isDefaultRoom(roomFromQuery(query)) ? new FirstVisit(previews) : undefined
  // What was made by hand in a world is part of what it is generated from (#542), so it is told
  // before the first world is asked for: a saved base's hills come up with it, not after it.
  setSculptSource(() => landInPlay(buildKey(), roomHumans(), roomBuild))
  setPathsSource(() => pathsInPlay(buildKey(), roomHumans(), roomBuild))
  setScatterSource(() => scatterInPlay(buildKey(), roomHumans(), roomBuild))
  setScatterKeepOutSource(() => keepOutFor(buildKey(), roomHumans(), roomBuild))
  // The world to open is known: have the terrain worker generate its ground while the renderer and
  // physics start, and build the rest behind the lobby a piece at a time (#866).
  // A reload into a saved world, ?autoplay=1, or a direct ?planet=<id>&seed=<n> link (without ?room=, #1589)
  // enters straight into that exact world without stopping at the generic planet lobby.
  const straightIn = Boolean(saved || recoveredRoom || query.has('autoplay') || isDirectSeededPlanetLink(query))
  const firstWorld = new FirstWorld(straightIn && !localView && !query.has('forge'), beginWorldAtStart)
  if (firstWorld.standstill) bootLoading?.keep(firstWorld.standstill)
  // Keep the original entry/resume URL until all startup consumers have read it.
  // Record an invite/room-link arrival before LobbyAddress cleans ?room=lobby from the bar (#252).
  if (!reloaded) recordRoomEntry(location.search)
  const lobbyAddress = new LobbyAddress(location, history)
  if ((reloaded || showUpdates) && !straightIn && !query.has('forge') && exactPublicBase(roomFromQuery(query)) !== null) {
    lobbyAddress.clearStalePublicRoom()
    for (const key of ['room', 'world', 'planet', 'seed']) query.delete(key)
  }
  // Launch analytics (src/net/analytics.ts): crashes and physics download health, bounded per
  // page, posted to our own server only.
  installCrashReporting()
  physicsLoadEvents.retry = (attempt) => reportEvent('physics_retry', attempt)
  physicsLoadEvents.failed = (error) => { reportEvent('physics_fail'); reportCrash('physics_wasm', new Error(error)) }
  // A full room sends the player to a parallel universe of the world they were entering, and the
  // Players & session card offers one (ui/parallelUniverse.ts). Read at start: why this page is here.
  const navigateToUniverse = (url: URL, move?: Parameters<typeof moveVeilLine>[0]) => {
    holdVeil(move ? moveVeilLine(move) : null, () => false)
    location.replace(url)
  }
  const universes = new ParallelUniverses({
    // The room actually joined (a planet's public room, a universe), once joined; until then, the one asked for.
    room: () => joinedRoom ?? (shell.room || roomFromQuery(query)),
    entryURL: () => lobbyAddress.playURL(),
    world: () => encodeWorld(),
    // The loading veil comes up at once with the move's line, so the descent hands straight over
    // to the same veil the next page holds until its game is on screen: one continuous entry.
    navigate: (url, move) => navigateToUniverse(url, move),
    notice: (text, actions) => shell.showRoomNotice(text, actions),
    setUniverse: state => shell.setUniverse(state),
    copyLink: () => shell.copyRoomLink(),
  })
  // Opened by a move: the veil stays up, saying why, until the game is on screen. Never the lobby between.
  // Also when the veil's inline script set the hold from a note this script now finds too old:
  // a ready game must never stay behind the veil (index.html owns the hold as well).
  if (universes.arrived || document.documentElement.hasAttribute('data-room-move')) holdVeil(universes.arrived ? moveVeilLine(universes.arrived) : null, () => gameOnScreen())
  // The physics engine (a 3 MB WebAssembly file, its download started by index.html) is needed
  // only to enter a world. It is retried in place if it fails (physicsGate.ts + physicsWasm.ts),
  // and the lobby is built first, so it is drawn and usable while the engine, the renderer and
  // the first world arrive; an entry asked for meanwhile waits for them (createLobby).
  const physics = new PhysicsGate(async () => {
    // Development only: rehearse a slow, failing or blocked download for the browser checks
    // (tests/ui/lobby-before-physics.mjs), which run on the dev server, where the engine is
    // part of a script and cannot be blocked as a file. Production builds drop this.
    if (import.meta.env.DEV) {
      const rehearse = (window as { __miraRehearsePhysics?: { delayMs?: number; failures?: number; blocked?: boolean } }).__miraRehearsePhysics
      if (rehearse?.delayMs) await new Promise(resolve => setTimeout(resolve, rehearse.delayMs))
      if (rehearse?.blocked) throw new Error('rehearsed: download blocked')
      if (rehearse?.failures && rehearse.failures-- > 0) throw new Error('rehearsed: download failed')
    }
    await initPhysics()
  })
  setPhysicsRetryNotice(physics.notice)
  void physics.start()

  const game = new Game(canvas)
  // ?wordmark= and ?intro=: silent developer overrides for the lobby's name and opening.
  applyWordmarkQuery(location.search)
  // The interface material (and ?glass=) before the lobby: the galaxy draws the lobby's glass
  // and reads the material when it is built.
  const mode = query.get('glass')
  const stopMaterial = restoreGlassMaterial(mode === 'inline' || mode === 'target', flashSwitches.uiFlat)
  const lobby = createLobby(game, physics, query.get('name'), () => firstWorld.hurry(), previews, straightIn && !localView && !query.has('forge'))
  const { shell, audio } = lobby
  shell.hasWorldToResume = Boolean(saved)
  shell.linkGuest = recipe => linkStart.says(recipe)
  shell.linkYeti = linkStart.yetiVisit
  shell.linkCta = recipe => linkStart.cta(recipe)
  // A visit that goes straight into a world has no lobby to open the card in.
  if (!straightIn && !localView && !showUpdates && !query.has('forge')) shell.linkCard = linkStart.card
  const pause = new PauseState()
  let forgeCovered = false
  shell.onForgeCover = covered => {
    forgeCovered = covered
    if (covered) game.pause()
    else if (!pause.paused && !document.hidden) game.resume(true)
  }
  const forgeVisit = query.has('forge') && shell.openForgeLink(lobbyAddress)
  // Direct links also know their ground at startup. Only lobby visits wait for a choice (#926).
  const entersAtOnce = !forgeVisit && !localView && straightIn
  if (!entersAtOnce) holdTerrainPbrPacks()
  // A world drawn at random is only a proposal, which the room may replace: its files wait for the engine.
  if (entersAtOnce && source !== 'fresh') beginWorldAtStart()
  shell.onNewWorldForMe = createNewWorldForMe({ roomURL: room => universes.roomURL(room), navigate: navigateToUniverse, claim: createPublicWorld })
  if (lobbyTwinsEnabled()) {
    shell.onPrivateTwin = (recipe, world) => navigateToUniverse(privateTwinURL(recipe, world, room => universes.roomURL(room)))
  }
  // What exists in the lobby, for checks; replaced by the full set once the world is built.
  Object.assign(window, { mira: { planets, game, params, shell, audio, physics } })

  const entry = new EntryWorld({ query, saved: Boolean(saved), freshAlpineSelection, shell, firstVisit, previews })
  shell.onRoomNamed = room => entry.firstVisit?.nameRoom(room)
  // An entry asked for before the first world is ready makes the world it is for the first one.
  shell.chooseFirstWorld = (apply, fromSave) => firstWorld.choose(() => {
    apply()
    // A saved world is always the player's own.
    archLink.choose(fromSave || entry.settle(entry.room().asked).target.recipe === null, fromSave)
  })

  let glass: import('./fx/post/GlassPost').GlassPost | undefined
  let post: PostChain | undefined
  let loading: Promise<void> | undefined
  const loadGlass = () => glass ? Promise.resolve() : (loading ??= import('./fx/post/GlassPost').then(({ GlassPost }) => {
    glass = new GlassPost(mode === 'target' ? 'target' : 'inline')
    // Respect a style toggle that turned glass off while the module chunk was loading.
    if (driveGlassActive()) {
      post?.attachGlass(glass)
      shell.driveGlassFrame = glass.driveFrame
      shell.refreshLobbyGlass()
    } else {
      glass.release(glassStyle.value === 0 ? liquidQualityHint : 'CSS material selected')
    }
  }).finally(() => { loading = undefined }))
  if (liquidSelected()) {
    void loadGlass().catch(error => console.warn('Glass shader unavailable, using CSS', error))
  }
  const isWebGPU = () => Boolean((game.renderer?.backend as { device?: unknown } | undefined)?.device)
  const driveGlassActive = () => glassShaderSelected(isWebGPU())
  // Shell.applyQualityBehindVeil only warms the post graph when liquidSelected() holds.
  // Mobile WebGPU Flat glass also switches PostChain onto a gF|... glass graph on L1 -> L2
  // and post-setting changes, so warm it behind the active veil before the veil lifts (#719, #771).
  const warmFlatGlassIfNeeded = async () => {
    if (!shell.playing || liquidSelected() || !driveGlassActive() || !post || post.selectedGlassPrepared) return
    await game.prepareManualQuality(() => {}, shell.qualityCheckSignal ?? new AbortController().signal, () => {}, true)
  }
  let postCheckQueued = false
  const materialChanged = params.onChange((id) => {
    if (id.startsWith('post.') && post && glass && shell.playing && driveGlassActive()) {
      // A preset writes several parameters synchronously. Inspect the final graph before the next draw.
      if (!postCheckQueued) {
        postCheckQueued = true
        queueMicrotask(() => {
          postCheckQueued = false
          if (shell.playing && driveGlassActive() && !post!.selectedGlassPrepared && !shell.transitioning) {
            shell.applyGlassMaterial(warmFlatGlassIfNeeded)
          }
        })
      }
      return
    }
    if (id !== glassStyle.def.id && id !== 'gfx.quality') return
    if (!driveGlassActive()) {
      shell.driveGlassFrame = undefined
      glass?.release(glassStyle.value === 0 ? liquidQualityHint : 'CSS material selected')
      shell.refreshLobbyGlass()
      return
    }
    if (!post) {
      if (liquidSelected()) {
        if (glass) {
          shell.driveGlassFrame = glass.driveFrame
          shell.refreshLobbyGlass()
        } else {
          void loadGlass().catch(error => console.warn('Glass shader unavailable, using CSS', error))
        }
      }
      return
    }
    if (glass && (id === 'gfx.quality' || post.selectedGlassPrepared)) {
      shell.driveGlassFrame = glass.driveFrame
      shell.refreshLobbyGlass()
      return
    }
    void shell.applyGlassMaterial(async () => {
      if (!glass) await loadGlass()
      if (!driveGlassActive()) return
      shell.driveGlassFrame = glass!.driveFrame
      shell.refreshLobbyGlass()
      await warmFlatGlassIfNeeded()
    })
  })

  let worldAttached = false
  let initialChoiceKind: string | undefined
  let linkVehicle: 'buggy' | 'hovercraft' | 'cyber' | undefined
  const yetiRide = !saved ? linkStart.yetiRide : undefined
  let deferredVehicle: { kind: VehicleKind; config: number } | undefined
  // Vehicles that stay planted on the seabed at rest by pure physics (#1259): Buggy (water.sink = 0.6),
  // Omega (buoyancy = 0), and Tank (buoyancy = 0). Buoyant saved craft (Cyber, Jet, Hovercraft, Rey)
  // float off the bed unless the visitor explicitly named `?vehicle=`.
  const SEABED_VEHICLES = new Set(['buggy', 'buggy-syn3h', 'omega', 'tank'])
  let setPlayer!: (player: Vehicle) => void
  let terrain!: ReturnType<typeof createTerrain>
  let environment!: ReturnType<typeof createEnvironment>
  let player!: Vehicle
  let slot!: PlayerSlot
  let ddgi!: ToroidalDDGI
  let swapper!: ReturnType<typeof createVehicleSwapper>
  /** World arch (#993): the crossing between worlds, made once the room is joinable (below). */
  let archTransit: ArchTransit | undefined
  let enteredWorld: ReturnType<typeof createWorldEntry>
  /** The far world's players while a crossing's picture hides them. */
  const unseenCars = new UnseenCars(() => slot.current)
  let bots!: BotManager
  let camera!: ChaseCamera
  try {
    await game.init(() => physics.ready)
    {
      const onLost = game.renderer.onDeviceLost
      game.renderer.onDeviceLost = (info) => {
        reportCrash('device_lost', new Error(`${info?.api ?? ''} device lost: ${info?.reason ?? ''} ${info?.message ?? ''}`.trim()))
        onLost.call(game.renderer, info)
      }
    }

    // Overlap GlassPost dynamic import/evaluation with createTerrain and createEnvironment (#151).
    const glassPromise = driveGlassActive()
      ? loadGlass().catch(error => { console.warn('Glass shader unavailable, using CSS', error) })
      : null

    // Another world is made with its own hills, roads and plants (#542).
    shell.handWorkOf = (planet, seed) => {
      const key = buildKey(planet, seed)
      const work = { sculpt: landFor(key), paths: pathsFor(key), scatter: scatterFor(key), keepOut: keepOutFor(key) }
      return worldArch.value ? { ...work, arch: { recipe: planet, sea: archWorldSea({ recipe: planet, seed }) } } : work
    }
    if (straightIn) firstWorld.hurry()
    // Physics and the renderer are ready. The galaxy can fly while the new
    // terrain takes lobby slices. Keep unsliced vehicle setup under the cloud.
    let cover: Promise<boolean> | undefined
    if (!straightIn) shell.firstFlight = flight => {
      // Shell handles a failed descent. The lobby must still finish loading.
      cover = flight.catch(() => false)
      firstWorld.flyUntil(cover)
    }
    terrain = await firstWorld.build(game, terrainSteps)
    shell.firstFlight = undefined
    if (cover) await cover
    await firstWorld.gap()
    // Graphics levels thin out distant terrain on weaker devices.
    game.quality.attachTerrain(terrain)
    environment = game.add(createEnvironment(game, terrain, active => shell.setVisualResuming(active), { deferFogMap: true }), 'Environment and sky')
    game.add({ dispose: stopMaterial }, 'Interface material preference')
    await firstWorld.gap()
    post = new PostChain(game, environment)
    if (glassPromise) {
      await glassPromise
    } else if (driveGlassActive()) {
      try {
        await loadGlass()
      } catch (error) { console.warn('Glass shader unavailable, using CSS', error) }
    }
    if (driveGlassActive() && glass && !post.glassPrepared) post.attachGlass(glass)
    // ?post=off (core/flashSwitches.ts): the scene straight to the canvas, no post chain.
    game.setPostChain(flashSwitches.post === 'off' ? null : post)
    await firstWorld.gap()

    const spawn = terrain.materializationPoint?.() ?? terrain.spawnPoint(0)
    // An explicit vehicle wins, then an underwater link's seabed vehicle (#1259) or one that floats for a link that begins at sea (#1065),
    // then a matching resume or saved preference.
    const choice = readVehicleChoice()
    initialChoiceKind = choice.vehicleKind
    linkVehicle = saved || query.has('vehicle') ? undefined
      : linkStart.vehicle ? linkStart.vehicle
        : linkStart.underwater && !SEABED_VEHICLES.has(choice.vehicleKind) ? 'buggy'
          : linkStart.afloat && choice.vehicleKind !== 'hovercraft' ? 'hovercraft' : undefined
    const requested = resolveInitialVehicleKind(query.get('vehicle') ?? linkVehicle, saved?.kind ?? choice.vehicleKind)
    // GLB-backed trucks start loading at construction. Keep the lobby procedural
    // even for saved preferences and explicit links. Join swaps under the cloud.
    const requestedConfig = resolveVehicleConfig(requested, direct ? direct.config : choice.vehicleConfigs?.[requested] ?? 0)
    if (needsVehicleModel(requested) || (linkStart.yetiVisit && !saved && yetiRide)) {
      deferredVehicle = { kind: requested, config: requestedConfig }
    }
    const kind = deferredVehicle ? 'buggy' : requested
    const initialConfig = deferredVehicle ? 0 : requestedConfig
    if (kind === 'buggy' || kind === 'buggy-syn3h') await firstWorld.pieces(buggyTemplateSteps())
    player = createVehicle(game, terrain, kind, spawn.position, spawn.heading, initialConfig)
    player.isLocal = true
    const tint = { ...tintFor(choice, player.kind), skin: choice.skinColor }
    player.setColors?.(tint.body, tint.accent, tint.trim, tint.skin)
    game.add(player, 'Player vehicle')
    // Everything that follows the player reads it from this slot, so the vehicle can be changed
    // in place without rebuilding those systems. `player` is only the vehicle spawned first.
    slot = new PlayerSlot(player)
    // The murk focus keeps the watched vehicle's glass and effects sharp (PostChain.focusSubject).
    post.focusSubject = () => slot.current.object
    if (!flashSwitches.ownEdges0) post.playerVehicle = () => slot.current
    shell.hornVehicle = () => slot.current
    if (linkStart.asks) shell.firstLook.stands = () => linkHold?.held === true
    // The sea is not drawn inside the cockpit of whichever vehicle is being driven (vehicleCutout.ts).
    // Skip per-pixel SDF evaluation across the ocean whenever the vehicle is more than 5 m from any water surface.
    setCutoutSubject(() => slot.current, (x, y, z) => {
      const ly = terrain.liquidHeightAt?.(x, z)
      return ly !== undefined && Number.isFinite(ly) && Math.abs(y - ly) < 5
    })
    setReportContext(() => ({ backend: game.backend, vehicle: slot.current.kind, recipe: recipeIdForLook(params.get('terrain.look')?.value) ?? undefined }))
    game.vehicleKind = () => slot.current.kind
    // Tracks, dust, thrusters and lights, with the real headlight a local vehicle gets. The
    // swapper owns them from here on: it moves them when the vehicle changes.
    swapper = createVehicleSwapper(game, terrain, slot, undefined, (root, draw) => camera.drawParkedRide(root, draw), linkStart.yetiVisit)
    // A new seed or terrain parameter rebuilds the ground in place.
    // Entering a different world (another planet from the galaxy, or the room moving everyone
    // to one) gives the player a fresh vehicle on the spawn pad: modes off, nothing held,
    // nothing carried over. A rebuild of the same world (a terrain slider or seed) leaves the
    // vehicle as it is, pose, velocity and modes, and raises it only if the new ground would
    // bury it (seatAfterRebuild, #945).
    enteredWorld = createWorldEntry()
    terrain.onRegenerate?.(() => {
      const entered = enteredWorld(archTransit?.releasedHere)
      // The player's own brush, road, plants or pieces changed the ground (#542): the same world,
      // and they have gone nowhere. Nothing is seated or reset; only ground that rose through the
      // vehicle lifts it clear, motion and attitude kept (settleAfterReshape).
      if (!entered && terrain.regeneratedByReshape?.()) {
        ddgi?.refreshNear((x, z, reach) => terrain.groundMovedNear?.(x, z, reach) ?? true)
        settleAfterReshape(slot.current, terrain)
        return
      }
      ddgi?.invalidateAll()
      // Any other new heightfield invalidates a flight planned against the previous terrain.
      if (ufoSession && shell.playing) ufoSession.cancel()
      // A late welcome replaces the ground under a live drive. The network listener clears
      // the new surface in place, without starting a second arrival (#1234).
      if (sessionNetwork?.rebuildingLateArrival && !archTransit?.arriving) return
      // World arch (#993): a vehicle that drove through the arch keeps its modes and is put at the
      // far arch, held, by the crossing: no fresh vehicle, no pad, no cover and no arrival effect.
      const byArch = archTransit?.arriving === true
      if (entered && !byArch) freshVehicle(slot.current, game.input, { daydream: bots.daydream, materialize })
      if (byArch) archTransit!.onGround()
      else {
        // One already let go is seated like any other when a room changes the ground under it.
        archTransit?.onReplaced()
        seatAfterRebuild(slot.current, terrain, entered, 0)
      }
      // A room can move the player to another planet without opening the galaxy.
      if (entered && !byArch && shell.playing) shell.arriveInPlay()
    })

    // Bots chase and ram the player. The 'bots.count' slider sets the requested fleet size.
    bots = game.add(new BotManager(game, terrain, player), 'Bot manager')
    bots.setTargets([player])
    slot.onChange((next) => bots.setPlayer(next))

    camera = game.add(new ChaseCamera(game, terrain), 'Chase camera')
    camera.setVehicle(player)
    game.add({ update: turnLinkCamera }, 'Link start camera')
    slot.onChange((next) => camera.setVehicle(next))
    // A wrapping world carries the player, the camera and the bots across its seam.
    ;(terrain as { followSeam?: (f: unknown) => void }).followSeam?.({ get player() { return slot.current }, camera, others: () => bots.vehicles })
    // Wind: a force on the vehicles this client owns (the player and its bots), never on remote
    // copies, whose owners apply it themselves. `?weather=0.5` sets the storminess for a look.
    const weatherVehicles: Vehicle[] = []
    game.add(new WeatherSystem(() => terrain, () => {
      weatherVehicles.length = 0
      weatherVehicles.push(slot.current)
      const bv = bots.vehicles
      for (let i = 0; i < bv.length; i++) weatherVehicles.push(bv[i])
      return weatherVehicles
    }), 'Weather')
    game.add(new ThermalPlumes(game, terrain, environment.sunDirection), 'Thermal plumes')
    game.add(new DustDevils(game, terrain, environment, () => slot.current?.object.position), 'Mars dust devils')
    game.add(new Spindrift(game, terrain, environment), 'Blowing snow')
    game.add(new SandGusts(game, terrain, environment), 'Blowing sand')
    applyWeatherQuery(location.search)
    // The round planet is drawn relative to the camera: place it after the camera has moved (including paused photo framing, #487).
    const afterCamera = (share?: number) => (terrain as { afterCamera?: (share?: number) => void }).afterCamera?.(share)
    game.add({ update: (_dt, share) => afterCamera(share), prepareWorldCapture: () => afterCamera() }, 'Terrain after camera')

    // 2-Cascade Toroidal DDGI outdoor global illumination (#1339): runs after camera & terrain updates,
    // no-op when gfx.ddgi is 0 (Mobile Medium/Low/Minimal, Desktop <= Medium, or ?ddgi=0).
    ddgi = game.add(new ToroidalDDGI(), 'Outdoor GI (DDGI)')
    // Opt-in geometry trial. Ordinary DDGI and forced low-tier visits retain the CPU tracer.
    if (flashSwitches.ddgi1 && deviceClassSync() === 'desktop') {
      ddgi.enableCompute(game.renderer, game.scene,
        () => isWebGPU() && resolvedQualityProfile() === 'desktop' && levelNumber(qualityLevel.value) >= 3)
    }
    const ddgiVehicles: DdgiVehicleProxy[] = []
    const ddgiHeadlights: DdgiHeadlightProxy[] = []
    const ddgiFwd = new Vector3()
    const ddgiSunDir: [number, number, number] = [0, 1, 0]
    const ddgiSunCol: [number, number, number] = [1, 1, 1]
    const ddgiSkyTop: [number, number, number] = [0.3, 0.4, 0.6]
    const ddgiSkyHoriz: [number, number, number] = [0.5, 0.55, 0.65]
    const ddgiSkyGnd: [number, number, number] = [0.18, 0.16, 0.14]
    const ddgiSource: {
      worldSize: number; look: number; hasLava: boolean; lavaSea: boolean; seaLevel: number; nightLevel: number
      sunDir: readonly [number, number, number]; sunColor: readonly [number, number, number]
      skyTop: readonly [number, number, number]; skyHorizon: readonly [number, number, number]; skyGround: readonly [number, number, number]
      heightAt: (x: number, z: number) => number
      liquidHeightAt?: (x: number, z: number) => number
      liquidKindAt?: (x: number, z: number) => 'lava' | 'water' | null
      spaceBases?: ReturnType<NonNullable<typeof terrain.ddgiSpaceBases>>
      vehicles: readonly DdgiVehicleProxy[]
      headlights: readonly DdgiHeadlightProxy[]
    } = {
      worldSize: terrain.size,
      look: 0,
      hasLava: false,
      lavaSea: false,
      seaLevel: 0,
      nightLevel: 0,
      sunDir: ddgiSunDir,
      sunColor: ddgiSunCol,
      skyTop: ddgiSkyTop,
      skyHorizon: ddgiSkyHoriz,
      skyGround: ddgiSkyGnd,
      heightAt: (x, z) => terrain.heightAt(x, z),
      liquidHeightAt: terrain.liquidHeightAt ? (x, z) => terrain.liquidHeightAt!(x, z) : undefined,
      liquidKindAt: terrain.liquidKindAt ? (x, z) => terrain.liquidKindAt!(x, z) : undefined,
      spaceBases: undefined,
      vehicles: ddgiVehicles,
      headlights: ddgiHeadlights,
    }
    const pushVehicleProxy = (v: Vehicle, camX: number, camZ: number) => {
      const obj = v.object
      if (!obj || !obj.visible) return
      const p = obj.position
      const dx = p.x - camX, dz = p.z - camZ
      if (dx * dx + dz * dz > 48 * 48) return
      ddgiFwd.set(0, 0, 1).applyQuaternion(obj.quaternion)
      const yaw = Math.atan2(ddgiFwd.x, ddgiFwd.z)
      const large = v.kind === 'omega' || v.kind === 'cyber'
      const bodyCol = (obj.userData.vehicleColors as { body?: Color } | undefined)?.body
      ddgiVehicles.push({
        x: p.x,
        y: p.y + (large ? 1.1 : 0.85),
        z: p.z,
        cosYaw: Math.cos(yaw),
        sinYaw: Math.sin(yaw),
        hx: large ? 1.45 : 1.15,
        hy: large ? 0.95 : 0.72,
        hz: large ? 2.85 : 2.15,
        r: bodyCol ? bodyCol.r : 0.42,
        g: bodyCol ? bodyCol.g : 0.46,
        b: bodyCol ? bodyCol.b : 0.52,
      })
    }
    ddgi.bind(() => game.camera.position, (): DdgiWorldSource => {
      const camPos = game.camera.position
      const ld = environment.lightDirection
      const sc = environment.sunColor
      const hs = environment.hemiSky
      const hg = environment.hemiGround
      const hc = environment.horizonColor
      ddgiSunDir[0] = ld.x; ddgiSunDir[1] = ld.y; ddgiSunDir[2] = ld.z
      ddgiSunCol[0] = sc.r; ddgiSunCol[1] = sc.g; ddgiSunCol[2] = sc.b
      ddgiSkyTop[0] = hs.r; ddgiSkyTop[1] = hs.g; ddgiSkyTop[2] = hs.b
      ddgiSkyHoriz[0] = hc.r; ddgiSkyHoriz[1] = hc.g; ddgiSkyHoriz[2] = hc.b
      ddgiSkyGnd[0] = hg.r; ddgiSkyGnd[1] = hg.g; ddgiSkyGnd[2] = hg.b

      const night = headlightLevel(game.scene)
      ddgiSource.worldSize = terrain.wrapSize ?? terrain.size
      ddgiSource.look = terrain.ddgiLook?.() ?? Number(params.get('terrain.look')?.value ?? 0)
      ddgiSource.hasLava = terrain.hasLava?.() ?? false
      ddgiSource.lavaSea = terrain.ddgiLavaSea?.() ?? false
      ddgiSource.seaLevel = seaLevel()
      ddgiSource.nightLevel = night
      ddgiSource.spaceBases = terrain.ddgiSpaceBases?.()

      ddgiVehicles.length = 0
      ddgiHeadlights.length = 0
      if (slot.current) {
        pushVehicleProxy(slot.current, camPos.x, camPos.z)
        // Active player headlights create warm indirect bounce at dusk/night, respecting brightness and transfer state (#1613).
        if (night > 0.05 && headlightsEnabled.value && headlightBrightness.value > 0 && !slot.current.zorbed && slot.current.object.userData.transferring !== true) {
          const obj = slot.current.object
          ddgiFwd.set(0, 0, -1).applyQuaternion(obj.quaternion)
          // Most Mira vehicles face -Z or +Z in local space; align with forward heading from velocity/chassis.
          const hlScale = headlightBrightness.value * (slot.current.kind === 'rey' ? 0.6 : 4.0)
          const p = obj.position
          const fx = ddgiFwd.x, fy = Math.min(-0.08, ddgiFwd.y - 0.09), fz = ddgiFwd.z
          const invL = 1 / Math.max(1e-4, Math.hypot(fx, fy, fz))
          ddgiHeadlights.push({
            x: p.x + fx * 1.9,
            y: p.y + 0.85,
            z: p.z + fz * 1.9,
            dx: fx * invL,
            dy: fy * invL,
            dz: fz * invL,
            r: 1.0,
            g: 0.92,
            b: 0.78,
            // Restrained warm indirect bounce from active headlights (calibrated for night auto-exposure).
            intensity: 48 * night * hlScale,
            range: 28,
            cosOuter: 0.72,
            cosInner: 0.92,
          })
        }
      }
      const bv = bots.vehicles
      for (let i = 0; i < bv.length && ddgiVehicles.length < 6; i++) {
        pushVehicleProxy(bv[i], camPos.x, camPos.z)
      }
      return ddgiSource
    })

    // The start screen collects the name and unlocks audio. Networking joins on Play so the
    // room sees the chosen name. ?autoplay=1 skips the screen for automated checks.
    shell.setSkyTooltipSource(terrain, () => environment)
    setPlayer = attachGameShell(game, player, terrain, shell, audio).setPlayer
    worldAttached = true
    game.add({ dispose: materialChanged }, 'Interface material changes')
  } catch (err) {
    if (!worldAttached) {
      materialChanged()
      stopMaterial()
      lobby.dispose()
    }
    throw err
  }
  // From here a crash report can also blank out the player's own name and room (shared/crashText.ts).
  setReportContext(() => ({
    backend: game.backend, vehicle: slot.current.kind, recipe: recipeIdForLook(params.get('terrain.look')?.value) ?? undefined,
    name: shell.playerName, room: shell.room || roomFromQuery(query),
  }))
  if (glass) shell.driveGlassFrame = glass.driveFrame
  bots.daydream.setBlocker(() => shell.daydreamBlocked || ufoVisitHold || isBuilding())
  // Starting Daydream on purpose always works: it ends the visit's hold on automatic cruising.
  shell.onStartDaydream = () => { ufoSession?.waiveHold(); return bots.daydream.engageNow() }
  // The HUD bridge, hints and the engine voice follow the slot.
  slot.onChange(setPlayer)
  // Arrivals and resting switches hold briefly. A moving switch scans as it drives.
  const materialize = game.add(new Materialize(game, terrain, { onCue: (cue, position, holdSeconds, vehicle) => audio.materialize(cue, position, vehicle, holdSeconds) }), 'Vehicle materialization')
  // Bots arrive one at a time once the player has entered a world (never before first entry,
  // while transitioning, or behind the initial lobby where nobody sees or shares that world).
  game.isPreEntry = () => !shell.hasEnteredWorld
  // Nor while a crossing's picture covers the screen (#993): a bot met there would be solid and not seen.
  bots.setArrivalGate(() => archTransit?.arriving || archTransit?.drivingOn ? 'closed' : shell.playing ? 'playing' : (shell.transitioning || !shell.hasEnteredWorld) ? 'closed' : 'idle')
  bots.setArrivalEffect(materialize)
  game.add(warmZorbShields(game), 'Zorb shields')
  const offZorbPulse = onZorbPulse((_ball, centre) => audio.zorbPulse(centre))
  game.add({ dispose: offZorbPulse }, 'Zorb audio')
  let sessionNetwork: ReturnType<typeof startNetworking> | undefined
  /** The room's clock for the beach crabs' walks and dances, once synced (#707). */
  let crabRoomClock: (() => number) | undefined
  // Procedural beach space crabs (#707): single-draw instanced wildlife with zero Rapier colliders
  // that scuttle sideways, raise claws defensively, and burrow fast before vehicles or lasers arrive.
  const crabVehiclePool: CrabVehicleThreat[] = []
  const pushCrabVehicle = (out: CrabVehicleThreat[], v: Vehicle, fallbackVel?: readonly [number, number, number]) => {
    const body = v.body
    if (!body || !body.isValid()) return
    const p = body.translation()
    const lv = body.linvel()
    const vx = fallbackVel ? fallbackVel[0] : lv.x
    const vy = fallbackVel ? fallbackVel[1] : lv.y
    const vz = fallbackVel ? fallbackVel[2] : lv.z
    const idx = out.length
    let entry = crabVehiclePool[idx]
    if (!entry) {
      entry = { x: p.x, y: p.y, z: p.z, vx, vy, vz }
      crabVehiclePool[idx] = entry
    } else {
      entry.x = p.x; entry.y = p.y; entry.z = p.z
      entry.vx = vx; entry.vy = vy; entry.vz = vz
    }
    out.push(entry)
  }
  await firstWorld.gap()
  game.add(new SpaceCrabs(game, terrain, {
    fillVehicles: (out) => {
      pushCrabVehicle(out, slot.current)
      const bv = bots.vehicles
      for (let i = 0; i < bv.length; i++) pushCrabVehicle(out, bv[i])
      if (sessionNetwork) {
        for (const remote of sessionNetwork.remotes.values()) {
          pushCrabVehicle(out, remote.vehicle, remote.sample.v)
        }
      }
    },
    lasers: () => sessionNetwork?.lasers,
    roomTime: () => crabRoomClock?.(),
  }), 'Beach space crabs')
  await firstWorld.gap()
  // The Chime's ash plates in the Fire world's glass country (issue 1095), on the same room clock.
  // Keep the ash and the singer together even before a room clock arrives.
  game.add(new ChimePlates(game, terrain, { roomTime: dayNow }), 'Chime ash plates')
  // The ice floes' shapes and places (issue 1019), here because no frame passes between the next gap and their mount.
  const floeWorld: FloeWorld = {
    leads: () => (terrain as unknown as { seaLeads?: () => LeadPlan }).seaLeads?.() ?? null,
    seed: () => (terrain as unknown as { data?: TerrainData }).data?.seed ?? 0,
    data: () => (terrain as unknown as { data?: TerrainData }).data ?? null,
  }
  const floeStart = await firstWorld.pieces(floeStartSteps(floeWorld))
  await firstWorld.gap()
  const glassDiagnostics = () => {
    if (glassStyle.value === 0 && !liquidEligible()) return 'Glass: ' + liquidQualityHint
    // Flat is drawn by the shader in play on Android WebGPU (glassMaterial.ts), by CSS everywhere else.
    if (!driveGlassActive() || (!liquidSelected() && !shell.playing)) return cssGlassLine()
    if (!shell.playing && shell.lobbyGlassContextLost) return 'Glass: lobby graphics context lost, using Glass'
    return glass?.diagnosticLine() ?? 'Glass: shader unavailable, using Glass'
  }
  const copyDiagnostics = () => {
    const town = (terrain as ProceduralTerrain).spoketownStatus
    const botKinds = bots.remote && sessionNetwork
      ? Array.from(sessionNetwork.players.values()).filter(player => player.bot).map(player => player.kind)
      : bots.vehicles.map(bot => bot.kind)
    return diagnosticReport(game.quality.getPerformanceSnapshot(), slot.current.kind, botKinds, shell.placeName(), currentPlanet().label,
      sessionNetwork?.diagnosticLine(), game.quality.levelChanges, audio.musicReportLine, game.diagnosticRenderSize()) + '\n' + gpuResourceLine(game.renderer.info) + '\n' + glassDiagnostics() + '\n' + screenEdgesLine() +
      // Refraction copies the frame mid-pass; not yet measured on a phone (world/water/refraction.ts).
      '\nWater refraction: ' + refractionState(game.renderer) +
      (town ? '\nSpoketown ' + town : '') +
      // Copies taken in the middle of the scene pass (core/midPassCopy.ts), off where not yet proven.
      '\nForce field contact glow: ' + depthEffectsState() + '\nHeadlight beam soft edge: ' + depthEffectsState() +
      (game.blankFrames ? '\n' + game.blankFrames.reportLines().join('\n') : '') + '\n' + sunShadowsLine() + '\n' + fieldSwitchLine() +
      (game.frameCanary ? '\n' + game.frameCanary.reportLines().join('\n') : '') +
      (game.frameProbe ? '\n' + game.frameProbe.reportLines().join('\n') : '') +
      (flashSwitches.presentHold ? `\nPresent hold: ${game.presentHeldFrames} frames not drawn while the previous frame's GPU work ran` : '') +
      // Device loss: this page's and the last page's in this tab (core/lossRecord.ts).
      (game.lossRecorder ? game.lossRecorder.reportLines().map(line => '\n' + line).join('') : '')
  }
  // ?blank=1 (core/flashSwitches.ts): the recorder on from the link, its counter on screen in play.
  // ?frameCanary=1 and ?frameProbe=1 share the counter box (ui/flashCounter.ts); the blank switch shows or hides its
  // blank-frame part, live from Field switches (core/fieldSwitches.ts).
  let stopCounter: (() => void) | null = null
  const blankCounter = (blank: boolean) => {
    stopCounter?.(); stopCounter = null
    if (blank) params.set(recordBlankFrames.def.id, true)
    if (blank || game.frameCanary || game.frameProbe) stopCounter = startFlashCounter(() => game.blankFrames, () => shell.playing && !shell.transitioning, () => game.frameCanary, blank, () => game.frameProbe, () => shell.panelsOpen ? document.querySelector('.world-inspector:not([inert])') : null)
  }
  blankCounter(flashSwitches.blank)
  // ?canvasBackdrop=1 (core/flashSwitches.ts): magenta behind the canvas in play. Every frame we
  // draw is opaque over it, so magenta on screen is a frame the browser showed with nothing drawn
  // in it. Read four times a second, so the Field switches box applies it live.
  const backdropStyle = document.createElement('style')
  backdropStyle.textContent = 'html[data-flash-backdrop],html[data-flash-backdrop] body{background:#ff00ff!important}'
  document.head.append(backdropStyle)
  let lastBackdrop = false
  const backdrop = setInterval(() => {
    const want = flashSwitches.canvasBackdrop && shell.playing && !shell.transitioning
    if (want !== lastBackdrop) {
      lastBackdrop = want
      document.documentElement.toggleAttribute('data-flash-backdrop', want)
    }
  }, 250)
  game.add({ dispose: () => { clearInterval(backdrop); backdropStyle.remove(); document.documentElement.removeAttribute('data-flash-backdrop') } }, 'Canvas backdrop')
  game.add({ dispose: () => { stopCounter?.(); stopCounter = null } }, 'Blank frame counter')
  // The same switches, live from Performance, Diagnostics, Field switches (core/fieldSwitches.ts).
  setFieldSwitchHooks({
    refreshPins: ids => game.quality.refreshPins(ids),
    setPost: on => game.setPostChain(on ? post : null),
    setFlatGlass: on => setGlassForVisit(on),
    setBlankCounter: blankCounter,
  })
  shell.configurePerformance({
    runPerformanceCheck: async signal => (await import('./diagnostics/inWorldCheck')).runInWorldCheck({
      game, terrain, shell, bots, camera, slot, materialize, swapper, net: sessionNetwork,
      glass: glassDiagnostics,
      diagnostics: copyDiagnostics,
    }, signal),
    diagnosticReport: copyDiagnostics,
    blankFrameCounts: () => game.blankFrames?.counts() ?? null,
    getPerformanceSnapshot: () => game.quality.getPerformanceSnapshot(),
    subscribePerformance: listener => game.quality.subscribePerformance(listener),
    setDiagnosticsVisible: visible => {
      game.quality.setDiagnosticsVisible(visible)
      if (glass) glass.timing.visible = visible
    },
    ignoreRecommendation: () => game.quality.ignoreRecommendation(),
    lowerRecommendedTier: () => game.quality.lowerRecommendedTier(),
    fewerRecommendedBots: () => game.quality.fewerRecommendedBots(),
  })
  // The bots this client simulates are one of the quality system's steps (src/core/quality.ts
  // BotRelief): fewer bots before a coarser picture, when they measurably cost frames. A
  // guest simulates none: the host's device carries them.
  game.quality.attachBots({
    carried: () => bots.remote ? 0 : bots.vehicles.length,
    requested: () => bots.remote ? 0 : bots.requested,
    asked: () => bots.remote ? 0 : Math.floor(botCount.value),
    // A host keeping its count (bots.keepCount): bots are never the governor's to shed.
    costly: targetMs => !bots.remote && !botsKeepCount.value && bots.pacer.costly(bots.vehicles.length, targetMs),
    shed: byPlayer => !bots.remote && (byPlayer || !botsKeepCount.value) && bots.pacer.shed(bots.vehicles.length, byPlayer),
    climb: () => !bots.remote && bots.pacer.climb(bots.vehicles.length, bots.requested),
    release: () => { if (!bots.remote) bots.pacer.releasePerformanceCap() },
  })
  shell.setLocalBotStatus({
    count: () => bots.vehicles.length,
    cap: () => bots.remote ? null : bots.capReason(),
  })
  // The descent from the galaxy poses this camera.
  shell.setCinematicCamera(camera)
  // Nearby bots are audible, positioned in space. Remote players join this list later.
  audio.setVehicles(() => bots.vehicles)
  // Two triggers, one state (src/core/pause.ts): the page being hidden, and the player's own
  // pause from the shell. The loop stops while either holds.
  pause.subscribe((paused, reason, resumedFrom) => {
    if (paused) {
      archTransit?.pauseClock()
      game.pause()
      shell.setVisualResuming(false)
    } else {
      const backgroundOnly = resumedFrom === 'hidden'
      environment?.resumeVisualClock(!backgroundOnly)
      if (!forgeCovered) game.resume(backgroundOnly)
    }
    glass?.setPausedDraw(reason === 'user' ? () => game.redrawPaused() : undefined)
  })
  const lifecycle = new PageLifecycle()
  lifecycle.onChange((state) => { if (state === 'hidden') pause.pause('hidden'); else pause.resume('hidden') })
  if (lifecycle.hidden) pause.pause('hidden')
  game.add({ dispose: () => lifecycle.dispose() }, 'Page lifecycle')
  // The shell owns the Escape trigger, the overlay and the audio fade, all from this control.
  ;(shell as unknown as { setPauseControl?: (control: PauseControl) => void }).setPauseControl?.(pause)
  let netStatusLine = ''
  let joined = false
  /** The room this page joined (core/publicWorlds.ts joinRoom), once it has. */
  let joinedRoom: string | undefined
  /**
   * Change the player's vehicle where they are, without a reload: the one entry point for the
   * in-play vehicle selector.
   *
   * Returns the vehicle now being driven: a new one, or the current one when it is already
   * that kind. Returns null, having changed nothing, if the new vehicle could not be built;
   * the caller may fall back to a reload then.
   *
   * Everything that holds the player follows through the slot, while the old vehicle is still
   * intact: the camera, HUD and audio (above), the bots (their chase target and the daydream
   * pilot), and, once a room is joined, networking, which lets go of the player's gear, rebinds
   * the tag marker, pad guard and lava rescue, and announces the new kind to the room.
   */
  const swapVehicle = (kind: VehicleKind, config = 0): Vehicle | null => {
    const previous = slot.current
    try {
      if (swapper.cached(kind, config) === previous) return previous
      const wasHeld = materialize.isHeld(previous)
      const pose = capturePlayerSwap(previous, game.world, wasHeld)
      materialize.cancel(previous)
      const next = swapper.swap(kind, config, pose, {
        wasHeld, materialize,
        isHeld: vehicle => materialize.isHeld(vehicle),
        permitted: () => normalizeCameraMode(camMode.value) !== CAMERA_MODE.ride && !matchMedia('(prefers-reduced-motion: reduce)').matches,
      })
      // A wave asked for in the last vehicle is not carried into this one (#889).
      game.input.takeWave()
      return next
    } catch (error) {
      console.error('swapVehicle', error)
      // A follower failed after the change: the new vehicle is in place, so report it.
      return slot.current === previous ? null : slot.current
    }
  }
  let perfFrom: { at: number; level: number } | null = null
  /** Where the location switch's changes go: the room joined now (set in join). */
  let shareTo: ((on: boolean) => void) | null = null
  /** The player's camera while build mode flies its own; null otherwise. */
  let cameraBeforeBuild: number | null = null
  let sessionResume: ResumeSession | undefined
  // A new world's opening hour, by the sun at its landing (#1550). Only a visitor with nobody else there sets it.
  const aloneHere = () => {
    const room = hostControls()
    return (!room || room.connected === false || room.isHost) && canEditWorld() && roomHumans() === 0
  }
  const landingHour = new LandingHour(terrain, aloneHere, useCanyonStart)
  const broughtHour = new BroughtHour(aloneHere)
  terrain.onRegenerate?.(() => { landingHour.grounded() })
  const join = (request?: { automatic?: boolean }) => {
    // Launch analytics: how this page ran, measured from the first entry into a world.
    if (!perfFrom) { perfFrom = { at: performance.now(), level: levelNumber(qualityLevel.value) }; installPerfReporting(() => perfFacts(game, perfFrom!.level, (performance.now() - perfFrom!.at) / 1000), () => (performance.now() - perfFrom!.at) / 1000) }
    // Also restore after returning from an already joined galaxy menu.
    const { asked, newParallelAlpine } = entry.room(joined)
    const proposeAlpineCreation = !joined && !saved && !shell.enteringSavedWorld
      && proposesNamedAlpine(asked, currentPlanet().id, freshAlpineSelection || shell.selectedFreshAlpine)
    const playRoom = joinedRoom ?? asked
    const created = createdPublicRoom(playRoom)
    const claiming = created && !joined && Boolean(publicWorldClaim(playRoom))
    const createdCode = created && !joined ? twinWorldCode(created.recipeId, worldSeed.value, worldNameSeed.value) : undefined
    lobbyAddress.showPlay(playRoom, newParallelAlpine ? encodeWorld() : claiming && createdCode ? freshAlpineWorldCode(createdCode) : createdCode)
    if (joined) return
    // Join runs under the cloud, before the room hello and the covered fleet draws.
    const ride = currentPlanet().id === 'ice' ? yetiRide : undefined
    const vehicle = ride ?? deferredVehicle
    const player = vehicle ? swapper.swap(vehicle.kind, vehicle.config) : slot.current
    const pendingResume = request?.automatic ? saved : null
    // The lobby may have changed the vehicle after this one spawned. Rebuilding every system
    // that holds the player is riskier than a reload this close to the demo, so reload.
    // A pending automatic resume may still match once the room resolves its world.
    const keepLinkVehicle = Boolean(linkVehicle && player.kind === linkVehicle && shell.vehicleKind === initialChoiceKind)
    if (!ride && !query.has('vehicle') && !pendingResume && !keepLinkVehicle && shell.vehicleKind !== player.kind && !(shell.vehicleKind === 'buggy-syn3h' && player.kind === 'buggy')) {
      // The entry intent, not the cleaned bar: it may hold the world the player was invited to.
      const url = lobbyAddress.vehicleReloadURL(asked, currentPlanet().id)
      if (proposeAlpineCreation) {
        url.searchParams.set('planet', 'alpine')
        url.searchParams.set('seed', String(worldSeed.value))
      }
      // An explicit lobby vehicle change starts a new session.
      try { sessionStorage.removeItem(RESUME_KEY) } catch {}
      // ResumeSession saves on both unload signals. Clear after its older listeners,
      // including a visibilitychange delivered after pagehide.
      const clearPreviousResume = () => {
        try { sessionStorage.removeItem(RESUME_KEY) } catch {}
      }
      window.addEventListener('pagehide', clearPreviousResume)
      document.addEventListener('visibilitychange', clearPreviousResume)
      location.replace(url)
      return
    }
    joined = true
    // The recipe already proposes its opening hour. Count it at the landing before offering it to the room.
    const { target } = entry.settle(asked)
    entry.firstVisit = undefined
    joinedRoom = target.room
    archLink.join(target.recipe === null, shell.enteringSavedWorld)
    archSlot.arch?.roomKnown()
    landingHour.begin({ saved: Boolean(saved) || shell.enteringSavedWorld, animal: linkStart.asks, query })
    const name = shell.playerName
    player.name = name
    const paint = ride && { body: ride.tint.body, accent: ride.tint.accent, trim: ride.tint.trim, skin: shell.skinColor }
    const tint = { ...shell.entryTint(paint), skin: shell.skinColor }
    player.setColors?.(tint.body, tint.accent, tint.trim, tint.skin)
    let chat: ChatCard | undefined
    const pendingVoice: { current: { body: HTMLElement; summary: () => string } | null } = { current: null }
    let notifyVoice: (() => void) | undefined
    const connection = startNetworking({
      game, terrain, player, audio, bots,
      onPortalTransit: (exitRot) => {
        camera.snapBehind(exitRot)
        game.invalidatePostHistory()
      },
      nameplates: {
        shell: shell.element,
        visible: () => shell.vehicleLabelsVisible,
        presentation: () => shell.presentation,
      },
      // The sender owns the hold; snapshots carry its motion. This is cosmetic only.
      // Immediate replicas already have their arrival sound from the network.
      onRemoteArrival: vehicle => { void materialize.begin(vehicle, { hold: false, silent: true }) },
      onRemoteVehicleChanged: vehicle => { void materialize.begin(vehicle, { hold: false }) },
      // A player or bot who leaves goes in the arrival cloud played in reverse.
      onRemoteVehicleLeaving: vehicle => materialize.depart(vehicle),
      cancelRemoteDeparture: vehicle => materialize.cancel(vehicle),
      // The Players card's host line, ejection, and the moderators' banish list (src/ui/players).
      onHostChange: id => shell.announceHost(connection.displayName(id), id === connection.id,
        connection.roomKind !== 'public' || connection.players.get(id)?.role === 'creator'),
      onEjected: notice => shell.ejected(notice.by, notice.banish, notice.seconds),
      onBanishes: list => shell.setBanishes(list.map(b => ({ id: b.ref, name: b.name, until: b.seconds === null ? null : Date.now() + b.seconds * 1000 })), ref => connection.unbanish(ref)),
      onBanishRefused: () => shell.showRoomNotice('The banish list is full. Lift a permanent banish to add another.', []),
      kind: player.kind,
      colors: tint,
      name,
      room: target.room,
      meet: linkStart.asks,
      meetFallbackRoom: linkStart.asks && !query.has('room') && linkStart.card ? publicRoomFor(linkStart.card) : undefined,
      onPublicRoomRecovery: next => {
        joinedRoom = recoveredRoom = next
        archSlot.arch?.roomKnown()
        lobbyAddress.showPlay(next, createdPublicRoom(next) ? encodeWorld() : undefined)
        sessionResume?.resetForWorldSwitch(lobbyAddress.playURL().search)
      },
      proposeAlpineCreation,
      // Only automatic requests can fall through to a parallel universe.
      onJoinStatus: message => {
        if (exactPublicRoom(joinedRoom ?? target.room)) {
          const actions = [{ icon: 'lobby' as const, label: 'Return to the lobby', run: () => location.replace(returnLobbyURL().href) }]
          shell.showRoomNotice(message === ROOM_FULL_STATUS ? 'That public world is full.' : message, actions)
        } else if (!universes.onJoinStatus(message)) shell.showRoomNotice(message, [])
      },
      onWelcome: (movedTo, roomEntry) => {
        archTransit?.welcome(enteredWorld, roomEntry)
        archLink.welcome()
        archSlot.arch?.roomKnown()
        landingHour.welcomed()
        broughtHour.welcomed()
        if (joinedRoom && (proposeAlpineCreation || createdPublicRoom(joinedRoom)?.recipeId === 'alpine')) {
          // Welcome carries the established room's version, even when an old invite omitted it.
          lobbyAddress.showPlay(joinedRoom, encodeWorld())
        }
        universes.onWelcome(nextPlanetLine(movedTo, currentPlanet(), currentWorldName(), worldNameSeed.value))
      },
      // World arch (#993): an entry by the arch is placed by the arch, never on the pad.
      restoreArrivalPose: offline => archTransit?.claimArrival() === true || linkStart.orSaved(() => !preparedArrival && sessionResume?.restoreOnEntry(offline) === true),
      arrivalStart,
      arrivalHeld: () => archTransit?.arriving === true,
      arrivalReleased: () => archTransit?.roomGround() === true,
      arrivedByArch: (at, velocity) => exitingArch(archNear(at), at, velocity),
      arrivalDrivesOn: () => archTransit?.drivingOn === true,
      remoteUnseen: () => unseenCars.wait(),
      remoteSeen: (vehicle, turn) => unseenCars.shown(vehicle, turn),
      leftByArch: vehicle => {
        const at = vehicle.body.translation(), arch = archNear(at)
        if (!arch || !inArchDoorway(arch, at)) return false
        archSlot.arch?.shimmer(at)
        return true
      },
      arrivalLook: (others, again = false) => again && game.worldInView ? undefined : linkStart.look(linkWorld(others, again), again !== false),
      onFreshArrival: () => freshVehicle(slot.current, game.input, { daydream: bots.daydream, materialize }),
      // Room voice (src/voice): mounts into the Chat card's Voice tab for rooms that offer it,
      // off until the player turns it on. The switches are field diagnostics, read once.
      voiceSwitches: voiceSwitches(query),
      mountVoice: (body, summary) => {
        if (chat) {
          notifyVoice = chat.attachVoice(body, summary)
          return () => notifyVoice?.()
        }
        pendingVoice.current = { body, summary }
        return () => notifyVoice?.()
      },
      unmountVoice: () => {
        pendingVoice.current = null
        notifyVoice = undefined
        chat?.detachVoice()
      },
      voiceOverlay: shell.bottomStack,
      voicePanelsOpen: () => shell.panelsOpen,
      setStatus: (lines) => { netStatusLine = lines.length === 0 ? '' : lines.length === 1 ? lines[0] : lines.join('\n'); shell.setStatus(lines) },
      setMapEntities: (e) => shell.setMapEntities(e),
      setMatchState: (m) => shell.setMatchState(m),
      names: (seed, kind) => generateName(seed, kind),
      botRole: seed => botIdentity(seed).role,
    })
    // Seed the hello before the socket opens. Networking's legacy URL fallback can still
    // see the raw link name after showPlay, even when the player edited it in the lobby.
    connection.setName(name)
    sessionNetwork = connection
    // Opening the in-play guide drops gear in hand without firing it: a Big Red charge is
    // discarded, a Yoink carry is set down (no fling), a reel stops and the tag control lets
    // go. The Grapple cord stays attached; the world keeps running.
    shell.setActionCancellation(() => {
      connection.bigRed.cancel(); connection.yoink.cancel(); connection.bungee.setReel(0)
      game.input.external.fire = false; game.input.mouseFire = false
    })
    connection.configureRaces({
      isDriving: () => shell.playing,
      setRace: (snapshot, roomNow, role) => shell.setRace(snapshot, roomNow, role),
    })
    // Networking keeps its own reference to the player and changes it in setPlayer.
    slot.onChange((next) => connection.setPlayer(next))
    shell.onRaceLeave = () => connection.leaveRace()
    shell.onRaceCancel = () => connection.cancelRace()
    // Every client reads the wind from the room's clock, so gusts agree between players.
    // Handed over by networking once that clock has synced (the sea gets it the same way).
    connection.onRoomClock((now) => { setWeatherClock(now); setDayClock(now); crabRoomClock = now })
    // The room hears about a pause for either reason: the paused heartbeat (one message a
    // second) is the one thing that keeps running, so others see "paused", not a dropout.
    pause.subscribe((paused, reason) => connection.setPaused(paused, reason))
    connection.setPaused(pause.paused, pause.reason)
    // Chat (src/ui/chat): the last card in the sidebar's stack, and a strip of new lines over
    // the game. Y, the card's header and the left column's Chat row open it.
    chat = new ChatCard({
      element: shell.element,
      addCard: (id, title, body, summary) => shell.addCard(id, title, body, summary),
      showCard: (id) => shell.showCard(id),
      refitCard: (id) => shell.refitCard(id),
      drive: () => shell.returnToDriving(),
      panelsOpen: () => shell.panelsOpen,
    }, {
      channel: connection.chat,
      input: game.input,
      canOpen: () => shell.playing && !game.input.suspended,
    })
    if (pendingVoice.current) {
      notifyVoice = chat.attachVoice(pendingVoice.current.body, pendingVoice.current.summary)
      pendingVoice.current = null
    }
    // Who is in the room as names are shown: the Players & session rows, the match board and
    // toasts mark each bot with the bot icon in its colour (src/ui/playerMarks.ts).
    // The Players card also shows each vehicle, device and place, and the room's mute.
    shell.guide.bots = visit => connection.eachBot(visit)
    shell.setPlayerRoster(() => [...connection.players.values()].map((p) => ({
      id: p.id, name: connection.displayName(p.id), bot: Boolean(p.bot),
      color: p.bot ? botColors(p.id - BOT_ID_BASE)[0] : p.colors[0],
      kind: p.kind, country: p.country, region: p.region, deviceLabel: p.deviceLabel,
      deviceModel: p.deviceModel, mutedForAll: Boolean(p.muted),
      // The creator mark comes from the room's role alone (server/creator.ts); bots have none.
      ...(!p.bot && p.role === 'creator' ? { role: 'creator' as const } : {}),
    })))
    // The player panel's room side (src/ui/players): who may moderate whom (the server's own
    // rule), mute for everyone, eject with a banish, bot traits, and the moderators' banish list.
    shell.setPlayerHooks({
      moderation: id => connection.roomKind ? connection.moderation(id) : { ok: false, reason: 'unknown' },
      muteForAll: (id, muted) => connection.muteForEveryone(id, muted),
      eject: (id, stop) => { connection.eject(id, stop.id); window.setTimeout(() => connection.requestBanishes(), 500) },
      botTraits: id => {
        const bot = connection.players.get(id)
        if (!bot?.traits) return null
        const values = { boldness: 0.5, curiosity: 0.5, sociability: 0.5, mischief: 0.5, patience: 0.5, ...bot.traits }
        return { values, nature: bot.nature, overridden: Object.keys(connection.botTraits.get(id) ?? {}) as (keyof typeof values)[] }
      },
      // null drops the override: the bot returns to its own nature.
      setBotTrait: (id, trait, value) => connection.setBotTraits(id, { [trait]: value }),
      resetBotTraits: (id, traits) => { if (traits.length) connection.setBotTraits(id, Object.fromEntries(traits.map(t => [t, null]))) },
      setBotKind: (id, kind) => { connection.setBotKind(id, kind) },
      canReport: () => connection.canReport,
      report: (id, reason, note) => connection.reportPlayer(id, reason, note),
    })
    connection.requestBanishes()
    // One store for "Show my location": the net client's, which the room hears.
    shareTo = null
    params.set(shareLocation.def.id, connection.shareLocation)
    shareTo = on => connection.setShareLocation(on)
    // Bot banter (src/bots/banter): the host's bots talk, and answer people's requests.
    const banter = game.add(new HostBanter(game, terrain, connection, bots, environment), 'Host banter')
    // For automated checks (tools/chat-check.mjs). Join can run before window.mira exists.
    Object.assign(window, { miraChat: { net: connection, panel: chat, banter } })
    // Remote players and bots are audible, positioned in space.
    audio.setVehicles(() => connection.audibleVehicles())
    const sessionSnapshot = pendingResume && pendingResume.colors.trim === undefined
      ? { ...pendingResume, colors: { ...pendingResume.colors, trim: DEFAULT_TRIM } }
      : pendingResume
    sessionResume = game.add(new ResumeSession({
      game, terrain, get player() { return slot.current }, get room() { return joinedRoom ?? target.room },
      saved: sessionSnapshot, network: connection,
      canSave: () => shell.playing && !shell.transitioning,
      cameraMode: () => cameraBeforeBuild,
      onRestored: at => cameBackToBuild(at),
      entrySearch: () => lobbyAddress.playURL().search,
    }), 'Session resume')
  }
  let preparedArrival = false
  shell.onChooseWorld = () => archTransit?.cancel()
  let preparedRoom: string | undefined
  shell.onLeaveWorld = () => {
    try { sessionStorage.removeItem(RESUME_KEY) } catch {}
    ufoSession?.cancel()
    archTransit?.cancel()
  }
  shell.canyonArrival = canyonArrival
  // The place it will ask for is looked for beforehand, in pieces, while the cover is still down.
  shell.onSettleWorldArrival = () => {
    const link = !preparedArrival && linkHold ? sessionNetwork?.settleAsCoverLifts() : undefined
    // A link has already placed the vehicle. A resume has yet to do so. Never consume either here.
    const p = !preparedArrival && !linkHold && saved && sessionResume?.canRestore() ? saved.p : undefined
    const hall = terrain.settleHalls?.(p ? { x: p[0], z: p[2] } : undefined)
    const placed = link && hall ? Promise.all([link, hall]).then(() => {}) : link ?? hall
    if (preparedArrival || !linkStart.geckoVisit) return placed
    return Promise.resolve(placed).then(() => terrain.prepareGeckoVisit?.())
  }
  shell.onSettleLandingHour = () => {
    if (landingHour.lift()) settleVisitLight(camera, environment)
  }
  shell.onPrepareWorldArrival = () => {
    const first = !preparedArrival
    sessionNetwork?.finishArrivalPlacement()
    // A link's start may have been chosen before the plants were set out. They stand now, so it is asked for once more.
    if (first && linkHold) sessionNetwork?.placeAsCoverLifts()
    if (first && linkHold?.posed) {
      if (linkStart.geckoVisit) settleGeckoView(camera, environment, terrain)
      else settleVisitLight(camera, environment)
    }
    // A warm-up without a pipeline batch, or one that timed out, can still settle here. lift() runs once.
    shell.onSettleLandingHour?.()
    const portrait = game.camera.aspect < 1 && deviceClassSync() === 'phone' && !flashSwitches.riftView0
      && normalizeCameraMode(camMode.value) === CAMERA_MODE.orbit && useCanyonStart()
    preparedArrival = true
    preparedRoom = sessionNetwork?.room
    const restored = first && linkStart.orSaved(() => sessionResume?.restoreOnEntry(true) === true)
    const arrival = slot.current.body.translation()
    terrain.prepareArrivalColliders?.(arrival.x, arrival.z)
    if (restored) {
      shell.entryTint(saved?.colors)
      return
    }
    sessionResume?.retire()
    if (portrait) camera.arrivalYaw = terrain.canyonPortraitYaw?.(arrival.x, arrival.z)
    void materialize.begin(slot.current, worldEntryMaterializeOptions())
  }
  shell.onWorldArrival = (lead?: number) => materialize.revealArrival(slot.current, lead)
  shell.onCancelWorldArrival = () => { materialize.cancel(slot.current); ufoSession?.cancel() }
  shell.onPlay = join
  shell.onPreconnect = (galaxyId, seed) => {
    if (joined) return
    const player = slot.current
    // Vehicle swap reloads in join(); do not preconnect a socket that will be abandoned.
    const keepLinkVehicle = Boolean(linkVehicle && player.kind === linkVehicle && shell.vehicleKind === initialChoiceKind)
    if (!deferredVehicle && !query.has('vehicle') && !keepLinkVehicle && shell.vehicleKind !== player.kind && !(shell.vehicleKind === 'buggy-syn3h' && player.kind === 'buggy')) return
    const planetId = galaxyId.split('~')[0] || currentPlanet().id
    const target = joinRoom(entry.room(false, planetId, seed).asked, planetId)
    preconnectRoom(target.room, linkStart.asks)
  }
  shell.onCancelPreconnect = () => { closePreconnectedSocket() }
  shell.onNewWorld = () => landingHour.begin()
  shell.onSwitchPublicWorld = (recipe, address, preset, currentGround): boolean => {
    if (!joined || !sessionNetwork || !joinedRoom) return false
    // Directory entries and claims supply a preset. A bare planet edit in a private room stays there.
    if (!preset && !isDefaultRoom(joinedRoom) && !exactPublicRoom(joinedRoom)) return false
    const next = joinRoom(address ?? DEFAULT_ROOM, recipe)
    if (address && (next.recipe !== recipe || !exactPublicRoom(next.room))) return false
    if (next.room === joinedRoom && currentPlanet().id === recipe) return false
    if (address && sessionNetwork.actualRoomName && publicRoomAddress(sessionNetwork.actualRoomName) === address) return false
    const created = createdPublicRoom(next.room)
    if (created && (!preset || created.recipeId !== recipe)) return false
    const { seed, nameSeed } = preset ?? previews.get(next.room)
    ufoSession?.cancel()
    archTransit?.cancel()
    joinedRoom = next.room
    const claiming = Boolean(created && publicWorldClaim(next.room))
    const createdCode = created ? twinWorldCode(created.recipeId, seed, nameSeed) : undefined
    lobbyAddress.showPlay(joinedRoom, claiming && createdCode ? freshAlpineWorldCode(createdCode) : createdCode)
    sessionNetwork.switchRoom(next.room, () => {
      applyPlanet(recipe, seed, {
        nameSeed, source: 'preset',
        fresh: claiming,
        currentGround,
        resetWorld: true,
      })
      landingHour.begin()
    })
    sessionResume?.resetForWorldSwitch(() => lobbyAddress.playURL().search)
    return true
  }
  // ---- World arch (#993): the crossing. Everything below to the matching end mark. ----
  // The private home world left by the arch, remembered across further crossings (archHomeWorld).
  type ArchHome = ArchDestination & PublicPlanetSeeds
  let archHome: ArchHome | null = null
  let archSeats: ArchSeats | undefined
  // That world's clock as it was read there: with it the hour in its room is known from anywhere.
  let archHomeDay: { hour: number; epoch: number; length: number } | null = null
  /** The public seats the rings show, or undefined in a private room, whose rings lead to others like it. */
  const archPublicSeats = (): ArchSeats | undefined => {
    const room = ringRoom()
    if (!room || !(isDefaultRoom(room) || exactPublicRoom(room))) return undefined
    return archSeats ??= new ArchSeats(previews, loadSavedPublicSeat, forgetPublicSeat)
  }
  const archClocks = new ArchClocks(() => ({ room: ringRoom(), recipe: currentPlanet().id, open: sessionNetwork?.tellsArchClocks === true }),
    told => sessionNetwork?.askArchClocks(told))
  /** The hour by the clock of the room a crossing would join, or null when nobody has told it. */
  const archRoomHour = (destination: ArchDestination): number | null => (archPublicSeats() ?? archClocks).hour(destination, dayNow())
  /** The hour of day a driver who crossed to `destination` now would find there, and brings to an empty room. */
  const archHourNow = (destination: ArchDestination): number =>
    archRoomHour(destination) ?? (archHome && archHomeDay && archHome.recipe === destination.recipe && archHome.seed === destination.seed
      ? hourAt(archHomeDay.hour, archHomeDay.epoch, archHomeDay.length, dayNow())
      : archHour(destination, dayNow()))
  const ringRoom = () => archRoomName(joinedRoom, saved?.room, shell.room || roomFromQuery(query))
  const archHomeNow = (): ArchHome | null =>
    ringRoom() ? archHomeWorld<ArchHome>(ringRoom(), { recipe: currentPlanet().id, seed: worldSeed.value, nameSeed: worldNameSeed.value, spaceBases: worldSpaceBases.value }, archHome) : null
  // The arch itself: the monolith, its far view and which world it shows. With `world.arch` off there is none.
  archSlot.make = ({ WorldArch }) => new WorldArch({
    game, terrain, post,
    world: () => ({ recipe: currentPlanet().id, name: currentWorldName(), seed: worldSeed.value }),
    home: archHomeNow,
    groupRecipe: () => archGroupRecipe(ringRoom()),
    publicPreviews: archPublicSeats,
    groupClocks: () => (ringRoom() && !archPublicSeats() ? archClocks : undefined),
    hour: archHourNow,
    vehicle: () => slot.current,
    playing: () => shell.playing && !shell.transitioning,
  })
  // Only a visit that starts with one waits here, for what is left of its file.
  await archSlot.beforeEntry()
  /** This world's arch in the wrap image nearest `at`, or null when it has none. */
  function archNear(at: { x: number; z: number }): PortalPose | null {
    const site = archSlot.arch?.standing
    if (!site) return null
    const size = terrain.wrapSize ?? 0
    if (!(size > 0)) return site.pose
    return { p: [nearestImage(site.pose.p[0], at.x, size), site.pose.p[1], nearestImage(site.pose.p[2], at.z, size)], n: site.pose.n, up: site.pose.up }
  }
  /** The room an arch crossing to `destination` joins, or null when it leads nowhere. */
  const archRoom = (destination: ArchDestination): string | null => {
    if (!joinedRoom) return null
    const target = archDestinationRoom(joinedRoom, currentPlanet().id, destination.recipe)
    if (!target) return null
    const room = target.shared === 'public' ? joinRoom(DEFAULT_ROOM, destination.recipe).room : target.room
    return room === joinedRoom ? null : room
  }
  /**
   * A world an arch crossing creates is a new one, so an Alpine destination is today's Alpine
   * (`ALPINE_SIERRA_SETTINGS`), as a new Alpine is anywhere else.
   */
  const archFresh = (destination: ArchDestination): boolean => destination.recipe === 'alpine'
  let archStagedBefore: boolean | undefined
  /** Any rebuild from here is made as it was before the crossing. One under way keeps its budget. */
  const archUnstage = (): void => {
    if (archStagedBefore === undefined) return
    terrain.staged = archStagedBefore
    archStagedBefore = undefined
  }
  // A staged rebuild does a few milliseconds of work a frame, to keep the lobby smooth over it.
  // Under a held crossing the picture stands still and the time is the driver's.
  archTransit = new ArchTransit({
    now: () => performance.now(),
    vehicle: () => (shell.playing && !shell.transitioning && !shell.veiled ? slot.current : undefined),
    nearArch: () => archNear(slot.current.body.translation()),
    destination: front => archSlot.arch?.destination(front) ?? null,
    pictureSite: front => archSlot.arch?.pictureSite(front) ?? null,
    warmRoom: destination => {
      const room = archRoom(destination)
      if (!joined || !sessionNetwork?.connected || !room || !preconnectRoom(room, false, destination.preferredRoom ?? null)) return false
      archSlot.arch?.reserve(destination)
      return true
    },
    dropRoom: () => { closePreconnectedSocket(); archSlot.arch?.reserve(null) },
    prepare: destination => {
      // The far ground's heights, off the main thread, ahead of the crossing: from the settings the
      // switch below leaves in the registry, or the rebuild would not find them (archGround.ts).
      const work = shell.handWorkOf?.(destination.recipe, destination.seed)
      void (terrain as { prepare?: ProceduralTerrain['prepare'] }).prepare?.(destination.seed, archWorldSettings(destination), work)
    },
    // The rooms share one server: while this room answers, the destination's can be reached.
    open: destination => joined && sessionNetwork?.connected === true && navigator.onLine !== false && archRoom(destination) !== null,
    begin: (destination, front) => {
      const room = archRoom(destination)
      if (!joined || !sessionNetwork || !room) return false
      const nameSeed = destination.nameSeed ?? canonicalNameSeed(destination.recipe)
      const settings = archWorldSettings(destination), found = archSlot.arch?.farSite(front)
      // The far arch's place is known: the rebuild need not search for it again while the vehicle waits.
      if (found) (terrain as { offerWorldArch?: ProceduralTerrain['offerWorldArch'] }).offerWorldArch?.(destination.recipe, destination.seed, settings, archWorldSea(destination), found)
      const timeOfDay = archSlot.arch?.hourOf(destination), roomHour = archRoomHour(destination)
      ufoSession?.cancel()
      // Those left behind last see the vehicle in the opening.
      sessionNetwork.announceArchPose()
      // Before the room and the world change: the seed this room truly holds.
      const leaving = sessionNetwork.actualRoomName ?? joinedRoom
      if (leaving) archSeats?.remember(currentPlanet().id, leaving, {
        seed: worldSeed.value, nameSeed: worldNameSeed.value, clock: [sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength()],
      }, roomHumans())
      if (!archPublicSeats() && roomHumans() > 0) archClocks.leave([sunTimeOfDay.value, sunDayEpoch.value, effectiveDayLength()])
      archHome = archHomeNow()
      if (archHome?.recipe === currentPlanet().id) archHomeDay = { hour: sunTimeOfDay.value, epoch: sunDayEpoch.value, length: effectiveDayLength() }
      joinedRoom = room
      lobbyAddress.showPlay(joinedRoom)
      // The rebuild runs in slices with worker heights while the far view covers it.
      archStagedBefore = terrain.staged === true
      terrain.staged = true
      ;(terrain as { stagedAtOnce?: boolean }).stagedAtOnce = true
      ;(terrain as { spreadSlowWork?: (on: boolean, covered: () => boolean) => void }).spreadSlowWork?.(true, () => archSlot.arch?.covers === true)
      // Behind a held picture the time is the rebuild's, and once the driver is let go it is the driver's.
      terrain.stagedBudgetMs = () => (archTransit?.arriving ? ARCH_HOLD_SLICE_MS : ARCH_DRIVE_SLICE_MS)
      sessionNetwork.switchRoom(room, () => {
        applyPlanet(destination.recipe, destination.seed, { nameSeed, source: 'preset', resetWorld: true, fresh: archFresh(destination), timeOfDay })
        broughtHour.offer(roomHour)
        params.set(worldSpaceBases.def.id, settings.spaceBases, 'preset')
        // The far world has its arch too, so the way back exists. An occupied room's own world still wins on welcome.
        params.set(worldArch.def.id, true, 'preset')
      }, true, destination.preferredRoom ?? null)
      sessionResume?.resetForWorldSwitch(() => lobbyAddress.playURL().search)
      return true
    },
    groundReady: () => terrain.ready !== false,
    drawn: () => archSlot.arch?.farDrawn ?? true,
    roomReady: () => sessionNetwork?.connected === true,
    roomBuild,
    arrivalSite: () => ({
      pose: (terrain as { worldArchSite?: () => ArchSite | null }).worldArchSite?.()?.pose ?? null,
      heightAt: (x, z) => terrain.heightAt(x, z),
    }),
    seatAtPad: () => seatAfterRebuild(slot.current, terrain, true, 0),
    room: () => sessionNetwork?.room,
    identity: worldIdentity,
    // The far view fills the screen at the crossing and hands back to the real world on release.
    fillView: (on, destination, front, atOnce) => {
      const arch = archSlot.arch
      arch?.fill(on, destination, front, atOnce)
      // Over the picture the vehicle keeps the light it came with until it is at the far ring. With no picture the far world is on show at once, in its own.
      if (!on) environment.holdLight(null)
      else if (arch?.covers) environment.holdLight(slot.current.body.translation())
      // A driver held to the end meets the others as they come, as ever.
      unseenCars.cover(on && arch?.letDriveOn === true)
      if (on) return
      archUnstage()
      terrain.stagedBudgetMs = undefined
      ;(terrain as { stagedAtOnce?: boolean }).stagedAtOnce = false
      ;(terrain as { spreadSlowWork?: (on: boolean) => void }).spreadSlowWork?.(false)
    },
    // Let go before the far world is drawn, where the picture can follow and shows the very ground
    // that stands. Wait for welcome even in public rooms. Another visitor may have opened a different planet.
    canDriveOn: () => archSlot.arch?.canDriveOn === true,
    asPictured: () => (terrain as { worldArchAsOffered?: boolean }).worldArchAsOffered === true,
    // A ground the room changes now is built in one go, under a paused frame, as when a host changes it in play.
    driveOn: () => { archUnstage(); archSlot.arch?.driveOn() },
    // The camera stands with the held vehicle and goes through the same turn, so it has nothing to catch up on.
    holdCamera: on => camera.hold(on),
    onCarry: (turn, exit) => {
      camera.carry(turn, exit)
      environment.holdLight(null, turn)
      // Behind the far view the next frame is the last one again, in the new world's coordinates. With none over the screen it is a cut.
      if (archSlot.arch?.covers) game.carryPostHistory(turn)
      else game.invalidatePostHistory()
    },
    heldBodyType: RAPIER.RigidBodyType.KinematicPositionBased,
  })
  // No settings veil over a crossing: what the far room's settings need is built behind the picture, and waited for.
  withoutVeil(game.quality, () => archTransit?.changingWorlds === true, () => archSlot.arch?.drawAgain())
  // What the player picks meanwhile waits until that world is on show.
  // A governor change may already have warmed the graph, or the player may have switched glass off again.
  const keptPicks = keepPicks(game.quality, shell, () => archTransit?.changingWorlds === true,
    () => driveGlassActive() && (!glass || !post?.selectedGlassPrepared))
  game.add(unseenCars, 'World arch unseen players')
  game.add(archTransit, 'World arch crossing')
  game.add(keptPicks, 'World arch kept settings')
  game.add(archSlot, 'World arch')
  // ---- End of the world arch crossing (#993). ----
  // The Me settings' "Show my location" switch goes to the room joined now (join sets shareTo).
  const offShareLocation = params.onChange((id, value) => { if (id === shareLocation.def.id) shareTo?.(value !== false) })
  game.add({ dispose: offShareLocation }, 'Share location preference')
  // Moved while somebody builds, the light's slider answers at once.
  const offWorkLight = params.onChange(id => { if (id === buildWorkLight.def.id && cameraBeforeBuild !== null) environment.workLight = buildWorkLight.value })
  game.add({ dispose: offWorkLight }, 'Building light')
  // The in-play vehicle selector calls this; the shell takes it if it has the hook.
  ;(shell as unknown as { setVehicleSwap?: (swap: (kind: VehicleKind, config?: number) => Vehicle | null) => void }).setVehicleSwap?.(swapVehicle)
  // In a seabed dome's air pocket the way out is down through the moonpool: a vehicle that floats
  // and cannot dive would be there for good, so the picker does not switch to one (#542).
  // The seabed dome's card names who can visit by the same rule (playerBase.ts seabedBlurb).
  setSeabedVisitors(() => VEHICLE_KINDS.filter(v => canLeaveAirPocket(canonicalVehicleKind(v.kind))).map(v => v.name))
  ;(shell as unknown as { setSwapRefusal?: (refuse: (kind: VehicleKind) => string | null) => void }).setSwapRefusal?.(kind => {
    if (!DRY_POCKETS.count) return null
    const p = slot.current.body.translation()
    if (Number.isNaN(pocketSurface(p.x, p.y, p.z)) || canLeaveAirPocket(canonicalVehicleKind(kind))) return null
    const name = VEHICLE_KINDS.find(v => v.kind === canonicalVehicleKind(kind))?.name ?? 'That vehicle'
    return `${name} floats, so it could not get back out of this dome. Pick one that sinks or dives.`
  })
  ;(shell as unknown as { setVehiclePrepare?: (prepare: (kind: VehicleKind, config?: number) => Promise<boolean> | null) => void }).setVehiclePrepare?.((kind, config) => swapper.prepare(kind, config))
  // The world can be entered now: an entry asked for while it was being built is made here, at
  // the point where ?autoplay=1 has always started (its timing unchanged).
  lobby.ready()
  if (!forgeVisit && !localView && straightIn && !shell.playing && !shell.transitioning) shell.play(false, true)
  // While nobody taps, build what the first step would build at once (#866).
  const spot = slot.current.body.translation()
  const ahead = shell.lobbyTime !== 'over' && terrain.aheadSteps?.(shell.entryEye(spot), spot)
  if (ahead) void firstWorld.idle(ahead, () => shell.lobbyTime).catch(error => console.warn('The first step was not built ahead', error))

  const panel = new ParamPanel()
  shell.setParamPanel(panel)
  let lastHudMph = -1, lastHudFps = -1, lastHudBackend = '', lastHudNet = ''
  game.add({
    renderUpdate() {
      if (recoveredRoom && sessionNetwork?.connected && game.worldInView && gameOnScreen()) {
        if (joinedRoom === recoveredRoom) {
          const status = createdPublicRoom(recoveredRoom) ? 'Room closed. Opened a new one.' : 'Room closed. Joined another.'
          shell.firstLook.tell([status, { key: 'room-recovery', durationMs: 4500 }])
        }
        recoveredRoom = undefined
      }
      const v = slot.current.body.linvel()
      const mph = Math.round(Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z) * 2.23)
      const fps = Math.round(game.fps)
      const netLine = netStatusLine
      if (mph === lastHudMph && fps === lastHudFps && game.backend === lastHudBackend && netLine === lastHudNet) return
      lastHudMph = mph; lastHudFps = fps; lastHudBackend = game.backend; lastHudNet = netLine
      setLiveText(hud, netLine ? `${mph} MPH   ${game.backend}   ${fps} fps\n${netLine}` : `${mph} MPH   ${game.backend}   ${fps} fps`)
    },
  }, 'Driving HUD')

  // Water effects follow their normal-entry defaults and explicit player controls.
  game.add(new WaterEffects(game, terrain, slot, bots), 'Water effects')
  if (deviceClassSync() === 'phone') game.add(new VehicleShade(game, terrain, environment.sunDirection), 'Vehicle shade')
  // Whale shark families in liquid water oceans (issue 717): the same for every player in a room.
  const awaitsGround = () => (terrain as { awaitsGround?: boolean }).awaitsGround === true
  const whaleSharks = mountWhaleSharks(game, {
    data: () => (terrain as unknown as { data?: TerrainData }).data ?? null,
    awaitsGround,
    ground: terrain,
    vehicle: out => { const p = slot.current.body.translation(); return out.set(p.x, p.y, p.z) },
    selfId: () => net?.id ?? 0,
    *others() {
      if (!net) return
      for (const [id, r] of net.remotes) { const p = r.vehicle.body.translation(); yield { id, x: p.x, y: p.y, z: p.z } }
    },
    towed: () => Boolean(net?.bungee.mine?.mover),
    quiet: () => linkHold?.held === true,
  })
  game.add(whaleSharks, 'Whale sharks')
  // Ice floes adrift in a frozen sea's open water (issue 1019): every vehicle stands on them and tips them.
  const floeRiders: FloeRider[] = []
  const iceFloes = mountFloes(game, {
    ...floeWorld,
    ground: terrain,
    riders: () => {
      let n = 0
      const push = (vehicle: FloeRider['vehicle'], simulated: boolean): void => {
        const row = floeRiders[n]
        if (row) { row.vehicle = vehicle; row.simulated = simulated } else floeRiders[n] = { vehicle, simulated }
        n++
      }
      push(slot.current, true)
      if (net) for (const [, r] of net.remotes) push(r.vehicle, false)
      // Bots this client drives (the host's, or an offline game's) are simulated here.
      for (const bot of bots.vehicles) push(bot, true)
      floeRiders.length = n
      return floeRiders
    },
    // Brought along with a slab after a pause: the view goes with the player.
    carried: (vehicle, dx, dz) => { if (vehicle === slot.current) camera.shift(dx, dz) },
  }, floeStart)
  // In a room one client simulates each loaded floe and the rest follow it (src/net/floeSync.ts); alone, this one does.
  iceFloes.floes.authority = floeAuthority(() => net?.floeSync)
  game.add(iceFloes, 'Ice floes')
  // The Murmur, Mars's flock people (issue 1094): drawn in a Mars world only, the same for every player.
  game.add(mountMurmur(game, {
    light: environment,
    data: () => (terrain as unknown as { data?: TerrainData }).data ?? null,
    heightAt: (x, z) => terrain.heightAt(x, z),
    self: () => ({ id: net?.id ?? 0, vehicle: slot.current }),
    *others() { if (net) for (const [id, r] of net.remotes) yield { id, vehicle: r.vehicle } },
  }), 'Murmur')
  // The whales' sky floor on the Tropic's deep bed (issue 1089): one stone for each world, under its light.
  const skyFloor = mountSkyFloor(game, {
    data: () => (terrain as unknown as { data?: TerrainData }).data ?? null,
    awaitsGround,
    ground: terrain,
    placed: site => terrain.setSkyFloor?.(site),
  })
  game.add(skyFloor, 'Sky floor')
  // The people in the room, for anything on land that must treat every player alike (#762).
  const landPeople: WorldPerson[] = []
  setWorldPeople(() => {
    landPeople.length = 0
    // Which way each faces and how big it is, so an animal that walks up stops beside the nose (#1065).
    const person = (id: number, v: { body: { translation(): { x: number; y: number; z: number }; rotation(): { x: number; y: number; z: number; w: number } }; zorb?: { active?: boolean; radius?: number }; hullPlanRadius(): number }) => {
      const p = v.body.translation(), q = v.body.rotation()
      landPeople.push({
        id, x: p.x, y: p.y, z: p.z,
        heading: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)),
        hull: v.zorb?.active && v.zorb.radius ? v.zorb.radius : v.hullPlanRadius(),
      })
    }
    person(net?.id ?? 0, slot.current)
    landPeople[0].honked = game.input.gentleHonk
    landPeople[0].headlights = headlightsEnabled.value && slot.current.object.userData.headlightFade?.value > .2
    if (net) for (const [id, r] of net.remotes) if (!isBotId(id)) person(id, r.vehicle)
    return landPeople
  })
  // The bots this client drives now and then play a tune on their horns (#1023).
  game.add(new HornBand({
    brains: () => bots.remote ? [] : bots.brainList,
    people: worldPeople,
    ready: () => shell.playing && !shell.transitioning && net?.race?.phase !== 'countdown' && net?.race?.phase !== 'running',
    wrap: () => terrain.wrapSize ?? 0,
    play: (tune, band) => { if (!net?.playBotTune(tune, band)) audio.hornTune(tune, band.map(v => () => v.object.position)) },
  }), 'Horn band')
  // Every vehicle, bots included: an animal makes room for anything that passes close and fast,
  // and planetary wildlife shields deflect fast oncoming vehicles in a comically bouncy way.
  const landVehicles: WorldPerson[] = []
  const pushVehicle = (idx: number, id: number, v: Vehicle) => {
    const p = v.body.translation(), vel = v.body.linvel(), q = v.body.rotation(), heading = Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y))
    const stand = v.zorb.active ? undefined : v.standingPlan()
    const radius = stand?.radius ?? v.zorb.radius
    const beam = stand?.beam ?? 0, long = stand?.long ?? 0
    const entry = landVehicles[idx]
    if (entry) { entry.id = id; entry.x = p.x; entry.y = p.y; entry.z = p.z; entry.vx = vel.x; entry.vy = vel.y; entry.vz = vel.z; entry.radius = radius; entry.beam = beam; entry.long = long; entry.heading = heading }
    else landVehicles[idx] = { id, x: p.x, y: p.y, z: p.z, vx: vel.x, vy: vel.y, vz: vel.z, radius, beam, long, heading }
    landVehicles[idx].vehicle = v.kind
    landVehicles[idx].nose = stand?.nose
    landVehicles[idx].tail = stand?.tail
    landVehicles[idx].under = stand ? v.restHeight() : radius
    landVehicles[idx].top = stand?.top ?? radius
    landVehicles[idx].driving = Math.abs(v.input.x) > .03 || Math.abs(v.input.y) > .03
    landVehicles[idx].chassis = v.zorb.active ? undefined : v.body
  }
  setWorldVehicles(() => {
    let n = 0
    pushVehicle(n++, net?.id ?? 0, slot.current)
    if (net) for (const [id, r] of net.remotes) pushVehicle(n++, id, r.vehicle)
    // Bots this client drives are not among the remotes. A non-host drives none (its manager is
    // remote and empty); the host's and an offline game's carry the ids the room knows them by.
    bots.vehicles.forEach((bot, i) => pushVehicle(n++, BOT_ID_BASE + i, bot))
    landVehicles.length = n
    return landVehicles
  })
  // In a room, an animal's trip is proposed by whoever it concerns and played by all from the
  // room's record (world/creatures/events.ts); with no room, each client decides as before.
  setCreatureRoom({
    active: () => Boolean(net?.creaturesAgreed),
    speaksFor: id => Boolean(net?.speaksFor(id)),
    send: e => net?.sendCreature(e),
  })
  const bounceVel = { x: 0, y: 0, z: 0 }
  const bounceSpin = { x: 0, y: 0, z: 0 }
  setVehicleDeflector((id, vx, vy, vz, wx, wy, wz) => {
    if (!Number.isFinite(vx + vy + vz + wx + wy + wz)) return false
    // Behind the picture over a world arch crossing (#993) nobody sees the animal: a driver let go there would be thrown by nothing.
    if ((terrain as ProceduralTerrain).unseen?.hiding) return false
    const v = id === (net?.id ?? 0) ? slot.current : isBotId(id) ? bots.vehicles[id - BOT_ID_BASE] : undefined
    if (!v || v.body.isKinematic()) return false
    const clampLin = (c: number) => Math.max(-32, Math.min(32, c))
    const clampW = (w: number) => Math.max(-6, Math.min(6, w))
    bounceVel.x = clampLin(vx); bounceVel.y = Math.max(-16, Math.min(16, vy)); bounceVel.z = clampLin(vz)
    v.body.setLinvel(bounceVel, true)
    const curW = v.body.angvel()
    bounceSpin.x = clampW(curW.x + clampW(wx))
    bounceSpin.y = clampW(curW.y + clampW(wy))
    bounceSpin.z = clampW(curW.z + clampW(wz))
    v.body.setAngvel(bounceSpin, true)
    return true
  })
  setActiveShots(fn => net?.lasers?.forEachActiveShot(fn))
  // Phone home and study links share one local visit slot. The slot is cheap to keep in Game;
  // the flight and craft modules load only when a player asks to see one.
  ufoSession = game.add(phoneHome.mount({
    playable: () => shell.playing && !shell.transitioning,
    hold: on => { ufoVisitHold = on },
    async load(request) {
      const { createOpalVisit } = await import('./world/ufo/motion/opalVisit')
      if (request.signal.aborted) return
      return createOpalVisit({
        ...request, game, terrain,
        player: () => slot.current?.object,
        ready: () => shell.playing && !shell.transitioning && !materialize.isMaterializing(slot.current) && slot.current?.object.visible === true,
      })
    },
  }), 'UFO visits')
  if (ufoVisit) ufoSession.startLinked(ufoVisit)

  // Handles for debugging and automated checks.
  // The game does not run in a background tab: one controller, obeyed by the loop here. Audio
  // and the lobby follow the same controller from their own modules.
  const captureLimits = { apply: applyCaptureLimits, restore: restoreCaptureLimits, state: captureLimitsState, preset4k: CAPTURE_4K_PRESET }
  // `capture` is the filming handle (?capture=1, tools/cinema.mjs, issue 535/619): begin, step
  // one frame, read the canvas's pixels, end. Starts only off line or alone in its room (bots
  // aside), and ends the moment anyone else arrives.
  const othersInRoom = (): number => {
    const net = sessionNetwork
    if (!net) return 0
    let others = 0
    for (const p of net.players.values()) if (!p.bot && !isBotId(p.id) && p.id !== net.id) others++
    return others
  }
  roomHumans = othersInRoom
  let takeModule: typeof import('./core/captureTake') | null = null
  game.onCaptureEnded = () => { bots.choreo.release(); takeModule?.releaseTake() }
  const takeSource = {
    subjects: () => [{ key: 'player', vehicle: slot.current ?? null }, ...bots.vehicles.map((vehicle, i) => ({ key: `bot${i}`, vehicle }))],
    clock: () => ({ time: game.time, tick: game.tick }),
    brains: () => bots.brainList,
  }
  const othersReason = () => { const n = othersInRoom(); return n ? `${n === 1 ? 'someone else is' : `${n} others are`} in this room` : null }
  const startReason = (): string | null => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
    if (!sessionNetwork) return 'this page has not joined a world yet'
    if (!sessionNetwork.connected) return 'the room has not answered yet; try again once connected'
    return othersReason()
  }
  const capture = {
    begin: async (options?: { epochMs?: number; seed?: string | number; openGate?: number | null }) => {
      const refused = startReason()
      if (refused) throw new Error(`Capture refused: ${refused}`)
      return game.beginCapture({ ...options, guard: othersReason })
    },
    step: (dtMs: number, options?: Parameters<Game['stepFrame']>[1]) => game.stepFrame(dtMs, options),
    frame: (format?: 'rgba' | 'rgb') => game.captureFrame(format),
    matte: () => game.captureMatte(),
    get lensView() { return game.captureLensView },
    end: () => game.endCapture(),
    get ended() { return game.captureEnded },
    hideInCapture: (object: Parameters<Game['hideInCapture']>[0]) => game.hideInCapture(object),
    take: async (options: Parameters<typeof import('./core/captureTake')['startTake']>[2]) => {
      takeModule ??= await import('./core/captureTake')
      return takeModule.startTake(game, takeSource, options)
    },
    takeSample: () => takeModule?.sampleTake(),
    takeEnd: () => takeModule?.endTake() ?? null,
  }
  // Build mode (#542): pieces a player sets down in this world, saved in this browser per world.
  const firstSeen = new WeakMap<object, number>()
  const vehicleAt = (v: { object: { position: { x: number; y: number; z: number } } }) => ({ x: v.object.position.x, y: v.object.position.y, z: v.object.position.z })
  const otherVehicles = () => [...bots.vehicles.map(vehicleAt), ...[...(sessionNetwork?.remotes.values() ?? [])].map(r => vehicleAt(r.vehicle))]
  // Far enough up and back that the cursor reaches the ground all round the vehicle, not only the horizon behind it.
  // An upright screen is narrow, so from twice as far: at 55 m the vehicles beside it filled its width (a Pixel, 28 December 2026).
  const overVehicle = () => { const p = vehicleAt(slot.current); camera.buildCameraAt(p.x, p.y, p.z, 55 * Math.max(1, Math.min(1.8, 1 / game.camera.aspect))) }
  const botsNow = () => [...bots.vehicles.map(vehicleAt), ...[...(sessionNetwork?.remotes.values() ?? [])].filter(r => r.info.bot || isBotId(r.info.id)).map(r => vehicleAt(r.vehicle))]
  const build = new BuildMode({
    canvas: game.canvas,
    camera: game.camera,
    heightAt: (x, z) => terrain.heightAt(x, z),
    liquidHeightAt: (x, z) => terrain.liquidHeightAt?.(x, z) ?? -Infinity,
    groundHeld: (x, z) => { const data = (terrain as { data?: TerrainData }).data; return !!data && groundIsHeld(data, x, z) },
    arch: () => (terrain as { worldArchSite?: () => ArchSite | null }).worldArchSite?.() ?? null,
    liquidKindAt: terrain.liquidKindAt ? (x, z) => terrain.liquidKindAt!(x, z) : undefined,
    liquidLevelAt: terrain.liquidLevelAt ? (x, z) => terrain.liquidLevelAt!(x, z) : undefined,
    liquidCrestAt: terrain.liquidCrestAt ? (x, z) => terrain.liquidCrestAt!(x, z) : undefined,
    look: () => terrain.baseLook?.() ?? 0,
    worldKey: () => buildKey(),
    kept: stands => shell.keepVillage(stands),
    playing: () => buildModeEnabled.value && shell.playing && !shell.transitioning && !game.input.suspended,
    // A touch-first device keeps its sticks and taps to place. A laptop with a touchscreen builds with the mouse.
    touch: () => matchMedia('(pointer: coarse)').matches,
    // This player's own vehicle and the bots. Everybody else's game answers for theirs.
    setPlayerBases: (placements, arrive) => terrain.setPlayerBases?.(placements, arrive, () => {
      const { x, y, z } = slot.current.body.translation()
      return [{ x, y, z, rest: slot.current.restHeight() }, ...botsNow().map(at => ({ ...at, rest: 0 }))]
    }),
    basesWait: () => terrain.basesWait?.() ?? false,
    setPreview: placement => terrain.setBasePreview?.(placement),
    movePreview: (x, y, z, yaw) => terrain.moveBasePreview?.(x, y, z, yaw),
    onWorldRebuilt: listener => terrain.onRegenerate?.(listener) ?? (() => {}),
    onPieceMissed: listener => terrain.onRegenerate?.(() => {
      const data = (terrain as { data?: TerrainData }).data
      if (data && pieceMissed(data, currentKeepOut())) listener()
    }, true) ?? (() => {}),
    reshape: () => terrain.reshape?.(),
    groundMadeWith: (stamps, paths) => terrain.madeWith?.(stamps, paths) ?? true,
    scatterKinds: () => scatterKindsFor((terrain as { data?: TerrainData }).data ?? { trees: new Float32Array(0) }, hasGroundFlora(currentTerrainSettings().look)),
    solo: () => roomHumans() === 0,
    // Both read the world as it stands (scatter.ts, sculpt.ts); no answer before there is one.
    standsIn: (footprint, gone) => {
      const data = (terrain as { data?: TerrainData }).data
      return !!data && ((gone ? treeComesBack(data, footprint, currentKeepOut()) : treeInsideKeepOut(data, footprint)) || makesRoom(data, footprint))
    },
    pondRefusal: (x, z, r) => { const data = (terrain as { data?: TerrainData }).data; return data ? pondRefusal(data, x, z, r) : null },
    room: roomBuild,
    // The body, not the drawn vehicle: a reload has only just put it back, and the drawing follows at the next frame.
    vehicle: () => { const p = slot.current.body.translation(); return { x: p.x, y: p.y, z: p.z } },
    worldSize: () => terrain.wrapSize ?? 0,
    // A player who joined in the last few seconds and has sent no pose yet (RemotePlayer.lastPushedAt).
    arriving: () => {
      const now = performance.now()
      for (const r of sessionNetwork?.remotes.values() ?? []) {
        if (r.info.bot || isBotId(r.info.id)) continue
        if (r.lastPushedAt === -Infinity && now - (firstSeen.get(r) ?? (firstSeen.set(r, now), now)) < 5000) return true
      }
      return false
    },
    vehicleRest: () => slot.current.restHeight(),
    solidAt: (x, y, z) => terrain.builtSolidAt?.(x, y, z, slot.current.restHeight()) ?? false,
    arriveAt: (x, y, z) => {
      const vehicle = slot.current
      vehicle.teleport(new Vector3(x, y + vehicle.restHeight(), z), headingOf(vehicle.body.rotation()))
    },
    carryTo: y => {
      const vehicle = slot.current, at = vehicle.body.translation(), turn = vehicle.body.rotation()
      vehicle.snapPose(new Vector3(at.x, y, at.z), new Quaternion(turn.x, turn.y, turn.z, turn.w))
    },
    others: otherVehicles,
    // This browser's own, or the copies of the host's.
    bots: botsNow,
    players: () => [...(sessionNetwork?.remotes.values() ?? [])].filter(r => !r.info.bot && !isBotId(r.info.id)).map(r => ({ x: r.vehicle.object.position.x, z: r.vehicle.object.position.z })),
    card: (body, summary) => { if (body) shell.addCard('build', 'Build', body, summary, { remember: false }); else shell.removeCard('build') },
    cardOpen: () => shell.cardShown('build'),
    buildCamera: (reach, middle) => {
      game.input.brakesLocked = reach !== null
      environment.workLight = reach ? buildWorkLight.value : 1
      if (reach) {
        cameraBeforeBuild = camMode.value
        // On a phone the drive stick flies this camera over the ground (TouchControls.steerElsewhere).
        if (matchMedia('(pointer: coarse)').matches) shell.touch.steerElsewhere((x, y) => camera.roamMove(x, y))
        game.input.mouseFire = false
        shell.cameraFollows(CAMERA_MODE.roam)
        params.set(camMode.def.id, CAMERA_MODE.roam)
        camera.buildCamera(reach, middle)
        overVehicle()
        return
      }
      shell.touch.steerElsewhere(null)
      camera.roamMove(0, 0)
      camera.buildCamera(null)
      if (cameraBeforeBuild !== null && normalizeCameraMode(camMode.value) === CAMERA_MODE.roam) {
        shell.cameraFollows(cameraBeforeBuild)
        params.set(camMode.def.id, cameraBeforeBuild)
      }
      cameraBeforeBuild = null
    },
    buildCameraHolds: () => normalizeCameraMode(camMode.value) === CAMERA_MODE.roam,
    moveCamera: (turn, zoom) => camera.buildCameraMove(turn, zoom),
    aimCamera: at => { if (at === 'above') camera.buildCameraAbove(); else overVehicle() },
  })
  shell.worldInUse = () => build.isActive
  isBuilding = () => build.isActive
  cameBackToBuild = at => build.cameBack(at)
  // Lift me out (#542): offered while the ground a player shaped leaves no way to drive out (build/wayOut.ts).
  let groundChanges = 0
  let passage: ReturnType<NonNullable<typeof terrain.builtPassage>> = null
  const offGround = terrain.onRegenerate?.(() => { groundChanges++ })
  const surfaceAt = (x: number, z: number) => Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  const solidNear = (x: number, z: number): boolean => {
    let hit = false
    terrain.forEachSolidObstacleNear?.(x, z, STAND, () => { hit = true })
    return hit
  }
  const wayOut = new WayOut({
    vehicle: () => {
      const v = slot.current
      if (build.isActive || v.zorbed || v.lifting || v.object.userData.autopilot || v.object.userData.materializing === true) return null
      const p = v.object.position, s = v.body.linvel()
      return { x: p.x, y: p.y - v.restHeight(), z: p.z, speed: Math.hypot(s.x, s.y, s.z), climb: climbOf(v.kind) }
    },
    version: () => groundChanges + build.changes,
    touched: (x, z) => build.touches(x, z, WAY_REACH),
    ground: () => {
      passage = terrain.builtPassage?.() ?? null
      return { origin: (terrain.wrapSize ?? 0) / -2 % WAY_CELL, ground: surfaceAt, shaped: (x, z) => build.shapedAt(x, z), ...passage }
    },
    // Dry ground with nothing built over it, no trunk or boulder on it, and nobody there.
    clear: (x, z) => surfaceAt(x, z) === terrain.heightAt(x, z)
      && !((passage?.floor(x, z, terrain.heightAt(x, z) + 40) ?? -Infinity) > -Infinity)
      && !otherVehicles().some(o => Math.hypot(o.x - x, o.z - z) < 8) && !solidNear(x, z),
  })
  game.add({ update: (dt: number) => { wayOut.update(dt); slot.current.liftTo = wayOut.pocket }, dispose: () => offGround?.() }, 'Way out')
  Object.assign(window, { mira: { archTransit, get worldArch() { return archSlot.arch ?? archSlot }, planets, game, terrain, ddgi, get player() { return slot.current }, slot, swapVehicle, materialize, params, panel, shell, audio, bots, camera, lifecycle, pause, physics, capture, build, captureLimits, whaleSharks: whaleSharks.sharks, iceFloes: iceFloes.floes, skyFloor, airVolume: airVolumeStats } })
  // Shell has captured invite/room state; quality, weather, resume and all other
  // startup URL readers have finished. Clean only the visible lobby, not a room
  // whose name happens to be "lobby". Autoplay is already in its intentional URL.
  shell.setLobbyAddress(lobbyAddress)
  if (localView && !forgeVisit) shell.restoreLocalReloadView(localView)
  game.start()
  if (showUpdates && !forgeVisit) openUpdatesWhenReady(shell)
}

main().catch((err) => {
  console.error(err)
  // The game never started, so nothing runs behind this. A device that cannot draw at all is
  // told what it can do instead (no Reload: it cannot help there); anything else gets a plain
  // sentence and a Reload, with the raw error behind Details (graphicsSupport.ts).
  showStartFailure(startFailure(err, { rendererStarted: Boolean(startupTiming.backend), webgl2: canCreateWebGL2() }))
})
