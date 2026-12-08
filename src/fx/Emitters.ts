import type { Node } from 'three/webgpu'
import { AdditiveBlending, Color, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial, NormalBlending, PlaneGeometry, Scene, SpriteNodeMaterial, Vector2 } from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, float, floor, fract, mix, renderGroup, select, sin, smoothstep, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl'
import type { System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { PARTICLE_SHARES, flameBody, flameHeight, flameTurbulence, particleBudget, windX, windZ } from './params'
import { applyFireBlend, fireNoise, fireRamp, uprightQuad } from '../vehicles/effects/sprites'
import { fireLookNodes, flameWisp, wispOutput } from './material'
import { hotExposureNode } from '../vehicles/skins/hotExposure'
import { windDrift } from '../world/weather'
import { retire } from '../core/retire'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
export type VentKind = 'flame' | 'embers' | 'smoke'
export interface VentOptions { kind: VentKind; radius: number; height: number; intensity: number }
interface Vent extends VentOptions { x: number; y: number; z: number; birth: number }
type VentMaterial = SpriteNodeMaterial | MeshBasicNodeMaterial
/** Stable integer hash for repeatable particle placement, independent of frame rate. */
function seed(i: number) { let n = Math.imul(i + 1, 0x45d9f3b); n = Math.imul(n ^ n >>> 16, 0x45d9f3b); return ((n ^ n >>> 16) >>> 0) / 4294967296 }
const hermite = (x: Node<'float'>, lo: number | Node<'float'>, invSpan: number | Node<'float'>): Node<'float'> => {
  if (typeof lo === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(lo, lo + 1 / invSpan, x)
  const shifted = lo === 0 ? x : x.sub(lo)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: Node<'float'>, lo: number | Node<'float'>, invSpan: number | Node<'float'>): Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))
