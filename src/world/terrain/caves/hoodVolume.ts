/**
 * A spring cave's rock hood and secret interior grotto chamber grown out of its slope (#288, #519).
 *
 * The hood and the hill are one solid rock field: the hillside surface joined smoothly to a thick
 * shell of rock wrapping both the drive-in entrance arch and the vaulted interior spring chamber,
 * then the hollow tunnel and domed grotto cut out and meshed with surface nets. The exterior skin
 * leaves the slope tangent to it with zero exposed rim (`joinGap < 0`), while the interior opens
 * into a generous, navigable secret cave around the hidden glowing spring pool.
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
  /** Interior daylight-bounce mask (`caveFill`, #602/#660): non-zero inside cold water springs only, 0 on skin and lava caves. */
  fill: Float32Array
  /** Mouth-sky ambient mask (`caveMouth`, #644/#660): non-zero on cold water spring mouth/interior rock, 0 on skin and lava caves. */
  mouth: Float32Array
  indices: Uint32Array
  /** The most any vertex that has become the hill stands above the ground under it, metres: negative, it is under it. */
  joinGap: number
  ms: number
}

/** Rounding width of the join between hood and hill, metres. */
const JOIN = 3
/** Where the hood has become the hill it is put this far under the ground, so the two cross once. */
const JOIN_SINK = 0.12
/** 1 m voxel size matches cavernVolume.ts, keeping build time ~15 ms across the expanded grotto chamber. */
const VOXEL = 1.0

interface HoodSample { value: number; skin: number; vault: number }

/** Scale factor coupling `chamberX` skew to `archLean` so asymmetric grottos stay strictly inside `#629`'s pool rim even under peak negative rock relief. */
const CHAMBER_SKEW_SCALE = 0.32
/** Reduced skew on Pillar 2 vaulted caverns (#569) so asymmetric walls never pinch the dry perimeter walkway. */
const CHAMBER_SKEW_SCALE_V2 = 0.25

function chamberSkewScale(c: SpringCavePlacement): number {
  return c.chamberRadius > 13 ? CHAMBER_SKEW_SCALE_V2 : CHAMBER_SKEW_SCALE
}

/**
 * Deterministic per-cave arch lean (`|lean| in [0.09, 0.21]`, signed by seed) used to break the
 * uniform symmetric-tube silhouette across welded spring caves (#569 Part 2).
 */
export function springCaveArchLean(c: SpringCavePlacement): number {
  const fraction = (c.seed & 255) / 255
  return (fraction < 0.5 ? -1 : 1) * (0.09 + Math.abs(fraction - 0.5) * 0.24)
}

function archHeight(c: SpringCavePlacement, lx: number, lean: number): number {
  return c.archHeight * (1 + lean * Math.max(-1, Math.min(1, lx / c.halfWidth)))
}

function browReach(c: SpringCavePlacement, lx: number, lean: number): number {
  const clampedX = Math.max(-c.halfWidth, Math.min(c.halfWidth, lx))
  return c.depthFront + 1.4 + lean * clampedX
}

/**
 * Signed distance to the combined hollow cavity (drive-in entrance tunnel + vaulted interior
 * spring chamber) in the cave's local frame: negative inside open air, positive in rock.
 */
export function springCaveVaultSdf(c: SpringCavePlacement, lx: number, lz: number, y: number): number {
  const lean = springCaveArchLean(c)
  const rear = -c.poolCenterBack
  const behind = lz < rear ? rear - lz : 0
  const across2 = lx * lx + behind * behind
  const half = c.halfWidth * (0.94 + 0.1 * smoothstep(0, c.depthFront, lz))
  let tunnelVault: number
  if (y >= 0) {
    const ey = y / archHeight(c, lx, lean)
    tunnelVault = (Math.sqrt(across2 / (half * half) + ey * ey) - 1) * Math.min(half, c.archHeight)
  } else {
    // Below the floor the walls run straight down so a hood on a steep bank stands on solid buttresses.
    tunnelVault = Math.sqrt(across2) - half
  }

  const cdz = lz - rear
  const chamberX = lx - lean * chamberSkewScale(c) * cdz
  const cr2 = chamberX * chamberX + cdz * cdz
  const cRad = c.chamberRadius
  const cH = c.chamberHeight
  let chamberVault: number
  if (y >= 0) {
    const ey = y / cH
    chamberVault = (Math.sqrt(cr2 / (cRad * cRad) + ey * ey) - 1) * Math.min(cRad, cH)
  } else {
    chamberVault = Math.sqrt(cr2) - cRad
  }

  return smoothMin(tunnelVault, chamberVault, 2.0)
}

/**
 * The hood's rock field in the cave's frame: `lx` across the stream, `lz` downstream from the
 * spring, `y` above the cave's floor. `hill` is the ground's height above the floor there.
 */
