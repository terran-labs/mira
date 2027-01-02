/**
 * Authentic procedural Tesla Cybertruck static underbody architecture (issue #2097):
 *   1. Flush stamped structural 4680 battery pack belly pan with longitudinal aero stiffening
 *      flutes, transverse structural module seams, perimeter shear rails, and recessed steel
 *      fastener bosses (cleanly clearing Standard's 4 cold-gas lift thruster ports).
 *   2. Angled chamfered front & rear brushed-aluminum bash skid shields with recessed aero
 *      channels, cooling louvers, folded side wings, and mounting bolts (strictly inboard of
 *      full-lock tire sweep and below/clear of front grapple & rear thrusters/hitch).
 *   3. Front & rear cast-aluminum Gigacasting upper subframe pockets and ribbed waffle-truss
 *      rails seated flush into the chassis floor flanking each axle bay.
 *
 * Mounted inside `CyberSkin` `cyber-lod0` before `mergeStatic`, so every piece merges into the
 * single `Merged static surfaces` draw call with ZERO extra draw calls and ZERO new pipelines.
 *
 * Coordinate frame: drawing frame (+X right, +Y up over ground, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { CYBER_CONFIG } from './params'
import {
  BAJA_TUB_X, CYBER_FRONT, CYBER_REAR, CYBER_THRUSTER_SPEC, cyberArches,
} from './shape'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { cyberAxleAnchors, type LinkageFrame } from './cyberLinkages'

export interface CyberUnderbodyMaterials {
  readonly steel: T.MeshStandardMaterial
  readonly castAlum: T.MeshStandardMaterial
  readonly darkAlloy: T.MeshStandardMaterial
  readonly liner: T.MeshStandardMaterial
  readonly rotor: T.MeshStandardMaterial
}

/** Bake subtle uniform micro-AO vertex color onto a geometry so it blends with Class-A shells. */
function shadeGeo(geo: T.BufferGeometry, ao: number): T.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo
  if (g !== geo) geo.dispose()
  if (!g.attributes.normal) g.computeVertexNormals()
  const count = g.attributes.position.count
  g.setAttribute('color', new T.BufferAttribute(new Float32Array(count * 3).fill(ao), 3))
  return g
}

/** Closed prism extruded along X from `x0` to `x1` over a 2D `(z, y)` profile (auto-oriented outward). */
function prismX(profile: readonly (readonly [z: number, y: number])[], x0: number, x1: number): T.BufferGeometry {
  // Compute signed area in (z, y); orient CCW in (z, y) so (x1-x0,0,0) x (0,dy,dz) points outward.
  let area2 = 0
  for (let i = 0; i < profile.length; i++) {
    const [zi, yi] = profile[i], [zj, yj] = profile[(i + 1) % profile.length]
    area2 += zi * yj - zj * yi
  }
  const loop = area2 >= 0 ? profile : [...profile].reverse()
  const pos: number[] = []
  const tri = (a: readonly [number, number, number], b: readonly [number, number, number], c: readonly [number, number, number]) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
  }
  const n = loop.length
  // Side perimeter quads (extruded from x0 to x1).
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    const [zi, yi] = loop[i], [zj, yj] = loop[j]
    const a0: [number, number, number] = [x0, yi, zi]
    const a1: [number, number, number] = [x0, yj, zj]
    const b0: [number, number, number] = [x1, yi, zi]
    const b1: [number, number, number] = [x1, yj, zj]
    tri(a0, b0, b1)
    tri(a0, b1, a1)
  }
  // End caps at x0 (-X) and x1 (+X) via ShapeUtils triangulation.
  const contour = loop.map(([z, y]) => new T.Vector2(z, y))
  const faces = T.ShapeUtils.triangulateShape(contour, [])
  for (const [i0, i1, i2] of faces) {
    const [z0, y0] = loop[i0], [z1, y1] = loop[i1], [z2, y2] = loop[i2]
    // For CCW in (z,y): (p1-p0)x(p2-p0) has X = (y1-y0)*(z2-z0)-(z1-z0)*(y2-y0) < 0 (faces -X).
    tri([x0, y0, z0], [x0, y1, z1], [x0, y2, z2])
    tri([x1, y0, z0], [x1, y2, z2], [x1, y1, z1])
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  return g
}

