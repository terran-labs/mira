import type * as THREE from 'three/webgpu'
import type { CavernPlacement } from '../cavernShape'
import { GLOW_LEAST, type GlowWormColony } from '../glowWorms/plan'

interface Receiver {
  cave: CavernPlacement
  stone: THREE.Mesh
}

// Only attached near meshes count. A terrain edit may replace the placement
// while leaving both the colony and the rock standing at the same centre.
const receivers = new WeakMap<THREE.Object3D, Set<Receiver>>()

export function trackDripstone(group: THREE.Group, cave: CavernPlacement, stone: THREE.Mesh): void {
  const entry = { cave, stone }
  let active: Set<Receiver> | undefined
  group.addEventListener('added', () => {
    const scene = group.parent?.parent
    if (!scene) return
    active = receivers.get(scene)
    if (!active) receivers.set(scene, active = new Set())
    active.add(entry)
  })
  group.addEventListener('removed', () => active?.delete(entry))
  stone.geometry.addEventListener('dispose', () => active?.delete(entry))
}

export function dripstoneAt(scene: THREE.Scene, c: CavernPlacement): THREE.Mesh | undefined {
  const attached = receivers.get(scene)
  if (attached) for (const { cave, stone } of attached) {
    if (cave.centreX === c.centreX && cave.centreZ === c.centreZ) return stone
  }
}

/** Continue the colony's wash over the shoulder. The roof already lights
 * the buried rim and reaches partway across the first exposed ring. */
export function* lightDripstone(
  g: THREE.BufferGeometry, c: CavernPlacement, glowAt: GlowWormColony['glowAt'],
  waterAt: (x: number, z: number) => number,
): Generator<undefined, GlowWormColony['lit'] | null> {
  const { position: p, normal: n, cavernData } = g.attributes
  const ix = g.index!.array
  const light = new Float32Array(p.count)
  for (let i = 0; i < p.count; i++) {
    if (i % 64 === 63) yield
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    if (y <= waterAt(c.centreX + x, c.centreZ + z)) {
      light[i] = -1
      continue
    }
    light[i] = glowAt(x, y, z, n.getX(i), n.getY(i), n.getZ(i))
  }
  // A vertex on the rim touches only dry vertices. Its neighbours on
  // the inner ring also touch the wet body. Avoid a second coat on the rim.
  const shoulder = new Uint8Array(p.count)
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i], b = ix[i + 1], d = ix[i + 2]
    if (Math.min(cavernData.getX(a), cavernData.getX(b), cavernData.getX(d)) < 0) {
      shoulder[a] = shoulder[b] = shoulder[d] = 1
    }
  }
  const indices: number[] = [], positions: number[] = [], glow: number[] = []
  const mapped = new Int32Array(p.count).fill(-1)
  function use(i: number): number {
    if (mapped[i] < 0) {
      mapped[i] = glow.length
      positions.push(p.getX(i), p.getY(i), p.getZ(i))
      glow.push(shoulder[i] ? light[i] : 0)
    }
    return mapped[i]
  }
  for (let i = 0; i < ix.length; i += 3) {
    if (i % 768 === 0) yield
    const a = ix[i], b = ix[i + 1], d = ix[i + 2]
    // A dry corner must not carry light through the water by interpolation.
    if (Math.min(light[a], light[b], light[d]) < 0 || Math.max(light[a], light[b], light[d]) < GLOW_LEAST) continue
    indices.push(use(a), use(b), use(d))
  }
  if (!indices.length) return null
  return { positions: new Float32Array(positions), glow: new Float32Array(glow), indices: new Uint32Array(indices) }
}
