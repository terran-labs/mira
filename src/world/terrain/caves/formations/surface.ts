import type { CavernRockMesh } from '../cavernVolume'

/** Project onto the actual drawn triangles, including creases. Bucket each
 * triangle by its horizontal bounds so a ray only visits the local patch. */
export function rockSampler(rock: CavernRockMesh) {
  const { positions: p, indices, normals: n, skin } = rock
  const bins = new Int32Array(128 * 128)
  const key = (x: number, z: number) => (x & 127) + ((z & 127) << 7)
  // Near surface nets span at most two cells per axis (up to 1.6 m each).
  const links = new Int32Array(indices.length / 3 * 8)
  let cursor = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const x0 = Math.floor(Math.min(p[a], p[b], p[c]) / 4)
    const x1 = Math.floor(Math.max(p[a], p[b], p[c]) / 4)
    const z0 = Math.floor(Math.min(p[a + 2], p[b + 2], p[c + 2]) / 4)
    const z1 = Math.floor(Math.max(p[a + 2], p[b + 2], p[c + 2]) / 4)
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
      const bin = key(x, z)
      links[cursor++] = bins[bin]
      links[cursor++] = i
      bins[bin] = cursor
    }
  }

  const backs: number[] = []
  // Closest intersection of the requested facing within this growth's height
  // window. Reject steep folds that turn back on themselves or reach daylight.
  return (x: number, z: number, y: number, up: boolean, window: number) => {
    // Test the exact horizontal coordinates the mesh's Float32 buffer stores.
    x = Math.fround(x)
    z = Math.fround(z)
    const col = Math.floor(x / 4), row = Math.floor(z / 4)
    backs.length = 0
    let best = window, a = -1, b = 0, c = 0, u = 0, v = 0, height = 0
    for (let k = bins[key(col, row)]; k; k = links[k - 2]) {
      const i = links[k - 1]
      const ia = indices[i] * 3
      const dx = x - p[ia], dz = z - p[ia + 2]
      const ib = indices[i + 1] * 3, ic = indices[i + 2] * 3
      const bx = p[ib] - p[ia], bz = p[ib + 2] - p[ia + 2]
      const cx = p[ic] - p[ia], cz = p[ic + 2] - p[ia + 2]
      const det = bx * cz - bz * cx
      if (Math.abs(det) <= 1e-7) continue
      const s = (dx * cz - dz * cx) / det
      if (s < -1e-6 || s > 1.000001) continue
      const t = (dz * bx - dx * bz) / det
      if (t < -1e-6 || s + t > 1.000001) continue
      const hit = p[ia + 1] * (1 - s - t) + p[ib + 1] * s + p[ic + 1] * t
      if (up ? det > 0 : det < 0) {
        backs.push(hit)
        continue
      }
      if (Math.abs(hit - y) >= best) continue
      best = Math.abs(hit - y)
      a = ia / 3; b = ib / 3; c = ic / 3; u = s; v = t; height = hit
    }
    if (a < 0) return null
    // A folded lip can be thinner than the usual overlap. Keep the rim
    // inside the first third of the solid interval or retreat up the ledge.
    let embed = 0.055
    for (const back of backs) {
      const thickness = up ? height - back : back - height
      if (thickness >= 0) embed = Math.min(embed, thickness / 3)
    }
    if (embed < 0.002) return null
    const w = 1 - u - v
    const read = (f: Float32Array) => f[a] * w + f[b] * u + f[c] * v
    const norm = (i: number) => n[a * 3 + i] * w + n[b * 3 + i] * u + n[c * 3 + i] * v
    if (read(skin) > 0.04 || (up ? norm(1) < 0.1 : norm(1) > -0.1)) return null
    return {
      y: height, embed, nx: norm(0), ny: norm(1), nz: norm(2),
      light: read(rock.occlusion), fill: read(rock.fill), mouth: read(rock.mouth),
      glow: read(rock.glow), volcanic: read(rock.volcanic), skin: read(skin),
    }
  }
}
export type RockSampler = ReturnType<typeof rockSampler>
export type RockHit = NonNullable<ReturnType<RockSampler>>
