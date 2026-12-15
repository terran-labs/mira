/**
 * In This Build: what the owner is asked to look at when he opens the Central Sun.
 *
 * One entry per piece of work in flight. Edit this list for each beta; nothing else needs to
 * change. A card shows the entry as written, with a verdict and a note of the owner's own
 * (sunFeedback.ts), so write for someone who is about to judge the thing:
 *
 *  - `working`: one or two sentences on what is being changed.
 *  - `lookFor`: two or three things to judge, each something that can be seen or felt.
 *  - `actions`: where to see it. `inspect` opens a study inside the Void; `playtest` leaves for
 *    a fresh private room on the planet named, in the vehicle named; `galaxy` goes back to the
 *    lobby. A playtest's `settings` must be world settings: the room carries them.
 *
 * `status` tells the owner what kind of answer a card wants:
 *  - `Live in Beta`: a fix or change that is simply on in this build.
 *  - `Needs Sign-Off`: on in this beta as a preview, off in production until he approves it.
 *  - `Perf Fix`: a smoothness or frame-cost change; judge it by feel.
 *  - `Void Study`: not in the game. A study inside the Void waiting for his design pick.
 *
 * `tests/dev/buildManifest.test.ts` holds that every `inspect` opens a study that exists and
 * every `playtest` launches the world it says.
 */
import type { RecipeId } from '../../../shared/recipes'
import type { ParamValue } from '../../../shared/params'
import { parallelRoomName } from '../../net/parallel'
import type { VehicleKind } from '../../vehicles'
import type { Section } from './routes'
import { copyLabVisitSwitches } from './visitURL'

export type BuildStatus = 'Needs Sign-Off' | 'Void Study' | 'Live in Beta' | 'Perf Fix'

export interface InspectAction { kind: 'inspect'; label?: string; section: Exclude<Section, 'In This Build'>; query: Record<string, string> }
export interface PlaytestAction {
  kind: 'playtest'
  label?: string
  planet: RecipeId
  seed: number
  vehicle: VehicleKind
  settings: Record<string, ParamValue>
  /** Field switches for the visit (src/core/fieldSwitches.ts), such as `diag=1`. */
  switches?: Record<string, string>
}
export interface GalaxyAction { kind: 'galaxy'; label: string }
export type BuildAction = InspectAction | PlaytestAction | GalaxyAction

export interface BuildFeature {
  id: string
  title: string
  /** GitHub issues, the first is the one the card links to. */
  issues: readonly [number, ...number[]]
  status: BuildStatus
  category: string
  /** Which relief print heads the card (specimenPrint.ts). */
  print: 'volcano' | 'hull' | 'manta' | 'grove' | 'orb' | 'wake'
  working: string
  lookFor: readonly [string, string, ...string[]]
  actions: readonly [BuildAction, ...BuildAction[]]
}

const DAY = { 'sun.timeOfDay': 13, 'sun.dayLength': 0 }
const DUSK = { 'sun.timeOfDay': 17.6, 'sun.dayLength': 0 }
const NIGHT = { 'sun.timeOfDay': 23, 'sun.dayLength': 0 }
const world = (planet: RecipeId, seed: number, vehicle: VehicleKind, settings: Record<string, ParamValue>, label?: string, switches?: Record<string, string>): PlaytestAction =>
  ({ kind: 'playtest', planet, seed, vehicle, settings, label, switches })
const study = (section: InspectAction['section'], query: Record<string, string>, label?: string): InspectAction => ({ kind: 'inspect', section, query, label })

