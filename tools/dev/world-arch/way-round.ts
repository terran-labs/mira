/**
 * Paths round the world arch. Run one recipe per job, e.g.
 * node --import tsx tools/dev/world-arch/way-round.ts archipelago
 * Append --gentle for the least possible maximum grade from ramp to ramp on all sites.
 * Append a seed for one planet, or --part 1/2 for half of a slow recipe.
 * Each WAY gives the shortest grid routes after allowing low or gentle banks. Strict
 * (all paving closed except the straight approach) is included only on a difference.
 * Distances are metres. Gap is twice the least clearance. Grade is rise per metre.
 * Wet and lava are lengths. Depth is deepest water. Paving rise is over the first
 * metre at the grass seam, nearest is distance to the plane inside the opening.
 * All coordinates are metres [out, right] in the ring's frame. Only the check tools use this.
 */
import { registerHooks } from 'node:module'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { params } from '../../../shared/params'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { wrapDelta } from '../../../shared/wrap'
import { NodeHeap } from '../../../src/bots/nav/heap'
import { GROUND_PROFILE } from '../../../src/bots/pilot/ground'
import type { Game, System } from '../../../src/core/Game'
import { createWorld, initPhysics } from '../../../src/core/physics'
import { planetById } from '../../../src/world/planetRecipes'
import { archGrade } from '../../../src/world/arch/archWayRound'
import { asPlayed } from '../../../src/world/arch/archGround'
import { generateTerrain } from '../../../src/world/terrain/generate'
import { archSeaNow } from '../../../src/world/terrain/handWork'
import { archGroundOf, archSiteSearch, archSillY } from '../../../src/world/arch/archLayout'
import { buildArchShape } from '../../../src/world/arch/archShapes'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_WIDTH, type ArchLook } from '../../../src/world/arch/contract'
import { archLook, worldArch } from '../../../src/world/arch/params'
import type { ProceduralTerrain } from '../../../src/world/terrain/ProceduralTerrain'
import { applyPlanet } from '../../../src/world/planets'
import { snapSeaLevel } from '../../../src/world/seaLevel'
import '../../../src/world/water/params'

// As in site-sight, leave the lobby styles and the study shaders out of the Node build.
registerHooks({ load(url, context, next) {
  if (/\.(css|svg|webp|png)(\?|$)|\?(url|raw|worker)$/.test(url)) return { format: 'module', source: 'export default ""', shortCircuit: true }
  const got = next(url, context)
  return got.source && /\/src\/.*\.ts/.test(url) ? { ...got, source: String(got.source).replaceAll('import.meta.env', '({})') } : got
} })
const { ProceduralTerrain: Terrain } = await import('../../../src/world/terrain/ProceduralTerrain')
const { forEachAstraSolidTrunkNear } = await import('../../../src/world/terrain/astraFloraPhysics')
const { buildSolidObstacleGrid } = await import('../../../src/world/terrain/solidObstacleGrid')
const { emptyInput } = await import('../../../src/core/Input')

type Point = [number, number]
type Height = (d: number, x: number) => number
const round = (n: number) => +n.toFixed(3)
const limit = GROUND_PROFILE.maxGrade
const pitch = 0.5, approach = 30

/** All of the rectangular top course, including both aprons, without the ramps.
 * Area by 10 cm squares. At a seam, measure the steepest metre from paving onto turf.
 * The continuous height field has no instantaneous vertical step there. */
function paving(h: Height) {
  let total = 0, covered = 0, highest = 0, nearest = Infinity, rise = 0
  for (let i = -10 * ARCH_DECK_BACK; i < 10 * ARCH_DECK_FRONT; i++) {
    for (let j = -10 * ARCH_DECK_HALF_WIDTH; j < 10 * ARCH_DECK_HALF_WIDTH; j++) {
      const d = (i + 0.5) / 10, x = (j + 0.5) / 10, y = h(d, x)
      total++
      if (y <= 0) continue
      covered++
      highest = Math.max(highest, y)
      if (Math.abs(x) < ARCH_OPENING_WIDTH / 2) nearest = Math.min(nearest, Math.abs(d) - 0.05)
      if (h(d + .1, x) > 0 && h(d - .1, x) > 0 && h(d, x + .1) > 0 && h(d, x - .1) > 0) continue
      for (let k = 0; k < 16; k++) {
        const a = k * Math.PI / 8, u = d + Math.cos(a), v = x + Math.sin(a)
        if (u >= -ARCH_DECK_BACK && u <= ARCH_DECK_FRONT && Math.abs(v) <= ARCH_DECK_HALF_WIDTH) rise = Math.max(rise, h(u, v) - y)
      }
    }
  }
  return { percent: round(100 * covered / total), highest: round(highest), nearest: isFinite(nearest) ? round(nearest) : null, rise: round(rise) }
}

