/**
 * Scorches where gear struck solid ground: a ragged blob lying on the surface that glows at
 * its rim while hot, cools to a faint, patchy mark (fx.impact.scorchDark), then fades. A bounded pool; a busy scene reuses the
 * oldest. The CPU writes a mark once, when it is made; its age, shape and colour are worked
 * out on the GPU from its birth time. An idle pool stays hidden.
 *
 * Blended as premultiplied light over a darkening: out = glow + under * (1 - darkness), so one
 * pass both burns the ground and lights it.
 */
import * as T from 'three/webgpu'
import { Fn, If, atan, attribute, exp, float, mix, positionLocal, positionView, positionWorld, smoothstep, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { fastNoise3 as mx_noise_float } from '../../core/shaderF16'
import { impactScorchDark } from './params'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { BURROW_BANK, BURROW_EARTH, burrowShade } from '../../world/terrain/burrowShade'
import { nightIblLevelU } from '../../world/terrain/caves/skyAccessNodes'
import { markRange } from '../../fx/updateRanges'

type N = any // TSL's arithmetic nodes are dynamically typed.
const UP = new T.Vector3(0, 0, 1)
export const SCORCH_CAPACITY = 32

const hermite = (x: N, e0: N | number, invSpan: number): T.Node<'float'> => {
  const scaled = e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)
  const t = scaled.clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: N | number, invSpan: number): T.Node<'float'> => {
  const t = float(e1).sub(x).mul(invSpan).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}

interface MarkOptions {
  scene?: T.Scene
  dark?: { value: number }
  name?: string
  burrows?: { lamp: T.Vector3; sun: T.Vector3; capacity: number }
}

// Gear and burrows share a pipeline. Keep both pools on the same graph
// across world changes, whichever of them was created first.
interface WorldMarks { burrows: boolean; pools: Set<ScorchMarks> }
const worlds = new WeakMap<T.Scene, WorldMarks>()

export class ScorchMarks {
  private readonly world?: WorldMarks
  readonly mesh: T.InstancedMesh
  readonly beyond: T.InstancedMesh
  readonly clock = uniform(0)
  /** How many of the pool's slots are used: fewer at lower quality, 0 for none. */
  limit = SCORCH_CAPACITY
  protected readonly state: T.InstancedBufferAttribute
  protected readonly glow: T.InstancedBufferAttribute
  private next = 0
  private used = 0
  private maxExpiry = -Infinity
  private readonly place = new T.Object3D()
  private readonly turn = new T.Quaternion()
  private readonly detachHalf: () => void

