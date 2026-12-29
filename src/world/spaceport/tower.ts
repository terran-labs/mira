import { Group } from 'three/webgpu'
import { Metalwork, type Detail } from './metalwork'
import { HINGE_X, HINGE_Z, STAND, portPose } from './flight'
import { buildShip } from './ship'

const sides = [-1, 1]
const rear = -25
const deck = STAND + 1

function frame(detail: Detail) {
  const m = new Metalwork()
  const far = detail === 'far', n = far ? 20 : detail === 'near' ? 72 : 40
  // A single cheek on each side extends through the mount and both tower feet.
  // No gaps between piers at wheel height. Keep the whole centre open along Z.
  for (const s of sides) {
    const x = s * 6.8
    m.box('iron', [x, 2.7, -10.5], [3.4, 11, 34])
    for (const z of [rear, HINGE_Z]) {
      m.box('frame', [x, 39.5, z], [1.32, 65, 1.32])
    }
    for (let i = 0; i < 8; i++) {
      const y = 8 + i * 8, end = i % 2 ? rear : HINGE_Z
      m.beam('frame', [x, y, end], [x, y + 8, end === rear ? HINGE_Z : rear], .58)
      m.box('iron', [x, y + 8, -19.5], [1, .72, 11])
      m.beam('frame', [x, y, rear], [-x, y + 8, rear], .42)
      if (!far) m.beam('frame', [x, y, HINGE_Z], [-x, y + 8, HINGE_Z], .38)
    }
  }
  for (let y = 8; y <= 72; y += 8) {
    for (const z of [rear, HINGE_Z]) m.box('iron', [0, y, z], [13.6, .8, .84])
  }
  m.box('enamel', [0, 71.35, -19.5], [15.3, 1.3, 12.6])
  m.turn('iron', [[4.02, deck], [4.02, 8], [6.65, 8], [6.65, deck], [4.02, deck]], n)
  return m
}

function arm(detail: Detail, side: number) {
  const m = new Metalwork()
  m.box('iron', [0, -1.5, 0], [3, 4.8, 3.7])
  m.box('enamel', [0, -.37, 10.5], [1.46, .74, 22])
  m.beam('frame', [0, -3.5, 0], [0, -1.15, 21.5], .65)
  m.box('copper', [0, -.95, 21.35], [1.52, 1.75, .68])
  for (let i = 0; i < 8; i++) {
    const z = i * 2.65
    const low = (v: number) => -3.5 + .11 * v
    m.beam('frame', [0, i % 2 ? -.6 : low(z), z], [0, i % 2 ? low(z + 2.65) : -.6, z + 2.65], .36)
  }
  return m.mesh(side < 0 ? 'Left catch rail' : 'Right catch rail')
}

/** One fixed batch and three moving ones. The caller owns the geometries,
 * the palette material stays in the fleet pool. */
export function buildPort(detail: Detail) {
  const root = new Group()
  const tower = frame(detail).mesh('Lift tower and launch mount')
  const ship = buildShip(detail)
  const arms = sides.map(side => arm(detail, side))
  root.add(tower, ship, ...arms)
  function pose(t: number) {
    const p = portPose(t)
    ship.position.set(0, p.y, p.z)
    ship.rotation.x = p.pitch
    arms.forEach((a, i) => {
      a.position.set(sides[i] * HINGE_X, p.armY, HINGE_Z)
      a.rotation.y = sides[i] * p.spread
    })
  }
  pose(.48)
  return { root, tower, ship, arms, pose }
}
