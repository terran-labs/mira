import type { RecipeId } from '../../shared/recipes'
import { resolveVanityAlias } from '../../shared/vanityAliases'
import { CYBER_CONFIG } from '../vehicles/cyber/params'

/** One name a link accepts. */
export interface MeetEntry {
  /** The planet it is met on. The lobby offers it, and the animal lives in its public world: that is where a plain link goes. */
  planet: RecipeId
  /** Who lives there, as its planet's card says it before "here" (`LinkStart.says`): "Polar bears live". */
  lives: string
  /** True when the link begins on the seabed, where buoyant saved craft would float away before the visitor drives (#1259). */
  underwater?: boolean
  /** True when the link begins on the open sea: a visit that names no vehicle opens it in one that floats. */
  afloat?: boolean
}
/**
 * Every animal the link accepts: only those that are in this build. The lobby reads this table, so it imports no family.
 *
 * To add one, in the change that brings its family: its line here, and its answer in the family's `whereabouts(animal, t)`
 * (WorldFaunaHandle), which is `planWhereabouts` for one that follows a creature plan. One under `MEET_SMALL` tall is given the
 * lower lens, and says `keep`, since a vehicle may stand nearer to it than to a bear; one that is long for its height says `long`.
 * A family that looks for its place while the world is made ready finishes that when it is asked, since the start is chosen once
 * and the world is made ready round it. meet-any-1065.test.ts then asks every name here of its planet's public world, and fails
 * for one that nobody there answers to, or that is a speck on a phone. A link to an animal of another world names that world
 * itself (`?planet=&seed=&meet=`), and needs the same two things. For a swimmer the vehicle stays on shore.
 *
 * A family that is met as one says how many of it are to be in the picture (`company`), and one that may not have room for a vehicle
 * beside it says who else is met (`instead`). One that never comes near dry ground says how a lens goes with it (`film`), and one that
 * comes up in open water where a hull rests (`about().seat`, and `afloat` here).
 */
export const MEET = {
  yeti: { planet: 'ice', lives: 'A Yeti family lives' },
  'yeti-harp': { planet: 'ice', lives: 'An ice harp sings' },
  'polar-bear': { planet: 'ice', lives: 'Polar bears live' },
  walrus: { planet: 'ice', lives: 'Walruses live' },
  tortoise: { planet: 'volcanic', lives: 'Tortoises live' },
  flamingos: { planet: 'desert', lives: 'Flamingos dance' },
  glasswing: { planet: 'volcanic', lives: 'Glasswings roost' },
  emberling: { planet: 'volcanic', lives: 'Emberlings warm their feathers' },
  chime: { planet: 'volcanic', lives: 'A Chime sings' },
  capybara: { planet: 'swamp', lives: 'Capybaras live' },
  goat: { planet: 'alpine', lives: 'Mountain goats live' },
  'monk-seals': { planet: 'archipelago', lives: 'Monk seals live' },
  manatee: { planet: 'swamp', lives: 'Manatees live' },
  'glow-shrimp': { planet: 'swamp', lives: 'Glow shrimp live' },
  archerfish: { planet: 'swamp', lives: 'Archerfish live' },
  'rust-tumbler': { planet: 'ares', lives: 'Rust tumblers roll' },
  bigfoot: { planet: 'alpine', lives: 'Bigfoot lives' },
  'bigfoot-home': { planet: 'alpine', lives: 'Bigfoot lives' },
  elk: { planet: 'alpine', lives: 'Elk live' },
  'mire-gecko': { planet: 'swamp', lives: 'The geckos play Swamp strut' },
  'black-bear': { planet: 'alpine', lives: 'Black bears live' },
  'golden-trout': { planet: 'alpine', lives: 'Golden trout rise' },
  waft: { planet: 'swamp', lives: 'Two Wafts tend their garden' },
  'desert-lizard': { planet: 'desert', lives: 'Desert lizards play' },
  'lizard-surf': { planet: 'desert', lives: 'Lizards ride fallen leaves' },
  'garden-eel': { planet: 'archipelago', lives: 'Garden eels live', underwater: true },
  octopus: { planet: 'archipelago', lives: 'A day octopus lives', underwater: true },
  pufferfish: { planet: 'archipelago', lives: 'Pufferfish rake sand circles', underwater: true },
  'whale-shark': { planet: 'archipelago', lives: 'Whale sharks cruise the deep water', underwater: true },
  'great-whale': { planet: 'archipelago', lives: 'Great whales watch the stars', afloat: true },
  dolphin: { planet: 'archipelago', lives: 'Spinner dolphins live' },
  turtle: { planet: 'archipelago', lives: 'Green sea turtles live' },
  'golden-eagle': { planet: 'alpine', lives: 'A pair of golden eagles lives' },
  beluga: { planet: 'ice', lives: 'A beluga family lives' },
  booby: { planet: 'archipelago', lives: 'Blue-footed boobies dance' },
  frigatebird: { planet: 'archipelago', lives: 'Frigatebirds ride the wind' },
  manta: { planet: 'archipelago', lives: 'Manta rays live' },
  otter: { planet: 'alpine', lives: 'River otters live' },
} as const satisfies Record<string, MeetEntry>
export type MeetAnimal = keyof typeof MEET
export const MEET_ANIMALS = Object.keys(MEET) as MeetAnimal[]

