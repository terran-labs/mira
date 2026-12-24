/**
 * One-off for the classic roads' removal (#1009): where the monument, its straight approach and
 * an outer approach stood on the eight saved Alpine worlds of
 * tests/world/alpine-saved-versions.test.ts before roads that arrive, and where the monument
 * stands with them.
 *
 * After the removal no code can compute the old places, and the saved worlds test must hold a
 * vehicle saved at each of them (the old monument site, the old road, and inside the new
 * monument's footprint). This prints them as a constant for that test. It runs only on a commit
 * that still has terrain.roadArrivals, and the removal deletes it.
 *
 *   npx tsx tools/saved-world-old-places.ts
 *
 * Worlds are built exactly as the test builds them: default terrain settings, Alpine kind and
 * look, the Ascent on, relief 0 to 3, seeds 1 and 373048.
 */
import { generateTerrain } from '../src/world/terrain/generate'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../src/world/terrain/settings'

const SAVED: ReadonlyArray<[seed: number, relief: number]> = [[1, 0], [1, 1], [1, 2], [1, 3], [373048, 0], [373048, 1], [373048, 2], [373048, 3]]
const r = (v: number) => Math.round(v * 10) / 10
const xz = (p: { x: number; z: number } | undefined) => p ? `[${r(p.x)}, ${r(p.z)}]` : 'null'

console.log('// [seed, relief, old monument site, middle of the old straight approach, middle of an old outer approach]')
console.log('const OLD_PLACES = [')
const notes: string[] = []
for (const [seed, relief] of SAVED) {
  const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: relief }
  const old = generateTerrain(seed, { ...settings, roadArrivals: 0 })
  const now = generateTerrain(seed, { ...settings, roadArrivals: 1 })
  const approach = old.monumentJoin ? old.roads[old.monumentJoin.road] : undefined
  // An outer approach of the classic roads: a plain open road after the trunk roads (climb, spur,
  // foot ring) that is not the monument's own.
  const outer = old.roads.find((road, i) => i > 2 && road.kind === 'plain' && !road.closed && road !== approach)
  const mid = (road: typeof approach) => road ? road.points[road.points.length >> 1] : undefined
  console.log(`  [${seed}, ${relief}, ${xz(old.monument ?? undefined)}, ${xz(mid(approach))}, ${xz(mid(outer))}],`)
  const a = old.monument, b = now.monument
  notes.push(`seed ${seed} relief ${relief}: monument ${a ? `was at x ${r(a.x)} z ${r(a.z)} (radius ${a.radius})` : 'had none'}, ${b ? `now at x ${r(b.x)} z ${r(b.z)} (radius ${b.radius})` : 'has none'}` +
    `${a && b ? `, moved ${r(Math.hypot(b.x - a.x, b.z - a.z))} m` : ''}; old approach ${approach ? `${(approach.points.length - 1) * 4} m` : 'none'}; new road ${now.monumentRoad && now.monumentRoad.road >= 0 ? `${(now.roads[now.monumentRoad.road].points.length - 1) * 4} m` : 'none'}; old roads ${old.roads.length}, new ${now.roads.length}`)
}
console.log('] as const')
for (const line of notes) console.log(line)
