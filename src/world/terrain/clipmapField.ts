import * as T from 'three/webgpu'
import { Fn, If, cameraViewMatrix, clamp, float, modelWorldMatrix, positionGeometry, smoothstep, texture, uniform, vec2, vec3 } from 'three/tsl'
import { nearWeldedRock } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import type { GroundNode } from './material'
import { MORPH_START, MORPH_END } from './clipmapGrid'
import { MICRO_FLAG, MICRO_HEIGHT, MICRO_FADE_START, reliefExclusions, reliefProfile, reliefHarmonics } from './clipmapMicro'

// Two 10-bit octahedral normal coordinates and one smoothing flag fit exactly in a float.
const NORMAL_RANGE = 1024
export const SMOOTH_FLAG = NORMAL_RANGE * NORMAL_RANGE
export function packClipmap(data: TerrainData): Float32Array {
  const n = data.resolution - 1
  const rgba = new Float32Array(n * n * 4)
  const excluded = reliefExclusions(data)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const i = z * data.resolution + x, k = 4 * (z * n + x)
    rgba[k] = data.heights[i]
    rgba[k + 1] = data.volcanic[i]
    rgba[k + 2] = data.roadDist[i]
    const row = data.resolution
    const nx = data.heights[z*row+(x+n-1)%n] - data.heights[z*row+(x+1)%n]
    const nz = data.heights[((z+n-1)%n)*row+x] - data.heights[((z+1)%n)*row+x]
    const norm = Math.abs(nx) + 2*data.cell + Math.abs(nz)
    const halfScale = (0.5 / norm) * (NORMAL_RANGE - 1)
    const halfOffset = 0.5 * (NORMAL_RANGE - 1)
    const smooth = data.roadDist[i] > 20 && !nearWeldedRock(data, x*data.cell-data.size/2, z*data.cell-data.size/2)
    rgba[k + 3] = Math.round(halfOffset + nx * halfScale) + NORMAL_RANGE * Math.round(halfOffset + nz * halfScale) + (smooth ? SMOOTH_FLAG : 0)
    if (!smooth) {
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++)
        excluded[((z+j+n)%n)*n+(x+i+n)%n] = 1
    }
  }
  for (let i = 0; i < excluded.length; i++) if (!excluded[i]) rgba[4*i+3] += MICRO_FLAG
  return rgba
}

