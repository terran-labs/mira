/**
 * World arch (#993): how dark a far world's own ground is where the picture shows it as open ground.
 *
 *   npx tsx tools/dev/world-arch/farview-shade.ts [recipe:seed[:hour] ...] [--at name:x:z ...]
 *
 * The game takes light from its ground in two ways the picture leaves out: the shade hills cast on the land
 * (weather/terrainShade.ts, `light.landShadow`), and the sky a hollow does not see (terrain/cavity.ts,
 * `terrain.cavityAO`). This makes that world's ground as a player stands on it, asks the game's own functions
 * for both round the far ring, and says what they do to level ground there. No browser, no picture: it says
 * whether the game would shade a place, not what the place looks like.
 *
 *  - SUN: where the sun stands for the ring at that hour.
 *  - GRID: straight on out of the ring, the way a driver who came in at the front leaves it, a row every 8 m, from 32 m on the left to 32 m on the right: the share of the sun that
 *    arrives, then the share of the sky's light, in hundredths. 14 is the darkest the hill shade goes, 35 a hollow.
 *  - POINT, for each --at: the same at one place of that world, and how far on from the ring it lies.
 *  - LEVEL: the light on level ground between 24 and 72 m out, 16 m to either side, as the picture has it, with the
 *    hill shade, and with both; and how many times less that is.
 *  - ROUND: of the ground within 250 m of the ring on the side a driver comes out, how much of it a hill shades at each of a few hours.
 *  - COST: milliseconds for each step on this machine, the middle of nine.
 *
 * It generates whole worlds: run it on a build machine, not beside somebody at work.
 */
import { landShadowSky, landShadowSoftness, landShadowStrength, LAND_SHADOW_MOST, SHADE_CELLS, blurShade, landEdgeSpan, landShadowAmount, landShadowSoftHeight, landSunlightAt, sampleShadeGround, sweepTerrainShade } from '../../../src/world/weather/terrainShade'
import { shaftLook } from '../../../src/world/weather/shaftLooks'
import { bakeCavity } from '../../../src/world/terrain/cavity'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { archSite, archGroundOf } from '../../../src/world/arch/archLayout'
import { archWorldRecipe, archWorldSea, archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { archExitPose, type ArchDestination } from '../../../src/world/arch/contract'
import { farRound } from '../../../src/world/arch/farAir'
import { farHeightAt, farPlanetRadius, farSky } from '../../../src/world/arch/farWorld'

type Vec = readonly [number, number, number]
const args = process.argv.slice(2), points: { name: string; x: number; z: number }[] = [], worlds: string[] = []
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '--at') { worlds.push(args[i]); continue }
  const [name, x, z] = (args[++i] ?? '').split(':')
  if (!name || !Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) throw new Error(`--at takes name:x:z, not ${args[i]}`)
  points.push({ name, x: Number(x), z: Number(z) })
}
/** The share of the sky map in the light of level ground: `light.skyReflection` as shipped. */
const SKY_MAP = 0.15
const HOURS = [7, 8, 9.5, 12, 14.5, 16, 17]
const middle = (run: () => void): number => { const ms: number[] = []; for (let i = 0; i < 9; i++) { const t = performance.now(); run(); ms.push(performance.now() - t) } return ms.sort((a, b) => a - b)[4] }
const two = (v: number): string => String(Math.round(v * 100)).padStart(3)
const rgb = (v: readonly number[]): string => v.map(x => x.toFixed(3)).join(' ')

