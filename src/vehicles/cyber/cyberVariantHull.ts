import * as T from 'three/webgpu'
import { cyberArches } from './shape'
import { CYBER_CONFIG } from './params'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { tandemRails } from './tandemStudy'
import { solidGroup, transform, type Solid } from './cyberSolid'
import {
  cladding,
  distant,
  farFoldedShell,
  prism,
  steelShell,
  stockCyberEnvelope,
  stockTubGuards,
  type CladdingShape,
  type FarFolds,
  type Pair
} from './stockHull'

/** Extend each sloping edge through the sill for the track pods. The inner
 * wall of the rear well retains its original foot beside the diffuser bells. */
function chamfer(points: Pair[], rear: boolean, inner: boolean): Pair[] {
  const i = rear ? 0 : 1
  const [a, b, c, d] = points.slice(i, i + 4)
  const foot = (top: Pair, knee: Pair): Pair => [
    top[0] + ((0.2 - top[1]) * (knee[0] - top[0])) / (knee[1] - top[1]),
    0.2
  ]
  return [rear && inner ? a : foot(b, a), b, c, foot(c, d)]
}

/** Move each edge out along its normal and intersect the adjacent offset
 * lines. This preserves the angle of the two running surfaces of a track. */
function growChamfer(points: Pair[], amount: number): Pair[] {
  if (!amount) return points
  const lines = points.slice(1).map(([y, z], i) => {
    const [py, pz] = points[i]
    const dy = y - py,
      dz = z - pz,
      run = Math.hypot(dy, dz)
    return { y: py - (amount * dz) / run, z: pz + (amount * dy) / run, dy, dz }
  })
  return points.map((_, i): Pair => {
    if (i === 0) return [lines[0].y, lines[0].z]
    const a = lines[i - 1],
      b = lines[i]
    if (!b) return [a.y + a.dy, a.z + a.dz]
    const t = ((b.y - a.y) * b.dz - (b.z - a.z) * b.dy) / (a.dy * b.dz - a.dz * b.dy)
    return [a.y + t * a.dy, a.z + t * a.dz]
  })
}

function variantShape(config: number): CladdingShape {
  const six = config === CYBER_CONFIG.leviathan,
    tracked = config === CYBER_CONFIG.tracks
  const matrix = LEVIATHAN_CARRY.elements
  const width = six ? matrix[0] : 1,
    height = six ? matrix[5] : 1
  const length = six ? matrix[10] : 1,
    shift = six ? -matrix[14] : 0
  const hub = six ? 0.54 : tracked ? 0.27 : 0.31
  const openings = cyberArches(config).map(({ axleZ, points }) => ({
    axle: -(axleZ[0] + axleZ[axleZ.length - 1]) / 2,
    points: points.map(([z, h]): Pair => [-z, h])
  }))
  const arches = openings.map((arch, i) => ({
    ...arch,
    points: tracked ? chamfer(arch.points, i === 1, false) : arch.points
  }))
  const cuts = new Map<number, Solid[]>()
  function clearances(grow: number) {
    const built = cuts.get(grow)
    if (built) return built
    const result = openings.flatMap(({ points }, index) => {
      const mid = points.reduce((sum, p) => sum + p[0], 0) / points.length
      const profile = tracked
        ? growChamfer(chamfer(points, index === 1, true), grow)
        : points.map(([y, z]): Pair => [y + Math.sign(y - mid) * grow, z > hub ? z + grow : z])
      const die = (path: Pair[], inner: number, side: number) =>
        prism(
          [[path[0][0], -1], ...path, [path[path.length - 1][0], -1]],
          side * (inner * width - grow),
          side * 2 * width,
          'CyberLiner'
        )
      return [-1, 1].flatMap((side) => {
        const well = die(profile, 0.54, side)
        if (!tracked || index === 0) return [well]
        return [well, die(growChamfer(arches[index].points, grow - 0.002), 0.72, side)]
      })
    })
    cuts.set(grow, result)
    return result
  }
  return {
    width,
    height,
    length,
    shift,
    hub,
    arches,
    clearances,
    bells: !six,
    chamfer: tracked,
    plateEnds: [openings[1].points.at(-1)![0], openings[0].points[0][0]]
  }
}

/** At the far level, the folded rocker meets the lower corners of each
 * opening. The long chassis collapses toward its pan instead of its rocker,
 * leaving a lower door crease and a narrower stainless nose. */
