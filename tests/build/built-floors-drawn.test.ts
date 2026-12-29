/**
 * What a player built is drawn where it is, all over the round planet (#542).
 *
 * The bug this catches: a base drawn as one stiff body about its lowest piece, so that the farther a floor lies from it
 * the higher it is drawn over the wheels that roll on it: 0.5 m on the next pad, 4.6 m on the fourth of a row, and the
 * far end of a bridge over the pad it lands on. And a wide floor drawn with one triangle from its middle to its edge, which
 * the planet bends only at its corners: 0.36 m under the wheels halfway out on the largest plaza.
 */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { MAX_SCALE, PlacementCache, STOREY, type BuildPiece } from '../../src/build/playerBase'
import { createWorld, initPhysics } from '../../src/core/physics'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { curveOffsetAt, curveRadius, rigidCurveMatrix } from '../../src/world/curve'
import { curveParam } from '../../src/world/curveParam'

beforeAll(initPhysics)

const SIZE = 2048
const piece = (id: number, k: string, x: number, y: number, z: number, g: 0 | 1 = 1): BuildPiece => ({ id, k, x, y, z, r: 0, s: 1, g })
const bridge = (y: number, x: number, x2: number): BuildPiece => ({ ...piece(9, 'span', x, y, 0, 0), x2, y2: y, z2: 0, g2: 0 })

it.each<[string, BuildPiece[], reach?: number]>([
  ['a row of pads', [0, 1, 2, 3].map(i => piece(i + 1, 'pad', i * 28, i * 0.4, 0))],
  ['two towers with a bridge between them', [piece(1, 'terrace', 0, 0, 0), piece(2, 'terrace', 120, 0, 0), bridge(STOREY, 12.5, 107.5)]],
  ['the largest plaza with a pad beside it', [{ ...piece(1, 'plaza', 0, 0, 0), s: MAX_SCALE }, piece(2, 'pad', 55, 0, 0)], 60],
])('%s is drawn where its solids are', (_, pieces, reach = 80) => {
  const world = createWorld(-9.81), scene = new THREE.Scene()
  const system = new SpaceBaseSystem(scene, world, { data: { size: SIZE, spaceBases: [], settings: { look: 0, arrivalCourt: 0 } }, heightAt: () => 0 } as never)
  try {
    system.setPlayerBases(new PlacementCache().placements({ v: 1, n: 90, pieces }, { look: 0, ground: () => 0 }))
    scene.updateMatrixWorld(true)
    // Somebody stands by the first piece.
    const bend = new THREE.Vector3(0, 0, 1 / curveRadius(SIZE, curveParam.def.default))
    const at = new THREE.Vector3(), off = new THREE.Vector3(), stiff = new THREE.Matrix4()
    const corners = [0, 1, 2].map(() => new THREE.Vector3()), drawn = new THREE.Vector3()
    let worst = 0, far = 0, floors = 0
    scene.traverse(o => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      let root: THREE.Object3D | null = mesh
      while (root && !root.userData.rigidCurveRoot) root = root.parent
      if (root) rigidCurveMatrix(bend, new THREE.Vector3().setFromMatrixPosition(root.matrixWorld), stiff)
      const p = mesh.geometry.getAttribute('position')
      for (let i = 0; i < p.count; i++) {
        at.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld)
        // A vehicle there is drawn about its own middle, which is the point itself.
        curveOffsetAt(bend, at.x, at.y, at.z, off)
        off.add(at)
        far = Math.max(far, Math.hypot(at.x, at.z))
        if (root) worst = Math.max(worst, off.distanceTo(at.applyMatrix4(stiff)))
      }
      // Between its corners a floor is flat. The coarsest shape is only ever seen from far off.
      const order = mesh.geometry.index!, near = /lod[012]$/.test(mesh.name)
      for (let i = 0; near && !root && i < order.count; i += 3) {
        corners.forEach((c, k) => c.fromBufferAttribute(p, order.getX(i + k)).applyMatrix4(mesh.matrixWorld))
        const [a, b, c] = corners
        if (Math.abs(a.y - b.y) > 1e-3 || Math.abs(b.y - c.y) > 1e-3) continue
        // An underside carries nobody.
        if ((b.z - a.z) * (c.x - a.x) <= (b.x - a.x) * (c.z - a.z)) continue
        at.copy(a).add(b).add(c).divideScalar(3)
        curveOffsetAt(bend, at.x, at.y, at.z, off)
        off.add(at)
        drawn.set(0, 0, 0)
        for (const v of corners) { curveOffsetAt(bend, v.x, v.y, v.z, at); drawn.add(v).add(at) }
        floors++
        worst = Math.max(worst, off.distanceTo(drawn.divideScalar(3)))
      }
    })
    expect(far, 'the far end was looked at').toBeGreaterThan(reach)
    expect(floors, 'floors looked at').toBeGreaterThan(10)
    expect(worst, 'metres between a floor and the wheels on it').toBeLessThan(0.1)
  } finally { system.dispose(); world.free() }
})
