/**
 * World arch (#993): what can be seen from a world's landing, all round, for a world whose arch does not show.
 *
 *   npx tsx tools/dev/world-arch/site-sight.ts [recipe:seed:bases ...]
 *
 *   npx tsx tools/dev/world-arch/site-sight.ts --survey [--part 1/4] [--list] [--only] [recipe:seed ...]
 * Survey reports misses for review. Add named lobby offers to the sample or use --only to inspect those alone.
 *
 * One SIGHT line every 10 degrees round the landing (0 toward -z, 90 toward +x, as the site test prints them), at the distances a site is wanted at: how many
 * metres over the ground there a thing must stand to show, over the ground between alone and over the
 * base's buildings too, and what stands tallest on the way. A ring's crown stands about 28 m up, so a
 * bearing where every figure is over 28 can show none of it.
 */
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { GROUND_PROFILE } from '../../../src/bots/pilot/ground'
import { drain } from '../../../src/core/sliced'
import { archWorldSea, archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { RAMP_HALF, RAMP_PANELS, rampSections, rampX } from '../../../src/world/arch/archRamp'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_RING_CENTRE, ARCH_RING_RADIUS, ARCH_RING_OUTER_RADIUS, archRampRun, archShore, type ArchSite } from '../../../src/world/arch/contract'
import { lobbyOrbitPlanets } from '../../../src/world/planetRecipes'
import { composeBands } from '../../../src/world/terrain/alpineCliffs/bands'
import { CliffRock } from '../../../src/world/terrain/alpineCliffs/cliffRock'
import { generateTerrain, type TerrainData } from '../../../src/world/terrain/generate'
import { LeadKeeper } from '../../../src/world/terrain/leadKeeper'
import { ALPINE_OUTCROP_RECIPE } from '../../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { iceTopAt, LEAD_WATER_EPS } from '../../../src/world/terrain/seaLeads'
import { outsideArchClearing } from '../../../src/world/terrain/TerrainOutcroppings'
import { params, worldLavaAltitude } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { archGroundOf, archSiteSearch, ARCH_FAR, ARCH_NEAR, archSillY, type ArchGround } from '../../../src/world/arch/archLayout'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import '../../../src/world/water/params'
import { sharedTerrain } from '../../../tests/world/sharedTerrain'

const EYE = 3, STEP = 4, AT = [130, 160, 200, 260]
const asked = process.argv.slice(2)
if (asked[0] === '--survey') survey(asked.slice(1))
else for (const text of asked.length > 0 ? asked : ['ice:526290:2']) {
  const [recipe, seedText, bases] = text.split(':'), seed = Number(seedText)
  applyPlanet(recipe, seed, { source: 'preset', fresh: true })
  params.set('world.spaceBases', Number(bases ?? 0), 'preset')
  snapSeaLevel()
  const ground = archGroundOf(sharedTerrain(seed, currentTerrainSettings()), { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true })
  const { landing, size } = ground, foot = ground.heightAt(landing.x, landing.z), eye = foot + EYE
  // The planet's fall, as the search takes it: 1 / (2 x 0.37613 x size) a metre squared.
  const fall = 1 / (2 * 0.37613 * size), degrees = (r: number): number => Math.round(((r * 180 / Math.PI) % 360 + 360) % 360)
  console.log(`SIGHT ${text} landing=${landing.x.toFixed(0)},${landing.z.toFixed(0)} ground=${foot.toFixed(1)} faces=${degrees(-landing.heading)}`)
  const found = archSiteSearch(ground, recipe, seed), [px, , pz] = found.site.pose.p
  console.log(`SIGHT ${text} site bearing=${degrees(Math.atan2(wrapDelta(landing.x, px, size), -wrapDelta(landing.z, pz, size)))} distance=${found.distance.toFixed(0)} shows=${found.shows.toFixed(1)}`)
  for (let bearing = 0; bearing < 360; bearing += 10) {
    const a = bearing * Math.PI / 180, dx = Math.sin(a), dz = -Math.cos(a), said: string[] = []
    let bare = -Infinity, built = -Infinity, what = '', at = 0
    for (let d = STEP, next = 0; next < AT.length; d += STEP) {
      const x = landing.x + dx * d, z = landing.z + dz * d, h = ground.heightAt(x, z), rise = (y: number): number => (y - eye - d * d * fall) / d
      if (d >= AT[next]) {
        const needs = (r: number): string => Math.max(0, eye + r * d + d * d * fall - h).toFixed(0)
        said.push(`${AT[next]}m:${needs(bare)}/${needs(Math.max(bare, built))}${ground.structureClearance(x, z) < 23 ? 'b' : ''}${ground.roadDistance(x, z) < 30 ? 'r' : ''}`)
        next++
      }
      if (rise(h) > bare) { bare = rise(h); if (bare > built) { what = `ground ${(h - foot).toFixed(0)} m up`; at = d } }
      ground.buildingsAt(x, z, (bottom, top) => { if (bottom <= eye && rise(top) > built) { built = rise(top); if (built > bare) { what = `building ${(top - foot).toFixed(0)} m up`; at = d } } })
    }
    console.log(`SIGHT ${text} bearing=${String(bearing).padStart(3)} needs ground/with buildings ${said.join('  ')}  tallest on the way: ${what} at ${at} m`)
  }
}