/** Closed trapezoidal beveled longitudinal rib along Z from `z0` to `z1`, centered at `cx`, bottom at `yBot`. */
function beveledRibZ(
  cx: number, yTop: number, yBot: number, topHalfW: number, botHalfW: number, z0: number, z1: number,
): T.BufferGeometry {
  const pos: number[] = []
  const tri = (a: readonly [number, number, number], b: readonly [number, number, number], c: readonly [number, number, number]) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
  }
  const ring = (z: number, inset: number): [number, number, number][] => [
    [cx - topHalfW, yTop, z],
    [cx + topHalfW, yTop, z],
    [cx + botHalfW - inset, yBot, z],
    [cx - botHalfW + inset, yBot, z],
  ]
  const A = ring(z0, 0)
  const B = ring(z1, 0)
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    tri(A[i], B[i], B[j])
    tri(A[i], B[j], A[j])
  }
  tri(A[0], A[1], A[2]); tri(A[0], A[2], A[3])
  tri(B[0], B[2], B[1]); tri(B[0], B[3], B[2])
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.computeVertexNormals()
  return g
}

interface UnderbodyLayout {
  /** Underside height of the central battery pack floor (drawing frame Y, metres). */
  readonly panY: number
  /** Half-width of the central battery pack floor (metres). */
  readonly panHalfX: number
  /** Longitudinal span of the central structural battery pan [frontZ, rearZ] (m, -Z forward). */
  readonly panZ: readonly [number, number]
  /** Underside height of front/rear axle bay ceiling (drawing frame Y, metres). */
  readonly bayY: number
  /** Inner wheel-well wall half-width inside axle bays (m). */
  readonly bayHalfX: number
  /** Axle Z stations in drawing frame (m, -Z forward). */
  readonly axles: readonly number[]
  /** Front skid plate profile in (z, y) from rear anchor forward to nose chin. */
  readonly frontSkid: readonly (readonly [z: number, y: number])[]
  readonly frontSkidHalfX: number
  /** Rear skid plate profile in (z, y) from front anchor aft to rear departure lip. */
  readonly rearSkid: readonly (readonly [z: number, y: number])[]
  readonly rearSkidHalfX: number
  /** Circular thruster exclusion zones in `(x, z, r)` on the battery belly pan (Standard only). */
  readonly bellyPorts: readonly { readonly x: number; readonly z: number; readonly r: number }[]
}