export class Emitters implements System {
  private readonly vents: Vent[] = []
  private readonly materials = new Map<VentKind, VentMaterial>()
  private readonly meshes: Mesh<InstancedBufferGeometry, VentMaterial>[] = []
  // Set once a frame in update and read by every vent draw: one write a pass, not one a draw.
  private readonly clock = uniform(0).setGroup(renderGroup)
  private readonly wind = uniform(new Vector2()).setGroup(renderGroup)
  private readonly tall = uniform(1)
  private readonly turbulence = uniform(1)
  private readonly body = uniform(0.85)
  private dirty = false
  private budget = -1
  /** At most 48 particles per vent, 2400 globally by default, and three draws. */
  particleCount = 0
  get ventCount() { return this.vents.length }
  constructor(private readonly scene: Scene) {}
  addVent(position: { x: number; y: number; z: number }, options: VentOptions) {
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z) ||
        !Number.isFinite(options.radius) || !Number.isFinite(options.height) || !Number.isFinite(options.intensity)) throw new Error('Vent values must be finite')
    if (options.radius <= 0 || options.height <= 0 || options.intensity < 0) throw new Error('Invalid vent dimensions')
    this.vents.push({ ...options, ...position, birth: this.clock.value }); this.dirty = true; this.cachedNear = null; this.lastNearX = NaN
  }
  private release() {
    for (const mesh of this.meshes) { unregisterAcrossWater(mesh); this.scene.remove(mesh); mesh.geometry.dispose(); retire(mesh) }
    this.meshes.length = 0; this.particleCount = 0
  }
  clear() { this.vents.length = 0; this.release(); this.dirty = false; this.cachedNear = null; this.lastNearX = NaN }
  private rebuild(budget: number) {
    this.release()
    this.budget = budget
    // Equal allocation avoids starving late vents when the budget is reduced on phones.
    const perVent = Math.min(48, Math.floor(this.budget / Math.max(1, this.vents.length)))
    for (const kind of ['flame', 'embers', 'smoke'] as const) {
      let activeVents = 0
      for (let vi = 0; vi < this.vents.length; vi++) {
        const vent = this.vents[vi]
        if (vent.kind === kind && vent.intensity !== 0) activeVents++
      }
      const count = activeVents * perVent
      if (!count) continue
      const origins = new Float32Array(count * 3)
      const settings = new Float32Array(count * 4)
      const seeds = new Float32Array(count * 2)
      let o3 = 0, o4 = 0, o2 = 0
      for (let index = 0; index < this.vents.length; index++) {
        const vent = this.vents[index]
        if (vent.kind !== kind || vent.intensity === 0) continue
        const intensity = Math.min(vent.intensity, 4)
        const baseSeed = index * 48
        for (let i = 0; i < perVent; i++) {
          origins[o3++] = vent.x; origins[o3++] = vent.y; origins[o3++] = vent.z
          settings[o4++] = vent.radius; settings[o4++] = vent.height; settings[o4++] = intensity; settings[o4++] = vent.birth
          seeds[o2++] = seed(baseSeed + i); seeds[o2++] = seed(baseSeed + i + 10007)
        }
      }
      const plane = new PlaneGeometry(1, 1)
      // Flames stand on their lower edge (sprites.ts uprightQuad); embers and smoke are centred sprites.
      if (kind === 'flame') plane.translate(0, 0.5, 0)
      const geometry = new InstancedBufferGeometry().copy(plane as unknown as InstancedBufferGeometry)
      plane.dispose(); geometry.instanceCount = count
      geometry.setAttribute('ventOrigin', new InstancedBufferAttribute(origins, 3))
      geometry.setAttribute('ventSettings', new InstancedBufferAttribute(settings, 4))
      geometry.setAttribute('particleSeed', new InstancedBufferAttribute(seeds, 2))
      const material = this.material(kind)
      const mesh = new Mesh(geometry, material)
      // The vertex shader moves particles outside the base quad's CPU bounds.
      mesh.name = `lava-vent-${kind}`
      mesh.frustumCulled = false; mesh.renderOrder = kind === 'smoke' ? 2 : 1
      registerAcrossWater(mesh, 'above')
      this.scene.add(mesh); this.meshes.push(mesh); this.particleCount += count
    }
    this.dirty = false
  }
  /**
   * One material per kind, shared by every vent of that kind (issue 160: vents were stacks of
   * plain discs in one orange). All motion is worked out in the vertex shader from a particle's
   * two seeds and its vent's settings; nothing uploads after a rebuild.
   *
   *  - flame: a column of fire built from thin layers (issue 210; material.ts flameWisp). A third
   *    of a vent's particles are wisps standing on the vent, growing, breathing and dying back;
   *    the rest have left the fire and rise, thinning and cooling to crimson as they go. No layer
   *    is a shape on its own: each adds a little light and the fire is where they overlap.
   *  - embers: a fountain of pinpoints. Most are thrown up and fall back in arcs; the rest catch
   *    the heat and climb the whole height, wandering. They cool from yellow white to dull red.
   *  - smoke: thin veils that swell and fade as they rise, lit orange from below.
   *
   * The fire look (params.ts FIRE_LOOKS) sets the proportions, light and ember size of all three.
   */
  private material(kind: VentKind): VentMaterial {
    const cached = this.materials.get(kind)
    if (cached) return cached
    const origin = attribute('ventOrigin', 'vec3'), config = attribute('ventSettings', 'vec4'), random = attribute('particleSeed', 'vec2')
    const hot = hotExposureNode(), L = fireLookNodes()
    let material: VentMaterial
    if (kind === 'flame') {
      const standing = random.y.lessThan(0.34).toVar()
      const lifetime = select(standing, float(2.2).add(random.x.mul(1.4)), float(1.1).add(random.x.mul(0.9))).toVar()
      const phase = this.clock.sub(config.w).div(lifetime).add(random.x.mul(5.7)).toVar()
      const age = fract(phase).toVar(), turn = floor(phase).toVar()
      // A new place on the vent each life.
      const own = fract(sin(vec2(turn.mul(12.9898).add(random.x.mul(78.233)), turn.mul(39.346).add(random.y.mul(11.135)))).mul(43758.5453)).toVar()
      const angle = own.x.mul(Math.PI * 2).toVar(), reach = config.x.mul(own.y.sqrt()).mul(select(standing, float(0.75), float(0.55))).toVar()
      const tall = this.tall.mul(config.y).mul(L.height).toVar()
      // Licks leave the body of the fire fast and slow as they cool.
      const rem = float(1).sub(age).toVar()
      const climb = select(standing, float(0), float(1).sub(rem.mul(rem)).mul(tall).mul(0.62).add(tall.mul(0.12)))
      const drift = this.wind.mul(age).mul(lifetime).mul(select(standing, float(0), float(0.16))).toVar()
      const base = origin.add(vec3(angle.cos().mul(reach).add(drift.x), climb, angle.sin().mul(reach).add(drift.y))).toVar()
      // Collapse camera-clipped (<= 2.5 m) and faded-out vent flame quads to a zero-area point before
      // evaluating grow/die Hermites, breathe/lean sines, and uprightQuad billboard geometry.
      const flameVert = Fn(() => {
        const outPos = base.toVar()
        const outStr = float(0).toVar()
        const camDelta = base.sub(cameraPosition).toVar()
        const camD2 = camDelta.dot(camDelta).toVar()
        If(camD2.greaterThan(6.25), () => {
          const clear = float(1).toVar()
          If(camD2.lessThan(81.0), () => { clear.assign(hermite(camD2.sqrt(), 2.5, 1 / 6.5)) })
          // grow [0, 0.2/0.12] and die [0.7/0.45, 1.0] never overlap: skip both Hermites across middle life.
          const grow = float(1).toVar(), die = float(1).toVar()
          If(standing, () => {
            If(age.lessThan(0.2), () => { grow.assign(hermite(age, 0, 5)) })
              .ElseIf(age.greaterThan(0.7), () => { die.assign(invHermite(age, 0.7, 1 / 0.3)) })
          }).Else(() => {
            If(age.lessThan(0.12), () => { grow.assign(hermite(age, 0, 1 / 0.12)) })
              .ElseIf(age.greaterThan(0.45), () => { die.assign(invHermite(age, 0.45, 1 / 0.55)) })
          })
          const str = grow.mul(die).mul(clear).mul(config.z.min(1.5)).mul(0.7).toVar()
          If(str.greaterThan(0.001), () => {
            const width = config.x.mul(select(standing, float(1.5).add(own.y.mul(1.1)), float(0.85).sub(age.mul(0.2)))).mul(L.width.mul(0.6)).toVar()
            // Skip standing breathe sin() on the ~66% rising lick particles.
            const height = float(0).toVar()
            If(standing, () => {
              const breathe = sin(this.clock.mul(float(2.6).add(random.x.mul(2))).add(random.y.mul(40))).mul(0.1).add(0.95)
              height.assign(tall.mul(float(0.34).add(own.x.mul(0.3))).mul(grow.mul(0.7).add(0.3)).mul(breathe))
            }).Else(() => {
              height.assign(width.mul(float(1.5).sub(age.mul(0.3))).mul(L.aspect))
            })
            const lean = this.wind.mul(height).mul(0.035).add(vec2(sin(this.clock.mul(1.3).add(random.x.mul(50))), sin(this.clock.mul(1.1).add(random.y.mul(50)))).mul(height.mul(0.05)))
            outPos.assign(uprightQuad(base, width, height, lean))
            outStr.assign(str)
          })
        })
        return vec4(outPos, outStr)
      })().toVar()
      const flame = new MeshBasicNodeMaterial({ side: DoubleSide, forceSinglePass: true })
      applyFireBlend(flame)
      flame.fog = false
      flame.positionNode = flameVert.xyz
      const flow = this.clock.mul(float(1.9).add(random.x.mul(1.1))).add(random.y.mul(23))
      const vFlame = varying(vec4(own.x, own.y, flow, standing.select(0, 1)))
      // Pack cooling factor, wisp strength, and exposure into one vertex varying.
      const vFlameMeta = varying(vec3(
        select(standing, float(1), float(0.82).sub(age.mul(0.45))),
        flameVert.w,
        hot,
      ))
      // Skip all 5 flameWisp fireNoise() calls and pow()/exp() on faded-out or camera-clipped vent quads.
      const lit = Fn(() => {
        const res = vec4(0, 0, 0, 0).toVar()
        const str = vFlameMeta.y.toVar()
        If(str.greaterThan(0.001), () => {
          const shape = flameWisp(vec2(uv().x.mul(2).sub(1), uv().y), vFlame.xy, vFlame.z, this.turbulence, float(0), vFlame.w)
          const cooled = { ...shape, heat: shape.heat.mul(vFlameMeta.x) }
          const out = wispOutput(cooled, str, this.body)
          res.assign(vec4(out.rgb, out.alpha))
        })
        return res
      })().toVar()
      flame.colorNode = lit.xyz.mul(vFlameMeta.z)
      flame.opacityNode = lit.w
      material = flame
    } else if (kind === 'embers') {
      const thrown = random.y.lessThan(0.6).toVar()
      const lifetime = select(thrown, float(1.2).add(random.x.mul(1.2)), float(3).add(random.x.mul(2))).toVar()
      const phase = this.clock.sub(config.w).div(lifetime).add(random.x.mul(5.7)).toVar()
      const age = fract(phase).toVar(), turn = floor(phase).toVar(), seconds = age.mul(lifetime).toVar()
      const own = fract(sin(vec2(turn.mul(12.9898).add(random.x.mul(78.233)), turn.mul(39.346).add(random.y.mul(11.135)))).mul(43758.5453)).toVar()
      const angle = own.x.mul(Math.PI * 2).toVar()
      const tall = this.tall.mul(config.y).toVar()
      // Thrown (60%) vs floating (40%) embers: branch so thrown skips pow(1.7) + 2x sin wander,
      // and floating skips launch sqrt + parabolic arc.
      const emberPos = Fn(() => {
        const yOff = float(0).toVar()
        const out = float(0).toVar()
        const driftScale = float(0.25).toVar()
        const wander = vec2(0, 0).toVar()
        If(thrown, () => {
          const launch = tall.mul(float(0.2).add(own.y.mul(0.32))).mul(19.6).sqrt()
          yOff.assign(seconds.mul(launch).sub(seconds.mul(seconds).mul(4.9)).max(0))
          out.assign(seconds.mul(float(0.6).add(own.y.mul(1.6))))
        }).Else(() => {
          yOff.assign(float(1).sub(float(1).sub(age).pow(1.7)).mul(tall).mul(float(0.6).add(own.y.mul(0.5))))
          out.assign(age.mul(config.x).mul(1.5))
          driftScale.assign(0.9)
          wander.assign(vec2(sin(this.clock.mul(1.7).add(random.x.mul(40))), sin(this.clock.mul(1.3).add(random.y.mul(40)))).mul(age))
        })
        const drift = this.wind.mul(seconds).mul(driftScale).toVar()
        const reach = config.x.mul(own.y.sqrt()).mul(0.6).add(out).toVar()
        return origin.add(vec3(angle.cos().mul(reach).add(drift.x).add(wander.x), yOff, angle.sin().mul(reach).add(drift.y).add(wander.y)))
      })()
      const sprite = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending })
      sprite.fog = false
      sprite.positionNode = emberPos
      // Hoist per-ember lifetime/age/flicker sin(), opacity, and 5-stop fireRamp() into one vec4 varying.
      const emberOp = Fn(() => {
        const f = float(1).toVar()
        If(age.lessThan(0.06), () => { f.assign(hermite(age, 0, 1 / 0.06)) })
          .ElseIf(age.greaterThan(0.65), () => { f.assign(invHermite(age, 0.65, 1 / 0.35)) })
        return f.mul(config.z.min(1.5))
      })().toVar()
      const size = float(0.1).add(random.y.mul(0.13)).mul(L.emberSize).mul(emberOp.greaterThan(0.001).select(1, 0)).toVar()
      sprite.scaleNode = vec2(size, size)
      const vEmber = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        If(emberOp.greaterThan(0.001), () => {
          const emberFlicker = sin(seconds.mul(27).add(random.x.mul(60))).mul(0.22).add(0.78)
          const emberCol = fireRamp(mix(float(1), float(0.2), age)).mul(emberFlicker).mul(hot).mul(L.emberLight).mul(1.5)
          out.assign(vec4(emberCol, emberOp))
        })
        return out
      })().toVarying('vVentEmber')
      const ep = uv().mul(2).sub(1).toVar()
      const emberShape = Fn(() => {
        const out = float(0).toVar()
        const r2 = ep.dot(ep).toVar()
        If(vEmber.w.greaterThan(0.001).and(r2.lessThan(1.0)), () => {
          const core = float(0).toVar()
          const ax = ep.x.abs().toVar()
          If(ax.lessThan(0.5), () => {
            const axW = float(1).toVar()
            If(ax.greaterThan(0.08), () => { axW.assign(invHermite(ax, 0.08, 1 / 0.42)) })
            const ay = ep.y.abs().toVar()
            const ayW = float(1).toVar()
            If(ay.greaterThan(0.25), () => { ayW.assign(invHermite(ay, 0.25, 1 / 0.75)) })
            core.assign(axW.mul(ayW))
          })
          const haloBase = invHermite(r2.sqrt(), 0, 1).toVar()
          out.assign(core.add(haloBase.mul(haloBase).mul(0.22)))
        })
        return out
      })()
      sprite.colorNode = vEmber.xyz.mul(emberShape)
      sprite.opacityNode = vEmber.w
      material = sprite
    } else {
      const lifetime = 8
      const age = fract(this.clock.sub(config.w).mul(0.125).add(random.x)).toVar()
      const angle = random.y.mul(Math.PI * 2).toVar()
      const radius = config.x.mul(age.mul(2).add(0.5)).mul(random.x.sqrt()).toVar()
      const drift = this.wind.mul(age).mul(lifetime).toVar()
      const sprite = new SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: NormalBlending })
      sprite.positionNode = origin.add(vec3(angle.cos().mul(radius).add(drift.x), age.mul(config.y), angle.sin().mul(radius).add(drift.y)))
      const smokeOp = Fn(() => {
        const f = float(1).toVar()
        If(age.lessThan(0.1), () => { f.assign(hermite(age, 0, 10)) })
          .ElseIf(age.greaterThan(0.45), () => { f.assign(invHermite(age, 0.45, 1 / 0.55)) })
        return f.mul(config.z).mul(0.34).mul(L.smoke)
      })().toVar()
      const size = config.x.mul(2.2).mul(age.add(0.5)).mul(smokeOp.greaterThan(0.001).select(1, 0)).toVar()
      sprite.scaleNode = vec2(size, size)
      const q = uv().mul(2).sub(1).toVar()
      // Pack per-puff fade*smoke and young into one vec2 varying, and hoist per-puff noise offsets + warm colour to vertex stage.
      const vSmokeMeta = Fn(() => {
        const y = float(0).toVar()
        If(smokeOp.greaterThan(0.001).and(age.lessThan(0.4)), () => { y.assign(invHermite(age, 0, 2.5)) })
        return vec2(smokeOp, y)
      })().toVarying('vVentSmokeMeta')
      const vSmokeOff = vec4(
        random.mul(41).add(vec2(0, this.clock.mul(-0.12))),
        random.mul(17).add(vec2(this.clock.mul(0.05), this.clock.mul(-0.2))),
      ).toVarying('vVentSmokeOff')
      const vWarmCol = vec3(0.95, 0.34, 0.08).mul(hot).toVarying('vVentSmokeWarm')
      const smokeGrey = uniform(new Color(0x45414a))
      // Since fireNoise >= 0, q.length() >= 0.92 (dot(q,q) >= 0.8464) guarantees puff == 0;
      // skip both noise octaves and pow(1.5) on the 33.5% empty corners of every smoke quad.
      const smokeShade = Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const r2 = float(q.dot(q)).toVar()
        If(vSmokeMeta.x.greaterThan(0.001).and(r2.lessThan(0.8464)), () => {
          const ragged = float(fireNoise(q.mul(1.8).add(vSmokeOff.xy))).toVar()
          const pIn = r2.sqrt().add(ragged.mul(0.35)).toVar()
          If(pIn.lessThan(0.92), () => {
            const puffBase = invHermite(pIn, 0, 1 / 0.92).toVar()
            const veil = float(fireNoise(q.mul(3.7).add(vSmokeOff.zw)))
            const puff = puffBase.mul(puffBase.sqrt()).mul(veil.mul(0.75).add(0.3))
            const warm = float(0).toVar()
            If(vSmokeMeta.y.greaterThan(0.001), () => {
              const qyW = float(1).toVar()
              If(q.y.greaterThan(-0.7), () => {
                If(q.y.lessThan(0.5), () => { qyW.assign(invHermite(q.y, -0.7, 1 / 1.2)) }).Else(() => { qyW.assign(0) })
              })
              warm.assign(vSmokeMeta.y.mul(qyW.mul(0.6).add(0.4)))
            })
            const col = mix(smokeGrey, vWarmCol, warm).mul(ragged.mul(0.45).add(0.75))
            out.assign(vec4(col, puff.mul(vSmokeMeta.x)))
          })
        })
        return out
      })().toVar()
      sprite.colorNode = smokeShade.rgb
      sprite.opacityNode = smokeShade.a
      material = sprite
    }
    this.materials.set(kind, material)
    return material
  }
  /** Where the wind is sampled: the vent nearest this point (the camera), set by the owner. */
  readonly listener = { x: 0, y: 0, z: 0 }
  private readonly drift = { x: 0, y: 0, z: 0 }
  private cachedNear: Vent | null = null
  private lastNearX = NaN
  private lastNearZ = NaN
  prepareBatches(): void {
    if (!this.vents.length) return
    const budget = Math.max(0, Math.floor(Math.min(particleBudget.value, qualityBudget().particles) * PARTICLE_SHARES.vents))
    if (this.dirty || budget !== this.budget) this.rebuild(budget)
  }
  update(dt: number) {
    if (this.vents.length === 0 && !this.dirty && this.meshes.length === 0) return
    // The weather's wind at the vent nearest the camera (one sample: all vents share one
    // uniform, and the nearest is the one that is seen), plus the old lava.windX and windZ
    // sliders as an offset so saved worlds keep their lean.
    const lx = this.listener.x, lz = this.listener.z
    const ldx = lx - this.lastNearX, ldz = lz - this.lastNearZ
    if (!(ldx * ldx + ldz * ldz < 16)) {
      this.lastNearX = lx
      this.lastNearZ = lz
      let near: Vent | null = null, best = Infinity
      for (let i = 0; i < this.vents.length; i++) {
        const v = this.vents[i]
        const dx = v.x - lx, dz = v.z - lz, d = dx * dx + dz * dz
        if (d < best) { best = d; near = v }
      }
      this.cachedNear = near
    }
    const at = this.cachedNear ?? this.listener
    windDrift(at.x, at.y, at.z, this.drift)
    this.clock.value += dt; this.wind.value.set(this.drift.x + windX.value, this.drift.z + windZ.value)
    this.tall.value = flameHeight.value; this.turbulence.value = flameTurbulence.value; this.body.value = flameBody.value
    this.prepareBatches()
  }
  dispose() {
    this.clear()
    for (const material of this.materials.values()) material.dispose()
    this.materials.clear()
  }
}
