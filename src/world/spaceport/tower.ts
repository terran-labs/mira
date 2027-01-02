import { drain } from '../../core/sliced'
import { Group, type Object3D } from 'three/webgpu'
import { basesNightLights, nightLevel } from '../architecture/baseNight'
import { Metalwork, PortLighting, tau, type Detail, type Ground, type Point } from './metalwork'
import { HINGE_X, HINGE_Z, STAND, portPose } from './flight'
import { BLAST_APRON_EDGE, BLAST_APRON_RADIUS, type PortSite } from './site'
import { landingPad } from './shuttle'
import { buildShip } from './ship'

const sides = [-1, 1]
const rear = -23.5, front = -15.5, crown = 76
const deck = STAND + 1

/** Mechazilla Tower Vehicle/Cargo Elevator & Crew/Cargo Access Arm (CAA) geometry constants (tower-local metres). */
export const ELEVATOR_X = 13.4
/** Aligned flush with the Mechazilla lattice mast (rear = -23.5, front = -15.5) so the upper landing clears the CAA cleanly. */
export const ELEVATOR_Z = -19.5
export const ELEVATOR_SHAFT_HALF_W = 4.25
export const ELEVATOR_SHAFT_HALF_L = 5.25
export const ELEVATOR_CROWN_Y = 43.2
export const CAA_DECK_Y = 35.5
/** Upper Crew/Cargo Transfer Vestibule bounds along local Z (meets elevator +Z exit at -14.7 with 8.2 m of exit runway). */
export const VESTIBULE_MIN_Z = -14.7
export const VESTIBULE_MAX_Z = -6.5
export const VESTIBULE_Z = (VESTIBULE_MIN_Z + VESTIBULE_MAX_Z) * 0.5
export const VESTIBULE_DEPTH = VESTIBULE_MAX_Z - VESTIBULE_MIN_Z
export const CAA_HINGE_X = 7.0
export const CAA_HINGE_Z = VESTIBULE_MAX_Z
export const CAA_WIDTH = 5.2
export const CAA_LENGTH = Math.hypot(4.55 - CAA_HINGE_X, 0 - CAA_HINGE_Z)
/** Angle from tower local +Z toward Starship upper boarding hatch at (-padSide * 4.55, CAA_DECK_Y, 0). */
export const CAA_DEPLOY_ANGLE = Math.atan2(4.55 - CAA_HINGE_X, 0 - CAA_HINGE_Z)
/** Stowed angle swinging outward into the open plaza ahead of the upper transfer vestibule and clear of Starship before ignition. */
export const CAA_STOW_OFFSET = 1.32
export const QD_ARM_Y = 22.0
export const QD_HINGE_X = 6.2
export const QD_HINGE_Z = -13.5
export const QD_LENGTH = 13.6

