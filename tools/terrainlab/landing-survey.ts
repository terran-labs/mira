/**
 * Does a base's own landing face a wall (#1104)?
 *
 * With `world.spaceBases` 2 a visitor arrives on the base's landing, facing down its lane. The
 * welcome step leaves that bearing alone (a pad on a built lane), so the base's fit owns what
 * stands in front. The coordinator's working rule, 24 December 2026: a landing may face its own
 * base. It is a welcome when the lane ahead can be driven from the pad and every solid part in
 * front stands further away than it is tall; it is a wall when a solid part stands nearer than
 * its own height, or nothing ahead can be driven on.
 *
 *   npx tsx tools/terrainlab/landing-survey.ts [seed,seed,...]
 *
 * One LANDING line per world and a TABLE per planet. "In front" is within `arrival.viewCone`
 * of the lane's bearing and `arrival.wallReach` of the pad. SOLID is the part that stands
 * tallest for its distance (rooms, domes, spires, minarets, plinths; an arch is seen through).
 * OVER is the nearest ramp, deck or bridge whose underside is above the eye: seen under, and
 * reported, not judged. LANE is the first unbroken stretch of paving, ramp or deck within 3 m of the
 * bearing's line and near the pad's grade: where it starts and ends.
 * Sampled from the plan about every 4 m, so a distance is good to some 2 m. Measures only.
 *
 * The plan reading (which kinds are driven on, where each part's top is) follows the #993 lane's
 * arrival-parts.ts.
 */
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import type { ArchPrimitive } from '../../src/world/architecture/grammar'
import { districtFootprintClear } from '../../src/world/architecture/siteFootprint'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { arrivalEyeHeight, arrivalViewCone, arrivalWallReach } from '../../src/world/terrain/arrivalView'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const DRIVEN = new Set<string>(['avenue', 'ramp', 'overpass', 'skybridge', 'deck'])
/** The bottom and top of a part at a place, in the plan's heights; null for what is seen through or lies flat. */
function span(p: ArchPrimitive, x: number, z: number, y: number | undefined): readonly [number, number] | null {
  switch (p.kind) {
    case 'ramp': case 'overpass': case 'skybridge': case 'deck': return y === undefined ? null : [y - p.thickness, y + 0.3]
    case 'plinth': return [-Infinity, p.y]
    case 'dome': return [-Infinity, p.y + Math.sqrt(Math.max(0, p.radius ** 2 - (x - p.x) ** 2 - (z - p.z) ** 2))]
    case 'onion-dome': return [-Infinity, p.y + p.drumHeight + p.domeHeight]
    case 'room': return [-Infinity, p.y + p.ceilingHeight + p.wallThickness]
    case 'spire': case 'minaret': return [-Infinity, p.y + p.height]
    default: return null
  }
}

const asked = (process.argv[2] ?? '1,7,42,4242,90210').split(',').map(Number).filter(Number.isFinite)
const DEG = Math.PI / 180
for (const planet of PLANETS) {
  const tally = { worlds: 0, landings: 0, walls: 0, noLane: 0 }
  for (const seed of [...new Set([canonicalSeed(planet.id), ...asked])].filter(s => Number.isFinite(s) && s > 0)) {
    applyPlanet(planet.id, seed, { fresh: true, resetWorld: true, nameSeed: 0, source: 'preset' })
    params.set('world.spaceBases', 2, 'preset')
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data), size = data.size
    tally.worlds++
    const landing = data.spaceBases?.[0]?.featured
    if (!landing) { console.log(`LANDING ${planet.id} ${seed}: no base landing`); continue }
    tally.landings++
    const pad = sampler.heightAt(landing.x, landing.z), eye = pad + arrivalEyeHeight.value
    const fx = -Math.sin(landing.heading), fz = -Math.cos(landing.heading)
    const cone = arrivalViewCone.value, reach = arrivalWallReach.value
    let solid: { kind: string; at: number; side: number; top: number } | null = null
    let over: { kind: string; at: number; under: number } | null = null
    const lane = new Set<number>()
    for (const base of data.spaceBases ?? []) {
      if (!base.plan) continue
      const plan = base.plan, c = Math.cos(base.yaw), s = Math.sin(base.yaw)
      for (const part of plan.primitives) {
        districtFootprintClear({ ...plan, primitives: [part] }, 0, (px, pz, y) => {
          const dx = wrapDelta(landing.x, base.x + px * c + pz * s, size), dz = wrapDelta(landing.z, base.z - px * s + pz * c, size)
          const ahead = dx * fx + dz * fz, beside = dx * fz - dz * fx, d = Math.hypot(dx, dz)
          if (DRIVEN.has(part.kind) && Math.abs(beside) <= 3 && ahead >= 0 && (y === undefined || Math.abs(base.y + y - pad) < 0.2 * ahead + 1.5)) lane.add(Math.round(ahead / 4))
          const h = span(part, px, pz, y)
          if (!h || d > reach || d < 0.5 || Math.abs(Math.atan2(beside, ahead)) > cone * DEG) return true
          const top = base.y + h[1] - pad, under = base.y + h[0] - pad
          if (DRIVEN.has(part.kind)) {
            if (base.y + h[0] > eye && (!over || d < over.at)) over = { kind: part.kind, at: d, under }
          } else if (top > arrivalEyeHeight.value && (!solid || top / d > solid.top / solid.at)) {
            solid = { kind: part.kind, at: d, side: Math.atan2(beside, ahead) / DEG, top }
          }
          return true
        })
      }
    }
    // The first unbroken stretch of driven surface along the bearing, in 4 m steps: where it starts and ends.
    const steps = [...lane].sort((a, b) => a - b)
    const from = steps.length ? steps[0] * 4 : Infinity
    let to = from
    for (const k of steps) { if (k * 4 > to + 4) break; to = k * 4 }
    const s = solid as { kind: string; at: number; side: number; top: number } | null, o = over as { kind: string; at: number; under: number } | null
    const wall = s !== null && s.at < s.top, noLane = from > 24
    if (wall) tally.walls++
    if (noLane) tally.noLane++
    console.log(`LANDING ${planet.id} ${seed}: pad ${landing.x.toFixed(0)},${landing.z.toFixed(0)} faces ${(((-landing.heading / DEG) % 360) + 360) % 360 | 0} deg; `
      + `SOLID ${s ? `${s.kind} ${s.top.toFixed(1)} m tall at ${s.at.toFixed(1)} m, ${s.side.toFixed(0)} deg aside${wall ? ' WALL' : ''}` : 'none in front'}; `
      + `OVER ${o ? `${o.kind} at ${o.at.toFixed(1)} m, underside ${o.under.toFixed(1)} m up` : 'none'}; `
      + `LANE ${steps.length ? `driven from ${from} m to ${to} m ahead` : 'nothing driven on ahead'}${noLane ? ' NO-LANE' : ''}`)
  }
  if (tally.landings) console.log(`TABLE ${planet.id}: worlds ${tally.worlds}, base landings ${tally.landings}, a solid part nearer than it is tall ${tally.walls}, no driven surface within 24 m ahead ${tally.noLane}`)
}
