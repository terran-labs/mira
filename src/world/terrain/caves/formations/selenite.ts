import { Ray, Vector3, type BufferGeometry } from 'three/webgpu'
import { hullMesh } from '../../grottoShapes'
import { rng } from '../../noise'
import type { FindGeometryData } from '../caveFinds'
import { centreline, clearLaneDistance, CLEAR_LANE_HALF, toLocal, type CavernPlacement } from '../cavernShape'
import type { CavernRockMesh } from '../cavernVolume'

export interface ExitGrowth extends FindGeometryData {
  /** Original wall vertex, displacement in x and z, remaining light. */
  split: Float32Array
}

const V = (x: number, y: number, z: number) => new Vector3(x, y, z)
const clamp = (t: number) => Math.max(0, Math.min(t, 1))
const joint = (y: number) => -4.94 - 0.44 * y + 0.12 * Math.sin(6 * y)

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
    const depth = 0.54 * clamp(1 - across * across / 0.84) * clamp(Math.min(y + 0.4, 2.6 - y) * 1.6)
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
  // Sample the opening from the two approach directions. The same piece of
  // gypsum looks clearer against sky, warmer and duller against its host rock.
  const approach = [15, 40].map(d => V(side * centreline(c, end - d), 1.6, -d))
  function skyAt(p: Vector3) {
    let open = 0
    for (const eye of approach) {
      if (distance(p.x, p.y, p.z, p.x - eye.x, p.y - eye.y, p.z - eye.z) > 13) open += 0.5
    }
    return open
  }
  return { wall, skyAt, split: new Float32Array(patch) }
}

// The two narrow bevels catch the sky along the long sides of a blade.
const bladeSection = [
  [-0.5, 0], [-0.45, -0.23], [-0.376, -0.39], [-0.342, -0.41], [-0.22, -0.49], [0.25, -0.46],
  [0.372, -0.39], [0.388, -0.36], [0.5, 0], [0.31, 0.43], [-0.25, 0.5], [-0.416, 0.31],
]
const chipSection = [[-0.5, 0], [-0.24, -0.5], [0.32, -0.48], [0.5, 0.05], [0.19, 0.49], [-0.36, 0.34]]
type Corner = { p: Vector3; light: number; milk: number; phase: number }