function abutment(m: Metalwork, detail: Detail, s: number, skirtY: number) {
  const x = s * 6.55
  const footY = Math.min(-5, skirtY)
  // A continuous tapered concrete/sintered-basalt plinth buried below lowest rim slope,
  // keeping everything below the crossheads strictly outside the ten metre drive-through lane.
  m.plate('stone', [[5.14, footY], [8.88, footY], [8.88, .3], [7.76, 5.1], [7.27, 5.65], [5.14, 5.65]]
    .map(([u, y]) => [s * u, y]), -10, 32, detail === 'far' ? 0 : .12)
  m.box('iron', [x, 6.9, -10], [2.6, 2.55, 30])
  for (const z of [front, rear, -4, 4]) {
    m.beam('rib', [s * 8.14, 1, z], [s * 7.35, 8.5, z], 1.2, 1.72)
  }
  m.box('copper', [x, 7.65, -10], [2.78, .27, 30.2])
  m.box('warm', [s * 5.2, 5.47, -10], [.34, .17, 30.1])
  if (detail === 'far') return
  m.box('iron', [x, 2.68, 6.14], [1.84, 3.92, .18])
  if (s < 0) {
    // The open service bay sits on the end of the abutment, outside the lane.
    m.box('window', [x, 2.59, 6.25], [1.64, 3.65, .09])
    for (const dx of sides) {
      m.box('rib', [x + dx * .87, 2.59, 6.52], [.14, 3.72, .56])
      m.box('warm', [x + dx * .72, 2.68, 6.33], [.09, 3.4, .08])
    }
    m.box('warm', [x, 4.32, 6.36], [1.55, .18, .27])
    m.box('iron', [x, 4.58, 6.48], [2.06, .29, .87])
    m.box('warm', [x, .95, 6.45], [1.49, .07, .35])
  } else {
    m.box('frame', [x, 2.59, 6.26], [1.58, 3.66, .12])
  }
  m.box('warm', [x, 4.87, 6.25], [1.98, .2, .34])
  for (let i = 0; i < 5; i++) m.box('stone', [x, .85 - .13 * i - 1.6, 6.41 + .34 * i], [2.28, 3.2, .36])
  for (let i = 0; i < 6; i++) {
    const z = 2 - 5 * i
    m.box('iron', [s * 5.14, 3.84, z], [.24, .67, 1.53])
    m.box('ice', [s * 5.05, 3.84, z], [.1, .22, 1.19])
    m.box('iron', [s * 7.98, 5.96, z], [.46, .54, 3.57])
    m.box('warm', [s * 8.23, 5.96, z], [.09, .11, 2.96])
  }
  if (detail === 'near') {
    for (let i = 0; i < 6; i++) {
      const z = 2 - 5 * i
      m.box('rib', [s * 5.125, 2.1, z], [.21, 2.4, 3.62])
      m.box('iron', [s * 5.08, 2.1, z], [.14, 2.2, 3.43])
      m.box('warm', [s * 5.05, 1.33, z], [.1, .08, 2.9])
    }
    if (s > 0) for (let i = 0; i < 10; i++) m.box('rib', [x, 1.19 + .29 * i, 6.33], [1.52, .05, .04])
    for (const z of [front, rear, -4, 4]) {
      m.box('frame', [s * 7.78, 6.79, z], [1.47, .43, 1.97])
      m.box('warm', [s * 8.53, 6.79, z], [.05, .13, 1.2])
    }
  }
}

/** Starbase-style Orbital Launch Mount (OLM) support legs & flush recessed flame deflector grate.
 * Keeps the central drive-through lane (|x| < 5, y in [0.05, 7]) 100% unobstructed. */
function orbitalLaunchMount(m: Metalwork, detail: Detail, skirtY: number) {
  const far = detail === 'far'
  const legBaseY = Math.min(-4, skirtY)
  // Six angled concrete/steel OLM support legs around the launch ring perimeter, outside |x| > 5.2 m.
  for (const s of sides) {
    for (const z of [-4.6, 0, 4.6]) {
      const baseX = s * 7.1, topX = s * 6.05
      m.beam('stone', [baseX, legBaseY, z * 1.08], [baseX, 1.8, z * 1.05], 1.55, 1.55)
      m.beam('iron', [baseX, 1.4, z * 1.05], [topX, 8.2, z * .92], 1.15, 1.25)
      if (!far) {
        m.box('copper', [topX, 8.25, z * .92], [.9, .45, 1.35])
      }
    }
  }
  // Flush recessed water-cooled steel blast deflector plate directly under the engines (y <= 0.04 m).
  m.box('coal', [0, -.08, 0], [8.8, .18, 12.6])
  if (!far) {
    for (let z = -5.2; z <= 5.2; z += 1.3) {
      m.box('iron', [0, .01, z], [8.2, .05, .26])
    }
    for (const s of sides) {
      m.box('copper', [s * 4.45, .02, 0], [.28, .04, 11.4])
    }
  }
}

