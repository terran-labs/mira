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
import { canonicalNameSeed, canonicalSeed } from '../../../shared/publicWorldIdentity'
import { parallelRoomName } from '../../net/parallel'
import type { VehicleKind } from '../../vehicles'
import { DEFAULT_DAYLIGHT } from '../../world/sky/skyMath'
import { freshAlpineWorldCode } from '../../world/planets'
import type { Section } from './routes'
import type { VignetteId } from './vignettes'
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
  /** Open the land a new visitor gets. Without it the link keeps the land its seed had before Alpine was rebuilt. */
  today?: true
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
  /** The scene drawn at the head of the card (vignettes). Cards with one lead the page. */
  vignette?: VignetteId
  working: string
  lookFor: readonly [string, string, ...string[]]
  actions: readonly [BuildAction, ...BuildAction[]]
}

/**
 * An hour with the clock running on from it, for what changes with the light. It is the hour all round the planet:
 * left to itself the sun is elsewhere over each landing pad, and a visit "by day" can open at midnight.
 *
 * Not for a visit that is about the sky itself. One hour all round puts every place at the base latitude, changing its
 * planets, aurora and sky floor. Such a card names the planet's hour that suits its own place (linkStart.ts, planetHourFor).
 */
const from = (hour: number) => ({ 'sun.timeOfDay': hour, 'sun.spatialScale': 0 })
/** The same with the clock standing still. */
const at = (hour: number) => ({ ...from(hour), 'sun.dayLength': 0 })
const duskHour = DEFAULT_DAYLIGHT.sunset - .4
const DAY = at(13), DUSK = at(duskHour), NIGHT = at(23)
const world = (planet: RecipeId, seed: number, vehicle: VehicleKind, settings: Record<string, ParamValue>, label?: string, switches?: Record<string, string>): PlaytestAction =>
  ({ kind: 'playtest', planet, seed, vehicle, settings, label, switches })
const study = (section: InspectAction['section'], query: Record<string, string>, label?: string): InspectAction => ({ kind: 'inspect', section, query, label })

const scene = (item: VignetteId): InspectAction => study('Scenes', { item }, 'Inspect')
/** A world as a new visitor gets it today, in a room apart. Name a seed when the public world is without what the card shows. */
const fresh = (planet: RecipeId, seed: number, vehicle: VehicleKind, settings: Record<string, ParamValue>, switches?: Record<string, string>): PlaytestAction =>
  ({ ...world(planet, seed, vehicle, settings, 'Playtest', switches), today: true })
/** What has just landed is met on the planet's own public world, where every visitor meets it. */
const visit = (planet: RecipeId, vehicle: VehicleKind, settings: Record<string, ParamValue>, switches?: Record<string, string>) =>
  fresh(planet, canonicalSeed(planet), vehicle, { 'world.nameSeed': canonicalNameSeed(planet), ...settings }, switches)

