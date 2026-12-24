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
 * it was given, the faces left beside its mouth, whether a deeper first choice was passed over and
 * what that cost in length, the approach's own deepest cut and fill, and how many cells of a
 * network road's flat the monument pass moved (none, if the fix holds). Then a table a kind.
 *
 *   npx tsx tools/approach-junction-steps.ts                         Alpine, the 12 census seeds
 *   npx tsx tools/approach-junction-steps.ts --kinds alpine,volcanic --seeds 349433,894493
 *   npx tsx tools/approach-junction-steps.ts --set=terrain.alpineGeomorph:2
 *   npx tsx tools/approach-junction-steps.ts --all                   every kind
 *
 * Worlds are built as the lobby builds them (applyPlanet with fresh). A report, not a check.
 */
import { params } from '../shared/params'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { defaultPasses, generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = arg('--seeds')?.split(',').map(Number).filter(Number.isFinite) ?? [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const kinds = process.argv.includes('--all') ? PLANETS.map(p => p.id) : (arg('--kinds') ?? 'alpine').split(',')
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
/** What a Buggy stands on, degrees (the figure the road end classifier floods at). */
const STAND_DEG = 14
const BASE = 4
const deg = (rise: number, run: number) => Math.atan2(Math.abs(rise), run) * 180 / Math.PI

const table: Record<string, string | number>[] = []
for (const kind of kinds) {
  const row = { kind, worlds: 0, laterRoads: 0, monumentApproaches: 0, monumentJoinsOverStand: 0, worstMonumentJoinDeg: 0, joinsMoved: 0, deepJoins: 0, flatsTouched: 0, endsOverStand: 0, roadsOverStandAnywhere: 0, worstEndDeg: 0, worstAt: '' }
  for (const seed of seeds) {
    applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
    for (const [id, value] of sets) params.set(id, value)
    let natural: Float32Array | null = null
    // The ground and the road distances as the monument pass found them.
    let beforeMonument: Float32Array | null = null, netBefore: Float32Array | null = null
    const laidBy: string[] = []
    const passes = defaultPasses().map(pass => ({
      name: pass.name,
      run(data: TerrainData) {
        if (pass.name === 'roads') natural = data.heights.slice()
        if (pass.name === 'monument') { beforeMonument = data.heights.slice(); netBefore = data.roadDist.slice() }
        pass.run(data)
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
      if (monument && wasGround && wasNet) {
        // The junction it was given, the approach's own deepest cut and fill, and whether the
        // monument pass moved any cell of a network road's flat.
        let cut = 0, fill = 0, cutAt = 0
        for (const q of line) {
          const k = Math.round((q.z + half) / c) * n + Math.round((q.x + half) / c)
          const d = wasGround[k] - sampler.heightAt(q.x, q.z)
          if (d > cut) { cut = d; cutAt = q.s }
          if (-d > fill) fill = -d
        }
        let touched = 0, most = 0
        for (let k = 0; k < wasNet.length; k++) {
          if (wasNet[k] > 9.5) continue
          const d = Math.abs(data.heights[k] - wasGround[k])
          if (d > 1e-4) { touched++; most = Math.max(most, d) }
        }
        const j = data.monumentJoin
        console.log(`${kind} MOUTH    seed ${seed} road ${index}: ${j ? `junction at x ${Math.round(j.x)} z ${Math.round(j.z)}, the ground it sets out across stands ${j.depth.toFixed(1)} m from the network road${j.deep ? ' (DEEP: no shallower junction in reach, first choice kept)' : ''}; beside the mouth the tallest cut face is ${j.face.toFixed(1)} m and the deepest fill ${j.fill.toFixed(1)} m${j.passed ? `; the first choice stood in ${j.passed.depth.toFixed(1)} m and was passed over: junction moved ${Math.round(j.passed.moved)} m, approach ${Math.round(j.passed.longer)} m longer` : '; first choice kept'}` : 'no junction record (the build is before the fix)'}; along the approach the deepest cut is ${cut.toFixed(1)} m at ${Math.round(cutAt)} m and the deepest fill ${fill.toFixed(1)} m; network road flat cells the monument pass moved: ${touched}${touched ? ` (by up to ${most.toFixed(2)} m)` : ''}`)
        if (touched) row.flatsTouched++
        if (j?.deep) row.deepJoins++
        if (j?.passed) row.joinsMoved++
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
console.log(`\nSeeds: ${seeds.join(', ')}. laterRoads: roads no roads pass laid (launch ramps and landing strips among them, which are meant to end at a lip). monumentJoinsOverStand: monument approaches whose first 40 m from the network road has a 4 m step over ${STAND_DEG} degrees, the fault of #1060. joinsMoved: approaches whose junction was moved out of a cutting deeper than 9 m. deepJoins: approaches with no shallower junction in reach. flatsTouched: worlds where the monument pass moved a cell of a network road's flat (must be 0). endsOverStand: ends of those roads (two a road) with a 4 m step over ${STAND_DEG} degrees within 40 m. roadsOverStandAnywhere: roads with such a step anywhere along them.`)
console.table(table)
