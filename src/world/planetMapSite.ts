import { canonicalSeed } from '../../shared/publicWorldIdentity'

// Metres from materializationPointOf on the full 4 m grid. Fitting the same base on
// the globe's 16 m grid can choose a different coast. The parity test regenerates
// these points from the game terrain so a change of seed or layout cannot go stale.
const arrivals: Record<string, readonly [number, number]> = {
  volcanic: [-449.406244888178, -611.958397446868],
  desert: [-71.01710426791158, -797.7556392189651],
  alpine: [465.6526653301447, -429.34498744229836],
  archipelago: [-338.5333868156463, -635.5671182477421],
  ice: [-769.8752561847173, 52.75937633621706],
  obsidian: [-502.5937551118221, -436.04160255313195],
  badlands: [-32.08346659287188, -901.1356782968869],
  moon: [778.8643217031131, -511.91653340712816],
  swamp: [-556.3109446600473, 309.8272736806663],
  ares: [-339.7995345551548, -887.4859416662158],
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
