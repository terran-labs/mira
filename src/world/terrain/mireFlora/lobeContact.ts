import * as T from 'three/webgpu'
import { rainCatcherBend, ripplePadBend } from '../../../../shared/previewParams'
import { hullMesh } from '../grottoShapes'
import { mushroomColliders, type MushroomContact, type MushroomProfile } from '../mushroomContact'
import type { V3 } from '../reefShapes'
import type { SpringFlora } from '../springFlora'
import type { Fork } from './lobes'
import type { LobeSite } from './lobeSites'

// A short neck inside the wood carries each blade. A single hull would
// bridge the hollow of the cup. Split its skin along and across the vein.
const neck = .12
export function lobeProfile(blade: T.BufferGeometry, pitch = 0) {
  const p = blade.getAttribute('position'), uv = blade.getAttribute('tissue')
  const c = Math.cos(pitch), s = Math.sin(pitch)
  const points = Array.from({ length: p.count }, (_, i): V3 =>
    [p.getX(i), c * p.getY(i) - s * p.getZ(i), s * p.getY(i) + c * p.getZ(i)])
  const index = blade.index!.array
  const sectors: V3[][] = [[], [], [], []]
  let height = 0, reach = 0
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2]
    const side = uv.getX(a) + uv.getX(b) + uv.getX(c) < 1.5 ? 0 : 1
    const end = uv.getY(a) + uv.getY(b) + uv.getY(c) < 1.65 ? 0 : 2
    for (const j of [a, b, c]) {
      const [x, y, z] = points[j]
      sectors[side + end].push(points[j])
      height = Math.max(height, y)
      reach = Math.max(reach, Math.hypot(x, z))
    }
  }
  const hulls = sectors.map(hullMesh)
  const profile: MushroomProfile = {
    foot: [0, 0, 0], mid: [0, neck * .5, 0], neck: [0, neck, 0],
    capHull: Float32Array.from(points.flat()),
    capWedges: hulls.map(h => h.vertices), capWedgeIndices: hulls.map(h => h.indices),
  }
  return { height, reach, profile }
}

export function attachLobe(site: LobeSite, fork: Fork, shape: ReturnType<typeof lobeProfile>, springs?: SpringFlora) {
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const x = (fork.x * c + fork.z * s) * site.scale, z = (fork.z * c - fork.x * s) * site.scale
  const y = fork.y * site.scale, yaw = site.yaw + fork.yaw, scale = site.scale * fork.size
  const tilt = new T.Quaternion(), pad = site.kind === 'ripple'
  const bend = pad ? ripplePadBend : rainCatcherBend
  // Mushroom maturity determines resistance. Even the smallest cup must
  // support the wheels, so scale its actual hull independently of maturity.
  const mushroom: MushroomContact = {
    scale: pad ? 1.14 : 1.06, horizontalScale: scale, verticalScale: scale, yaw,
    height: shape.height * scale, cap: shape.reach * scale, stem: neck * .25 * scale,
    neckHeight: neck * scale, profile: shape.profile, pop: .12,
    get bend() { return bend.value },
  }
  springs?.register({
    x: x + site.x, y: y + site.y, z: z + site.z, yaw, mushroom, above: y, radius: mushroom.cap, wake: 18,
    visible: () => true,
    shapes: () => mushroomColliders({ ...mushroom, yaw: 0 }),
    draw(q) { tilt.copy(q) },
  })
  const rest = new T.Quaternion().setFromEuler(new T.Euler(fork.pitch ?? 0, yaw, 0, 'YXZ'))
  return { x, y, z, rest, scale, tilt }
}

const offset = new T.Vector3(), turn = new T.Quaternion(), stretch = new T.Vector3()

/** At the end of the mushroom's quadratic neck the cap rotates about
 * the halfway point. Use the same centre as the collider, in world axes. */
export function bladeMatrix(m: T.Matrix4, leaf: ReturnType<typeof attachLobe>, x: number, y: number, z: number) {
  const { scale, tilt } = leaf, half = neck * scale * .5
  offset.set(0, -half, 0).applyQuaternion(tilt)
  offset.x += x + leaf.x
  offset.y += y + leaf.y + half
  offset.z += z + leaf.z
  turn.multiplyQuaternions(tilt, leaf.rest)
  return m.makeRotationFromQuaternion(turn).scale(stretch.setScalar(scale)).setPosition(offset)
}