// Ask the same granite shells as the animals, comparing the rock with the ray or road height.
function cliffs(data: TerrainData, site: ArchSite) {
  const recipe = ALPINE_OUTCROP_RECIPE
  if (!recipe.matches(data)) return () => false
  const sampler = new HeightSampler(data)
  const sites = outsideArchClearing(composeBands(sampler, drain(recipe.plant(data, sampler))), site, data.size)
  const probe = new HeightSampler(data)
  let height = 0
  probe.heightAt = () => height
  const rocks = [false, true].flatMap(variant => {
    const group = sites.filter(c => !!c.variant === variant)
    if (!group.length) return []
    const shell = (variant ? recipe.buildVariantGeometry! : recipe.buildGeometry)(0, false)
    const rock = new CliffRock(group, shell, probe)
    shell.dispose()
    return [rock]
  })
  return (x: number, z: number, y: number) => {
    height = y
    return rocks.some(rock => rock.over(x, z, 0))
  }
}

function obstruction(g: ArchGround, cliff: ReturnType<typeof cliffs>, x: number, z: number, y: number, high: number) {
  if (cliff(x, z, y)) return 'cliff'
  let hit = false
  g.buildingsAt(x, z, (bottom, top) => { if (top >= y && bottom <= high) hit = true })
  return hit ? 'base' : ''
}

// Sight to actual stone around the upper half of the ring, including the sides.
// Use the search's eye and planet curvature, but check the paths at metre intervals.
function sight(g: ArchGround, site: ArchSite, cliff: ReturnType<typeof cliffs>) {
  const { landing: l, size } = g, { p, n } = site.pose
  const eye = g.heightAt(l.x, l.z) + EYE, radius = (ARCH_RING_RADIUS + ARCH_RING_OUTER_RADIUS) / 2
  const fall = 1 / (2 * 0.37613 * size), blocked = new Set<string>()
  let visible = 0
  for (let i = -18; i <= 18; i++) {
    const angle = i * Math.PI / 36, across = Math.sin(angle) * radius
    const dx = wrapDelta(l.x, p[0] + n[2] * across, size), dz = wrapDelta(l.z, p[2] - n[0] * across, size)
    const distance = Math.hypot(dx, dz)
    const rise = archSillY(site) + ARCH_RING_CENTRE + Math.cos(angle) * radius - distance ** 2 * fall - eye
    let hit = ''
    for (let d = 1; d < distance; d++) {
      const x = l.x + dx * d / distance, z = l.z + dz * d / distance, y = eye + rise * d / distance + d * d * fall
      hit = Math.max(g.heightAt(x, z), g.liquidAt(x, z)) >= y ? 'ground' : obstruction(g, cliff, x, z, y, y)
      if (hit) break
    }
    if (hit) blocked.add(hit)
    else visible++
  }
  return visible ? visible + '/37' : 'hidden-' + [...blocked].join('+')
}