export const buildManifest: readonly BuildFeature[] = [
  // Just landed, each with a picture of itself. Move a card below, or drop it, once it is signed off.
  {
    id: 'yeti-camp', title: 'Christmas at the Yeti camp', issues: [1087, 1012], status: 'Needs Sign-Off', category: 'Creatures', print: 'volcano', vignette: 'yeti-camp',
    working: 'Ten Yetis and a baby keep a camp on Glacial, with a fire, a shelter and a sled. From about an hour before sunset they sit round the fire, talk with their hands and sing.',
    lookFor: ['Park a few metres off and see whether one of them waves.', 'Stay past sunset for the call and answer of the evening song.'],
    actions: [scene('yeti-camp'), visit('ice', 'buggy', from(duskHour), { meet: 'yeti' })],
  },
  {
    id: 'waft', title: 'The Waft, gardeners of the Mire', issues: [1098], status: 'Needs Sign-Off', category: 'Creatures', print: 'manta', vignette: 'waft',
    working: 'Two of the Waft tend a curved bed of mushrooms in the Mire, brushing the caps by the light they carry. One drifts over to greet you when you park, then goes back to work.',
    lookFor: ['Watch the hands follow the curve of the cap.', 'Park close by and wait for one to look up and come over.'],
    actions: [scene('waft'), visit('swamp', 'buggy', DUSK, { meet: 'waft' })],
  },
  {
    id: 'glacial-sea', title: 'Glacial’s living sea', issues: [1026, 1019, 863], status: 'Needs Sign-Off', category: 'Creatures', print: 'wake', vignette: 'glacial-sea',
    working: 'The frozen sea has cracked open, with real water in the gaps. Narwhals come to the edge to breathe, penguins queue to go second, and seals and Arctic foxes keep to the ice.',
    lookFor: ['Drive along a lead and look for a tusk beside the edge. The narwhals gather about 800 m from the arrival pad.', 'Fall in, then drive out again under your own power.'],
    actions: [scene('glacial-sea'), visit('ice', 'buggy', DAY)],
  },
  {
    id: 'tropic-reef', title: 'Tropic reef neighbours', issues: [1065, 863], status: 'Needs Sign-Off', category: 'Creatures', print: 'manta', vignette: 'tropic-reef',
    working: 'An octopus keeps house among the corals, garden eels stand in the current, and a white-spotted pufferfish draws its circle in the sand.',
    lookFor: ['Glide over the eels and watch the dip follow you across the colony.', 'Crowd the octopus and it walks home, without hurrying.'],
    // The public Tropic has no pufferfish. On this seed all three live within 160 m of the pad.
    actions: [scene('tropic-reef'), fresh('archipelago', 4, 'hovercraft', DAY)],
  },
  {
    id: 'sky-floor', title: 'The sky floor', issues: [1089], status: 'Needs Sign-Off', category: 'Water', print: 'orb', vignette: 'sky-floor',
    working: 'Far out on Tropic’s sea bed, somebody has laid out the sky in stones. The stones move to keep up with it, and glow softly after dark.',
    lookFor: ['Dive to the floor, about a kilometre from the arrival pad, and match a stone to the planet overhead.', 'Stay down past sunset: the light is small points on the stone, never the whole stone.'],
    // Three in the afternoon by the sun over the floor, with the clock running.
    actions: [scene('sky-floor'), visit('archipelago', 'hovercraft', { 'sun.timeOfDay': 19.79 })],
  },
  {
    id: 'capybaras', title: 'Capybaras and their heron', issues: [863, 1065], status: 'Needs Sign-Off', category: 'Creatures', print: 'manta', vignette: 'capybaras',
    working: 'A capybara family grazes, naps on the bank and swims in the Mire. A great blue heron rides along on one of them, and holds out its wings to keep its balance.',
    lookFor: ['Stay for two minutes to see the whole round, from grass to nap to swim.', 'Watch the heron land and shift its feet as its ride wades in.'],
    actions: [scene('capybaras'), visit('swamp', 'buggy', at(10), { meet: 'capybara' })],
  },
  {
    id: 'polar-bears', title: 'Polar bears on Glacial', issues: [1012], status: 'Needs Sign-Off', category: 'Creatures', print: 'volcano', vignette: 'polar-bears',
    working: 'A mother leads two cubs along the frozen shore, and a third bear keeps to itself further on. They walk, fish, roll in the snow and slide where the ice lets them.',
    lookFor: ['Park close by and see the mother look from the straggler to you.', 'Follow them out onto the ice and wait for the slide.'],
    actions: [scene('polar-bears'), visit('ice', 'buggy', at(10), { meet: 'polar-bear' })],
  },
  {
    id: 'basalt-tortoises', title: 'Basalt tortoises and cinder moths', issues: [863, 1117], status: 'Needs Sign-Off', category: 'Creatures', print: 'volcano', vignette: 'basalt-tortoises',
    working: 'Three tortoises with shells of cooled lava walk a warm bank on the Fire world. Glowing moths ride on their backs by day and circle over the bank at night.',
    lookFor: ['Let one stretch its neck to look at you as you pass.', 'Stay until dusk, when the moths lift off before the tortoises settle.'],
    actions: [scene('basalt-tortoises'), visit('volcanic', 'buggy', from(15), { meet: 'tortoise' })],
  },
  {
    id: 'desert-fox', title: 'Fennec fox and jerboa', issues: [863], status: 'Needs Sign-Off', category: 'Creatures', print: 'grove', vignette: 'desert-fox',
    working: 'After dark a fennec fox trots, digs and listens on the Desert’s open sand, while a jerboa bounds back and forth nearby. By day the fox sleeps in a curl.',
    lookFor: ['Stop the engine nearby and watch each ear turn on its own.', 'Stay past sunrise, when it curls up, and see whether a quiet visitor wakes it for a stretch.'],
    actions: [scene('desert-fox'), visit('desert', 'buggy', from(22))],
  },
  {
    id: 'redwoods', title: 'Alpine redwoods and weathered granite', issues: [1044, 1033], status: 'Needs Sign-Off', category: 'Vegetation', print: 'grove', vignette: 'redwoods',
    working: 'Alpine has redwood groves with trunks wider than your buggy, fallen giants and ferns to the knee. The rock around them has weathered from cut gems into granite.',
    lookFor: ['Stop at the foot of a giant and look up. A grove stands within 100 m of the arrival pad.', 'Check that outcrops read as rock with a clear foot where they meet the grass.'],
    // On the public Alpine the nearest giant is about 600 m off. On this seed a grove stands within 100 m of the pad.
    actions: [scene('redwoods'), fresh('alpine', 12, 'buggy', DAY)],
  },
  {
    id: 'moon-marker', title: 'The Moon’s one marker', issues: [1100], status: 'Needs Sign-Off', category: 'Structures', print: 'orb', vignette: 'moon-marker',
    working: 'The Moon gained a single plain stone, with a sign cut into the side that looks to Alpine. Alpine holds still in the sky there, and nobody here is going to explain it.',
    lookFor: ['Find it, about 600 m from the arrival pad, and see how the low Sun fills the cut on its carved side.', 'Turn round from the sign: Alpine hangs where the stone is looking. The picture shows the two together.', 'Check that nobody has left anything else beside it.'],
    // A quarter past seven by the sun at the stone, which lights the cut side. On the public Moon it is night at the pad then;
    // on this one it is one in the afternoon.
    actions: [scene('moon-marker'), fresh('moon', 45, 'buggy', { 'sun.timeOfDay': 10.44, 'sun.dayLength': 0 })],
  },
  {
    id: 'merged-worlds', title: 'Obsidian country, inside the Fire world', issues: [1093, 690, 746], status: 'Needs Sign-Off', category: 'Planets', print: 'volcano', vignette: 'merged-worlds',
    working: 'Obsidian is now a region of the Fire world and the Badlands belong to Mars, in the game and in everything it says about them. Worlds you had already saved keep the look they had.',
    lookFor: ['Search the lobby and the planet cards for a stray mention of either as a world of its own.', 'Drive from the red ground into the black glass and look for a seam.'],
    actions: [scene('merged-worlds'), visit('volcanic', 'buggy', DAY)],
  },
  {
    id: 'dusk-light', title: 'Dusk and twilight light', issues: [1156, 1035], status: 'Needs Sign-Off', category: 'Lighting', print: 'grove', vignette: 'dusk',
    working: 'At dusk the broadleaf trees no longer glow while the pines go black and the ground stays bright. Every surface now dims with the same sinking sun.',
    lookFor: ['Park between pines and broadleaf trees at sunset and compare the two.', 'Stay while the sun goes down and check that ground, rock and trees darken together.'],
    actions: [scene('dusk'), visit('alpine', 'buggy', from(DEFAULT_DAYLIGHT.sunset - 1))],
  },
  {
    id: 'voice', title: 'Voice that answers', issues: [977, 980, 981], status: 'Needs Sign-Off', category: 'Sound', print: 'wake', vignette: 'voices',
    working: 'If a room never answers when you turn voice on, the game now notices, tries again and says so. You hear other drivers from where they are, and the rings in the picture are only there to show it.',
    lookFor: ['Turn voice on with a friend, then drive a circle round them and listen.', 'Drop your connection and check that the Voice tab stops saying On.'],
    actions: [scene('voices'), visit('archipelago', 'buggy', DAY)],
  },

  // Still in review.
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
      study('Atmosphere', { planet: 'alpine', camera: 'flight' }, 'Open the atmosphere workbench'),
      world('alpine', 384, 'jet', DAY, 'Fly Alpine by day'),
      world('archipelago', 385, 'jet', DUSK, 'Fly Tropic at sunset'),
      // Eleven at night by the sun at the landing pad.
      world('alpine', 410, 'jet', { 'sun.timeOfDay': 16.55, 'sun.dayLength': 0 }, 'Fly Alpine at night'),
    ],
  },
  {
    id: 'buggy-headlights', title: 'Buggy Nacelle headlights', issues: [407], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'The revised Nacelle fits both lenses into wider housings that blend into the fenders. It opens with both lamps in view and switched off.',
    lookFor: ['Check that both lenses read clearly with the lamps off.', 'Orbit the nose and judge how smoothly each housing meets the fender.'],
    actions: [study('Vehicles', { vehicle: 'buggy-headlights', design: 'nacelle-2', view: 'pair', lights: '0' }, 'Review revised Nacelle')],
  },
  {
    id: 'hover-sub', title: 'Hover-Sub Venturi mechanisms', issues: [373], status: 'Needs Sign-Off', category: 'Vehicles', print: 'hull',
    working: 'Three Venturi studies build on Venturi 6, keeping the approved front fins and the original twin nacelles. Wrap has a continuous outer-fender inlay and a wider forward flare, Intake uses segmented inlays and a short extra stroke of the nacelle shrouds, and Trim has two inlays per fender with downturned tips that adjust on pins with the helm.',
    lookFor: ['Compare Wrap, Intake and Trim with Venturi 6 at full dive.', 'Run the morph and watch the two rear fender stages, the fixed striped stern point as the planes pivot, and the longer stabilizer sliding up from its root.'],
    actions: [
      study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'venturi-wrap', morph: '100', env: 'underwater' }, 'Venturi Wrap'),
      study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'venturi-intake', morph: '100', env: 'underwater' }, 'Venturi Intake'),
      study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'venturi-trim', morph: '100', env: 'underwater' }, 'Venturi Trim'),
      study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'lantern-venturi', morph: '100', env: 'underwater' }, 'Venturi 6 for reference'),
      study('Vehicles', { vehicle: 'hover-sub-morph', scheme: 'lantern', morph: '100', env: 'underwater' }, 'Earlier Lantern for reference'),
    ],
  },
  {
    id: 'jet-headlights', title: 'Jet inner-wing ribbon headlights', issues: [380], status: 'In Progress', category: 'Vehicles', print: 'hull',
    working: 'This study shows the chosen single swept ribbon on the inner leading edge. The paired projectors and the original wing-root bays stay here for reference.',
    lookFor: ['Check where the ribbon glass ends and the solid torpedo pod begins.', 'Orbit the nose and judge how the ribbon follows the leading edge.'],
    actions: [
      study('Vehicles', { vehicle: 'jet-headlights', design: 'wing-root-ribbon', angle: 'front' }, 'Inspect inner-wing ribbon'),
      study('Vehicles', { vehicle: 'jet-headlights', design: 'wing-root-paired', angle: 'front' }, 'Paired projectors for reference'),
      study('Vehicles', { vehicle: 'jet-headlights', scheme: 'wing-root', angle: 'front' }, 'Original wing-root bays for reference'),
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
    working: 'Review tire clearance on Rocketman, Behemoth and Leviathan, then check the Leviathan solar sequence. Driving Cyber still uses the normal admin picker.',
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
    actions: [
      world('archipelago', 7, 'omega', DAY, 'Drive the Tropic coast'),
      study('Vegetation', { item: 'groundcover', biome: 'archipelago' }, 'Meadow grass specimen'),
      study('Vegetation', { item: 'wildflowers', biome: 'archipelago' }, 'Daisy tuft specimen'),
    ],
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
    id: 'ufo-studies', title: 'UFO Studies: three opalescent shapes', issues: [630], status: 'Needs Sign-Off', category: 'Exploration', print: 'orb',
    working: 'Only the Triangle, the Pyramid and the Boomerang remain, in three friendly opalescent whites: pearl shell, opal facets and satin sweep. Each study card has See on a world, which flies the chosen shape and finish past you once near your arrival.',
    lookFor: ['Compare the three finishes under the same lights, and the three silhouettes in white.', 'Choose a finish, press See on a world, and watch it approach, pause and glide away.'],
    actions: [study('UFO Studies', {}, 'Open the three studies')],
  },
  {
    id: 'space-bases-lab', title: 'Space Bases design and driving', issues: [542, 665, 552], status: 'Needs Sign-Off', category: 'Architecture', print: 'orb',
    working: 'Explore all eight expanded bases on terrain from their home biomes. Orbit the district or drive its roads in the Solar Lab.',
    lookFor: ['Compare the layout, approaches and landmarks from Orbit Preview and Core Detail.', 'Drive the ramps and overpasses. Choose Omega or Cyber to try the six-wheel Leviathan.'],
    actions: [
      study('Space Bases', { archetype: 'arrival-court', mode: 'preview' }, 'Open Space Bases Lab'),
      study('Space Bases', { archetype: 'arrival-court', mode: 'drive' }, 'Drive the Arrival Court'),
    ],
  },
  {
    id: 'glacial-rock-ice', title: 'Glacial lunar rock and opal ice', issues: [756], status: 'In Progress', category: 'Planets', print: 'volcano',
    working: 'Glacial pairs weathered lunar regolith with pearly, fissured opal ice. This seed is the one its terrain was checked on.',
    lookFor: ['Drive from rock onto ice and look for a clear boundary between the two.', 'Check that the ice reads as smooth opal with worn natural detail, not a repeating pattern.'],
    actions: [world('ice', 526290, 'buggy', DAY, 'Drive Glacial, seed 526290')],
  },
  {
    id: 'tropic-starship', title: 'Rebuilt Tropic starship', issues: [751], status: 'Needs Sign-Off', category: 'Water', print: 'wake',
    working: 'The Lost Fleet starship has a rebuilt hull with torn seams and wings that meet it cleanly. On this Tropic seed it lies about a kilometre from the arrival pad and 60 m down.',
    lookFor: ['Dive toward it and watch the hull emerge from the water without a visible jump as it nears.', 'Circle it and check where the wings meet the hull and along the torn seams.'],
    actions: [world('archipelago', 8526, 'hovercraft', DAY, 'Dive to the starship')],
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
  const code = `${target.planet}.${target.seed}~${overrides.join(',')}`
  url.searchParams.set('world', target.today ? freshAlpineWorldCode(code) : code)
  url.searchParams.set('room', parallelRoomName())
  url.searchParams.set('vehicle', target.vehicle)
  url.searchParams.set('autoplay', '1')
  for (const [key, value] of Object.entries(target.switches ?? {})) url.searchParams.set(key, value)
  // A visit that starts beside an animal takes its hour from here, and picks one of its own without it.
  if (target.switches?.meet) url.searchParams.set('time', String(target.settings['sun.timeOfDay']))
  return url
}

/** The issue's page. */
export const issueURL = (issue: number) => `https://github.com/terran-labs/mira/issues/${issue}`
