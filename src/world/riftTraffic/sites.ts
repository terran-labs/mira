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
  34: [-668, -572, -780, 708],
  42: [440, -772, -720, 900],
  47: [916, 772, 180, 884],
  45190: [-436, -856, 24, -876],
  76403: [608, -700, 372, -816],
  102488: [-588, -736, -656, 564],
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

export function* destinations(data: TerrainData, ground: HeightSampler, start: Point,
  reserved: (x: number, z: number, margin: number) => boolean) {
  const { size } = data
  const distance = (a: Point, b: Point) => wrapDistance(a.x, a.z, b.x, b.z, size)
  // Neighbouring footprints share most probes. Cache their clearance
  // only for this survey, before a successful road changes the heights.
  const row = Math.floor(size / 4) + 1
  const clearance = new Uint8Array(row * row)
  function taken(x: number, z: number) {
    const i = (x + size/2)/4, j = (z + size/2)/4
    if (!Number.isInteger(i) || !Number.isInteger(j)) return reserved(x,z,6)
    const k = j*row+i
    if (!clearance[k]) clearance[k] = reserved(x,z,6) ? 1 : 2
    return clearance[k] === 1
  }
  function fits(p: Point, town: boolean, retry = false) {
    const d = distance(start, p)
    // Even at the closest fallback the 108 m town clears the exit and
    // shoulder. A circular port needs no land at the square's corners.
    if (retry ? d < 196 : d < 400 || d > 1200) return false
    const r = town ? 108 : 76
    let low = Infinity, high = -Infinity
    if (!town && !retry) {
      // Test the four corners before walking a square apron.
      const a=ground.heightAt(p.x-r,p.z-r), b=ground.heightAt(p.x+r,p.z-r)
      const c=ground.heightAt(p.x-r,p.z+r), d=ground.heightAt(p.x+r,p.z+r)
      low=Math.min(a,b,c,d)
      high=Math.max(a,b,c,d)
      if (high-low>20) return false
    }
    for (let i = -r; i <= r; i += 8) for (let j = -r; j <= r; j += 8) {
      if ((town || retry) && i*i+j*j > r*r) continue
      const x = p.x+i, z = p.z+j
      const y = ground.heightAt(x,z)
      low = Math.min(low,y)
      high = Math.max(high,y)
      if (high-low > (town ? 36 : 20) || taken(x,z)) return false
    }
    return true
  }
  const pin = sites[data.seed]
  if (pin && size === 2048) {
    const town = {x:pin[0],z:pin[1]}, port = {x:pin[2],z:pin[3]}
    if (fits(town, true) && fits(port, false)) yield {town,port, retry:false}
  }
  // The original walk and the fallback use the same relief probes.
  // Stop the original walk at exactly its first passing candidate.
  function* shelves(town: boolean, step: number, retry: boolean, avoid?: Point) {
    const r = town ? 108 : 76, limit = town ? 36 : 20
    const found: Point[] = []
    for (let x = r-size/2; x <= size/2-r; x += step) {
      for (let z = r-size/2; z <= size/2-r; z += step) {
        const p = {x,z}
        if (avoid && distance(p,avoid) < 268) continue
        const y = ground.heightAt(x,z)
        if (Math.abs(ground.heightAt(x+r,z)-y) > limit || Math.abs(ground.heightAt(x-r,z)-y) > limit ||
            Math.abs(ground.heightAt(x,z+r)-y) > limit || Math.abs(ground.heightAt(x,z-r)-y) > limit) continue
        if (retry && found.some(q => distance(p,q) < 120)) continue
        if (fits(p,town,retry)) {
          found.push(p)
          yield p
        }
      }
    }
  }
  function first(avoid?: Point) {
    for (const step of [48,16,4]) {
      const match = shelves(!avoid,step,false,avoid).next()
      if (!match.done) return match.value
    }
  }
  const town = first(), port = town && first(town)
  if (town && port) yield {town,port,retry:false}

  // With the original exits exhausted, prefer short routes beside
  // the canyon. Leave the full apron and the first 45 m of driving
  // clear. The port's circular rim is tested again on the collider.
  for (const step of [24,12,4]) {
    const ports = [...shelves(false,step,true)]
    if (!ports.length) continue
    const choices = []
    for (const town of shelves(true,step,true)) for (const port of ports) {
      const span = distance(town,port)
      if (span < 268) continue
      const length = distance(start,town)+distance(start,port)
      choices.push({town,port,score:length+span*.45})
    }
    choices.sort((a,b) => a.score-b.score)
    for (const pair of choices.slice(0,6)) yield {...pair,retry:true}
  }
}