for (const text of worlds.length > 0 ? worlds : ['volcanic:982014:8']) {
  const [recipe, seedText, hourText] = text.split(':'), dest: ArchDestination = { recipe, seed: Number(seedText ?? 1) }, hour = Number(hourText ?? 9)
  const rules = archWorldRecipe(dest), data = asPlayed(generateTerrain(dest.seed, archWorldSettings(dest))), { size } = data
  const { p, n } = archExitPose(archSite(archGroundOf(data, archWorldSea(dest)), rules.id, dest.seed).pose, true)
  const heightAt = (x: number, z: number): number => farHeightAt(data, x, z)
  const cells = SHADE_CELLS, count = cells * cells, invRadius = 1 / farPlanetRadius(rules), ground = sampleShadeGround({ size, heightAt }, cells), hollow = bakeCavity(data)

  /** The value of a wrapping grid at a place; `middles`: its samples stand in the middle of their cells. */
  const read = (grid: Float32Array, side: number, middles: boolean, x: number, z: number): number => {
    const at = (v: number): number => (v / size + 0.5) * side - (middles ? 0.5 : 0), gx = at(x), gz = at(z), ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
    const cell = (i: number, j: number): number => grid[(((j % side) + side) % side) * side + ((i % side) + side) % side]
    return (cell(ix, iz) * (1 - fx) + cell(ix + 1, iz) * fx) * (1 - fz) + (cell(ix, iz + 1) * (1 - fx) + cell(ix + 1, iz + 1) * fx) * fz
  }
  /** The game's shade under one sun: what is left of the sunlight and of the sky's fill at a place on the ground. */
  const shadeUnder = (sun: Vec): { amount: number; skyTaken: number; left: (x: number, z: number) => number } => {
    const signed = new Float32Array(count), top = sweepTerrainShade(ground, cells, size, { x: sun[0], y: sun[1], z: sun[2] }, Number.isFinite(invRadius) ? invRadius : 0, undefined, undefined, signed)
    const clear = blurShade(top, ground, cells), edge = blurShade(top, ground, cells, signed)
    const amount = landShadowAmount(1, landShadowStrength.def.default, sun[1], shaftLook().land), soft = landShadowSoftHeight(landShadowSoftness.def.default, sun[1]), span = landEdgeSpan(landShadowSoftness.def.default, sun[1])
    return {
      amount, skyTaken: amount * Math.min(1, landShadowSky.def.default / Math.max(0.05, landShadowStrength.def.default)),
      left: (x, z) => landSunlightAt(read(edge, cells, true, x, z), read(clear, cells, true, x, z), read(ground, cells, true, x, z), heightAt(x, z), soft, amount, span),
    }
  }
  const skyAt = (h: number) => farSky(rules, { hour: h, place: [p[0], p[2]] }).sky, open = (x: number, z: number): number => read(hollow.ao, hollow.n, false, x, z)
  const place = (out: number, aside: number): [number, number] => [p[0] + n[0] * out - n[2] * aside, p[2] + n[2] * out + n[0] * aside]

  const sky = skyAt(hour), sun = sky.sun as Vec, shade = shadeUnder(sun), toward = Math.atan2(sun[2] * n[0] - sun[0] * n[2], sun[0] * n[0] + sun[2] * n[2]) * 180 / Math.PI
  console.log(`SUN ${text}: the ring at ${p[0].toFixed(0)}, ${p[2].toFixed(0)}, the way out of it toward ${n[0].toFixed(2)}, ${n[2].toFixed(2)}; at ${hour} h the sun is ${(Math.asin(sun[1]) * 180 / Math.PI).toFixed(1)} deg up, ${toward.toFixed(0)} deg to the right of the way out; a hill's shade takes ${(shade.amount * 100).toFixed(0)}% of it (${LAND_SHADOW_MOST * 100}% at most) and ${(shade.skyTaken * 100).toFixed(0)}% of the sky's fill`)
  for (let out = 0; out <= 120; out += 8) {
    const row = [-32, -24, -16, -8, 0, 8, 16, 24, 32].map(aside => place(out, aside))
    console.log(`GRID ${text} ${String(out).padStart(3)} m out: sun ${row.map(([x, z]) => two(shade.left(x, z))).join('')}   sky ${row.map(([x, z]) => two(open(x, z))).join('')}   ground ${row.map(([x, z]) => (heightAt(x, z) - heightAt(p[0], p[2])).toFixed(0).padStart(4)).join('')}`)
  }
  for (const { name, x, z } of points) {
    const dx = x - p[0], dz = z - p[2]
    console.log(`POINT ${text} ${name}: ${(dx * n[0] + dz * n[2]).toFixed(1)} m on from the ring and ${(dz * n[0] - dx * n[2]).toFixed(1)} to the right, sun ${two(shade.left(x, z)).trim()}, sky ${two(open(x, z)).trim()}`)
  }

  // Level ground's light: the sun's, the sky's fill and the sky's map, as the picture adds them up.
  const { light } = sky, round = farRound(sky.dome, light.mirror.ground, sky.limb, light.mirror.replace, light.mirror.strength).at, map = [0, 1, 2].map(c => Math.max(0, [1, 0, 1, 0, 2, 0, 0, 0, 0].reduce((sum, v, k) => sum + v * round[k * 3 + c], 0)) * SKY_MAP)
  const direct = light.keyLight.map(v => v * light.key[1] / Math.PI), fill = light.fillSky.map(v => v / Math.PI)
  const sums = { picture: [0, 0, 0], shaded: [0, 0, 0], both: [0, 0, 0] }
  let counted = 0
  for (let out = 24; out <= 72; out += 4) for (let aside = -16; aside <= 16; aside += 4) {
    const [x, z] = place(out, aside), left = shade.left(x, z), kept = 1 - (1 - left) / Math.max(shade.amount, 1e-6) * shade.skyTaken, seen = open(x, z)
    for (let c = 0; c < 3; c++) {
      sums.picture[c] += direct[c] + fill[c] + map[c]
      sums.shaded[c] += direct[c] * left + fill[c] * kept + map[c]
      sums.both[c] += direct[c] * left + (fill[c] * kept + map[c]) * seen
    }
    counted++
  }
  const mean = (v: number[]): number[] => v.map(x => x / counted), less = (v: number[]): string => v.map((x, c) => (sums.picture[c] / x).toFixed(2)).join(' ')
  console.log(`LEVEL ${text}: the picture ${rgb(mean(sums.picture))}, with the hills' shade ${rgb(mean(sums.shaded))} (${less(sums.shaded)} times less), with the hollows too ${rgb(mean(sums.both))} (${less(sums.both)} times less)`)

  const near: [number, number][] = []
  for (let out = 0; out <= 250; out += 10) for (let aside = -250; aside <= 250; aside += 10) if (Math.hypot(out, aside) <= 250) near.push(place(out, aside))
  console.log(`ROUND ${text}: ${HOURS.map(h => { const s = skyAt(h).sun as Vec, under = shadeUnder(s); return `${h} h, sun ${(Math.asin(s[1]) * 180 / Math.PI).toFixed(0)} deg: ${under.amount > 0 ? `${(near.filter(([x, z]) => under.left(x, z) < 1 - under.amount / 2).length / near.length * 100).toFixed(0)}% in shade` : 'no sun'}` }).join('; ')}; the sky a place there sees ${(near.reduce((sum, [x, z]) => sum + open(x, z), 0) / near.length * 100).toFixed(0)}% on average`)

  const scratch = { top: new Float32Array(count), travel: new Float32Array(count), signed: new Float32Array(count), a: new Float32Array(count), b: new Float32Array(count), s: new Float32Array(count) }, light3 = { x: sun[0], y: sun[1], z: sun[2] }
  console.log(`COST ${text}: the ground read once ${middle(() => { sampleShadeGround({ size, heightAt }, cells, scratch.top) }).toFixed(1)} ms; a sweep for one sun ${middle(() => { sweepTerrainShade(ground, cells, size, light3, invRadius, scratch.top, scratch.travel, scratch.signed) }).toFixed(1)} ms, and its two blurs ${middle(() => { blurShade(scratch.top, ground, cells, false, scratch.a, scratch.s); blurShade(scratch.top, ground, cells, scratch.signed, scratch.b, scratch.s) }).toFixed(1)} ms; the hollows once ${middle(() => { bakeCavity(data) }).toFixed(1)} ms`)
}
