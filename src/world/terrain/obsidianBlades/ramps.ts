import { worldGravity } from '../../../../shared/params'
import { isRealHoleEligible } from '../caves/realHoles'
import { fireRegionAt } from '../fireRegions'
import type { TerrainData } from '../generate'
import { fractures } from '../fireCrust'
import { structureHold } from '../heldGround'
import { length2D, smoothstep, subSeed } from '../noise'
import { wrapDelta } from '../landforms'
import { withinPolyline } from '../raster'
import { PAD_SURFACE_RADIUS, ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { launchCorridor, stockLaunchSpeedSquared, touchesLaunch } from '../launchCorridor'
import { sillSites } from './obstacles'
import type { BladeCluster, Shelf } from './layout'

/** roadDist stops at the shoulder, so a large root can reach a road even
 * when its centre reports open ground. Check the actual route and the full
 * site discs before either kind of glass writes a single height. */
export function rootClear(data: TerrainData, x: number, z: number, radius: number) {
  const reach = radius + 3
  const touches = (p: { x: number; z: number }, r: number) => {
    const u = wrapDelta(x, p.x, data.size), v = wrapDelta(z, p.z, data.size)
    return u * u + v * v < (reach + r) * (reach + r)
  }
  return !data.layout.spawns.some(p => touches(p, PAD_SURFACE_RADIUS))
    && !data.architectures?.some(p => touches(p, p.radius * p.scale))
    && !data.spaceBases?.some(p => touches(p, p.footprintRadius) || (p.featured && touches(p.featured, 36)))
    && !data.roads.some(r => withinPolyline(r.points, r.closed, x, z, reach + Math.max(ROAD_FLAT_HALF, r.width / 2)))
}

/** Cap the long, straight runs of exposed glass. Both shoulders must
 * survive the roads, settlements, cave portals and river carving. */
export function placeShelves(data: TerrainData, sample: HeightSampler, clusters: BladeCluster[]): Shelf[] {
  const { heights, cell, size, resolution: n, roadDist, lava, layout } = data
  const half = size / 2, held = structureHold(data)
  const taken = new Uint8Array(heights.length)
  const openings = (data.caverns ?? []).filter(isRealHoleEligible).map(c => c.ground)
  const result: Shelf[] = []
  // First survey the natural pairs. Planting uses their undisturbed
  // heights and footprints. One failed root early in the seeded grove
  // walk would otherwise move thousands of plants on the far bank.
  const ledges: Shelf[] = []
  const forest = new Map<number, number>()
  const restore: number[] = []
  let surveying = true
  const disc = (x: number, z: number, radius: number) => {
    const cx = Math.round((x + half) / cell), cz = Math.round((z + half) / cell)
    const r = Math.ceil(radius / cell)
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      if (i * i + j * j > r * r) continue
      taken[((cz + j + n - 1) % (n - 1)) * n + (cx + i + n - 1) % (n - 1)] = 1
    }
  }
  for (const b of clusters) disc(b.x, b.z, b.radius + 10)
  for (const v of data.vents) disc(v.x, v.z, v.size + 10)
  for (const p of lava.pools) disc(p.x, p.z, p.radius + 7)
  for (const r of lava.rivers) {
    if (r.source) disc(r.source.x, r.source.z, r.source.radius + 7)
    for (const p of r.points) disc(p.x, p.z, r.width * .5 + 4)
  }

  const sills = [...sillSites(lava.rivers)]
  const cells: number[] = [], levels: number[] = [], old: number[] = []
  let needDryExit = false
  let returning = false

  // A long flight can clear the intended river and find another one.
  // Require every active river launch to keep 30 m of dry rollout past
  // the heaviest unboosted landing envelope (#2170).
  function dryExit(s: Shelf) {
    const c = s.corridor
    if (!c) return false
    let end = c.fullEnd
    const range = stockLaunchSpeedSquared(c.speed ** 2, c.run) / worldGravity.def.default
    for (let d = c.gap; ; d += cell) {
      const atD = Math.min(d, end)
      const x = s.x + atD * s.dirX, z = s.z + atD * s.dirZ
      if (Math.max(Math.abs(x), Math.abs(z)) >= half - cell) return false
      const k = Math.round((z + half) / cell) * n + Math.round((x + half) / cell)
      if (taken[k] === 1 || heights[k] < 1) return false
      // Rivers and pools already carry lateral padding in `taken`; pad low
      // sea-level lava the same way so a drifting landing stays dry.
      if (atD >= c.gap + (returning ? 5 : 0)) {
        for (const side of [-4, 4]) {
          const sx = x + side * s.dirZ, sz = z - side * s.dirX
          if (Math.max(Math.abs(sx), Math.abs(sz)) >= half - cell) return false
          if (heights[Math.round((sz + half) / cell) * n + Math.round((sx + half) / cell)] < 1) return false
        }
      }
      // A rising bank can intersect every launch angle well before the
      // flat-ground range. Still clear scenery over the entire corridor.
      if (atD + 30 < end &&
        sample.heightAt(x, z) > s.ground + s.rise + 2 + .5 * (range - atD * atD / range)) end = atD + 30
      if (d >= end) break
    }
    return true
  }

  // Both directions share the same crossing. A landing can run farther
  // than the standing start on that bank, especially on a short fracture.
  function fit(s: Shelf, span: number, facingLip: boolean) {
    const { x, z, dirX: dx, dirZ: dz, length } = s
    const ground = (d: number) => sample.heightAt(x + dx * d, z + dz * d)
    const top = s.ground + s.rise, toe = ground(-length)
    const tangent = (toe - ground(-length - 3)) / 3
    // At the lip the derivative of shelfProfile's contact skin,
    // (.27 * a - .035) * (1 - a), is -(.27 - .035) per unit of a.
    const grade = (2 * (top - toe) - (.27 - .035)) / length - tangent
    // The slider changes the flight. Everyone drives on the same banks.
    const c = launchCorridor(s, span, grade, worldGravity.def.default, d =>
      d === 0 || (facingLip && d === span) ? top : ground(d))
    if (!c) return false
    // Even beyond the graded apron, the wheels must land on the ground
    // we surveyed. Include the terrain triangles sharing a restored corner.
    const reach = (c.fullEnd + c.run) / 2, mid = reach - c.run
    for (const g of openings) {
      const u = wrapDelta((g.ix0 + (g.nx - 1) / 2) * cell - half, x + mid * dx, size)
      const v = wrapDelta((g.iz0 + (g.nz - 1) / 2) * cell - half, z + mid * dz, size)
      const rx = (g.nx + 1) * cell / 2, rz = (g.nz + 1) * cell / 2
      const ax = Math.abs(dx), az = Math.abs(dz)
      // Separating axes of the drive strip and the axis-aligned patch.
      if (Math.abs(u) <= rx + reach * ax + 6 * az && Math.abs(v) <= rz + reach * az + 6 * ax &&
        Math.abs(u * dx + v * dz) <= reach + rx * ax + rz * az &&
        Math.abs(u * dz - v * dx) <= 6 + rx * az + rz * ax) return false
    }
    const touches = (p: { x: number; z: number; radius: number }) => touchesLaunch(c, p.x, p.z, p.radius, size)
    if (clusters.some(touches) || sills.some(touches)) return false
    // Use the same deck bounds as the flight obstacles. A disc centred
    // on the lip and padded by the whole deck rejects nearby parallel runs.
    const cx = s.x - dx * length * .5, cz = s.z - dz * length * .5
    const r = length2D(s.width * .5 + 4, length * .5)
    for (const p of result) {
      if (p.corridor && touchesLaunch(p.corridor, cx, cz, r, size)) return false
      const d = p.length * .5
      if (touchesLaunch(c, p.x - p.dirX * d, p.z - p.dirZ * d, length2D(p.width * .5 + 4, d), size)) return false
    }
    s.corridor = c
    return true
  }

  // Extend the existing curved apron along the local slope. Only grade
  // the drive line. Keep the wider steering space free of solid scenery.
  const patch: number[] = [], before: number[] = []
  // The deck ends 24 m back. Its taper and the run can both reach
  // the next 15 m. Charge both against the same original elevation.
  const apronShift = (dy: number) => Math.max(-4.99, Math.min(4.99, dy))
  function approach(s: Shelf, other: Shelf) {
    const landing = other.corridor
    const run = Math.max(s.corridor?.run ?? 0, landing ? landing.apron - landing.gap : 0)
    const { x, z, dirX: dx, dirZ: dz } = s
    const at = (d: number, w = 0) => sample.heightAt(x - d * dx + w * dz, z - d * dz - w * dx)
    const start = s.corridor ? 24 : 0
    const reach = Math.ceil(run / cell) + 1
    for (let j = 0; j <= reach; j++) {
      const d = j * cell
      for (let across = -6; across <= 6; across += 3) {
        const a = x - d * dx + dz * across, b = z - d * dz - dx * across
        if (Math.max(Math.abs(a), Math.abs(b)) >= half - cell) return false
        const k = Math.round((b + half) / cell) * n + Math.round((a + half) / cell)
        if ((taken[k] === 1 && (!returning || d >= 5)) || heights[k] < 1) return false
      }
    }
    // Clamp the change of grade over a wheelbase to avoid a kick as
    // the suspension unloads. A return can land on a natural upslope.
    const downhill = !s.corridor && !returning
    const line = [s.corridor ? s.ground : downhill ? Math.min(s.ground + s.rise - 1, Math.max(at(0), at(12) + 1)) : at(0)]
    let grade = 0
    const nSteps = Math.max(1, Math.ceil((run - start) / cell) + 2)
    for (let j = 1; j <= nSteps; j++) {
      const d = start + j * cell
      const want = ((at(d + cell) + at(d + cell, -4) + at(d + cell, 4)) / 3 - line[j - 1]) / (2 * cell)
      grade = Math.max(-.24, grade - .12, Math.min(downhill ? 0 : .24, grade + .12, want))
      line.push(line[j - 1] + cell * grade)
    }
    if (s.corridor) {
      // Shave convex crests so fast heavy vehicles stay planted into the ramp toe
      // instead of launching early off an approach hump (#2170).
      const maxCrest = .004 * cell * cell
      for (let pass = 0; pass < nSteps; pass++) {
        let moved = false
        for (let j = 1; j < line.length - 1; j++) {
          const capY = .5 * (line[j - 1] + line[j + 1]) + maxCrest
          if (line[j] > capY) { line[j] = capY; moved = true }
        }
        if (!moved) break
      }
    }
    // Both rasters visit increasing grid indices, so the overlap
    // needs a single cursor and no grid-sized scratch buffer.
    let deck = 0
    const mid = .5 * (run + start), length = (run - start) * .5 + 17
    const rx = Math.abs(dx) * length + Math.abs(dz) * 17
    const rz = Math.abs(dz) * length + Math.abs(dx) * 17
    const cx = x - mid * dx + half, cz = z - mid * dz + half
    for (let j = Math.ceil((cz - rz) / cell); j * cell <= cz + rz; j++) {
      for (let i = Math.ceil((cx - rx) / cell); i * cell <= cx + rx; i++) {
        const u = i * cell - half - x, v = j * cell - half - z
        const d = -dx * u - dz * v, side = Math.abs(dz * u - dx * v)
        if (d < (s.corridor ? start : -4) || side >= 17 || d >= run + 17) continue
        const k = j * n + i
        if (i <= 0 || j <= 0 || i >= n - 1 || j >= n - 1 ||
          held?.[k] || roadDist[k] < ROAD_FLAT_HALF || taken[k] || heights[k] < 1) continue
        const p = Math.max(0, Math.min(nSteps, (d - start) / cell)), m = Math.min(nSteps - 1, Math.floor(p))
        const target = line[m] + (line[m + 1] - line[m]) * (p - m)
        const weight = smoothstep(17, 6, side) * smoothstep(run + 17, run + cell, d) * (s.corridor ? 1 : smoothstep(-4, 0, d))
        while (deck < cells.length && cells[deck] < k) deck++
        const original = cells[deck] === k ? old[deck] : heights[k]
        const shift = heights[k] - original + weight * apronShift(target - heights[k])
        patch.push(k)
        before.push(heights[k])
        heights[k] = Math.max(1, original + apronShift(shift))
      }
    }
    const first = s.corridor ? s.length : 0
    function sound(d: number) {
      const h = at(d)
      if (Math.max(Math.abs(at(d, -3) - h), Math.abs(at(d, 3) - h)) > 3 * .21255656) return false
      return d < start + cell || Math.abs(h - at(d - cell)) <= cell * .32
    }
    for (let d = first; d <= run; d += Math.min(1, cell * .5)) {
      if (!sound(d)) return false
    }
    // A fractional run begins between the samples taken from the toe.
    if (s.corridor) for (let d = s.corridor.run; d >= first; d--) {
      if (!sound(d)) return false
    }
    // Reject unshavable ridges on the fast run-up that still unload heavy suspensions.
    if (s.corridor) {
      for (let d = start; d <= s.corridor.run - 12; d += cell) {
        if (at(d) - .5 * (at(d - 12) + at(d + 12)) > 1.25) return false
      }
    }
    return true
  }
  function clearToe(s: Shelf) {
    // The loose plates at the nose project farther sideways than the toe.
    // Test both widths against the actual road lines on confined banks.
    for (const d of [0, 8]) {
      const step = (s.width / 2 + (d === 0 ? 7 : 3)) / 3
      for (const w of [-2 * step, 0, 2 * step]) {
        if (!rootClear(data, s.x - s.dirX * d + s.dirZ * w, s.z - s.dirZ * d - s.dirX * w, length2D(step, 4))) return false
      }
    }
    return true
  }
  function cap(x: number, z: number, dx: number, dz: number, gap: number, width: number, river: boolean, landing = 0) {
    const extent = gap + 39, flank = width / 2 + 10
    if (Math.max(Math.abs(x), Math.abs(z)) + extent + flank >= half) return false
    const at = (d: number) => sample.heightAt(x + d * dx, z + d * dz)
    if (river && !surveying && !returning) {
      // Probe both banks before rasterising a deck. Every approach
      // must already have room for the wheels at these samples.
      for (let sign = -1; sign <= 1; sign += 2) {
        for (let d = 0; d <= 16; d += 16) {
          const offset = sign * (gap + d)
          const k = Math.round((z + dz * offset + half) / cell) * n + Math.round((x + dx * offset + half) / cell)
          if (taken[k] || held?.[k] || roadDist[k] < ROAD_FLAT_HALF || heights[k] < 1) return false
        }
        for (const side of [-6, 6]) {
          const k = Math.round((z + dz * sign * gap - dx * side + half) / cell) * n
            + Math.round((x + dx * sign * gap + dz * side + half) / cell)
          if (taken[k] === 1 || heights[k] < 1) return false
        }
        if (sign === landing) continue
        // The corners just behind the nose often meet the river first.
        // Reject a sample only if it lies inside the actual deck raster.
        for (let side = -width / 2; side <= width / 2; side += width / 2) {
          const i = Math.round((x + dx * sign * (gap - 2) + dz * side + half) / cell)
          const j = Math.round((z + dz * sign * (gap - 2) - dx * side + half) / cell)
          const k = j * n + i
          if (!taken[k] && !held?.[k] && roadDist[k] >= ROAD_FLAT_HALF && heights[k] >= 1) continue
          const u = i * cell - half - x, v = j * cell - half - z
          if (sign * (dx * u + dz * v) >= gap - 4 && Math.abs(dz * u - dx * v) <= width / 2 + 2) return false
        }
        // Fast exact pre-probe: dryExit always needs at least 30 m past the far edge.
        if (needDryExit) {
          for (let d = 0; d <= 30; d += cell) {
            const offset = -sign * (gap + d)
            const px = x + dx * offset, pz = z + dz * offset
            if (Math.max(Math.abs(px), Math.abs(pz)) >= half - cell) return false
            const k = Math.round((pz + half) / cell) * n + Math.round((px + half) / cell)
            if (taken[k] === 1 || heights[k] < 1) return false
          }
        }
      }
    }
    const base = (landing ? at(-landing * (gap + 17)) : (at(gap + 17) + at(-gap - 17)) * .5) - .68
    if (base < 2 || base > (river && !surveying ? 110 : 65) || (!landing && Math.abs(at(gap) - at(-gap)) > (river ? 9 : 4))) return false
    if (!river && Math.min(at(gap), at(-gap)) < base + 4) return false
    const rise = river ? 9 : 8
    const rx = Math.abs(dx) * extent + Math.abs(dz) * flank
    const rz = Math.abs(dz) * extent + Math.abs(dx) * flank
    cells.length = levels.length = 0
    for (let j = Math.ceil((z - rz + half) / cell); j * cell <= z + rz + half; j++) {
      for (let i = Math.ceil((x - rx + half) / cell); i * cell <= x + rx + half; i++) {
        const u = i * cell - half - x, v = j * cell - half - z
        const along = dx * u + dz * v
        if (landing * along > 0) continue
        const d = Math.abs(along) - gap, side = Math.abs(dz * u - dx * v)
        if (d >= 39 || side >= flank) continue
        const k = j * n + i
        const apron = returning ? d > 14 || side > width / 2 : d > 24 || side > width / 2 + 2
        if (held?.[k] || roadDist[k] < ROAD_FLAT_HALF || taken[k] >= 2) {
          if (apron) continue
          return false
        }
        // On the narrow returns let the last three metres of plate
        // overhang the bank. Leave the channel and its bed untouched.
        if (d < (returning ? 3 : -4) && river) continue
        if (taken[k] || heights[k] < 1) {
          if (apron) continue
          return false
        }
        const skin = Math.max(0, Math.min(1, 1 - d / 12))
        // Leave room for the broken face. At the back of the glass the
        // recess and its derivative both vanish into the run up.
        const recess = skin * skin * (1.9 + 1.55 * skin * skin)
        const climb = rise * Math.max(0, 1 - Math.max(0, d) / 24) ** 2
        const y = base + climb - Math.min(rise, Math.max(0, -d) * 1.55 + recess)
        if (!apron && Math.abs(y - heights[k]) > (river ? 15 : 9)) return false
        const weight = smoothstep(flank, flank - 9, side) * smoothstep(39, 25, d)
        cells.push(k)
        const offset = (y - heights[k]) * weight * (river ? smoothstep(-4, 0, d) : 1)
        levels.push(heights[k] + (!surveying && d >= 24 ? apronShift(offset) : offset))
      }
    }
    // The outer plates spread up to 7 m sideways and 4 m past the lip.
    // Centre each bounding disc between that edge and the 12 m toe.
    // Three overlapping discs cover the corners without reserving a
    // whole slab width ahead of a lip on the opposite side of a road.
    const band = (width / 2 + 7) / 3, root = length2D(band, 8)
    if (!returning) for (const sign of [-1, 1]) {
      const offset = sign * (gap + 4)
      for (const across of [-2 * band, 0, 2 * band]) {
        if (!rootClear(data, x + dx * offset + dz * across, z + dz * offset - dx * across, root)) return false
      }
    }
    // Try the finished terrain temporarily. No rejected candidate may
    // leave a raised toe behind, even in the apron of a neighbouring cap.
    for (let i = 0; i < cells.length; i++) {
      old[i] = heights[cells[i]]
      heights[cells[i]] = levels[i]
    }
    const shelf = (sign: number, index: number): Shelf => ({
      x: x + sign * gap * dx, z: z + sign * gap * dz, ground: base,
      dirX: -sign * dx, dirZ: -sign * dz, length: 12, width, rise,
      thick: 1.4, overRiver: river, seed: subSeed(data.seed, 16992 + result.length + index),
    })
    const a = shelf(-1, 0), b = shelf(1, landing === -1 ? 0 : 1)
    if (surveying) {
      ledges.push(a, b)
      for (let i = 0; i < cells.length; i++) {
        const k = cells[i]
        forest.set(k, heights[k])
        restore.push(k, old[i])
        taken[k] = 2
      }
      return true
    }
    patch.length = before.length = 0
    if ((landing !== -1 && !fit(a, 2 * gap, !landing)) || (landing !== 1 && !fit(b, 2 * gap, !landing))
      || (river && needDryExit && ((a.corridor && !dryExit(a)) || (b.corridor && !dryExit(b))))
      || !approach(a, b) || !approach(b, a) || (returning && !clearToe(a))) {
      for (let i = patch.length - 1; i >= 0; i--) heights[patch[i]] = before[i]
      for (let i = 0; i < cells.length; i++) heights[cells[i]] = old[i]
      return false
    }
    // Save each pre-grading height once, including the cells where
    // the apron blends over the back of the deck.
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i]
      if (!forest.has(k)) forest.set(k, old[i])
      taken[k] = 2
    }
    for (let i = 0; i < patch.length; i++) {
      const k = patch[i]
      if (!forest.has(k)) forest.set(k, before[i])
      taken[k] = 3
    }
    if (a.corridor) result.push(a)
    if (b.corridor) result.push(b)
    return true
  }
  for (const r of lava.rivers) {
    const p = r.points
    for (let i = 4; i < p.length - 4; i += 2) {
      const a = p[i - 3], b = p[i + 3], u = b.z - a.z, v = a.x - b.x
      const length = Math.sqrt(u * u + v * v)
      if (a.y - b.y > 6 || length < 1 || fireRegionAt(data, p[i].x, p[i].z).canyon < .15) continue
      if ([22, 27, 32, 37].some(gap => cap(p[i].x, p[i].z, u / length, v / length, gap, 22, true))) i += 9
    }
  }
  const riverLips = ledges.length
  const p = fractures(layout, data.settings)
  // Walk each fracture once, starting at a different leg on each seed.
  function dryLedges(limit: number) {
    for (let k = 0; k < p.legs.length && (surveying ? ledges.length : result.length) < limit; k++) {
      const index = (k + (data.seed >>> 0)) % p.legs.length
      const leg = p.legs[index]
      if (leg.length < 44 || (!leg.broad && fireRegionAt(data, leg.x, leg.z).plains > .15)) continue
      // Keep two cells of floor between the toes of opposing walls.
      // A narrower slot can close at both ends in the blend to the flank.
      const gap = Math.max(8, leg.gap), width = Math.min(54, leg.length * .42)
      if (cap(leg.x, leg.z, leg.dx, leg.dz, gap, width, false) || surveying) continue
      if (width > 30 && cap(leg.x, leg.z, leg.dx, leg.dz, gap, 28, false)) continue
      if (leg.length >= 76) for (const d of [-16, 16]) {
        if (cap(leg.x + d * leg.dz, leg.z - d * leg.dx, leg.dx, leg.dz, gap, 22, false)) break
      }
    }
  }

  dryLedges(size * size / 110000)
  surveying = false
  for (let i = restore.length - 2; i >= 0; i -= 2) {
    const k = restore[i]
    heights[k] = restore[i + 1]
    taken[k] = 0
  }
  // Leave the original planting survey alone. Opening a cave restores
  // its entire pre-carve rectangle, including corners outside its disc.
  // Keep one cell for triangles sampled along the shoulders of the deck.
  for (const { ix0, iz0, nx, nz } of openings) {
    for (let j = Math.max(0, iz0 - 1); j < Math.min(n, iz0 + nz + 1); j++) {
      taken.fill(1, j * n + Math.max(0, ix0 - 1), j * n + Math.min(n, ix0 + nx + 1))
    }
  }
  if (lava.lake) disc(lava.lake.x, lava.lake.z, lava.lake.radius + 7)

  // Try both directions before giving up either lip. If just one
  // bank is sound, slide the midpoint to fit the receiving slope.
  let placed = 0
  function crossing(x: number, z: number, u: number, v: number, preferred: boolean) {
    const turns = preferred ? [0, .24, -.24, .46, -.46, .62, -.62] : [0, .24, -.24]
    for (const landing of [0, 1, -1]) {
      for (const turn of turns) {
        const norm = Math.sqrt((u * u + v * v) * (1 + turn * turn))
        const dx = (u + v * turn) / norm, dz = (v - u * turn) / norm
        for (const gap of [22, 18, 26, 30]) {
          if (cap(x, z, dx, dz, gap, 22, true, landing)) return true
        }
      }
      // If a two-way crossing hits a second lava hazard straight ahead, slide
      // slightly along the river before dropping to a one-way bank (#2170).
      if (landing === 0 && preferred) {
        const len = Math.sqrt(u * u + v * v)
        if (len > 0) {
          const tx = -v / len, tz = u / len
          for (const along of [16, -16]) {
            const sx = x + along * tx, sz = z + along * tz
            for (const turn of [0, .35, -.35]) {
              const norm = Math.sqrt((u * u + v * v) * (1 + turn * turn))
              const dx = (u + v * turn) / norm, dz = (v - u * turn) / norm
              for (const gap of [22, 18, 26]) {
                if (cap(sx, sz, dx, dz, gap, 22, true, 0)) return true
              }
            }
          }
        }
      }
    }
    if (!preferred && placed >= 2) return false
    for (const turn of [0, .62, -.62]) {
      const norm = Math.sqrt((u * u + v * v) * (1 + turn * turn))
      const dx = (u + v * turn) / norm, dz = (v - u * turn) / norm
      for (const shift of [-6, 6]) for (const gap of [34, 25]) for (const bank of [1, -1]) {
        if (cap(x + shift * dx, z + shift * dz, dx, dz, gap, 22, true, bank)) return true
      }
    }
    return false
  }

  const wanted = Math.max(2, riverLips / 2)
  needDryExit = true
  for (let i = 0; i < riverLips; i += 2) {
    const a = ledges[i], b = ledges[i + 1]
    if (crossing((a.x + b.x) / 2, (a.z + b.z) / 2, a.dirX, a.dirZ, true)) placed++
  }
  // Search along the stream only for missing crossings.
  function fill(target: number, narrow = false) {
    for (const { points } of lava.rivers) {
      for (let i = 4; i < points.length - 4 && placed < target; i += narrow && placed >= 2 ? 2 : 1) {
        const a = points[i - 3], b = points[i + 3], p = points[i]
        const u = b.z - a.z, v = a.x - b.x
        if (a.y - b.y > 6 || u * u + v * v < 1) continue
        if (result.some(s => (s.x - p.x) ** 2 + (s.z - p.z) ** 2 < 30 * 30)) continue
        if (narrow ? narrowBank(p.x, p.z, u, v) : crossing(p.x, p.z, u, v, false)) {
          placed++
          i += 4
        }
      }
    }
  }
  // On a confined bend, a narrower, single deck can fit between the
  // protected sites. Keep the full steering allowance and both rollouts.
  function narrowBank(x: number, z: number, u: number, v: number) {
    for (const turn of [0, .34, -.34, .72, -.72]) {
      const norm = Math.sqrt((u * u + v * v) * (1 + turn * turn))
      const dx = (u + v * turn) / norm, dz = (v - u * turn) / norm
      for (const bank of [1, -1]) {
        // A tight meander may have a clear exit only if the nose sits
        // farther back on the launching bank. Keep the landing near water.
        for (const gap of [20, 24, 28, 32]) {
          if (cap(x, z, dx, dz, gap, 14, true, bank)) return true
        }
        if (needDryExit) for (const shift of [-6, 6]) for (const gap of [23, 27, 31, 35]) {
          if (cap(x + shift * dx, z + shift * dz, dx, dz, gap, 14, true, bank)) return true
        }
      }
    }
    return false
  }
  if (placed < 2) fill(2)
  if (placed < wanted) fill(wanted)
  if (placed < 2) fill(2, true)
  if (placed < wanted) fill(wanted, true)
  if (placed < 2) {
    // Keep at least two buggy-safe river crossings even on cramped islands.
    needDryExit = false
    fill(2)
    if (placed < 2) fill(2, true)
  }
  needDryExit = false
  dryLedges(ledges.length - 2 * placed + result.length)

  // Commit all the original sites first. The outward drive, its landing
  // and the triangle corners supporting its wheels must stay unchanged.
  const outward = result.filter(s => s.overRiver)
  const missing = outward.filter(s => {
    const c = s.corridor!
    return !outward.some(q => q !== s &&
      Math.abs(q.x - c.x - c.dirX * c.gap) < .01 && Math.abs(q.z - c.z - c.dirZ * c.gap) < .01)
  })
  function protect(s: Shelf) {
    const c = s.corridor!
    // A returning apron must also leave the old boosted flight path alone.
    const span = c.run + c.end
    const cnt = Math.ceil(span / cell)
    for (let i = 0; i <= cnt; i++) {
      const d = i * span / cnt - c.run
      const cx = Math.round((s.x + d * s.dirX + half) / cell)
      const cz = Math.round((s.z + d * s.dirZ + half) / cell)
      const reach = Math.ceil(6 / cell) + 1
      for (let j = cz - reach; j <= cz + reach; j++) {
        if (j < 0 || j >= n) continue
        for (let k = j * n + Math.max(cx - reach, 0); k <= j * n + Math.min(cx + reach, n - 1); k++) {
          if (!taken[k]) taken[k] = 4
        }
      }
    }
  }
  // Eliminate pinched banks before rasterising either width. Screen the
  // smallest plate and an open approach first. fit tests the actual flight.
  function openBank(x: number, z: number, dx: number, dz: number, gap: number) {
    if (Math.max(Math.abs(x), Math.abs(z)) + gap + 39 >= half) return false
    for (let sign = -1; sign <= 1; sign += 2) {
      const ix = (x + dx * sign * gap + half) / cell
      const iz = (z + dz * sign * gap + half) / cell
      const k = Math.round(iz) * n + Math.round(ix)
      if (taken[k] || held?.[k] || roadDist[k] < ROAD_FLAT_HALF || heights[k] < 1) return false
      for (let t = Math.ceil(5 / cell); t * cell <= 30; t++) {
        const i = Math.round(iz + dz * t * sign) * n + Math.round(ix + dx * t * sign)
        if (taken[i] === 1 || heights[i] < 1) return false
        if (sign < 0 && t * cell <= 11 && (taken[i] || held?.[i] || roadDist[i] < ROAD_FLAT_HALF)) return false
        // The two outer tracks must also pass the approach test. The
        // centre alone admits many bends with lava under one wheel.
        for (let w = -6; w <= 6; w += 12) {
          const j = Math.round(iz + dz * t * sign - dx * w / cell) * n + Math.round(ix + dx * t * sign + dz * w / cell)
          if (taken[j] === 1 || heights[j] < 1) return false
        }
      }
    }
    // Estimate the climb before testing the individual deck cells.
    const cx = x - (gap + 6) * dx, cz = z - (gap + 6) * dz
    const toe = sample.heightAt(x - (gap + 17) * dx, z - (gap + 17) * dz)
    if (toe < 2.68 || toe > 110.68 || Math.abs(sample.heightAt(cx, cz) - toe - 4) > 16) return false
    if (Math.abs(toe - sample.heightAt(x - (gap + 2) * dx, z - (gap + 2) * dz) + 4) > 17) return false
    // Round down the shortest trial clearances (33.6, 138.9, 227 m)
    // to screen for sills and other decks. Only fit reserves a lane,
    // using the actual slope, gap and gravity after shaping the bank.
    const strip = {
      x: x - gap * dx, z: z - gap * dz, dirX: dx, dirZ: dz,
      width: 10, run: 32, fullEnd: 135, end: 225,
    }
    for (const p of result) {
      if (touchesLaunch(p.corridor!, cx, cz, length2D(9, 6), size)) return false
      const d = p.length * .5
      if (touchesLaunch(strip, p.x - p.dirX * d, p.z - p.dirZ * d, length2D(p.width * .5 + 4, d), size)) return false
    }
    for (const p of clusters) if (touchesLaunch(strip, p.x, p.z, p.radius, size)) return false
    for (const p of sills) if (touchesLaunch(strip, p.x, p.z, p.radius, size)) return false
    return true
  }
  if (missing.length) {
    for (const s of result) protect(s)
    returning = true
    needDryExit = true
    for (const s of missing) {
      const c = s.corridor!
      const mx = s.x + s.dirX * c.gap * .5, mz = s.z + s.dirZ * c.gap * .5
      // Follow the same river around bends. A nearby branch of the lava
      // network may lead to an entirely different bank.
      let nearest = Infinity, river = lava.rivers[0], centre = 0
      for (const r of lava.rivers) for (let i = 0; i < r.points.length; i++) {
        const p = r.points[i], distance = (p.x - mx) ** 2 + (p.z - mz) ** 2
        if (distance < nearest) { nearest = distance; river = r; centre = i }
      }
      const points = river.points
      // Bound the expensive trials by count, never by elapsed time.
      // Leave room for a different heading when one bank keeps failing.
      let remaining = 96
      search: for (let step = 1; step <= 12; step++) for (const side of [-1, 1]) {
        const i = centre + side * step
        if (i < 3 || i >= points.length - 3) continue
        const p = points[i], left = points[i - 3], right = points[i + 3]
        const offset = Math.abs((p.x - mx) * s.dirZ - (p.z - mz) * s.dirX)
        if (offset < c.width / 2 + 9 || offset > 76 || left.y - right.y > 6) continue
        const u = right.z - left.z, v = left.x - right.x
        const length = length2D(u, v)
        if (length < 1) continue
        const sign = u * s.dirX + v * s.dirZ > 0 ? -1 : 1
        for (const turn of [0, .15, -.15, .3, -.3, .45, -.45, .6, -.6]) {
          const norm = 1 / Math.sqrt(1 + turn * turn)
          const dx = -(s.dirX + s.dirZ * turn) * norm, dz = -(s.dirZ - s.dirX * turn) * norm
          if (sign * (dx * u + dz * v) < .6 * length) continue
          // Try the tightest gaps near the water first. Only grade
          // a candidate after both ends and the wheel tracks are clear.
          let budget = 8
          heading: for (const shift of [2, 4, 0, -2, -4]) for (const across of [2, 0, -2]) for (const gap of [17, 19.5, 21, 27, 30]) {
            const x = Math.round(p.x + (shift - gap) * dx + across * dz) + gap * dx
            const z = Math.round(p.z + (shift - gap) * dz - across * dx) + gap * dz
            if (!openBank(x, z, dx, dz, gap)) continue
            if (--budget < 0) break heading
            if (--remaining < 0) break search
            if (!cap(x, z, dx, dz, gap, 14, true, 1) &&
              !cap(x, z, dx, dz, gap, 10, true, 1)) continue
            protect(result[result.length - 1])
            break search
          }
        }
      }
    }
  }
  const bed: number[] = []
  for (const [k, h] of forest) if (heights[k] !== h) bed.push(k, h)
  data.firePlantingBed = { ledges, cells: new Float32Array(bed) }
  return result
}