// Check each panel seam across the road. Report the edges separately from the middle 3.5 m.
// Include the whole causeway on a wet site and check 40 m beyond its shore.
function exit(g: ArchGround, site: ArchSite, cliff: ReturnType<typeof cliffs>, dir: 1 | -1) {
  const { p, n } = site.pose, sill = archSillY(site), deck = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
  const ground = (x: number, z: number) => g.heightAt(p[0] + n[2] * x + n[0] * z, p[2] - n[0] * x + n[2] * z) - sill
  const start = site.wet ? archShore(deck, d => ground(0, dir * d)) : deck
  const { length, end } = archRampRun(d => ground(0, dir * (start + d)))
  const rows = rampSections(ground, RAMP_HALF, dir * start, dir, length, end)
  const mid = RAMP_PANELS / 2, lanes = rows[0].top.map((_, i) => i), grade = GROUND_PROFILE.maxGrade
  let last = lanes.map(() => sill)
  const misses = new Map<string, number>()
  for (let d = deck + 0.25; d <= start + 40; d += 0.25) {
    const note = (why: string) => { if (!misses.has(why)) misses.set(why, d - deck) }
    const levels = lanes.map(i => {
      const edge = Math.abs(i - mid) > 1 ? 'edge-' : ''
      const u = rampX(RAMP_HALF, i), x = p[0] + n[2] * u + n[0] * dir * d, z = p[2] - n[0] * u + n[2] * dir * d
      let y = g.heightAt(x, z)
      if (d <= start) y = Math.max(y, sill)
      else if (d <= start + length) {
        const k = d < dir * rows[1].z ? 1 : 2, a = rows[k - 1], b = rows[k]
        const t = (dir * d - a.z) / (b.z - a.z)
        y = Math.max(y, sill + a.top[i] * (1 - t) + b.top[i] * t)
      }
      if (g.liquidAt(x, z) > y) note(edge + 'liquid')
      const hit = obstruction(g, cliff, x, z, y, y + 2)
      if (hit) note(edge + hit)
      // Climb, descent and cross slope as in bots/nav/grid.ts.
      if (Number.isInteger(d) && (y - last[i] > grade || last[i] - y > 1.5 * grade)) note(edge + 'grade')
      return y
    })
    for (let i = 1; i <= RAMP_PANELS; i++) {
      if (Math.abs(levels[i] - levels[i - 1]) > 1.5 * grade * rampX(RAMP_HALF, mid - 1)) {
        note(i === mid || i === mid + 1 ? 'cross-slope' : 'edge-cross-slope')
      }
    }
    // Compare a metre of travel for grade. Test liquid and obstacles every quarter metre.
    if (Number.isInteger(d)) last = levels
  }
  return Array.from(misses, ([reason, d]) => reason + '@' + d + 'm').join('+') || 'clear'
}

// Nearest exposed liquid from the ring centre, including pools, streams and open ice leads.
// Walk a 2 m grid outwards on the wrapping tile, then refine the nearest shore to 25 cm.
function nearest(g: ArchGround, site: ArchSite) {
  const [x, , z] = site.pose.p
  let best = Infinity, bx = 0, bz = 0
  const tryAt = (u: number, v: number) => {
    const d = u * u + v * v
    if (d < best && Number.isFinite(g.liquidAt(x + u, z + v))) { best = d; bx = u; bz = v }
  }
  tryAt(0, 0)
  for (let d = 2; d <= g.size / 2 && d * d < best; d += 2) for (let i = -d; i < d; i += 2) {
    tryAt(i, d); tryAt(d, -i); tryAt(-i, -d); tryAt(-d, i)
  }
  if (!Number.isFinite(best)) return 'none'
  const u = bx, v = bz
  for (let i = -2; i <= 2; i += 0.25) for (let j = -2; j <= 2; j += 0.25) tryAt(u + i, v + j)
  return Math.sqrt(best).toFixed(1) + 'm'
}