/** The animal a link names, however it is typed, or undefined when it names none we know. */
export function meetAnimal(raw: string | null | undefined): MeetAnimal | undefined {
  const name = raw?.trim().toLowerCase().replace(/[\s_]+/g, '-') ?? ''
  if (name === 'gecko') return 'mire-gecko'
  return MEET_ANIMALS.find(animal => animal === name)
}

export const CYBER_MEET = { planet: 'ares', vehicle: 'cyber', config: 0 } as const
/** Mars Spaceport direct jump: drops straight into a Cyber Behemoth (`CYBER_CONFIG.knobby` = 1) beside an active launch mount (#2154). */
export const SPACEPORT_MEET = {
  id: 'spaceport',
  planet: 'ares',
  vehicle: 'cyber',
  config: CYBER_CONFIG.knobby,
} as const
export const MEET_LINKS = [CYBER_MEET.vehicle, SPACEPORT_MEET.id, ...MEET_ANIMALS] as const

export interface DirectMeetDestination {
  readonly planet: RecipeId
  readonly vehicle: 'cyber' | 'buggy'
  readonly config: number
  readonly meet?: string
}

/** Only a public Mars invitation (or a direct-entry short jump route like `/spaceport`) skips the lobby.
 * Never replace a room, saved world or other planet. */
export function directMeet(query: URLSearchParams, pathname?: string): DirectMeetDestination | undefined {
  if (['room', 'seed', 'world', 'forge'].some(key => query.has(key))) return undefined
  const planet = query.get('planet')?.trim().toLowerCase()
  const raw = query.get('meet')?.trim().toLowerCase()
  if (raw === SPACEPORT_MEET.id) {
    if (planet && planet !== SPACEPORT_MEET.planet) return undefined
    return { planet: SPACEPORT_MEET.planet, vehicle: SPACEPORT_MEET.vehicle, config: SPACEPORT_MEET.config, meet: SPACEPORT_MEET.id }
  }
  if (planet && planet !== CYBER_MEET.planet) return undefined
  if (raw === CYBER_MEET.vehicle) return CYBER_MEET
  // Mars has no lobby globe. Open a wildlife invitation there in the Buggy.
  const animal = meetAnimal(raw)
  if (animal && MEET[animal].planet === 'ares') return { planet: 'ares', vehicle: 'buggy', config: 0 }
  if (!raw && pathname) {
    const vanity = resolveVanityAlias(pathname)
    if (vanity?.direct && (!planet || planet === vanity.planet)) {
      return {
        planet: vanity.planet,
        vehicle: vanity.vehicle ?? SPACEPORT_MEET.vehicle,
        config: vanity.vehicleConfig ?? SPACEPORT_MEET.config,
        ...(vanity.meet ? { meet: vanity.meet } : {}),
      }
    }
  }
  return undefined
}

/**
 * Expand a direct-entry invitation (such as `/spaceport`) into `query` in memory, returning
 * whether the incoming URL already carried an explicit `?vehicle=` parameter BEFORE expansion.
 */
export function expandDirectMeetQuery(
  query: URLSearchParams,
  direct: DirectMeetDestination | false | undefined,
): boolean {
  const explicitVehicleQuery = query.has('vehicle')
  if (direct) {
    query.set('autoplay', '1')
    if (!explicitVehicleQuery) query.set('vehicle', direct.vehicle)
  }
  return explicitVehicleQuery
}
