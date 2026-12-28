import { Ray, Vector3, type BufferGeometry } from 'three/webgpu'
import { hullMesh } from '../../grottoShapes'
import { rng } from '../../noise'
import type { FindGeometryData } from '../caveFinds'
import { centreline, clearLaneDistance, CLEAR_LANE_HALF, floorAt, toLocal, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'
import { rockSampler } from './surface'

export interface ExitGrowth extends FindGeometryData {
  /** Original wall vertex, displacement in x and z, remaining light. */
  split: Float32Array
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z)
const clamp = (t: number) => Math.max(0, Math.min(t, 1))
const joint = (y: number) => -5.5 - 0.42 * y - 0.14 * Math.sin(3 * y)

/** Follow the bend. The opposite wall is foreshortened on the approach. */
export function exitSide(c: CavernPlacement) {
  return c.bend < 0 ? -1 : 1
}

/** Work across, up and along the tunnel from the far portal. Cut into
 * the existing wall, leaving its outer skin and collision intact. */
function exitWall(c: CavernPlacement, rock: CavernRockMesh, end: number, y0: number) {
  const side = exitSide(c)
  const patch: number[] = [], points = new Map<number, Vector3>(), triangles: Vector3[] = []
  const p = rock.positions, q = { s: 0, t: 0 }
  for (let i = 0; i < p.length; i += 3) {
    const y = p[i + 1] - y0
    if (y < -4 || y > 10) continue
    const { s, t: lateral } = toLocal(c, p[i] + c.centreX, p[i + 2] + c.centreZ, q)
    const z = s - end, t = side * lateral
    if (z < -13 || z > 5 || t < -3 || t > 16) continue
    const across = Math.abs(joint(y) - z)
    const depth = 0.54 * clamp(1 - across * across / 1.32) * clamp(Math.min(y + 0.3, 4.8 - y))
    const cut = t > 4 && t < 11 && rock.skin[i / 3] < 0.01 ? depth : 0
    if (cut > 0) patch.push(i / 3, -side * cut * c.dirZ, side * cut * c.dirX, 1 - 1.35 * cut)
    points.set(i / 3, V(t + cut, y, z))
  }
  if (!patch.length) return
  const ix = rock.indices
  for (let i = 0; i < ix.length; i += 3) {
    const a = points.get(ix[i])
    if (!a) continue
    const b = points.get(ix[i + 1]), d = points.get(ix[i + 2])
    if (b && d) triangles.push(a, b, d)
  }
  const ray = new Ray(), hit = new Vector3()
  function distance(x: number, y: number, z: number, dx: number, dy: number, dz: number) {
    ray.origin.set(x, y, z)
    ray.direction.set(dx, dy, dz).normalize()
    let near = Infinity
    for (let i = 0; i < triangles.length; i += 3) {
      if (ray.intersectTriangle(triangles[i], triangles[i + 1], triangles[i + 2], false, hit)) {
        near = Math.min(near, hit.distanceTo(ray.origin))
      }
    }
    return near
  }
  // Six uninterrupted metres of flank and a clear sight line into daylight.
  if (distance(side * centreline(c, end - 9), 1.7, -9, 0, 0.15, 1) < 13) return
  function wall(y: number, z: number) {
    const x = side * centreline(c, end + z)
    return x + distance(x, y, z, 1, 0, 0)
  }
  for (let z = -9; z <= -3; z++) {
    const span = wall(1.6, z) - side * centreline(c, end + z)
    if (span < 4.5 || span > 10) return
  }
  return { wall, split: new Float32Array(patch) }
}

const hex = [[-0.5, 0], [-0.31, -0.51], [0.27, -0.5], [0.5, 0.02], [0.285, 0.51], [-0.25, 0.48]]
type Corner = { p: Vector3; light: number; milk: number }

/** One solid envelope over the intergrown blades, so a wheel never
 * wedges in a fork. The fallen piece has its own low contact surface. */
export function growSelenite(c: CavernPlacement, rock: CavernRockMesh) {
  const end = c.exitPortal, y0 = c.exitY
  if (end === undefined || y0 === undefined) return
  const site = exitWall(c, rock, end, y0)
  if (!site) return
  const side = exitSide(c)
  const random = rng(c.seed ^ 0x1e9ac)
  const positions: number[] = [], indices: number[] = [], normals: number[] = [], colors: number[] = [], attrs: number[] = []
  const standing: [number, number, number][] = [], fallen: typeof standing = []
  const point = (t: number, y: number, z: number) =>
    V(c.x - c.centreX + (end + z) * c.dirX - side * t * c.dirZ, y0 + y, c.z - c.centreZ + (end + z) * c.dirZ + side * t * c.dirX)
  const far = (y: number) => V(site.wall(y, joint(y)), y, joint(y))
  const heel = far(0.55), twin = far(1.22), roof = far(3.68), bud = far(0.32)
  if ([heel, twin, roof, bud].some(p => p.x < 5.9 || p.x > 9)) return
  const base = point(heel.x - 1.25, 0, -7.62)
  const floor = rockSampler(rock)(base.x, base.z, floorAt(c, end - 7.62), true, 1.5)
  if (!floor) return
  const normal = new Vector3(), edge = new Vector3()
  function facet(a: Corner, b: Corner, d: Corner, sheen: number) {
    if (side < 0) [b, d] = [d, b]
    normal.subVectors(b.p, a.p).cross(edge.subVectors(d.p, a.p)).normalize()
    const first = positions.length / 3
    for (const v of [a, b, d]) {
      positions.push(v.p.x, v.p.y, v.p.z)
      normals.push(normal.x, normal.y, normal.z)
      const k = v.milk * (sheen === 1 ? 1.18 : 1)
      colors.push(k, k * 0.988, k * 0.951)
      attrs.push(-v.light, 0, sheen, 0)
    }
    indices.push(first, first + 1, first + 2)
  }

  let clear = true
  function blade(root: Vector3, axis: Vector3, length: number, width: number, thick: number,
    spin: number, slope: number, milk: number, split = 0, broken = false) {
    const a = axis.normalize(), u = V(0, 0, 1).cross(a).normalize().applyAxisAngle(a, spin), n = a.clone().cross(u)
    const small = length < 1
    const burial = broken ? 0 : small ? 0.26 : 0.95
    // A narrow, oblique growth veil across a face. Keep the six long
    // planes continuous on the small points in the root bed.
    const veil = 0.42 + 0.16 * random()
    const spans = small ? [0, 1] : broken ? [0, 0.6, 1] : [0, 0.19, veil, veil + 0.045, 1]
    let previous: Corner[] | undefined
    for (const q of spans) {
      const row = hex.map(([x, y], i) => {
        const radius = width * (1.08 - 0.37 * Math.pow(q, 1.6))
        let z = q * length - (q === 0 ? burial : 0)
        if (q === 1) {
          if (broken) z -= 0.16 * random()
          else if (split) z += width * (split * x - 0.5) * (split > 0 ? 1.35 : 1.04) + thick * (0.45 * y - 0.27) - (split < 0 ? 0.16 : 0)
          else z += Math.max(-length * 0.57, width * (slope * x - Math.abs(slope) * 0.5) + thick * (0.8 * y - 0.4))
        } else if (q > 0 && !broken) z += 0.48 * x * width
        const v = root.clone().addScaledVector(a, z).addScaledVector(u, radius * (x + split * 0.5))
          .addScaledVector(n, y * thick * (1.1 - 0.37 * q))
        if (clearLaneDistance(c, end! + v.z, side * v.x) < CLEAR_LANE_HALF + 1) clear = false
        const p = point(v.x, v.y, v.z)
        ;(broken ? fallen : standing).push([p.x, p.y, p.z])
        const edge = i === 0 || i === 3
        const light = (broken ? 0.09 : small ? 0.18 : edge ? 0.94 : 0.48) * clamp(q * 1.45) * clamp((v.z + 10) / 6)
        return { p, light, milk: milk * (0.61 + 0.39 * clamp(q * 2)) }
      })
      // (across, up, along) reverses handedness when taken into world space.
      const last = q === 1
      if (previous) for (let i = 0; i < 6; i++) {
        const j = (i + 1) % 6
        const sheen = q === veil + 0.045 && i === 4 && (split > 0 || thick > 0.3) ? 1 : i === 1 || i === 4 ? 0.32 : 0.62
        facet(previous[i], row[j], previous[j], sheen)
        facet(previous[i], row[i], row[j], sheen)
      }
      if (last || (!q && broken)) for (let i = 2; i < 6; i++) {
        if (last) facet(row[0], row[i], row[i - 1], 0.8)
        else facet(row[0], row[i - 1], row[i], 0.53)
      }
      previous = row
    }
  }

  const axis = V(3.42, 1.88, -0.78).sub(heel)
  const length = Math.min(axis.length(), 6)
  blade(heel, axis, length, 1.09, 0.39, 0.09, 0.83, 0.72)
  blade(twin, V(-0.485, 0.83, 0.395), 4.34, 0.436, 0.163, -0.195, 0, 0.59, -1)
  blade(twin, V(-0.485, 0.83, 0.395), 4.34, 0.51, 0.163, -0.315, 0, 0.59, 1)
  blade(roof, V(-0.78, -0.417, 0.68), Math.min(4.06, (roof.x - 3.3) * 1.32), 0.59, 0.088, -0.4, -1.25, 0.55)
  blade(bud, V(-0.92, 0.67, -0.48), 1.93, 0.405, 0.11, -0.26, -0.73, 0.74)
  blade(V(heel.x - 1.25, floor.y - y0 - 0.015, -7.62), V(-0.78, 0.028, -0.61), 1.67, 0.61, 0.22, 1.56, -0.14, 0.53, 0, true)
  for (let i = 0; i < 28; i++) {
    const y = (i % 2 ? 3.63 : 0.86) + (random() + random() - 1) * 1.08
    const z = joint(y) + (random() - 0.5) * 0.84
    const t = site.wall(y, z)
    if (t < 5 || t > 10) continue
    const angle = i * 2.4 + random()
    blade(V(t + 0.13 * random(), y, z), V(-1, Math.cos(angle), Math.sin(angle) - 0.55),
      0.18 + 0.42 * random(), 0.09 + random() * 0.15, 0.12, angle, 0.75, 0.54)
  }
  if (!clear) return
  const growth: ExitGrowth = {
    positions: new Float32Array(positions), indices: new Uint32Array(indices), normals: new Float32Array(normals),
    colors: new Float32Array(colors), attrs: new Float32Array(attrs), triangles: indices.length / 3, split: site.split,
  }
  return { growth, hulls: [hullMesh(standing), hullMesh(fallen)] }
}

/** Match the worker's recess to the installed detail, including late replies. */
export function openSplit(g: BufferGeometry, split: Float32Array) {
  const pos = g.getAttribute('position'), light = g.getAttribute('cavernData'), fill = g.getAttribute('caveFill')
  const saved = new Float32Array(split.length)
  function apply(restore: boolean) {
    for (let i = 0; i < split.length; i += 4) {
      const v = split[i], k = split[i + 3]
      if (!restore) {
        saved[i] = pos.getX(v); saved[i + 1] = pos.getZ(v)
        saved[i + 2] = light.getY(v); saved[i + 3] = fill.getX(v)
      }
      pos.setX(v, saved[i] + (restore ? 0 : split[i + 1]))
      pos.setZ(v, saved[i + 1] + (restore ? 0 : split[i + 2]))
      light.setY(v, saved[i + 2] * (restore ? 1 : k))
      fill.setX(v, saved[i + 3] * (restore ? 1 : k))
    }
    pos.needsUpdate = light.needsUpdate = fill.needsUpdate = true
  }
  apply(false)
  return () => apply(true)
}