function hoodField(c: SpringCavePlacement, lx: number, lz: number, y: number, hill: number, edge: number, out: HoodSample): HoodSample {
  const lean = springCaveArchLean(c)
  const ground = hill - y
  const vault = springCaveVaultSdf(c, lx, lz, y)

  // The shell of rock round both tunnel and secret chamber: walls and vaulted dome roof.
  const domeH = Math.max(c.archHeight * (1 + Math.abs(lean)), c.chamberHeight)
  const up = y <= 0 ? 0 : y >= domeH ? 1 : y / domeH
  const roofT = Math.max(3.6, c.roofThick)
  const wallT = Math.max(3.0, c.wallThick * 0.65)
  const thick = wallT + (roofT - wallT) * up
  let shell = smoothMin(thick - vault, browReach(c, lx, lean) - lz, 1.0)
  const back = lz + c.depthBack + c.wallThick + 4.0
  if (back < shell) shell = back
  // Sunk well under the ground before the meshed box ends, so the hood never ends at a cut.
  shell -= 6 * (1 - smoothstep(0, 4.5, edge))
  let relief = 0
  if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
    relief = 0.5 * fbm3(lx * 0.14 + 5, y * 0.18, lz * 0.14 - 3, c.seed, 3) + 0.12 * noise3(lx * 0.55, y * 0.55, lz * 0.55, c.seed + 71)
  }
  const body = smoothMax(ground, shell + relief, JOIN)
  out.vault = vault
  out.value = smoothMin(body, vault + 0.65 * relief, 0.9)
  // Hill, and nothing but hill, where the join has brought the rock back down onto the ground
  // and the hollow vault is safely inside.
  out.skin = (1 - smoothstep(0.03, 0.5, body - ground)) * smoothstep(0.3, 1.2, vault + 0.65 * relief - ground)
  return out
}

