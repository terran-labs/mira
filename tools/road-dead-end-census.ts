/**
 * Road dead end census (#1009). Builds fresh worlds in Node for every planet kind over a spread
 * of seeds and counts the road ends that stop in a closed pocket of ground.
 *
 * A dead end is the end of an open road that
 *   1. does not join another road (within 16 m of another centreline, or of its own more than
 *      80 m back),
 *   2. does not stand at a named place (arrival pad, summit rim, lake, pool or sea shore,
 *      monument, base, cave mouth, Alpine viewpoint), and
 *   3. is a closed pocket: the ground a Buggy can reach from the end without retreating past a
 *      line drawn across the road 60 m behind it is under 3 hectares. The flood is the one in
 *      tools/alpine-landform-stats.ts: the Buggy's tested 14 degree climb, with both the step
 *      between cells and the cell's own slope within it. It does not enter liquid deeper than
 *      1.2 m.
 * A dead end is "walled" when it is still such a pocket with the flood allowed to climb 30
 * degrees: ground no wheeled vehicle climbs. The 14 degree count includes ends shut in by dune
 * faces and rubble a few metres high; the walled count is the box canyons.
 *
 * A strip end is not a dead end. The run-in and landing strips of jump ramps and overlooks are
 * laid as 'ramp' roads from the structure out, and a strip is meant to end where it ends: at the
 * start of a run-up, or at a lip. Where the outer end of one is a pocket at 14 degrees but open
 * at 30 it is counted as a strip end (stripEnds), with the structure it serves, and not as a dead
 * end. A strip end that is walled is still walled: that is a strip laid into a box, which the
 * ramp placer refuses with roads that arrive (the lead's ruling, 24 December 2026).
 *
 * Each end is also named by what laid it, so the counts can be read by cause:
 *   approach    the outer end of a road from the foot ring out to a route anchor (roads.ts)
 *   foot arc    an end of the foot ring where it is opened for the outflow (roads.ts)
 *   summit spur the end of the short 'rim' road off the summit landing (roads.ts)
 *   apron       the outer end of a 'ramp' road: the run-in or run-out strip of a jump ramp or
 *               overlook (architectureLayout.ts), which starts at its base
 *   other       anything else
 *
 * The classifier is src/world/terrain/roadEnds.ts, where each figure is a named constant.
 * A report, not a check.
 *
 *   npx tsx tools/road-dead-end-census.ts                       every kind, the 12 default seeds
 *   npx tsx tools/road-dead-end-census.ts --only alpine,desert  some kinds
 *   npx tsx tools/road-dead-end-census.ts --seeds 4,7,42        other seeds
 *   npx tsx tools/road-dead-end-census.ts --ends                also list every unjoined end
 *   npx tsx tools/road-dead-end-census.ts --json                one JSON object per world
 *   npx tsx tools/road-dead-end-census.ts --arrive              with the roads that arrive
 *   npx tsx tools/road-dead-end-census.ts --cuts                also list every road that stands over
 *                                                               6 m from the ground the roads pass found
 *                                                               (CUT lines: deepest cut and fill, and how
 *                                                               much of the road is over 6 m and over 9 m)
 *                                                               (terrain.roadArrivals 1)
 *   npx tsx tools/road-dead-end-census.ts --set=terrain.alpineGeomorph:2,terrain.x:1
 *                                                               set world settings after the recipe
 *   npx tsx tools/road-dead-end-census.ts --arrive --only desert --seeds 4 --map /tmp/maps
 *                                                               also write one map a world
 *
 * A map is the world from above, north up: ground coloured by how steep it is (pale: a road can
 * be graded straight over it; tan: a Buggy climbs it; brown: up to 30 degrees; near black: a
 * wall), liquid blue, roads in red, turnouts as rings, each of the seven directions drawn from
 * the foot ring and numbered, and a cross on every road end the census calls a dead end.
 *
 * With --arrive it also prints the summit place per kind (at the spur's end, back along the spur,
 * or at the landing with no spur laid; the ground it levels and its view when chosen; and how
 * level and open it reads on the finished world, which is what the test holds), and for
 * every walled apron what the ramp placer's own check said when it laid the strip and what the
 * same check says on the finished world: "open then, walled now" is ground a later pass moved,
 * "open then, open now" is a check that differs from the classifier, "walled then" is a placer
 * that ran out of rounds.
 *
 * With --arrive it also prints, per kind, how many of the seven outer roads were laid and what
 * each arrives at, the saddles recorded where a join was too steep, and for the directions left
 * without a road how far the search got and why.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { params } from '../shared/params'
import { HeightSampler } from '../src/world/terrain/sampler'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, SEA_LEVEL, SPAWN_LEVEL, type TerrainData } from '../src/world/terrain/generate'
import { readDisc, SUMMIT_VIEW, summitHeld } from '../src/world/terrain/roadArrivals'
import { ARRIVAL_COURT, pocketFlood, roadEnds, type RoadEnd } from '../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const DEFAULT_SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? DEFAULT_SEEDS
const only = arg('--only')?.split(',')
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const kinds = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))

const round = (v: number) => Math.round(v)
const mapDir = arg('--map')
if (mapDir) mkdirSync(mapDir, { recursive: true })
const pending: Promise<unknown>[] = []

/** One world from above: slope classes, liquid, roads, turnouts, directions and dead ends. */
function writeMap(kind: string, seed: number, data: TerrainData, sea: number | null, ends: RoadEnd[]): void {
  const n = data.resolution, c = data.cell, half = data.size / 2, h = data.heights
  const rgb = Buffer.alloc(n * n * 3)
  const pools = [...data.lava.pools, ...(data.inlandLakes ?? []), ...(data.lava.lake ? [data.lava.lake] : [])]
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i
    const gx = (h[j * n + Math.min(n - 1, i + 1)] - h[j * n + Math.max(0, i - 1)]) / (2 * c)
    const gz = (h[Math.min(n - 1, j + 1) * n + i] - h[Math.max(0, j - 1) * n + i]) / (2 * c)
    const slope = Math.hypot(gx, gz)
    let colour = slope <= 0.17 ? [236, 232, 214] : slope <= 0.25 ? [214, 190, 140] : slope <= 0.577 ? [150, 104, 70] : [44, 38, 40]
    const x = i * c - half, z = j * c - half
    if (sea !== null && h[k] < sea) colour = [120, 168, 214]
    else for (const p of pools) if (h[k] < p.surface && (x - p.x) ** 2 + (z - p.z) ** 2 < p.radius ** 2) { colour = [120, 168, 214]; break }
    // A little height shading, so mesas read as mesas.
    const shade = 0.82 + 0.18 * Math.max(0, Math.min(1, h[k] / 200))
    rgb[k * 3] = colour[0] * shade; rgb[k * 3 + 1] = colour[1] * shade; rgb[k * 3 + 2] = colour[2] * shade
  }
  const sampler = new HeightSampler(data)
  const S = 2, px = (x: number) => ((x + half) / c * S).toFixed(1)
  let svg = ''
  for (const road of data.roads) {
    const d = road.points.map((p, t) => `${t ? 'L' : 'M'}${px(p.x)} ${px(p.z)}`).join('') + (road.closed ? 'Z' : '')
    svg += `<path d="${d}" fill="none" stroke="${road.arrives ? '#d1172b' : road.kind === 'ramp' ? '#7a3fb0' : road.surface ? '#e07a10' : '#8f1d14'}" stroke-width="${road.arrives ? 4 : 3}"/>`
  }
  // Where a road that arrives stands more than 2 m from the ground the map draws (after grading):
  // nothing should show. The planner's own cut and fill is against the ground before grading, which
  // the finished world no longer holds, so the mark is made from the road's height against the
  // mean of the ground 12 m either side of it.
  for (const road of data.roads) {
    if (!road.arrives) continue
    for (let t = 1; t < road.points.length - 1; t += 2) {
      const p = road.points[t], q = road.points[t + 1]
      const len = Math.hypot(q.x - p.x, q.z - p.z) || 1
      const sx = -(q.z - p.z) / len * 12, sz = (q.x - p.x) / len * 12
      const beside = (sampler.heightAt(p.x + sx, p.z + sz) + sampler.heightAt(p.x - sx, p.z - sz)) / 2
      if (Math.abs(p.y - beside) > 2) svg += `<circle cx="${px(p.x)}" cy="${px(p.z)}" r="3.5" fill="${p.y < beside ? '#f2c200' : '#00a7b5'}"/>`
    }
  }
  for (const t of data.roadTurnouts ?? []) svg += `<circle cx="${px(t.x)}" cy="${px(t.z)}" r="${t.radius / c * S}" fill="none" stroke="#d1172b" stroke-width="3"/>`
  const v = data.layout.volcano
  const refused = new Map((data.roadRefusals ?? []).map(r => [r.index, r]))
  data.layout.routeAnchors.forEach((a, index) => {
    if (index === 0) return
    const r0 = v.radius * 1.1, r1 = Math.hypot(a.x - v.x, a.z - v.z)
    const no = refused.get(index)
    svg += `<line x1="${px(v.x + a.dirX * r0)}" y1="${px(v.z + a.dirZ * r0)}" x2="${px(a.x)}" y2="${px(a.z)}" stroke="${no ? '#0b5fd6' : '#1c2530'}" stroke-width="1.5" stroke-dasharray="6 6"/>`
    svg += `<text x="${px(v.x + a.dirX * (r1 + 30))}" y="${px(v.z + a.dirZ * (r1 + 30))}" font-size="22" font-weight="bold" text-anchor="middle" fill="${no ? '#0b5fd6' : '#1c2530'}">${index}${no ? ` no road: ${no.why}, ${no.reachable.toFixed(1)} ha, ${Math.round(no.furthest)} m` : ''}</text>`
  })
  for (const e of ends) {
    if (!e.deadEnd) continue
    const x = Number(px(e.x)), z = Number(px(e.z)), w = e.walled ? 9 : 6
    svg += `<path d="M${x - w} ${z - w}L${x + w} ${z + w}M${x - w} ${z + w}L${x + w} ${z - w}" stroke="${e.walled ? '#000000' : '#555555'}" stroke-width="${e.walled ? 4 : 2}"/>`
  }
  const pad = data.layout.spawns[0]
  svg += `<rect x="${Number(px(pad.x)) - 7}" y="${Number(px(pad.z)) - 7}" width="14" height="14" fill="#1c2530"/>`
  svg += `<rect x="0" y="0" width="${n * S}" height="30" fill="#fbfaf7" fill-opacity="0.85"/><text x="8" y="21" font-size="17" fill="#1c2530">${kind} seed ${seed}${flag('--arrive') ? ', roads that arrive' : ", today's roads"}. Pale: road grade. Tan: Buggy climbs. Brown: to 30 degrees. Black: wall. Blue numbers: no road laid. Orange roads: laid by a later pass. Yellow dots: cutting over 2 m. Teal: fill.</text>`
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${n * S}" height="${n * S}" font-family="Helvetica, Arial, sans-serif">${svg}</svg>`)
  pending.push(sharp(rgb, { raw: { width: n, height: n, channels: 3 } }).resize(n * S, n * S, { kernel: 'nearest' })
    .composite([{ input: overlay }]).png().toFile(join(mapDir!, `roads-${kind}-${seed}${flag('--arrive') ? '-arrive' : ''}.png`)))
}

