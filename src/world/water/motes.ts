/**
 * Motes: what hangs in a liquid round the camera. Specks of silt drifting in water, catching
 * the light near the surface; sparks and glowing grit rising in lava. They are what tells the
 * eye the water is a volume and which way it is moving.
 *
 * One instanced batch with no per-frame uploads. Each mote has a fixed place in a box of world
 * space that tiles round the camera (its position is wrapped into the box centred on the lens),
 * so motes stay put in the world as you move and never run out. Shown only while the camera is
 * in a liquid; the count is a share of the quality level's particle budget.
 *
 * In the Mire's water by night (mireGlow.ts, issue #402) the same motes are plankton: faint,
 * jade with a share of amber, gathered into drifting clusters with dark water between, each
 * pulsing on its own slow rhythm, and parting round a hull as the wake's plankton does. One
 * uniform turns them; the batch, its material and its place in the water's draw order are the
 * same.
 */
import { softenParticle } from '../../fx/softDepth'
import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'
import { cutCockpit, isInsideActiveCockpit, outsideCockpit } from './vehicleCutout'
import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, float, fract, inverseSqrt, mix, positionWorld, renderGroup, select, sin, smoothstep, time, uniform, uv, vec2, vec3, vec4 } from 'three/tsl'
import { qualityBudget } from '../../core/quality'
import { planktonWake } from '../../../shared/previewParams'
import { samplePlanktonSources, type PlanktonSource } from '../../vehicles/effects'
import type { Game } from '../../core/Game'
import { MIRE_AMBER, MIRE_JADE, mireGlowUniforms } from './mireGlow'

/** Edge of the box of motes round the camera, metres. */
const BOX = 14
const WHITE = new T.Color(1, 1, 1)
/** Largest batch: the Ultra share. */
export const MOTE_CAPACITY = 480
/** How many times the level's motes the Mire's plankton veils draw (never past the batch). */
export const VEIL_MOTES = 3
/** Motes for a level's particle budget: a tenth of it, at most the batch. */
export const motesFor = (particles: number) => Math.max(0, Math.min(MOTE_CAPACITY, Math.floor(particles * 0.1)))
/** Margin around the active CockpitVolume within which ambient motes are culled (#534). */
export const MOTE_COCKPIT_MARGIN = 0.08
/** CPU parity helper: whether a mote at `(wx, wy, wz)` is excluded by the active cockpit cutout (#534). */
export function moteExcludedByCockpit(wx: number, wy: number, wz: number, margin = MOTE_COCKPIT_MARGIN): boolean {
  return isInsideActiveCockpit(wx, wy, wz, margin)
}

export class Motes {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  /** 0..1: how much of the view is in a liquid. */
  private readonly amount = uniform(0)
  /** 0 water, 1 lava. */
  private readonly lava = uniform(0)
  private readonly tint = uniform(new T.Color(0.6, 0.85, 0.9))
  /** The liquid's surface at the lens while the view is split by it (else far above): motes stay under it. */
  private readonly surface = uniform(1e9)
  private readonly plankton = uniform(0)
  /** Motes part round hulls: the wake's plankton is on, or the Mire's veils are out. */
  private readonly parting = uniform(0)
  private readonly sources: PlanktonSource[] = Array.from({ length: 2 }, () => ({
    hull: new T.Vector3(), velocity: new T.Vector4(0,0,0,0), axis: new T.Vector4(0,0,-1,.8),
    lamps: [new T.Vector4(0,0,0,0), new T.Vector4(0,0,0,0)],
  }))
  private warmed = false
  private lastTintR = Number.NaN
  private lastTintG = Number.NaN
  private lastTintB = Number.NaN