/** Survey either side in one search. Each cell records distance to the closest obstruction.
 * A disc of the requested radius must fit, including between adjacent nodes. */
function routes(t: ProceduralTerrain, extent: number) {
  const site = t.worldArchSite()!, { p, n } = site.pose, sill = archSillY(site)
  const wx = (d: number, x: number) => p[0] + n[0] * d + n[2] * x
  const wz = (d: number, x: number) => p[2] + n[2] * d - n[0] * x
  const h: Height = (d, x) => t.heightAt(wx(d, x), wz(d, x)) - sill
  const half = extent / pitch, size = 2 * half + 1, count = size * size
  const point = (i: number): Point => [(i % size - half) * pitch, (Math.floor(i / size) - half) * pitch]
  const index = (d: number, x: number) => (Math.round(x / pitch) + half) * size + Math.round(d / pitch) + half
  const space = new Float32Array(count).fill(10), cause = new Array<string>(count), heights = new Float32Array(count)
  const block = (i: number, r: number, why: string) => {
    if (r < space[i]) { space[i] = r; cause[i] = why }
  }
  const lo = (a: number) => Math.max(0, Math.ceil(a / pitch) + half)
  const hi = (a: number) => Math.min(size - 1, Math.floor(a / pitch) + half)
  const obstacle = (why: string) => (a: number, b: number, radius: number) => {
    const u = wrapDelta(p[0], a, t.size), v = wrapDelta(p[2], b, t.size)
    const d = u * n[0] + v * n[2], x = u * n[2] - v * n[0], reach = radius + 10
    for (let j = lo(x - reach); j <= hi(x + reach); j++) for (let i = lo(d - reach); i <= hi(d + reach); i++)
      block(j * size + i, Math.hypot((i - half) * pitch - d, (j - half) * pitch - x) - radius, why)
  }
  // Ground solids, the tree grid and the individual driving discs for prop roots.
  const reach = Math.SQRT2 * extent + 10
  const tree = obstacle('tree'), base = obstacle('base'), rock = obstacle('rock/structure')
  for (const o of t.staticObstacles()) if (!o.airOnly) (o.groundOnly ? base : rock)(o.x, o.z, o.radius)
  buildSolidObstacleGrid(t.data, !!scenerySpringPhysics.value).forEachNear(p[0], p[2], reach, tree)
  forEachAstraSolidTrunkNear(p[0], p[2], reach, obstacle('plant/root'), true)

  // The shoes and low ring hulls stay solid. The plane is closed even on the open road
  // between the shoes, since driving through it would take the survey to another planet.
  const ring = buildArchShape(archLook.value as ArchLook, {
    look: t.data.settings.look, designation: '', plate: false, wet: site.wet, ground: (x, z) => h(z, x),
  })
  const mask = new Uint8Array(count)
  for (let k = 0; k < count; k++) heights[k] = h(...point(k))
  const floor = heights.slice(), kind = new Uint8Array(count)
  const deck = 1, causeway = 2, ramp = 3
  for (let j = lo(-ARCH_OPENING_WIDTH / 2); j <= hi(ARCH_OPENING_WIDTH / 2); j++) mask[j * size + half] = 1
  for (const c of ring.colliders) {
    const a = c.points
    if (!a) {
      const [x, , d] = c.p, [w, , l] = c.h
      if (x === 0) {
        const y = c.p[1] + p[1] - sill + c.h[1]
        for (let j = lo(x - w); j <= hi(x + w); j++) for (let i = lo(d - l); i <= hi(d + l); i++) {
          const k = j * size + i
          if (y > floor[k]) { floor[k] = y; kind[k] = w >= ARCH_DECK_HALF_WIDTH ? deck : causeway }
        }
        continue
      }
      for (let j = lo(x - w - 10); j <= hi(x + w + 10); j++) for (let i = lo(d - l - 10); i <= hi(d + l + 10); i++) {
        const r = Math.hypot(Math.max(0, Math.abs((i - half) * pitch - d) - l), Math.max(0, Math.abs((j - half) * pitch - x) - w))
        block(j * size + i, r, 'stone')
      }
    } else if (c.indices) {
      for (let k = 0; k < c.indices.length; k += 3) {
        const ia = 3 * c.indices[k], ib = 3 * c.indices[k + 1], ic = 3 * c.indices[k + 2]
        const x = a[ia], d = a[ia + 2], bx = a[ib] - x, bd = a[ib + 2] - d, cx = a[ic] - x, cd = a[ic + 2] - d
        const det = bx * cd - bd * cx
        if (!det) continue
        for (let j = lo(x + Math.min(0, bx, cx)); j <= hi(x + Math.max(0, bx, cx)); j++)
          for (let i = lo(d + Math.min(0, bd, cd)); i <= hi(d + Math.max(0, bd, cd)); i++) {
            const dx = (j - half) * pitch - x, dd = (i - half) * pitch - d
            const b = (dx * cd - dd * cx) / det, f = (dd * bx - dx * bd) / det
            if (b < 0 || f < 0 || b + f > 1) continue
            const y = c.p[1] + p[1] - sill + a[ia + 1] * (1 - b - f) + a[ib + 1] * b + a[ic + 1] * f
            const cell = j * size + i
            if (y > floor[cell]) { floor[cell] = y; kind[cell] = ramp }
          }
      }
    } else {
      let x0 = Infinity, x1 = -Infinity, d0 = Infinity, d1 = -Infinity, low = Infinity
      for (let i = 0; i < a.length; i += 3) {
        x0 = Math.min(x0, a[i]); x1 = Math.max(x1, a[i])
        d0 = Math.min(d0, a[i + 2]); d1 = Math.max(d1, a[i + 2])
        low = Math.min(low, a[i + 1])
      }
      if (low + c.p[1] + p[1] - sill > 4) continue
      for (let j = lo(x0 + c.p[0]); j <= hi(x1 + c.p[0]); j++)
        for (let i = lo(d0 + c.p[2]); i <= hi(d1 + c.p[2]); i++) mask[j * size + i] = 1
    }
  }

  // Cells with an unwalkable grade count against the car's full width too.
  const offsets: [number, number, number][] = []
  for (let dx = -20; dx <= 20; dx++) for (let dd = -20; dd <= 20; dd++) {
    const r = pitch * Math.hypot(Math.max(0, Math.abs(dd) - 0.5), Math.max(0, Math.abs(dx) - 0.5))
    if (r < 10) offsets.push([dx, dd, r])
  }
  const grade = new Float32Array(count)
  for (let i = size; i < count - size; i++) {
    if (!(i % size) || i % size === size - 1) continue
    grade[i] = Math.hypot(floor[i + 1] - floor[i - 1], floor[i + size] - floor[i - size])
    if (mask[i]) continue
    for (const step of [1, -1, size, -size]) {
      const j = i + step
      if (kind[i] === kind[j]) continue
      const top = floor[i] > floor[j] ? i : j, bottom = top === i ? j : i
      if (kind[top] === causeway && !kind[bottom] && t.liquidLevelAt(wx(...point(bottom)), wz(...point(bottom))) > heights[bottom] + sill)
        mask[top] = 3
      if (kind[top] === deck && floor[top] - floor[bottom] > 0.3) mask[top] = 1
    }
    // A low bank is crossable even when its short bevel exceeds the pilot's grade.
    if (!gentle && !mask[i] && grade[i] > limit) {
      const low = (k: number) => kind[k] === ramp && floor[k] - heights[k] <= 0.3
      const beside = !kind[i] && (low(i + 1) || low(i - 1) || low(i + size) || low(i - size))
      if (!low(i) && !(beside && Math.hypot(heights[i + 1] - heights[i - 1], heights[i + size] - heights[i - size]) <= limit)) mask[i] = 2
    }
  }
  for (let i = 0; i < count; i++) if (mask[i]) {
    const why = ['', 'stone', 'slope', 'causeway'][mask[i]], col = i % size, row = Math.floor(i / size)
    block(i, 0, why)
    if (mask[i + 1] && mask[i - 1] && mask[i + size] && mask[i - size]) continue
    for (const [dx, dd, r] of offsets) if (row + dx >= 0 && row + dx < size && col + dd >= 0 && col + dd < size)
      block(i + dx * size + dd, r, why)
  }

  // A* on half-metre centres. Check straight shortcuts on the same clearance field.
  const start = index(-approach, 0), goal = index(approach, 0)
  const distance = (a: number, b: number) => pitch * Math.hypot(a % size - b % size, Math.floor(a / size) - Math.floor(b / size))
  const steps = [-size - 1, -size, -size + 1, -1, 1, size - 1, size, size + 1]
  // A shortcut can clip a root between grid centres. Interpolate squared distances
  // and remove the variance of the corners. This is exact for one point obstacle
  // and a lower bound when the corners have different nearest points.
  const squared = (i: number) => Math.max(0, space[i]) ** 2
  function clearance(d: number, x: number) {
    const u = d / pitch + half, v = x / pitch + half, col = Math.min(size - 2, Math.floor(u)), row = Math.min(size - 2, Math.floor(v))
    const i = row * size + col, a = u - col, b = v - row
    const low = (1 - a) * squared(i) + a * squared(i + 1)
    const high = (1 - a) * squared(i + size) + a * squared(i + size + 1)
    return Math.sqrt(Math.max(0, (1 - b) * low + b * high - pitch ** 2 * (a * (1 - a) + b * (1 - b))))
  }
  const fits = (a: number, b: number, radius: number) => {
    if (Math.min(space[a], space[b]) >= radius + pitch) return true
    const span = distance(a, b) ** 2
    const f = Math.max(0, Math.min(1, (squared(a) - squared(b) + span) / (2 * span)))
    return squared(a) * (1 - f) + squared(b) * f - span * f * (1 - f) >= radius ** 2
  }
  function find(radius: number, startAt = start, endAt = goal, need?: Float32Array, cap = Infinity) {
    const start = startAt, goal = endAt
    const blocked = (why: string) => ({ blocked: why, path: [] as Point[] })
    if (space[start] < radius) return blocked('back approach: ' + cause[start])
    if (space[goal] < radius) return blocked('front approach: ' + cause[goal])
    if (need && (need[start] > cap || need[goal] > cap)) return blocked('slope at a ramp')
    const open = new NodeHeap(), cost = new Float64Array(count).fill(Infinity), parent = new Int32Array(count)
    const closed = new Uint8Array(count), barriers = new Set<string>()
    cost[start] = 0
    open.push(start, 0)
    while (open.size) {
      const a = open.pop()
      if (a === goal) break
      if (closed[a]) continue
      closed[a] = 1
      if (a < size || a >= count - size || !((a + 1) % size) || !(a % size)) { barriers.add('survey edge'); continue }
      for (const step of steps) {
        const b = a + step
        if (closed[b] || (need && need[b] > cap)) continue
        if (space[b] < radius) { barriers.add(cause[b]); continue }
        const diagonal = Math.abs(step) !== size && Math.abs(step) !== 1
        if (diagonal && (space[a + Math.sign(step) * size] < radius || space[b - Math.sign(step) * size] < radius)) continue
        if (diagonal && need && (need[a + Math.sign(step) * size] > cap || need[b - Math.sign(step) * size] > cap)) continue
        if (!fits(a, b, radius)) continue
        const g = cost[a] + (diagonal ? Math.SQRT2 : 1) * pitch
        if (g >= cost[b]) continue
        cost[b] = g
        parent[b] = a
        open.push(b, g + distance(b, goal))
      }
    }
    if (!isFinite(cost[goal])) return blocked('frontier: ' + [...barriers].join(', '))
    const line = (a: number, b: number, visit: (d: number, x: number, ds: number) => boolean) => {
      const [d, x] = point(a), [u, v] = point(b), length = distance(a, b), n = Math.ceil(length / 0.125)
      for (let i = 0; i < n; i++) {
        const f = (i + 0.5) / n
        if (!visit(d + (u - d) * f, x + (v - x) * f, length / n)) return false
      }
      return true
    }
    const path = [point(start)], chain = []
    for (let i = goal; i !== start; i = parent[i]) chain.push(i)
    let length = 0, narrow = Math.min(space[start], space[goal]), steep = 0, deep = 0, wet = 0, lava = 0
    let a = start
    while (chain.length) {
      let i = 0
      while (i < chain.length - 1 && !line(a, chain[i], (d, x) => clearance(d, x) >= radius && (!need || need[index(d, x)] <= cap))) i++
      const b = chain[i]
      line(a, b, (d, x, ds) => {
        narrow = Math.min(narrow, clearance(d, x))
        const k = index(d, x)
        steep = Math.max(steep, grade[k])
        const y = t.liquidLevelAt(wx(d, x), wz(d, x)) - sill - (kind[k] ? floor[k] : h(d, x))
        if (y > 0) {
          if (t.liquidKindAt(wx(d, x), wz(d, x)) === 'lava') lava += ds
          else { deep = Math.max(deep, y); wet += ds }
        }
        return true
      })
      length += distance(a, b)
      path.push(point(b))
      chain.length = i
      a = b
    }
    return { length: round(length), gap: round(2 * narrow), grade: round(steep), depth: round(deep), wet: round(wet), lava: round(lava), path }
  }
  // Independent minimax walk over the built colliders and full half-metre clearance field.
  // Start and finish on the centre of each ramp, 3 m outside its deck edge.
  function gentlest(radius: number) {
    const need = new Float32Array(count)
    const disc = offsets.filter(([, , r]) => r < radius).map(([dx, dd]) => dx * size + dd)
    const edge = Math.ceil(radius / pitch) + 1
    for (let k = 0; k < count; k++) {
      const col = k % size, row = Math.floor(k / size)
      if (space[k] < radius || Math.min(col, row, size - 1 - col, size - 1 - row) < edge) { need[k] = Infinity; continue }
      let g = 0
      for (const delta of disc) g = Math.max(g, grade[k + delta])
      need[k] = g
    }
    const from = index(-ARCH_DECK_BACK - 3, 0), to = index(ARCH_DECK_FRONT + 3, 0)
    const best = new Float32Array(count).fill(Infinity), done = new Uint8Array(count), heap = new NodeHeap()
    best[from] = need[from]
    if (isFinite(best[from])) heap.push(from, need[from])
    while (heap.size) {
      const a = heap.pop()
      if (a === to) break
      if (done[a]) continue
      done[a] = 1
      for (const step of steps) {
        const b = a + step
        let g = Math.max(best[a], need[b])
        if (g >= best[b]) continue
        if (Math.abs(step) !== size && Math.abs(step) !== 1)
          g = Math.max(g, need[a + Math.sign(step) * size], need[b - Math.sign(step) * size])
        if (g >= best[b] || !fits(a, b, radius)) continue
        best[b] = g
        heap.push(b, g)
      }
    }
    const gravity = planetById(recipe)?.values['world.gravity']
    const cap = archGrade(typeof gravity === 'number' ? gravity : undefined)
    const route = find(radius, from, to, need, cap)
    const open = best[to] <= cap
    if (open !== ('length' in route)) throw Error('Lost the ramp to ramp route')
    return { ...route, cap, grade: round(best[to]), open }
  }
  if (gentle) {
    const checked: boolean[] = []
    // Rift grades the colony roads around the chosen ring. Replay the search before
    // those cuts, but measure the route on the finished ground and solids above.
    const planet = recipe === 'ares' ? asPlayed(generateTerrain(t.data.seed, t.data.settings)) : t.data
    const ground = archGroundOf(planet, archSeaNow())
    const start = performance.now()
    const found = archSiteSearch(ground, recipe, t.data.seed, { around: {}, routes: checked })
    const ms = round(performance.now() - start)
    if (JSON.stringify(found.site.pose) !== JSON.stringify(site.pose)) throw Error('Survey and built site differ')
    console.log('GENTLE ' + JSON.stringify({ recipe, seed: t.data.seed, pose: { p, n }, checked, ms, distance: found.distance, buggy: gentlest(2) }))
    return
  }
  const buggy = find(2), large = find(3.5)
  // Strict comparison: no shortcuts over any paving. Where an endpoint lies on the
  // ramp, let the driver follow its middle straight out until there is room to turn.
  for (let i = 0; i < count; i++) if (kind[i]) {
    const row = Math.floor(i / size), col = i % size
    for (const [dx, dd, r] of offsets) {
      if (r >= 3.5 || row + dx < 0 || row + dx >= size || col + dd < 0 || col + dd >= size) continue
      const j = i + dx * size + dd
      if (row + dx === half && (j <= start || j >= goal)) continue
      block(j, r, 'paving')
    }
  }
  const strictBuggy = find(2), strictLarge = find(3.5)
  const differs = JSON.stringify([buggy, large]) !== JSON.stringify([strictBuggy, strictLarge])
  return { pose: { p, n }, extent, paving: paving(h), buggy, large, ...(differs && { strict: { buggy: strictBuggy, large: strictLarge } }) }
}