function layoutFor(config: number): UnderbodyLayout {
  if (config === CYBER_CONFIG.standard) {
    return {
      panY: 0.257,
      panHalfX: 0.615,
      panZ: [-1.38, 1.11],
      bayY: 0.312,
      bayHalfX: 0.515,
      axles: [-CYBER_FRONT, CYBER_REAR],
      // Stops strictly ahead of front suspension bay (-1.963 - 0.33 = -2.29) for zero arm/tie-rod/CV clip.
      frontSkid: [
        [-2.30, 0.305], [-2.54, 0.285], [-2.70, 0.318],
        [-2.68, 0.340], [-2.52, 0.312], [-2.30, 0.326],
      ],
      frontSkidHalfX: 0.45,
      // Starts strictly behind rear suspension bay (+1.672 + 0.36 = +2.03) and below rear thruster bells.
      rearSkid: [
        [2.05, 0.328], [2.46, 0.368], [2.62, 0.402],
        [2.60, 0.422], [2.43, 0.388], [2.05, 0.348],
      ],
      rearSkidHalfX: 0.46,
      bellyPorts: CYBER_THRUSTER_SPEC.lift.map(p => ({ x: p.x, z: p.z, r: p.r + 0.04 })),
    }
  }
  if (config === CYBER_CONFIG.leviathan) {
    const m = LEVIATHAN_CARRY.elements
    const sx = m[0], sy = m[5], sz = m[10], tz = m[14]
    const zCarry = (z: number) => z * sz + tz
    return {
      panY: 0.343 * sy,
      panHalfX: 0.52 * sx,
      panZ: [-1.30, 1.02],
      bayY: 0.425 * sy,
      bayHalfX: 0.52 * sx,
      axles: [-2.061, 1.6325, 2.8325],
      // Strictly ahead of front axle (-2.061 - 0.36 = -2.42) and tucked inside Gigacasting rails for zero Leviathan droop/lock clip.
      frontSkid: [
        [-2.42, 0.355 * sy], [zCarry(-2.54), 0.342 * sy], [zCarry(-2.70), 0.408 * sy],
        [zCarry(-2.68), 0.430 * sy], [zCarry(-2.52), 0.366 * sy], [-2.42, 0.378 * sy],
      ],
      frontSkidHalfX: 0.44 * sx,
      // Strictly behind trailing tandem rear axle (+2.8325 + 0.48 = +3.32).
      rearSkid: [
        [3.34, 0.375 * sy], [3.68, 0.415 * sy], [3.84, 0.462 * sy],
        [3.82, 0.484 * sy], [3.65, 0.438 * sy], [3.34, 0.398 * sy],
      ],
      rearSkidHalfX: 0.44 * sx,
      bellyPorts: [],
    }
  }
  // Behemoth (knobby) & Tracks share the off-road chassis pan (mid bottom 0.343, recessed axle bays at 0.425).
  const baja = config === CYBER_CONFIG.knobby
  const wallHalf = baja ? BAJA_TUB_X - 0.015 : 0.485
  return {
    panY: 0.343,
    panHalfX: wallHalf,
    panZ: baja ? [-1.26, 1.12] : [-0.94, 0.78],
    bayY: 0.425,
    bayHalfX: wallHalf,
    axles: [-1.924, 1.776],
    // Strictly ahead of front axle (-1.924 - 0.36 = -2.28) and tucked inside subframe clevises.
    frontSkid: [
      [-2.29, 0.345], [-2.48, 0.338], [-2.69, 0.406],
      [-2.67, 0.428], [-2.46, 0.362], [-2.29, 0.368],
    ],
    frontSkidHalfX: Math.min(wallHalf - 0.02, 0.44),
    // Strictly behind rear axle (+1.776 + 0.38 = +2.16).
    rearSkid: [
      [2.18, 0.348], [2.46, 0.352], [2.72, 0.398],
      [2.70, 0.420], [2.44, 0.376], [2.18, 0.370],
    ],
    rearSkidHalfX: Math.min(wallHalf - 0.02, 0.44),
    bellyPorts: [],
  }
}

export interface CyberUnderbodyClearanceZones {
  readonly frontSkid: T.Box3
  readonly rearSkid: T.Box3
  readonly batteryPan: T.Box3
  readonly bayCeilingY: number
  /** Exact body-frame bounding boxes of the cast-aluminum upper shock towers seated over every wheel's shockTop. */
  readonly shockTowers: readonly T.Box3[]
}