function farFolds(arches: CladdingShape['arches'], shape: CladdingShape): FarFolds {
  const long = shape.width > 1,
    tracked = shape.chamfer
  const [front, rear] = arches
  const v = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
  // A tracked arch extends down into free space. End the outer shell at the
  // station where that diagonal reaches the underside of the sheet metal.
  function foot(pts: Pair[], z: number, back: boolean) {
    const [a, b] = back ? pts : [pts.at(-1)!, pts.at(-2)!]
    return a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1] || 1)
  }
  const frontFoot = tracked ? foot(front.points, 0.46, true) : front.points[0][0]
  const rearFoot = tracked ? foot(rear.points, 0.5, false) : rear.points.at(-1)![0]
  const rearEdge = tracked ? foot(rear.points, 0.64, true) : rear.points[0][0]
  const rearHaunch = v(long ? 0.81 : tracked ? 0.74 : 0.93, rearEdge, long ? 0.66 : tracked ? 0.64 : 0.72)
  const noseFloor = long ? v(0.63, 2.6, 0.44) : tracked ? v(0.58, 2.64, 0.43) : v(0.52, 2.58, 0.42)
  return {
    noseFloor,
    nose: long || tracked ? noseFloor : v(0.92, 2.53, 0.46),
    frontSill: v(long ? 0.87 : 0.94, frontFoot, long ? 0.43 : 0.46),
    rearSill: v(long ? 0.76 : 0.92, rearFoot, long ? 0.4 : tracked ? 0.5 : 0.56),
    rearHaunch,
    tailCorner: long ? rearHaunch : v(0.889, -2.74, 0.729),
    doorDrop: long ? 0.11 : 0,
    plateEnds: [(shape.plateEnds[0] - shape.shift) / shape.length, (shape.plateEnds[1] - shape.shift) / shape.length],
    chin: v(long ? 0.62 : tracked ? 0.56 : 0.78, 2.56, 0.43),
    archFacet(fore) {
      const arch = fore ? front : rear
      const lipY = fore
        ? arch.axle + (tracked ? 0.29 : long ? 0.21 : 0.08)
        : long
          ? arch.points.at(-2)![0] - 0.24
          : arch.axle - (tracked ? 0.09 : 0.02)
      const lipZ = Math.max(...arch.points.map((p) => p[1])) + (tracked ? 0.1 : 0.06)
      if (fore)
        return [
          v(1, frontFoot - 0.02, tracked ? 0.82 : long ? 0.51 : 0.62),
          v(1.11, lipY, lipZ),
          v(long ? 0.94 : 0.91, 2.51, 0.81),
          v(0.83, arch.axle - 0.2, lipZ - 0.07)
        ]
      return [
        v(1.0, rearFoot, tracked || long ? 0.74 : 0.64),
        v(1.1, lipY, lipZ),
        v(1.02, rearEdge + 0.1, long ? 1 : 0.89),
        v(0.88, arch.axle, lipZ - 0.1)
      ]
    }
  }
}

/** Cut the cabin and glazing in the original sheet-metal frame. Fit the
 * arches, bumpers and sill against the carried truck, where their return,
 * clearance and stamping depths are specified in metres. */
export function buildCyberVariantHull(config: number, hardware: readonly T.Group[]): T.Group[] {
  const shape = variantShape(config)
  const { width, height, length, shift, bells } = shape
  const six = config === CYBER_CONFIG.leviathan
  const carry = (solid: Solid) =>
    six ? transform(solid, (p) => new T.Vector3(p.x * width, p.y * length + shift, p.z * height)) : solid
  const local = (solid: Solid) =>
    six ? transform(solid, (p) => new T.Vector3(p.x / width, (p.y - shift) / length, p.z / height)) : solid
  const { hull, rough, cabin } = stockCyberEnvelope()
  const wells = shape.clearances(0).map(local),
    guards = shape.clearances(0.03).map(local)
  // The authored cabin already clears the stock wells before it is carried.
  // On the long chassis those original wheel tubs extend beyond the new cuts.
  if (six) guards.push(...stockTubGuards())
  // Finish the near apertures, hood and vault in the same local frame as the
  // shared hardware. Carry the finished faces and the corresponding hardware
  // by the same affine map on Leviathan.
  const body = (surface: Solid, detail: boolean) => carry(steelShell(surface, cabin, wells, detail, guards, bells))
  const carryHardware = six ? LEVIATHAN_CARRY : undefined
  const trim = cladding(carry(hull), 0, shape)
  const middle = distant([body(rough, false), ...cladding(carry(rough), 1, shape)], hardware, 1, carryHardware)
  const localArches = shape.arches.map(({ axle, points }) => ({
    axle: (axle - shift) / length,
    points: points.map(([y, z]): Pair => [(y - shift) / length, z / height])
  }))
  const far = distant(
    farFoldedShell(localArches, bells, farFolds(localArches, shape)).map(carry),
    hardware,
    2,
    carryHardware
  )
  const claddingGroup = solidGroup('LOD0_Cladding', trim)
  if (six) {
    const nearRail = tandemRails(false), midRail = tandemRails(true)
    if (nearRail && midRail) {
      claddingGroup.add(nearRail)
      middle.add(midRail)
    }
  }
  return [solidGroup('LOD0_Steel', [body(hull, true)]), claddingGroup, middle, far]
}
