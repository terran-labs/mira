/**
 * Which pass moved the ground round a road end (#1009).
 *
 * The ramp placer tests each strip's open end on the ground as it stands when ramps are placed.
 * Six passes run after it. On 24 December 2026 one Alpine strip (seed 894493 on the glaciated
 * ground) read open to the placer and walled on the finished world. This builds one world with
 * the passes run one at a time and, after each, prints how far the ground within --reach metres
 * of a point has moved since the pass before, and what the placer's own check makes of the
 * nearest strip it laid. The pass after which the heights move and the verdict turns is the one.
 *
 *   npx tsx tools/road-apron-trace.ts --kind alpine --seed 894493 --at=-742,524 \
 *     --set=terrain.alpineGeomorph:2
 *   npx tsx tools/road-apron-trace.ts --kind obsidian --seed 271828 --at=120,-300 --reach 120
 *
 * Roads that arrive are always on (the check only exists with them). It runs the core pass list
 * (defaultPasses), which is what every kind builds from today. A report, not a check.
 */
import { params } from '../shared/params'
import { applyPlanet } from '../src/world/planets'
import { defaultPasses, generateTerrain, SEA_LEVEL, type TerrainData } from '../src/world/terrain/generate'
import { pocketFlood } from '../src/world/terrain/roadEnds'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const kind = arg('--kind') ?? 'alpine'
const seed = Number(arg('--seed') ?? 894493)
const at = (process.argv.find(a => a.startsWith('--at='))?.slice(5) ?? '0,0').split(',').map(Number)
const reach = Number(arg('--reach') ?? 80)
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })

applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
for (const [id, value] of sets) params.set(id, value)

let last: Float32Array | null = null
const rows: Record<string, string | number>[] = []
function probe(name: string, data: TerrainData): void {
  const { heights, resolution: n, cell: c } = data
  const half = data.size / 2
  const i0 = Math.max(0, Math.floor((at[0] - reach + half) / c)), i1 = Math.min(n - 1, Math.ceil((at[0] + reach + half) / c))
  const j0 = Math.max(0, Math.floor((at[1] - reach + half) / c)), j1 = Math.min(n - 1, Math.ceil((at[1] + reach + half) / c))
  let cells = 0, sum = 0, moved = 0, most = 0, mostAt = '', lowered = 0, raised = 0
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = i * c - half, z = j * c - half
    if (Math.hypot(x - at[0], z - at[1]) > reach) continue
    const k = j * n + i
    cells++
    sum += heights[k]
    if (!last) continue
    const d = heights[k] - last[k]
    if (Math.abs(d) > 0.25) { moved++; if (d < 0) lowered++; else raised++ }
    if (Math.abs(d) > Math.abs(most)) { most = d; mostAt = `x ${Math.round(x)} z ${Math.round(z)}` }
  }
  // The placer's check on the strip nearest the point, on the ground as it stands now.
  let verdict = 'no strip yet'
  const strip = (data.roadApronChecks ?? []).reduce<{ d: number; c: NonNullable<TerrainData['roadApronChecks']>[number] } | null>((best, check) => {
    const d = Math.hypot(check.x - at[0], check.z - at[1])
    return !best || d < best.d ? { d, c: check } : best
  }, null)
  if (strip) {
    // The placer reads the sea from the generation settings: dry worlds have none.
    const flood = pocketFlood(data, data.settings.dry === 0 ? SEA_LEVEL : null)
    verdict = `${flood.walled(strip.c, strip.c.dx, strip.c.dz, strip.c.back) ? 'WALLED' : 'open'} (strip end ${strip.d.toFixed(0)} m from the point)`
  }
  rows.push({
    after: name, meanHeight: +(sum / Math.max(1, cells)).toFixed(2), cellsMovedOver25cm: moved, lowered, raised,
    largestMoveM: +most.toFixed(2), largestAt: mostAt, placerCheck: verdict,
  })
  last = heights.slice()
}

const passes = defaultPasses().map(pass => ({ name: pass.name, run(data: TerrainData) { pass.run(data); probe(pass.name, data) } }))
generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 }, { passes })
console.log(`${kind} seed ${seed}, ground within ${reach} m of x ${at[0]} z ${at[1]}, after each pass (moves are against the pass before):`)
console.table(rows)
