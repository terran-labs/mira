import type { RecipeId } from '../../../shared/recipes'
import type { ParamValue } from '../../../shared/params'
import { parallelRoomName } from '../../net/parallel'
import type { VehicleKind } from '../../vehicles'
import type { Section } from './routes'
import { copyLabVisitSwitches } from './visitURL'

interface WorldPlaytest {
  kind: 'world'
  planet: RecipeId
  seed: number
  vehicle: VehicleKind
  settings: Record<string, ParamValue>
}

export interface BuildFeature {
  id: string
  title: string
  issue: number
  category: string
  summary: string
  target: { kind: 'lab'; section: Exclude<Section, 'In This Build'>; query: Record<string, string> } | WorldPlaytest
}

export const buildShowcase: readonly BuildFeature[] = [
  {
    id: 'sculptural-volcanoes', title: 'Sculptural volcanoes', issue: 379, category: 'Planets',
    summary: 'Orbit a breached caldera, then carve the spillway and raise its rim.',
    target: { kind: 'lab', section: 'Planets', query: { planet: 'volcanic', volcano: 'breached-caldera' } },
  },
  {
    id: 'hovercraft', title: 'Submersible hovercraft', issue: 373, category: 'Vehicles',
    summary: 'Turn a cuttlefish-shaped hovercraft into a submarine and inspect its moving hull.',
    target: { kind: 'lab', section: 'Vehicles', query: { vehicle: 'hover-sub-morph', scheme: 'sepia' } },
  },
  {
    id: 'elder-groves', title: 'Elder groves', issue: 283, category: 'Vegetation',
    summary: 'Drive through the Mire at dusk to find towering mushroom caps and the smaller clusters beneath them.',
    target: {
      kind: 'world', planet: 'swamp', seed: 283, vehicle: 'buggy',
      settings: { 'world.grottos': 4, 'sun.timeOfDay': 18, 'sun.dayLength': 0 },
    },
  },
  {
    id: 'sea-creatures', title: 'Abyssal manta', issue: 192, category: 'Creatures',
    summary: 'Watch a manta swim and tune the light that runs across its wings.',
    target: { kind: 'lab', section: 'Creatures', query: { item: 'manta' } },
  },
  {
    id: 'orbital-sky', title: 'Orbital sky', issue: 284, category: 'Sky',
    summary: 'Take a jet above a cratered moon and look for its parent planet.',
    target: {
      kind: 'world', planet: 'moon', seed: 284, vehicle: 'jet',
      settings: { 'sky.lobbyCelestial': 1, 'sky.planetaryAtmo': 1, 'sun.timeOfDay': 16, 'sun.dayLength': 0 },
    },
  },
  {
    id: 'hull-wakes', title: 'Hull wakes', issue: 372, category: 'Water',
    summary: 'Follow the widening wake as successive ripples spread behind a moving hull.',
    target: { kind: 'lab', section: 'Effects', query: { item: 'wake' } },
  },
]

/** A new private room accepts the card's world settings, even if the public planet is occupied. */
export function playtestURL(target: WorldPlaytest, entry: URL): URL {
  const url = copyLabVisitSwitches(entry, new URL('/', entry))
  const overrides = Object.entries(target.settings).map(([id, value]) => `${id}=${value}`)
  url.searchParams.set('world', `${target.planet}.${target.seed}~${overrides.join(',')}`)
  url.searchParams.set('room', parallelRoomName())
  url.searchParams.set('vehicle', target.vehicle)
  url.searchParams.set('autoplay', '1')
  return url
}
