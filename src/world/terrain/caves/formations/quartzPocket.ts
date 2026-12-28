import { ShapeUtils, Vector2, Vector3 } from 'three/webgpu'
import type { TerrainData } from '../../generate'
import { LOOK_ALPINE } from '../../settings'
import { centreline, chamberCentreS, floorAt, toWorld, type CavernPlacement } from '../cavernShape'
import type { CavernVolume } from '../cavernVolume'
import { planCaveFinds, reachesLane } from '../findGeometry'
import { quartzBody } from './quartzBody'

// Start on a bed, break across it and taper away along a higher bed.
// The lower bank runs left to right. The upper one returns without
// duplicating the two endpoints.
function fracture(fine: boolean) {
  const lower: Vector2[] = [], upper: Vector2[] = []
  const steps = fine ? 44 : 22
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, x = -1.39 + 3.68 * t
    const bed = -0.4 + 0.15 * t + Math.min(0.93, Math.max(0, (t - 0.41) * 2.9))
    const y = bed + 0.045 * Math.sin(27 * t) + 0.032 * Math.sin(71 * t)
    const half = Math.sin(Math.PI * t) ** 0.75 * (0.39 + 0.07 * Math.sin(23 * t) + 0.035 * Math.cos(82 * t))
    lower.push(new Vector2(x, y - half))
    if (i && i < steps) upper.push(new Vector2(x, y + half))
  }
  // Lay the existing template across the wall at a slant. Stretch the
  // spacing along the crack, leaving the crystal cross sections alone.
  return lower.concat(upper.reverse()).map(p => {
    const x = (p.x - 0.45) * 1.28
    return new Vector2(x, p.y - 0.16 + 0.27 * x)
  })
}

/** One Alpine study. The wheel and portal surface stays continuous. */
export function openQuartz(data: TerrainData, c: CavernPlacement, volume: CavernVolume, fine: boolean) {
  if (c.seed !== -15848225 || data.settings.look !== LOOK_ALPINE || !c.hasCrystals || c.kind !== 'through-tunnel' ||
      !c.realHole || c.bend < 10 || c.volcanicGlow || c.magmaPool || c.yetiSanctuary) return
  const site = planCaveFinds(data, c, volume).find(f => f.family === 'slab')
  if (!site) return
  // A study on the far shoulder of the same chamber, facing the way in.
  // Stay between the side passages and the exit. Only use a single
  // uninterrupted patch of rock, at the same place on both profiles.
  for (const angle of [-41, -38, -44, -47, -50, -53, -56, 43, 48, 53]) {
    const trial = { ...volume }
    const other = fit(c, trial, !fine, site.seed, angle)
    if (!other) continue
    const body = fit(c, volume, fine, site.seed, angle)
    if (body) return body
  }
}