/** What laid this end, read from the road itself. */
function origin(e: RoadEnd): string {
  if (e.kind === 'ramp') return e.which === 'end' ? 'apron' : 'apron base'
  if (e.kind === 'rim') return 'summit spur'
  if (e.arrives) return 'approach'
  if (e.kind === 'plain' && e.length > 1000) return 'foot arc'
  // An approach is pinned to the old pad level at its outer end.
  if (e.kind === 'plain' && e.which === 'start' && Math.abs(e.y - SPAWN_LEVEL) < 0.05) return 'approach'
  return 'other'
}
const show = (seed: number, e: RoadEnd) =>
  `seed ${seed} road ${e.road} (${e.kind}${e.surface ? ' ' + e.surface : ''}, ${round(e.length)} m) ${e.which} at x ${round(e.x)} z ${round(e.z)} y ${e.y.toFixed(1)}: ` +
  `${origin(e)}, reach ${(e.area / 10000).toFixed(2)} ha (${(e.areaSteep / 10000).toFixed(2)} ha at 30 degrees), ground 40 to 80 m off stands ${e.wall.toFixed(1)} m over it` +
  `${e.drowned ? ', under liquid' : ''}${e.joins ? ', joins' : ''}${e.destination ? ', at ' + e.destination : ''}${e.shut ? ', shut in at 30 degrees' : ''}`

