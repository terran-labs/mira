/**
 * Which world this tab starts on. Read once at boot, before the terrain is built.
 *
 * In order: a link (?world=, ?planet=, ?seed=) opens what it names; otherwise a fresh random
 * seed, so a room that starts empty gets a new planet; then a resumed session in this tab
 * (a reload) puts back the world it was on, unless a link named a different one. A saved
 * world is applied later, from the lobby.
 *
 * None of this can replace an occupied room's world: the server keeps the world of the
 * first player into an empty room and sends it to everyone after (server/room.ts hello).
 * So the fresh seed only matters when this tab is first in.
 */
import { publicRoomSlot, utcDayKey } from '../../shared/publicWorldIdentity'
import { dailyPublicPlanetFor } from '../../shared/dailyPublicNames'
import { params, VOLCANIC_SKIES, volcanicSkyRegime, worldGravity, worldNameSeed, worldSeed, type ParamValue } from '../../shared/params'
import { terrainGridStep } from '../../shared/previewParams'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { applyPlanet, applyWorldLink, currentPlanet, freshAlpineSettings, LOBBY_ORBIT_HIDDEN, planetById, randomSeed, worldLinkIsNewer } from '../world/planets'
import { readFlashSwitches } from './flashSwitches'
import { directMeet } from '../world/meetLinks'
import { noteNewerWorld } from './newerLink'
import { linkSeed, linkWorld, prepareResume, type ResumeSnapshot } from './resume'
import { sessionStore } from './safeStorage'
import { canonicalNameSeed, canonicalSeed, isNamedWorldRoom, joinRoom, publicRecipeOf } from './publicWorlds'
import { PUBLIC_EMPTY_MS, createdPublicRoom, exactPublicRoom } from '../../shared/publicRooms'
import { canonicalRoom, roomFromQuery } from './roomAddress'

export interface PublicWorldPreset {
  seed: number
  nameSeed: number
}

/** What in an address asks for a world, a room or going straight in. */
const LINK_KEYS = ['room', 'world', 'planet', 'seed', 'autoplay'] as const

/**
 * A link whose world was written by a newer Mira than this one (#1036) is not half followed. The
 * world cannot be opened, and its room would be this release's own empty copy of it (#836), so
 * following the room alone would land the player by themselves on a world nobody sent. The whole
 * link is set aside instead: it is taken out of `query` and out of the address, before anything
 * captures either, and the page starts as an ordinary visit to the lobby with the notice saying
 * why (ui/updates/UpdateNotice.ts). The address the link arrived on is kept for Reload
 * (core/newerLink.ts). Returns true when a link was set aside.
 */
export function refuseNewerLink(
  query: URLSearchParams, loc: { href: string } = location, hist: Pick<History, 'state' | 'replaceState'> = history,
): boolean {
  const shared = query.get('world')
  if (!shared || !worldLinkIsNewer(shared)) return false
  noteNewerWorld()
  for (const key of LINK_KEYS) query.delete(key)
  try {
    const url = new URL(loc.href)
    for (const key of LINK_KEYS) url.searchParams.delete(key)
    hist.replaceState(hist.state, '', url.pathname + url.search + url.hash)
  } catch { /* An address that cannot be rewritten still has its in-memory link removed. */ }
  return true
}

export type StartSource = 'link' | 'resume' | 'fresh'

let legacyAlpineHost: { room: string; seed: number } | undefined

/** Sparse hello normally omits zero. A same-world host resume must explicitly keep legacy Alpine. */
export function resumesLegacyAlpineHost(room: string, seed: number): boolean {
  return legacyAlpineHost?.room === (exactPublicRoom(room) ?? canonicalRoom(room)) && legacyAlpineHost.seed === seed
}

/**
 * True when an address directly names a known planet and valid seed without a `?room=`
 * (for example `/?planet=alpine&seed=373048`). Because the public-planet lobby cannot offer
 * a specific unroomed seed, such links enter that exact world straight away in its own parallel
 * room (#1589) while leaving plain `/`, `?planet=<id>`, `?room=`, `?world=`, and `?forge=` intact.
 */
