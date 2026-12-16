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
 * `status` tells the owner whether the current build needs sign-off, work is in
 * progress, a study has a requested revision, or its review is deferred.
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

export type BuildStatus = 'Needs Sign-Off' | 'In Progress' | 'Revision Requested' | 'Deferred'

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
  /** Original card IDs keep their own notes and deep links when combined. */
  previousCards?: readonly { id: string; title: string }[]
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
    id: 'atmosphere', title: 'Clouds, light and night skies', issues: [709, 438, 737, 742, 384, 385, 386, 358, 357, 360, 410], status: 'In Progress', category: 'Sky', print: 'orb',
    previousCards: [
      { id: 'volumetric-clouds', title: 'Volumetric clouds and cloud shadows' },
      { id: 'orbital-light', title: 'Orbital terminator, light shafts and sun rays' },
      { id: 'night-aurora-clouds', title: 'Night aurora clouds' },
    ],
    working: 'Clouds shade land and water, and the sky shows a curved twilight line, shafts of sunlight and aurora light at night. We’re softening cloud edges without bringing back shimmer and refining how clouds obscure glass and distant planets.',
    lookFor: ['By day, turn the camera and watch for soft, steady clouds and shadows that follow them.', 'At sunset, look for light shafts and a soft halo where clouds cross the sun.', 'At night, check the aurora tint on clouds at Ultra.'],
    actions: [
      world('alpine', 384, 'jet', DAY, 'Fly Alpine by day'),
      world('archipelago', 385, 'jet', DUSK, 'Fly Tropic at sunset'),
      world('alpine', 410, 'jet', NIGHT, 'Fly Alpine at night'),
    ],
  },
  {
    id: 'buggy-headlights', title: 'Buggy Nacelle headlights', issues: [407], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'The revised Nacelle fits both lenses into wider housings that blend into the fenders. It opens with both lamps in view and switched off.',
    lookFor: ['Check that both lenses read clearly with the lamps off.', 'Orbit the nose and judge how smoothly each housing meets the fender.'],
    actions: [study('Vehicles', { vehicle: 'buggy-headlights', design: 'nacelle-2', view: 'pair', lights: '0' }, 'Review revised Nacelle')],
  },
  {
    id: 'hover-sub', title: 'Hover-Sub Lantern variants', issues: [373], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'Shroud, Venturi and Keel are available beside 04 Lantern. The new variants use smaller fore fins, a single extending propeller and swept twin tail tips.',
    lookFor: ['Compare the three variants with 04 Lantern at full dive.', 'Run the morph and watch the fins, propeller reach and tail tips.'],
    actions: [study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'lantern-shroud', morph: '100', env: 'underwater' }, 'Compare Lantern variants')],
  },
  {
    id: 'jet-headlights', title: 'Jet leading-edge headlights', issues: [380], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'Choose between one swept ribbon and two projector windows per wing. Both designs keep the glass on the primary inner leading edge and leave the outer torpedo pods solid.',
    lookFor: ['Check where the glass ends and the solid pod begins.', 'Compare the continuous ribbon with the painted rib between the paired windows.'],
    actions: [
      study('Vehicles', { vehicle: 'jet-headlights', design: 'wing-root-ribbon', angle: 'front' }, 'Inspect inner-wing ribbon'),
      study('Vehicles', { vehicle: 'jet-headlights', design: 'wing-root-paired', angle: 'front' }, 'Inspect paired projectors'),
      study('Vehicles', { vehicle: 'jet-headlights', scheme: 'wing-root', angle: 'front' }, 'Compare original wing-root bays'),
    ],
  },
  {
    id: 'omega-review', title: 'Omega sculpt, roof and tires', issues: [451], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'The Class A rebuild and fleet tire standard are already in the beta. Review the current sculpt, roof and cabin seal, and tire contact on Standard, Behemoth and Leviathan.',
    lookFor: ['Check the roof panels, cabin seal and body silhouette from all sides.', 'Switch configurations and look at how each tire meets the ground.'],
    actions: [study('Vehicles', { vehicle: 'game-omega', design: 'game' }, 'Inspect Omega configurations')],
  },
  {
    id: 'cyber-review', title: 'Cyber clearance and solar canopy', issues: [450], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'Review tire clearance on Standard, Behemoth and Leviathan, then check the Leviathan solar sequence. Driving Cyber still uses the normal admin picker.',
    lookFor: ['Compare tire clearance at full steering lock across all three configurations.', 'On the Leviathan, watch the lift, unfold and stow sequence on level ground.'],
    actions: [study('Vehicles', { vehicle: 'game-cyber', design: 'cfg-3' }, 'Inspect Cyber Leviathan')],
  },
  {
    id: 'cave-exploration', title: 'Cave entrances and chase camera', issues: [705, 720, 713], status: 'Needs Sign-Off', category: 'Exploration', print: 'volcano',
    working: 'The beta has drivable cave approaches, hillside tunnels and volcanic branches. Check the entry from open terrain and follow the chase camera through turns underground.',
    lookFor: ['Drive to the mouth without jumping or climbing a sheer ramp.', 'Turn near a wall or at a junction and watch for any view through the rock.'],
    actions: [
      world('alpine', 7, 'buggy', DAY, 'Drive Alpine tunnels'),
      world('volcanic', 3, 'buggy', DAY, 'Drive Fire chambers'),
    ],
  },
  {
    id: 'coastal-drive', title: 'Coastal drive, groundcover and crabs', issues: [708, 711, 707], status: 'Needs Sign-Off', category: 'Exploration', print: 'grove',
    working: 'Take the Omega across Tropic grass and down to the beach to review groundcover and the rebuilt crabs. The daytime crab catchlight is still a proposal.',
    lookFor: ['Drive through grass and flowers and watch them flatten under the wheels.', 'On desktop, press Z to toggle the Zorb and X to pause and resume.', 'At the beach, watch the crabs scuttle, dance and burrow.'],
    actions: [world('archipelago', 7, 'omega', DAY, 'Drive the Tropic coast')],
  },
  {
    id: 'terrain-lod', title: 'Adaptive terrain detail', issues: [400], status: 'Needs Sign-Off', category: 'Performance', print: 'volcano',
    working: 'Adaptive terrain detail is already on by default. Fly low over Alpine and judge the tradeoff between a crisp ridge and steady motion.',
    lookFor: ['Watch distant ridges hold their shape as you approach.', 'Fly the same stretch with Auto-optimize terrain detail on and off and look for visible steps or stutter.'],
    actions: [world('alpine', 4, 'jet', DAY, 'Fly the Alpine ridgelines')],
  },
  {
    id: 'mire-glow', title: 'Night glow beneath the Mire', issues: [402], status: 'Needs Sign-Off', category: 'Water', print: 'grove',
    working: 'The Mire’s nighttime underwater glow is already enabled at Medium quality and above. Take a deep dive and see how much of the terrain stays readable in the dark.',
    lookFor: ['Look for a soft green glow, drifting plankton and a faint sheen under the surface.', 'At depth, check how clearly the seabed and reefs separate from the dark water.'],
    actions: [world('swamp', 402, 'hovercraft', NIGHT, 'Dive the Mire at night')],
  },
  {
    id: 'lava-banks', title: 'Lava bank treatments', issues: [401], status: 'Needs Sign-Off', category: 'Lava', print: 'volcano',
    working: 'The current default is Pahoehoe Crust. Compare it with Obsidian Scorch and Smoldering Caldera using the Lava banks control in the inspector.',
    lookFor: ['Look for a believable edge where hot flow meets crust.', 'Compare bank glow, scorch and cooled texture at dusk.'],
    actions: [world('volcanic', 4, 'buggy', DUSK, 'Compare Fire’s lava banks at dusk')],
  },
  {
    id: 'audio-soundscapes', title: 'Solar Audio and biome soundscapes', issues: [505], status: 'Needs Sign-Off', category: 'Audio', print: 'orb',
    working: 'Compare the current lobby and biome arrangements in Solar Audio. The mix choices are still open.',
    lookFor: ['Compare the four lobby variations and listen for an intrusive hum.', 'Switch a biome between flight, submerged and landmark states to hear how its mix responds.'],
    actions: [study('Audio', { world: 'lobby', variation: '0' }, 'Open Solar Audio')],
  },
  {
    id: 'ufo-studies', title: 'UFO Studies observatory', issues: [630], status: 'Needs Sign-Off', category: 'Exploration', print: 'orb',
    working: 'Review the redesigned private observatory, which opens on the Lantern with mist pouring over its hull. The fleet includes new capsule, cigar, triangle and pyramid designs.',
    lookFor: ['Use Close and Underside to judge how the hulls read from different angles.', 'Watch the Lantern mist where it spills past the hull.'],
    actions: [study('UFO Studies', { 'u.mist': 'lantern' }, 'Open the observatory')],
  },
  {
    id: 'space-bases-lab', title: 'Space Bases design and driving', issues: [665, 552], status: 'Needs Sign-Off', category: 'Architecture', print: 'orb',
    working: 'Eight designs are available in the Forge, and a private playtest can opt into the Arrival Court. The designs still need review.',
    lookFor: ['Orbit the designs and judge the entrances, silhouette and scale.', 'Drive around the Arrival Court and check vehicle access to the approaches.'],
    actions: [
      study('Space Bases', { archetype: 'arrival-court', mode: 'preview' }, 'Open Space Bases Lab'),
      world('alpine', 42, 'buggy', { ...DAY, 'world.spaceBases': 1, 'world.arrivalCourt': 1 }, 'Drive the Arrival Court'),
    ],
  },
  {
    id: 'volcano-archetypes', title: 'Volcanoes and planet archetypes', issues: [379], status: 'Deferred', category: 'Planets', print: 'volcano',
    working: 'Terrain shape review is deferred. The five volcano studies remain available at a common seed, camera and hour.',
    lookFor: ['Compare the silhouettes and caldera walls.', 'Toggle roads to see the terrain relief and how the route follows it.'],
    actions: [study('Planets', { planet: 'volcanic', volcano: 'breached-caldera' }, 'Open terrain studies')],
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
