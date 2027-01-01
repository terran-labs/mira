/**
 * The one marker on the Moon (#1100): a plain upright stone facing Alpine, with the visitor's
 * sign cut in that face. Drawn with the landmark's own stone shader, so it builds nothing in
 * view; solid, and known to the bots. It is deliberately on no map, label or search list.
 */
import * as THREE from 'three/webgpu'
import RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../core/Game'
import { retire } from '../../core/retire'
import { nearestImage } from '../../../shared/wrap'
import { markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { TerrainStaticObstacle } from '../Terrain'
import { sharedArchitecturalSolidMaterial } from './MonumentSystem'
import { madeGround, settled } from './madeGround'
import { MARKER, moonMarkerSite, type MoonMarkerSite } from './moonMarkerLayout'
import { buildMoonMarkerShape } from './moonMarkerShape'
import type { HeightSampler } from './sampler'

/** The solid stone for a site, at its own image of the world. */
export function moonMarkerCollider(site: MoonMarkerSite): RAPIER.ColliderDesc {
  const half = Math.atan2(site.dirX, site.dirZ) / 2
  return RAPIER.ColliderDesc.cuboid(MARKER.width / 2, (MARKER.height + MARKER.sunk) / 2, MARKER.depth / 2)
    .setTranslation(site.x, site.y + (MARKER.height - MARKER.sunk) / 2, site.z)
    .setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) })
    .setFriction(0.85)
}

export class MoonMarker implements System {
  site: MoonMarkerSite | null = null
  private readonly shared: ReturnType<typeof sharedArchitecturalSolidMaterial>
  private mesh: THREE.Mesh | null = null
  private collider: RAPIER.Collider | null = null
  private solid: readonly TerrainStaticObstacle[] = []
  private drawDistance = 1600

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
  ) {
    this.shared = sharedArchitecturalSolidMaterial(scene)
    this.rebuild()
  }

  rebuild(): void {
    this.clear()
    // Chosen on the Moon as it was made, so a stroke anywhere (#542) never moves it: the ground carries it.
    const { data } = this.sampler, chosen = moonMarkerSite(madeGround(this.sampler).data)
    const site = chosen && settled(this.sampler, 'moon marker', [{ ...chosen, radius: MARKER.width / 2 }], -Infinity)[0]
    this.site = site
    if (!site) return
    const shape = buildMoonMarkerShape(data.settings.look), geometry = new THREE.BufferGeometry()
    for (const name of ['position', 'normal', 'color', 'surf'] as const) {
      geometry.setAttribute(name, new THREE.BufferAttribute(shape[name], 3))
    }
    geometry.setIndex(new THREE.BufferAttribute(shape.index, 1))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    const mesh = this.mesh = new THREE.Mesh(geometry, this.shared.material)
    mesh.name = 'moon-stone'
    mesh.userData.archSolid = { mode: 0 }
    mesh.userData.rigidCurveRoot = true
    mesh.castShadow = mesh.receiveShadow = true
    mesh.position.set(site.x, site.y, site.z)
    mesh.rotation.y = Math.atan2(site.dirX, site.dirZ)
    freezeMatrix(mesh)
    this.scene.add(mesh)
    markStaticCurveTree(mesh)
    this.collider = this.world.createCollider(moonMarkerCollider(site))
    this.solid = [{ x: site.x, z: site.z, radius: Math.hypot(MARKER.width, MARKER.depth) / 2 + 0.45, topY: site.y + MARKER.height }]
  }

  /** What bots steer round. A new list each time the world is rebuilt. */
  obstacles(): readonly TerrainStaticObstacle[] { return this.solid }

  setDrawDistance(distance: number): void { this.drawDistance = distance }

  /** Keep the solid stone at the image of the world the player is in. */
  syncColliders(px: number, pz: number): void {
    const { site, collider } = this
    if (!site || !collider?.isValid() || !Number.isFinite(px + pz)) return
    const { size } = this.sampler.data, at = collider.translation()
    const x = nearestImage(site.x, px, size), z = nearestImage(site.z, pz, size)
    if (Math.abs(at.x - x) > 1 || Math.abs(at.z - z) > 1) collider.setTranslation({ x, y: at.y, z })
  }

  update(): void {
    const { mesh, site, camera } = this
    if (!mesh || !site || !camera) return
    const { size } = this.sampler.data, eye = camera.position
    const x = nearestImage(site.x, eye.x, size), z = nearestImage(site.z, eye.z, size)
    if (mesh.position.x !== x || mesh.position.z !== z) {
      mesh.position.set(x, site.y, z)
      mesh.updateMatrix()
    }
    mesh.visible = Math.hypot(x - eye.x, z - eye.z) < this.drawDistance
  }

  *precompileMeshes(): Iterable<THREE.Mesh> { if (this.mesh) yield this.mesh }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  private clear(): void {
    if (this.mesh) {
      this.scene.remove(this.mesh)
      this.mesh.geometry.dispose()
      retire(this.mesh)
      this.mesh = null
    }
    if (this.collider?.isValid()) this.world.removeCollider(this.collider, true)
    this.collider = null
    this.solid = []
  }

  dispose(): void {
    this.clear()
    this.shared.release()
  }
}