function survey(args: string[]) {
  const at = args.indexOf('--part'), split = at < 0 ? '1/1' : args.splice(at, 2)[1] ?? ''
  const [part, count] = split.split('/').map(Number)
  if (!/^[1-9]\d*\/[1-9]\d*$/.test(split) || part > count) throw Error('Use --part i/n with 1 <= i <= n')
  const list = args[0] === '--list'
  if (list) args.shift()
  const only = args[0] === '--only'
  if (only) args.shift()
  const names = new Set<string>()
  // The lobby rolls fresh planets. Include the stable references and accept any current offers as recipe:seed.
  if (!only) for (const { id } of lobbyOrbitPlanets()) {
    for (let seed = 1; seed <= 20; seed++) names.add(id + ':' + seed)
    names.add(id + ':' + canonicalSeed(id))
  }
  for (const name of args) {
    const [recipe, seed] = name.split(':')
    if (!lobbyOrbitPlanets().some(p => p.id === recipe) || !/^[a-z]+:[1-9]\d*$/.test(name) || Number(seed) > 999998) throw Error('Expected recipe:seed, got ' + name)
    names.add(name)
  }
  if (count > names.size) throw Error('More parts than planets')
  const totals = new Map<string, { worlds: number; outside: number; hidden: number; front: number; back: number; edgeOnly: number; misses: number }>()
  for (const [i, name] of [...names].entries()) {
    if (i % count !== part - 1) continue
    if (list) { console.log(name); continue }
    const [recipe, n] = name.split(':'), seed = Number(n), world = { recipe, seed }
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    snapSeaLevel()
    const data = asPlayed(generateTerrain(seed, archWorldSettings(world))), sea = archWorldSea(world)
    const g = archGroundOf(data, sea)
    const { site, distance, pass, dirX, dirZ } = archSiteSearch(g, recipe, seed)
    const bearing = Math.atan2(dirX, -dirZ) + g.landing.heading
    const turn = Math.round(Math.atan2(Math.sin(bearing), Math.cos(bearing)) * 180 / Math.PI)
    data.worldArch = site
    if (sea.frozen) {
      const leads = new LeadKeeper()
      leads.sync(data, 1, true)
      const tops = leads.tops, inland = g.liquidAt, ground = new HeightSampler(data)
      if (tops) g.liquidAt = (x, z) => iceTopAt(data, tops, x, z) < sea.level - LEAD_WATER_EPS && ground.heightAt(x, z) < sea.level
        ? Math.max(sea.level, inland(x, z)) : inland(x, z)
    }
    const cliff = cliffs(data, site), seen = sight(g, site, cliff), water = nearest(g, site)
    const front = exit(g, site, cliff, 1), back = exit(g, site, cliff, -1)
    const hidden = seen.startsWith('hidden'), outside = distance < ARCH_NEAR || distance > ARCH_FAR
    const blocked = (status: string) => status !== 'clear' && status.split('+').some(reason => !reason.startsWith('edge-'))
    const edgeOnly = !blocked(front) && !blocked(back) && (front !== 'clear' || back !== 'clear')
    const miss = hidden || outside || blocked(front) || blocked(back) || edgeOnly
    const t = totals.get(recipe) ?? { worlds: 0, outside: 0, hidden: 0, front: 0, back: 0, edgeOnly: 0, misses: 0 }
    t.worlds++
    if (outside) t.outside++
    if (hidden) t.hidden++
    if (blocked(front)) t.front++
    if (blocked(back)) t.back++
    if (edgeOnly) t.edgeOnly++
    if (miss) t.misses++
    totals.set(recipe, t)
    console.log(miss ? 'MISS' : 'PASS', name, 'landing=' + distance.toFixed(1) + 'm' + (outside ? '(outside)' : ''),
      'turnDeg=' + turn, 'visible=' + seen, 'front=' + front, 'back=' + back, 'nearestLiquid=' + water, 'wet=' + site.wet, 'pass=' + pass)
  }
  for (const [id, t] of totals) console.log('TOTAL', split, id, JSON.stringify(t))
}