/** Vertical steel elevator guide shaft & upper Crew/Cargo transfer vestibule on the inboard tower flank. */
function elevatorShaft(m: Metalwork, detail: Detail, inboardSign: number, skirtY: number) {
  const far = detail === 'far'
  const cx = inboardSign * ELEVATOR_X
  const cz = ELEVATOR_Z
  const hw = ELEVATOR_SHAFT_HALF_W
  const hl = ELEVATOR_SHAFT_HALF_L
  const footY = Math.min(-4, skirtY)
  const topY = ELEVATOR_CROWN_Y
  const colH = topY - footY
  const colMidY = (topY + footY) * .5

  // Four vertical guide-rail corner columns anchored below bedrock + overhead hoist crown frame.
  for (const sx of sides) {
    for (const sz of sides) {
      const px = cx + sx * hw, pz = cz + sz * hl
      m.box('iron', [px, colMidY, pz], [.62, colH, .62])
      if (!far) {
        m.box('steel', [px - sx * .26, topY * .5, pz - sz * .26], [.18, topY, .18])
      }
    }
  }
  // Illuminated vertical guide-rail channels & horizontal tie-beams into the Mechazilla lattice mast.
  const innerX = cx - inboardSign * hw
  const towerEdgeX = inboardSign * HINGE_X
  for (let i = 0; i <= 5; i++) {
    const y = 8.5 + i * 6.9
    m.beam('frame', [towerEdgeX, y, cz - hl + .6], [innerX, y, cz - hl + .6], .48)
    m.beam('frame', [towerEdgeX, y, cz + hl - .6], [innerX, y, cz + hl - .6], .48)
    if (!far) {
      m.box('iron', [cx, y, cz - hl], [hw * 2, .42, .42])
      m.box('warm', [cx + inboardSign * hw, y, cz], [.14, .22, hl * 1.6])
    }
  }
  // Crown hoist bridge & drive sheaves at top of elevator shaft.
  m.box('frame', [cx, topY + .45, cz - hl], [hw * 2 + .8, .85, .85])
  m.box('frame', [cx, topY + .45, cz + hl], [hw * 2 + .8, .85, .85])
  m.box('iron', [cx - hw, topY + .45, cz], [.85, .85, hl * 2 + .8])
  m.box('iron', [cx + hw, topY + .45, cz], [.85, .85, hl * 2 + .8])
  if (!far) {
    m.box('ice', [cx + inboardSign * (hw + .36), topY * .5 + 1, cz - hl + .4], [.12, topY - 2, .12])
    m.box('ice', [cx + inboardSign * (hw + .36), topY * .5 + 1, cz + hl - .4], [.12, topY - 2, .12])
    m.wheel(cx - hw + .5, topY + 1.15, cz, detail === 'near' ? 16 : 10)
    m.wheel(cx + hw - .5, topY + 1.15, cz, detail === 'near' ? 16 : 10)
  }

  // Fixed upper Crew/Cargo Transfer Vestibule meeting the elevator +Z exit cleanly (z = -14.7..-6.5) and linking to CAA hinge.
  const vestMinX = inboardSign > 0 ? CAA_HINGE_X - CAA_WIDTH * .5 : cx - hw - .2
  const vestMaxX = inboardSign > 0 ? cx + hw + .2 : -(CAA_HINGE_X - CAA_WIDTH * .5)
  const vestMidX = (vestMinX + vestMaxX) * .5
  const vestW = vestMaxX - vestMinX
  const vestZ = VESTIBULE_Z
  m.box('iron', [vestMidX, CAA_DECK_Y - .45, vestZ], [vestW, .9, VESTIBULE_DEPTH])
  if (!far) {
    m.box('satin', [vestMidX, CAA_DECK_Y - .02, vestZ], [vestW - .3, .06, VESTIBULE_DEPTH - .3])
    // Leave the CAA swing-arm boarding entry (around inboardSign * CAA_HINGE_X, width CAA_WIDTH) open;
    // rail only the outer elevator overlook side along +Z so vehicles drive smoothly onto the CAA bridge.
    const railMinX = inboardSign > 0 ? CAA_HINGE_X + CAA_WIDTH * .5 + .2 : vestMinX
    const railMaxX = inboardSign > 0 ? vestMaxX : -(CAA_HINGE_X + CAA_WIDTH * .5 + .2)
    const railW = railMaxX - railMinX
    if (railW > .4) {
      const railMidX = (railMinX + railMaxX) * .5
      m.box('warm', [railMidX, CAA_DECK_Y + .52, VESTIBULE_MAX_Z - .1], [railW, .14, .14])
      m.box('frame', [railMidX, CAA_DECK_Y + .25, VESTIBULE_MAX_Z - .07], [railW, .65, .22])
    }
  }
  // Ground elevator pit concrete pad buried to footY (top offset at y = -0.025 m to prevent Z-fighting with blast apron at y = 0).
  const pitTopY = -.025
  m.box('stone', [cx, (footY + pitTopY) * .5, cz], [hw * 2 + 1.8, pitTopY - footY, hl * 2 + 2.4])
}

