/** Oceanless Fire, study #1999. Plan against the original world, then
 * replace the seabed. No new random draws in the existing pass sequence. */
import type { TerrainData, TerrainPass } from './generate'
import { findDrops } from './lava'
import { HeightSampler } from './sampler'
import { launchCorridor, touchesLaunch, type LaunchCorridor } from './launchCorridor'
import { KIND_VOLCANIC, massifArchetype, type TerrainSettings } from './settings'
import { length2D, perlin, pperlin, rng, smoothstep as ease, subSeed } from './noise'
import { fanHeight, makeCountry, reserves, runUp, type Mix, type Site } from './fireCountryStudy'

type XZ = { x: number; z: number }
type Axis = { dx: number; dz: number }
type Point = XZ & { y: number }
type Mouth = Point & Axis
type Sink = XZ & { radius: number; floor: number; rim: number; mouth: Mouth; exit: Point[] }
type Deep = {
  from: number
  to: number
  a: Mouth
  b: Mouth
  roof: XZ & Axis & { width: number; length: number; low: number; high: number }
  shaft: XZ & { radius: number }
  root: XZ & { radius: number }
}
type Basin = XZ & { radius: number; surface: number; floor: number; shelfX: number; shelfZ: number; entry: number }
type Stream = { basin: number; halfWidth: number; points: Point[] }
export interface Country {
  sinks: Sink[]
  deeps: Deep[]
  basins: Basin[]
  streams: Stream[]
  corridors: LaunchCorridor[]
}
const sq = (v: number) => v * v
const dist = (v: number, size: number) => v - size * Math.floor(v / size + 0.5)
const cardinal = [
  { dx: 1, dz: 0 },
  { dx: 0, dz: 1 },
  { dx: -1, dz: 0 },
  { dx: 0, dz: -1 },
]
const SPAN = 450,
  WIDTH = 220

/** Metres to the nearest blocked sample. A conservative chessboard
 * metric includes the four corners of a square apron and wraps both axes. */
function clearance(mask: Uint8Array, n: number, step: number) {
  const m = n - 1
  // Compute in whole cells. The second sweep carries short paths
  // through the tile edges in both directions, including the corners.
  const field = new Uint16Array(n * n)
  for (let k = 0; k < field.length; k++) if (!mask[k]) field[k] = m
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < m; j++) {
      const row = j * n,
        prev = j ? row - n : (m - 1) * n
      for (let i = 0; i < m; i++) {
        const k = row + i
        if (!field[k]) continue
        const l = i ? i - 1 : m - 1,
          r = i + 1 < m ? i + 1 : 0
        const v = 1 + Math.min(field[row + l], field[prev + l], field[prev + i], field[prev + r])
        if (v < field[k]) field[k] = v
      }
    }
    for (let j = m - 1; j >= 0; j--) {
      const row = j * n,
        prev = j < m - 1 ? row + n : 0
      for (let i = m - 1; i >= 0; i--) {
        const k = row + i
        if (!field[k]) continue
        const l = i ? i - 1 : m - 1,
          r = i + 1 < m ? i + 1 : 0
        const v = 1 + Math.min(field[row + r], field[prev + l], field[prev + i], field[prev + r])
        if (v < field[k]) field[k] = v
      }
    }
  }
  const f = new Float32Array(n * n)
  for (let k = 0; k < f.length; k++) f[k] = field[k] * step
  return f
}

