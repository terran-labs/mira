/**
 * World arch (#993): the ring kept in sight while the far view fills the screen.
 *
 * The camera trails its vehicle, so at a crossing it is still behind the ring, and a driver who is let
 * go drives out from under it. The far view's picture has the far deck but not the ring over it, so
 * without this the stone round the driver would vanish at the plane and come back later.
 *
 * It is the arch's own stone drawn once more, over the picture, as the vehicle is (drawnOver.ts). Only
 * what stands above the deck, and cut off level with it: the picture is flat and hides nothing, so
 * the footing would be seen through the ground it is sunk in. Nor does a hill of the picture hide the
 * ring: seen from behind one it would show through, which a driver who is still near it does not meet.
 * It wears the stone's material, so nothing new is compiled for it.
 */
import * as THREE from 'three/webgpu'
import { ARCH_OPENING_HEIGHT } from './contract'

/** The deck, by the arch's own axes: the opening's centre is the origin. */
const DECK = -ARCH_OPENING_HEIGHT / 2
/** What does not rise this far over the deck, metres, is the deck's own: its face and its inlays, which the picture has. */
const FACE = 0.1

/** What of the stone stands above the deck: the pieces that rise from it, and of one that starts lower the part above. */
export function overDeck(stone: THREE.BufferGeometry): THREE.BufferGeometry {
  const height = stone.attributes.position.array, index = stone.index!.array
  const y = (point: number): number => height[point * 3 + 1]
  // Each point kept lies `share` of the way from one of the stone's to another: none of it for the stone's own.
  const from: number[] = [], to: number[] = [], share: number[] = [], faces: number[] = [], own = new Map<number, number>()
  const add = (a: number, b: number, t: number): number => { to.push(b); share.push(t); return from.push(a) - 1 }
  const keep = (point: number): number => {
    const known = own.get(point) ?? add(point, point, 0)
    own.set(point, known)
    return known
  }
  for (let i = 0; i + 2 < index.length; i += 3) {
    const corners = [index[i], index[i + 1], index[i + 2]], piece: number[] = []
    if (Math.max(...corners.map(y)) <= DECK + FACE) continue
    corners.forEach((a, k) => {
      const b = corners[(k + 1) % 3], stands = y(a) >= DECK
      if (stands) piece.push(keep(a))
      if (stands === y(b) >= DECK) return
      const [high, low] = stands ? [a, b] : [b, a]
      piece.push(add(high, low, (y(high) - DECK) / (y(high) - y(low))))
    })
    for (let k = 2; k < piece.length; k++) faces.push(piece[0], piece[k - 1], piece[k])
  }
  const cut = new THREE.BufferGeometry()
  for (const [name, { array, itemSize }] of Object.entries(stone.attributes)) {
    const values = new Float32Array(from.length * itemSize)
    for (let i = 0; i < from.length; i++) for (let k = 0; k < itemSize; k++) {
      const a = array[from[i] * itemSize + k]
      values[i * itemSize + k] = a + (array[to[i] * itemSize + k] - a) * share[i]
    }
    cut.setAttribute(name, new THREE.BufferAttribute(values, itemSize))
  }
  cut.setIndex(new THREE.BufferAttribute(Uint32Array.from(faces), 1))
  return cut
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
      ring = new THREE.Mesh(overDeck(lod.geometry), lod.material)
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

  dispose(): void {
    for (const ring of this.made.values()) {
      ring.removeFromParent()
      ring.geometry.dispose()
    }
    this.made.clear()
  }
}