// Same 20 consecutive seeds, public seed and additional lobby offer as the places survey.
const extra: Record<string, number> = { volcanic: 309732, desert: 587483, alpine: 812874, archipelago: 993960, ice: 704822, moon: 753131, swamp: 296442, ares: 232737 }
const [recipe, seedText, fraction] = process.argv.slice(2)
if (!Object.hasOwn(extra, recipe)) throw Error('Choose a recipe: ' + Object.keys(extra).join(', '))
const [part, parts] = (fraction ?? '1/1').split('/').map(Number)
const gentle = seedText === '--gentle'
const seeds = gentle && fraction ? [Number(fraction)] : !gentle && seedText && seedText !== '--part' ? [Number(seedText)] :
  [...Array.from({ length: 20 }, (_, i) => i + 1), canonicalSeed(recipe), extra[recipe]].filter((_, i) => i % parts === part - 1)
if (!seeds.length || !seeds.every(Number.isInteger)) throw Error('Expected a seed or --part i/n')
await initPhysics()
const rows = []
for (const seed of seeds) {
  const start = performance.now()
  applyPlanet(recipe, seed, { source: 'preset', fresh: true, resetWorld: true, nameSeed: 1 })
  params.set(worldArch.def.id, true, 'preset')
  snapSeaLevel()
  const systems: System[] = []
  const game = {
    scene: new Scene(), camera: new PerspectiveCamera(60, 1, 0.1, 20000), world: createWorld(9.81),
    canvas: {}, input: { state: emptyInput() }, renderer: { toneMappingExposure: 1, backend: {} },
    time: 0, tick: 0, coveredIdle: false, isPreEntry: () => false, warmHiddenMeshes: () => () => {}, worldDrawDue: () => false,
    add(s: System) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  // Rift's worker fallback also grades the colony road after reserving the ring.
  const build = Terrain.build(game, seed)
  let step = build.next()
  while (!step.done) { await step.value; step = build.next() }
  const terrain = step.value
  try {
    if (!terrain.worldArchSite()) throw Error('No ring on ' + recipe + ' ' + seed)
    if (gentle) {
      const feet = terrain.worldArchSite()!.causeways
      routes(terrain, Math.max(128, Math.ceil(Math.max(feet?.front ?? 0, feet?.back ?? 0)) + 16))
      continue
    }
    const result = routes(terrain, 64)!
    // A path leaving the square costs at least twice its radius. Retry long detours
    // or a search that ran out of map before calling a route closed.
    const expand = [result.buggy, result.large, result.strict?.buggy, result.strict?.large].some(r =>
      r && ('blocked' in r ? r.blocked.includes('survey edge') : r.length >= 128))
    const row = { recipe, seed, ...(expand ? routes(terrain, 128)! : result), ms: Math.round(performance.now() - start) }
    console.log('WAY ' + JSON.stringify(row))
    rows.push(row)
  } finally {
    terrain.dispose()
    game.world.free()
  }
}
if (!gentle) {
  const worst = rows.reduce((a, b) => a.paving.percent > b.paving.percent ? a : b)
  console.log('SUMMARY ' + JSON.stringify({
    recipe, worlds: rows.length, buggyBlocked: rows.filter(r => !r.buggy.path.length).map(r => r.seed),
    largeBlocked: rows.filter(r => !r.large.path.length).map(r => r.seed),
    changed: rows.filter(r => r.strict).length, over5: rows.filter(r => r.paving.percent > 5).length, worst: { seed: worst.seed, ...worst.paving },
  }))
}
