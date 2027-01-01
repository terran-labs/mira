import { worldIdForLook } from '../../../shared/recipes'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { HeightSampler } from '../terrain/sampler'
import { ARCH_PALETTES, type ArchMaterialRole, type SpaceBasePlan } from './grammar'
import { arrivalGroundOf, baseParts } from '../terrain/spawn'
import { inSquares } from './siteFootprint'
import { entrance, entrancePath, flatFraction, landingEnd, lunarCircuit, offset, recovery, roadMesh, type Ground, type Point, type Ribbon, type Section } from './lunarCircuit'
import type { BaseDetail, SpaceBaseLod } from './meshBuilder'
import type { SpaceBasePlacement } from './spaceBaseLayout'

const reach = Math.ceil(Math.hypot(entrance.x+4, entrance.z+entrance.half+4))
// The long landing strips and access spur are narrower than the banks.
function underDeck(x: number, z: number) {
  if (z < -380) return x < -370
  if (z > 210 && x < -18) return Math.abs(x+76) <= 24 || Math.abs(x-recovery.x) <= 20
  return true
}

type Builder = Parameters<BaseDetail>[0]

/** Look for a shelf with an open approach. The park leaves the arrival pad,
 * existing architecture and the crater alone. Everything is in metres. */
export function periluneSite(sampler: HeightSampler): SpaceBasePlacement | undefined {
  const { settings, size, seed, spaceBases, monument, layout, architectures, arches } = sampler.data
  if (worldIdForLook(settings.look) !== 'moon' || !settings.spaceBases || size <= 2*reach) return
  const arrival = arrivalGroundOf(sampler)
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
  let best = Infinity, where: { x: number; y: number; z: number } | undefined
  // Search outwards from the arrival, scoring the drive to the foot, not
  // the distance to the middle of the infield. Snap to the terrain lattice.
  const cell = sampler.data.cell
  const snap = (v: number) => wrapCoord(Math.round(v/cell)*cell, size)
  const path = Array.from({ length: 33 }, (_, i) => entrancePath(i/32))
  // Prefer the open side of the entrance. A district across the approach
  // can force a driver to come around from the other side.
  for (let i = -16; i <= 16; i++) for (let j = -16; j <= 16; j++) {
    const dx = i*32, dz = j*32
    const distance = Math.hypot(dx, dz)
    if (distance >= best || distance > 600) continue
    const x = snap(arrival.x - entrance.x + dx), z = snap(arrival.z - entrance.z + dz)
    if (stayClear.some(p => {
      const u = wrapDelta(x, p.x, size), v = wrapDelta(z, p.z, size)
      return (u > -425-p.r && u < 346+p.r && v > (u < -365+p.r ? landingEnd-16 : -392)-p.r && v < 370+p.r)
        || (Math.abs(u-recovery.x) < recovery.half+5+p.r && v > 208-p.r && v < recovery.z+6+p.r)
        || (u > -110-p.r && u < entrance.x+10+p.r && v > 330-p.r && v < entrance.z+28+p.r)
    })) continue
    const ground = (a: number, b: number) => sampler.heightAt(x+a, z+b)
    const toe = ground(entrance.x, entrance.z)
    let rough = 0
    for (let a = -24; a <= 24; a += 8) for (let b = -16; b <= 16; b += 8) {
      rough = Math.max(rough, Math.abs(ground(entrance.x+a, entrance.z+b) - toe))
    }
    const approach = distance + 10*rough + 9*Math.abs(toe - startY)
    if (approach >= best) continue
    let high = -Infinity
    for (let a = -416; a <= 320; a += 32) for (let b = landingEnd; b <= 364; b += 32) {
      if (!underDeck(a, b)) continue
      high = Math.max(high, ground(a, b))
    }
    // Avoid crater rims across the ramp and steep climbs from the start.
    let ridge = 0
    for (let i = 0; i < path.length; i++) {
      const { x, z, c, s } = path[i]
      for (const w of [-18, 0, 18]) {
        ridge = Math.max(ridge, ground(x+s*w, z-c*w) - toe - i*2)
      }
    }
    const returnToe = ground(recovery.x, recovery.z)
    const climb = Math.max(high+18, toe+34) - returnToe
    const returnCost = Math.max(0, climb-60) + Math.abs(ground(recovery.x, recovery.z-32)-returnToe)
    const score = 4*returnCost + approach + 15*ridge + 3*Math.max(0, high-toe)
    if (score < best) {
      best = score
      where = { x, y: Math.max(high + 18, toe + 34), z }
    }
  }
  if (!where) return
  // Refine the height against the actual terrain lattice, including bank edges.
  for (let a = -416; a <= 330; a += cell) for (let b = landingEnd-cell; b <= 368; b += cell) {
    if (!underDeck(a, b)) continue
    const belowTurn = a > 0 && b < -190 && b > -365
    where.y = Math.max(where.y, sampler.heightAt(where.x+a, where.z+b) + (belowTurn ? 22 : 15))
  }
  const plan: SpaceBasePlan = {
    archetype: 'geodesic-overpass', title: 'Perilune', subtitle: 'Lunar aerodrome', seed, perilune: true,
    palette: { ...ARCH_PALETTES.moon, deck: '#344359', trim: '#182335', accent: '#ff9137', glow: '#73ecff' },
    footprintRadius: reach, scaleVehiclePose: { x: 0, y: 1, z: 190, yaw: 0 }, primitives: [],
  }
  return { ...where, yaw: 0, archetype: plan.archetype, plan, look: settings.look, seed, footprintRadius: reach, plinthRadius: 0 }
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
      m.addBeam('shell', offset(a[0], 4, -1.3), offset(a[7], 0, -1.12), .48)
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
  const edge = half - 1.1
  const stride = [1, 2, 4, 8][lod]
  const rowsToDraw = rows.filter((_, i) => i % stride === 0 || i === rows.length-1)
  if (rows[0].rim) drawOuterLane(m, rowsToDraw, lod)
  function strip(role: ArchMaterialRole, left: number, h1: number, right: number, h2: number, smooth = false, outer = false) {
    const point = (r: Section, side: number, height: number) => {
      const rim = outer && r.rim?.at(-1)
      if (rim) return offset(rim, side+half, height)
      const at = loop && Math.abs(side) === half*flatFraction ? side*r.half/half : side + Math.sign(side)*(r.half-half)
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
  const flat = loop ? half*flatFraction : edge
  strip('deck', -flat, 0, flat, 0, true)
  for (const side of [-1, 1]) {
    const l = side*edge, h = side*half
    const ribbon = (role: ArchMaterialRole, a: number, b: number, c: number, d: number, top = false) => {
      if (side > 0) strip(role, a, b, c, d, top)
      else strip(role, c, d, a, b, top, !top && (a < h || c < h))
    }
    if (loop) ribbon('deck', side*flat, 0, l, 0)
    ribbon(jump || loop || access ? 'accent' : 'shell', l, 0, h, 0, !loop)
    ribbon('shell', h, 0, h+side*0.28, -0.26)
    if (lod < 2) {
      ribbon('glow', h+side*0.28, -0.26, h+side*0.28, -0.46)
      ribbon('trim', h+side*0.28, -0.46, h, -1.05)
    } else ribbon('trim', h+side*0.28, -0.26, h, -1.05)
    ribbon('shell', h, -1.05, l, -1.35)
  }
  if (loop) {
    strip('trim', edge, -1.35, flat, -1.35)
    strip('trim', -flat, -1.35, -edge, -1.35)
  }
  strip('trim', flat, -1.35, -flat, -1.35)
  if (jump || landing || access || id === 'apron' || id === 'weave-in' || id === 'weave-out') for (const r of [rows[0], rows[rows.length-1]]) {
    m.addQuad('trim', offset(r, -half), offset(r, half), offset(r, edge, -1.35), offset(r, -edge, -1.35))
  }
  // The bank hides a low entrance from a driver at the pad. Twin lit
  // fins mark the first stretch of exposed road without a crossbar.
  if (id === 'access') for (const side of [-1, 1]) {
    const [x, y, z] = offset(rows[6], side*(half+1.8))
    const base = Math.min(ground(x, z)-2, y-2)
    m.addCylinder('trim', x, base, z, 1.65, 1.3, y+13-base, 8, true)
    m.addCylinder('accent', x, y+13, z, 1.3, 1.25, 2, 8, true)
    m.addCylinder('glow', x, y+15, z, 1.25, .94, 6, 8, true)
    m.addBeam('shell', [x,y+20,z], [x-5,y+25,z], 1.1, true)
    m.addBeam('glow', [x-5,y+25,z], [x-10,y+25,z], .72, true)
  }
  // Chevron flights count the launch grade. A long amber centre mark
  // distinguishes the orbital run from the three white landing strips.
  if (lod < 3 && id !== 'apron') {
    const step = loop ? 24 : 8
    for (let i = 2; i+2 < rows.length; i += step) {
      const a = rows[i], b = rows[i+(loop ? 4 : jump && i>=16 ? 2 : 1)]
      if (access) {
        for (const side of [-1, 1]) {
          m.addQuad('accent', offset(a, side*7, .04), offset(a, side*5, .04),
            offset(b, 0, .04), offset(b, side*2, .04))
          const edge = side*(half-2)
          m.addQuad('glow', offset(a, edge-.4, .04), offset(a, edge+.4, .04),
            offset(b, edge+.4, .04), offset(b, edge-.4, .04))
        }
      } else if (jump) {
        const count = id === 'jump26' ? 3 : id === 'jump16' ? 2 : 1
        for (let k = 0; k < count; k++) for (const side of [-1,1]) {
          const x = 5 * (k - (count-1)/2)
          m.addQuad('accent', offset(a, x+side*2, .038), offset(a, x+side*1.45, .038),
            offset(b, x, .038), offset(b, x+side*.55, .038))
        }
      } else {
        const mark = loop || id === 'approach' ? 'accent' : 'shell'
        m.addQuad(mark, offset(a,-.30,.032), offset(a,.30,.032), offset(b,.30,.032), offset(b,-.30,.032))
        if (landing && i%16 === 2) for (const side of [-1, 1]) {
          // Paired touchdown marks, spaced roughly 64 m apart.
          for (const x of [5, 6.4]) {
            const mid = x*side
            m.addQuad('shell', offset(a,mid-.35,.032), offset(a,mid+.35,.032),
              offset(b,mid+.35,.032), offset(b,mid-.35,.032))
          }
        }
        if (lod < 2) for (const side of [-1,1]) {
          const x = side*(a.half-2.1), end = side*(b.half-2.1)
          m.addQuad('glow', offset(a,x-.13,.032), offset(a,x+.13,.032), offset(b,end+.13,.032), offset(b,end-.13,.032))
        }
      }
    }
  }
  if (road.pier) {
    for (let i = road.pier/2; i < rows.length; i += road.pier) {
      if (id === 'apron') for (const x of [-168, -112, -56, 0, 56, 112, 168]) pier(m, rows[i], ground, lod, x)
      else pier(m, rows[i], ground, lod)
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
