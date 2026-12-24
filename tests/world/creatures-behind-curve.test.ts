/**
 * An animal down behind the planet's curve is not drawn, in every family, and one in sight always is (#1019).
 *
 * Nothing on a round world is culled by the view, so every animal in range was drawn and had its bones worked
 * out each frame, most of them below the horizon. The bug this could bring is worse than the cost it saves: an
 * animal that vanishes while a player can see it.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { FaunaBatch, HORIZON_ROOM } from '../../src/world/creatures/worldFauna/batch'
import { curveParam, curveRadius, updateCurve } from '../../src/world/curve'

const SIZE = 4096
const EYE = 2.5

function herd(places: readonly [x: number, y: number][]) {
  const top = new THREE.Group(), batch = new FaunaBatch(), material = new THREE.MeshBasicMaterial()
  const roots = places.map(([x, y], i) => {
    const root = new THREE.Group(), anchor = new THREE.Object3D()
    root.name = `animal ${i}`
    root.position.set(x, y, 0)
    root.add(anchor)
    top.add(root)
    const box = new THREE.BoxGeometry()
    box.setAttribute('color', new THREE.BufferAttribute(new Float32Array(box.attributes.position.count * 3), 3))
    batch.add(anchor, false, [box, box.clone(), box.clone()])
    return root
  })
  batch.build(top, material, material, false)
  const drawn = (i: number): boolean => top.children.some(c => c.visible && c.name.startsWith(`animal ${i}, `))
  return { top, batch, roots, drawn }
}

/** How far down behind the curve a point is at arc distance `d` for an eye at `EYE`, metres: above 0 is out of sight. */
function hiddenBy(d: number): number {
  const R = curveRadius(SIZE, curveParam.value), past = d / R - Math.acos(R / (R + EYE))
  return past > 0 ? R / Math.cos(past) - R : 0
}

describe('animals behind the planet\'s curve', () => {
  afterEach(() => { updateCurve(new THREE.Vector3(), 0) })

  it('draws every animal any part of which is above the horizon, and none far below it', () => {
    const at: [number, number][] = []
    for (let d = 10; d <= 900; d += 10) for (const y of [0, 5, 40, 200]) at.push([d, y])
    const { batch, roots, drawn } = herd(at)
    updateCurve(new THREE.Vector3(0, EYE, 0), SIZE)
    for (const root of roots) root.visible = true
    batch.sync()
    let gone = 0
    at.forEach(([d, y], i) => {
      const under = hiddenBy(d)
      // Its highest point, a whole room above its root, over the line of sight: it must be there.
      if (y + HORIZON_ROOM >= under) expect(drawn(i), `${d} m off, ${y} m up, ${under.toFixed(1)} m of curve`).toBe(true)
      if (!drawn(i)) gone++
      expect(roots[i].visible).toBe(drawn(i))
    })
    expect(gone, 'animals the curve hides').toBeGreaterThan(20)
  })

  it('counts the group\'s own move across the map edge, and hides nothing on a flat world', () => {
    const { top, batch, roots, drawn } = herd([[SIZE - 30, 0]])
    updateCurve(new THREE.Vector3(0, EYE, 0), SIZE)
    roots[0].visible = true; batch.sync()
    expect(drawn(0)).toBe(false)
    top.position.x = -SIZE
    roots[0].visible = true; batch.sync()
    expect(drawn(0)).toBe(true)
    top.position.x = 0
    updateCurve(new THREE.Vector3(0, EYE, 0), 0)
    roots[0].visible = true; batch.sync()
    expect(drawn(0)).toBe(true)
  })
})
