import { canonicalSeed } from '../../shared/publicWorldIdentity'

// The full Rift plan is not available when the globe first opens.
export const publicRift = { landing: [-508, -652], town: [-292, -844] } as const

// Metres from materializationPointOf on the full 4 m grid. Fitting the same base on
// the globe's 16 m grid can choose a different coast. The parity test regenerates
// these points from the game terrain so a change of seed or layout cannot go stale.
const arrivals: Record<string, readonly [number, number]> = {
  volcanic: [-594.8988115509562, -496.62462431534874],
  desert: [-71.01710426791158, -797.7556392189651],
  alpine: [465.6526653301447, -429.34498744229836],
  archipelago: [-412, -544],
  ice: [-769.8752561847173, 52.75937633621706],
  obsidian: [-464.5976289222926, -708.9158048821786],
  badlands: [-32.08346659287188, -901.1356782968869],
  moon: [701.834807923198, -590.1786287723174],
  swamp: [-691.6746309149778, 266.95341104742124],
  ares: publicRift.landing,
}

export function planetMapSite(x: number, z: number, size: number): [number, number, number] {
  const lon = x * Math.PI / size, lat = -z * Math.PI / size
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon)]
}

/** Available even before the worker has finished painting the first globe. */
export function primarySite(id: string, seed: number, overrides?: object) {
  if (seed !== canonicalSeed(id) || (overrides && Object.keys(overrides).length) || !Object.hasOwn(arrivals, id)) return
  const [x, z] = arrivals[id]
  return planetMapSite(x, z, 2048)
}