interface KindRow { kind: string; worlds: number; roads: number; openEnds: number; joined: number; atPlace: number; openGround: number; deadEnds: number; stripEnds: number; walled: number; worldsWithDeadEnd: number; worldsWithWalled: number; drowned: number; ramps: number }
const table: KindRow[] = []
const worst: string[] = []
const origins: Record<string, string | number>[] = []
const timings = new Map<string, Record<string, number | string>>()
const arrivals = new Map<string, { kind: string; worlds: number; laid: number; coast: number; join: number; viewpoint: number; meadow: number; loop: number; circuit: number; served: number; possible: number; fewest: number; underFour: number; saddles: number; buildMs: number }>()
const summits = new Map<string, { kind: string; worlds: number; laid: number; atEnd: number; onSpur: number; cutM: number; atLanding: number; bench: number; shoulder: number; hairpin: number; layby: number; classicTop: number; backM: number; faceM: number; highestFaceM: number; fillM: number; small: number; refused: number; view: number; finishedNotLevel: number; finishedNoView: number }>()
const refusals = new Map<string, { n: number; reachable: number; furthest: number }>()

for (const kind of kinds) {
  const row: KindRow = { kind, worlds: 0, roads: 0, openEnds: 0, joined: 0, atPlace: 0, openGround: 0, deadEnds: 0, stripEnds: 0, walled: 0, worldsWithDeadEnd: 0, worldsWithWalled: 0, drowned: 0, ramps: 0 }
  let worstEnd: { seed: number; end: RoadEnd } | null = null
  const byOrigin = new Map<string, { ends: number; place: number; dead: number; strip: number; walled: number }>()
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    const settings = { ...currentTerrainSettings(), ...(flag('--arrive') && { roadArrivals: 1 }) }
    // --cuts keeps the ground as the roads pass found it, to measure each road against.
    let natural: Float32Array | null = null
    const data = flag('--cuts')
      ? generateTerrain(seed, settings, { passes: defaultPasses().map(pass => ({ name: pass.name, run(d: TerrainData) { if (pass.name === 'roads') natural = d.heights.slice(); pass.run(d) } })) })
      : generateTerrain(seed, settings)
    const found = natural as Float32Array | null
    if (found && !flag('--json')) {
      const n = data.resolution, c = data.cell, half = data.size / 2
      const ground = (x: number, z: number) => {
        const fx = Math.min(n - 1.001, Math.max(0, (x + half) / c)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / c))
        const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * n + i
        return (found[k] * (1 - u) + found[k + 1] * u) * (1 - w) + (found[k + n] * (1 - u) + found[k + n + 1] * u) * w
      }
      data.roads.forEach((road, index) => {
        let cut = 0, cutAt = road.points[0], fill = 0, length = 0, over6 = 0, over9 = 0
        road.points.forEach((p, i) => {
          const step = i ? Math.hypot(p.x - road.points[i - 1].x, p.z - road.points[i - 1].z) : 0
          length += step
          const d = ground(p.x, p.z) - p.y
          if (d > cut) { cut = d; cutAt = p }
          if (-d > fill) fill = -d
          if (Math.abs(d) > 6) over6 += step
          if (Math.abs(d) > 9) over9 += step
        })
        if (cut > 6 || fill > 6) console.log(`${kind} CUT      seed ${seed} road ${index} (${road.kind}${road.arrives ? ', arrives ' + road.arrives : ''}${road.surface ? ', ' + road.surface : ''}): ${round(length)} m long, deepest cut ${cut.toFixed(1)} m at x ${round(cutAt.x)} z ${round(cutAt.z)}, deepest fill ${fill.toFixed(1)} m; ${round(over6)} m of it over 6 m from the ground, ${round(over9)} m over 9 m`)
      })
    }
    // Ramps and overlooks placed: with roads that arrive, a site whose strip ends walled is passed over.
    row.ramps += data.architectures?.length ?? 0
    const plan = data.roadPlanStats
    if (plan) {
      const t = timings.get(kind) ?? { kind, worlds: 0, searches: 0, searchMs: 0, settledK: 0, longestCost: 0 } as Record<string, number | string>
      t.worlds = (t.worlds as number) + 1
      t.searches = (t.searches as number) + plan.searches
      t.searchMs = (t.searchMs as number) + plan.searchMs
      t.settledK = (t.settledK as number) + plan.settled / 1000
      t.longestCost = Math.max(t.longestCost as number, plan.longestCost)
      for (const [name, ms] of Object.entries(plan.ms)) t[name] = ((t[name] as number) ?? 0) + ms
      timings.set(kind, t)
    }
    if (flag('--arrive')) {
      const laid = data.roads.filter(r => r.arrives && r.arrives !== 'arrival')
      const a = arrivals.get(kind) ?? { kind, worlds: 0, laid: 0, coast: 0, join: 0, viewpoint: 0, meadow: 0, loop: 0, circuit: 0, served: 0, possible: 0, fewest: 99, underFour: 0, saddles: 0, buildMs: 0 }
      a.worlds++
      a.laid += laid.length
      for (const r of laid) if (r.arrives && r.arrives !== 'arrival') a[r.arrives]++
      // A loop serves two directions with one road.
      const served = laid.length + laid.filter(r => r.arrives === 'loop').length
      a.possible += data.layout.routeAnchors.length - 1 - (data.layout.spillway ? 1 : 0)
      a.served += served
      a.fewest = Math.min(a.fewest, served)
      if (served < 4) a.underFour++
      for (const r of data.roadRefusals ?? []) {
        const key = `${kind}: ${r.why}`
        const t = refusals.get(key) ?? { n: 0, reachable: 0, furthest: 0 }
        t.n++; t.reachable += r.reachable; t.furthest += r.furthest
        refusals.set(key, t)
      }
      a.saddles += data.roadSaddles?.length ?? 0
      a.buildMs += data.timings.roads ?? 0
      arrivals.set(kind, a)
    }
    const level = params.get('world.lavaAltitude')?.value
    // A dry world keeps its sea setting; a drained one has it sunk below the sea floor.
    const sea = typeof level === 'number' ? level : null
    const ends = roadEnds(data, sea)
    // A strip's outer end that is a pocket at 14 degrees and open at 30: a strip end, not a dead end.
    const stripEnd = (e: RoadEnd) => e.kind === 'ramp' && e.deadEnd && !e.walled
    const dead = ends.filter(e => e.deadEnd && !stripEnd(e))
    const strips = ends.filter(stripEnd)
    // Where the player starts on the surveyed valley: its road leads out of it, so shut in or not it
    // is no dead end. Printed with its hectares so the number stays in view.
    const court = (e: RoadEnd) => !e.joins && e.destination === ARRIVAL_COURT
    /** The ramp or overlook a strip serves: the structure nearest the strip's road. */
    const serves = (e: RoadEnd): string => {
      let best = Infinity, what = 'no structure found'
      for (const site of data.architectures ?? []) for (const p of data.roads[e.road].points) {
        const d = (p.x - site.x) ** 2 + (p.z - site.z) ** 2
        if (d < best) { best = d; what = site.kind }
      }
      return what
    }
    if (mapDir) writeMap(kind, seed, data, sea, ends)
    const summit = data.roadSummit
    if (summit) {
      const t = summits.get(kind) ?? { kind, worlds: 0, laid: 0, atEnd: 0, onSpur: 0, cutM: 0, atLanding: 0, bench: 0, shoulder: 0, hairpin: 0, layby: 0, classicTop: 0, backM: 0, faceM: 0, highestFaceM: 0, fillM: 0, small: 0, refused: 0, view: 0, finishedNotLevel: 0, finishedNoView: 0 }
      t.worlds++
      t.view += summit.view
      const sampler = new HeightSampler(data)
      const held = summitHeld(data, (x, z) => sampler.heightAt(x, z))
      if (summit.refused) {
        if (summit.where === 'classic') t.classicTop++
        else t.refused++
      } else {
        t.laid++
        if (summit.where === 'end') t.atEnd++
        else if (summit.where === 'spur') { t.onSpur++; t.cutM += summit.cut }
        else if (summit.where === 'landing') t.atLanding++
        else {
          if (summit.where === 'shoulder') { t.shoulder++; t.backM += summit.back ?? 0 }
          else if (summit.where === 'hairpin') { t.hairpin++; t.backM += summit.back ?? 0 }
          else if (summit.where === 'layby') { t.layby++; t.backM += summit.back ?? 0 } else t.bench++
          t.faceM += summit.face ?? 0; t.fillM += summit.fill ?? 0; t.highestFaceM = Math.max(t.highestFaceM, summit.face ?? 0)
        }
        if (summit.radius < 16) t.small++
        if (held && held.relief > 1) t.finishedNotLevel++
        if (held && held.view < SUMMIT_VIEW) t.finishedNoView++
      }
      summits.set(kind, t)
      if (!flag('--json')) {
        console.log(`${kind} SUMMIT   seed ${seed} ${summit.refused ? 'CLASSIC TOP (' + summit.refused + ' at the nearest fit, ' + round(summit.back ?? 0) + ' m down the climb; climb and spur laid as classic)' : summit.where === 'hairpin' ? `on the outside of a hairpin ${round(summit.back ?? 0)} m down the climb, the climb above not laid` : summit.where === 'shoulder' ? `on a shoulder ${round(summit.back ?? 0)} m down the climb, the climb above not laid` : summit.where === 'layby' ? `in a lay-by on the road, which ends ${round(summit.back ?? 0)} m down the climb, level for its last 28 m, the climb above not laid` : summit.where === 'bench' ? 'on a bench at the landing, no spur laid' : summit.where === 'landing' ? 'on level ground at the landing, no spur laid' : summit.where === 'spur' ? `on the spur, ${round(summit.cut)} m of it not laid` : 'at the spur end'}: x ${round(summit.x)} z ${round(summit.z)} y ${summit.y.toFixed(1)}, radius ${summit.radius}, cut and fill ${summit.relief.toFixed(1)} m${summit.face !== undefined ? ` (cutFaceM ${summit.face.toFixed(1)}, fill ${(summit.fill ?? 0).toFixed(1)})` : ''}${summit.wall !== undefined ? `, hill side wall ${summit.wall.toFixed(1)} m (the climb's own cutting, not counted)` : ''}${summit.stepFill !== undefined ? `, step where the grading runs out: fill side ${summit.stepFill.toFixed(1)} m, cut side ${(summit.stepCut ?? 0).toFixed(1)} m` : ''}, view ${(summit.view * 100).toFixed(0)}% when chosen` +
          (held ? `; on the finished world relief ${held.relief.toFixed(1)} m${held.relief > 1 ? ' NOT LEVEL' : ''}, view ${(held.view * 100).toFixed(0)}%` : ''))
        // A classic top is not a built place, so nothing above measures it. What a driver has
        // there: the end of the climb as the classic roads grade it, read on the finished world
        // on discs of the road's own half width, of the least place and of a full place.
        const climb = data.roads.find(r => r.kind === 'volcano')
        if (summit.where === 'classic' && climb) {
          const end = climb.points[climb.points.length - 1], back = climb.points[Math.max(0, climb.points.length - 4)]
          const run = Math.hypot(end.x - back.x, end.z - back.z) || 1
          const discs = [9.5, 12, 16].map(r => readDisc((x, z) => sampler.heightAt(x, z), end.x, end.z, r, 0.85, end.y))
          let moved = ''
          if (found) {
            // With --cuts: how far the finished ground stands from the ground the roads pass found.
            const n = data.resolution, c = data.cell, half = data.size / 2
            const worst = [9.5, 16].map(r => {
              let fill = 0, cut = 0
              for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
                if ((i * c - half - end.x) ** 2 + (j * c - half - end.z) ** 2 > r * r) continue
                const d = data.heights[j * n + i] - found[j * n + i]
                if (d > fill) fill = d
                if (-d > cut) cut = -d
              }
              return `within ${r} m fill to ${fill.toFixed(1)} m and cut to ${cut.toFixed(1)} m`
            })
            moved = `; against the ground the roads pass found: ${worst.join(', ')}`
          }
          console.log(`${kind} CLASSIC TOP seed ${seed}: the climb ends at x ${round(end.x)} z ${round(end.z)} y ${end.y.toFixed(1)}, arriving at ${(Math.atan2(Math.abs(end.y - back.y), run) * 180 / Math.PI).toFixed(1)} degrees over its last ${round(run)} m; the ground within 8 m of the end (the road's own flat) varies by ${discs[0].relief.toFixed(1)} m, within 10 m by ${discs[1].relief.toFixed(1)} m, within 14 m by ${discs[2].relief.toFixed(1)} m; open horizon from the end ${(discs[0].view * 100).toFixed(0)}% beyond the flat, ${(discs[1].view * 100).toFixed(0)}% beyond 12 m${moved}`)
        }
        // Why: every point tried down the climb, with the nearest fit at each.
        if (summit.tried && (summit.refused || flag('--ends'))) {
          for (const p of summit.tried) console.log(`${kind} SUMMIT     seed ${seed} ${String(round(p.back)).padStart(4)} m down the climb${p.hairpin ? ' (hairpin)' : p.layby ? ' (lay-by)' : ''}: fill ${p.fill.toFixed(1)} m, cut face ${p.face.toFixed(1)} m, view ${(p.view * 100).toFixed(0)}%, cut stands ${p.lip.toFixed(0)} m off the crater: ${p.why ?? 'TAKEN'}`)
        }
      }
    }
    // A walled apron: was it the placer's check, or the ground after it?
    const checks = data.roadApronChecks
    if (checks && !flag('--json')) {
      const again = pocketFlood(data, data.settings.dry === 0 ? SEA_LEVEL : null)
      for (const e of ends) {
        if (e.kind !== 'ramp' || !e.walled) continue
        const c = checks.find(q => Math.hypot(q.x - e.x, q.z - e.z) < 6)
        console.log(c
          ? `${kind} APRON    seed ${seed} road ${e.road} at x ${round(e.x)} z ${round(e.z)}: the placer's check said ${c.walled ? 'walled' : 'open'} when it laid the strip (after ${c.rounds} rounds of placing afresh), and says ${again.walled(c, c.dx, c.dz, c.back) ? 'walled' : 'open'} on the finished world`
          : `${kind} APRON    seed ${seed} road ${e.road} at x ${round(e.x)} z ${round(e.z)}: no strip of the placer's ends here`)
      }
    }
    row.worlds++
    row.roads += data.roads.length
    row.openEnds += ends.length
    row.joined += ends.filter(e => e.joins).length
    row.atPlace += ends.filter(e => !e.joins && e.destination).length
    row.openGround += ends.filter(e => !e.joins && !e.destination && !e.pocket).length
    row.deadEnds += dead.length
    row.stripEnds += strips.length
    row.drowned += ends.filter(e => e.drowned).length
    row.walled += dead.filter(e => e.walled).length
    if (dead.length) row.worldsWithDeadEnd++
    if (dead.some(e => e.walled)) row.worldsWithWalled++
    for (const e of ends) {
      if (e.joins) continue
      const o = origin(e)
      const tally = byOrigin.get(o) ?? { ends: 0, place: 0, dead: 0, strip: 0, walled: 0 }
      tally.ends++
      if (e.destination) tally.place++
      if (stripEnd(e)) tally.strip++
      else if (e.deadEnd) tally.dead++
      if (e.walled) tally.walled++
      byOrigin.set(o, tally)
    }
    for (const e of dead) {
      if (!worstEnd || e.area < worstEnd.end.area || (e.area === worstEnd.end.area && e.wall > worstEnd.end.wall)) worstEnd = { seed, end: e }
    }
    if (flag('--json')) {
      console.log(JSON.stringify({ kind, seed, size: data.size, roads: data.roads.length, ends }))
    } else if (flag('--ends')) {
      for (const e of ends) {
        if (!e.joins) console.log(`${kind} ${e.walled ? 'WALLED  ' : stripEnd(e) ? 'STRIP END' : e.deadEnd ? 'DEAD END' : court(e) ? 'ARRIVAL COURT, not counted' : e.destination ? 'place   ' : 'open    '} ${show(seed, e)}${stripEnd(e) ? ', serves a ' + serves(e) : ''}`)
      }
    } else {
      for (const e of ends) if (court(e)) console.log(`${kind} ARRIVAL COURT, not counted ${show(seed, e)}`)
      for (const e of dead) console.log(`${kind} ${e.walled ? 'WALLED  ' : 'DEAD END'} ${show(seed, e)}`)
      for (const e of strips) console.log(`${kind} STRIP END ${show(seed, e)}, serves a ${serves(e)}`)
    }
  }
  table.push(row)
  worst.push(worstEnd ? `${kind}: tightest pocket is ${show(worstEnd.seed, worstEnd.end)}` : `${kind}: no dead ends`)
  for (const [o, t] of [...byOrigin].sort()) {
    origins.push({ kind, origin: o, unjoinedEnds: t.ends, atPlace: t.place, deadEnds: t.dead, stripEnds: t.strip, walled: t.walled })
  }
}

