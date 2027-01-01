import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { getSharedWingMaterial } from '../skins/MiraBuggySkin'
import { attachWaterHalf } from '../../world/water/sideOfSurface'
import { gliderGrip } from './boardGlider'

/** Half span, leading and trailing edges, height at the spar. Metres in the deployed frame. */
type Station = [number, number, number, number]
const plans: Record<'delta' | 'chevron' | 'projector', Station[]> = {
  delta: [[0, -1.63, .92, .79], [.26, -1.57, .94, .77], [2.88, .30, 1.24, .38], [3.05, .64, 1.22, .33], [3.03, 1.16, 1.22, .33]],
  chevron: [[0, -.85, .68, .58], [1.04, -1.34, .12, .87], [1.4, -1.27, .23, .86], [2.63, -.08, 1.28, .45], [3.23, .39, 1.46, .57], [3.40, .57, .65, .76]],
  projector: [[.18, -.17, .19, .025], [.73, -.24, .25, .065], [1.28, -.65, .64, .16], [2.55, -.39, .42, .33], [3.32, -.12, .06, .71]],
}

/** The control rail is board-local Z. The two spans share a mirrored
 * wingPlan, so the Buggy's lattice and scan run outwards on both. */
export function hangGlider(form: keyof typeof plans, accentColor: T.Color) {
  const stations = plans[form]
  const group = new T.Group()
  group.name = 'rey-hang-glider'
  const scanOpen = { value: 1 }
  const outline = [...stations.map(([x, z]) => [x, z]), ...stations.map(([x, , z]) => [x, z]).reverse()]
  const segments = outline.map(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length]
    return { ax, ay, dx: bx - ax, dy: by - ay }
  }).filter(s => s.ax || s.dx)
  const material = getSharedWingMaterial(segments, 1 / stations.at(-1)![0], false)
  const positions: number[] = [], plan: number[] = [], indices: number[] = []
  const frame: T.BufferGeometry[] = []
  const point = (x: number, y: number, z: number) => new T.Vector3(-z, y, x)
  const gold = new T.Color('#ffac43').multiplyScalar(1.8)
  const light = new T.Color('#a6ffff').multiplyScalar(1.8)
  const carbon = new T.Color('#27354a')
  function spar(points: T.Vector3[], radius: number, color: T.Color) {
    const tube = new T.TubeGeometry(new T.CatmullRomCurve3(points), points.length === 2 ? 1 : points.length * 2, radius, 6)
    const colors = new Float32Array(tube.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i)
    tube.setAttribute('color', new T.BufferAttribute(colors, 3))
    frame.push(tube)
  }
  const grip = gliderGrip(1, new T.Vector3())
  const rail = (x: number) => point(x, grip.y + .062, -grip.x - .022)
  if (form !== 'projector') spar([rail(-.58), rail(.58)], .021, light)
  for (const sign of [-1, 1]) {
    const leading: T.Vector3[] = []
    for (const [i, [span, front, back, height]] of stations.entries()) {
      const x = sign * span
      leading.push(point(x, height, front))
      const chord: T.Vector3[] = []
      for (let j = 0; j <= 6; j++) {
        const t = j / 6, z = T.MathUtils.lerp(front, back, t)
        const v = point(x, height + (back - front) * .075 * Math.sin(Math.PI * t), z)
        chord.push(v)
        const k = positions.length / 3
        positions.push(v.x, v.y, v.z)
        plan.push(span, z)
        if (i && j) {
          if (sign > 0) indices.push(k - 8, k - 7, k, k - 8, k, k - 1)
          else indices.push(k - 8, k, k - 7, k - 8, k - 1, k)
        }
      }
      if (form === 'chevron' && (i === 1 || i === 3)) spar(chord, .014, gold)
      if (form === 'projector' && i === 1) spar(chord, .022, gold)
    }
    if (form !== 'projector') {
      const apex = point(sign * .08, stations[0][3] + .08, 0)
      spar([rail(.55 * sign), apex], .02, carbon)
      spar([rail(.55 * sign), rail(.48 * sign)], .035, gold)
      spar([rail(.30 * sign), rail(.19 * sign)], .026, gold)
      spar([apex, leading[0]], .021, gold)
    }
    for (let i = 1; i < leading.length; i++) spar([leading[i - 1], leading[i]], .012, form === 'delta' ? gold : light)
    if (form === 'chevron') {
      const path = Array.from({ length: 21 }, (_, i) => {
        const t = i / 20
        return point(sign * (3.4 - .17 * t + .115 * t * Math.sin(10 * t)), .76 - t * .26 + .14 * t * Math.cos(10 * t), .61 + t * 1.65)
      })
      spar(path, .007, light)
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('wingPlan', new T.Float32BufferAttribute(plan, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const mesh = new T.Mesh(geometry, material)
  const beyond = new T.Mesh(geometry, material)
  mesh.userData.wingLook = beyond.userData.wingLook = { accentColor, scanOpen }
  const detach = attachWaterHalf(mesh, beyond, 0, 4.5)
  const bars = new T.Mesh(mergeGeometries(frame), new T.MeshBasicMaterial({ vertexColors: true }))
  for (const part of frame) part.dispose()
  group.add(mesh, bars)
  return { group, scanOpen, dispose() {
    detach()
    geometry.dispose()
    bars.geometry.dispose()
    bars.material.dispose()
    group.removeFromParent()
  } }
}