function hoist(m: Metalwork, detail: Detail, s: number) {
  const x = s * HINGE_X
  // Continuous rope loops over the head sheaves return to the winches in the plinth.
  m.box('satin', [x, 41.5, -14.86], [.36, 67, .42])
  m.beam('frame', [x, 72, front], [x, 76.8, -13.25], .65)
  m.beam('iron', [x, 76.8, -13.25], [x, 76, rear], .72)
  m.wheel(x, 77.34, -13.66, detail === 'near' ? 28 : 10)
  for (const z of [-14.78, -12.54]) {
    m.box('coal', [x, 42.8, z], [.134, 69, .134])
  }
  m.box('warm', [x, 78.69, -13.66], [.31, .36, .31])
  if (detail === 'far') return
  m.box('iron', [x, 41, rear - .65], [.82, 66, .51])
  for (const dx of [-.21, .21]) m.box('steel', [x + dx, 41, rear - .96], [.12, 66, .17])
  for (let i = 0; i < 9; i++) {
    const y = 9 + 8.5 * i
    m.box('warm', [x, y, rear - 1.05], [.76, .29, .14])
    m.box('satin', [x, y, front], [1.26, .34, 1.27])
  }
}

function laneStripes(m: Metalwork, ground: Ground) {
  const at = (x: number, z: number): Point => [x, ground(x, z) + .045, z]
  for (const side of sides) {
    const x = side * 4
    for (let z = -28; z < 10; z++) {
      if (z % 4 === 0) continue
      m.face('enamel', at(x - .1, z), at(x - .1, z + 1), at(x + .1, z + 1), at(x + .1, z))
    }
  }
}

function frame(detail: Detail, ground: Ground, padSide: number) {
  const m = new Metalwork()
  const far = detail === 'far', n = far ? 20 : detail === 'near' ? 72 : 40
  let lowestGround = 0
  for (const gx of [-18, -8, 0, 8, 18]) {
    for (const gz of [-25, -18, -12, 0, 8]) {
      lowestGround = Math.min(lowestGround, ground(gx, gz))
    }
  }
  const skirtY = Math.min(-5, lowestGround - 3.5)

  for (const s of sides) {
    abutment(m, detail, s, skirtY)
    const x = s * HINGE_X
    for (const z of [rear, front]) m.box('frame', [x, 42, z], [.96, 68, .96])
    for (let i = 0; i < 8; i++) {
      const y = 8 + i * 8.5, width = .56 - i * .038, end = i % 2 ? rear : front
      m.beam('rib', [x, y, end], [x, y + 8.5, end === rear ? front : rear], width)
      m.box('iron', [x, y + 8.5, -19.5], [.74, width, 8])
      m.beam('frame', [x, y, rear], [-x, y + 8.5, rear], width * .79)
      if (!far) m.beam('rib', [x, y, front], [-x, y + 8.5, front], width * .72)
    }
    hoist(m, detail, s)
  }
  orbitalLaunchMount(m, detail, skirtY)
  elevatorShaft(m, detail, -padSide, skirtY)

  for (let i = 0; i <= 8; i++) {
    for (const z of [rear, front]) m.box('iron', [0, 8 + i * 8.5, z], [11.2, .64 - i * .039, .63])
  }
  m.beam('frame', [-6, crown, rear], [10.5, crown + 3, rear], .65)
  m.box('iron', [-4, 80, rear], [.46, 11, .46])
  m.beam('iron', [-4, 84, rear], [10.5, 79, rear], .12)
  m.box('warm', [-4, 85.67, rear], [.56, .59, .56])
  m.box('ice', [10.55, 79, rear], [.52, .59, .52])
  const rim = [[4.25, deck], [4.25, 8], [6.65, 8], [6.65, deck], [4.25, deck]] as const
  for (let i = 1; i < rim.length; i++) m.turn('iron', [[...rim[i - 1]], [...rim[i]]], n)
  if (!far) {
    m.turn('copper', [[6.69, 9.53], [6.69, 9.81]], n)
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8
      m.box('frame', [6.62 * Math.sin(a), 9, 6.62 * Math.cos(a)], [.79, 1.98, .39], a)
      m.box('warm', [6.84 * Math.sin(a), 8.59, 6.84 * Math.cos(a)], [.58, .19, .14], a)
    }
  }
  if (!far) laneStripes(m, ground)
  landingPad(m, detail, ground, padSide)
  return m
}