export function buildSpringHood(data: TerrainData, sampler: HeightSampler, c: SpringCavePlacement): HoodMesh {
  const start = performance.now()
  const lean = springCaveArchLean(c)
  const chamberSkew = lean * chamberSkewScale(c)
  const voxel = c.chamberRadius > 13 ? 1.25 : VOXEL
  const maxHalf = Math.max(c.halfWidth, c.chamberRadius)
  const x0 = -(maxHalf + c.wallThick + 7.5), x1 = -x0
  const z0 = -(c.depthBack + c.wallThick + 8.5), z1 = c.depthFront + 6 + Math.ceil(Math.abs(lean) * c.halfWidth)
  // Deep enough to take the walls down to the ground where the bank falls away in front.
  let low = 0
  for (const [lx, lz] of [[-c.halfWidth - 2, c.depthFront], [c.halfWidth + 2, c.depthFront], [0, c.depthFront + 3]]) {
    low = Math.min(low, sampler.heightAt(c.x + lx * c.dirZ + lz * c.dirX, c.z - lx * c.dirX + lz * c.dirZ) - c.y)
  }
  const domeH = Math.max(c.archHeight * (1 + Math.abs(lean)), c.chamberHeight)
  const y0 = Math.max(-16, Math.min(-4, low - 2)), y1 = domeH + c.roofThick + 7
  const nx = Math.ceil((x1 - x0) / voxel) + 1, ny = Math.ceil((y1 - y0) / voxel) + 1, nz = Math.ceil((z1 - z0) / voxel) + 1
  const worldX = (lx: number, lz: number) => c.x + lx * c.dirZ + lz * c.dirX
  const worldZ = (lx: number, lz: number) => c.z - lx * c.dirX + lz * c.dirZ

  const field = new Float32Array(nx * ny * nz)
  const sample: HoodSample = { value: 0, skin: 0, vault: 0 }
  const invChamberH = 1 / c.chamberHeight
  const invDomeH = 1 / domeH
  const wallBase = Math.max(3.0, c.wallThick * 0.65)
  const roofBase = Math.max(3.6, c.roofThick)
  const thickSpan = roofBase - wallBase
  const rear = -c.poolCenterBack
  const cRad = c.chamberRadius
  const invCRad2 = 1 / (cRad * cRad)
  const chamberScale = Math.min(cRad, c.chamberHeight)
  const sliceStride = ny * nx

  for (let k = 0; k < nz; k++) {
    const lz = z0 + k * voxel
    const behind = lz < rear ? rear - lz : 0
    const behind2 = behind * behind
    const half = c.halfWidth * (0.94 + 0.1 * smoothstep(0, c.depthFront, lz))
    const invHalf2 = 1 / (half * half)
    const archScale = Math.min(half, c.archHeight)
    const cdz = lz - rear
    const cdz2 = cdz * cdz
    const back = lz + c.depthBack + c.wallThick + 4.0
    const edgeZ = lz - z0
    const lz14 = lz * 0.14 - 3, lz55 = lz * 0.55
    const kBase = k * sliceStride
    for (let i = 0; i < nx; i++) {
      const lx = x0 + i * voxel
      const invArchH = 1 / archHeight(c, lx, lean)
      const frontCap = browReach(c, lx, lean) - lz
      const hill = sampler.heightAt(worldX(lx, lz), worldZ(lx, lz)) - c.y
      const edgeX = lx - x0 < x1 - lx ? lx - x0 : x1 - lx
      const edge = edgeX < edgeZ ? edgeX : edgeZ
      const edgeSink = 6 * (1 - smoothstep(0, 4.5, edge))
      const across2 = lx * lx + behind2
      const acrossNorm2 = across2 * invHalf2
      const tunnelBelow = Math.sqrt(across2) - half
      const chamberX = lx - chamberSkew * cdz
      const cr2 = chamberX * chamberX + cdz2
      const crNorm2 = cr2 * invCRad2
      const chamberBelow = Math.sqrt(cr2) - cRad
      const vaultBelow = smoothMin(tunnelBelow, chamberBelow, 2.0)
      const lx14 = lx * 0.14 + 5, lx55 = lx * 0.55
      let fi = kBase + i
      for (let j = 0; j < ny; j++, fi += nx) {
        const y = y0 + j * voxel
        const ground = hill - y
        let vault: number
        if (y >= 0) {
          const eyT = y * invArchH
          const tV = (Math.sqrt(acrossNorm2 + eyT * eyT) - 1) * archScale
          const eyC = y * invChamberH
          const cV = (Math.sqrt(crNorm2 + eyC * eyC) - 1) * chamberScale
          vault = smoothMin(tV, cV, 2.0)
        } else {
          vault = vaultBelow
        }
        const up = y <= 0 ? 0 : y >= domeH ? 1 : y * invDomeH
        const thick = wallBase + thickSpan * up
        let shell = smoothMin(thick - vault, frontCap, 1.0)
        if (back < shell) shell = back
        shell -= edgeSink
        let relief = 0
        if (shell > -JOIN - 1 && vault > -3 && vault < thick + JOIN + 1) {
          relief = 0.5 * fbm3(lx14, y * 0.18, lz14, c.seed, 3) + 0.12 * noise3(lx55, y * 0.55, lz55, c.seed + 71)
        }
        const body = smoothMax(ground, shell + relief, JOIN)
        field[fi] = smoothMin(body, vault + 0.65 * relief, 0.9)
      }
    }
  }
  const net = surfaceNets(field, nx, ny, nz)

  const count = net.positions.length / 3
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3)
  const vol = new Float32Array(count), skin = new Float32Array(count), light = new Float32Array(count), glow = new Float32Array(count)
  const fill = new Float32Array(count), mouth = new Float32Array(count)
  const grad = { x: 0, y: 0, z: 0 }
  const cellSize = data.cell
  const inv2Cell = 0.5 / cellSize
  let joinGap = -Infinity
  for (let v = 0; v < count; v++) {
    const v3 = v * 3
    const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
    const lx = x0 + gx * voxel, lz = z0 + gz * voxel
    let y = y0 + gy * voxel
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
    // Inside the vault: darker with depth; hot lava springs get warm magma bounce (+glow),
    // while cold water springs get zero emissive glow (#660) and use natural daylight bounce
    // (`caveFill`, #602) plus mouth horizon sky (`caveMouth`, #644) like regular caverns.
    const inner = s.skin >= 0.999 ? 0 : smoothstep(1.2, 0.2, s.vault) * (1 - s.skin)
    const depth = smoothstep(c.depthFront + 1, -c.poolCenterBack * 0.5, lz)
    const chamberDist = Math.hypot(lx, lz + c.poolCenterBack)
    const inPoolGrotto = smoothstep(c.chamberRadius + 4, c.poolRadius * 0.85, chamberDist)
    const heightFrac = Math.min(1, Math.max(0, y / domeH))
    light[v] = 1 - inner * (0.24 + 0.38 * depth)
    if (c.hot) {
      glow[v] = inner * (0.95 - 0.48 * heightFrac) * (0.45 + 0.55 * Math.max(depth, inPoolGrotto))
    } else {
      const brow = browReach(c, lx, lean)
      fill[v] = inner * smoothstep(brow + 0.6, brow - 4.4, lz)
      mouth[v] = inner * smoothstep(brow + 4.6, brow - 1.4, lz)
    }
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
    light: take(light, 1), glow: take(glow, 1), fill: take(fill, 1), mouth: take(mouth, 1),
    indices: new Uint32Array(kept), joinGap, ms: performance.now() - start,
  }
  for (const a of [mesh.positions, mesh.normals]) {
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('spring hood: non-finite vertex')
  }
  return mesh
}
