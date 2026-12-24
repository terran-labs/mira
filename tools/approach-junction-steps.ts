/**
 * Does a road laid by a later pass meet the road network at the network's height? (#1060)
 *
 * The roads pass lays the network. Later passes add roads of their own on the finished ground:
 * the monument's approach (monumentLayout.ts, graded by gradeRampRoad in architectureLayout.ts),
 * launch ramps and their landing strips, and whatever else pushes onto data.roads. On
 * 24 December 2026 a monument approach on Alpine seed 894493 met the valley road with a 3 to 5 m
 * step: neighbouring road cells 42 degrees apart where a Buggy stands on 14.
 *
 * This builds each world with the passes run one at a time, notes which pass added which road,
 * and walks every road the roads pass did not lay: along its centreline and 6 m either side of it
 * (where the wheels go), a metre at a time on the finished surface, reading the slope over 4 m
 * (one cell). One JUNCTION line a road: the steepest step within 40 m of each end and over the
 * whole road, and for the road's first end how far the network road it leaves stands under the
 * ground the roads pass found 21 m up the approach (the depth of the cutting the approach must
 * come out of; a fill reads negative). For a monument approach a MOUTH line follows: the junction
 * it was given, the step the planner worked out for it, the faces left beside its mouth, whether
 * the nearest, cheapest junction was passed over and what that cost in length, and what the
 * monument pass itself did: its deepest cut and fill on the approach's centre line and how many
 * cells of a network road's flat it moved (none, if the fix holds). Then a LATER line for every
 * later pass that moved a cell of a network road's flat or the ground on the approach's centre
 * line, so a move is charged to the pass that made it. Then a table a kind.
 *
 *   npx tsx tools/approach-junction-steps.ts                         Alpine, the 12 census seeds
 *   npx tsx tools/approach-junction-steps.ts --kinds alpine,volcanic --seeds 349433,894493
 *   npx tsx tools/approach-junction-steps.ts --set=terrain.alpineGeomorph:2
 *   npx tsx tools/approach-junction-steps.ts --all                   every kind
 *   npx tsx tools/approach-junction-steps.ts --seeds 349433 --cells
 *     a CELL line for every cell of a network road's flat that any pass from the monument pass on
 *     moved: where, its height before and after, and the pass. Where a cave is the cause it also
 *     says what a wheel stands on there (terrainInsets.ts): the height of the hill the cave kept
 *     over the point, how many of the four terrain cells round the point the cave draws itself
 *     (its copy of the hill, with its own collider; a cell it does not draw is the lowered grid,
 *     open to the sky), and whether the point is over the cavity
 *   npx tsx tools/approach-junction-steps.ts --seeds 2024 --profile 160
 *     the approach's centre line every 4 m for that many metres: the ground before the roads
 *     pass, before the monument pass, after it, and finished, with the distance to a network road
 *
 * Worlds are built as the lobby builds them (applyPlanet with fresh). A report, not a check.
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { insetHoleCells, insetRoofAt, underInsetRoof } from '../src/world/terrain/terrainInsets'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = arg('--seeds')?.split(',').map(Number).filter(Number.isFinite) ?? [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const kinds = process.argv.includes('--all') ? PLANETS.map(p => p.id) : (arg('--kinds') ?? 'alpine').split(',')
const listCells = process.argv.includes('--cells')
const profileTo = Number(arg('--profile') ?? 0)
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
/** What a Buggy stands on, degrees (the figure the road end classifier floods at). */
const STAND_DEG = 14
const BASE = 4
const deg = (rise: number, run: number) => Math.atan2(Math.abs(rise), run) * 180 / Math.PI