export function isDirectSeededPlanetLink(query: URLSearchParams): boolean {
  if (query.has('room') || query.has('world') || query.has('forge')) return false
  const planet = query.get('planet')?.trim().toLowerCase()
  if (!planet || !planetById(planet)) return false
  return linkSeed(query) !== null
}

export function applyStartWorld(
  query: URLSearchParams, storage: Pick<Storage, 'getItem'> | null = sessionStore(), random: () => number = randomSeed,
  publicWorld?: PublicWorldPreset,
  claimingPublicWorld = false,
  pathname?: string,
): { saved: ResumeSnapshot | null; source: StartSource; freshAlpineSelection: boolean } {
  legacyAlpineHost = undefined
  let source: StartSource = 'link'
  // ?world=... opens a shared world exactly; ?planet=alpine picks a kind (with ?seed= or a
  // fresh seed). Both go through the parameter registry, so the room shares them.
  const shared = query.get('world')
  const direct = directMeet(query, pathname)
  const sharedWorld = linkWorld(query)
  const roomRecipe = publicRecipeOf(query.get('room'))
  const created = createdPublicRoom(query.get('room'))
  const asked = roomFromQuery(query)
  const selectedAlpine = !query.has('world') && query.get('planet')?.trim().toLowerCase() === 'alpine'
  const ordinaryAlpine = selectedAlpine && !query.has('room')
  const namedAlpine = selectedAlpine && isNamedWorldRoom(asked)
  const linkedPreviewValues = shared ? applyWorldLink(shared) : null
  const linkedGravity = linkedPreviewValues && {
    value: worldGravity.value, recipe: currentPlanet().id, seed: worldSeed.value,
  }
  const parsedSeed = query.has('seed') ? linkSeed(query) : null
  if (linkedPreviewValues || namedAlpine) { /* The world link is applied above. A named selection waits for resume. */ }
  else if (created && publicWorld) {
    applyPlanet(created.recipeId, publicWorld.seed, { nameSeed: publicWorld.nameSeed, source: 'preset' })
  }
  else if (direct) {
    // No explicit seed in the URL. It would make EntryWorld open a private parallel room.
    const daily = dailyPublicPlanetFor(direct.planet, Date.now(), 1)
    applyPlanet(direct.planet, daily.seed, { nameSeed: daily.nameSeed, source: 'preset' })
  }
  else if (ordinaryAlpine && parsedSeed === null) {
    const daily = dailyPublicPlanetFor('alpine', Date.now(), 1)
    applyPlanet('alpine', daily.seed, { nameSeed: daily.nameSeed, source: 'preset' })
  }
  else if (query.has('planet')) {
    const requested = query.get('planet')!.trim().toLowerCase()
    if (parsedSeed === null && !query.has('room') && planetById(requested)) {
      const daily = dailyPublicPlanetFor(requested, Date.now(), 1)
      applyPlanet(requested, daily.seed, { nameSeed: daily.nameSeed, source: 'preset' })
    } else {
      applyPlanet(requested, parsedSeed ?? random(), { source: 'preset' })
    }
  }
  else if (parsedSeed !== null) {
    params.set(worldSeed.def.id, parsedSeed, 'preset')
  }
  else if (roomRecipe && LOBBY_ORBIT_HIDDEN.has(roomRecipe)) {
    applyPlanet(roomRecipe, canonicalSeed(roomRecipe), { nameSeed: canonicalNameSeed(roomRecipe), source: 'preset' })
  }
  else {
    source = 'fresh'
    // Apply the default recipe so a fresh room starts on Volcanic's sky and fog values instead of
    // leaking four registry-vs-recipe overrides into every private invite link (#791).
    applyPlanet('volcanic', random(), { nameSeed: random(), source: 'preset' })
  }
  // A reload keeps the world it was on: the session in this tab outranks the fresh draw.
  // In a named room the planet is a proposal. The same room can already hold a different planet.
  const resumeQuery = namedAlpine || direct ? new URLSearchParams(query) : query
  if (direct) resumeQuery.set('planet', direct.planet)
  if (namedAlpine) resumeQuery.delete('planet')
  const saved = prepareResume(resumeQuery, storage)
  // Reloading the same page that wrote this host snapshot (same ?world= code, or neither having one)
  // means saved.world is newer than the entry URL and holds every non-default world value (#973).
  const sameEntryWorld = Boolean(sharedWorld && saved?.wasHost && saved.entryWorld === sharedWorld)
  const sameEntry = Boolean(saved?.wasHost && (sharedWorld ? saved.entryWorld === sharedWorld : saved.entryWorld === null))
  if (saved?.wasHost && (namedAlpine || source === 'fresh' || sameEntry)) {
    // A host save leaves out every setting at its registry default. Resolve those against the
    // registry, not against what this page drew above: a named room's Alpine proposal, a fresh
    // Volcanic draw, or a stale ?world= link written at entry has no authority over host edits
    // (#963, #973).
    const world = Object.fromEntries(params.all().filter(p => p.def.scope === 'world')
      .map(({ def }) => [def.id, saved.world[def.id] ?? def.default]))
    params.applySnapshot({ ...world, 'world.seed': saved.seed, 'sun.timeOfDay': saved.timeOfDay, 'sun.dayEpoch': 0 }, 'preset')
  } else if (namedAlpine && !saved) {
    applyPlanet('alpine', linkSeed(query) ?? random(), { source: 'preset' })
  }
  if (saved) source = 'resume'
  // A clean address names no planet. The saved room does.
  // A brief reload offers the saved pair; otherwise default public rooms align on today's UTC daily planet (#2063).
  const exact = !linkedPreviewValues && !query.has('planet') && !query.has('seed') ? exactPublicRoom(asked) : null
  const recipe = publicRecipeOf(saved?.room ?? exact)
  if (recipe && !createdPublicRoom(saved?.room ?? exact)) {
    const now = Date.now()
    const slot = publicRoomSlot(saved?.room ?? exact) ?? 1
    const daily = dailyPublicPlanetFor(recipe, now, slot)
    const savedNameSeed = Number(saved?.world['world.nameSeed'] ?? 0)
    const keepSaved = Boolean(saved && (
      (saved.seed === daily.seed && savedNameSeed === daily.nameSeed)
      || (now - saved.savedAt < PUBLIC_EMPTY_MS && utcDayKey(saved.savedAt) === utcDayKey(now))
      || (now - saved.savedAt < PUBLIC_EMPTY_MS && saved.seed > 0)
    ))
    const pair = keepSaved ? { seed: saved!.seed, nameSeed: savedNameSeed } : daily
    applyPlanet(recipe, pair.seed, {
      nameSeed: pair.nameSeed, source: 'preset', resetWorld: !!saved && saved.seed !== pair.seed,
      // Whoever ran the room brings its hour back; a guest gets the room's with welcome.
      ...(saved?.wasHost ? { timeOfDay: saved.timeOfDay } : {}),
    })
    if (saved?.wasHost && saved.seed === worldSeed.value) {
      // Public recipe selection overwrites every recipe key. Restore all host-saved world settings
      // (gravity, day length, sky, weather, water, game settings) while keeping the saved seed and name (#973).
      const restored: Record<string, ParamValue> = sameEntry
        ? Object.fromEntries(params.all()
            .filter(p => p.def.scope === 'world' && p.def.id !== worldSeed.def.id && p.def.id !== worldNameSeed.def.id)
            .map(({ def }) => [def.id, saved.world[def.id] ?? def.default]))
        : Object.fromEntries(Object.entries(saved.world)
            .filter(([id]) => id !== worldSeed.def.id && id !== worldNameSeed.def.id && params.get(id)?.def.scope === 'world'))
      restored['sun.timeOfDay'] = saved.timeOfDay
      restored['sun.dayEpoch'] = 0
      params.applySnapshot(restored, 'preset')
    }
  }
  const resumeRecipe = currentPlanet()
  if (resumeRecipe.id === 'alpine' && saved?.wasHost && saved.seed === worldSeed.value && !sameEntry) {
    // Sparse host saves predate these launch settings. Resolve omissions against the
    // old recipe and registry, never against a previously previewed Sierra world.
    for (const id of [...Object.keys(ALPINE_SIERRA_SETTINGS), 'sun.dayLength']) {
      const def = params.get(id)?.def
      if (def?.scope !== 'world') continue
      const value = id === 'sun.timeOfDay' ? saved.timeOfDay : saved.world[id] ?? resumeRecipe.values[id] ?? def.default
      params.set(id, value, 'preset')
    }
  }
  // A link's explicit preview settings win even when its seed matches a saved session, unless
  // this is a reload of the same ?world= link the host was already running (#973).
  if (saved && linkedPreviewValues && !sameEntryWorld) params.applySnapshot(linkedPreviewValues, 'preset')
  if (created && publicWorld) {
    const { seed, nameSeed } = publicWorld
    if (currentPlanet().id !== created.recipeId) applyPlanet(created.recipeId, seed, { nameSeed, source: 'preset' })
    else {
      params.set(worldSeed.def.id, seed, 'preset')
      params.set(worldNameSeed.def.id, nameSeed, 'preset')
    }
    if (!saved) source = 'link'
  }
  // The unversioned world-link format is historical. Explicit seeded planet creation and
  // this tab's pending public claim are fresh only when no matching session was restored.
  const linkedRelief = linkedPreviewValues?.['terrain.alpineRelief']
  const newClaim = claimingPublicWorld && created?.recipeId === 'alpine'
    && (linkedRelief === undefined || linkedRelief === ALPINE_SIERRA_SETTINGS['terrain.alpineRelief'])
  const freshAlpineSelection = !saved && (ordinaryAlpine || namedAlpine)
  if (freshAlpineSelection || (!saved && newClaim)) params.applySnapshot(freshAlpineSettings(), 'preset')
  // Public recipe selection happens after prepareResume. Restore gravity only when this
  // is still the host's saved world. A room welcome remains authoritative over the preview.
  const gravityId = worldGravity.def.id
  const savedGravity = saved?.wasHost ? saved.world[gravityId] : undefined
  const planet = currentPlanet()
  if (linkedGravity && !sameEntryWorld && (!created || (publicWorld?.seed === linkedGravity.seed && created.recipeId === linkedGravity.recipe))) {
    params.set(gravityId, linkedGravity.value, 'preset')
  } else if (typeof savedGravity === 'number') {
    const sameRoom = saved?.room === joinRoom(roomFromQuery(query), planet.id).room
    const sameWorld = (!linkedGravity || sameEntryWorld) && sameRoom && saved?.seed === worldSeed.value && (!created || publicWorld !== undefined)
    params.set(gravityId, sameWorld ? savedGravity : planet.values[gravityId] ?? worldGravity.def.default, 'preset')
  }
  if (saved?.wasHost && saved.seed === worldSeed.value && planet.id === 'alpine'
      && (saved.world['terrain.alpineRelief'] ?? 0) === 0 && (linkedRelief ?? 0) === 0
      && params.get('terrain.alpineRelief')?.value === 0) {
    legacyAlpineHost = { room: exactPublicRoom(saved.room) ?? canonicalRoom(saved.room), seed: saved.seed }
  }
  // Physical heightfield cell spacing (#1352 Phase 4): because gridStep changes road/cave/base
  // placement determinism across players in a room, it stays world-scoped and strictly opt-in via
  // explicit ?gridStep=2 / ?gridStep=4 (or manual setting). Fresh worlds and public rooms stay at
  // 4 m by default so Desktop hosts never force 1025x1025 onto joining phones or low-RAM clients.
  const gridStepOverride = readFlashSwitches('?' + query.toString()).gridStep
  if (gridStepOverride !== null) {
    params.set(terrainGridStep.def.id, gridStepOverride, 'preset')
  }
  const sky = query.get(volcanicSkyRegime.def.id)
  const choice = VOLCANIC_SKIES.findIndex(name => name === sky)
  if (choice >= 0 && !shared && !saved) params.set(volcanicSkyRegime.def.id, choice, 'preset')
  // Personal projection controls only. A comparison link cannot change the room.
  for (const id of ['terrain.flightRadius', 'terrain.flightFanout', 'terrain.limbEase', 'terrain.limbEaseStart']) {
    const raw = query.get('p.' + id)?.trim()
    if (raw && Number.isFinite(Number(raw))) params.set(id, Number(raw), 'preset')
  }
  return { saved, source, freshAlpineSelection }
}