/** Retractable Crew/Cargo Access Swing Arm (CAA) pivoting from (0, 0, 0) along local +Z. */
export function buildAccessArm(detail: Detail = 'middle') {
  const m = new Metalwork()
  const far = detail === 'far'
  const len = CAA_LENGTH
  const hw = CAA_WIDTH * .5

  // Heavy cylindrical hinge knuckle + main drivable steel bridge deck (top surface at local y = 0).
  m.turn('iron', [[1.15, -1.6], [1.15, 2.2]], far ? 10 : 20, 0, tau, 0, 0)
  m.box('iron', [0, -.42, len * .5], [CAA_WIDTH, .84, len])
  m.box('satin', [0, -.01, len * .5], [CAA_WIDTH - .5, .04, len - .2])
  // Under-deck tapered structural spine truss.
  m.beam('rib', [0, -1.85, .6], [0, -.55, len - .6], .72, .55)

  // Low drivable side safety rails & illuminated boarding corridor arches (open overhead clearance >= 4.4 m).
  for (const s of sides) {
    m.box('frame', [s * (hw - .16), .42, len * .5], [.32, .84, len])
    if (!far) {
      m.box('ice', [s * (hw - .28), .68, len * .5], [.08, .14, len - .6])
      for (let z = 2.2; z <= len - 1.4; z += 2.6) {
        m.box('iron', [s * (hw - .16), 2.45, z], [.24, 4.1, .24])
      }
    }
  }
  if (!far) {
    for (let z = 2.2; z <= len - 1.4; z += 2.6) {
      m.box('iron', [0, 4.52, z], [CAA_WIDTH, .26, .26])
      m.box('warm', [0, 4.35, z], [CAA_WIDTH - 1.2, .1, .16])
    }
    // Starship white-room docking bellows collar at the boarding tip.
    m.box('enamel', [0, 2.15, len - .18], [CAA_WIDTH - .3, 4.3, .42])
    m.box('copper', [0, 4.25, len - .12], [CAA_WIDTH - .2, .22, .52])
    m.box('warm', [0, .12, len - .35], [CAA_WIDTH - 1.0, .08, .35])
  }
  return m.mesh('Crew and cargo access arm')
}

/** Retractable Quick-Disconnect (QD) Propellant Umbilical Arm pivoting from (0, 0, 0) along local +Z. */
export function buildQdArm(detail: Detail = 'middle') {
  const m = new Metalwork()
  const far = detail === 'far'
  const len = QD_LENGTH
  m.turn('iron', [[.65, -.9], [.65, .9]], far ? 8 : 14)
  m.box('frame', [0, 0, len * .5], [1.1, .85, len])
  m.box('satin', [0, .55, len * .5], [.42, .36, len - .4])
  if (!far) {
    for (const s of sides) {
      m.box('enamel', [s * .45, -.28, len * .5], [.24, .24, len - .6])
    }
    // Cryogenic quick-disconnect plate & amber status indicator at umbilical head.
    m.box('copper', [0, 0, len], [1.45, 1.35, .45])
    m.box('warm', [0, .78, len - .1], [.75, .18, .22])
  }
  return m.mesh('Quick disconnect umbilical arm')
}

