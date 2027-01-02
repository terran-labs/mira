import type { TerrainData } from '../terrain/generate'
import type { HeightSampler } from '../terrain/sampler'
import type { Point } from './tracks'
import { length2D } from '../terrain/noise'
import { wrapDelta } from '../../../shared/wrap'

// Surveyed centres in world metres. The colony and port builders share these
// anchors. Terrain settings and player builds take precedence over a survey.
// A surveyed approach saves repeating the fine search on a difficult
// pass. It still has to pass the same view, seating and road checks.
type Survey = readonly [number, number, number, number] | readonly [number, number, number, number, number, number]
const sites: Record<number, Survey> = {
  1: [-916, 572, 852, 168],
  2: [-700, -568, -888, 324],
  3: [800, 764, 912, -888],
  4: [560, -916, 804, 504],
  5: [-808, 368, -84, -912],
  6: [596, -672, 844, 380],
  7: [-880, 620, -936, 204],
  8: [812, -292, 108, 708],
  9: [-892, -52, -456, 756],
  10: [-664, 908, 240, 936],
  11: [-724, 836, -948, -504],
  12: [-64, 896, -888, -216],
  13: [752, -736, -432, -756],
  14: [-844, 500, 852, 240],
  15: [224, -916, 240, 888],
  16: [-312, -888, -528, 860],
  17: [776, -712, -564, -636],
  18: [884, -244, 936, 852],
  19: [776, -196, -948, 828],
  20: [860, 908, 420, 936],
  21: [752, -532, 48, -948],
  22: [584, -712, -900, 288],
  23: [-232, -916, -432, 780],
  24: [-556, -916, -948, -384],
  25: [-52, 908, 192, 840],
  28: [-304, 908, -60, 912],
  34: [-668, -572, -780, 708],
  42: [440, -772, -720, 900],
  47: [916, 772, 180, 884],
  1153: [-880, 236, -624, -732, -572, 160],
  45190: [-436, -856, 24, -876],
  76403: [608, -700, 372, -816],
  238933: [916, -724, 900, -324],
  269215: [-412, -916, -900, -528],
  373048: [824, -304, 408, 552],
  526290: [-820, 632, 312, 924],
  558900: [-844, 284, 936, -780],
  690291: [-712, 848, 84, 936],
  813701: [-916, -640, -372, 144],
  856324: [368, -916, -792, 648],
  893151: [584, -832, 456, 936],
  944053: [-196, -904, 924, 96],
  997403: [728, -544, 612, 936],
}

export function* destinations(data: TerrainData, ground: HeightSampler,
  reserved: (x: number, z: number, margin: number) => boolean, step: number, clearance?:Uint8Array) {
  const { size } = data
  const distance = (a: Point, b: Point) => length2D(wrapDelta(a.x,b.x,size), wrapDelta(a.z,b.z,size))
  // Adjacent footprints overlap. Cache the six metre clearance once
  // per lattice point, independently of the terrain grid resolution.
  const row = Math.floor(size / 4) + 1
  const flags = clearance ?? new Uint8Array(row * row)
  // All footprint probes land on exact vertices of the four metre
  // grid, including the duplicate row on its seam. Use the triangle
  // sampler as usual on maps with a different resolution.
  const height = data.cell === 4 && size === 2048 && step%4 === 0
    ? (x:number,z:number) => data.heights[(x+size/2)/4 + (z+size/2)/4 * data.resolution]
    : (x:number,z:number) => ground.heightAt(x,z)
  function taken(x: number, z: number) {
    const i = (x+size/2)/4 + (z+size/2)/4 * row
    if (i !== Math.floor(i)) return reserved(x,z,6)
    if (!flags[i]) flags[i] = reserved(x,z,6) ? 1 : 2
    return flags[i] === 1
  }
  function fits(p: Point, town: boolean) {
    const r = town ? 108 : 76
    // Four corners of the port, also inside the town's circular survey.
    // All are on the same eight metre lattice as the full footprint.
    const a=height(p.x-76,p.z-76), b=height(p.x+76,p.z-76)
    const c=height(p.x-76,p.z+76), d=height(p.x+76,p.z+76)
    let low=Math.min(a,b,c,d), high=Math.max(a,b,c,d)
    if (high-low > (town ? 36 : 20)) return false
    for (let i = -r; i <= r; i += 8) for (let j = -r; j <= r; j += 8) {
      if (town && i*i+j*j > r*r) continue
      const x = p.x+i, z = p.z+j
      const y = height(x,z)
      low = Math.min(low,y)
      high = Math.max(high,y)
      if (high-low > (town ? 36 : 20) || taken(x,z)) return false
    }
    return true
  }
  const pin = size === 2048 && step === 24 ? sites[data.seed] : undefined
  if (pin) {
    const town = { x: pin[0], z: pin[1] }, port = { x: pin[2], z: pin[3] }
    if (distance(town,port) >= 360 && fits(town,true) && fits(port,false)) {
      if (pin.length === 6) {
        yield { town, ports: [port], surveyed: true, approach: { x: pin[4], z: pin[5] } }
      } else {
        yield { town, ports: [port], surveyed: true }
      }
    }
  }

  function* find(town: boolean) {
    const r = town ? 108 : 76, limit = town ? 36 : 20
    const found: Point[] = []
    for (let x = r-size/2; x <= size/2-r; x += step) {
      for (let z = r-size/2; z <= size/2-r; z += step) {
        const p = {x,z}
        const y = height(x,z)
        if (Math.abs(height(x+r,z)-y) > limit || Math.abs(height(x-r,z)-y) > limit ||
            Math.abs(height(x,z+r)-y) > limit || Math.abs(height(x,z-r)-y) > limit) continue
        if (found.some(q => distance(p,q) < 160) || !fits(p,town)) continue
        found.push(p)
        yield p
      }
    }
  }

  // Survey both ends at the same spacing. A distant port can require
  // crossing several ridges, so try towns with short connections first.
  const ports = [...find(false)]
  if (!ports.length) return
  const pairs = []
  for (const town of find(true)) {
    const choices = ports.filter(p => distance(town,p) >= 360 && distance(town,p) <= 1520)
    if (!choices.length) continue
    // A wider grid selects a different centre even on the same shelf.
    // Try one independent approach before the expensive fine search.
    if (step===48) {
      yield { town, ports: choices, surveyed: true }
      return
    }
    pairs.push({ town, ports: choices, surveyed: false, span: Math.min(...choices.map(p => distance(town,p))) })
  }
  pairs.sort((a,b) => a.span-b.span)
  yield* pairs
}
