import * as THREE from 'three/webgpu'
import { drain } from '../../../core/sliced'
import type { Ground } from '../../creatures/worldFauna/sculpt'

export const V = THREE.Vector3
export const { sin, cos, PI } = Math
export const bark = new THREE.Color(0x694737), ash = new THREE.Color(0x716861)
export const cord = new THREE.Color(0xc69d70), fleece = new THREE.Color(0xe7d4ad)
type Shape = (u: number, v: number) => THREE.Vector3
type Dye = (u: number, v: number) => THREE.Color

/** Append each panel or sweep straight into one of the two indexed meshes. */
class Surface {
  private positions: number[] = []
  private data: number[] = []
  private indices: number[] = []

  constructor(private readonly wool: boolean) {}

  get vertexCount() { return this.positions.length / 3 }
  get indexCount() { return this.indices.length }

  panel(cols: number, rows: number, shape: Shape, dye?: Dye, closed = false) {
    const start = this.vertexCount
    const stride = closed ? cols : cols + 1
    const above: THREE.Vector3[] = [], warp: number[] = []
    for (let i = 0; i <= rows; i++) {
      let weft = 0
      for (let j = 0; j < stride; j++) {
        const u = j / cols, v = i / rows, p = shape(u, v)
        this.positions.push(p.x, p.y, p.z)
        if (this.wool) {
          // Follow actual lengths over the folds. Put the narrow border at the starting hem.
          if (j) weft += p.distanceTo(above[j - 1])
          warp[j] = i ? warp[j] + p.distanceTo(above[j]) : 0
          above[j] = p
          this.data.push(weft, warp[j])
        } else {
          const c = dye!(u, v)
          this.data.push(c.r, c.g, c.b)
        }
        if (i && j < cols) {
          const row = start + (i - 1) * stride
          const a = row + j, b = row + (j + 1) % stride
          this.indices.push(a, b, a + stride, b, b + stride, a + stride)
        }
      }
    }
    if (!closed) return
    const end = start + rows * stride
    for (let j = 1; j < cols - 1; j++) {
      this.indices.push(start, start + j + 1, start + j, end, end + j, end + j + 1)
    }
  }

  geometry() { return drain(this.geometrySteps()) }

  /** Its normals take as long as the rest: between the two a frame of play may end (#1477). */
  *geometrySteps(): Generator<void, THREE.BufferGeometry> {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    g.setAttribute(this.wool ? 'uv' : 'color', new THREE.Float32BufferAttribute(this.data, this.wool ? 2 : 3))
    g.setIndex(this.indices)
    yield
    g.computeVertexNormals()
    return g
  }
}

export function path<T>(steps: number, at: (t: number) => T) {
  return Array.from({ length: steps + 1 }, (_, i) => at(i / steps))
}

export class Camp {
  readonly frame = new Surface(false)
  readonly wool = new Surface(true)

  constructor(readonly ground: Ground, readonly detail: 0 | 1 | 2, readonly mobile: boolean, readonly phase: number) {}

  steps(far: number, mid: number, phone: number, near: number) {
    return this.detail === 0 ? far : this.detail === 1 ? mid : this.mobile ? phone : near
  }

  foot(x: number, z: number, height = -.11) {
    return new V(x, this.ground(x, z) + height, z)
  }

  /** Carry the previous cross section round each bend, including the upturn of a runner. */
  rod(line: THREE.Vector3[], radius: number, tint = bark) {
    const sides = radius < .045 ? this.steps(3, 4, 4, 6) : this.steps(4, 6, 7, 10)
    const tangent = new V(), across = new V(), up = new V()
    const last = line.length - 1
    this.frame.panel(sides, last, (u, v) => {
      const i = Math.round(v * last)
      if (u === 0) {
        tangent.subVectors(line[Math.min(last, i + 1)], line[Math.max(0, i - 1)]).normalize()
        if (!i) across.set(0, 1, 0)
        if (Math.abs(across.dot(tangent)) > .99) {
          if (Math.abs(tangent.x) < .8) across.set(1, 0, 0)
          else across.set(0, 0, 1)
        }
        up.crossVectors(tangent, across).normalize()
        across.crossVectors(up, tangent)
      }
      const a = u * 2 * PI
      return line[i].clone().addScaledVector(across, cos(a) * radius).addScaledVector(up, sin(a) * radius)
    }, (u, v) => tint.clone().multiplyScalar(.96 + .09 * sin(4 * PI * u + v + this.phase)), true)
  }
}