function fit(c: CavernPlacement, volume: CavernVolume, fine: boolean, seed: number, degrees: number) {
  const cs = chamberCentreS(c), angle = degrees * Math.PI / 180
  const u = Math.cos(angle), v = Math.sin(angle)
  const s = cs + 0.94 * c.chamberLong * u
  const t = centreline(c, cs) + 0.94 * c.chamberWide * v
  const at = toWorld(c, s, t, { x: 0, z: 0 })
  const origin = new Vector3(at.x - c.centreX, floorAt(c, s) + 5.65, at.z - c.centreZ)
  const front = new Vector3(-u * c.dirX + v * c.dirZ, 0, -u * c.dirZ - v * c.dirX)
  const scale = 3
  const right = new Vector3(front.z, 0, -front.x)
  const world = (p: Vector3) => origin.clone().addScaledVector(right, scale * p.x).addScaledVector(front, scale * p.z).setY(origin.y + scale * p.y)
  const rock = volume.rock, { positions, indices } = rock
  const local = new Map<number, Vector3>()
  function point(i: number) {
    const known = local.get(i)
    if (known) return known
    const p = new Vector3().fromArray(positions, i * 3).sub(origin).divideScalar(scale)
    const q = new Vector3(p.dot(right), p.y, p.dot(front))
    local.set(i, q)
    return q
  }

  // Peel one disk from the actual surface net. Cancel internal edges to
  // recover its ordered rim. Reject a fold or second boundary altogether.
  const edges = new Map<number, Set<number>>()
  function edge(i: number, j: number) {
    if (edges.get(j)?.delete(i)) return
    if (!edges.has(i)) edges.set(i, new Set())
    edges.get(i)!.add(j)
  }
  const removed: number[] = []
  for (let k = 0; k < indices.length; k += 3) {
    const i = indices[k], j = indices[k + 1], l = indices[k + 2], a = i * 3
    if (Math.abs(positions[a] - origin.x) > 14 || Math.abs(positions[a + 1] - origin.y) > 8 ||
        Math.abs(positions[a + 2] - origin.z) > 14) continue
    const p = point(i), q = point(j), r = point(l)
    const x = (p.x + q.x + r.x) / 3, y = (p.y + q.y + r.y) / 3
    if ((x / 3.02) ** 2 + ((y - 0.55 * x) / 0.98) ** 2 > 1 || Math.abs(p.z + q.z + r.z) > 4.8) continue
    if ((q.x - p.x) * (r.y - p.y) <= (r.x - p.x) * (q.y - p.y)) continue
    removed.push(k)
    edge(i, j); edge(j, l); edge(l, i)
  }
  const next = new Map<number, number>()
  for (const [i, set] of edges) {
    if (set.size > 1) return
    for (const j of set) next.set(i, j)
  }
  const border: number[] = []
  let cursor = next.keys().next().value
  while (cursor !== undefined && next.has(cursor)) {
    border.push(cursor)
    const previous = cursor
    cursor = next.get(previous)
    next.delete(previous)
  }
  if (next.size || border.length < 3 || cursor !== border[0]) return
  const outline = border.map(i => new Vector2(point(i).x, point(i).y))
  const lips = fracture(fine)
  const faces = ShapeUtils.triangulateShape(outline, [lips])
  if (faces.length !== border.length + lips.length) return

  // Sample the old triangles at the new lip. Carry the surrounding rock's
  // material inputs right up to that crease, including its baked illumination.
  const count = rock.skin.length
  const extend = (a: Float32Array, n = 1) => {
    const b = new Float32Array(a.length + 2 * n * lips.length)
    b.set(a)
    return b
  }
  const cut = {
    ...rock,
    positions: extend(positions, 3), normals: extend(rock.normals, 3),
    volcanic: extend(rock.volcanic), skin: extend(rock.skin), occlusion: extend(rock.occlusion),
    ao: extend(rock.ao), fill: extend(rock.fill), mouth: extend(rock.mouth), glow: extend(rock.glow),
    indices: new Uint32Array(indices.length + 3 * (faces.length + 2 * lips.length - removed.length)),
  }
  function sample(t: Vector2) {
    for (const k of removed) {
      const i = indices[k], j = indices[k + 1], l = indices[k + 2]
      const p = point(i), q = point(j), r = point(l)
      const area = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)
      const b = ((t.x - p.x) * (r.y - p.y) - (r.x - p.x) * (t.y - p.y)) / area
      const d = ((q.x - p.x) * (t.y - p.y) - (t.x - p.x) * (q.y - p.y)) / area
      const a = 1 - b - d
      if (Math.min(a, b, d) < -1e-6) continue
      return { i, j, l, a, b, d, z: a * p.z + b * q.z + d * r.z }
    }
  }
  const rims: Vector3[] = []
  for (const t of lips) {
    const vertex = count + rims.length
    const hit = sample(t)
    if (!hit) return
    const { i, j, l, a, b, d } = hit
    const lip = new Vector3(t.x, t.y, hit.z)
    if (Math.abs(lip.z) > 1.48) return
    if (c.mineralPool && 'springWet' in rock && rock.springWet) {
      const p = world(lip)
      if (Math.hypot(p.x + c.centreX - c.mineralPool.fallX, p.z + c.centreZ - c.mineralPool.fallZ) < c.mineralPool.radius + 3) return
    }
    rims.push(lip)
    world(lip).toArray(cut.positions, vertex * 3)
    const normal = new Vector3()
    for (const [v, w] of [[i, a], [j, b], [l, d]]) {
      normal.addScaledVector(new Vector3().fromArray(rock.normals, v * 3), w)
      for (const field of ['volcanic', 'skin', 'occlusion', 'ao', 'fill', 'mouth', 'glow'] as const) {
        cut[field][vertex] += w * rock[field][v]
      }
    }
    normal.normalize().toArray(cut.normals, vertex * 3)
  }
  let end = 0, from = 0
  for (const k of removed) {
    cut.indices.set(indices.subarray(from, k), end)
    end += k - from
    from = k + 3
  }
  cut.indices.set(indices.subarray(from), end)
  end += indices.length - from
  for (const face of faces) for (const i of face) cut.indices[end++] = i < border.length ? border[i] : count + i - border.length

  // Turn the wall itself into the fracture and carry its lighting to the crust.
  const n = lips.length
  const inner = rims.map((p, i) => {
    const other = rims[(n - i) % n]
    const q = p.clone().lerp(other, 0.08 + 0.06 * Math.sin(i * 11))
    q.z = p.z - 0.14 - 0.055 * Math.sin(5 * i)
    return q
  })
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, a = count + i, b = count + j
    cut.indices.set([a, b, b + n, a, b + n, a + n], end)
    end += 6
    world(inner[i]).toArray(cut.positions, 3 * (a + n))
    const tangent = world(rims[j]).sub(world(rims[(i + n - 1) % n]))
    tangent.cross(world(inner[i]).sub(world(rims[i]))).normalize().toArray(cut.normals, 3 * (a + n))
    for (const field of ['volcanic', 'skin', 'occlusion', 'ao', 'fill', 'mouth', 'glow'] as const) {
      cut[field][a + n] = cut[field][a]
    }
  }
  const body = quartzBody(seed, fine, inner, (x, y) => sample(new Vector2(x, y))?.z ?? NaN)
  if (!body.positions.every(Number.isFinite)) return
  for (let i = 0; i < body.positions.length; i += 3) {
    world(new Vector3().fromArray(body.positions, i)).toArray(body.positions, i)
    const n = new Vector3().fromArray(body.normals, i)
    right.clone().multiplyScalar(n.x).addScaledVector(front, n.z).setY(n.y).toArray(body.normals, i)
  }
  if (reachesLane(c, body)) return
  volume.rock = cut
  return body
}