export function newLand(d: TerrainData, mix: Mix) {
  const { size, resolution: n, cell, heights: h, roadDist: road, seed } = d
  const half = size / 2,
    m = n - 1,
    old = h.slice(),
    N = h.length
  const ix = (v: number) => Math.floor((dist(v + cell * 0.5, size) + half) / cell)
  const at = (x: number, z: number) => ix(z) * n + ix(x)
  const off = (p: XZ & Axis, u: number, v: number) => ({
    x: dist(p.x + u * p.dx - v * p.dz, size),
    z: dist(p.z + u * p.dz + v * p.dx, size),
  })
  const start = d.spaceBases?.[0]?.featured ?? d.layout.spawns[0]
  const gap = (a: XZ, b: XZ) => length2D(dist(a.x - b.x, size), dist(a.z - b.z, size))
  const { free, ground } = reserves(d, true)
  const stop = new Uint8Array(N),
    shore = new Uint8Array(N)
  for (let k = 0; k < N; k++) {
    if (free[k] < 0.7 || road[k] < 16 || old[k] > 68) stop[k] = 1
    if (old[k] >= 0) shore[k] = 1
  }
  const space = clearance(stop, n, cell)
  const sea = clearance(shore, n, cell)
  const country: Country = { sinks: [], deeps: [], basins: [], streams: [], corridors: [] }
  const protectedLand = new Uint8Array(N)
  const noise = subSeed(seed, 1999)
  const draws = rng(subSeed(seed, 19991))
  const nearRadius = 46 + Math.floor(10 * draws())
  const hotCount = draws() < .35 ? 2 : 3
  const lakeCount = 3 + Math.floor(3 * draws())
  const sinkCount = 4 + Math.floor(3 * draws())
  const bound = (p: XZ, r: number, write: (k: number, x: number, z: number) => void) => {
    const ex = Math.floor(r / cell) + 2,
      cx = ix(p.x),
      cz = ix(p.z)
    for (let j = cz - ex; j <= cz + ex; j++) {
      const row = (j - m * Math.floor(j / m)) * n,
        z = dist(j * cell - half - p.z, size)
      for (let i = cx - ex; i <= cx + ex; i++) {
        const k = row + i - m * Math.floor(i / m),
          x = dist(i * cell - half - p.x, size)
        if (x * x + z * z <= r * r) write(k, x, z)
      }
    }
  }
  function pair() {
    let best = -Infinity,
      site: (XZ & Axis) | undefined
    for (let j = 0; j < m; j += 8)
      for (let i = 0; i < m; i += 8) {
        if (space[j * n + i] < 110) continue
        const x = i * cell - half,
          z = j * cell - half
        for (const axis of cardinal.slice(0, 2)) {
          const mid = { x, z, ...axis }
          let fit = Infinity,
            dry = 0
          // Each sample guards half the width of the roof and both
          // openings. Beyond the rim leave a narrower descending route.
          for (const sign of [-1, 1])
            for (let s = 0; s <= 540; s += 20) {
              const k = at(x + sign * s * axis.dx, z + sign * s * axis.dz)
              const width = s < 250 ? 112 : s < 410 ? 94 : s < 440 ? 70 : 24
              fit = Math.min(fit, space[k] - width)
              dry += Math.min(100, sea[k])
            }
          // Keep the first study's long tunnel inside the central tile.
          const edge = Math.max(Math.abs(x) + axis.dx * 345, Math.abs(z) + axis.dz * 345)
          const score = fit + dry * 0.005 - Math.max(0, edge - half + 156) * 0.45
          if (score > best) {
            best = score
            site = mid
          }
        }
      }
    if (!site) return
    const a = { ...off(site, -SPAN / 2, 0), dx: site.dx, dz: site.dz, y: 12 }
    const b = { ...off(site, SPAN / 2, 0), dx: -site.dx, dz: -site.dz, y: 6 }
    const roof = { ...site, width: WIDTH, length: SPAN, low: 52, high: 52 }
    const shaft = { ...off(a, 213, -38), radius: 8 }
    const root = { ...off(a, 318, -58), radius: 17 }
    country.deeps.push({ from: 0, to: 1, a, b, roof, shaft, root })
    return { best, a, b }
  }
  const plan = pair()
  if (!plan) throw new Error('No sheltered roof on this study world')
  const deep = country.deeps[0]
  const pressure = new Float32Array(N)
  // The lower old lava channel and its hottest banks keep their bed.
  // Periodic pressure benches rise well beyond the original shoreline.
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (old[k] >= 0 || free[k] === 0 || road[k] < 11) continue
      const a = pperlin((i * 6) / m, (j * 6) / m, noise, 6, 6)
      const b = pperlin((i * 15) / m, (j * 15) / m, noise + 1, 15, 15)
      // Folds in a cooling tongue follow its flow. Use whole cycles
      // across both axes, with curled fronts 48 m apart on average.
      const phase = (i * 36 + j * 23) / m + 1.64 * a + .82 * b
      const back = 48 * Math.abs(phase - Math.floor(phase + 0.5))
      pressure[k] = (fanHeight(back) - 1.6) * (1.14 + .52 * b) * ease(5, 25, Math.min(space[k], sea[k]))
      const f = a + 0.26 * b
      const shelf = ease(-0.47, -0.17, f) + ease(0.07, 0.42, f)
      const y = 24 + 22 * shelf + 16 * f + 5 * b
      const fill = Math.min(y, sea[k] * 0.52)
      // Keep the original coast's toe. Let the former shallows bridge
      // to the old ramp approaches without cutting the road surface.
      const toe = Math.min(5 + 3 * b, fill)
      const rise = Math.max(toe, Math.min(fill, space[k] * 0.55))
      h[k] += (rise - old[k]) * free[k] * ease(10, 21, road[k])
    }
  function protect(p: XZ, r: number) {
    bound(p, r, (k) => {
      protectedLand[k] = 1
    })
  }
  // Only the last few metres of an estuary can open into a receiver.
  // Preserve the old river bed and exclude every other reservation.
  const terminal = reserves(d, true, true).free
  const receivers = new Set<XZ>()
  // The terminal cell is already seated at the river's free surface.
  // Grow its receiver on the downstream side, never move the channel.
  for (const r of d.lava.rivers)
    if (r.seaMouth) {
      const tip = r.points[r.points.length - 1],
        prev = r.points[Math.max(0, r.points.length - 4)]
      const du = dist(tip.x - prev.x, size),
        dv = dist(tip.z - prev.z, size),
        len = length2D(du, dv) || 1
      const axis = { x: tip.x, z: tip.z, dx: du / len, dz: dv / len }
      const radius = 36 + Math.floor(18 * draws())
      const body = { ...off(axis, 30, 0), surface: tip.y, radius }
      receivers.add(body)
      r.pool = body
      delete r.seaMouth
      d.lava.pools.push(body)
      if (d.lava.pools.length < hotCount) {
        // In a one-outlet world the feeder crosses a field of vents.
        // Give it a second, separate hot pool on the low side.
        let best = -Infinity,
          place = off(axis, 110, 0)
        for (const u of [60, 90, 120])
          for (const v of [-90, 0, 90]) {
            const p = off(axis, u, v),
              k = at(p.x, p.z)
            if (gap(body, p) < radius + 50 || space[k] < 36) continue
            const score = Math.min(48, space[k]) - old[k] * 0.5 - gap(p, body) * 0.15
            if (score > best) {
              place = p
              best = score
            }
          }
        const other = { ...place, surface: Math.max(2, old[at(place.x, place.z)] - 3), radius: 24 + Math.floor(12 * draws()) }
        receivers.add(other)
        d.lava.pools.push(other)
      }
    }
  for (const p of d.lava.pools) {
    protect(p, p.radius + 34)
    const salt = subSeed(noise, 110 + d.lava.pools.indexOf(p))
    const mouth = d.lava.rivers.find(r => r.pool === p)?.points.at(-1)
    // Preserve existing feeder levels and their open throats. Broken
    // inward ledges cool in shallow lava, leaving a crooked wet edge.
    const lip = (x:number,z:number) => {
      const r = length2D(x,z)
      const open = mouth ? ease(12,23,length2D(p.x+x-mouth.x,p.z+z-mouth.z)) : 1
      const fold = perlin(x / 21,z / 32,salt)
      const lobe = perlin(x / 49,z / 41,salt+1)
      const shore = .89 + open * Math.min(0,.34*fold + .44*lobe - .15)
      return p.surface + (r-p.radius*shore)*.30
    }
    if (!receivers.has(p)) {
      bound(p,p.radius,(k,x,z)=>{
        const edge=length2D(x,z)/p.radius
        if (road[k]<12 || edge<.3) return
        h[k]+=Math.max(0,lip(x,z)-h[k])*ease(.3,.59,edge)*ease(1,.76,edge)
      })
      continue
    }
    bound(p, p.radius + 32, (k, x, z) => {
      if (road[k] < 12 || !terminal[k]) return
      const r = length2D(x, z)
      const y = Math.max(p.surface - 5 + sq(r / p.radius), lip(x,z))
      const blend = terminal[k] * ease(p.radius + 32, p.radius + 2, r) * ease(12, 19, road[k])
      h[k] += (y - h[k]) * blend
      if (free[k] === 0) h[k] = Math.min(h[k], old[k])
    })
  }
  function patch(p: XZ & Axis, lo: number, hi: number, side: number, write: (k: number, u: number, v: number) => void) {
    const mid = off(p, (lo + hi) / 2, 0)
    bound(mid, length2D((hi - lo) / 2, side), (k, x, z) => {
      const u = x * p.dx + z * p.dz + (lo + hi) / 2,
        v = z * p.dx - x * p.dz
      if (u >= lo && u <= hi && Math.abs(v) <= side) write(k, u, v)
    })
  }
  // Leave enough rock above the whole circuit even at the lowest
  // point. The shaft and the hanging roots both have their own bench.
  const roof = deep.roof
  patch(deep.a, -58, SPAN + 58, 205, (k, u, v) => {
    const apron = Math.min(ease(-58, 0, u), ease(SPAN + 58, SPAN, u), ease(205, 110, Math.abs(v)))
    if (apron === 0) return
    const vent = length2D(u - 213, v + 38),
      root = length2D(u - 318, v + 58)
    const ridge = perlin(u / 118, v / 98, noise + 2)
    const quiet = ease(22, 65, vent) * ease(17, 54, root) * ease(53, 100, Math.min(u, SPAN - u))
    const top = 52 + quiet * (10 + 9 * ridge + 5 * ease(-0.1, 0.17, ridge))
    h[k] += (top - h[k]) * apron
    if (Math.abs(v) < 115) protectedLand[k] = 1
  })
  const pathSamples = [-171, -131, -97, -47, 47, 78, 115, 0]
  function addSink(toe: Mouth, radius: number, rim: number, main = false) {
    const centre = off(toe, -radius, 0),
      floor = toe.y
    const depth = rim - floor
    const run = main ? 272 : 204
    function grade(t: number) {
      const q = t < 0.06 ? sq(t) / 0.1128 : t > 0.94 ? 1 - sq(1 - t) / 0.1128 : (t - 0.03) / 0.94
      return floor + depth * q
    }
    const curve = (near:number) => {
      const t=near*(1-near)
      return bend*16*t*t*(1.4-near)
    }
    const bend=perlin(radius*.05,1.58,noise+country.sinks.length)*54
    const exit: Point[] = []
    for (let i = 0; i <= 16; i++) {
      const u = -32 - (run * i) / 16,
        p = off(toe, u, curve(i/16))
      exit.push({ ...p, y: grade(i / 16) })
    }
    const s = { ...centre, radius, floor, rim, mouth: toe, exit }
    country.sinks.push(s)
    const salt = subSeed(noise, 190 + country.sinks.length)
    const stretch = 1.04 + .28 * draws()
    const slump = draws() > .5 ? 1 : -1
    const extent = radius * 2 + 54
    patch(toe, -run - 100, main ? 54 : 135, radius + 96, (k, u, v) => {
      if (!main && (free[k] <= 0 || road[k] < 12 || protectedLand[k])) return
      const span = Math.abs(v)
      // Keep a straight portal and its roof. Away from it the blocks
      // drop along a pair of offset faults, with a remnant on the floor.
      const broken = ease(21,58,span)*ease(0,-32,u)
      const shear = perlin(u/72, v/58, salt), chip = perlin(u/29, v/24, salt+1)
      const r = length2D(u + radius + broken * (v * .15 * slump + 14 * shear),
        Math.max(0,span-22)*stretch) + broken * (19*shear+6*chip)
      const side = r - radius
      const upper = ease(2,21,side)
      const block = ease(25, 11, length2D(u + .86*radius, v - slump*.63*radius) + 6*chip)
      const terrace = .32*ease(-8,4,side)+.42*ease(5,16,side)+.26*ease(22,29,side)
      const fall = 8 * ease(-.32,.08,shear) + 5 * ease(-.18,.26,chip)
      const rock = (depth + 3 - fall)*terrace+block*8 + 1.9*chip
      const face = floor + depth*upper + broken*(rock - depth*upper)
      const behind = main && u >= 0
      const back = main ? 0 : ease(0, 20, u) * ease(135, 86, u) * ease(66, 23, span)
      const wall = behind ? ease(49, 23, side) : Math.max(back, ease(73, 24, side))
      const levee = 4.3 * runUp(Math.abs(side - 24)) * ease(26, 54, span)
      const t = Math.max(0, Math.min(1, (-u - 32) / run))
      const lane = Math.abs(v - curve(t))
      const path = ease(33 + 31*ease(-radius,-radius*2,u) + 12*shear, 10, lane) * ease(-run - 100, -run - 32, u) * ease(-10, -32, u)
      let y = h[k]
      if (u >= -extent || wall > 0) y += (face + levee - y) * wall
      // A constant grade between eased ends, merging into the saddle.
      const bank = 0.004 * sq(Math.min(lane, 13)) * ease(0.02, 0.14, t) * ease(1, 0.88, t)
      y += (grade(t) + bank - y) * path
      h[k] += (y - h[k]) * (main ? 1 : free[k] * ease(11, 21, road[k]))
      if (wall > 0 || path > 0) protectedLand[k] = 1
    })
    return s
  }
  addSink(deep.a, 73 + Math.floor(18*draws()), 52, true)
  addSink(deep.b, 79 + Math.floor(15*draws()), 52, true)
  // One near arrival and the rest in open country. Survey the whole run,
  // including the hillside on the other side of each proposed portal.
  for (let a = 0; a < sinkCount - 2; a++) {
    let chosen: Mouth | undefined,
      best = -Infinity
    const near = a === 0,
      r = near ? nearRadius : 58 + Math.floor(25 * draws()),
      stride = near ? 4 : 6
    pathSamples[7] = r + 84
    for (let j = 0; j < m; j += stride)
      for (let i = 0; i < m; i += stride) {
        const k = j * n + i
        if (space[k] < r + 4 || protectedLand[k]) continue
        const centre = { x: i * cell - half, z: j * cell - half },
          from = gap(start, centre)
        if (near && from > 300) continue
        const roofX = dist(centre.x - roof.x, size),
          roofZ = dist(centre.z - roof.z, size)
        if (
          Math.abs(roofX * roof.dx + roofZ * roof.dz) < SPAN / 2 + 192 &&
          Math.abs(roofZ * roof.dx - roofX * roof.dz) < 315
        )
          continue
        let spacing = size
        for (const s of country.sinks) spacing = Math.min(spacing, gap(s, centre))
        if (spacing < 326) continue
        for (const axis of cardinal) {
          let margin = space[k] - r
          for (const s of pathSamples) {
            const cell = at(centre.x + axis.dx * s, centre.z + axis.dz * s)
            if (protectedLand[cell]) {
              margin = -100
              break
            }
            margin = Math.min(margin, space[cell] - (s > 0 ? 49 : 34))
          }
          if (margin < -12) continue
          const score =
            Math.min(margin, 80) +
            Math.min(space[k], 180) * 0.25 +
            (near ? -from * 0.76 : Math.min(spacing, 570) * 0.16 + Math.min(145, sea[k]) * 0.48)
          if (score > best) {
            best = score
            chosen = { ...off({ ...centre, ...axis }, r, 0), ...axis, y: near ? 4 : Math.max(6, h[k] - 30) }
          }
        }
      }
    if (chosen) addSink(chosen, r, chosen.y + 30 + Math.floor(5 * draws()))
  }
  // Measure the rock from crest to crest, above both mouth faces.
  patch(deep.a, 21, SPAN - 21, WIDTH / 2, (k) => {
    roof.high = Math.max(roof.high, h[k])
    roof.low = Math.min(roof.low, h[k])
    protectedLand[k] = 1
  })
  // The circle only bounds the surface for the liquid query. The bed
  // crosses that plane inside the disc on its own scalloped shoreline.
  const wet = new Uint8Array(N)
  for (const p of d.lava.pools)
    bound(p, p.radius + 3, (k) => {
      wet[k] = 1
    })
  for (const r of d.lava.rivers)
    for (const p of r.points)
      bound(p, r.width * 0.5 + 3, (k) => {
        wet[k] = 1
      })
  if (d.lava.lake)
    bound(d.lava.lake, d.lava.lake.radius, (k) => {
      wet[k] = 1
    })
  const roomForWater = clearance(protectedLand, n, cell)
  function bowl(p: XZ & Axis, radius: number, surface: number) {
    const salt = subSeed(seed, 21000 + country.basins.length)
    const width = .80 + .10 * draws()
    const deep = .25 + draws() * .14
    const entry = radius * (width - deep * (1 - width))
    const depth = Math.min(20, radius*(1+deep)*width*(.14+.027*draws()))
    const basin = { x:p.x, z:p.z, shelfX:p.dx, shelfZ:p.dz, radius, surface, floor:surface-depth, entry }
    const side = draws() < .5 ? -1 : 1
    const horn = draws()*.58-.28, cross = .38+.19*draws()
    const island = radius>80 && draws()<.5
    const bias = draws()*.7-.35
    const halfLane = 11 + draws()*6
    country.basins.push(basin)
    bound(p,radius+47,(k,x,z)=>{
      if(protectedLand[k]||!free[k]||road[k]<12)return
      const u=x*p.dx+z*p.dz, v=z*p.dx-x*p.dz
      const a=u+deep*radius,b=v*side
      const ray=(length2D(a,b*Math.sqrt(1-deep*deep))-deep*a)/(1-deep*deep)
      const r=length2D(x,z)
      const folding=perlin(x/55,z/49,salt)
      const fine=perlin(x/18,z/26,salt+1)
      const irregular=ease(halfLane,halfLane+18,Math.abs(v)+Math.max(0,-a)*.65)
      // A flanking headland and the opposing narrow bay interrupt
      // the older caldera. The gentle side keeps its measured slope.
      const spit=ease(.57,.14,length2D(u/radius-horn,b/radius-cross))
      const bay=ease(.47,.09,length2D(u/radius+horn,b/radius+.7))
      const bend = Math.min(.93, Math.max(.39,
        .70 + .32*folding + .11*fine - .33*spit + .37*bay + bias*u*b/(radius*radius)))
      const extent = width + irregular*(bend-width)
      const shore = ray-radius*extent
      const rim = Math.min(shore*(.15+.24*irregular),Math.max(4,(r-radius)*.25+8+4*folding))
      let y = surface + (shore>0?rim:depth*shore/(radius*extent))
      if(island) {
        const rock=length2D((u+radius*.22)*.77,(b+radius*.32)*1.24)+4*fine
        y=Math.max(y,surface+4-.39*rock)
      }
      // Blend against the cut itself. A constant apron around the
      // bounding disc would leave an artificial ridge outside the bay.
      const edge = Math.max(0,Math.min(r-radius+5,shore, (r-radius)*.54 + 15*folding + 9*fine))
      const tie = Math.max(ease(46,15,shore),ease(38,1,edge)*ease(47,2,r-radius))
      h[k]+=(y-h[k])*tie*free[k]*ease(12,21,road[k])
      protectedLand[k]=1
      if(h[k]<=surface+.35)wet[k]=1
    })
    return basin
  }
  function spring(b: Basin, axis: Axis, run: number) {
    const p = { ...b, ...axis },
      points: Point[] = [],
      halfWidth = 7
    const crest = b.radius + run,
      reach = run + 10
    // The points and the bed use the same gently bending centre line.
    // Never put a wrapped coordinate jump into a river segment.
    const bend = perlin(b.x / 87, b.z / 121, noise)
    const curve = (t: number) => t * (1 - t) * (74 - 172 * t + 74 * bend)
    const head = (t: number) => b.surface + 0.085 * reach * t
    const count = Math.floor(reach / 6) + 1
    for (let i = count; i >= 0; i--) {
      const t = i / count,
        u = b.radius - 10 + t * reach,
        v = curve(t)
      points.push({ x: p.x + u * p.dx - v * p.dz, z: p.z + u * p.dz + v * p.dx, y: head(t) })
    }
    country.streams.push({ basin: country.basins.length - 1, halfWidth, points })
    patch(p, b.radius * .32, crest + 32, 54, (k, u, v) => {
      const t = Math.min(1, Math.max(0, (u - b.radius + 10) / reach))
      const r = length2D(v - curve(t), Math.max(0, u - crest))
      const y = head(t) - 1.8 + 0.042 * sq(Math.min(r, 13)) + 0.32 * Math.max(0, r - 13)
      const blend = ease(32, 11, r) * ease(b.radius*.32, b.radius*.55, u)
      const bed = u < b.radius ? Math.min(h[k], y) : y
      h[k] += (bed - h[k]) * blend
      if (blend) protectedLand[k] = 1
      if (r <= halfWidth + cell) wet[k] = 1
    })
  }
  const clearAt = (p: XZ) => {
    const k = at(p.x, p.z)
    return Math.min(space[k], roomForWater[k])
  }
  for (let lake = 0; lake < lakeCount; lake++) {
    const near = lake === 0,
      radius = near ? 50+Math.floor(draws()*7) : lake===1 ? 88+Math.floor(draws()*28) : 62+Math.floor(draws()*36)
    let best = -Infinity,
      pick: (XZ & Axis) | undefined
    const stride = near ? 3 : 6
    for (let j = 0; j < m; j += stride)
      for (let i = 0; i < m; i += stride) {
        const k = j * n + i,
          clear = Math.min(space[k], roomForWater[k])
        if (clear < radius + 9) continue
        const p = { x: i * cell - half, z: j * cell - half },
          from = gap(start, p)
        if (near && from > 300) continue
        let spacing = size
        for (const b of country.basins) spacing = Math.min(spacing, gap(b, p))
        if (spacing < 370) continue
        if (country.streams.some(line=>line.points.some(q=>gap(q,p)<radius+56)))continue
        for (const axis of cardinal) {
          const q = { ...p, ...axis }
          const edge = off(q, radius, 0),
            bank = h[at(edge.x, edge.z)]
          const s =
            Math.min(115, clear - radius) +
            Math.min(35, bank - h[k]) +
            (near ? -from * 0.45 : Math.min(720, spacing) * 0.15) -
            Math.max(0, Math.max(Math.abs(p.x), Math.abs(p.z)) + radius + 45 - half)
          if (s > best) {
            pick = q
            best = s
          }
        }
      }
    if (!pick) continue
    const bank = off(pick, radius, 0)
    const surface = Math.max(14, Math.min(58, (h[at(pick.x, pick.z)] + h[at(bank.x, bank.z)]) * 0.5 - 3))
    const b = bowl(pick, radius, surface)
    if (near || country.streams.length >= 2) continue
    let dir: Axis | undefined,
      run = 0,
      score = -Infinity
    for (const axis of cardinal) {
      if (pick.dx === axis.dx && pick.dz === axis.dz) continue
      const q = { ...pick, ...axis }
      for (let s = radius; s <= radius + 172; s += 12) {
        const c = off(q, s, 0)
        if (
          clearAt(c) < 54 ||
          Math.max(Math.abs(c.x), Math.abs(c.z)) > half - 38 ||
          country.basins.some((a) => a !== b && gap(a, c) < a.radius + 58)
        )
          break
        if (s < radius + 85) continue
        const y = h[at(c.x, c.z)]
        const merit = (s - radius) * 0.1 - Math.abs(y - surface - (s - radius) * 0.085)
        if (merit > score) {
          dir = axis
          run = s - radius
          score = merit
        }
      }
    }
    if (dir) spring(b, dir, run)
  }
  // The driver needs a clear approach, yet forest soil continues
  // underneath. Reserve the route for plants in structuralOccupancy.
  bound(deep.shaft,25,(k,x,z)=>{
    ground[k]*=ease(16,23,length2D(x,z)+5*perlin(x/15,z/19,noise))
  })
  const apron = clearance(protectedLand, n, cell)
  for (let k = 0; k < N; k++) {
    const ramp = ease(0, 22, apron[k])
    if (pressure[k]) h[k] += pressure[k] * ramp
    free[k] *= ramp
  }
  const primary = country.sinks[2]
  d.fireCountry = country
  return { country, space, sea, free, ground, plan, protectedLand, old, at, off, bound, primary, wet }
}

