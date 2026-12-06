/**
 * Layer 2 of the cave foundation (issue #288): a cavern's rock, meshed from its field.
 *
 * `buildCavernVolume` turns a placement (cavernLayout.ts) into the arrays a renderer and a
 * physics world need, with no three.js or Rapier in sight, so it runs in a test or a worker:
 *
 *  - `ground`: the hill's own surface over the carved pit. Most of it is the terrain's grid,
 *    cell for cell, at the heights and normals the ground had before the carve, so it is drawn
 *    with the terrain's own material and looks exactly as the hill did. Where the tunnel breaks
 *    out of the slope the grid gives way to the meshed field's skin. At its outer edge the
 *    surface dives under the terrain, which the carve sank a little there (cavernLayout.ts), so
 *    the two cross cleanly with the same normals and colour on both sides: no crease.
 *  - `rock`: the tunnel, chamber, pillar, lip and portal collar, one welded skin with normals
 *    taken from the field, so nothing is faceted (docs/ART-STYLE.md, section 3).
 *  - `collider`: both of the above as one triangle list. The floor is not in it: the floor is
 *    the height grid, which every other system already stands on.
 *
 * Positions are metres from (centreX, 0, centreZ) of the placement, so one translation moves
 * the mesh and its collider to whichever image of the tile is nearest the player.
 */
import type { TerrainData } from '../generate'
import { ROAD_DIST_CAP } from '../generate'
import { smoothstep } from '../noise'
import {
  CAVERN_REACH, VOLUME_HEADROOM, type CavernPlacement, type RockSample,
  centreline, floorAt, openGroundSink, planDistance, rockField, samplePatch, toLocal, toWorld,
} from './cavernShape'
import { fieldGradient, surfaceNets } from './surfaceNets'

export interface CavernGroundMesh {
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  road: Float32Array
  indices: Uint32Array
}

export interface CavernRockMesh {
  positions: Float32Array
  normals: Float32Array
  volcanic: Float32Array
  /** 1 where this rock is the hill's skin and takes the ground's colour, 0 deep inside. */
  skin: Float32Array
  /** Light let in: 1 in the open, falling with depth past the portal. */
  occlusion: Float32Array
  indices: Uint32Array
}

export interface CavernVolume {
  ground: CavernGroundMesh
  rock: CavernRockMesh
  collider: { vertices: Float32Array; indices: Uint32Array }
  /** Milliseconds spent sampling the field and meshing it, for the report. */
  ms: number
}

/** The skin starts to dive under the terrain at this plan distance from the cavity. */
const SKIN_DIVE = 17
/** How far the meshed volume reaches past the cavity in plan. */
const VOLUME_MARGIN = 9
/** The tunnel and its collar break the hill's surface only within this plan distance of the outline. */
const BREACH_REACH = 7
/** Meshed skin under a grid cell of the same surface sits this far below it, out of its way. */
const UNDERLAP = 0.08
const CELL_CORNERS: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [0, 1], [1, 1]]

