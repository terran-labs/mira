/**
 * World arch (#993): the ring kept in sight while the far view fills the screen.
 *
 * The camera trails its vehicle, so at a crossing it is still behind the ring, and a driver who is let
 * go drives out from under it. The far view's picture has the far deck but not the ring over it, so
 * without this the stone round the driver would vanish at the plane and come back later.
 *
 * It is the arch's own stone drawn once more, over the picture, as the vehicle is (drawnOver.ts). Only
 * what stands above the deck: the picture is flat and hides nothing, so the footing would be seen
 * through the ground it is sunk in. The mesh shares the stone's geometry and material and has only its
 * own list of triangles, so nothing new is compiled for it.
 */
import * as THREE from 'three/webgpu'
import { ARCH_OPENING_HEIGHT } from './contract'

/** Metres over the deck where the stone begins to count: the deck's own face and its inlays lie below it. */
const OVER_DECK = 0.1

/** The triangles of `position` whose middle is over the deck, by the arch's own axes (the opening's centre is the origin). */
export function overDeck(position: ArrayLike<number>, index: ArrayLike<number>): Uint32Array {
  const least = 3 * (OVER_DECK - ARCH_OPENING_HEIGHT / 2), kept: number[] = []
  for (let i = 0; i + 2 < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2]
    if (position[a * 3 + 1] + position[b * 3 + 1] + position[c * 3 + 1] > least) kept.push(a, b, c)
  }
  return Uint32Array.from(kept)
}

/** One arch's detail levels, above the deck, as meshes to draw over the picture. Made at its first crossing, and kept as long as the stone. */
export class RingOver {
  private readonly made = new Map<THREE.Mesh, THREE.Mesh>()

  /** The one for the level on show, in place beside it. The rest are hidden. */
  show(lods: readonly THREE.Mesh[]): THREE.Mesh | null {
    const lod = lods.find(mesh => mesh.visible)
    for (const [of, mesh] of this.made) mesh.visible = of === lod
    if (!lod) return null
    let ring = this.made.get(lod)
    if (!ring) {
      const geometry = new THREE.BufferGeometry(), from = lod.geometry
      for (const name of Object.keys(from.attributes)) geometry.setAttribute(name, from.attributes[name])
      geometry.setIndex(new THREE.BufferAttribute(overDeck(from.attributes.position.array, from.index!.array), 1))
      geometry.boundingBox = from.boundingBox
      geometry.boundingSphere = from.boundingSphere
      ring = new THREE.Mesh(geometry, lod.material)
      ring.name = 'world-arch-ring-over'
      // The stone casts its own shadow already, and is drawn wherever it is.
      ring.castShadow = false
      ring.receiveShadow = lod.receiveShadow
      ring.frustumCulled = false
      ring.matrixAutoUpdate = ring.matrixWorldAutoUpdate = false
      ring.matrix.copy(lod.matrix)
      ring.matrixWorld.copy(lod.matrixWorld)
      this.made.set(lod, ring)
      lod.parent?.add(ring)
    }
    return ring
  }

  /** The stone itself is on show again. */
  hide(): void {
    for (const mesh of this.made.values()) mesh.visible = false
  }

  /** Only with the stone: freeing one of the two geometries frees the points they share. */
  dispose(): void {
    for (const ring of this.made.values()) {
      ring.removeFromParent()
      ring.geometry.dispose()
    }
    this.made.clear()
  }
}
