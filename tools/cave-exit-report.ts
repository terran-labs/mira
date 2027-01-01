/**
 * Cave exit report (#1178): every wheeled vehicle driven out of every dry cave mouth, from rest just
 * inside the portal, on the hundred worlds the issue was found on (ten planets, seeds 1 to 8, 17 and
 * 417). A vehicle that stops short is driven in too, and is reported only when it could get in: a
 * cave it can enter and not leave is a trap. A mouth it cannot enter is the drive-in report's
 * business (tools/cave-drive-report.ts).
 *
 *   npx tsx tools/cave-exit-report.ts                        every planet, every seed
 *   npx tsx tools/cave-exit-report.ts ares,desert            two planets, every seed
 *   npx tsx tools/cave-exit-report.ts ares 4                 one world
 *
 * Every drive is at Earth gravity, as in the issue: grip on a slope scales with weight, so a bank a
 * car climbs here it climbs on the Moon or Mars too. It runs minutes per planet, so it goes to
 * Nexus as a queued run, never on the Mac. Exits 1 when a vehicle is trapped.
 */
import '../src/world/terrain/settings'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../src/core/physics'
import { createTerrainCollider } from '../src/world/terrain/collider'
import { buildCavernVolume } from '../src/world/terrain/caves/cavernVolume'
import { toWorld } from '../src/world/terrain/caves/cavernShape'
import { EXIT_REACH, PAST_PORTAL, VEHICLES, type Mouth, driveIn, driveOut, dryMouth, worldMouths } from '../tests/vehicles2/caveDriveScenarios'

await initPhysics()

const PLANETS = ['alpine', 'archipelago', 'ares', 'badlands', 'desert', 'ice', 'moon', 'obsidian', 'swamp', 'volcanic']
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 17, 417]
const GRAVITY = 9.81

/**
 * The surface that carries a car along the lane out of a mouth, against the mouth's floor (m), every
 * 2 m from the mouth out to 30 m: the terrain's collider and the cave's own, whichever is higher.
 */
function profile(m: Mouth): { rises: number[]; steepest: number; at: number } {
  const c = m.cave
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  createTerrainCollider(world, m.data, c.centreX, c.centreZ)
  const { collider } = buildCavernVolume(m.data, c, 1)
  world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices, collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.centreX, 0, c.centreZ))
  world.step()
  const floor = m.exit ? c.exitY ?? c.y : c.y
  const w = { x: 0, z: 0 }, rises: number[] = []
  for (let out = 0; out <= 30; out += 2) {
    toWorld(c, m.exit ? c.length + out : -out, 0, w)
    // From just above the floor's own height plus the steepest hill we care about, so the ray
    // starts under the cave's roof rock where the lane is still inside the bore.
    const from = floor + 40
    const hit = world.castRay(new RAPIER.Ray({ x: w.x, y: from, z: w.z }, { x: 0, y: -1, z: 0 }), 200, true)
    rises.push(hit ? from - hit.timeOfImpact - floor : m.ground.heightAt(w.x, w.z) - floor)
  }
  world.free()
  let steepest = 0, at = 0
  for (let i = 1; i < rises.length; i++) {
    const r = rises[i] - rises[i - 1]
    if (r > steepest) { steepest = r; at = i * 2 }
  }
  return { rises, steepest, at }
}

const [planetArg, seedArg] = process.argv.slice(2)
const planets = planetArg ? planetArg.split(',') : PLANETS
const seeds = seedArg ? [Number(seedArg)] : SEEDS

console.log('| World | Caves | Dry mouths | Drives out | Trapped | Seconds |')
console.log('| --- | --- | --- | --- | --- | --- |')
const detail: string[] = []
let trapped = 0, caves = 0, dry = 0
for (const planet of planets) {
  for (const seed of seeds) {
    const t = Date.now()
    const { mouths } = worldMouths(planet, seed)
    const list = mouths.filter(dryMouth)
    let here = 0
    for (const m of list) {
      const stopped: string[] = []
      for (const [kind, config, name] of VEHICLES) {
        const out = driveOut(m, kind, config, GRAVITY)
        if (out >= EXIT_REACH) continue
        if (driveIn(m, kind, config, GRAVITY) < PAST_PORTAL) continue
        stopped.push(`${name} ${out.toFixed(1)} m`)
      }
      if (!stopped.length) continue
      here += stopped.length
      const p = profile(m)
      const deg = (Math.atan(p.steepest / 2) * 180 / Math.PI).toFixed(0)
      detail.push(`${m.label}: ${stopped.join(', ')}; steepest ${p.steepest.toFixed(1)} m over 2 m (${deg} degrees) ending ${p.at} m out; rise by 2 m: ${p.rises.map(r => r.toFixed(1)).join(' ')}`)
    }
    const n = new Set(mouths.map(m => m.cave)).size
    caves += n; dry += list.length; trapped += here
    console.log(`| ${planet}.${seed} | ${n} | ${list.length} | ${list.length * VEHICLES.length} | ${here} | ${((Date.now() - t) / 1000).toFixed(0)} |`)
  }
}
console.log('')
console.log(`Totals: ${caves} caves, ${dry} dry mouths, ${trapped} vehicles trapped.`)
console.log('')
for (const line of detail) console.log(`- ${line}`)
if (!detail.length) console.log('Every vehicle that drove into a dry mouth drove back out.')
process.exit(trapped ? 1 : 0)