/** Calculate coverage over the available dry surface. A lake, a root
 * chamber and an approach from the landing are centres of old ground.
 * The three histories have different breadth and orientation, while all
 * share the same cave, drainage and road survey. */
export function districts(d: TerrainData, mix: Mix, land: ReturnType<typeof newLand>) {
  const { country, ground, free, protectedLand, off, wet, bound } = land
  const { heights: h, roadDist: road, size, cell, resolution: n } = d
  const m = n - 1,
    N = h.length
  const root = country.deeps[0].root
  const start = d.spaceBases?.[0]?.featured ?? d.layout.spawns[0]
  const nuclei = [root, ...country.basins, start]
  const edge = new Float32Array(N).fill(600)
  for (let i = 0; i < nuclei.length; i++) {
    const p = nuclei[i]
    const axis = cardinal[i % 2],
      salt = subSeed(d.seed, 19921 + i)
    const stretch = mix === 'garden' ? 1.26 : mix === 'swell' ? 1.52 : 1.09
    const tilt = mix === 'swell' ? -0.39 : 0.29
    bound(p, 560, (k, x, z) => {
      const u = x * axis.dx + z * axis.dz,
        v = z * axis.dx - x * axis.dz
      const gap = length2D(u / stretch, v + tilt * u)
      if (gap > 430 || gap > edge[k] + 45) return
      const margin = gap + 52 * perlin(x / 150, z / 137, salt) + 14 * perlin(x / 47, z / 53, salt + 1)
      edge[k] = Math.min(edge[k], margin)
    })
  }
  const bins = new Uint32Array(500)
  let dry = 0
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (!wet[k]) dry++
      if (wet[k] || road[k] < 8 || h[k] < 1 || h[k] > 110) ground[k] = 0
      if (ground[k] > 0.5 && edge[k] < 500) bins[Math.max(0, Math.floor(edge[k]))]++
    }
  let radius = 0,
    total = 0
  while (radius < 400 && total < dry * 0.316) total += bins[radius++]
  const deposit = new Float32Array(N)
  for (let k = 0; k < N; k++) {
    const margin = radius - edge[k]
    deposit[k] = ground[k] * ease(-2, 2, margin)
    ground[k] *= ease(-32, 2, margin)
    free[k] *= protectedLand[k] || wet[k] || road[k] < 12 ? 0 : ease(-20, 16, margin)
  }
  const sites = makeCountry(d, mix, { ground, free })
  // Resolve fragmented old ground against the same 43 to 57 degree
  // visibility test as the material. The retained field is always raw.
  const seen = new Int32Array(N),
    queue = new Uint32Array(N)
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const k = j * n + i
      if (deposit[k] * 254 < 139.5) continue
      const dx = h[k + 1] - h[i ? k - 1 : k + m - 1],
        dz = h[k + n] - h[j ? k - n : k + (m - 1) * n]
      const up = (2 * cell) / Math.sqrt(dx * dx + dz * dz + 4 * cell * cell)
      // Match quantization to the sampler's cache byte before
      // identifying any free-standing flecks.
      if (Math.floor(254 * deposit[k] * ease(0.544639, 0.731354, up) + 0.5) >= 140) seen[k] = -1
    }
  const parts: { id: number; count: number }[] = []
  let tail = 0,
    id = 0
  function add(k: number) {
    if (seen[k] !== -1) return
    seen[k] = id
    queue[tail++] = k
  }
  for (let k = 0; k < N; k++)
    if (seen[k] === -1) {
      ++id
      tail = 0
      add(k)
      for (let a = 0; a < tail; a++) {
        const p = queue[a],
          i = p % n
        add(i ? p - 1 : p + m - 1)
        add(i === m - 1 ? p - m + 1 : p + 1)
        add(p < n ? p + (m - 1) * n : p - n)
        add(p >= (m - 1) * n ? p - (m - 1) * n : p + n)
      }
      if (tail * cell * cell >= 3000) parts.push({ id, count: tail })
    }
  const keep = new Uint8Array(id + 1)
  parts.sort((a, b) => b.count - a.count)
  for (const p of parts.slice(0, 6)) keep[p.id] = 1
  for (let k = 0; k < N; k++) if (seen[k] && !keep[seen[k]]) deposit[k] = 0
  for (let j = 0; j < n; j++) {
    deposit[j * n + m] = deposit[j * n]
    deposit[m * n + j] = deposit[j]
  }
  d.fireSoil = deposit
  return { parts, radius, sites }
}

