import { worldIdForLook } from '../../../shared/recipes'
import { alienSite } from '../moonAlienBase/site'
import { moonMarkerSite } from '../terrain/moonMarkerLayout'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { HeightSampler } from '../terrain/sampler'
import { ARCH_PALETTES, type ArchMaterialRole, type SpaceBasePlan } from './grammar'
import { arrivalGroundOf, baseParts } from '../terrain/spawn'
import { inSquares } from './siteFootprint'
import { entrance, gateHalfLength, flatFraction, lunarCircuit, offset, recovery, roadMesh, type Ground, type Point, type Ribbon, type Section } from './lunarCircuit'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'
import type { SpaceBasePlacement } from './spaceBaseLayout'

const reach = 640
// Reserve the circuit, including the outer wall above the north bank.
// Leave the open corners available to the rest of the Moon.
const bounds = [
  [-390, -130, -337, 125], [-240, 24, 100, 340], [-24, 347, -392, 112],
  [-395,-345,100,455], [entrance.x-25,entrance.x+25,100,455], [-390,246,420,562],
]
function overlaps(u: number, v: number, r: number) {
  for (const [left, right, near, far] of bounds) {
    const x = Math.max(left-u, 0, u-right), z = Math.max(near-v, 0, v-far)
    if (x*x+z*z <= r*r) return true
  }
  return false
}

export function coursePoint(site: { x: number; z: number; yaw: number }, u: number, v: number) {
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  return { x: site.x+c*u+s*v, z: site.z-s*u+c*v }
}

type Builder = Parameters<BaseDetail>[0]

/** Look for a shelf with an open approach. The park leaves the arrival pad,
 * existing architecture and the crater alone. Everything is in metres. */
