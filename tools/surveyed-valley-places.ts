/**
 * The surveyed Alpine valley (seed 373048) with roads that arrive (#1009): do its surveyed places
 * stand where they stood, and does its approach still end at a wall?
 *
 * The valley's route, ascent, lake, lookout and lakeside start are surveyed along the classic
 * roads (alpineValley.ts, alpineAscent.ts). With roads that arrive and the Ascent on, the trunk
 * roads and the one approach the survey follows are laid as they always were, that approach
 * stops at the arrival point (its outer 128 m, which nothing read and which ended at a wall, is
 * not laid), and the other six outer directions are planned from the ground (roads.ts,
 * surveyApproach). The arrival point is where the player starts on that world, so the approach
 * is the road out of an arrival court and its end is not counted as a dead end. With the pilot
 * alone nothing is built there: the approach is not laid, all seven directions are planned, the
 * route starts on the foot ring and the summit road ends at a built place. The survey
 * is active only on worlds at relief 0, 1 or 2: rooms saved before Sierra and old links. A world
 * made today on this seed is a Sierra world and is not surveyed.
 *
 * For each state (relief 0, 1, 2, each with the ascent on and with the pilot alone) the world is
 * built whole twice, classic and with roads that arrive, and this prints:
 *
 *  - PLACES: each surveyed place, classic against arrive, and how far it moved (it should not):
 *    the route's start, length and point count, the ascent's lake, reveal spur ends, crest and
 *    lookout, the shoulder and spine turnarounds, the frozen shore, the #572 turnout's cavern,
 *    and the ground's height at the #572 turnout and at the arrival point.
 *  - GROUND: the largest change in ground height along the route, and where.
 *  - ROADS: with arrive, the survey's approach (its outer end, its length), every road end the
 *    classifier calls walled, and what the approach's outer end reads: open (over 3 ha reachable
 *    at 14 degrees), a pocket that opens at 30 degrees, or shut in at 30 degrees too.
 *  - VERDICT: one line a state. "the survey stands" needs the ascent (or the pilot's route) found
 *    in both builds and no place moved by more than a centimetre in plan. A place that stands
 *    where it stood on ground that changed height is said so and does not fail the verdict: the
 *    arrival point is expected to, since it now has a turnout. With the pilot alone the route's
 *    end is expected to move and does not fail it either: the classic summit spur ends at a
 *    wall, so that world gets a built summit place and the route ends where the road does
 *    (ruled 24 December 2026). With the Ascent on the spur is kept, since the reveal spur
 *    carries on from its end to the crest.
 *
 * The world built is the Alpine planet's own recipe on this seed, as the ascent and pilot tests
 * build it (tests/world/alpine-ascent.test.ts, alpine-valley-pilot.test.ts): the survey is fitted
 * to that ground. (As first written this built the bare default settings that
 * tests/world/alpine-saved-versions.test.ts pins, a different landscape on which the survey finds
 * no approach in either build, so every verdict it printed on 24 December 2026 was void.)
 *
 * A report, not a check, but it exits 1 where it cannot see what it reports on: the surveyed
 * valley not active, or the route not found on the classic build.
 *
 *   npx tsx tools/surveyed-valley-places.ts                 all six states
 *   npx tsx tools/surveyed-valley-places.ts --relief 1      one relief
 */
