import { drain } from '../../core/sliced'
import { Group, type Object3D } from 'three/webgpu'
import { basesNightLights, nightLevel } from '../architecture/baseNight'
import { Metalwork, PortLighting, type Detail, type Ground, type Point } from './metalwork'
import { HINGE_X, HINGE_Z, STAND, portPose } from './flight'
import { landingPad } from './shuttle'
import { buildShip } from './ship'
import { gangway } from './boarding'
import { gate } from './departures'

const sides = [-1, 1]
const rear = -23.5, front = -15.5, crown = 76
const deck = STAND + 1

function abutment(m: Metalwork, detail: Detail, s: number) {
  const x = s * 6.55
  // A continuous tapered plinth with no slots between supports at wheel height.
  // Everything below the crossheads stays outside the ten metre lane.
  m.plate('stone', [[5.14, -5], [8.68, -5], [8.68, .3], [7.76, 5.1], [7.27, 5.65], [5.14, 5.65]]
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
  for (const s of sides) {
    abutment(m, detail, s)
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
export function buildPort(detail: Detail, ground: Ground = () => 0, padSide = 1, boarding = false) {
  return drain(portSteps(detail, ground, padSide, undefined, boarding))
}

export function* portSteps(detail: Detail, ground: Ground, padSide: number, partial?: Set<Object3D>, boarding = false) {
  const root = new Group()
  const lighting = new PortLighting()
  const base = frame(detail, ground, padSide)
  if (boarding) gangway(base, detail, padSide)
  // One sign across the centre lane. Keep it in the left tower batch.
  const board = boarding && padSide < 0 && detail !== 'far' ? gate(base) : null
  const tower = base.mesh('Lift tower and launch mount', lighting, 'mast')
  root.add(tower)
  partial?.add(root)
  yield
  const { ship, showBay } = buildShip(detail, lighting, boarding)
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
  return { root, tower, ship, arms, pose, applyPose, board, showBay }
}
