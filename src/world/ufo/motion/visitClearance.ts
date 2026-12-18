import { Box3, Mesh, type Object3D } from 'three/webgpu'
import { nearestImage, wrapCoord } from '../../../../shared/wrap'
import type { Terrain } from '../../Terrain'
import { RING_RADIUS } from '../../terrain/clipmapGrid'
import type { TerrainData } from '../../terrain/generate'

export type VisitTerrain = Pick<Terrain, 'heightAt' | 'renderHeightAt' | 'renderCellSize' | 'wrapSize'> & {
  /** The native heightfield on a procedural world. Static test and demo terrains can omit it. */
  readonly data?: Pick<TerrainData, 'cell' | 'resolution' | 'size' | 'heights' | 'caverns'>
  readonly iceSurfaceLevel?: number
}

export interface FlightPoint { x: number; z: number }
interface Bounds { minX: number; maxX: number; minZ: number; maxZ: number }

/** Client-space render image of an unwrapped point. Flight distances do not use this image. */
export function visitImage(value: number, reference: number, size?: number): number {
  return size ? nearestImage(value, reference, size) : value
}

export interface VisitObstacle extends Bounds { top: number }

/** Rock meshes that sit above the heightfield. Capture their flat bounds once at planning. */
export function visitObstacles(scene: Object3D): VisitObstacle[] {
  const obstacles: VisitObstacle[] = []
  const box = new Box3()
  for (const name of ['natural-arches', 'spring-caves', 'volcanics']) {
    const group = scene.getObjectByName(name)
    group?.traverse(object => {
      if (!(object instanceof Mesh)) return
      const rock = object.name === 'natural-arch' || object.name === 'spring-cave'
      const ice = !Array.isArray(object.material) && object.material.name === 'sea-ice'
      // The open sea is handled by its uniform surface level.
      if (!rock && !(ice && object.userData.spacing)) return
      box.setFromObject(object)
      if (!box.isEmpty()) {
        obstacles.push({ minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z, top: box.max.y })
      }
    })
  }
  return obstacles
}

export function terrainCeiling(
  terrain: VisitTerrain, bounds: Bounds, footprint: number, fallback: number, viewReach: number,
  obstacles: readonly VisitObstacle[] = [],
): number {
  const data = terrain.data
  const cell = data?.cell ?? terrain.renderCellSize ?? 2
  const half = (data?.size ?? terrain.wrapSize ?? 0) / 2
  // Legacy chunks use a stride of at most four native cells. The clipmap's last ring
  // is the first power-of-two step whose outer edge covers the visible corridor. A morphed
  // triangle can span two such steps, so include its supporting vertices at any LOD.
  const reach = Math.min(half, viewReach + footprint)
  const outerStep = 2 ** Math.ceil(Math.log2(Math.max(1, reach / (RING_RADIUS - 4))))
  const support = data ? Math.max(4 * cell, 2 * outerStep) : 0
  const pad = footprint + support
  const x0 = Math.floor((bounds.minX - pad + half) / cell)
  const x1 = Math.ceil((bounds.maxX + pad + half) / cell)
  const z0 = Math.floor((bounds.minZ - pad + half) / cell)
  const z1 = Math.ceil((bounds.maxZ + pad + half) / cell)
  let top = terrain.iceSurfaceLevel ?? -Infinity
  const centreX = (bounds.minX + bounds.maxX) / 2, centreZ = (bounds.minZ + bounds.maxZ) / 2
  for (const obstacle of obstacles) {
    const x = (obstacle.minX + obstacle.maxX) / 2, z = (obstacle.minZ + obstacle.maxZ) / 2
    const halfX = (obstacle.maxX - obstacle.minX) / 2, halfZ = (obstacle.maxZ - obstacle.minZ) / 2
    if (Math.abs(visitImage(x, centreX, terrain.wrapSize) - centreX) <= halfX + (bounds.maxX - bounds.minX) / 2 + footprint
      && Math.abs(visitImage(z, centreZ, terrain.wrapSize) - centreZ) <= halfZ + (bounds.maxZ - bounds.minZ) / 2 + footprint) {
      top = Math.max(top, obstacle.top)
    }
  }
  if (data) {
    const n = data.resolution - 1
    const index = (i: number) => ((i % n) + n) % n
    // The source triangles and coarser render triangles cannot exceed their highest
    // supporting sample, even when the swept footprint only clips a corner.
    for (let iz = z0; iz <= z1; iz++) {
      const row = index(iz) * data.resolution
      for (let ix = x0; ix <= x1; ix++) top = Math.max(top, data.heights[row + index(ix)])
    }
    for (const cave of data.caverns ?? []) {
      const patch = cave.ground
      if (!patch.heights.length) continue
      const firstTileX = Math.ceil((x0 - patch.ix0 - patch.nx + 1) / n)
      const lastTileX = Math.floor((x1 - patch.ix0) / n)
      const firstTileZ = Math.ceil((z0 - patch.iz0 - patch.nz + 1) / n)
      const lastTileZ = Math.floor((z1 - patch.iz0) / n)
      for (let tz = firstTileZ; tz <= lastTileZ; tz++) {
        const baseZ = patch.iz0 + tz * n
        for (let tx = firstTileX; tx <= lastTileX; tx++) {
          const baseX = patch.ix0 + tx * n
          for (let iz = Math.max(0, z0 - baseZ); iz <= Math.min(patch.nz - 1, z1 - baseZ); iz++) {
            for (let ix = Math.max(0, x0 - baseX); ix <= Math.min(patch.nx - 1, x1 - baseX); ix++) {
              // The cavern rock field ends six metres above its pre-carve surface.
              top = Math.max(top, patch.heights[iz * patch.nx + ix] + 6)
            }
          }
        }
      }
    }
  } else {
    for (let iz = z0; iz <= z1; iz++) {
      const worldZ = iz * cell - half
      const z = terrain.wrapSize ? wrapCoord(worldZ, terrain.wrapSize) : worldZ
      for (let ix = x0; ix <= x1; ix++) {
        const worldX = ix * cell - half
        const x = terrain.wrapSize ? wrapCoord(worldX, terrain.wrapSize) : worldX
        const ground = terrain.heightAt(x, z)
        const rendered = terrain.renderHeightAt?.(x, z)
        if (Number.isFinite(ground)) top = Math.max(top, ground)
        if (rendered !== undefined && Number.isFinite(rendered)) top = Math.max(top, rendered)
      }
    }
  }
  return Number.isFinite(top) ? top : fallback
}