export class ClipmapField {
  readonly atlas = new T.DataTexture(new Float32Array(4), 1, 1, T.RGBAFormat, T.FloatType)
  readonly eye = uniform(new T.Vector2())
  readonly period = uniform(1)
  readonly invPeriod = uniform(1)
  readonly halfPeriod = uniform(0.5)
  readonly cell = uniform(4)
  readonly invCell = uniform(0.25)
  readonly halfTile = uniform(2)
  readonly smooth = uniform(0)
  readonly microGain = uniform(0)
  readonly finest = uniform(1)
  readonly sea = uniform(0)
  readonly profile = uniform(new T.Vector4())
  readonly harmonics = uniform(new T.Vector2())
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
    this.invPeriod.value = 1 / n
    this.halfPeriod.value = n * 0.5
    this.cell.value = data.cell
    this.invCell.value = 1 / data.cell
    this.halfTile.value = data.cell * n * 0.5
    this.profile.value.fromArray(reliefProfile(data.settings?.look ?? 0, data.size))
    this.harmonics.value.fromArray(reliefHarmonics(data.settings?.look ?? 0))
  }

  nodes() {
    const model: GroundNode = modelWorldMatrix
    const step = model.element(0).x
    const invStep = float(1).div(step)
    const origin = model.element(3).xz
    const grid = positionGeometry.xz
    const initial = grid.mul(step).add(origin)
    const delta = initial.sub(this.eye).abs().mul(invStep)
    // Both rows removed by a two-cell snap have already collapsed to the parent lattice.
    const morph = smoothstep(MORPH_START, MORPH_END, delta.x.max(delta.y))
    const odd = grid.sub(grid.mul(0.5).floor().mul(2))
    // The odd/odd vertex lies on the parent's anti-diagonal. Move along that edge.
    const collapse = vec2(odd.x.mul(float(1).sub(odd.y.mul(2))), odd.y)
    const morphed = grid.sub(collapse.mul(morph))
    const world: GroundNode = morphed.mul(step).add(origin)
    const clampedWorld = world.clamp(this.eye.sub(this.halfTile), this.eye.add(this.halfTile))
    const local = clampedWorld.sub(origin).mul(invStep)
    const at = clampedWorld.mul(this.invCell).add(this.halfPeriod)
    const ij = at.floor(), f = at.fract()
    const read = (x: number, z: number) => texture(this.atlas, ij.add(vec2(x + 0.5, z + 0.5)).mul(this.invPeriod)).level(float(0))
    const a = read(0, 0), b = read(1, 0), c = read(0, 1), d = read(1, 1)
    const low = f.x.add(f.y).lessThanEqual(1)
    const interpolate = (a: GroundNode, b: GroundNode, c: GroundNode, d: GroundNode): GroundNode =>
      low.select(a.add(b.sub(a).mul(f.x)).add(c.sub(a).mul(f.y)),
        d.add(c.sub(d).mul(float(1).sub(f.x))).add(b.sub(d).mul(float(1).sub(f.y))))
    const sample = interpolate(a,b,c,d)
    const unpackFlags = (p: GroundNode) => {
      const m = p.w.mul(1 / MICRO_FLAG).floor()
      const rem = p.w.sub(m.mul(MICRO_FLAG))
      const s = rem.mul(1 / SMOOTH_FLAG).floor()
      return { m, s, bits: rem.sub(s.mul(SMOOTH_FLAG)) }
    }
    const ua = unpackFlags(a), ub = unpackFlags(b), uc = unpackFlags(c), ud = unpackFlags(d)
    const smoothMask = interpolate(ua.s, ub.s, uc.s, ud.s)
    const cubic = (a: GroundNode, b: GroundNode, c: GroundNode, d: GroundNode, t: GroundNode) =>
      b.add(t.mul(0.5).mul(c.sub(a).add(t.mul(a.mul(2).sub(b.mul(5)).add(c.mul(4)).sub(d)
        .add(t.mul(b.sub(c).mul(3).add(d).sub(a)))))))
    const elevation = Fn(() => {
      const y = sample.x.toVar()
      If(this.smooth.greaterThan(0).and(step.lessThan(this.cell)).and(smoothMask.greaterThan(0.999)), () => {
        // Reuse the 4 centre texels (a, b, c, d) already fetched above: 12 fetches instead of 16 (-25%).
        const rM1 = cubic(read(-1, -1).r, read(0, -1).r, read(1, -1).r, read(2, -1).r, f.x)
        const r0 = cubic(read(-1, 0).r, a.r, b.r, read(2, 0).r, f.x)
        const r1 = cubic(read(-1, 1).r, c.r, d.r, read(2, 1).r, f.x)
        const r2 = cubic(read(-1, 2).r, read(0, 2).r, read(1, 2).r, read(2, 2).r, f.x)
        const surface = cubic(rM1, r0, r1, r2, f.y)
          .clamp(a.r.min(b.r).min(c.r).min(d.r), a.r.max(b.r).max(c.r).max(d.r))
        y.addAssign(clamp(surface.sub(sample.x), -0.01, 0.01))
      })
      return y
    })()
    const unpackNormal = (bits: GroundNode) => {
      const hi = bits.mul(1 / NORMAL_RANGE).floor()
      const lo = bits.sub(hi.mul(NORMAL_RANGE))
      const xz = vec2(lo, hi).mul(2 / (NORMAL_RANGE - 1)).sub(1)
      return vec3(xz.x, float(1).sub(xz.x.abs()).sub(xz.y.abs()).max(0), xz.y).normalize()
    }
    // Height and its two analytic slopes share the same phase and envelope.
    const micro = Fn(() => {
      const relief = vec3(0).toVar()
      If(this.microGain.greaterThan(0).and(step.equal(this.finest)), () => {
        const mask = interpolate(ua.m, ub.m, uc.m, ud.m)
        const range = float(1).sub(smoothstep(MICRO_FADE_START, MORPH_START, delta.x.max(delta.y)))
        const strength = mask.mul(range).mul(smoothstep(1, 4, sample.x.sub(this.sea))).mul(this.microGain).mul(MICRO_HEIGHT).toVar()
        // Skip all micro-relief trig on underwater, excluded, and outer-ring vertices.
        If(strength.greaterThan(1e-5), () => {
          const bend = clampedWorld.dot(this.profile.zw)
          const sinBend = bend.sin(), cosBend = bend.cos()
          const phase = clampedWorld.dot(this.profile.xy).add(sinBend.mul(1.5))
          const sinPhase = phase.sin(), cosPhase = phase.cos()
          // Exact double-angle identities replace sin(2*phase) and cos(2*phase) (-2 trig calls).
          const sin2Phase = sinPhase.mul(cosPhase).mul(2)
          const cos2Phase = cosPhase.mul(cosPhase).sub(sinPhase.mul(sinPhase))
          const second = this.harmonics.x, cross = this.harmonics.y
          const main = float(1).sub(second).sub(cross)
          const height = sinPhase.mul(main).add(sin2Phase.mul(second)).add(sinBend.mul(cross))
          const derivative = cosPhase.mul(main).add(cos2Phase.mul(second).mul(2))
          const slope = this.profile.xy.add(this.profile.zw.mul(cosBend.mul(1.5))).mul(derivative)
            .add(this.profile.zw.mul(cosBend.mul(cross)))
          relief.assign(vec3(float(height), slope.x, slope.y).mul(strength))
        })
      })
      return relief
    })()
    // Unpack only the 3 octahedral triangle corners used by the active diagonal (saves 1 normalize per vertex).
    const baseNormal = Fn(() => {
      const nb = unpackNormal(ub.bits), nc = unpackNormal(uc.bits)
      const out = vec3(0).toVar()
      If(low, () => {
        const na = unpackNormal(ua.bits)
        out.assign(na.add(nb.sub(na).mul(f.x)).add(nc.sub(na).mul(f.y)))
      }).Else(() => {
        const nd = unpackNormal(ud.bits)
        out.assign(nd.add(nc.sub(nd).mul(float(1).sub(f.x))).add(nb.sub(nd).mul(float(1).sub(f.y))))
      })
      return out
    })()
    const normal = baseNormal.sub(vec3(micro.y, 0, micro.z).mul(baseNormal.y)).normalize().toVarying()
    return {
      position: vec3(local.x, elevation.add(micro.x), local.y),
      volcanic: sample.y.toVarying(),
      road: sample.z.toVarying(),
      normal,
      viewNormal: vec3(normal).transformDirection(cameraViewMatrix),
    }
  }
}