export function periluneSite(sampler: HeightSampler): SpaceBasePlacement | undefined {
  const { settings, size, seed, spaceBases, monument, layout, architectures, arches } = sampler.data
  if (worldIdForLook(settings.look) !== 'moon' || !settings.spaceBases || size <= 2*reach) return
  if (sampler.data.raceway && !sampler.data.built?.length) return sampler.data.raceway
  const arrival = arrivalGroundOf(sampler)
  const human = spaceBases?.[0] ?? arrival
  const alien = alienSite(sampler, moonMarkerSite(sampler.data))
  const startY = sampler.heightAt(arrival.x, arrival.z)
  // A featured district's radius includes empty ground hundreds of metres
  // from its buildings. Reserve the actual buildings and the landing instead.
  const stayClear = [
    // Keep the whole approach, including its lit fins, beyond the 120 m
    // launch sightline (#1119). Reserve every bearing so a change of
    // welcome heading cannot move the circuit or turn it into a wall.
    { ...arrival, r: 120 },
    ...(spaceBases ?? []).slice(1).map(p => ({ ...p, r: p.footprintRadius })),
    ...(spaceBases?.length ? inSquares(baseParts(sampler), 24) : []),
    ...(architectures ?? []).map(p => ({ ...p, r: p.radius * p.scale })),
    ...(arches ?? []).map(p => ({ ...p, r: p.halfSpan })),
    ...layout.spawns.map(p => ({ ...p, r: 80 })),
    ...(monument ? [{ ...monument, r: monument.radius }] : []),
    ...(sampler.data.built ?? []).map(p => {
      const dx = wrapDelta(p.x, p.x2, size), dz = wrapDelta(p.z, p.z2, size)
      return { x: p.x + dx/2, z: p.z + dz/2, r: p.r + Math.hypot(dx, dz)/2 }
    }),
  ]
  let best = Infinity, where: { x: number; y: number; z: number; yaw: number } | undefined
  // Try the four cardinal approaches. The driver should reach the toe
  // quickly, but the circuit itself must also stay on the human side.
  const cell = sampler.data.cell
  const snap = (v: number) => wrapCoord(Math.round(v/cell)*cell, size)
  for (const yaw of [0, Math.PI/2, Math.PI, -Math.PI/2]) {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const foot = coursePoint({ x: 0, z: 0, yaw }, entrance.x, entrance.z)
    for (let i = -16; i <= 16; i++) for (let j = -16; j <= 16; j++) {
      const dx = i*32, dz = j*32
      const distance = Math.hypot(dx, dz)
      if (distance >= best || distance >= Math.min(600, size/4-cell)) continue
      const x = snap(arrival.x-foot.x+dx), z = snap(arrival.z-foot.z+dz)
      const home = wrapDistance(x,z,human.x,human.z,size)
      const far = alien ? wrapDistance(x,z,alien.x,alien.z,size) : Infinity
      if (home >= far || far < reach+distance || distance+home >= best) continue
      if (stayClear.some(p => {
        const u = wrapDelta(x, p.x, size), v = wrapDelta(z, p.z, size)
        return overlaps(c*u-s*v, s*u+c*v, p.r)
      })) continue
      const ground = (a: number, b: number) => sampler.heightAt(x+c*a+s*b, z-s*a+c*b)
      const toe = ground(entrance.x, entrance.z)
      let rough = 0
      for (let a = -24; a <= 24; a += 8) for (let b = -16; b <= 16; b += 8) {
        rough = Math.max(rough, Math.abs(ground(entrance.x+a, entrance.z+b) - toe))
      }
      const approach = home + distance + Math.max(0, home*1.5-far)*3 + 10*rough + 9*Math.abs(toe - startY)
      if (approach >= best) continue
      let high = -Infinity
      for (const [left,right,near,far] of bounds) {
        for (let a = left; a <= right; a += 32) for (let b = near; b <= far; b += 32) {
          high = Math.max(high, ground(a, b))
        }
      }
      const returnToe = ground(recovery.x, recovery.z)
      const score = approach + 9*(high-Math.min(toe,returnToe)) + 4*Math.abs(toe-returnToe)
      if (score < best) {
        best = score
        where = { x, y: Math.max(high + 18, toe + 34, returnToe+20), z, yaw }
      }
    }
  }
  if (!where) return
  // Refine the height against the actual terrain lattice, including bank edges.
  for (const [left,right,near,far] of bounds) {
    for (let a = left; a <= right; a += cell) for (let b = near; b <= far; b += cell) {
      const { x, z } = coursePoint(where, a, b)
      where.y = Math.max(where.y, sampler.heightAt(x,z) + (b < -190 ? 24 : 17))
    }
  }
  const plan: SpaceBasePlan = {
    archetype: 'geodesic-overpass', title: 'Perilune', subtitle: 'Lunar aerodrome', seed, perilune: true,
    palette: { ...ARCH_PALETTES.moon, deck: '#344359', trim: '#182335', accent: '#ff9137', glow: '#73ecff' },
    footprintRadius: reach, scaleVehiclePose: { x: 0, y: 1, z: 190, yaw: 0 }, primitives: [],
  }
  return { ...where, archetype: plan.archetype, plan, look: settings.look, seed, footprintRadius: reach, plinthRadius: 0 }
}

/** Grade only the two drive-through gates. Use the terrain lattice before
 * it goes to rendering or Rapier, and keep the pre-grading site so that
 * a gate cannot move the course by improving its own site score. */
export function gradeRaceway(data: HeightSampler['data']) {
  if (worldIdForLook(data.settings.look) !== 'moon' || !data.settings.spaceBases) return
  const sampler = new HeightSampler(data)
  const site = periluneSite(sampler)
  if (!site) return
  data.raceway = site
  const { cell, size, resolution: n, heights } = data
  for (const gate of [entrance, recovery]) {
    const centre = coursePoint(site,gate.x,gate.z)
    // Cap the change of elevation so both sides of the dip stay driveable.
    const floor = Math.max(site.y-64,sampler.heightAt(centre.x,centre.z))
    // Snap once. At half-cell coordinates a tiny yaw error can round
    // adjacent samples onto the same vertex and leave holes in the gate.
    const cx = Math.round((centre.x+size/2)/cell), cz = Math.round((centre.z+size/2)/cell)
    const c = Math.round(Math.cos(site.yaw)), s = Math.round(Math.sin(site.yaw))
    const vertex = (v: number) => ((v%(n-1))+(n-1))%(n-1)
    const radius = Math.ceil(150/cell)
    for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) {
      const ix = vertex(cx+c*i+s*j), iz = vertex(cz-s*i+c*j)
      const at = iz*n+ix
      const side = Math.max(0,Math.abs(i*cell)-26)
      const along = Math.max(0,Math.abs(j*cell)-gateHalfLength-10)
      const t = Math.min(1,Math.hypot(side,along)/90)
      if (t === 1) continue
      // Recess the subgrade under the road. Keep the asphalt flush
      // with the dust along the edges, even in distant terrain LODs.
      const inset = Math.min(1,Math.max(0,(15-Math.abs(i*cell))/6))
      const y = floor - 1.2*inset*Math.max(0,1-along/50) + (heights[at]-floor)*t*t*(3-2*t)
      heights[at] = y
      // The seam sealer averages the two copies. Write both, including
      // the far corner, or the previous crater cuts back into the road.
      if (!ix) heights[at+n-1] = y
      if (!iz) heights[at+n*(n-1)] = y
      if (!ix && !iz) heights[n*n-1] = y
    }
  }
}

