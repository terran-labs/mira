/**
 * A spring cave's rock hood grown out of its slope (issue #288, Layer 1 on Layer 2).
 *
 * The hood that shipped is a shell set against the mountain, and it shows: a hard line runs
 * round it where shell meets slope. Here the hood and the hill are one solid. The rock field
 * is the hill's own surface joined to a shell of rock round the spring's vault with a rounded
 * union, then the vault cut out, and the field is meshed (surfaceNets.ts). The hood's skin
 * therefore leaves the slope tangent to it, at no line anywhere, and by the time it has
 * become the slope its colour and normal are the ground's (rockMaterial.ts). The part of the
 * mesh that is nothing but hill is not drawn: the terrain is already there.
 *
 * Pure: no three.js, no Rapier. The same triangles feed the drawn mesh and the collider.
 */
import type { TerrainData } from '../generate'
import { smoothstep } from '../noise'
import type { HeightSampler } from '../sampler'
import type { SpringCavePlacement } from '../springCaveLayout'
import { sampleGrid } from '../surface'
import { fbm3, noise3, smoothMax, smoothMin } from './field'
import { fieldGradient, surfaceNets } from './surfaceNets'

export interface HoodMesh {
  /** Metres from (cave.x, 0, cave.z). */
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  skin: Float32Array
  light: Float32Array
  glow: Float32Array
  indices: Uint32Array
  /** The most any vertex that has become the hill stands above the ground under it, metres: negative, it is under it. */
  joinGap: number
  ms: number
}

/** Rounding width of the join between hood and hill, metres. */
const JOIN = 3
/** Where the hood has become the hill it is put this far under the ground, so the two cross once. */
const JOIN_SINK = 0.12
const VOXEL = 0.75

interface HoodSample { value: number; skin: number; vault: number }

/**
 * The hood's rock field in the cave's frame: `lx` across the stream, `lz` downstream from the
 * spring, `y` above the cave's floor. `hill` is the ground's height above the floor there.
 */
function hoodField(c: SpringCavePlacement, lx: number, lz: number, y: number, hill: number, edge: number, out: HoodSample): HoodSample {
  const ground = hill - y
  // The vault: an arch over the stream, closed with a round end inside the hill, open downstream.
  const rear = -c.depthBack * 0.45
  const behind = lz < rear ? rear - lz : 0
  const across2 = lx * lx + behind * behind
  const half = c.halfWidth * (0.9 + 0.12 * smoothstep(0, c.depthFront, lz))
  let vault: number
  if (y >= 0) {
    const ey = y / c.archHeight
    vault = (Math.sqrt(across2 / (half * half) + ey * ey) - 1) * Math.min(half, c.archHeight)
  } else {
    // Below the floor the walls run straight down, however far the ground is under them: a
    // hood on a steep bank stands on its own buttresses and has no underside to show.
    vault = Math.sqrt(across2) - half
  }
  // The shell of rock round it: walls thinner than the roof, ending in a rounded brow.
  const up = y <= 0 ? 0 : y >= c.archHeight ? 1 : y / c.archHeight
  const thick = c.wallThick * 0.55 + (c.roofThick - c.wallThick * 0.55) * up
  let shell = thick - vault
  shell = smoothMin(shell, c.depthFront + 0.6 - lz, 1.2)
  const back = lz + c.depthBack + 3.5
  if (back < shell) shell = back
  // Sunk well under the ground before the meshed box ends, so the hood never ends at a cut.
  shell -= 6 * (1 - smoothstep(0, 4, edge))
  let relief = 0
  if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
    relief = 0.55 * fbm3(lx * 0.16 + 5, y * 0.2, lz * 0.16 - 3, c.seed, 3) + 0.14 * noise3(lx * 0.6, y * 0.6, lz * 0.6, c.seed + 71)
  }
  const body = smoothMax(ground, shell + relief, JOIN)
  out.vault = vault
  out.value = smoothMin(body, vault + 0.7 * relief, 0.9)
  // Hill, and nothing but hill, where the join has brought the rock back down onto the ground
  // (measured by how far it still stands off it) and the vault is a metre away.
  out.skin = (1 - smoothstep(0.03, 0.5, body - ground)) * smoothstep(0.3, 1.2, vault + 0.7 * relief - ground)
  return out
}