  constructor(private readonly scene: T.Scene) {
    const plane = new T.PlaneGeometry(1, 1)
    const g = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry)
    plane.dispose()
    const seeds = new Float32Array(MOTE_CAPACITY * 4)
    let s = 977
    const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < seeds.length; i++) seeds[i] = next()
    g.setAttribute('moteSeed', new T.InstancedBufferAttribute(seeds, 4))
    g.instanceCount = 0
    for (const u of [this.amount, this.lava, this.tint, this.surface]) (u as unknown as { setGroup(g: unknown): { onRenderUpdate(f: () => unknown): void } }).setGroup(renderGroup).onRenderUpdate(() => u.value)
    const seed = attribute('moteSeed', 'vec4')
    /** 0 to 1: the Mire's night glow, which turns the silt into plankton veils. */
    const veil = mireGlowUniforms.strength
    // Water silt drifts slowly sideways and sinks a little; lava grit rises fast and curls.
    const drift = mix(vec3(0.12, -0.03, 0.07), vec3(0.15, 0.9, -0.1), this.lava).mul(time)
    const home = seed.xyz.mul(BOX).add(drift)
    // Wrap into the box round the camera.
    const local = fract(home.sub(cameraPosition).mul(1 / BOX)).sub(0.5).mul(BOX).toVar()
    const localLenSq = local.dot(local).toVar()
    const inSphere = localLenSq.lessThan((BOX * 0.5) * (BOX * 0.5)).and(localLenSq.greaterThan(0.04)).and(this.amount.greaterThan(0.001)).toVar()
    const material = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending })
    const sources = this.sources.map(({hull, velocity, axis, lamps}) => ({
      hull: uniform(hull), velocity: uniform(velocity), axis: uniform(axis), lamps: lamps.map(lamp => uniform(lamp)),
    }))
    const hermite = (x: T.Node<'float'>, e0: number | T.Node<'float'>, invSpan: number): T.Node<'float'> => {
      if (typeof e0 === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
      return smoothstep(0, 1, e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan))
    }
    const invHermite = (x: T.Node<'float'>, e1: number | T.Node<'float'>, invSpan: number): T.Node<'float'> =>
      float(1).sub(hermite(x, e1, invSpan))
    // Skip 2x curl sin() and plankton wake loop on the ~47.6% of cube-corner motes outside the BOX/2 sphere
    // (those instances collapse to zero scale and rasterize zero fragments).
    const displaced = Fn(() => {
      const out = cameraPosition.add(local).toVar()
      If(inSphere, () => {
        const curl = vec3(sin(time.mul(0.7).add(seed.w.mul(30))), 0, sin(time.mul(0.6).add(seed.x.mul(30)))).mul(mix(float(0.15), float(0.6), this.lava))
        const atPos = out.add(curl).toVar()
        out.assign(atPos)
        If(this.parting.greaterThan(0), () => {
          for (const source of sources) {
            If(source.velocity.w.greaterThan(0.001), () => {
              const flow = source.velocity.xyz
              const delta = atPos.sub(source.hull).toVar()
              const along = delta.dot(flow).clamp(-5, 0)
              const radial = delta.sub(flow.mul(along)).toVar()
              const radiusSq = radial.dot(radial).toVar()
              // smoothstep(0.2, 2.6, radius) saturates to 1 (force == 0) past 2.6 m (6.76 m^2).
              If(radiusSq.lessThan(6.76), () => {
                const invRadius = inverseSqrt(radiusSq.max(1e-6)).toVar()
                const fScale = float(1).toVar()
                If(radiusSq.greaterThan(0.04), () => { fScale.assign(invHermite(radiusSq.mul(invRadius), 0.2, 1 / 2.4)) })
                const force = fScale.mul(source.velocity.w)
                out.addAssign(radial.add(flow.cross(radial).mul(.32)).mul(invRadius.min(2.5)).mul(force))
              })
            })
          }
        })
      })
      return out
    })().toVar()
    material.positionNode = displaced
    // Fade at the edge of the box so the wrap is never seen, and very close to the lens.
    // Collapse motes above the liquid surface or at zero alpha to zero area in the vertex shader
    // so they rasterize zero fragments, and skip twinkle sin() + plankton lamp loops on culled motes.
    const moteAlphaVert = Fn(() => {
      const out = float(0).toVar()
      If(inSphere, () => {
        const dySurf = displaced.y.sub(this.surface).toVar()
        If(dySurf.lessThan(0.08), () => {
          const inLiquid = float(1).toVar()
          If(dySurf.greaterThan(-0.08), () => { inLiquid.assign(invHermite(dySurf, -0.08, 1 / 0.16)) })
          // BOX * 0.3 = 4.2 > 0.8: near-lens and outer-shell fades never overlap; skip sqrt and both Hermites in [0.8, 4.2] m.
          const edge = float(1).toVar()
          If(localLenSq.lessThan(0.64), () => {
            edge.assign(hermite(localLenSq.sqrt(), 0.2, 1 / 0.6))
          }).ElseIf(localLenSq.greaterThan((BOX * 0.3) * (BOX * 0.3)), () => {
            edge.assign(invHermite(localLenSq.sqrt(), BOX * 0.3, 1 / (BOX * 0.2)))
          })
          const twinkle = float(0).toVar()
          If(veil.lessThan(0.999), () => {
            twinkle.assign(sin(time.mul(mix(float(1.3), float(6), this.lava)).add(seed.y.mul(40))).mul(0.35).add(0.65))
          })
          const level = mix(float(0.13), float(0.9), this.lava).toVar()
          If(veil.greaterThan(0.001), () => {
            // Clusters: plankton gathers where three slow waves through the water agree, and the
            // water between is left dark. Check cluster before pulse div/sin so dark-water motes skip them.
            const at = displaced
            const gather = sin(at.x.mul(0.61).add(time.mul(0.045))).mul(sin(at.z.mul(0.53).sub(time.mul(0.038)))).add(sin(at.y.mul(0.83).add(at.x.mul(0.21)).add(time.mul(0.03))).mul(0.6)).toVar()
            const veilTwinkle = float(0).toVar()
            If(gather.greaterThan(-0.05), () => {
              const cluster = float(1).toVar()
              If(gather.lessThan(0.75), () => { cluster.assign(hermite(gather, -0.05, 1.25)) })
              // A calm low glow with a slow swell now and then, on each mote's own period of 11 to
              // 29 s (mireGlow.ts planktonPulse): no two keep time, and nothing sparkles.
              const swell = sin(time.div(seed.x.mul(18).add(11)).add(seed.y).mul(Math.PI * 2)).mul(0.5).add(0.5).toVar()
              const swell2 = swell.mul(swell).toVar()
              const pulse = swell2.mul(swell2).mul(0.78).add(0.22)
              veilTwinkle.assign(pulse.mul(cluster).mul(1.5))
            })
            twinkle.assign(mix(twinkle, veilTwinkle, veil))
            level.assign(mix(level, float(0.20), veil))
          })
          out.assign(edge.mul(twinkle).mul(inLiquid).mul(this.amount).mul(level).mul(outsideCockpit(displaced, float(MOTE_COCKPIT_MARGIN))))
        })
      })
      return out
    })().toVar()
    // Keep suspended silt fine even as it passes the lens. Lava grit retains its own size.
    const silt = seed.w.mul(0.009).add(0.005).min(localLenSq.sqrt().mul(0.004))
    const size = select(moteAlphaVert.greaterThan(0.001), mix(silt, seed.w.mul(0.07).add(0.04), this.lava), float(0)).toVar()
    material.scaleNode = vec2(size, size)
    // Pack per-instance colour and opacity into one vec4 varying so fragments only evaluate the radial disc.
    const moteCol = Fn(() => {
      const col = vec3(0).toVar()
      If(moteAlphaVert.greaterThan(0.001), () => {
        If(this.plankton.greaterThan(0), () => {
          const pos = displaced.toVar()
          const flare = float(0).toVar()
          for (const source of sources) for (const lamp of source.lamps) {
            If(lamp.w.greaterThan(0.001), () => {
              const ray = pos.sub(lamp.xyz).toVar()
              const distSq = ray.dot(ray).toVar()
              // Falloff reaches 0 at 32 m (1024 m^2).
              If(distSq.lessThan(1024), () => {
                const invDist = inverseSqrt(distSq.max(1e-6)).toVar()
                const distance = distSq.mul(invDist)
                const angle = ray.dot(source.axis.xyz).mul(invDist).toVar()
                If(angle.greaterThan(source.axis.w), () => {
                  const coneHi = source.axis.w.mul(.25).add(.75).toVar()
                  const cone = float(1).toVar()
                  If(angle.lessThan(coneHi), () => { cone.assign(smoothstep(source.axis.w, coneHi, angle)) })
                  const distFade = float(1).toVar()
                  If(distance.greaterThan(2), () => { distFade.assign(invHermite(distance, 2, 1 / 30)) })
                  const contrib = cone.mul(lamp.w).mul(distFade).toVar()
                  If(contrib.greaterThan(flare), () => { flare.assign(contrib) })
                })
              })
            })
          }
          If(flare.greaterThan(0.0001), () => {
            col.assign(mix(vec3(.25,.71,.69), vec3(6,4.5,2.7), flare.sqrt()))
          }).Else(() => {
            col.assign(vec3(.25,.71,.69))
          })
        }).Else(() => {
          col.assign(mix(this.tint.mul(1.6), vec3(4, 1.4, .2), this.lava))
        })
        // The Mire's plankton: jade, with about a quarter of the motes amber. No other hue.
        If(veil.greaterThan(0.001), () => {
          const amberW = float(0).toVar()
          If(seed.z.greaterThan(0.7), () => {
            If(seed.z.lessThan(0.78), () => { amberW.assign(hermite(seed.z, 0.7, 12.5)) }).Else(() => { amberW.assign(1) })
          })
          const hue = mix(vec3(...MIRE_JADE), vec3(...MIRE_AMBER), amberW)
          col.assign(mix(col, hue.mul(1.5), veil))
        })
      })
      return col
    })()
    const vMote = vec4(moteCol, moteAlphaVert).toVarying('vMote')
    const discAlpha = Fn(() => {
      const out = float(0).toVar()
      If(vMote.w.greaterThan(0.001), () => {
        const pUv = uv().sub(0.5).toVar()
        const r2 = pUv.dot(pUv).toVar()
        If(r2.lessThan(0.25), () => {
          // Skip sqrt + smoothstep inside the flat bright core (r <= 0.15 => r^2 <= 0.0225).
          If(r2.lessThanEqual(0.0225), () => {
            out.assign(vMote.w)
          }).Else(() => {
            out.assign(invHermite(r2.sqrt(), 0.15, 1 / 0.35).mul(vMote.w))
          })
        })
      })
      return out
    })()
    material.colorNode = cutCockpit(vMote.xyz, positionWorld)
    material.opacityNode = discAlpha
    softenParticle(material, .065)
    this.mesh = new T.Mesh(g, material)
    this.mesh.name = 'liquid-motes'
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 3
    this.mesh.onBeforeRender = () => { this.warmed = true }
    registerAcrossWater(this.mesh, 'below')
    scene.add(this.mesh)
  }

  /**
   * Per frame: the camera's medium and how far into it the view is. `surface`, while the lens is
   * at a liquid's surface, is its height there: motes then hang only below it.
   */
  update(kind: 'water' | 'lava' | null, amount: number, tint: T.Color, surface = Infinity): void {
    const safeAmount = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0
    // The Mire's plankton veils are clusters with dark water between: three times the motes, within the batch.
    const veils = kind === 'water' && mireGlowUniforms.strength.value > 0 ? VEIL_MOTES : 1
    const count = kind && safeAmount > 0.01 ? Math.min(MOTE_CAPACITY, motesFor(qualityBudget().particles) * veils) : 0
    if (count === 0 && this.warmed && !this.mesh.visible && this.amount.value === 0) return
    this.surface.value = Number.isFinite(surface) ? surface : 1e9
    this.mesh.geometry.instanceCount = count
    if (count > 0) this.mesh.visible = true
    else if (this.warmed) this.mesh.visible = false
    this.amount.value = safeAmount
    this.lava.value = kind === 'lava' ? 1 : 0
    // Lift the water's colour toward white: silt catches the light.
    if (tint.r !== this.lastTintR || tint.g !== this.lastTintG || tint.b !== this.lastTintB) {
      this.lastTintR = tint.r
      this.lastTintG = tint.g
      this.lastTintB = tint.b
      this.tint.value.copy(tint).lerp(WHITE, 0.5)
    }
  }

  updatePlankton(game: Game, wet: boolean) {
    const active = wet && this.count > 0
    const nextPlankton = active ? planktonWake.value : 0
    if (this.plankton.value !== nextPlankton) this.plankton.value = nextPlankton
    const nextParting = nextPlankton > 0 || (active && mireGlowUniforms.strength.value > 0) ? 1 : 0
    if (this.parting.value !== nextParting) this.parting.value = nextParting
    if (nextParting) samplePlanktonSources(game, this.sources)
  }

  get count(): number { return this.mesh.geometry.instanceCount }

  clear(): void {
    this.amount.value = 0
    this.lava.value = 0
    this.plankton.value = 0
    this.parting.value = 0
    this.mesh.geometry.instanceCount = 0
    if (this.warmed) this.mesh.visible = false
  }

  dispose(): void {
    unregisterAcrossWater(this.mesh)
    this.scene.remove(this.mesh)
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
  }
}