import { PLANETS } from '../src/world/planets'
import { alpineAscentActive, ALPINE_VALLEY_START, alpineValleyActive, alpineValleyRoute } from '../src/world/terrain/alpineValley'
import { alpineTurnout } from '../src/world/terrain/alpineTurnout'
import { generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { POCKET_AREA, roadEnds } from '../src/world/terrain/roadEnds'
import { HeightSampler } from '../src/world/terrain/sampler'
import { defaultTerrainSettings, type TerrainSettings } from '../src/world/terrain/settings'

const SEED = 373048
const alpine = PLANETS.find(planet => planet.id === 'alpine')!
// The liquid level the classifier wades to: the recipe's.
const level = alpine.values['world.lavaAltitude']
const sea = typeof level === 'number' ? level : null
/** The recipe's terrain settings over the defaults (as planetMap.ts settingsForRecipe, which draws). */
function recipeSettings(): TerrainSettings {
  const settings = defaultTerrainSettings()
  for (const [id, value] of Object.entries(alpine.values)) {
    if (!id.startsWith('terrain.')) continue
    const key = id.slice('terrain.'.length) as keyof TerrainSettings
    if (key in settings && typeof value === 'number') (settings as unknown as Record<string, number>)[key] = value
  }
  return settings
}
const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const reliefs = arg('--relief') !== undefined ? [Number(arg('--relief'))] : [0, 1, 2]
const at = (p: { x: number; z: number; y?: number } | null | undefined) => p ? `x ${p.x.toFixed(2)} z ${p.z.toFixed(2)}${p.y !== undefined ? ` y ${p.y.toFixed(2)}` : ''}` : 'none'

interface Place { name: string; x: number; z: number; y?: number }

function build(relief: number, ascent: number, roadArrivals: number): TerrainData {
  // The ascent as its test builds it; the pilot alone as its own test does.
  const state = ascent ? { alpineAscent: 1 } : { alpineAscent: 0, alpineGranite: 1, alpineValleyPilot: 1 }
  return generateTerrain(SEED, { ...recipeSettings(), ...state, alpineRelief: relief, roadArrivals })
}

function places(data: TerrainData): { places: Place[]; route: { x: number; y: number; z: number }[]; found: boolean } {
  const sampler = new HeightSampler(data)
  const ascent = alpineAscentActive(data) ? data.alpineAscent : undefined
  const route = ascent ? ascent.route : alpineValleyRoute(data)
  const out: Place[] = []
  const add = (name: string, p: { x: number; z: number; y?: number } | null | undefined) => { if (p) out.push({ name, x: p.x, z: p.z, y: p.y ?? sampler.heightAt(p.x, p.z) }) }
  add('route start', route[0])
  add('route end', route[route.length - 1])
  if (ascent) {
    add('lake', ascent.lake)
    add('reveal spur start', ascent.road.points[0])
    add('reveal spur end', ascent.road.points[ascent.road.points.length - 1])
    add('crest', ascent.crest)
    add('lookout', ascent.lookout)
    add('frozen shore', ascent.frozenShore)
    for (const branch of ascent.branches) add(`${branch.id} turnaround`, branch.turnaround)
  }
  const cavern = data.caverns?.find(candidate => candidate.outletPilot)
  if (cavern) add('#572 turnout cavern', { x: cavern.centreX, z: cavern.centreZ })
  add('ground at the #572 turnout', { x: alpineTurnout.x, z: alpineTurnout.z })
  add('ground at the arrival point', ALPINE_VALLEY_START)
  return { places: out, route, found: route.length >= 2 }
}

/** The road that passes nearest a place: what may have graded the ground there. */
function beside(data: TerrainData, p: { x: number; z: number }): string {
  let best = Infinity, index = -1
  data.roads.forEach((road, i) => { for (const q of road.points) { const d = Math.hypot(q.x - p.x, q.z - p.z); if (d < best) { best = d; index = i } } })
  const turnout = (data.roadTurnouts ?? []).map(t => Math.hypot(t.x - p.x, t.z - p.z) - t.radius).sort((one, two) => one - two)[0]
  if (index < 0) return 'none'
  const road = data.roads[index]
  return `road ${index} (${road.kind}${road.arrives ? ', arrives "' + road.arrives + '"' : ''}) ${best.toFixed(1)} m off${turnout !== undefined && turnout < 30 ? `, a turnout's edge ${turnout.toFixed(1)} m off` : ''}`
}

for (const relief of reliefs) for (const ascent of [1, 0]) {
  const state = `relief ${relief}, ${ascent ? 'ascent on' : 'pilot alone'}`
  const classic = build(relief, ascent, 0), arrive = build(relief, ascent, 1)
  if (!alpineValleyActive(classic)) { console.log(`${state}: TOOL FAULT, the surveyed valley is not active with these settings`); process.exitCode = 1; continue }
  const a = places(classic), b = places(arrive)
  console.log(`\n=== ${state} ===`)
  if (!a.found) {
    console.log(`VERDICT ${state}: TOOL FAULT, the survey's route is not found on the classic build, so this is not the surveyed valley and nothing below would mean anything`)
    process.exitCode = 1
    continue
  }
  console.log(`survey direction: route anchor ${arrive.layout.surveyAnchor ?? 0} (0 means none was found, and the world is planned like any other)`)
  let moved = 0, missing = 0, lifted = 0
  for (const p of a.places) {
    const q = b.places.find(candidate => candidate.name === p.name)
    if (!q) { missing++; console.log(`PLACES ${p.name}: classic ${at(p)}; arrive MISSING`); continue }
    const d = Math.hypot(p.x - q.x, p.z - q.z), dy = Math.abs((p.y ?? 0) - (q.y ?? 0))
    // Ruled 24 December 2026: with the pilot alone the summit spur's walled end is not kept, the
    // world gets a built summit place and the route ends where that road does.
    // And the pilot's classic approach is not laid, so its route starts on the foot ring.
    const ended = !ascent && p.name === 'route end' && !!arrive.roadSummit && !arrive.roadSummit.refused
    const begun = !ascent && p.name === 'route start'
    const ruled = ended || begun
    if (d > 0.01 && !ruled) moved++
    else if (dy > 0.01 && !ruled) lifted++
    console.log(`PLACES ${p.name}: classic ${at(p)}; arrive ${at(q)}; moved ${d.toFixed(3)} m, height ${dy.toFixed(3)} m${begun ? ' MOVED AS RULED (the pilot\'s approach is not laid: the route starts where the foot ring passes nearest the arrival point)' : ended ? ` MOVED AS RULED (the summit road now ends at a built place, ${arrive.roadSummit!.where})` : d > 0.01 ? ' MOVED' : dy > 0.01 ? ` GROUND CHANGED; nearest road there, classic ${beside(classic, p)}; arrive ${beside(arrive, p)}` : ''}`)
  }
  for (const q of b.places) if (!a.places.some(p => p.name === q.name)) console.log(`PLACES ${q.name}: classic none; arrive ${at(q)} NEW`)
  console.log(`PLACES route: classic ${a.route.length} points, ${a.found ? 'found' : 'NOT FOUND'}; arrive ${b.route.length} points, ${b.found ? 'found' : 'NOT FOUND'}`)

  // The ground along the classic route, in both builds.
  const sa = new HeightSampler(classic), sb = new HeightSampler(arrive)
  let worst = 0, worstAt = a.route[0], over = 0
  for (const p of a.route) {
    const d = Math.abs(sa.heightAt(p.x, p.z) - sb.heightAt(p.x, p.z))
    if (d > 0.01) over++
    if (d > worst) { worst = d; worstAt = p }
  }
  console.log(`GROUND along the classic route: largest change ${worst.toFixed(3)} m${worstAt ? ` at ${at({ x: worstAt.x, z: worstAt.z })}` : ''}; ${over} of ${a.route.length} points changed by over a centimetre`)

  // The roads with arrive: the survey's approach and what its outer end reads.
  const ends = roadEnds(arrive, sea)
  const off = (road: TerrainData['roads'][number]) => Math.hypot(road.points[0].x - ALPINE_VALLEY_START.x, road.points[0].z - ALPINE_VALLEY_START.z)
  const index = arrive.roads.findIndex(road => road.kind === 'plain' && road.arrives === 'arrival' && off(road) < 6)
  if (!ascent) {
    console.log(`ROADS the survey's approach: ${index < 0 ? 'not laid, by ruling (the pilot alone: nothing is built at the arrival point, its direction is planned like the rest and the route starts on the foot ring)' : `LAID, road ${index}, against the ruling for the pilot alone`}`)
  } else if (index < 0) {
    // Which it is: no direction was found for the survey, or its classic road was not kept.
    const nearest = arrive.roads.filter(road => road.kind === 'plain' && !road.closed).sort((one, two) => off(one) - off(two))[0]
    console.log(`ROADS the survey's approach: NOT LAID (survey direction ${arrive.layout.surveyAnchor ?? 0}; the outer road whose far end is nearest the arrival point ends ${nearest ? off(nearest).toFixed(1) + ' m from it, arrives "' + (nearest.arrives ?? 'unmarked') + '"' : 'nowhere: there is none'})`)
  } else {
    const road = arrive.roads[index], end = ends.find(e => e.road === index && e.which === 'start')
    console.log(`ROADS the survey's approach: laid, ends at the arrival point (${off(road).toFixed(2)} m from it): road ${index}, ${(road.points.length - 1) * 4} m, outer end ${at(road.points[0])}` + (end
      ? `; that end: ${end.destination ?? 'no named place'}, not counted: reach ${(end.area / 10000).toFixed(2)} ha at 14 degrees and ${(end.areaSteep / 10000).toFixed(2)} ha at 30, ground 40 to 80 m off stands ${end.wall.toFixed(1)} m over it (the player starts here, on the ascent's own apron: a court, not a dead end)`
      : '; the classifier has no reading for that end'))
  }
  for (const [name, world] of [['classic', classic], ['arrive', arrive]] as const) {
    const all = name === 'arrive' ? ends : roadEnds(world, sea)
    const walled = all.filter(e => e.walled)
    console.log(`ROADS ${name}: ${world.roads.length} roads, walled ends ${walled.length}${walled.length ? ': ' + walled.map(e => `road ${e.road}${world.roads[e.road]?.kind === 'rim' ? ' (the summit spur, kept as surveyed)' : ''} ${e.which} at x ${Math.round(e.x)} z ${Math.round(e.z)} (${e.wall.toFixed(1)} m)`).join('; ') : ''}; shut in though named ${all.filter(e => e.shut && !e.walled).map(e => `road ${e.road} ${e.which} ${e.destination ?? ''}`.trim()).join('; ') || 'none'}`)
  }
  const top = arrive.roadSummit
  console.log(`ROADS arrive, the summit: ${!top ? 'no record' : top.refused ? `classic top (${top.refused})` : `a built place, ${top.where}, radius ${top.radius.toFixed(1)} m at ${at(top)}`}; horizon open ${top ? Math.round(top.view * 100) + ' percent' : 'unread'}`)
  const refusals = (arrive.roadRefusals ?? []).map(r => `direction ${r.index}: ${r.why}`)
  console.log(`ROADS arrive, directions without a road: ${refusals.join('; ') || 'none'}`)
  const stands = a.found && b.found && moved === 0 && missing === 0 && (ascent ? index >= 0 : index < 0)
  console.log(`VERDICT ${state}: ${stands ? `the survey stands: its route is found and no place moved${lifted ? `; the ground's height changed by over a centimetre at ${lifted} of them (the lines above say which)` : ''}` : `THE SURVEY MOVED: route ${b.found ? 'found' : 'not found'}, approach ${index >= 0 ? 'laid' : 'not laid'} (${ascent ? 'the Ascent keeps it' : 'the pilot alone does not'}), ${moved} places moved, ${missing} missing`}`)
}