/** Survey the actual crest after all height changes. Reject approaches
 * with objects, water or a second drop in the run. Keep trees out of
 * both the uphill run and the rollout using the shared shelf profile. */
function openings(d: TerrainData, land: ReturnType<typeof newLand>, sites: Site[]) {
  const { country, at, off, wet } = land
  const height = new HeightSampler(d)
  const gravity = (d.settings as { gravity?: number }).gravity ?? 9.81
  function fit(p: XZ & Axis, distance: number, gap: number, delta: number) {
    const guide = (r: number) => height.heightAt(p.x + p.dx * r, p.z + p.dz * r)
    let best = 0,
      crest = 0
    for (let r = distance - delta; r <= distance + delta; r += 2) {
      const top = guide(r),
        grade = (top - guide(r - 8)) / 8
      if (grade < 0.22 || grade > 0.72 || top < guide(r + 3) || top < guide(r + gap) + 1) continue
      const score = grade - Math.abs(grade - 0.42) * 0.8 - Math.abs(r - distance) * 0.006
      if (score > best) {
        best = score
        crest = r
      }
    }
    if (!best) return
    const lip = { ...off(p, crest, 0), dirX: p.dx, dirZ: p.dz, width: 8 }
    const c = launchCorridor(lip, gap, (guide(crest) - guide(crest - 8)) / 8, gravity, (t) => guide(crest + t))
    if (!c) return
    const { size } = d
    if (
      d.bladeClusters?.some((a) => touchesLaunch(c, a.x, a.z, a.radius, size)) ||
      d.fireShelves?.some((a) => touchesLaunch(c, a.x, a.z, a.width / 2, size)) ||
      d.vents.some((a) => touchesLaunch(c, a.x, a.z, a.size, size)) ||
      d.spaceBases?.some((a) => touchesLaunch(c, a.x, a.z, a.plinthRadius, size)) ||
      d.caverns?.some((a) => touchesLaunch(c, a.centreX, a.centreZ, a.clearRadius, size)) ||
      country.deeps.some((a) => touchesLaunch(c, a.shaft.x, a.shaft.z, 25, size))
    )
      return
    for (let r = -c.run; r < c.end; r += 4) {
      for (let w = -10; w <= 10; w += 4) {
        const q = off(p, crest + r, w)
        if (wet[at(q.x, q.z)]) return
      }
    }
    country.corridors.push(c)
  }
  for (const s of country.sinks) {
    const { dx, dz } = s.mouth
    for (const sign of [-1, 1]) {
      const axis = { dx: dz * sign, dz: -dx * sign }
      fit({ ...s, ...axis }, -22 - (s.radius + 24) / 1.15, 35, 12)
    }
  }
  for (const s of sites)
    for (const sign of [-1, 1]) {
      const axis = { x: s.x, z: s.z, dx: s.dx * sign, dz: s.dz * sign }
      if (s.form === 'fan') fit(axis, 24, 19, 10)
      if (s.form === 'bench' || s.form === 'ring') fit(axis, s.a, 20, 22)
    }
}

