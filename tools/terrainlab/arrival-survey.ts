/**
 * Which way does an arrival face, and is that way closed (#1104)?
 *
 * For every planet and each seed: generate the world, read the ring of bearings round its
 * arrival pad (src/world/terrain/arrivalView.ts) and print one line, then a table per planet:
 * how many designed bearings are closed, how many meet water at the bumper, how many the welcome
 * step turns, and how many pads are closed on every side. Measures only; changes nothing.
 *
 *   npx tsx tools/terrainlab/arrival-survey.ts [seed,seed,...]
 *
 * Each planet's lobby seed is always included, and Alpine 894493 (the coordinator's lead for
 * the arrival the owner described). ONLY=alpine surveys one planet and only the seeds given.
 */
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { readArrivalView } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { baseParts, designedArrival, materializationPointOf } from '../../src/world/terrain/spawn'

const asked = (process.argv[2] ?? '1,7,42,1104,4242,90210,373048,555555').split(',').map(Number).filter(Number.isFinite)
const deg = (h: number) => ((h * 180 / Math.PI) % 360 + 360) % 360
const nearest = (ring: { heading: number }[], h: number) => ring[((Math.round(h / (Math.PI * 2 / ring.length)) % ring.length) + ring.length) % ring.length]
const times: number[] = []

const only = process.env.ONLY
for (const planet of PLANETS) {
  if (only && planet.id !== only) continue
  const seeds = [...new Set(only ? asked : [canonicalSeed(planet.id), ...(planet.id === 'alpine' ? [894493] : []), ...asked])].filter(s => Number.isFinite(s) && s > 0)
  const tally = { worlds: 0, designedClosed: 0, designedWet: 0, turned: 0, lane: 0, laneClosed: 0, hemmed: 0, facesClosed: 0, widened: 0 }
  for (const seed of seeds) {
    applyPlanet(planet.id, seed, { fresh: true, resetWorld: true, nameSeed: 0, source: 'preset' })
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const d = designedArrival(sampler)
    const base = d.rule === 'base' ? baseParts(sampler) : undefined
    readArrivalView(sampler, d.x, d.z, d.heading, base)
    const t = performance.now()
    const view = readArrivalView(sampler, d.x, d.z, d.heading, base)
    times.push(performance.now() - t)
    const actual = materializationPointOf(sampler).heading
    const was = nearest(view.ring, d.heading), now = nearest(view.ring, actual)
    const lane = d.rule === 'route'
    tally.worlds++
    if (was.closed) tally.designedClosed++
    if (was.waterNear) tally.designedWet++
    if (lane) { tally.lane++; if (was.closed) tally.laneClosed++ }
    if (actual !== d.heading) tally.turned++
    if (view.hemmed) tally.hemmed++
    if (now.closed) tally.facesClosed++
    const open = view.ring.filter(b => !b.closed).length
    // What the score alone picked before the widest open run came first: how far that ruling moves this arrival.
    let scored = -1
    if (!lane && !view.kept && view.tier === 1) {
      view.ring.forEach((b, i) => { if (b.coneOpen && !b.waterNear && (scored < 0 || b.score > view.ring[scored].score + 1e-9)) scored = i })
      const moved = Math.abs(Math.atan2(Math.sin(view.ring[scored].heading - actual), Math.cos(view.ring[scored].heading - actual))) * 180 / Math.PI
      if (moved > 0.01) { tally.widened++; console.log(`  WIDER ${planet.id} ${seed}: score alone picked ${deg(view.ring[scored].heading).toFixed(0)} deg in a run ${view.ring[scored].openRun.toFixed(0)} deg wide; arrives ${deg(actual).toFixed(0)} deg in a run ${now.openRun.toFixed(0)} deg wide; moved ${moved.toFixed(1)} deg`) }
    }
    // RING=1: every bearing's skyline in degrees, `~` where water is near, `#` where closed.
    if (process.env.RING) console.log('  ring ' + view.ring.map(b => `${b.wall.toFixed(0)}${b.closed ? '#' : ''}${b.waterNear ? '~' : ''}`).join(' ') + `\n  pad ${d.x.toFixed(0)},${d.z.toFixed(0)} at ${sampler.heightAt(d.x, d.z).toFixed(1)} m; lakes ${(data.inlandLakes ?? []).map(l => `${l.primary ? 'P' : ''}(${l.x.toFixed(0)},${l.z.toFixed(0)} r${l.radius.toFixed(0)})`).join(' ')}; scores ${view.ring.map(b => b.score.toFixed(1)).join(' ')}`)
    console.log(`${planet.id.padEnd(11)} seed ${String(seed).padStart(6)} size ${data.size} rule ${d.rule.padEnd(8)} `
      + `designed ${deg(d.heading).toFixed(0).padStart(3)} deg, skyline ${was.wall.toFixed(1).padStart(5)} deg${was.closed ? ' CLOSED' : ''}${was.waterNear ? ' WATER-NEAR' : ''}; `
      + `arrives ${deg(actual).toFixed(0).padStart(3)} deg, skyline ${now.wall.toFixed(1).padStart(5)} deg${now.closed ? ' CLOSED' : ''}${now.waterNear ? ' WATER-NEAR' : ''}; `
      + `welcome would pick ${deg(view.heading).toFixed(0).padStart(3)} deg tier ${view.tier}; open bearings ${open}/${view.ring.length}, run ${now.openRun.toFixed(0)} deg${view.hemmed ? ' HEMMED' : ''}`)
  }
  console.log(`TABLE ${planet.id}: worlds ${tally.worlds}, designed closed ${tally.designedClosed}, designed water-near ${tally.designedWet}, `
    + `on a lane ${tally.lane} (closed ${tally.laneClosed}), turned by welcome ${tally.turned}, moved by the widest-run rule ${tally.widened}, arrives closed ${tally.facesClosed}, hemmed ${tally.hemmed}`)
}
times.sort((a, b) => a - b)
console.log(`TIME one ring read, second call per world, Node ${process.version}: median ${times[times.length >> 1].toFixed(3)} ms, worst ${times[times.length - 1].toFixed(3)} ms over ${times.length} worlds`)
