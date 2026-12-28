import { ShapeUtils, Vector2, Vector3 } from 'three/webgpu'
import type { TerrainData } from '../../generate'
import { LOOK_ALPINE } from '../../settings'
import { centreline, floorAt, toLocal, type CavernPlacement } from '../cavernShape'
import type { CavernVolume } from '../cavernVolume'
import { buildFindGeometry, planCaveFinds } from '../findGeometry'
import { quartzBody } from './quartzBody'

// A fracture and the larger break on the other side of the same rib.
// The waist is thin where the joint opens, with more rock at both ends.
function windows(fine: boolean) {
  const rings = [
    [[-0.70,-1.04],[-0.39,-0.84],[-0.34,-0.5],[-0.2,-0.23],[-0.13,0.15],[-0.22,0.32],[-0.07,0.68],[-0.19,0.59],[-0.48,0.19],[-0.51,-0.11],[-0.68,-0.42],[-0.61,-0.66]],
    [[0.04,0.02],[0.19,-0.24],[0.55,-0.43],[1.13,-0.47],[1.56,-0.16],[1.85,0.16],[1.89,0.63],[1.7,0.94],[1.34,1.09],[0.94,1.02],[0.61,0.83],[0.39,0.66],[0.26,0.35]],
  ]
  const paths = rings.map((ring, side) => {
    const path: Vector2[] = []
    for (let i = 0; i < ring.length; i++) {
      const [x, y] = ring[i], [u, v] = ring[(i + 1) % ring.length]
      path.push(new Vector2(x, y))
      if (fine) path.push(new Vector2((x + u) / 2 + 0.024 * Math.cos(i * 5 + side), (y + v) / 2 + 0.017 * Math.sin(i * 4)))
    }
    return path
  })
  const scale = Math.abs(ShapeUtils.area(paths[1]) / (4 * ShapeUtils.area(paths[0])))
  for (const p of paths[0]) p.x = -0.45 + (p.x + 0.45) * scale
  return paths
}

/** Full worker volume only. Leave the uncut collision surface across both openings. */
export function openQuartz(data: TerrainData, c: CavernPlacement, volume: CavernVolume, fine: boolean) {
  if (data.settings.look !== LOOK_ALPINE || !c.hasCrystals || c.kind !== 'through-tunnel' ||
      !c.realHole || c.bend < 10 || c.volcanicGlow || c.magmaPool || c.yetiSanctuary) return
  const finds = planCaveFinds(data, c, volume)
  const site = finds.find(f => {
    if (f.family !== 'slab' || Math.abs(f.ny) > 0.24) return false
    const { s, t } = toLocal(c, f.x + c.centreX, f.z + c.centreZ, { s: 0, t: 0 })
    const offset = t - centreline(c, s)
    return s > 15 && s < c.length / 2 && offset > 5 && offset < 8 && f.nz * c.dirX - f.nx * c.dirZ < -0.86
  })
  if (!site) return
  const { s } = toLocal(c, site.x + c.centreX, site.z + c.centreZ, { s: 0, t: 0 })
  const origin = new Vector3(site.x, floorAt(c, s) + 2.42, site.z)
  const front = new Vector3(site.nx, 0, site.nz).normalize()
  const right = new Vector3(front.z, 0, -front.x)
  const world = (p: Vector3) => origin.clone().addScaledVector(right, p.x).addScaledVector(front, p.z).setY(origin.y + p.y)
  const rock = volume.rock, { positions, indices } = rock
  const local = new Map<number, Vector3>()
  function point(i: number) {
    const known = local.get(i)
    if (known) return known
    const p = new Vector3().fromArray(positions, i * 3).sub(origin)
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
    if (Math.abs(positions[a] - origin.x) > 6 || Math.abs(positions[a + 1] - origin.y) > 5 ||
        Math.abs(positions[a + 2] - origin.z) > 6) continue
    const p = point(i), q = point(j), r = point(l)
    const x = (p.x + q.x + r.x) / 3 - 0.46, y = (p.y + q.y + r.y) / 3
    if ((x / 2.72) ** 2 + ((y - 0.26 * x) / 1.84) ** 2 > 1 || Math.abs(p.z + q.z + r.z) > 5) continue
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
  const openings = windows(fine)
  const faces = ShapeUtils.triangulateShape(outline, openings)
  const lips = openings.flat()
  if (faces.length !== border.length + lips.length + 2) return

  // Sample the old triangles at the new lip. Carry the surrounding rock's
  // material inputs right up to that crease, including its baked illumination.
  const count = rock.skin.length
  const extend = (a: Float32Array, n = 1) => {
    const b = new Float32Array(a.length + n * lips.length)
    b.set(a)
    return b
  }
  const cut = {
    positions: extend(positions, 3), normals: extend(rock.normals, 3),
    volcanic: extend(rock.volcanic), skin: extend(rock.skin), occlusion: extend(rock.occlusion),
    ao: extend(rock.ao), fill: extend(rock.fill), mouth: extend(rock.mouth), glow: extend(rock.glow),
    indices: new Uint32Array(indices.length + 3 * (faces.length - removed.length)),
  }
  const rims: Vector3[] = []
  for (const t of lips) {
    const vertex = count + rims.length
    for (const k of removed) {
      const i = indices[k], j = indices[k + 1], l = indices[k + 2]
      const p = point(i), q = point(j), r = point(l)
      const area = (q.x - p.x) * (r.y - p.y) - (r.x - p.x) * (q.y - p.y)
      const b = ((t.x - p.x) * (r.y - p.y) - (r.x - p.x) * (t.y - p.y)) / area
      const d = ((q.x - p.x) * (t.y - p.y) - (t.x - p.x) * (q.y - p.y)) / area
      const a = 1 - b - d
      if (Math.min(a, b, d) < -1e-6) continue
      const lip = new Vector3(t.x, t.y, a * p.z + b * q.z + d * r.z - 0.034)
      if (lip.z < -0.86 || lip.z > 0.8) return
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
      break
    }
    if (rims.length + count === vertex) return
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

  const split = openings[0].length
  const body = quartzBody(site.seed, fine, [rims.slice(0, split), rims.slice(split)])
  for (let i = 0; i < body.positions.length; i += 3) {
    world(new Vector3().fromArray(body.positions, i)).toArray(body.positions, i)
    const n = new Vector3().fromArray(body.normals, i)
    right.clone().multiplyScalar(n.x).addScaledVector(front, n.z).setY(n.y).toArray(body.normals, i)
  }
  const others = finds.filter(f => f !== site)
  const geometry = buildFindGeometry(others, fine ? 0 : 1, body)
  volume.rock = cut
  return geometry
}