/** Grounded Spaceport Concrete Blast Apron (with buried foundation skirt & zero-lip perimeter ramps)
 * plus Cryogenic LOX & CH4 Propellant Sphere Farms off to the safe flanks. */
export function buildGroundedApronAndTanks(site: PortSite, ground: Ground) {
  const m = new Metalwork()
  const rInner = site.apronRadius ?? BLAST_APRON_RADIUS
  const rOuter = BLAST_APRON_EDGE
  const skirtY = Math.min(-4, site.skirtBottom ?? -6)
  const segs = 48

  // Level sintered-basalt concrete blast apron slab with buried foundation skirt & feathered zero-lip lead-in ramps.
  m.turn('stone', [[rInner, 0], [0, 0]], segs, 0, tau, 0, 0)
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * tau
    const a1 = ((i + 1) / segs) * tau
    const s0 = Math.sin(a0), c0 = Math.cos(a0)
    const s1 = Math.sin(a1), c1 = Math.cos(a1)
    const ix0 = rInner * s0, iz0 = rInner * c0
    const ix1 = rInner * s1, iz1 = rInner * c1
    const ox0 = rOuter * s0, oz0 = rOuter * c0
    const ox1 = rOuter * s1, oz1 = rOuter * c1
    const gy0 = Math.min(-.18, ground(ox0, oz0) - .25)
    const gy1 = Math.min(-.18, ground(ox1, oz1) - .25)
    // Gentle beveled perimeter ramp feathering smoothly into surrounding Martian regolith.
    m.face('stone', [ox0, gy0, oz0], [ox1, gy1, oz1], [ix1, 0, iz1], [ix0, 0, iz0])
    // Vertical buried concrete foundation skirt beneath outer rim so zero gap ever shows on any slope.
    m.face('iron', [ox0, skirtY, oz0], [ox1, skirtY, oz1], [ox1, gy1, oz1], [ox0, gy0, oz0])
  }

  // Painted plaza guidance markings & luminous safety perimeter beacons (flush at y = 0.025 m).
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * tau
    m.box('warm', [Math.sin(a) * (rInner - 1.2), .08, Math.cos(a) * (rInner - 1.2)], [.9, .16, .35], a)
  }
  // Central plaza access boulevard striping leading toward the parked HLS Cargo Starship & both tower elevators.
  for (let z = -22; z <= 52; z += 6) {
    m.box('enamel', [0, .018, z], [.24, .03, 3.2])
  }

  // Cryogenic LOX / CH4 Propellant Sphere Farms off to the safe rear flanks.
  const farms = site.propellantFarms ?? []
  const sphereProfile = (radius: number, cy: number): [number, number][] => {
    const pts: [number, number][] = []
    const rings = 10
    for (let i = 0; i <= rings; i++) {
      const phi = -Math.PI * .5 + (i / rings) * Math.PI
      pts.push([Math.max(0, Math.cos(phi) * radius), cy + Math.sin(phi) * radius])
    }
    return pts
  }
  for (const farm of farms) {
    const fx = farm.x, fz = farm.z
    const fSkirt = Math.min(skirtY, farm.skirtBottom)
    const plinthH = .45 - fSkirt
    m.box('stone', [fx, (fSkirt + .45) * .5, fz], [24, plinthH, 16])
    m.box('iron', [fx, .5, fz], [24.2, .12, 16.2])
    const tankOffsets = [[-7.2, -2.5], [0, 2.5], [7.2, -2.5]] as const
    const tankRadius = 3.9
    const tankCenterY = 6.2
    const tankPaint = farm.kind === 'lox' ? 'enamel' : 'satin'
    for (const [ox, oz] of tankOffsets) {
      const tx = fx + ox, tz = fz + oz
      m.turn(tankPaint, sphereProfile(tankRadius, tankCenterY), 20, 0, tau, tx, tz)
      // Equatorial weld belt + copper safety band.
      m.turn('copper', [[tankRadius + .06, tankCenterY - .18], [tankRadius + .06, tankCenterY + .18]], 20, 0, tau, tx, tz)
      // Six braced steel legs anchoring each cryogenic sphere onto the concrete plinth.
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * tau
        const lx = tx + Math.sin(a) * (tankRadius * .86)
        const lz = tz + Math.cos(a) * (tankRadius * .86)
        m.beam('iron', [lx, .45, lz], [tx + Math.sin(a) * (tankRadius * .78), tankCenterY - .5, tz + Math.cos(a) * (tankRadius * .78)], .38)
      }
      // Top pressure-relief beacon.
      m.box(farm.kind === 'lox' ? 'ice' : 'warm', [tx, tankCenterY + tankRadius + .35, tz], [.45, .45, .45])
    }
    // Insulated cryogenic feed manifold running toward the nearest Mechazilla launch mount.
    const towardTowerX = fx < 0 ? fx + 10 : fx - 10
    m.beam('satin', [fx, 1.4, fz + 7.5], [towardTowerX, 1.4, -12], .75, .75)
    m.box('copper', [towardTowerX, 1.4, -12], [1.4, 1.2, 1.4])
  }

  return m.mesh('Grounded spaceport apron and propellant farm')
}