function pier(m: Builder, r: Section, ground: Ground, lod: SpaceBaseLod, shift = 0) {
  // A level cap pokes through a high bank. Recess its full radius below
  // the lower edge, then join the tilted soffit with two angled braces.
  const [x, top, z] = offset(r, shift, -1.35)
  const y = top - 3.6 * Math.hypot(r.up[0], r.up[2]) / r.up[1]
  const bottom = Math.min(ground(x-3, z), ground(x+3, z), ground(x, z-3), ground(x, z+3)) - 2
  if (y <= bottom) return
  const sides = [12, 8, 6, 5][lod]
  m.addCylinder('trim', x, bottom, z, 2.8, 1.5, y-bottom, sides, true)
  if (lod < 3) {
    m.addCylinder('shell', x, y-3.1, z, 1.55, 3.4, 3.2, sides, false)
    m.addCylinder('accent', x, y-3.6, z, 1.65, 1.65, 0.4, sides, false)
  }
  if (lod < 2 || y < top-0.5) for (const side of [-1, 1]) {
    m.addBeam('shell', [x, y-6, z], offset(r, shift+side*7, -1.1), 0.62)
  }
}

/** Two open trusses cradle the unsupported span. Their depth grows to the
 * crown. Keep the outer chords at every distance so the silhouette holds. */
function loopArch(m: Builder, rows: Section[], lod: SpaceBaseLod) {
  const first = 64, last = rows.length-1-first
  for (const side of [-1, 1]) {
    const foot = (i: number) => offset(rows[i], side*(rows[i].half-1.4), -1.1)
    const chord = (i: number) => {
      const wave = Math.sin(Math.PI*(i-first)/(last-first))
      return offset(rows[i], side*(rows[i].half-1.4+2*wave), -1.15-5.5*wave)
    }
    const step = lod === 3 ? 16 : 8
    for (let i = first; i < last; i += step) {
      const a = chord(i), b = chord(i+step)
      m.addBeam(i%64 < 16 ? 'accent' : 'shell', a, b, .67, true)
      if (lod < 2) {
        const light = (j: number) => offset(rows[j], side*(rows[j].half+.34), -.46)
        if (i%32 < 16) m.addBeam('glow', light(i), light(i+step), .15)
      }
    }
    const bay = lod < 3 ? 16 : 32
    for (let i = first; i < last; i += bay) {
      const apex = chord(i+bay/2)
      m.addBeam('shell', foot(i), apex, .32, true)
      m.addBeam('shell', apex, foot(i+bay), .32, true)
    }
  }
}

/** The high lane shares its inner edge with the main banking. Keep the
 * amber outside line visible even when the truss details drop away. */
