import * as T from 'three/webgpu'
import { Fn, If, cameraViewMatrix, clamp, float, mix, modelWorldMatrix, positionGeometry, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { nearWeldedRock } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import type { GroundNode } from './material'
import { RING_RADIUS } from './clipmapGrid'

/** Fourth channel allows smoothing only away from welded cave joints and road shoulders. */
export function packClipmap(data: TerrainData): Float32Array {
  const n = data.resolution - 1
  const rgba = new Float32Array(n * n * 4)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const i = z * data.resolution + x, k = 4 * (z * n + x)
    rgba[k] = data.heights[i]
    rgba[k + 1] = data.volcanic[i]
    rgba[k + 2] = data.roadDist[i]
    rgba[k + 3] = data.roadDist[i] > 20 && !nearWeldedRock(data, x * data.cell - data.size / 2, z * data.cell - data.size / 2) ? 1 : 0
  }
  return rgba
}

export class ClipmapField {
  readonly atlas = new T.DataTexture(new Float32Array(4), 1, 1, T.RGBAFormat, T.FloatType)
  readonly eye = uniform(new T.Vector2())
  readonly period = uniform(1)
  readonly cell = uniform(4)
  readonly smooth = uniform(0)
  constructor() {
    this.atlas.wrapS = this.atlas.wrapT = T.RepeatWrapping
    this.atlas.minFilter = this.atlas.magFilter = T.NearestFilter
  }
  update(data: TerrainData) {
    const n = data.resolution - 1
    if (this.atlas.image.width !== n) this.atlas.dispose()
    this.atlas.image = { data: packClipmap(data), width: n, height: n }
    this.atlas.needsUpdate = true
    this.period.value = n
    this.cell.value = data.cell
  }

  nodes() {
    const model: GroundNode = modelWorldMatrix
    const step = model.element(0).x
    const origin = model.element(3).xz
    const grid = positionGeometry.xz
    const initial = grid.mul(step).add(origin)
    const delta = initial.sub(this.eye).abs().div(step)
    // Both rows removed by a two-cell snap have already collapsed to the parent lattice.
    const morph = smoothstep(RING_RADIUS - 9, RING_RADIUS - 3, delta.x.max(delta.y))
    const odd = grid.sub(grid.div(2).floor().mul(2))
    // The odd/odd vertex lies on the parent's anti-diagonal. Move along that edge.
    const collapse = vec2(odd.x.mul(float(1).sub(odd.y.mul(2))), odd.y)
    const morphed = grid.sub(collapse.mul(morph))
    const halfTile = this.cell.mul(this.period).mul(0.5)
    const world: GroundNode = morphed.mul(step).add(origin)
    const local = world.clamp(this.eye.sub(halfTile), this.eye.add(halfTile)).sub(origin).div(step)
    const at = local.mul(step).add(origin).div(this.cell).add(this.period.mul(0.5))
    const ij = at.floor(), f = at.fract()
    const read = (x: number, z: number) => texture(this.atlas, ij.add(vec2(x + 0.5, z + 0.5)).div(this.period)).level(float(0))
    const a = read(0, 0), b = read(1, 0), c = read(0, 1), d = read(1, 1)
    const low = f.x.add(f.y).lessThanEqual(1)
    const sample = low.select(a.add(b.sub(a).mul(f.x)).add(c.sub(a).mul(f.y)),
      d.add(c.sub(d).mul(float(1).sub(f.x))).add(b.sub(d).mul(float(1).sub(f.y))))
    const cubic = (a: GroundNode, b: GroundNode, c: GroundNode, d: GroundNode, t: GroundNode) =>
      b.add(t.mul(0.5).mul(c.sub(a).add(t.mul(a.mul(2).sub(b.mul(5)).add(c.mul(4)).sub(d)
        .add(t.mul(b.sub(c).mul(3).add(d).sub(a)))))))
    const elevation = Fn(() => {
      const y = sample.x.toVar()
      If(this.smooth.greaterThan(0).and(step.lessThan(this.cell)).and(sample.w.greaterThan(0.999)), () => {
        const row = (z: number) => cubic(read(-1,z).r, read(0,z).r, read(1,z).r, read(2,z).r, f.x)
        const surface = cubic(row(-1), row(0), row(1), row(2), f.y)
          .clamp(a.r.min(b.r).min(c.r).min(d.r), a.r.max(b.r).max(c.r).max(d.r))
        y.addAssign(clamp(surface.sub(sample.x), -0.01, 0.01))
      })
      return y
    })()
    const dx = mix(b.r.sub(a.r), d.r.sub(c.r), f.y)
    const dz = mix(c.r.sub(a.r), d.r.sub(b.r), f.x)
    const normal = vec3(dx.negate(), this.cell, dz.negate()).normalize().toVarying()
    return {
      position: vec3(local.x, elevation, local.y),
      volcanic: sample.y.toVarying(),
      road: sample.z.toVarying(),
      normal,
      viewNormal: vec3(normal).transformDirection(cameraViewMatrix),
    }
  }
}