function arm(detail: Detail, side: number, lighting: PortLighting) {
  const m = new Metalwork()
  const far = detail === 'far'
  m.box('iron', [0, -2.86, 0], [2.65, 8.23, 3.38])
  m.box('satin', [0, -.25, 10.5], [1.54, .5, 22])
  m.box('frame', [0, -.74, 10.5], [1.74, .66, 22])
  m.box('copper', [0, -1.04, 21.35], [1.8, 2.05, .68])
  const low = (z: number) => -6.52 + .24 * z
  for (const x of far ? [0] : [-.57, .57]) {
    m.beam('rib', [x, low(0), 0], [x, low(21), 21], far ? .82 : .54)
    for (let i = 0; i < 6; i++) {
      const z = i * 3.5
      m.beam('frame', [x, i % 2 ? -.88 : low(z), z], [x, i % 2 ? low(z + 3.5) : -.88, z + 3.5], .4)
      if (!far) m.beam('rib', [x, low(z), z], [x, -.88, z], .24)
    }
  }
  if (!far) {
    for (const y of [-6.23, -1.2, .8]) m.box('frame', [0, y, 0], [2.88, .6, 3.6])
    for (let i = 0; i < 5; i++) {
      m.box('warm', [0, -.72, 3 + i * 4.4], [1.78, .16, 1.32])
    }
    m.box('ice', [0, -1.04, 21.72], [1.22, .48, .12])
  }
  return m.mesh(side < 0 ? 'Left catch rail' : 'Right catch rail', lighting, 'rail')
}

/** One fixed batch and three moving ones. The caller owns the geometries,
 * the palette material stays in the fleet pool. */
export function buildPort(detail: Detail, ground: Ground = () => 0, padSide = 1) {
  return drain(portSteps(detail, ground, padSide))
}

export function* portSteps(detail: Detail, ground: Ground, padSide: number, partial?: Set<Object3D>) {
  const root = new Group()
  const lighting = new PortLighting()
  const tower = frame(detail, ground, padSide).mesh('Lift tower and launch mount', lighting, 'mast')
  root.add(tower)
  partial?.add(root)
  yield
  const ship = buildShip(detail, lighting)
  const arms = sides.map(side => arm(detail, side, lighting))
  root.add(ship, ...arms)
  function pose(t: number, daylight = 1) {
    applyPose(portPose(t), daylight)
  }
  function applyPose(p: ReturnType<typeof portPose>, daylight: number) {
    const distance = Math.hypot(p.y - STAND, p.z)
    lighting.set(nightLevel(daylight) * basesNightLights.value, 1 / (1 + (distance / 17) ** 2))
    ship.position.set(0, p.y, p.z)
    ship.rotation.x = p.pitch
    arms.forEach((a, i) => {
      a.position.set(sides[i] * HINGE_X, p.armY, HINGE_Z)
      a.rotation.y = sides[i] * p.spread
    })
  }
  pose(.48)
  return { root, tower, ship, arms, pose, applyPose }
}