const table: Record<string, string | number>[] = []
for (const kind of kinds) {
  const row = { kind, worlds: 0, laterRoads: 0, monumentApproaches: 0, monumentJoinsOverStand: 0, worstMonumentJoinDeg: 0, joinsMoved: 0, deepJoins: 0, steepJoins: 0, flatsTouched: 0, flatsMovedLater: 0, endsOverStand: 0, roadsOverStandAnywhere: 0, worstEndDeg: 0, worstAt: '' }
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    let natural: Float32Array | null = null
    // The ground and the road distances as the monument pass found them.
    let beforeMonument: Float32Array | null = null, netBefore: Float32Array | null = null
    // The ground after the monument pass and after every pass that follows it, in order.
    const after: { pass: string; heights: Float32Array }[] = []
    const laidBy: string[] = []
    const passes = defaultPasses().map(pass => ({
      name: pass.name,
      run(data: TerrainData) {
        if (pass.name === 'roads') natural = data.heights.slice()
        if (pass.name === 'monument') { beforeMonument = data.heights.slice(); netBefore = data.roadDist.slice() }
        pass.run(data)
        if (beforeMonument) after.push({ pass: pass.name, heights: data.heights.slice() })
        while (laidBy.length < data.roads.length) laidBy.push(pass.name)
      },
    }))
    const data = generateTerrain(seed, currentTerrainSettings(), { passes })
    const found = natural as Float32Array | null
    const wasGround = beforeMonument as Float32Array | null, wasNet = netBefore as Float32Array | null
    const sampler = new HeightSampler(data)
    const n = data.resolution, c = data.cell, half = data.size / 2
    const before = (x: number, z: number) => {
      if (!found) return NaN
      const fx = Math.min(n - 1.001, Math.max(0, (x + half) / c)), fz = Math.min(n - 1.001, Math.max(0, (z + half) / c))
      const i = Math.floor(fx), j = Math.floor(fz), u = fx - i, w = fz - j, k = j * n + i
      return (found[k] * (1 - u) + found[k + 1] * u) * (1 - w) + (found[k + n] * (1 - u) + found[k + n + 1] * u) * w
    }
    row.worlds++
    data.roads.forEach((road, index) => {
      if (laidBy[index] === 'roads' || road.points.length < 3) return
      row.laterRoads++
      const monument = laidBy[index] === 'monument'
      if (monument) row.monumentApproaches++
      // The road as a line a metre at a time, with the way it runs.
      const line: { x: number; z: number; tx: number; tz: number; s: number }[] = []
      let s = 0
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1], b = road.points[i]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        if (len < 1e-6) continue
        const tx = (b.x - a.x) / len, tz = (b.z - a.z) / len
        for (let d = 0; d < len; d += 1) line.push({ x: a.x + tx * d, z: a.z + tz * d, tx, tz, s: s + d })
        s += len
      }
      const length = s
      // The steepest 4 m step on three lines: the centre and the wheels 6 m either side.
      const steepest = (from: number, to: number) => {
        let worst = 0, at = line[0], side = 0
        for (let i = 0; i + BASE < line.length; i++) {
          const p = line[i], q = line[i + BASE]
          if (p.s < from || q.s > to) continue
          for (const off of [0, 6, -6]) {
            const a = sampler.heightAt(p.x - p.tz * off, p.z + p.tx * off), b = sampler.heightAt(q.x - q.tz * off, q.z + q.tx * off)
            const slope = deg(b - a, Math.hypot(q.x - p.x, q.z - p.z))
            if (slope > worst) { worst = slope; at = p; side = off }
          }
        }
        return { worst, at, side }
      }
      const first = steepest(0, 40), last = steepest(length - 40, length), whole = steepest(0, length)
      const p0 = road.points[0], up = line[Math.min(line.length - 1, 21)]
      const cutting = before(up.x, up.z) - sampler.heightAt(p0.x, p0.z)
      const show = (e: { worst: number; at: { x: number; z: number; s: number }; side: number }) => `${e.worst.toFixed(1)} degrees${e.worst > STAND_DEG ? ' OVER' : ''} at ${Math.round(e.at.s)} m along (x ${Math.round(e.at.x)} z ${Math.round(e.at.z)}${e.side ? `, ${Math.abs(e.side)} m ${e.side > 0 ? 'right' : 'left'} of centre` : ''})`
      console.log(`${kind} JUNCTION seed ${seed} road ${index} (${road.kind}${road.surface ? ', ' + road.surface : ''}, laid by ${laidBy[index]}): ${Math.round(length)} m long from x ${Math.round(p0.x)} z ${Math.round(p0.z)} y ${sampler.heightAt(p0.x, p0.z).toFixed(1)}; steepest 4 m step in its first 40 m ${show(first)}; in its last 40 m ${show(last)}; anywhere ${show(whole)}; the road it leaves stands ${cutting.toFixed(1)} m under the ground the roads pass found 21 m up it`)
      if (monument) {
        if (first.worst > STAND_DEG) row.monumentJoinsOverStand++
        row.worstMonumentJoinDeg = Math.max(row.worstMonumentJoinDeg, +first.worst.toFixed(1))
      }
      if (monument && wasGround && wasNet && after.length) {
        // What each pass from the monument pass on did, read against the pass before it: to the
        // ground on the approach's centre line, and to the cells of a network road's flat.
        const centre = [...new Map(line.map(q => [Math.round((q.z + half) / c) * n + Math.round((q.x + half) / c), q.s] as [number, number])).entries()]
        const xz = (k: number) => `x ${Math.round((k % n) * c - half)} z ${Math.round(Math.floor(k / n) * c - half)}`
        // What a wheel stands on at a grid point a cave lowered, on the finished world.
        const drawn = listCells ? insetHoleCells(data) : null
        const under = (k: number) => {
          const col = k % n, rowAt = Math.floor(k / n), x = col * c - half, z = rowAt * c - half
          const roof = insetRoofAt(data, x, z)
          if (roof !== roof) return ''
          let own = 0, round = 0
          for (const [dc, dr] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
            const cc = col + dc, cr = rowAt + dr
            if (cc < 0 || cr < 0 || cc >= n - 1 || cr >= n - 1) continue
            round++
            if (drawn && drawn[cr * (n - 1) + cc]) own++
          }
          return `; the hill a cave kept over it stands at ${roof.toFixed(2)}, the cave draws ${own} of the ${round} cells round it${own < round ? ' (the rest is the lowered grid, open)' : ''}${underInsetRoof(data, x, z) ? ', over the cavity' : ''}`
        }
        const deeds = after.map((step, at) => {
          const was = at ? after[at - 1].heights : wasGround, now = step.heights
          let cut = 0, cutAt = 0, fill = 0, fillAt = 0
          for (const [k, along] of centre) {
            const d = was[k] - now[k]
            if (d > cut) { cut = d; cutAt = along }
            if (-d > fill) { fill = -d; fillAt = along }
          }
          let touched = 0, most = 0, mostK = -1
          for (let k = 0; k < wasNet.length; k++) {
            if (wasNet[k] > 9.5) continue
            const d = now[k] - was[k]
            if (Math.abs(d) <= 1e-4) continue
            touched++
            if (Math.abs(d) > Math.abs(most)) { most = d; mostK = k }
            if (listCells) console.log(`${kind} CELL     seed ${seed} ${xz(k)}: ${was[k].toFixed(2)} before, ${now[k].toFixed(2)} after the ${step.pass} pass (${d > 0 ? 'raised' : 'lowered'} ${Math.abs(d).toFixed(2)} m; ${wasNet[k].toFixed(1)} m from a network road's centre line${under(k)})`)
          }
          return { pass: step.pass, cut, cutAt, fill, fillAt, touched, most, mostK, was, now }
        })
        const own = deeds[0]
        const j = data.monumentJoin
        console.log(`${kind} MOUTH    seed ${seed} road ${index}: ${j ? `junction at x ${Math.round(j.x)} z ${Math.round(j.z)}, the ground it sets out across stands ${j.depth.toFixed(1)} m from the approach${j.deep ? ' (DEEP: no drivable junction in reach is shallower)' : ''}; the planner worked out a steepest step of ${j.step.toFixed(1)} degrees${j.steep ? ' (STEEP: no junction in reach was drivable as worked out, nearest and cheapest kept)' : ''}; beside the mouth the tallest cut face is ${j.face.toFixed(1)} m and the deepest fill ${j.fill.toFixed(1)} m${j.passed ? `; the nearest, cheapest junction stood in ${j.passed.depth.toFixed(1)} m with a step of ${j.passed.step.toFixed(1)} degrees and was passed over: junction moved ${Math.round(j.passed.moved)} m, approach ${Math.round(j.passed.longer)} m longer` : '; nearest, cheapest junction kept'}` : 'no junction record (the build is before the fix)'}; on the approach's centre line the monument pass itself cut up to ${own.cut.toFixed(1)} m (at ${Math.round(own.cutAt)} m along) and filled up to ${own.fill.toFixed(1)} m (at ${Math.round(own.fillAt)} m); cells of a network road's flat the monument pass moved: ${own.touched}${own.touched ? ` (most ${own.most.toFixed(2)} m at ${xz(own.mostK)})` : ''}`)
        if (own.touched) row.flatsTouched++
        if (j?.deep) row.deepJoins++
        if (j?.steep) row.steepJoins++
        if (j?.passed) row.joinsMoved++
        let later = false
        for (const deed of deeds.slice(1)) {
          if (!deed.touched && deed.cut < 0.05 && deed.fill < 0.05) continue
          if (deed.touched) later = true
          console.log(`${kind} LATER    seed ${seed} the ${deed.pass} pass: moved ${deed.touched} cells of a network road's flat${deed.touched ? ` (most ${deed.most.toFixed(2)} m at ${xz(deed.mostK)}, ${deed.was[deed.mostK].toFixed(1)} to ${deed.now[deed.mostK].toFixed(1)})` : ''}; on the approach's centre line it lowered the ground by up to ${deed.cut.toFixed(1)} m (at ${Math.round(deed.cutAt)} m along) and raised it by up to ${deed.fill.toFixed(1)} m (at ${Math.round(deed.fillAt)} m)`)
        }
        if (later) row.flatsMovedLater++
        if (profileTo > 0 && found) {
          const afterMonument = after[0].heights
          const rows: Record<string, string | number>[] = []
          for (const q of line) {
            if (q.s > profileTo) break
            if (Math.round(q.s) % 4) continue
            const k = Math.round((q.z + half) / c) * n + Math.round((q.x + half) / c)
            rows.push({
              alongM: Math.round(q.s), x: Math.round(q.x), z: Math.round(q.z), beforeRoads: +found[k].toFixed(1), beforeMonument: +wasGround[k].toFixed(1),
              afterMonument: +afterMonument[k].toFixed(1), finished: +data.heights[k].toFixed(1), networkRoadM: +wasNet[k].toFixed(1),
            })
          }
          console.log(`${kind} seed ${seed} road ${index}, the approach's centre line (heights at the nearest cell; networkRoadM is the distance to a network road's centre line before the monument pass, 64 and over meaning none near):`)
          console.table(rows)
        }
      }
      for (const end of [first, last]) {
        if (end.worst > STAND_DEG) row.endsOverStand++
        if (end.worst > row.worstEndDeg) { row.worstEndDeg = +end.worst.toFixed(1); row.worstAt = `seed ${seed} road ${index} x ${Math.round(end.at.x)} z ${Math.round(end.at.z)}` }
      }
      if (whole.worst > STAND_DEG) row.roadsOverStandAnywhere++
    })
  }
  table.push(row)
}
console.log(`\nSeeds: ${seeds.join(', ')}. laterRoads: roads no roads pass laid (launch ramps and landing strips among them, which are meant to end at a lip). monumentJoinsOverStand: monument approaches whose first 40 m from the network road has a 4 m step over ${STAND_DEG} degrees, the fault of #1060. joinsMoved: approaches that did not take the nearest, cheapest junction, for its step or for a cutting deeper than 9 m. deepJoins: approaches whose junction stands in a cutting deeper than 9 m, no drivable junction in reach being shallower. steepJoins: approaches for which no junction in reach was drivable as the planner worked it out. flatsTouched: worlds where the monument pass moved a cell of a network road's flat (must be 0). flatsMovedLater: worlds where a pass after it did (the LATER lines say which). endsOverStand: ends of those roads (two a road) with a 4 m step over ${STAND_DEG} degrees within 40 m. roadsOverStandAnywhere: roads with such a step anywhere along them.`)
console.table(table)