function drawOuterLane(m: Builder, rows: Section[], lod: SpaceBaseLod) {
  const stride = [1, 1, 2, 4][lod]
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i-1].rim, b = rows[i].rim
    if (!a || !b) continue
    for (let j = stride; j < a.length; j += stride) {
      const p = a[j], q = a[j-stride], r = b[j-stride], s = b[j]
      const paint = j === a.length-1 ? 'accent' : 'deck'
      m.addTri(paint, p.centre, q.centre, r.centre, false, [p.up, q.up, r.up])
      m.addTri(paint, p.centre, r.centre, s.centre, false, [p.up, r.up, s.up])
      m.addQuad('trim', offset(q, 0, -1.05), offset(p, 0, -1.05),
        offset(s, 0, -1.05), offset(r, 0, -1.05))
    }
    if (lod < 2 && i%8 === 4) {
      // Follow the underside. A straight chord would emerge through
      // the riding surface as the high lane rolls past vertical.
      for (let j=0; j<8; j+=2) {
        m.addBeam('shell', offset(a[j],0,-1.65), offset(a[j+2],0,-1.65), .48)
      }
    }
  }
}

/** Sweep an edged box girder. Paint bands replace the deck where they run,
 * so markings follow the bank and the raised shoulders. */
function drawRibbon(m: Builder, road: Ribbon, lod: SpaceBaseLod, ground: Ground) {
  const { rows, id } = road
  const access = id === 'access' || id === 'recovery'
  const jump = id.startsWith('jump'), landing = id.startsWith('land'), loop = id === 'loop'
  if (loop) loopArch(m, rows, lod)
  const half = rows[0].half
  const edge = half * .94
  const stride = [1, 2, 4, 8][lod]
  const rowsToDraw = rows.filter((_, i) => i % stride === 0 || i === rows.length-1)
  if (rows[0].rim) drawOuterLane(m, rowsToDraw, lod)
  function strip(role: ArchMaterialRole, left: number, h1: number, right: number, h2: number, smooth = false, outer = false) {
    const point = (r: Section, side: number, height: number) => {
      const rim = outer && r.rim?.at(-1)
      if (rim) return offset(rim, side+half, height)
      const at = side*r.half/half
      return offset(r, at, height)
    }
    let a = point(rowsToDraw[0], left, h1), b = point(rowsToDraw[0], right, h2)
    for (let i = 1; i < rowsToDraw.length; i++) {
      const r = rowsToDraw[i], prev = rowsToDraw[i-1]
      const c = point(r, right, h2), d = point(r, left, h1)
      m.addTri(role, a, b, c, false, smooth ? [prev.up, prev.up, r.up] : undefined)
      m.addTri(role, a, c, d, false, smooth ? [prev.up, r.up, r.up] : undefined)
      a = d
      b = c
    }
  }
  const flat = half*flatFraction
  strip('deck', -flat, 0, flat, 0, true)
  for (const side of [-1, 1]) {
    const l = side*edge, h = side*half
    const ribbon = (role: ArchMaterialRole, a: number, b: number, c: number, d: number, top = false) => {
      if (side > 0) strip(role, a, b, c, d, top)
      else strip(role, c, d, a, b, top, !top && (a < h || c < h))
    }
    const sections = lod < 3 ? [flat,.7*half,.85*half,edge] : [flat,.85*half,edge]
    for (let i=1; i<sections.length; i++) {
      const a = side*sections[i-1], b = side*sections[i]
      ribbon('deck', a, 0, b, 0)
      ribbon('trim', b, -1.35, a, -1.35)
    }
    ribbon(jump || landing || loop || access ? 'accent' : 'shell', l, 0, h, 0)
    ribbon('shell', h, 0, h+side*0.28, -0.26)
    if (lod < 2) {
      ribbon('glow', h+side*0.28, -0.26, h+side*0.28, -0.46)
      ribbon('trim', h+side*0.28, -0.46, h, -1.05)
    } else ribbon('trim', h+side*0.28, -0.26, h, -1.05)
    ribbon('shell', h, -1.05, l, -1.35)
  }
  strip('trim', flat, -1.35, -flat, -1.35)
  if (jump || landing || id === 'bridge-in' || id === 'access') {
    const r = landing || id === 'access' ? rows[0] : rows.at(-1)!
    const sides = [-1,-.85,-.7,-flatFraction,flatFraction,.7,.85,1]
    for (let i=1; i<sides.length; i++) {
      const a = sides[i-1]*r.half, b = sides[i]*r.half
      m.addQuad('trim', offset(r,a), offset(r,b), offset(r,b,-1.35), offset(r,a,-1.35))
    }
  }
  // The bank hides a low entrance from a driver at the pad. Twin lit
  // fins mark the first stretch of exposed road without a crossbar.
  if (access) for (const side of [-1, 1]) {
    const gate = id === 'access' ? entrance : recovery
    const [x,y,z] = [gate.x + side*(half+2), ground(gate.x+20,gate.z), gate.z+gateHalfLength]
    // Bars on the dust lead into an open side of the gate.
    for (const dz of [-14,14]) for (let i=0; i<3; i++) {
      const u = gate.x + side*(half+1+i*3)
      m.addQuad('accent', [u,y+.09,gate.z+dz-1], [u+1.8,y+.09,gate.z+dz-1],
        [u+1.8,y+.09,gate.z+dz+1], [u,y+.09,gate.z+dz+1])
    }
    const base = Math.min(ground(x, z)-2, y-2)
    m.addCylinder('trim', x, base, z, 1.65, 1.3, y+13-base, 8, true)
    m.addCylinder('accent', x, y+13, z, 1.3, 1.25, 2, 8, true)
    m.addCylinder('glow', x, y+15, z, 1.25, .94, 6, 8, true)
    m.addBeam('shell', [x,y+20,z], [x,y+25,z-5], 1.1, true)
    m.addBeam('glow', [x,y+25,z-5], [x,y+25,z-10], .72, true)
  }
  // Opposing arrows point towards the opening from either side.
  if (lod < 3 || access) {
    const step = loop ? 24 : access ? 5 : 8
    for (let i = 2; i+2 < rows.length; i += step) {
      const onArc = (jump && i>48) || (landing && i<=33)
      const count = onArc ? 6 : loop ? 4 : access ? 2 : 1
      const first = rows[i], last = rows[Math.min(rows.length-1,i+count)]
      // From either gate, point up both climbs away from the grid.
      const reverse = access && (id === 'access' ? first.centre[2] < entrance.z : first.centre[2] > recovery.z)
      const [a,b] = landing || reverse ? [last,first] : [first,last]
      if (access) {
        for (const side of [-1, 1]) {
          m.addQuad('accent', offset(a, side*7, .04), offset(a, side*5, .04),
            offset(b, 0, .04), offset(b, side*2, .04))
          const edge = side*(half-2)
          m.addQuad('glow', offset(a, edge-.4, .04), offset(a, edge+.4, .04),
            offset(b, edge+.4, .04), offset(b, edge-.4, .04))
        }
      } else if (jump || landing) {
        const count = id.endsWith('9') ? 2 : 1
        for (let k = 0; k < count; k++) for (const side of [-1,1]) {
          const x = 5 * (k - (count-1)/2)
          m.addQuad('accent', offset(a, x+side*2, .038), offset(a, x+side*1.45, .038),
            offset(b, x, .038), offset(b, x+side*.55, .038))
        }
      } else {
        const mark = loop || id === 'approach' ? 'accent' : 'shell'
        m.addQuad(mark, offset(a,-.30,.032), offset(a,.30,.032), offset(b,.30,.032), offset(b,-.30,.032))
        if (lod < 2) for (const side of [-1,1]) {
          const x = side*(a.half-2.1), end = side*(b.half-2.1)
          m.addQuad('glow', offset(a,x-.13,.032), offset(a,x+.13,.032), offset(b,end+.13,.032), offset(b,end-.13,.032))
        }
      }
    }
  }
  if (road.pier) {
    for (let i = road.pier/2; i < rows.length; i += road.pier) {
      pier(m, rows[i], ground, lod)
    }
  } else {
    for (const i of [28, 72, rows.length-73, rows.length-29]) pier(m, rows[i], ground, lod)
  }
}

export function periluneDetail(ground: Ground): BaseDetail {
  const roads = lunarCircuit(ground)
  return (mesh, _plan, lod) => {
    if (mesh.buildCollider) {
      mesh.addRoad(roadMesh(roads.filter(r => r.id !== 'loop')))
      mesh.addRoad(roadMesh(roads.filter(r => r.id === 'loop')), true)
    }
    for (const road of roads) drawRibbon(mesh, road, lod, ground)
  }
}