export function buildSpringHood(data: TerrainData, sampler: HeightSampler, c: SpringCavePlacement): HoodMesh {
  const start = performance.now()
  const x0 = -(c.halfWidth + c.wallThick + 7), x1 = -x0
  const z0 = -(c.depthBack + 9), z1 = c.depthFront + 6
  // Deep enough to take the walls down to the ground where the bank falls away in front.
  let low = 0
  for (const [lx, lz] of [[-c.halfWidth - 2, c.depthFront], [c.halfWidth + 2, c.depthFront], [0, c.depthFront + 3]]) {
    low = Math.min(low, sampler.heightAt(c.x + lx * c.dirZ + lz * c.dirX, c.z - lx * c.dirX + lz * c.dirZ) - c.y)
  }
  const y0 = Math.max(-16, Math.min(-4, low - 2)), y1 = c.archHeight + c.roofThick + 7
  const nx = Math.ceil((x1 - x0) / VOXEL) + 1, ny = Math.ceil((y1 - y0) / VOXEL) + 1, nz = Math.ceil((z1 - z0) / VOXEL) + 1
  const worldX = (lx: number, lz: number) => c.x + lx * c.dirZ + lz * c.dirX
  const worldZ = (lx: number, lz: number) => c.z - lx * c.dirX + lz * c.dirZ

  const field = new Float32Array(nx * ny * nz)
  const sample: HoodSample = { value: 0, skin: 0, vault: 0 }
  const invArchH = 1 / c.archHeight
  const wallBase = c.wallThick * 0.55
  const thickSpan = c.roofThick - wallBase
  const rear = -c.depthBack * 0.45
  const sliceStride = ny * nx
  for (let k = 0; k < nz; k++) {
    const lz = z0 + k * VOXEL
    const behind = lz < rear ? rear - lz : 0
    const behind2 = behind * behind
    const half = c.halfWidth * (0.9 + 0.12 * smoothstep(0, c.depthFront, lz))
    const invHalf2 = 1 / (half * half)
    const archScale = Math.min(half, c.archHeight)
    const frontCap = c.depthFront + 0.6 - lz
    const back = lz + c.depthBack + 3.5
    const edgeZ = lz - z0
    const lz16 = lz * 0.16 - 3, lz60 = lz * 0.6
    const kBase = k * sliceStride
    for (let i = 0; i < nx; i++) {
      const lx = x0 + i * VOXEL
      const hill = sampler.heightAt(worldX(lx, lz), worldZ(lx, lz)) - c.y
      const edgeX = lx - x0 < x1 - lx ? lx - x0 : x1 - lx
      const edge = edgeX < edgeZ ? edgeX : edgeZ
      const edgeSink = 6 * (1 - smoothstep(0, 4, edge))
      const across2 = lx * lx + behind2
      const acrossNorm2 = across2 * invHalf2
      const vaultBelow = Math.sqrt(across2) - half
      const lx16 = lx * 0.16 + 5, lx60 = lx * 0.6
      let fi = kBase + i
      for (let j = 0; j < ny; j++, fi += nx) {
        const y = y0 + j * VOXEL
        const ground = hill - y
        let vault: number
        if (y >= 0) {
          const ey = y * invArchH
          vault = (Math.sqrt(acrossNorm2 + ey * ey) - 1) * archScale
        } else {
          vault = vaultBelow
        }
        const up = y <= 0 ? 0 : y >= c.archHeight ? 1 : y * invArchH
        const thick = wallBase + thickSpan * up
        let shell = smoothMin(thick - vault, frontCap, 1.2)
        if (back < shell) shell = back
        shell -= edgeSink
        let relief = 0
        if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
          relief = 0.55 * fbm3(lx16, y * 0.2, lz16, c.seed, 3) + 0.14 * noise3(lx60, y * 0.6, lz60, c.seed + 71)
        }
        const body = smoothMax(ground, shell + relief, JOIN)
        field[fi] = smoothMin(body, vault + 0.7 * relief, 0.9)
      }
    }
  }
  const net = surfaceNets(field, nx, ny, nz)

  const count = net.positions.length / 3
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3)
  const vol = new Float32Array(count), skin = new Float32Array(count), light = new Float32Array(count), glow = new Float32Array(count)
  const grad = { x: 0, y: 0, z: 0 }
  const cellSize = data.cell
  const inv2Cell = 0.5 / cellSize
  let joinGap = -Infinity
  for (let v = 0; v < count; v++) {
    const v3 = v * 3
    const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
    const lx = x0 + gx * VOXEL, lz = z0 + gz * VOXEL
    let y = y0 + gy * VOXEL
    const wx = worldX(lx, lz), wz = worldZ(lx, lz)
    const ground = sampler.heightAt(wx, wz)
    const s = hoodField(c, lx, lz, y, ground - c.y, Math.min(lx - x0, x1 - lx, lz - z0), sample)
    fieldGradient(field, nx, ny, nz, gx, gy, gz, grad)
    // Out of the rock, turned from the cave's frame (x across, z downstream) into the world's.
    let nX = -(grad.x * c.dirZ + grad.z * c.dirX), nY = -grad.y, nZ = -(-grad.x * c.dirX + grad.z * c.dirZ)
    if (s.skin > 0) {
      // The terrain's own vertex normal here: central differences, as terrain/mesh.ts takes them.
      const dx = (sampler.heightAt(wx + cellSize, wz) - sampler.heightAt(wx - cellSize, wz)) * inv2Cell
      const dz = (sampler.heightAt(wx, wz + cellSize) - sampler.heightAt(wx, wz - cellSize)) * inv2Cell
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
      nX += (-dx * inv - nX) * s.skin; nY += (inv - nY) * s.skin; nZ += (-dz * inv - nZ) * s.skin
      const invL = 1 / (Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1)
      nX *= invL; nY *= invL; nZ *= invL
    }
    // The join: snapped onto the heightfield's own surface as the rock becomes the hill, then
    // put just under it, so the hood's edge is in the ground on any slope, a cliff face too.
    const snap = smoothstep(0.85, 1, s.skin)
    y += (ground - c.y - y) * snap - JOIN_SINK * snap
    if (s.skin > 0.999) joinGap = Math.max(joinGap, y + c.y - ground)
    pos[v3] = wx - c.x; pos[v3 + 1] = y + c.y; pos[v3 + 2] = wz - c.z
    nor[v3] = nX; nor[v3 + 1] = nY; nor[v3 + 2] = nZ
    vol[v] = sampleGrid(data, data.volcanic, wx, wz)
    skin[v] = s.skin
    // Inside the vault: darker with depth, and lit from below by a lava spring.
    const inner = smoothstep(1.2, 0.2, s.vault) * (1 - s.skin)
    const depth = smoothstep(c.depthFront + 1, -c.depthBack * 0.3, lz)
    light[v] = 1 - inner * (0.3 + 0.45 * depth)
    glow[v] = c.hot ? inner * (0.95 - 0.5 * Math.min(1, Math.max(0, y / c.archHeight))) * (0.45 + 0.55 * depth) : 0
  }

  // Keep what is hood; the triangles that are only hill are the terrain's to draw.
  const remap = new Int32Array(count).fill(-1)
  const order: number[] = [], kept: number[] = []
  const indices = net.indices
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], d = indices[i + 2]
    if (skin[a] > 0.999 && skin[b] > 0.999 && skin[d] > 0.999) continue
    if (remap[a] < 0) { remap[a] = order.length; order.push(a) }
    kept.push(remap[a])
    if (remap[b] < 0) { remap[b] = order.length; order.push(b) }
    kept.push(remap[b])
    if (remap[d] < 0) { remap[d] = order.length; order.push(d) }
    kept.push(remap[d])
  }
  const take = (src: Float32Array, size: number) => {
    const out = new Float32Array(order.length * size)
    if (size === 1) {
      for (let i = 0; i < order.length; i++) out[i] = src[order[i]]
    } else {
      for (let i = 0; i < order.length; i++) {
        const dst = i * size, srcOff = order[i] * size
        for (let k = 0; k < size; k++) out[dst + k] = src[srcOff + k]
      }
    }
    return out
  }
  const mesh: HoodMesh = {
    positions: take(pos, 3), normals: take(nor, 3), volcanic: take(vol, 1), skin: take(skin, 1),
    light: take(light, 1), glow: take(glow, 1), indices: new Uint32Array(kept), joinGap, ms: performance.now() - start,
  }
  for (const a of [mesh.positions, mesh.normals]) {
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('spring hood: non-finite vertex')
  }
  return mesh
}