  constructor(private readonly options: MarkOptions = {}) {
    if (options.scene) {
      const world = worlds.get(options.scene) ?? { burrows: false, pools: new Set<ScorchMarks>() }
      worlds.set(options.scene, world)
      world.pools.add(this)
      this.world = world
    }
    const capacity = options.burrows?.capacity ?? SCORCH_CAPACITY
    const g = new T.PlaneGeometry(1, 1)
    this.state = new T.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(T.StreamDrawUsage)
    this.glow = new T.InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(T.StreamDrawUsage)
    for (let i = 0; i < capacity; i++) this.state.setXYZW(i, -1e4, 1, 0, 0)
    g.setAttribute('scorchState', this.state); g.setAttribute('scorchGlow', this.glow)
    const mat = this.makeMaterial(this.world?.burrows ?? !!options.burrows)
    this.mesh = new T.InstancedMesh(g, mat, capacity)
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2; this.mesh.count = 0
    this.mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    const hidden = new T.Matrix4().makeScale(0, 0, 0)
    for (let i = 0; i < capacity; i++) this.mesh.setMatrixAt(i, hidden)
    this.beyond = new T.InstancedMesh(g, mat, capacity)
    this.beyond.instanceMatrix = this.mesh.instanceMatrix; this.beyond.count = 0
    this.mesh.visible = false
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 2)
  }

  // Returning to the same habitat can mean a fresh material after disposal.
  get materialId(): number { return (this.mesh.material as T.Material).id }

  get burrowsPrepared(): boolean { return this.world?.burrows ?? !!this.options.burrows }

  /** Only switch the shared graph at covered entry, never on a live setting change. */
  setCrabHabitat(active: boolean): void {
    if (!this.world || this.world.burrows === active) return
    this.world.burrows = active
    for (const pool of this.world.pools) {
      const previous = pool.mesh.material as T.Material
      pool.mesh.material = pool.beyond.material = pool.makeMaterial(active)
      previous.dispose()
    }
  }

  private makeMaterial(withCrabs: boolean): T.MeshBasicNodeMaterial {
    const { options } = this
    const darkSource = options.dark ?? impactScorchDark
    const label = options.name ?? 'gear scorch'
    const burrow = withCrabs ? uniform(options.burrows ? 1 : 0).greaterThan(.5) : null
    const s: N = attribute('scorchState', 'vec4') // birth, life, seed, darkness
    const age: N = this.clock.sub(s.x).toVar(), life: N = s.y.max(0.1).toVar()
    const liveBool: N = age.greaterThanEqual(0).and(age.lessThan(life)).toVar()
    const liveScorch = burrow ? burrow.not().and(liveBool) : liveBool
    // Guard heat exp() behind live && age < 1.8 s (exp(-12) < 6.2e-6) and guard view length sqrt behind live.
    const heat: N = Fn(() => {
      const h = float(0).toVar()
      If(liveScorch.and(age.lessThan(1.8)), () => { h.assign(exp(age.mul(-1 / 0.15))) })
      return h
    })()
    const fade: N = Fn(() => {
      const f = float(0).toVar()
      // Skip smoothstep division and rise Hermite on expired scorch ring slots.
      If(liveBool, () => {
        const lifeStart = life.mul(0.55).toVar()
        const env = float(1).toVar()
        If(age.lessThan(0.08), () => { env.mulAssign(hermite(age, 0, 12.5)) })
        If(age.greaterThan(lifeStart), () => { env.mulAssign(float(1).sub(smoothstep(lifeStart, life, age))) })
        f.assign(env.mul(burrow ? burrow.select(1, s.w) : s.w))
      })
      return f
    })()
    const dark: N = uniform(darkSource.value).onFrameUpdate(() => darkSource.value)
    const closeGrain: N = Fn(() => {
      const f = float(0).toVar()
      If(liveScorch, () => {
        const d2 = positionView.dot(positionView).toVar()
        If(d2.lessThan(6400), () => {
          If(d2.greaterThan(1600), () => {
            f.assign(invHermite(d2.sqrt(), 80, 1 / 40))
          }).Else(() => {
            f.assign(1)
          })
        })
      })
      return f
    })()
    // Carry per-instance life/heat/darkness and close-grain fade in one vec4 varying so expired
    // scorches and outer quad corners skip atan, 3 sines, 2 simplex noises, and exp per fragment.
    const heatV: N = heat.toVar()
    const lamp = burrow && uniform(options.burrows?.lamp ?? new T.Vector3())
    const sun = burrow && uniform(options.burrows?.sun ?? new T.Vector3())
    // Carry sky fill and the high sun in the unused grain channel for burrows.
    const grain = burrow && lamp && sun
      ? burrow.select(nightIblLevelU.mul(smoothstep(.35, .9, sun.y).mul(.6).add(.4)), closeGrain)
      : closeGrain
    const vScorch: N = vec4(heatV, fade.mul(dark), grain, s.z).toVarying('vScorch')
    // Burrow slots use the glow triplet for centre XZ and the fourth corner's
    // height correction. The radius replaces per-impact darkness in state.w.
    const detail: N = attribute('scorchGlow', 'vec3')
    const vHole = burrow && lamp && sun && Fn(() => {
      const result = vec4(0).toVar()
      If(burrow.and(liveBool), () => {
        const p = positionLocal.xz.sub(detail.xy)
        const toLamp = lamp.xy.sub(detail.xy).toVar()
        const fromCar = toLamp.div(toLamp.length().max(.001))
        const fromSun = sun.xz.div(sun.xz.length().max(.01))
        const light = mix(fromSun, fromCar, lamp.z.mul(float(1).sub(smoothstep(12, 30, toLamp.length()))))
        const angle = s.z.mul(Math.PI * 2)
        const axis = vec2(angle.cos(), angle.sin())
        const side = vec2(axis.y.negate(), axis.x)
        result.assign(vec4(p.dot(axis).div(s.w), p.dot(side).div(s.w), light.dot(axis), light.dot(side)))
      })
      return result
    })().toVarying('vBurrow')
    const vGlow: N = Fn(() => {
      const c = vec3(0, 0, 0).toVar()
      If(liveScorch.and(heatV.greaterThan(0.001)), () => {
        c.assign(detail.mul(hotExposureNode()))
      })
      return c
    })().toVarying('vScorchGlow')
    // Collapse expired scorch ring slots to zero area at the vertex stage so mixed-age pools rasterize 0 pixels for dead marks.
    const collapsedPos: N = positionLocal.mul(liveBool.select(float(1), float(0)))
    const makeMaterial = (half: 'near' | 'far' | 'auto') => {
      const m = new T.MeshBasicNodeMaterial({ name: half === 'far' ? `${label} beyond water` : label, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
      m.positionNode = collapsedPos
      if (burrow) {
        const lift: N = detail.z.mul(uv().x).mul(float(1).sub(uv().y))
        m.positionNode = collapsedPos.add(vec3(0, burrow.select(lift, 0), 0))
      }
      m.blending = T.CustomBlending; m.blendSrc = T.OneFactor; m.blendDst = T.OneMinusSrcAlphaFactor
      // Guard 10-wave-sine waterHalfWeight, atan, 3 sines, 2 simplex noises, and exp behind active
      // scorch life and inscribed disc (rSq < 1.0) so outer corners and expired slots skip all math.
      const halfShaped: N = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const pv: N = uv().mul(2).sub(1).toVar()
        const r2v: N = pv.dot(pv).toVar()
        const hotOrDark = vScorch.x.add(vScorch.y).greaterThan(0.001).and(r2v.lessThan(1.0))
        const scorch = () => {
          const hw = waterHalfWeight(positionWorld, half).toVar()
          If(hw.greaterThan(0.001), () => {
            const r: N = r2v.sqrt().toVar()
            const a: N = atan(pv.y, pv.x.add(1e-6)).toVar()
            const seed: N = vScorch.w
            const ground: N = positionWorld.xz.add(seed.mul(37)).toVar()
            const coarse: N = mx_noise_float(ground.mul(1.3)).toVar()
            const fine: N = float(0).toVar()
            const fineW: N = vScorch.z.toVar()
            If(fineW.greaterThan(0.001), () => {
              fine.assign(mx_noise_float(ground.mul(5.5)).mul(fineW))
            })
            const edge: N = float(0.36).add(a.mul(5).add(seed.mul(6.28)).sin().mul(0.03)).add(a.mul(11).add(seed.mul(17)).sin().mul(0.015))
              .add(coarse.mul(0.09)).add(fine.mul(0.035)).toVar()
            const edgePlus: N = edge.add(0.04).toVar()
            const soft: N = float(0).toVar()
            If(r.lessThan(edgePlus), () => {
              If(r.greaterThan(edge.sub(0.30)), () => {
                soft.assign(invHermite(r, edgePlus, 1 / 0.34))
              }).Else(() => {
                soft.assign(1)
              })
            })
            const rim: N = float(0).toVar()
            If(vScorch.x.greaterThan(0.001), () => {
              const band: N = r.sub(edge.sub(0.04)).mul(1 / 0.035).toVar()
              const bandSq: N = band.mul(band).toVar()
              // exp(-12) < 6.2e-6: skip exp() outside the thin glowing scorch rim band.
              If(bandSq.lessThan(12.0), () => { rim.assign(exp(bandSq.negate())) })
            })
            // 16th power as 4 squarings instead of pow(16) log2/exp2 per pixel; skip sin() and squarings outside the ray band.
            const rays: N = float(0).toVar()
            If(vScorch.y.greaterThan(0.001).and(r.greaterThan(edge.sub(0.1))).and(r.lessThan(edge.add(0.5))), () => {
              const rSin: N = a.mul(6.5).add(seed.mul(20)).sin().abs().toVar()
              const r2: N = rSin.mul(rSin).toVar(), r4: N = r2.mul(r2).toVar(), r8: N = r4.mul(r4).toVar(), r16: N = r8.mul(r8)
              // Rise [edge - 0.1, edge] and fall [edge, edge + 0.5] meet at edge without overlapping.
              const rayEnv = float(0).toVar()
              If(r.lessThan(edge), () => {
                rayEnv.assign(hermite(r, edge.sub(0.1), 10))
              }).Else(() => {
                rayEnv.assign(invHermite(r, edge.add(0.5), 2))
              })
              rays.assign(r16.mul(rayEnv))
            })
            const inside: N = float(0).toVar()
            const patchy: N = float(0).toVar()
            If(soft.greaterThan(0.001).or(rays.greaterThan(0.001)), () => {
              const pNoise: N = fine.mul(0.7).add(coarse.mul(0.5)).toVar()
              const pH = float(0).toVar()
              If(pNoise.greaterThan(-0.55), () => {
                If(pNoise.lessThan(0.65), () => { pH.assign(hermite(pNoise, -0.55, 1 / 1.2)) })
                  .Else(() => { pH.assign(1) })
              })
              patchy.assign(pH.mul(0.75).add(0.25))
              // Skip smoothstep(0, edge, r) division on outer half of scorch quad where soft == 0 or r >= edge.
              If(soft.greaterThan(0.001), () => {
                const core = float(0.55).toVar()
                If(r.lessThan(edge), () => {
                  core.assign(float(1).sub(smoothstep(0, edge, r).mul(0.45)))
                })
                inside.assign(soft.mul(patchy).mul(core))
              })
            })
            const col: N = vGlow.mul(vScorch.x.mul(rim.mul(2.4))).mul(hw)
            const op: N = inside.max(rays.mul(0.4).mul(patchy)).mul(vScorch.y).mul(hw)
            out.assign(vec4(col, op))
          })
        }
        if (burrow && vHole) {
          If(burrow, () => {
            const depth = burrowShade(vHole.xy, vHole.zw, vScorch.w).toVar()
            // Leave the lit ground and its grain visible even in the deepest recess.
            const cover = depth.mul(.78).mul(vScorch.y).mul(waterHalfWeight(positionWorld, half)).toVar()
            const earth = mix(vec3(...BURROW_BANK), vec3(...BURROW_EARTH), depth)
            out.assign(vec4(earth.mul(vScorch.z).mul(cover), cover))
          }).ElseIf(hotOrDark, scorch)
        } else If(hotOrDark, scorch)
        return out
      })().toVar()
      m.colorNode = halfShaped.xyz
      m.opacityNode = halfShaped.w
      // Match the terrain's per-pixel air. The shared fog hook weights inscatter
      // by coverage for One / OneMinusSrcAlpha. Keep the gear path unchanged.
      m.fog = withCrabs
      if (burrow) {
        m.userData.airVolume = false
        m.userData.fogScaleNode = burrow.select(1, 0)
      }
      return m
    }
    return makeMaterial('auto')
  }

  /** Immediately expire and hide every scorch mark (for world changes or resets). */
  clear(): void {
    const prev = this.used
    this.used = 0
    this.next = 0
    this.maxExpiry = -Infinity
    this.mesh.count = 0
    this.beyond.count = 0
    this.mesh.visible = false
    if (prev > 0) {
      for (let i = 0; i < prev; i++) this.state.setXYZW(i, -1e4, 1, 0, 0)
      this.state.clearUpdateRanges()
      this.state.addUpdateRange(0, prev * 4)
      this.state.needsUpdate = true
    }
  }

  /** Retire marks as impact time advances, so a covered draw can exercise an empty pool. */
  update(clock: number): void {
    this.clock.value = clock
    if (this.used > 0 && clock > this.maxExpiry) {
      this.used = 0; this.next = 0
      this.mesh.count = 0; this.beyond.count = 0
      this.mesh.visible = false
    }
  }

  /** A scorch at `at`, lying on unit `normal`, `size` m across, lasting `life` s, glowing `glow`. */
  emit(at: T.Vector3, normal: T.Vector3, size: number, life: number, glow: T.Color, darkness: number, seed: number): void {
    if (this.limit <= 0 || !Number.isFinite(life) || !(life > 0) || !Number.isFinite(size) || !(size > 0)) return
    if (!Number.isFinite(at.x + at.y + at.z) || !Number.isFinite(darkness) || !Number.isFinite(seed)) return
    const nLenSq = normal.x * normal.x + normal.y * normal.y + normal.z * normal.z
    if (!Number.isFinite(nLenSq) || nLenSq < 1e-8) return
    const invN = Math.abs(nLenSq - 1) > 1e-4 ? 1 / Math.sqrt(nLenSq) : 1
    const nx = normal.x * invN, ny = normal.y * invN, nz = normal.z * invN
    const cap = Math.min(this.limit, SCORCH_CAPACITY)
    // Reclaim expired pool slots so a new burst draws only active instances instead of a stale full pool.
    if (this.used > 0 && this.clock.value > this.maxExpiry) {
      this.used = 0; this.next = 0
    }
    const i = this.next % cap; this.next = i + 1
    if (i + 1 > this.used) this.used = i + 1
    const expiry = this.clock.value + life
    if (expiry > this.maxExpiry) this.maxExpiry = expiry
    const liveCount = Math.min(this.used, cap)
    this.mesh.count = liveCount; this.beyond.count = liveCount
    if (!this.mesh.visible) this.mesh.visible = true
    this.place.position.set(at.x + nx * 0.04, at.y + ny * 0.04, at.z + nz * 0.04)
    this.place.quaternion.setFromUnitVectors(UP, this.place.up.set(nx, ny, nz)).multiply(this.turn.setFromAxisAngle(UP, seed * Math.PI * 2))
    this.place.up.set(0, 1, 0)
    this.place.scale.setScalar(size); this.place.updateMatrix()
    this.mesh.setMatrixAt(i, this.place.matrix); markRange(this.mesh.instanceMatrix, i * 16, 16); this.mesh.instanceMatrix.needsUpdate = true
    this.state.setXYZW(i, this.clock.value, life, seed, darkness); markRange(this.state, i * 4, 4); this.state.needsUpdate = true
    this.glow.setXYZ(i, glow.r, glow.g, glow.b); markRange(this.glow, i * 3, 3); this.glow.needsUpdate = true
  }

  /** Carry the marks across a world seam. */
  shift(dx: number, dz: number): void {
    if (this.used === 0 || this.clock.value > this.maxExpiry) return
    const arr = this.mesh.instanceMatrix.array as Float32Array
    for (let i = 0; i < this.used; i++) {
      const o = i * 16
      arr[o + 12] += dx; arr[o + 14] += dz
    }
    this.mesh.instanceMatrix.clearUpdateRanges()
    this.mesh.instanceMatrix.addUpdateRange(0, this.used * 16)
    this.mesh.instanceMatrix.needsUpdate = true
  }

  dispose(): void {
    this.world?.pools.delete(this)
    this.detachHalf()
    this.beyond.dispose()
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    ;(this.mesh.material as T.Material).dispose()
  }
}
