/**
 * Beaches facing the swell: the sea's swell direction (the game's own component set, seaWaves, on the
 * capture's weather clock), then every waterline point in an x band, ranked by how squarely the swells
 * run in onto it, a gentle slope through the wet line, the open water (fetch) the swells cross to
 * reach it, and nearness to --x. For the best beaches: four parking spots in a loose row a few metres
 * above the wet line facing the sea, a camera behind and above them, the highest ground around the
 * climb column, and the sun.
 *
 *   npx tsx tools/cinema-scout/beach.ts --world archipelago --seed 7 --x 140 --band 150 --tod 13.8
 *
 * Settings that change the result: the world, water.waveTurn, the wind (seed, weather.* sliders) and
 * the epoch (the prevailing wind drifts over minutes), sun.* for the sun.
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, headingOf } from './world'
import { parseArgs, worldParams } from './scout'
import { skyAt, CAPTURE_EPOCH_MS } from './sky'
import { seaWaves } from '../../src/world/water/seaWaves'
import { setWeatherClock } from '../../src/world/weather/wind'

const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const X = Number(opt.x ?? 140), band = Number(opt.band ?? 150), tod = Number(opt.tod ?? 13.8), epoch = Number(opt.epoch ?? CAPTURE_EPOCH_MS)
const D = 180 / Math.PI, r1 = (v: number) => Math.round(v * 10) / 10
const compass = (dx: number, dz: number) => ((Math.atan2(dx, -dz) * D) + 360) % 360

// 1. The swell: amplitude-squared weighted direction of the sea's components (each travels along +k).
function swellAt(s: number) {
  setWeatherClock(() => epoch / 1000 + s)
  let sx = 0, sz = 0, e = 0, longest = 0
  for (const c of seaWaves.waves.components) {
    const k = Math.hypot(c.kx, c.kz); if (!k) continue
    const a2 = c.amplitude * c.amplitude
    sx += c.kx / k * a2; sz += c.kz / k * a2; e += a2; longest = Math.max(longest, 2 * Math.PI / k)
  }
  return { dx: sx / Math.hypot(sx, sz), dz: sz / Math.hypot(sx, sz), bearing: r1(compass(sx, sz)), spread: +(Math.hypot(sx, sz) / e).toFixed(2), longestM: Math.round(longest) }
}
const swells = [0, 30, 60].map(s => ({ s, ...swellAt(s) }))
const sw = swells[0]
console.error(`swell travels toward compass ${swells.map(x => `${x.bearing} (+${x.s} s)`).join(', ')}; spread ${sw.spread}`)

// 2. Waterline points: dry ground next to water, every 2 m in the band.
const wet = (x: number, z: number) => w.depth(x, z) > 0
type Spot = { x: number; z: number; seaX: number; seaZ: number; slope: number; square: number; fetch: number; score: number }
const spots: Spot[] = []
const half = w.size / 2
for (let x = X - band; x <= X + band; x += 2) for (let z = -half; z < half; z += 2) {
  if (wet(x, z) || !(wet(x + 2, z) || wet(x - 2, z) || wet(x, z + 2) || wet(x, z - 2))) continue
  // Seaward: down the ground's slope.
  const gx = w.ground(x + 1, z) - w.ground(x - 1, z), gz = w.ground(x, z + 1) - w.ground(x, z - 1), gl = Math.hypot(gx, gz)
  if (gl < 1e-4) continue
  const seaX = -gx / gl, seaZ = -gz / gl
  // Slope through the wet line: ground 6 m inland to 6 m out.
  const slope = Math.atan2(w.ground(x - seaX * 6, z - seaZ * 6) - w.ground(x + seaX * 6, z + seaZ * 6), 12) * D
  // Swells run in: their travel against the seaward direction (1 = head on).
  const square = -(sw.dx * seaX + sw.dz * seaZ)
  if (square < 0.5 || slope > 12 || slope < 0.5) continue
  // Fetch: open water back along where the swells come from, until land, up to 1500 m.
  let fetch = 0
  for (let d = 4; d <= 1500; d += 8) { if (!wet(x - sw.dx * d, z - sw.dz * d)) break; fetch = d }
  const score = square * 2 + Math.min(fetch, 1500) / 500 - Math.max(0, slope - 6) * 0.3 - Math.abs(x - X) / 150
  spots.push({ x, z, seaX, seaZ, slope, square, fetch, score })
}
spots.sort((a, b) => b.score - a.score)
// Distinct beaches: drop spots within 60 m of a better one.
const beaches: Spot[] = []
for (const s of spots) if (beaches.every(b => Math.hypot(b.x - s.x, b.z - s.z) > 60)) beaches.push(s)

// 3. A setup per beach: four spots a few metres above the wet line, a camera behind and above.
const sea = (x: number, z: number) => w.liquid(x, z)
function setup(b: Spot) {
  const n = { x: -b.seaZ, z: b.seaX }  // along the shore
  const level = sea(b.x + b.seaX * 4, b.z + b.seaZ * 4)
  const cars = [-6.5, -2.2, 2.2, 6.5].map((along, i) => {
    let px = b.x + n.x * along, pz = b.z + n.z * along
    // Walk inland until the ground is 1.2 m above the water; stagger the row a little.
    for (let d = 0; d < 30 && w.ground(px, pz) - level < 1.2; d += 0.5) { px -= b.seaX * 0.5; pz -= b.seaZ * 0.5 }
    px -= b.seaX * (i % 2 ? 1.5 : 0); pz -= b.seaZ * (i % 2 ? 1.5 : 0)
    const g = w.ground(px, pz)
    let steep = 0
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) steep = Math.max(steep, Math.abs(Math.atan2(w.ground(px + dx * 1.5, pz + dz * 1.5) - g, 1.5)) * D)
    return { at: [r1(px), r1(g), r1(pz)], face: [r1(px + b.seaX * 20), r1(level), r1(pz + b.seaZ * 20)], aboveWater: r1(g - level), steepestDeg: r1(steep), headingDeg: r1(headingOf(b.seaX, b.seaZ) * D) }
  })
  const cx = cars.reduce((a, c) => a + c.at[0], 0) / 4, cz = cars.reduce((a, c) => a + c.at[2], 0) / 4, cy = cars.reduce((a, c) => a + c.at[1], 0) / 4
  const back = 8, up = 4, camX = cx - b.seaX * back, camZ = cz - b.seaZ * back
  const camY = Math.max(cy + up, w.ground(camX, camZ) + 2.5)
  let highest = -Infinity
  for (let r = 0; r <= 40; r += 4) for (let a = 0; a < 360; a += 15) highest = Math.max(highest, w.ground(camX + Math.cos(a / D) * r, camZ + Math.sin(a / D) * r))
  const s = skyAt(w, cx, cz, tod, epoch).sun
  const seaBearing = compass(b.seaX, b.seaZ)
  let sunOff = s.azimuthDeg - seaBearing; sunOff -= Math.round(sunOff / 360) * 360
  return {
    waterline: [r1(b.x), r1(w.ground(b.x, b.z)), r1(b.z)], seaFacingCompass: r1(seaBearing), slopeThroughWetLineDeg: r1(b.slope), swellSquareOn: +b.square.toFixed(2), fetchM: b.fetch, offTargetX: Math.round(b.x - X),
    buggies: cars, camera: { position: [r1(camX), r1(camY), r1(camZ)], lookAt: [r1(cx + b.seaX * 30), r1(level + 0.5), r1(cz + b.seaZ * 30)], groundUnder: r1(w.ground(camX, camZ)) },
    climbColumn: { highestGroundWithin40m: r1(highest), clearAboveCamera: highest < camY },
    sun: { elevationDeg: r1(s.elevationDeg), compass: r1(s.azimuthDeg), offSeaFacingDeg: r1(sunOff), note: Math.abs(sunOff) < 90 ? 'ahead of the camera: surf backlit' : 'behind the camera: surf front-lit' },
  }
}
const out = { swell: swells, beaches: beaches.slice(0, Number(opt.top ?? 4)).map(setup) }
console.log(JSON.stringify(out, null, 1))
if (opt.json) writeFileSync(String(opt.json), JSON.stringify(out, null, 2))