/** Exact body-frame bounding zones of the front/rear aluminum bash skid shields, battery pan, and upper shock towers. */
export function cyberUnderbodyZones(config: number, ground: number, frame?: LinkageFrame): CyberUnderbodyClearanceZones {
  const L = layoutFor(config)
  const boxOf = (profile: readonly (readonly [z: number, y: number])[], halfX: number): T.Box3 => {
    let minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity
    for (const [z, y] of profile) {
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    return new T.Box3(
      new T.Vector3(-(halfX + 0.022), minY - ground - 0.006, minZ),
      new T.Vector3(halfX + 0.022, maxY - ground + 0.008, maxZ),
    )
  }
  const shockTowers: T.Box3[] = []
  if (frame) {
    const baja = !!frame.bajaHardware
    const arches = cyberArches(config)
    const archRoofAt = (z: number) => {
      const arch = arches.find(a => {
        const zs = a.points.map(p => p[0])
        return z >= Math.min(...zs) - 0.1 && z <= Math.max(...zs) + 0.1
      })
      return arch ? Math.max(...arch.points.map(p => p[1])) : (frame.archTopY ?? 0.40) + ground
    }
    for (const az of L.axles) {
      const anchors = cyberAxleAnchors(frame, az)
      const topZ = az - (baja ? 0.155 : 0.04)
      const topY = anchors.shockTopY
      const roofY = Math.max(topY + 0.06, archRoofAt(az) - ground - 0.005)
      const isRear = az > 0
      const outReach = config === CYBER_CONFIG.leviathan && isRear ? 0.095 : baja ? 0.065 : isRear ? 0.062 : 0.044
      for (const s of [-1, 1]) {
        const xIn = s * (anchors.wallX - 0.045)
        const xOut = s * (anchors.wallX + outReach)
        shockTowers.push(new T.Box3(
          new T.Vector3(Math.min(xIn, xOut), topY - 0.025, topZ - 0.11),
          new T.Vector3(Math.max(xIn, xOut), roofY, topZ + 0.11),
        ))
      }
    }
  }
  return {
    frontSkid: boxOf(L.frontSkid, L.frontSkidHalfX),
    rearSkid: boxOf(L.rearSkid, L.rearSkidHalfX),
    batteryPan: new T.Box3(
      new T.Vector3(-L.panHalfX, L.panY - ground - 0.015, L.panZ[0]),
      new T.Vector3(L.panHalfX, L.panY - ground + 0.095, L.panZ[1]),
    ),
    bayCeilingY: L.bayY - ground,
    shockTowers,
  }
}

/**
 * Append authentic static Cybertruck underbody geometry & cast-aluminum upper shock towers
 * (drawing coordinates) to `target` prior to `mergeStatic`, adding 0 draw calls.
 */
export function appendCyberUnderbody(
  target: T.Group,
  config: number,
  mats: CyberUnderbodyMaterials,
  frame?: LinkageFrame,
): void {
  const L = layoutFor(config)
  const add = (geo: T.BufferGeometry, mat: T.MeshStandardMaterial, ao: number, name: string) => {
    const mesh = new T.Mesh(shadeGeo(geo, ao), mat)
    mesh.name = name
    mesh.castShadow = false
    mesh.receiveShadow = true
    target.add(mesh)
  }

  const hitsPort = (x: number, z: number, pad = 0.04) =>
    L.bellyPorts.some(p => Math.hypot(x - p.x, z - p.z) < p.r + pad)

  // -------------------------------------------------------------------------
  // 1. Flush Stamped Structural Battery Pack Belly Pan
  // -------------------------------------------------------------------------
  const [zFore, zAft] = L.panZ
  const panLen = zAft - zFore
  const panMidZ = (zFore + zAft) * 0.5
  const panInsetY = L.panY - 0.004

  // Perimeter structural cast-aluminum shear rails along both sides of the battery pack.
  for (const s of [-1, 1]) {
    const railX = s * (L.panHalfX - 0.036)
    const rail = beveledRibZ(railX, L.panY + 0.012, panInsetY - 0.008, 0.040, 0.030, zFore, zAft)
    add(rail, mats.castAlum, 0.90, 'underbody-battery-rail')
  }

  // Longitudinal stamped aero stiffening flutes on the structural battery floor.
  const ribXs = [-0.42, -0.26, -0.10, 0.10, 0.26, 0.42]
    .map(f => f * (L.panHalfX / 0.56))
    .filter(x => Math.abs(x) < L.panHalfX - 0.08)

  for (const rx of ribXs) {
    // Split rib around any belly thruster port on Standard so thruster mouths stay 100% open.
    const blocked = L.bellyPorts.filter(p => Math.abs(rx - p.x) < p.r + 0.045)
    if (!blocked.length) {
      add(beveledRibZ(rx, L.panY + 0.008, panInsetY - 0.009, 0.026, 0.016, zFore + 0.04, zAft - 0.04), mats.darkAlloy, 0.88, 'underbody-battery-flute')
    } else {
      // Keep the clean middle segment between the fore & aft ports.
      const z0 = Math.max(zFore + 0.04, Math.min(...blocked.map(p => p.z)) + 0.18)
      const z1 = Math.min(zAft - 0.04, Math.max(...blocked.map(p => p.z)) - 0.18)
      if (z1 - z0 > 0.20) {
        add(beveledRibZ(rx, L.panY + 0.008, panInsetY - 0.009, 0.026, 0.016, z0, z1), mats.darkAlloy, 0.88, 'underbody-battery-flute')
      }
    }
  }

  // Recessed dark module cross-seams dividing the structural 4680 battery pack into 3 bays.
  for (const t of [0.02, 0.34, 0.66, 0.98]) {
    const cz = zFore + panLen * t
    const halfW = L.panHalfX - 0.07
    // Narrow seam trim bar with cast aluminum clamping strip.
    const strip = new T.BoxGeometry(halfW * 2, 0.014, 0.046)
    strip.translate(0, L.panY - 0.001, cz)
    add(strip, t === 0.02 || t === 0.98 ? mats.castAlum : mats.liner, t === 0.02 || t === 0.98 ? 0.92 : 0.66, 'underbody-battery-seam')
    // Recessed steel fastener bolt heads along each transverse seam.
    for (const bx of [-0.72, -0.36, 0, 0.36, 0.72]) {
      const x = bx * halfW
      if (hitsPort(x, cz, 0.03)) continue
      const bolt = new T.CylinderGeometry(0.011, 0.011, 0.012, 6)
      bolt.translate(x, panInsetY - 0.005, cz)
      add(bolt, mats.rotor, 0.95, 'underbody-bolt')
    }
  }

  // Side perimeter fastener heads along both battery shear rails.
  for (const s of [-1, 1]) {
    const x = s * (L.panHalfX - 0.036)
    for (let k = 0; k < 5; k++) {
      const z = zFore + 0.14 + ((panLen - 0.28) * k) / 4
      if (hitsPort(x, z, 0.03)) continue
      const bolt = new T.CylinderGeometry(0.010, 0.010, 0.010, 6)
      bolt.translate(x, panInsetY - 0.009, z)
      add(bolt, mats.rotor, 0.95, 'underbody-rail-bolt')
    }
  }

  // Subtle recessed central HV service inspection cover plate on the structural pack.
  const servicePlate = new T.BoxGeometry(Math.min(0.42, L.panHalfX * 0.72), 0.012, Math.min(0.54, panLen * 0.26))
  servicePlate.translate(0, panInsetY - 0.002, panMidZ)
  add(servicePlate, mats.darkAlloy, 0.80, 'underbody-service-hatch')

  // -------------------------------------------------------------------------
  // 2. Angled Chamfered Front & Rear Aluminum Bash Skid Shields
  // -------------------------------------------------------------------------
  const addSkidShield = (
    profile: readonly (readonly [z: number, y: number])[],
    halfX: number,
    tag: string,
  ) => {
    // Primary thick brushed-aluminum angled skid shield.
    add(prismX(profile, -halfX, halfX), mats.steel, 0.96, `underbody-${tag}-skid`)

    // Raised folded chamfered aluminum side wing rails framing the skid shield.
    const zMin = Math.min(...profile.map(p => p[0]))
    const zMax = Math.max(...profile.map(p => p[0]))
    const yAvg = (profile[0][1] + profile[1][1]) * 0.5
    const yTip = (profile[1][1] + profile[2][1]) * 0.5
    for (const s of [-1, 1]) {
      const wing = prismX(
        profile.map(([z, y], i) => [z, y + (i < 3 ? -0.005 : 0.008)] as const),
        s < 0 ? -halfX - 0.022 : halfX - 0.032,
        s < 0 ? -halfX + 0.032 : halfX + 0.022,
      )
      add(wing, mats.castAlum, 0.90, `underbody-${tag}-skid-wing`)
    }

    // Recessed dark aero channel louvers + machined mounting bolts across the skid face.
    const p0 = profile[0], p1 = profile[1]
    const dz = p1[0] - p0[0], dy = p1[1] - p0[1]
    const pitch = Math.atan2(dy, dz)
    const span = Math.hypot(dz, dy)
    const midZ = (p0[0] + p1[0]) * 0.5
    const midY = (p0[1] + p1[1]) * 0.5 - 0.003
    for (const fx of [-0.56, 0, 0.56]) {
      const channel = new T.BoxGeometry(0.054, 0.010, span * 0.72)
      channel.rotateX(-pitch)
      channel.translate(fx * halfX, midY, midZ)
      add(channel, mats.liner, 0.65, `underbody-${tag}-skid-channel`)
    }
    // Recessed bolt bosses along the mounting edge.
    const boltZ = tag === 'front' ? zMax - 0.05 : zMin + 0.05
    for (const fx of [-0.72, -0.24, 0.24, 0.72]) {
      const collar = new T.CylinderGeometry(0.016, 0.018, 0.012, 6)
      collar.translate(fx * halfX, yAvg - 0.006, boltZ)
      add(collar, mats.darkAlloy, 0.72, `underbody-${tag}-skid-pocket`)
      const head = new T.CylinderGeometry(0.009, 0.009, 0.016, 6)
      head.translate(fx * halfX, yAvg - 0.007, boltZ)
      add(head, mats.rotor, 0.98, `underbody-${tag}-skid-bolt`)
    }
    // Subtle dark cooling louver slot on the leading inclined approach plane.
    const slot = new T.BoxGeometry(halfX * 1.15, 0.012, 0.042)
    slot.translate(0, yTip - 0.002, (profile[1][0] + profile[2][0]) * 0.5)
    add(slot, mats.liner, 0.62, `underbody-${tag}-skid-vent`)
  }

  addSkidShield(L.frontSkid, L.frontSkidHalfX, 'front')
  addSkidShield(L.rearSkid, L.rearSkidHalfX, 'rear')

  // -------------------------------------------------------------------------
  // 3. Cast-Aluminum Gigacasting Subframe Pockets, Ribbed Trusses & Engineered Upper Shock Towers
  // -------------------------------------------------------------------------
  const arches = cyberArches(config)
  const archRoofAt = (z: number, fallback: number) => {
    const arch = arches.find(a => {
      const zs = a.points.map(p => p[0])
      return z >= Math.min(...zs) - 0.1 && z <= Math.max(...zs) + 0.1
    })
    return arch ? Math.max(...arch.points.map(p => p[1])) : fallback
  }

  for (let a = 0; a < L.axles.length; a++) {
    const az = L.axles[a]
    const w = L.bayHalfX
    const yCeil = L.bayY
    const isRear = az > 0

    // Left & right raw cast-aluminum mega-casting longitudinal frame rails framing the axle bay.
    for (const s of [-1, 1]) {
      const rx = s * (w - 0.048)
      const rail = beveledRibZ(rx, yCeil + 0.036, yCeil - 0.024, 0.056, 0.044, az - 0.34, az + 0.34)
      add(rail, mats.castAlum, 0.92, 'underbody-gigacast-rail')

      if (frame) {
        // Engineered cast-aluminum Upper Shock Tower & Top-Hat Clevis welded cleanly into the inner
        // megacasting wall AND sweeping all the way up into the wheel-well arch roof (zero empty void!).
        const anchors = cyberAxleAnchors(frame, az)
        const baja = !!frame.bajaHardware
        const topX = anchors.wallX
        const topY = anchors.shockTopY + frame.ground
        const topZ = az - (baja ? 0.155 : 0.04)
        const roofY = Math.max(topY + 0.06, archRoofAt(az, (frame.archTopY ?? 0.40) + frame.ground) - 0.006)
        // Stay strictly inside full-lock steered tire / rocking track-pod sweep; rear tandem Leviathan
        // wells have generous clearance for bold exposed megacasting domes.
        const outReach = config === CYBER_CONFIG.leviathan && isRear ? 0.095 : baja ? 0.065 : isRear ? 0.062 : 0.044
        const xIn = topX - 0.045
        const xOut = topX + outReach
        const xMid = (xIn + xOut) * 0.5
        const towerW = xOut - xIn
        const colH = Math.max(0.05, roofY - topY)

        // Heavy cast-aluminum top-hat mounting bucket sitting directly over `shockTop` (receives strut top hat).
        const bucket = new T.BoxGeometry(towerW, 0.052, 0.21)
        bucket.translate(s * xMid, topY + 0.014, topZ)
        add(bucket, mats.castAlum, 0.92, 'underbody-shock-tower-bucket')

        // Machined circular aluminum top-hat collar & 3 recessed flange bolts on the underside of the tower bucket.
        const collar = new T.CylinderGeometry(Math.min(0.068, towerW * 0.56), Math.min(0.074, towerW * 0.62), 0.026, 8)
        collar.translate(s * topX, topY - 0.004, topZ)
        add(collar, mats.steel, 0.96, 'underbody-shock-tower-collar')

        // Dark recessed strut isolator socket inside the collar so the damper rod seats with zero floating gap.
        const socket = new T.CylinderGeometry(0.038, 0.042, 0.018, 8)
        socket.translate(s * topX, topY - 0.014, topZ)
        add(socket, mats.liner, 0.64, 'underbody-shock-tower-socket')

        // Vertical cast-aluminum megacasting tower column bridging cleanly from the top-hat bucket up into the arch roof!
        const column = new T.BoxGeometry(towerW * 0.86, colH + 0.018, 0.16)
        column.translate(s * (xIn + towerW * 0.43), topY + colH * 0.5, topZ)
        add(column, mats.castAlum, 0.86, 'underbody-shock-tower-column')

        // Fore & aft angled cast-aluminum structural gusset ribs bracing the shock tower dome into the inner wall.
        for (const dz of [-0.095, 0.095]) {
          const gusset = new T.BoxGeometry(towerW * 0.78, colH + 0.035, 0.024)
          gusset.translate(s * (xIn + towerW * 0.39), topY + colH * 0.48, topZ + dz)
          add(gusset, mats.castAlum, 0.90, 'underbody-shock-tower-gusset')
        }

        // Upper arch-roof mounting flange cap welding the shock tower solidly into the wheel-well ceiling.
        const roofCap = new T.BoxGeometry(towerW * 1.02, 0.026, 0.25)
        roofCap.translate(s * xMid, roofY - 0.008, topZ)
        add(roofCap, mats.darkAlloy, 0.76, 'underbody-shock-tower-roofcap')

        // Twin forged upper control-arm mounting clevis ears on the inner wheel-well wall (at exact upperInY!).
        const uY = anchors.upperInY + frame.ground
        for (const dz of [-0.136, 0.136]) {
          const clevis = new T.BoxGeometry(0.068, 0.062, 0.058)
          clevis.translate(s * (topX - 0.008), uY, az + dz)
          add(clevis, mats.castAlum, 0.88, 'underbody-uca-clevis')
          const bolt = new T.CylinderGeometry(0.012, 0.012, 0.072, 6)
          bolt.rotateX(Math.PI / 2)
          bolt.translate(s * (topX + 0.006), uY, az + dz)
          add(bolt, mats.rotor, 0.96, 'underbody-uca-bolt')
        }
      }
    }

    // Ribbed die-cast aluminum fore/aft cross-ribs + central X-gusset waffle truss across the bay ceiling.
    for (const dz of [-0.26, 0.26]) {
      const cross = new T.BoxGeometry((w - 0.05) * 2, 0.032, 0.052)
      cross.translate(0, yCeil - 0.008, az + dz)
      add(cross, mats.castAlum, 0.90, 'underbody-gigacast-cross')
    }
    // Two diagonal cast-aluminum X-truss ribs meeting over the EDM centerline.
    const diagLen = Math.hypot((w - 0.08) * 2, 0.46)
    const diagAngle = Math.atan2(0.46, (w - 0.08) * 2)
    for (const sign of [-1, 1]) {
      const rib = new T.BoxGeometry(diagLen, 0.022, 0.034)
      rib.rotateY(sign * diagAngle)
      rib.translate(0, yCeil - 0.006, az)
      add(rib, mats.castAlum, 0.84, 'underbody-gigacast-xrib')
    }
  }

  // Leviathan 6x6 tandem rear megacasting bridge beam tying both exposed rear upper shock towers together!
  if (config === CYBER_CONFIG.leviathan && frame && L.axles.length >= 3) {
    const zMid = L.axles[1] - 0.04
    const zTail = L.axles[2] - 0.04
    const anchors = cyberAxleAnchors(frame, L.axles[1])
    const roofY = archRoofAt(L.axles[1], (frame.archTopY ?? 0.50) + frame.ground) - 0.018
    for (const s of [-1, 1]) {
      const bridge = new T.BoxGeometry(0.11, 0.064, zTail - zMid + 0.16)
      bridge.translate(s * (anchors.wallX + 0.02), roofY - 0.024, (zMid + zTail) * 0.5)
      add(bridge, mats.castAlum, 0.88, 'underbody-tandem-tower-bridge')
    }
  }
}