if (!flag('--json')) {
  console.log(`\nSeeds: ${seeds.join(', ')}`)
  console.table(table)
  console.table(origins)
  console.log('WARM figures: many worlds in one process, and the first kinds of the run are the least warm. For what a player pays (one world, fresh process) run tools/road-pass-cold.ts. The roads pass, mean a world, ms on the clock: searches run by the outer road planner, their time, lattice points settled (thousands), longestCost (not a mean: the dearest search cost any laid road of the kind ends at, in metres of cost, which a limit on the search must stay above), then every stage of the pass in order (trunk roads, the planner from lattice to notes or the classic approaches, hill roads, banks, flatten, turnouts). The stages sum to the pass.')
  console.table([...timings.values()].map(t => Object.fromEntries(Object.entries(t).filter(([k]) => k !== 'at').map(([k, v]) => [k, typeof v === 'number' && k !== 'worlds' && k !== 'longestCost' ? +(v / (t.worlds as number)).toFixed(1) : typeof v === 'number' ? Math.round(v) : v]))))
  if (summits.size) {
    console.log('The summit place. atEnd: at the spur\'s end. onSpur: back along the spur, with meanCutM of spur not laid. atLanding: on level ground at the landing, no spur laid. bench: on a bench cut at the landing, no spur laid. shoulder: on a bench beside the climb lower down, the climb above it not laid. hairpin: the same on the outside of a switchback corner. layby: on the road itself, 3 m to the view side, the road level through it and ending at its far edge (its cut and fill are the ground beyond the road\'s own flat). meanBackM: how far down the climb, over shoulders, hairpins and lay-bys. meanFaceM, highestFaceM and meanFillM are over benches, shoulders, hairpins and lay-bys: the cut face behind and the fill at the outer edge (m). small: a 12 m disc (every bench, shoulder, hairpin and lay-by is one). classicTop: no place fits within 120 m of road below the landing, so the climb and spur are laid as the classic roads lay them, with a line for every point tried. refused: a summit with nothing laid at all (none by the present rule); the reasons are in the refusals table below. view is the mean share of the circumference open when chosen. finishedNotLevel and finishedNoView: laid places that read over 1 m out of level, or under a quarter open, on the finished world: what the test fails on.')
    console.table([...summits.values()].map(({ cutM, faceM, fillM, backM, ...t }) => ({ ...t, meanCutM: t.onSpur ? Math.round(cutM / t.onSpur) : 0, meanBackM: t.shoulder + t.hairpin + t.layby ? Math.round(backM / (t.shoulder + t.hairpin + t.layby)) : 0, meanFaceM: t.bench + t.shoulder + t.hairpin + t.layby ? +(faceM / (t.bench + t.shoulder + t.hairpin + t.layby)).toFixed(1) : 0, highestFaceM: +t.highestFaceM.toFixed(1), meanFillM: t.bench + t.shoulder + t.hairpin + t.layby ? +(fillM / (t.bench + t.shoulder + t.hairpin + t.layby)).toFixed(1) : 0, view: +(t.view / t.worlds).toFixed(2) })))
  }
  if (arrivals.size) {
    console.log('Outer roads laid. served: directions with a road (a loop serves two). possible: seven a world, less the one the outflow takes. fewest: on the worst world. underFour: worlds with under four served. buildMs: the roads pass, summed over the worlds.')
    console.table([...arrivals.values()].map(a => ({ ...a, servedPerWorld: +(a.served / a.worlds).toFixed(1), buildMs: Math.round(a.buildMs) })))
    console.log('Directions left without a road, by reason, with the mean ground the search reached (ha) and how far out it got (m):')
    console.table([...refusals].sort().map(([reason, t]) => ({ reason, directions: t.n, reachableHa: +(t.reachable / t.n).toFixed(1), furthestM: Math.round(t.furthest / t.n) })))
  }
  for (const line of worst) console.log(line)
}
await Promise.all(pending)
