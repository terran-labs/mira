import type { TerrainData } from '../generate'
import { smoothstep } from '../noise'
import { floorAt, toLocal, type CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { terrainNormalAt, terrainSurfaceAt } from './realHoles'
import type { SpringSurvey } from './springSection'

// One set of dipping beds crosses the whole opening. A joint runs across
// several beds but only the rock between two partings breaks out of the face.
function recession(r: SpringSurvey, s: number, t: number, height: number) {
  const bed = height - r.along * s - r.across * t - r.slotHeight
  const joint = t - r.jointAt - r.jointLean * height - r.skew * s
  const side = r.jointAt < 0 ? 1 : -1
  const span = 2.1 + 0.26 * (side < 0 ? r.slotLeft : r.slotRight)
  const across = joint * side
  const split = smoothstep(1.2, 0.05, Math.abs(joint))
  const crack = smoothstep(0.95, 0.12, Math.abs(across - span))
  const block = smoothstep(-0.4, 0.6, across) * smoothstep(span + 0.5, span - 0.45, across)
  const lower = smoothstep(0.45, 1.65, bed)
  const upper = smoothstep(3.4, 4.55, bed)
  return (0.32 * lower + 0.23 * upper) * (1 - 0.58 * r.jointing)
    + (split + crack * 0.68) * (0.22 + r.jointing * 0.32)
    + block * lower * (1 - upper) * 0.7
}

/** Work on the relaxed rock net before the near and distant surfaces split.
 * Cutting the voxels before relaxation also shifts their neighbours on the
 * stream bed. Here the drive lane, ground skin and triangle list stay put. */
export function shapeSpringWall(data: TerrainData, c: CavernPlacement, volume: CavernVolume) {
  const { rock, collider } = volume
  const { positions: p, normals: n, skin, indices } = rock
  const local = { s: 0, t: 0 }
  const normal = [0, 0, 0]
  const weight = new Float32Array(skin.length)
  const edge = new Uint8Array(skin.length)
  const sums = new Float32Array(n.length)
  // Each interior edge occurs once in either direction. The two opposite
  // neighbours cancel at a closed fan. Pin open fans even on steep banks
  // where a metre down the slope can span several metres vertically.
  const boundary = new Int32Array(skin.length)
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    boundary[a] += b - d
    boundary[b] += d - a
    boundary[d] += a - b
  }
  for (let i = 0; i < skin.length; i++) {
    const k = 3 * i
    const x = p[k] + c.centreX, y = p[k + 1], z = p[k + 2] + c.centreZ
    const { s } = toLocal(c, x, z, local)
    const height = y - floorAt(c, s)
    if (height <= 3.5) { edge[i] = 1; continue }
    const cover = terrainSurfaceAt(data, x, z) - y
    if (boundary[i] || cover <= 1) edge[i] = 1
    if (s < -c.apron || s > c.portal + 4) continue
    const open = smoothstep(c.portal + 4, c.portal + 1, s) * smoothstep(-0.53, -0.09, n[k + 1])
    if (!open) continue
    // Keep the existing underlap behind the cut ground. The outer metre
    // takes the normal of the actual terrain triangle above this point.
    const lap = smoothstep(2, 1, cover) * open
    if (lap > 0) {
      terrainNormalAt(data, x, z, normal)
      const nx = n[k] * (1 - lap) + normal[0] * lap
      const ny = n[k + 1] * (1 - lap) + normal[1] * lap
      const nz = n[k + 2] * (1 - lap) + normal[2] * lap
      const length = Math.hypot(nx, ny, nz) || 1
      n[k] = nx / length
      n[k + 1] = ny / length
      n[k + 2] = nz / length
    }
    // The existing terrain inset shades the face until it turns under.
    skin[i] = Math.max(skin[i], open)
    weight[i] = smoothstep(c.portal - 6, c.portal - 1, s) * smoothstep(4.5, 6, height)
      * smoothstep(1.5, 3.5, cover) * open
  }

  // Hold both endpoints of every edge touching the stream bed or the
  // terrain overlap. A shallow triangle can span the entire fade.
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    if (edge[a] || edge[b] || edge[d]) weight[a] = weight[b] = weight[d] = 0
  }
  for (let i = 0; i < weight.length; i++) {
    if (!weight[i]) continue
    const k = i * 3
    const x = p[k] + c.centreX, y = p[k + 1], z = p[k + 2] + c.centreZ
    const { s, t } = toLocal(c, x, z, local)
    const offset = weight[i] * recession(c.springSurvey!, s, t, y - floorAt(c, s))
    const dx = c.dirX * offset, dz = c.dirZ * offset
    if (terrainSurfaceAt(data, x + dx, z + dz) < y + 0.02) { weight[i] = 0; continue }
    p[k] += dx
    p[k + 2] += dz
    collider.vertices[k] = p[k]
    collider.vertices[k + 2] = p[k + 2]
  }

  // Share the weathered normals across the joint. Only the newly recessed
  // face needs a new normal. The terrain and the vault keep theirs.
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    if (!(weight[a] || weight[b] || weight[d])) continue
    const bx = p[b * 3] - p[a * 3], by = p[b * 3 + 1] - p[a * 3 + 1], bz = p[b * 3 + 2] - p[a * 3 + 2]
    const dx = p[d * 3] - p[a * 3], dy = p[d * 3 + 1] - p[a * 3 + 1], dz = p[d * 3 + 2] - p[a * 3 + 2]
    for (let j = i; j < i + 3; j++) {
      const k = indices[j] * 3
      sums[k] += by * dz - bz * dy
      sums[k + 1] += bz * dx - bx * dz
      sums[k + 2] += bx * dy - by * dx
    }
  }
  for (let i = 0; i < weight.length; i++) {
    if (!weight[i]) continue
    const k = i * 3, len = Math.hypot(sums[k], sums[k + 1], sums[k + 2])
    if (len < 1e-6) continue
    const mix = weight[i]
    for (let j = k; j < k + 3; j++) n[j] += mix * (sums[j] / len - n[j])
    const inv = 1 / (Math.hypot(n[k], n[k + 1], n[k + 2]) || 1)
    for (let j = k; j < k + 3; j++) n[j] *= inv
  }
}
