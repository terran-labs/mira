import type { TerrainData } from '../terrain/generate'
import type { HeightSampler } from '../terrain/sampler'
import type { Point } from './tracks'
import { publicRift } from '../planetMapSite'
import { length2D } from '../terrain/noise'
import { wrapDelta } from '../../../shared/wrap'

// Surveyed centres in world metres. The colony and port builders share these
// anchors. Terrain settings and player builds take precedence over a survey.
const sites: Record<number, readonly [number, number, number, number]> = {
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
  45190: [-436, -856, 24, -876],
  76403: [608, -700, 372, -816],
  102488: [...publicRift.town, -656, 564],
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
  reserved: (x: number, z: number, margin: number) => boolean, coarse = false) {
  const { size } = data
  const distance = (a: Point, b: Point) => length2D(wrapDelta(a.x,b.x,size), wrapDelta(a.z,b.z,size))
  function fits(p: Point, town: boolean) {
    const r = town ? 108 : 76
    let low = Infinity, high = -Infinity
    for (let i = -r; i <= r; i += 8) for (let j = -r; j <= r; j += 8) {
      if (town && i*i+j*j > r*r) continue
      const x = p.x+i, z = p.z+j
      const y = ground.heightAt(x,z)
      low = Math.min(low,y)
      high = Math.max(high,y)
      if (high-low > (town ? 36 : 20) || reserved(x,z,6)) return false
    }
    return true
  }
  const pin = size === 2048 ? sites[data.seed] : undefined
  // A surveyed site still has to fit the generated ground. Keep looking
  // when the landing or either half of the road fails at a good town.
  function* find(town: boolean) {
    const r = town ? 108 : 76, limit = town ? 36 : 20
    const found: Point[] = []
    if (pin) {
      const p = town ? {x:pin[0],z:pin[1]} : {x:pin[2],z:pin[3]}
      if (fits(p,town)) { found.push(p); yield p }
    }
    // Search both ends at the same spacing first. A second landing
    // should not trigger a four metre search for ports across the map.
    for (const step of coarse ? [48] : [48, 16, 4]) {
      if (step < 48) yield undefined
      for (let x = r-size/2; x <= size/2-r; x += step) {
        for (let z = r-size/2; z <= size/2-r; z += step) {
          const p = {x,z}
          if (found.some(q => distance(p,q) < 160)) continue
          const y = ground.heightAt(x,z)
          if (Math.abs(ground.heightAt(x+r,z)-y) > limit || Math.abs(ground.heightAt(x-r,z)-y) > limit ||
              Math.abs(ground.heightAt(x,z+r)-y) > limit || Math.abs(ground.heightAt(x,z-r)-y) > limit) continue
          if (fits(p,town)) { found.push(p); yield p }
        }
      }
    }
  }
  const ports: Point[] = [], nextPort = find(false)
  function portFor(start: Point, town: Point) {
    // A road which doubles back at the landing forces the two routes
    // into the same pass. Prefer a nearby port on the far side of the
    // landing. Retain a surveyed port wherever it still fits.
    let best: Point | undefined, cost = Infinity
    for (let i = 0; ; i++) {
      while (i === ports.length) {
        const p = nextPort.next()
        if (p.done) return best
        if (p.value) ports.push(p.value)
        else if (best) return best
      }
      const p = ports[i], d = distance(start,p)
      const span = distance(town,p)
      if (d < 400 || d > 1200 || span < 360) continue
      if ((pin && p.x === pin[2] && p.z === pin[3]) || d <= 720) return p
      const score = d + (d - span)
      if (score < cost) { cost = score; best = p }
      if (i >= 6) return best
    }
  }
  for (const town of find(true)) if (town) yield { town, portFor }
}