/** One solid envelope around the fan keeps a wheel out of the forks. */
export function growSelenite(c: CavernPlacement, rock: CavernRockMesh) {
  const end = c.exitPortal, y0 = c.exitY
  if (end === undefined || y0 === undefined) return
  const site = exitWall(c, rock, end, y0)
  if (!site) return
  const side = exitSide(c)
  const random = rng(c.seed ^ 0x1e9ac)
  const positions: number[] = [], indices: number[] = [], normals: number[] = [], colors: number[] = [], attrs: number[] = []
  const standing: [number, number, number][] = []
  const point = (t: number, y: number, z: number) =>
    V(c.x - c.centreX + (end + z) * c.dirX - side * t * c.dirZ, y0 + y, c.z - c.centreZ + (end + z) * c.dirZ + side * t * c.dirX)
  const root = (y: number, z: number) => V(site.wall(y, z), y, z)
  const heel = root(0.67, -5.14), fork = root(0.97, -5.46)
  const spear = root(1.29, -5.83), low = root(0.45, -5.63)
  if ([heel, fork, spear, low].some(p => p.x < 5.9 || p.x > 9)) return
  const normal = new Vector3(), edge = new Vector3()
  function facet(a: Corner, b: Corner, d: Corner, sheen: number) {
    if (side < 0) [b, d] = [d, b]
    normal.subVectors(b.p, a.p).cross(edge.subVectors(d.p, a.p)).normalize()
    const first = positions.length / 3
    for (const v of [a, b, d]) {
      positions.push(v.p.x, v.p.y, v.p.z)
      normals.push(normal.x, normal.y, normal.z)
      const k = v.milk
      colors.push(k, k * 0.985, k * 0.956)
      attrs.push(-v.light, 0, sheen, v.phase)
    }
    indices.push(first, first + 1, first + 2)
  }

  let clear = true
  function blade(root: Vector3, axis: Vector3, length: number, width: number, thick: number,
    spin: number, bevel: number, split = 0) {
    const a = axis.normalize(), u = V(0, 0, 1).cross(a).normalize().applyAxisAngle(a, spin), n = a.clone().cross(u)
    const chip = length < 1, profile = chip ? chipSection : bladeSection
    // Keep a single slant within each crystal. Only part of one face clouds
    // at a cleavage plane and the colour softens into the next span.
    const slant = split ? 0.35 : bevel > 0 ? -0.54 : 0.44
    const veil = 0.34 + random() * 0.28
    const spans = chip ? [0, 1] : [0, 0.07, 0.23, veil - 0.065, veil, veil + 0.024, 0.76, 0.87, 1]
    const cloudySide = random() < 0.5 ? 1 : -1
    let previous: Corner[] | undefined
    for (const q of spans) {
      const radius = width * (1.024 - 0.31 * q ** 1.6)
      const centre = root.clone().addScaledVector(a, q * length)
      const sky = chip || !q ? 0 : site!.skyAt(centre)
      const row = profile.map(([x, y], i) => {
        const tip = split
          ? width * (split * x - 0.5) * (split > 0 ? 1.15 : 0.89) + thick * (0.46 * y - 0.28) - (split < 0 ? 0.09 : 0)
          : width * (bevel * x - 0.5 * Math.abs(bevel)) + thick * (0.72 * y - 0.37)
        const reach = length + Math.max(-0.49 * length, tip)
        const along = q === 0 ? (chip ? -0.31 : -1.14)
          : q * length + (reach - length) * clamp((q - 0.68) / 0.32)
            + x * width * slant * clamp(q * 4) * clamp((0.87 - q) * 5)
        const v = root.clone().addScaledVector(a, along).addScaledVector(u, radius * (x + split * 0.46))
          .addScaledVector(n, y * thick * (1 - 0.39 * q))
        if (clearLaneDistance(c, end! + v.z, side * v.x) < CLEAR_LANE_HALF + 1) clear = false
        const p = point(v.x, v.y, v.z)
        standing.push([p.x, p.y, p.z])
        const rim = (2 * Math.abs(x)) ** 2.35
        const depth = clamp(thick * 2.9 * (1 - 0.22 * q) * (1 - rim))
        const glint = !chip && (i === 2 || i === 7)
        const cloud = !chip && q === veil ? clamp(0.38 + cloudySide * x * 2) * Math.abs(y) * 0.32 : 0
        const milk = (0.61 + 0.28 * rim + 0.1 * depth + cloud + (glint ? 0.18 : 0)) * (0.62 + 0.38 * clamp(q * 3))
        const light = chip ? 0.24 * q : clamp(q * 4) * clamp((v.z + 10) / 5)
          * clamp(0.44 + 0.46 * sky + 0.4 * rim - 0.16 * depth + cloud)
        // Turn the find material's existing fine lines along the growth axis.
        return { p, milk, light, phase: x * width * 274 - p.y * 25 }
      })
      // Across, up, along reverses handedness when taken into world space.
      if (previous) for (let i = 0; i < row.length; i++) {
        const j = (i + 1) % row.length
        const sheen = chip ? 0.38 : i === 2 || i === 6 ? 0.76 : 0.28
        facet(previous[i], row[j], previous[j], sheen)
        facet(previous[i], row[i], row[j], sheen)
      }
      if (q === 1) for (let i = 2; i < row.length; i++) facet(row[0], row[i], row[i - 1], 0.57)
      previous = row
    }
  }

  const axis = V(3.35, 2.72, -1.58).sub(heel)
  blade(heel, axis, Math.min(6, axis.length()), 0.8, 0.34, 0.17, 0.91)
  const lean = V(-0.72, 0.76, 0.39)
  const length = Math.min(5.48, (fork.x - 3.31) / 0.65)
  blade(fork, lean, length, 0.382, 0.195, -0.115, 0, -1)
  blade(fork, lean, length, 0.284, 0.167, -0.23, 0, 1)
  blade(spear, V(-0.47, 0.92, 0.13), 3.16, 0.32, 0.084, 0.48, -1.38)
  blade(low, V(-0.96, 0.14, 0.47), 2.78, 0.44, 0.19, -0.17, -1.16)

  // A dense bed around the common split, tapering to single points
  // on the undisturbed wall. Each root starts inside the actual rock.
  let chips = 0
  for (let i = 0; i < 28; i++) {
    const angle = i * 2.399 + 0.13 * random(), spread = ((i + 0.5) / 28) ** 0.72
    const y = 1.02 + 0.99 * spread * Math.cos(angle), z = joint(y) + 0.8 * spread * Math.sin(angle)
    const foot = root(y, z)
    if (foot.x < 5 || foot.x > 10) continue
    const scale = 1.14 - 0.45 * spread
    blade(foot, V(-1, 0.4 + 1.03 * Math.cos(angle), 1.08 * Math.sin(angle) - 0.62),
      (0.36 + 0.46 * random()) * scale, (0.15 + 0.15 * random()) * scale, 0.12, random() * 2.5 - 1.25, i % 2 ? 0.8 : -0.96)
    chips++
  }
  if (!clear || chips < 15) return
  const growth: ExitGrowth = {
    positions: new Float32Array(positions), indices: new Uint32Array(indices), normals: new Float32Array(normals),
    colors: new Float32Array(colors), attrs: new Float32Array(attrs), triangles: indices.length / 3, split: site.split,
  }
  return { growth, hulls: [hullMesh(standing)] }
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