export function oceanlessStudy(s: TerrainSettings) {
  const name = (s as { study1999?: Mix }).study1999
  return s.kind === KIND_VOLCANIC &&
    s.look === 0 &&
    massifArchetype(s) === 1 &&
    !s.dry &&
    (name === 'forest' || name === 'garden' || name === 'swell')
    ? name
    : undefined
}

// Study adapter only. The liquid pass owns the final indexing order.
function fillStudyWater(d: TerrainData, country: Country) {
  const liquid = 'water' as const
  const pools = country.basins.map(({ x, z, radius, surface }) => ({ x, z, radius, surface, liquid }))
  d.lava.pools.push(...pools)
  for (const { basin, points, halfWidth } of country.streams) {
    const xs = points.map((p) => p.x),
      zs = points.map((p) => p.z)
    const bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
    d.lava.rivers.push({ points, bounds, pool: pools[basin], width: 2 * halfWidth, drops: findDrops(points), liquid })
  }
}

export const fireSinksStudy: TerrainPass = {
  name: 'fireSinksStudy',
  run(d) {
    const mix = oceanlessStudy(d.settings)
    if (!mix) return
    const land = newLand(d, mix)
    const { sites } = districts(d, mix, land)
    openings(d, land, sites)
    fillStudyWater(d, land.country)
    d.settings.landlocked = 1
  },
}