export function buildCavernVolume(data: TerrainData, c: CavernPlacement, voxel = 1): CavernVolume {
  const start = performance.now()
  const cell = data.cell, half = data.size / 2
  const g = c.ground
  const local = { s: 0, t: 0 }, world = { x: 0, z: 0 }
  const heightBefore = (x: number, z: number) => samplePatch(g, g.heights, cell, half, x, z, true)

  // --- The terrain's own vertex normals for the uncarved ground, as mesh.ts computes them ----
  const groundNormals = new Float32Array(g.nx * g.nz * 3)
  for (let iz = 0; iz < g.nz; iz++) {
    for (let ix = 0; ix < g.nx; ix++) {
      const i = iz * g.nx + ix
      const l = g.heights[ix > 0 ? i - 1 : i], r = g.heights[ix < g.nx - 1 ? i + 1 : i]
      const d = g.heights[iz > 0 ? i - g.nx : i], u = g.heights[iz < g.nz - 1 ? i + g.nx : i]
      const dx = (r - l) / ((ix > 0 && ix < g.nx - 1 ? 2 : 1) * cell)
      const dz = (u - d) / ((iz > 0 && iz < g.nz - 1 ? 2 : 1) * cell)
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz)
      groundNormals[i * 3] = -dx * inv
      groundNormals[i * 3 + 1] = inv
      groundNormals[i * 3 + 2] = -dz * inv
    }
  }
  const invCell = 1 / cell
  const maxGx = g.nx - 1.0001, maxGz = g.nz - 1.0001, gRow3 = g.nx * 3
  const normalBefore = (x: number, z: number, out: { x: number; y: number; z: number }) => {
    let gx = (x + half) * invCell - g.ix0, gz = (z + half) * invCell - g.iz0
    gx = gx < 0 ? 0 : gx > maxGx ? maxGx : gx
    gz = gz < 0 ? 0 : gz > maxGz ? maxGz : gz
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
    const i = (iz * g.nx + ix) * 3, j = i + gRow3
    const a0 = groundNormals[i] + (groundNormals[i + 3] - groundNormals[i]) * fx
    const b0 = groundNormals[j] + (groundNormals[j + 3] - groundNormals[j]) * fx
    out.x = a0 + (b0 - a0) * fz
    const a1 = groundNormals[i + 1] + (groundNormals[i + 4] - groundNormals[i + 1]) * fx
    const b1 = groundNormals[j + 1] + (groundNormals[j + 4] - groundNormals[j + 1]) * fx
    out.y = a1 + (b1 - a1) * fz
    const a2 = groundNormals[i + 2] + (groundNormals[i + 5] - groundNormals[i + 2]) * fx
    const b2 = groundNormals[j + 2] + (groundNormals[j + 5] - groundNormals[j + 2]) * fx
    out.z = a2 + (b2 - a2) * fz
    return out
  }

  // --- The meshed volume's box, in the cavern's own frame ------------------------------------
  const s0 = -c.apron - VOLUME_MARGIN, s1 = c.length + c.chamberLong + VOLUME_MARGIN
  const reachT = Math.max(c.chamberWide, c.tunnelHalf * 1.25) + VOLUME_MARGIN
  const t0 = Math.min(0, c.bend) - reachT, t1 = Math.max(0, c.bend) + reachT
  const y0 = floorAt(c, c.length) - 2.5
  const yTop = c.y + Math.max(c.tunnelHeight, c.chamberHeight) + VOLUME_HEADROOM
  const nx = Math.ceil((s1 - s0) / voxel) + 1, ny = Math.ceil((yTop - y0) / voxel) + 1, nz = Math.ceil((t1 - t0) / voxel) + 1
  /** How far the meshed skin is sunk at (s, t): only near the box's sides, to dive under what covers it. */
  const boxSink = (s: number, t: number) => {
    const edge = Math.min(s - s0, s1 - s, t - t0, t1 - t)
    return 2.5 * (1 - smoothstep(0, 3, edge))
  }
  /** The hill's surface at (s, t) as the field takes it: sunk at the box's sides and on open ground. */
  const fieldGround = (s: number, t: number, before: number) => before - Math.max(
    boxSink(s, t), openGroundSink(before - floorAt(c, s)), 2.5 * smoothstep(SKIN_DIVE, CAVERN_REACH - 2, planDistance(c, s, t)))

  // --- Grid cells of the hill's surface: which exist, and which the meshed skin replaces -----
  const pv = new Float32Array(g.nx * g.nz) // plan distance at each patch vertex
  for (let iz = 0; iz < g.nz; iz++) {
    for (let ix = 0; ix < g.nx; ix++) {
      toLocal(c, -half + (g.ix0 + ix) * cell, -half + (g.iz0 + iz) * cell, local)
      pv[iz * g.nx + ix] = planDistance(c, local.s, local.t)
    }
  }
  const cellsX = g.nx - 1, cellsZ = g.nz - 1
  /** 1 where a grid cell of the hill's surface is drawn. */
  const covered = new Uint8Array(cellsX * cellsZ)
  const limit = CAVERN_REACH - 2
  for (let iz = 1; iz < cellsZ - 1; iz++) {
    for (let ix = 1; ix < cellsX - 1; ix++) {
      const a = iz * g.nx + ix
      if (pv[a] > limit || pv[a + 1] > limit || pv[a + g.nx] > limit || pv[a + g.nx + 1] > limit) continue
      // Replaced by the meshed skin where the whole cell lies inside the volume, under its top.
      let inside = true, top = -Infinity
      for (let ci = 0; ci < 4; ci++) {
        const ox = CELL_CORNERS[ci][0], oz = CELL_CORNERS[ci][1]
        toLocal(c, -half + (g.ix0 + ix + ox) * cell, -half + (g.iz0 + iz + oz) * cell, local)
        if (local.s < s0 + 3 || local.s > s1 - 3 || local.t < t0 + 3 || local.t > t1 - 3) inside = false
        const h = g.heights[(iz + oz) * g.nx + ix + ox]
        if (h > top) top = h
      }
      // Only near the cavity's outline, where the tunnel and its collar can break the surface.
      const near = Math.min(pv[a], pv[a + 1], pv[a + g.nx], pv[a + g.nx + 1]) < BREACH_REACH
      if (inside && near && top < yTop - 1) continue
      covered[iz * cellsX + ix] = 1
    }
  }
  const coveredAt = (x: number, z: number): boolean => {
    const ix = Math.floor((x + half) * invCell) - g.ix0, iz = Math.floor((z + half) * invCell) - g.iz0
    return ix >= 0 && iz >= 0 && ix < cellsX && iz < cellsZ && covered[iz * cellsX + ix] === 1
  }

  // --- Sample the rock field and mesh it -----------------------------------------------------
  const field = new Float32Array(nx * ny * nz)
  const sample: RockSample = { value: 0, skin: 0 }
  for (let k = 0; k < nz; k++) {
    const t = t0 + k * voxel
    for (let i = 0; i < nx; i++) {
      const s = s0 + i * voxel
      toWorld(c, s, t, world)
      const ground = fieldGround(s, t, heightBefore(world.x, world.z))
      for (let j = 0; j < ny; j++) {
        field[(k * ny + j) * nx + i] = rockField(c, s, t, y0 + j * voxel, ground, sample).value
      }
    }
  }
  const net = surfaceNets(field, nx, ny, nz)

  // --- Vertices of the meshed volume ---------------------------------------------------------
  const count = net.positions.length / 3
  const vPos = new Float32Array(count * 3), vNor = new Float32Array(count * 3)
  const vVol = new Float32Array(count), vSkin = new Float32Array(count), vOcc = new Float32Array(count)
  /** 1 for a vertex nobody can see or touch: the cavity's bottom under the driven floor, or skin under the grid. */
  const under = new Uint8Array(count)
  /** 1 for a vertex of the rock's floor inside: drawn, but not collided with (the heightfield is the floor). */
  const floorVertex = new Uint8Array(count)
  const grad = { x: 0, y: 0, z: 0 }, nb = { x: 0, y: 0, z: 0 }
  for (let v = 0; v < count; v++) {
    const v3 = v * 3
    const gx = net.positions[v3], gy = net.positions[v3 + 1], gz = net.positions[v3 + 2]
    const s = s0 + gx * voxel, t = t0 + gz * voxel
    let y = y0 + gy * voxel
    toWorld(c, s, t, world)
    const ground = fieldGround(s, t, heightBefore(world.x, world.z))
    const hillSkin = rockField(c, s, t, y, ground, sample).skin
    let skin = hillSkin
    let onFloor = false, underFloor = false
    if (hillSkin < 0.5) {
      const sc = s < -c.apron ? -c.apron : s > c.length ? c.length : s
      const floorY = floorAt(c, sc)
      const nearFloor = y < floorY + 0.3 && y > floorY - 0.3
      const belowFloor = y < floorY - 0.45
      if (nearFloor || belowFloor) {
        const pd = planDistance(c, s, t)
        if (nearFloor && pd < 0) {
          onFloor = true
          floorVertex[v] = 1
          skin = 0.99 * smoothstep(c.portal + 12, c.portal - 2, s)
        } else if (belowFloor && pd < 2.5) {
          underFloor = true
        }
      }
    }
    fieldGradient(field, nx, ny, nz, gx, gy, gz, grad)
    // Out of the rock, turned from the cavern's frame into the world's.
    let nX = -(grad.x * c.dirX - grad.z * c.dirZ), nY = -grad.y, nZ = -(grad.x * c.dirZ + grad.z * c.dirX)
    if (hillSkin > 0) {
      normalBefore(world.x, world.z, nb)
      nX += (nb.x - nX) * hillSkin; nY += (nb.y - nY) * hillSkin; nZ += (nb.z - nZ) * hillSkin
      const l = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1
      nX /= l; nY /= l; nZ /= l
    }
    // Where the rock is the hill it is put exactly on the hill: the heightfield's own surface.
    if (hillSkin > 0.999) y = ground - (coveredAt(world.x, world.z) ? UNDERLAP : 0)
    vPos[v3] = world.x - c.centreX; vPos[v3 + 1] = y; vPos[v3 + 2] = world.z - c.centreZ
    vNor[v3] = nX; vNor[v3 + 1] = nY; vNor[v3 + 2] = nZ
    vVol[v] = samplePatch(g, g.volcanic, cell, half, world.x, world.z, false)
    vSkin[v] = skin
    const depth = smoothstep(c.portal - 3, c.portal + 16, s)
    vOcc[v] = onFloor ? 1 - 0.62 * depth : 1 - 0.62 * depth * (1 - skin)
    if (underFloor) under[v] = 1
    // Skin well inside the grid's cells is hidden under them: only a 1.5 m lap is kept.
    else if (hillSkin > 0.999 && coveredAt(world.x + 1.5, world.z + 1.5) && coveredAt(world.x - 1.5, world.z + 1.5)
      && coveredAt(world.x + 1.5, world.z - 1.5) && coveredAt(world.x - 1.5, world.z - 1.5)) under[v] = 1
  }

  // --- Split the volume's triangles: hill skin (terrain material) or rock, and drop the hidden bottom
  const skinTris: number[] = [], rockTris: number[] = []
  /** Rock triangles that are only looked at: the floor inside. Listed last, left out of the collider. */
  const floorTris: number[] = []
  for (let i = 0; i < net.indices.length; i += 3) {
    const a = net.indices[i], b = net.indices[i + 1], d = net.indices[i + 2]
    if (under[a] && under[b] && under[d]) continue
    if (vSkin[a] > 0.999 && vSkin[b] > 0.999 && vSkin[d] > 0.999) skinTris.push(a, b, d)
    else if (floorVertex[a] && floorVertex[b] && floorVertex[d]) floorTris.push(a, b, d)
    else rockTris.push(a, b, d)
  }
  const solidRockIndices = rockTris.length
  for (const v of floorTris) rockTris.push(v)

  // --- The grid part of the hill's surface ---------------------------------------------------
  const gridIndex = new Int32Array(g.nx * g.nz).fill(-1)
  const gPos: number[] = [], gNor: number[] = [], gVol: number[] = [], gIdx: number[] = []
  const gridVertex = (ix: number, iz: number): number => {
    const i = iz * g.nx + ix
    if (gridIndex[i] >= 0) return gridIndex[i]
    const x = -half + (g.ix0 + ix) * cell, z = -half + (g.iz0 + iz) * cell
    // Dive under the terrain toward the edge: it was sunk less than this there, so they cross.
    toLocal(c, x, z, local)
    const sink = Math.max(2.5 * smoothstep(SKIN_DIVE, limit, pv[i]), openGroundSink(g.heights[i] - floorAt(c, local.s)))
    gPos.push(x - c.centreX, g.heights[i] - sink, z - c.centreZ)
    gNor.push(groundNormals[i * 3], groundNormals[i * 3 + 1], groundNormals[i * 3 + 2])
    gVol.push(g.volcanic[i])
    return (gridIndex[i] = gPos.length / 3 - 1)
  }
  for (let iz = 0; iz < cellsZ; iz++) {
    for (let ix = 0; ix < cellsX; ix++) {
      if (!covered[iz * cellsX + ix]) continue
      const a = gridVertex(ix, iz), b = gridVertex(ix + 1, iz), d = gridVertex(ix, iz + 1), e = gridVertex(ix + 1, iz + 1)
      // The terrain's and the collider's own split of a cell (mesh.ts, sampler.ts).
      gIdx.push(a, d, b, b, d, e)
    }
  }

  // --- Assemble: ground = grid + meshed skin; rock = everything else -------------------------
  const pack = (tris: number[]) => {
    const remap = new Int32Array(count).fill(-1)
    const order: number[] = []
    const indices = new Uint32Array(tris.length)
    for (let i = 0; i < tris.length; i++) {
      const v = tris[i]
      if (remap[v] < 0) { remap[v] = order.length; order.push(v) }
      indices[i] = remap[v]
    }
    return { order, indices }
  }
  const skinPart = pack(skinTris), rockPart = pack(rockTris)

  const gridCount = gPos.length / 3
  const groundCount = gridCount + skinPart.order.length
  const ground: CavernGroundMesh = {
    positions: new Float32Array(groundCount * 3), normals: new Float32Array(groundCount * 3),
    volcanic: new Float32Array(groundCount), road: new Float32Array(groundCount).fill(ROAD_DIST_CAP),
    indices: new Uint32Array(gIdx.length + skinPart.indices.length),
  }
  ground.positions.set(gPos); ground.normals.set(gNor); ground.volcanic.set(gVol)
  ground.indices.set(gIdx)
  for (let i = 0; i < skinPart.order.length; i++) {
    const v = skinPart.order[i], v3 = v * 3, o = gridCount + i, o3 = o * 3
    ground.positions[o3] = vPos[v3]
    ground.positions[o3 + 1] = vPos[v3 + 1]
    ground.positions[o3 + 2] = vPos[v3 + 2]
    ground.normals[o3] = vNor[v3]
    ground.normals[o3 + 1] = vNor[v3 + 1]
    ground.normals[o3 + 2] = vNor[v3 + 2]
    ground.volcanic[o] = vVol[v]
  }
  for (let i = 0; i < skinPart.indices.length; i++) ground.indices[gIdx.length + i] = skinPart.indices[i] + gridCount

  const rockCount = rockPart.order.length
  const rock: CavernRockMesh = {
    positions: new Float32Array(rockCount * 3), normals: new Float32Array(rockCount * 3),
    volcanic: new Float32Array(rockCount), skin: new Float32Array(rockCount), occlusion: new Float32Array(rockCount),
    indices: rockPart.indices,
  }
  for (let i = 0; i < rockCount; i++) {
    const v = rockPart.order[i], v3 = v * 3, i3 = i * 3
    rock.positions[i3] = vPos[v3]
    rock.positions[i3 + 1] = vPos[v3 + 1]
    rock.positions[i3 + 2] = vPos[v3 + 2]
    rock.normals[i3] = vNor[v3]
    rock.normals[i3 + 1] = vNor[v3 + 1]
    rock.normals[i3 + 2] = vNor[v3 + 2]
    rock.volcanic[i] = vVol[v]; rock.skin[i] = vSkin[v]; rock.occlusion[i] = vOcc[v]
  }

  // One triangle list for physics: the ground first, then the rock without its floor.
  const vertices = new Float32Array((groundCount + rockCount) * 3)
  vertices.set(ground.positions); vertices.set(rock.positions, groundCount * 3)
  const indices = new Uint32Array(ground.indices.length + solidRockIndices)
  indices.set(ground.indices)
  for (let i = 0; i < solidRockIndices; i++) indices[ground.indices.length + i] = rock.indices[i] + groundCount

  // Anything the field could not place is a bug in the field, not something to draw.
  for (const a of [ground.positions, ground.normals, rock.positions, rock.normals]) {
    for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error('cavern volume: non-finite vertex')
  }
  return { ground, rock, collider: { vertices, indices }, ms: performance.now() - start }
}

/** Height of the hill's surface over a cavern at a world position, as it was before the carve. */
export function cavernRoofAt(data: TerrainData, c: CavernPlacement, x: number, z: number): number {
  return samplePatch(c.ground, c.ground.heights, data.cell, data.size / 2, x, z, true)
}

export { centreline }
