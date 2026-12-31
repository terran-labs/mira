import type { TerrainData } from '../terrain/generate'
import type { HeightSampler } from '../terrain/sampler'
import type { Point } from './tracks'
import { wrapDistance } from '../../../shared/wrap'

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
  42: [440, -772, -720, 900],
  45190: [-436, -856, 24, -876],
  76403: [608, -700, 372, -816],
  102488: [-588, -736, -656, 564],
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

function inRange(start: Point, site: Point, size: number) {
  const d = wrapDistance(start.x, start.z, site.x, site.z, size)
  return d >= 400 && d <= 1200
}

// A move for the view alone should not put the surveyed colony out of range.
export function keepsSurvey(data: TerrainData, start: Point) {
  const pin = sites[data.seed]
  return !pin || data.size !== 2048 || (inRange(start, { x: pin[0], z: pin[1] }, data.size)
    && inRange(start, { x: pin[2], z: pin[3] }, data.size))
}

export function destinations(data: TerrainData, ground: HeightSampler, start: Point,
  reserved: (x: number, z: number, margin: number) => boolean) {
  const { size } = data
  const distance = (a: Point, b: Point) => wrapDistance(a.x, a.z, b.x, b.z, size)
  function fits(p: Point, town: boolean) {
    if (!inRange(start, p, size)) return false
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
  const pin = sites[data.seed]
  if (pin && size === 2048) {
    const town = {x:pin[0],z:pin[1]}, port = {x:pin[2],z:pin[3]}
    if (fits(town, true) && fits(port, false)) return {town,port}
  }
  // Unsurveyed worlds get the same space and relief limits. Reject the
  // common steep and flooded cases with five probes before the full scan.
  function find(town?: Point) {
    const r = town ? 76 : 108
    for (const step of [48, 16, 4]) {
      for (let x = r-size/2; x <= size/2-r; x += step) {
        for (let z = r-size/2; z <= size/2-r; z += step) {
          const p = {x,z}
          if (town && distance(p,town) < 268) continue
          const y = ground.heightAt(x,z), limit = town ? 20 : 36
          if (Math.abs(ground.heightAt(x+r,z)-y) > limit || Math.abs(ground.heightAt(x-r,z)-y) > limit ||
              Math.abs(ground.heightAt(x,z+r)-y) > limit || Math.abs(ground.heightAt(x,z-r)-y) > limit) continue
          if (fits(p,!town)) return p
        }
      }
    }
  }
  const town = find(), port = town && find(town)
  if (town && port) return {town,port}
}