export const buildManifest: readonly BuildFeature[] = [
  {
    id: 'underwater-caustics', title: 'Organic underwater caustics and deep clarity', issues: [391], status: 'Live in Beta', category: 'Water', print: 'wake',
    working: 'The light net on the seabed is being redrawn as soft, irregular cells, and deep water is being cleared so far reefs stay readable.',
    lookFor: ['Caustics that look like moving light, with no grid or repeating tile.', 'Kelp and reef outlines that stay readable well past the headlights.', 'Colour that deepens smoothly from turquoise to indigo as you dive.'],
    actions: [world('alpine', 391, 'hovercraft', DAY)],
  },
  {
    id: 'lobby-camera-pan', title: 'Silky-smooth lobby planet camera pan', issues: [406], status: 'Perf Fix', category: 'Lobby', print: 'orb',
    working: 'The lobby camera’s travel from the galaxy to a chosen planet is being smoothed so it glides without steps.',
    lookFor: ['No stutter or jump as the camera leaves the galaxy view.', 'The planet arrives centred, and nothing on screen shifts when the card appears.'],
    actions: [{ kind: 'galaxy', label: 'Return to Galaxy' }],
  },
  {
    id: 'freeze-diagnostics', title: 'Freeze and hitch diagnostics, cinematic smoothness', issues: [408], status: 'Perf Fix', category: 'Performance', print: 'orb',
    working: 'Long frames are being traced to their cause and removed, and the Diagnostics report is being extended to name them.',
    lookFor: ['No freeze in the first minute of driving after the world opens.', 'The Diagnostics fold lists any long frame with what caused it.', 'Camera motion that stays even through turns and jumps.'],
    actions: [world('alpine', 408, 'buggy', DAY, 'Playtest with Diagnostics', { diag: '1' })],
  },
  {
    id: 'buggy-headlights', title: 'Buggy headlights redesign', issues: [407], status: 'Void Study', category: 'Vehicles', print: 'hull',
    working: 'The buggy’s black, bolted-on headlights are being replaced by one pair lofted into the nose, with the second pair by the spring shackles removed.',
    lookFor: ['One pair of lamps, on the nose only.', 'Housings that grow out of the bodywork with no step or seam.', 'Glass and silver that catch the light when the lamps are off, never a black hole.'],
    actions: [study('Vehicles', { vehicle: 'buggy-headlights' })],
  },
  {
    id: 'hover-sub', title: 'Hover-Sub v2 on the live hovercraft hull', issues: [373], status: 'Void Study', category: 'Vehicles', print: 'hull',
    working: 'The submarine morph now starts from the real hovercraft and adds Spirula’s fins, lights and tail only as it dives. Four variations to choose between.',
    lookFor: ['At 0 % it is the hovercraft you know, untouched.', 'Fins that slide out from under the chine and ripple.', 'Which of Mantle, Dive, Veil and Lantern reads best under water.'],
    actions: [study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'mantle' })],
  },
  {
    id: 'jet-headlights', title: 'Jet headlights study', issues: [380], status: 'Void Study', category: 'Vehicles', print: 'hull',
    working: 'The jet’s lamps are being recessed inside the airframe, with the glass flush to the skin and the optics below the pilot’s sightline.',
    lookFor: ['No pod standing proud of the nose.', 'Glass that follows the skin’s curve.', 'A clear view from the seat with the lamps lit.'],
    actions: [study('Vehicles', { vehicle: 'jet-headlights' })],
  },
  {
    id: 'volcano-archetypes', title: 'Volcanoes and planet archetypes', issues: [379], status: 'Void Study', category: 'Planets', print: 'volcano',
    working: 'Five volcano landforms are being compared at a common seed, camera and hour, with road carving that can be switched off to see the relief.',
    lookFor: ['A silhouette that is asymmetric and reads from far off.', 'A road that follows the land, with no uniform switchbacks.', 'A caldera wall broken where lava reaches the sea.'],
    actions: [study('Planets', { planet: 'volcanic', volcano: 'breached-caldera' })],
  },
  {
    id: 'volumetric-clouds', title: 'AAA volumetric clouds and cloud shadows', issues: [384, 385, 386], status: 'Needs Sign-Off', category: 'Sky', print: 'orb',
    working: 'Cloud layers are being sharpened and steadied, and their shadows now move across the ground under them.',
    lookFor: ['No stripes, checkers or grain in any cloud.', 'Shadows that drift over hills in step with the cloud above.', 'Cloud edges that hold still as the camera turns.'],
    actions: [world('alpine', 384, 'jet', DAY, 'Playtest on Alpine'), world('archipelago', 385, 'jet', DUSK, 'Playtest on Archipelago')],
  },
  {
    id: 'orbital-light', title: 'Orbital terminator, light shafts and god rays', issues: [358, 357, 360], status: 'Needs Sign-Off', category: 'Sky', print: 'orb',
    working: 'Day and night now roll across the round planet, ridges and volcanoes throw shafts through the haze, and the sun’s rays are being made silky.',
    lookFor: ['A curved line between day and night from high altitude.', 'Beams of light beside a ridge’s shadow at a low sun.', 'Sun rays with no hard spokes.'],
    actions: [world('alpine', 358, 'jet', DUSK, 'Playtest on Alpine'), world('badlands', 357, 'jet', DUSK, 'Playtest on Badlands')],
  },
  {
    id: 'terrain-lod', title: 'Self-optimizing terrain level of detail', issues: [400], status: 'Perf Fix', category: 'Performance', print: 'volcano',
    working: 'The distance at which terrain detail steps down now adjusts itself to hold the frame rate.',
    lookFor: ['Distant ridges that keep their shape as you approach.', 'No visible pop where detail changes.', 'A steadier frame rate flying low and fast.'],
    actions: [world('alpine', 400, 'jet', DAY, 'Playtest on Alpine'), world('badlands', 400, 'jet', DAY, 'Playtest on Badlands')],
  },
  {
    id: 'lava-banks', title: 'Photorealistic lava river banks', issues: [401], status: 'Needs Sign-Off', category: 'Lava', print: 'volcano',
    working: 'Lava rivers now cool to dark crust at their edges, scorch the ground beside them and light the slopes that face them. Three looks to choose between.',
    lookFor: ['No bright line where lava meets land.', 'An orange glow on the banks at dusk and at night.', 'Which of the three looks under Lava banks in the inspector you prefer.'],
    actions: [world('volcanic', 4, 'buggy', DUSK)],
  },
  {
    id: 'mire-glow', title: 'Mire night luminous underwater glow', issues: [402], status: 'Needs Sign-Off', category: 'Water', print: 'grove',
    working: 'The Mire’s water is being given its own light after dark, so a night dive there is readable.',
    lookFor: ['A soft glow under the surface at night, strongest near growth.', 'The seabed readable without headlights.', 'No glow by day.'],
    actions: [world('swamp', 402, 'hovercraft', NIGHT)],
  },
  {
    id: 'headlight-range', title: 'Smooth headlight ramp and twice the underwater range', issues: [398, 399], status: 'Needs Sign-Off', category: 'Lighting', print: 'wake',
    working: 'Headlights now fade up as daylight goes instead of switching, and reach about twice as far under water.',
    lookFor: ['No visible switch-on as dusk falls.', 'The beam lighting the seabed well ahead of the hull.', 'No hard edge where the beam ends.'],
    actions: [world('swamp', 398, 'buggy', DUSK, 'Playtest on Mire'), world('archipelago', 399, 'hovercraft', DUSK, 'Playtest on Archipelago')],
  },
  {
    id: 'water-skip', title: 'Buggy water-skip friction and throttle-latch HUD', issues: [397], status: 'Needs Sign-Off', category: 'Handling', print: 'wake',
    working: 'The buggy’s drag while skipping across water is being retuned, and the HUD now shows when the throttle is latched.',
    lookFor: ['A fast buggy that skims shallow water and slows believably.', 'A clear mark on the HUD while the throttle is latched.', 'No sudden stop at the shoreline.'],
    actions: [world('archipelago', 397, 'buggy', DAY)],
  },
  {
    id: 'hover-turn-lean', title: 'Hovercraft turn-lean and brake-spin rocking', issues: [409], status: 'Needs Sign-Off', category: 'Handling', print: 'hull',
    working: 'The hovercraft now banks into its turns and rocks harder when you spin it on the brakes.',
    lookFor: ['A hull that leans into a turn and settles level when you straighten.', 'A stronger roll when you brake and spin, with no wobble left over afterwards.', 'A horizon that stays comfortable from the cockpit.'],
    actions: [world('archipelago', 409, 'hovercraft', DAY)],
  },
  {
    id: 'night-aurora-clouds', title: 'Night aurora clouds fix', issues: [410], status: 'Live in Beta', category: 'Sky', print: 'orb',
    working: 'Clouds under an aurora at night were lit wrongly at Ultra, and their light now follows the aurora’s own strength.',
    lookFor: ['Night clouds that take a soft aurora tint and never glow like daylight.', 'An Ultra screenshot at night that matches what you see in play.'],
    actions: [world('alpine', 410, 'jet', NIGHT, 'Playtest Alpine at Night')],
  },
  {
    id: 'lobby-planet-tooltips', title: 'Holographic lobby planet tooltips', issues: [411], status: 'Needs Sign-Off', category: 'Lobby', print: 'orb',
    working: 'Hovering a planet in the galaxy now raises a holographic card with what the world is like.',
    lookFor: ['A card that appears beside the planet without moving anything else on screen.', 'Text that stays readable over the starfield and the Sun.', 'No card left behind when the pointer moves away.'],
    actions: [{ kind: 'galaxy', label: 'Return to Galaxy and hover planets' }],
  },
  {
    id: 'phone-resolution-slider', title: 'Truthful phone resolution slider', issues: [412], status: 'Live in Beta', category: 'Performance', print: 'orb',
    working: 'The resolution slider on a phone now shows the resolution the game is really drawing at.',
    lookFor: ['Open Settings, then Performance: the slider’s number matches the sharpness you see.', 'Moving the slider changes sharpness at once, and it stays where you leave it.'],
    actions: [world('alpine', 412, 'buggy', DAY, 'Playtest, then Settings, Performance')],
  },
  {
    id: 'audio-soundscapes', title: 'Solar Audio Lab & Biome Soundscapes', issues: [505], status: 'Needs Sign-Off', category: 'Audio', print: 'orb',
    working: 'The lobby music defaults to warm Lydian Solar Drift without chanting choir or eerie halo, and every biome now carries four creative variations testable live in the Solar Lab.',
    lookFor: ['Switch between the four Lobby variations and confirm Solar Drift removes the eerie beta hum.', 'Test all ten world biomes across Flight, Laser Battle, Submerged, Lava, and Landmark states.'],
    actions: [study('Audio', { world: 'lobby', variation: '0' }, 'Open Audio Lab')],
  },
  {
    id: 'space-bases-lab', title: 'Space Bases Preview & Vehicle Drive Lab', issues: [665, 552], status: 'Void Study', category: 'Architecture', print: 'orb',
    working: 'Space Bases are turned off in active worlds while they are refined, and all eight designs can now be inspected and driven around inside the Solar Lab.',
    lookFor: ['Orbit all eight Space Base designs across biomes, seeds, LODs, and day or dusk or night lighting.', 'Switch into Drive Vehicle mode to test Buggy, Omega, Cyber, Hovercraft, Jet, and Rey on live base colliders, or launch a private world with Space Bases opted in.'],
    actions: [
      study('Space Bases', { archetype: 'arrival-court', mode: 'preview' }, 'Open Space Bases Lab'),
      world('alpine', 42, 'buggy', { ...DAY, 'world.spaceBases': 1, 'world.arrivalCourt': 1 }, 'Playtest Space Bases in World'),
    ],
  },
]

/** A new private room accepts the card's world settings, even if the public planet is occupied. */
export function playtestURL(target: PlaytestAction, entry: URL): URL {
  const url = copyLabVisitSwitches(entry, new URL('/', entry))
  const overrides = Object.entries(target.settings).map(([id, value]) => `${id}=${value}`)
  url.searchParams.set('world', `${target.planet}.${target.seed}~${overrides.join(',')}`)
  url.searchParams.set('room', parallelRoomName())
  url.searchParams.set('vehicle', target.vehicle)
  url.searchParams.set('autoplay', '1')
  for (const [key, value] of Object.entries(target.switches ?? {})) url.searchParams.set(key, value)
  return url
}

/** The issue's page. */
export const issueURL = (issue: number) => `https://github.com/terran-labs/mira/issues/${issue}`
