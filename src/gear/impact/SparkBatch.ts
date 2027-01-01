/**
 * Streaked sparks, all on the GPU. Each spark is one instanced quad; the CPU writes it once,
 * when it is born, and the vertex shader does the rest every frame: drag (an exponential fall
 * of speed), gravity, one bounce off the plane it was born on, and the streak, a quad drawn
 * along the spark's own velocity and facing the camera, so a fast spark reads as a short line
 * of light. Hot white at birth, cooling to its tint, fading as it goes.
 *
 * After the stateless GPU particles of the WebGL2 particle tutorials (nullprogram, gpfault):
 * position from birth data and time alone, origin + v (1 - e^-kt) / k + g t^2 / 2, no CPU loop
 * per particle. The bounce is the analytic shortcut for a flat surface: whatever of the path
 * lies below the plane is mirrored above it, scaled by the bounce.
 *
 * A spark whose life is over (or has not begun) collapses to a point and is never rasterised.
 *
 * An incandescent batch (Plasma Thunder's fireworks; the owner, 4 December 2026, #294: the stars
 * read as "chunky little confetti ribbons") draws each spark as a hot thing instead of a bar of
 * colour: a pinpoint white-hot core at its head, a trail that narrows and cools to an ember red
 * behind it, a soft halo round both that is gone before the quad's edge, and its own flicker. A
 * spark with no speed is a round glow. Where a spark goes, how long it lives and how many there
 * are do not change: only what is drawn in its quad. `look` blends from the flat streak (0) to
 * that (1), so the look is a switch and never a rebuild.
 */
import { softenParticle } from '../../fx/softDepth'
import * as T from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, cross, dot, exp, float, floor, fract, instanceIndex, inverseSqrt, max, mix, normalize, positionGeometry, sin, uniform, varying, vec3, vec4 } from 'three/tsl'
import { whiteHot as heated } from '../plasma/heat'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'

type N = any // TSL's arithmetic nodes are dynamically typed.

const hermite = (x: N, lo: number, invSpan: number): T.Node<'float'> => {
  const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

export interface SparkSpec {
  /** Seconds it lives. */
  life: number
  /** Width of the streak, m. */
  width: number
  /** Drag: how fast its speed falls away, per second. */
  drag: number
  /** Share of gravity it feels: 1 a spark, small for an ember drifting up, negative to rise. */
  gravity: number
  /** Seconds of travel the streak is drawn over: 0.03 a spark, 0 a round mote. */
  streak: number
  /**
   * The plane it was born on: its unit normal, and how much of its speed into it comes back
   * when it bounces (0 to 1; 0 stops it dead on the surface). -1: no plane, it falls freely
   * (a liquid, a firework in the air).
   */
  normal: { x: number; y: number; z: number }
  bounce: number
}

interface SparkBatchState {
  readonly clock: { value: number }
  readonly minWidth: { value: number }
  readonly maxLength: { value: number }
  readonly heat: { value: number }
  readonly look: { value: number }
  readonly taper: { value: number }
  readonly glow: { value: number }
  readonly opacity: { value: number }
}

const DEFAULT_SPARK_BATCH_STATE: SparkBatchState = {
  clock: { value: 0 },
  minWidth: { value: 0.004 },
  maxLength: { value: 3 },
  heat: { value: 1 },
  look: { value: 1 },
  taper: { value: 0 },
  glow: { value: 1 },
  opacity: { value: 1 },
}

const sharedSparkMaterials = new Map<boolean, { material: T.MeshBasicNodeMaterial; refs: number }>()

function readSparkState(object: T.Object3D | null | undefined): SparkBatchState {
  return (object?.userData?.sparkBatchState as SparkBatchState | undefined) ?? DEFAULT_SPARK_BATCH_STATE
}

function buildPooledSparkMaterial(solid: boolean): T.MeshBasicNodeMaterial {
  const clock: N = uniform(0).onObjectUpdate(({ object }) => readSparkState(object).clock.value)
  const minWidth: N = uniform(0.004).onObjectUpdate(({ object }) => readSparkState(object).minWidth.value)
  const maxLength: N = uniform(3).onObjectUpdate(({ object }) => readSparkState(object).maxLength.value)
  const heat: N = uniform(1).onObjectUpdate(({ object }) => readSparkState(object).heat.value)
  const look: N = uniform(1).onObjectUpdate(({ object }) => readSparkState(object).look.value)
  const taper: N = uniform(0).onObjectUpdate(({ object }) => readSparkState(object).taper.value)
  const glow: N = uniform(1).onObjectUpdate(({ object }) => readSparkState(object).glow.value)
  const opacity: N = uniform(1).onObjectUpdate(({ object }) => readSparkState(object).opacity.value)

  const o: N = attribute('sparkOrigin', 'vec3'), v0: N = attribute('sparkVelocity', 'vec3')
  const cfg: N = attribute('sparkSettings', 'vec4') // birth, life, width, drag
  const plane: N = attribute('sparkPlane', 'vec4') // normal, bounce
  const motion: N = attribute('sparkMotion', 'vec2') // gravity share, streak seconds
  const age: N = clock.sub(cfg.x).toVar(), t: N = age.max(0).toVar(), life: N = cfg.y.max(0.001).toVar()
  const aliveBool: N = age.greaterThanEqual(0).and(age.lessThan(life)).toVar()
  const k: N = cfg.w.max(0.01).toVar()
  // Skip exp(-k*t) on expired/unborn spark slots in the ring buffer.
  const keep: N = Fn(() => {
    const r = float(1).toVar()
    If(aliveBool, () => { r.assign(exp(k.negate().mul(t))) })
    return r
  })().toVar()
  const fall: N = vec3(0, -9.8, 0).mul(motion.x)
  const travel: N = v0.mul(float(1).sub(keep).div(k)).add(fall.mul(t.mul(t).mul(0.5))).toVar()
  const n: N = plane.xyz, under: N = dot(travel, n).min(0).toVar(), rebound: N = plane.w.add(1).max(0).toVar()
  const centre: N = o.add(travel).sub(n.mul(under.mul(rebound))).toVar()
  const corner: N = positionGeometry
  const u: N = t.div(life).clamp(0, 1).toVar()
  const tint: N = attribute('sparkTint', 'vec3')
  const colour: N = Fn(() => {
    const out = vec3(tint).toVar()
    If(heat.greaterThan(0.001), () => {
      const hot = vec3(tint).toVar()
      // White-hot birth [0, 0.2] and red-ember cooling [0.45, 1.0] never overlap.
      If(u.lessThan(0.2), () => {
        hot.assign(mix(vec3(6, 5.4, 4.4), tint, hermite(u, 0, 5)))
      }).ElseIf(u.greaterThan(0.45), () => {
        hot.assign(mix(tint, tint.mul(vec3(0.9, 0.35, 0.25)), hermite(u, 0.45, 1 / 0.55)))
      })
      out.assign(mix(tint, hot, heat))
    })
    return out
  })()
  // Skip hotExposure / colour ramp evaluation on expired ring-buffer spark slots.
  const head: N = corner.y.add(0.5)
  const m = new T.MeshBasicNodeMaterial({ name: solid ? 'spark-batch-solid' : 'spark-batch-additive', transparent: true, depthWrite: false, blending: solid ? T.NormalBlending : T.AdditiveBlending })
  // Evaluate waterHalfWeight only on live, visible spark vertices (skipping 10 wave sines on dead
  // ring slots or faded batches) and collapse wrong-side, faded, or dead quads to zero size before velocity/basis ALU.
  const halfWeight: N = Fn(() => {
    const w = float(0).toVar()
    If(aliveBool.and(opacity.greaterThan(0.001)), () => { w.assign(waterHalfWeight(centre, 'auto')) })
    return w
  })().toVar()
  const drawVert: N = aliveBool.and(halfWeight.greaterThan(0.001)).toVar()
  // Unify flat impact sparks (look=0) and incandescent fireworks (look=1) onto ONE shared shader
  // and GPURenderPipeline (-1 pipeline, -22 KB), with uniform guards so flat sparks skip all
  // incandescent vertex trig and fragment exp()/pow() work.
  const shortest: N = mix(float(2), float(1), look)
  // Compute bounced velocity, camera distance, baseWidth, and baseLength inside drawVert so dead/culled ring slots skip inverseSqrt and length.
  const vertKin: N = Fn(() => {
    const kv = vec4(0, 1, 0, 1).toVar()
    If(drawVert, () => {
      const v: N = v0.mul(keep).add(fall.mul(t)).toVar()
      const vel: N = under.lessThan(0).select(v.sub(n.mul(dot(v, n).mul(rebound))), v)
      const away: N = cameraPosition.sub(centre).length()
      kv.assign(vec4(vel, away))
    })
    return kv
  })().toVar()
  const away: N = vertKin.w
  const dims: N = Fn(() => {
    const d = vec3(0, 0, 0).toVar()
    If(drawVert, () => {
      const bw: N = cfg.z.max(away.mul(minWidth)).toVar()
      const vel: N = vertKin.xyz
      const velSq: N = dot(vel, vel).toVar()
      const invSp: N = inverseSqrt(max(velSq, 1e-6)).toVar()
      const speed: N = velSq.greaterThan(1e-6).select(velSq.mul(invSp), float(0))
      const bl: N = speed.mul(motion.y).max(bw.mul(shortest)).min(maxLength)
      d.assign(vec3(bw, bl, velSq.greaterThan(1e-6).select(invSp, float(0))))
    })
    return d
  })().toVar()
  const baseWidth: N = dims.x, baseLength: N = dims.y, invSpeed: N = dims.z
  m.positionNode = Fn(() => {
    const pos = vec3(centre).toVar()
    If(drawVert, () => {
      const along: N = invSpeed.greaterThan(0).select(vertKin.xyz.mul(invSpeed), vec3(0, 1, 0)).toVar()
      const toCam: N = cameraPosition.sub(centre)
      const side: N = normalize(cross(along, toCam))
      pos.assign(centre.add(along.mul(corner.y.mul(baseLength))).add(side.mul(corner.x.mul(baseWidth))))
    })
    return pos
  })()
  // Guard incandescent shape/flicker/sputter vertex work behind drawVert && look > 0.001 so
  // flat impact sparks (look == 0) pay zero extra vertex trig/pow ALU.
  const vShape: N = Fn(() => {
    const sh = vec4(1, 2, 1, 0).toVar()
    If(drawVert.and(look.greaterThan(0.001)), () => {
      const vAspect: N = baseLength.div(baseWidth.max(1e-5)).max(1).toVar()
      const pixels: N = baseWidth.div(away.max(1e-3).mul(0.004)).mul(1.5)
      const vCore: N = float(1.1).div(pixels.max(0.1)).clamp(0.08, 0.55).toVar()
      const streaked: N = float(0).toVar()
      If(vAspect.greaterThan(1.2), () => {
        If(vAspect.lessThan(3.0), () => { streaked.assign(hermite(vAspect, 1.2, 1 / 1.8)) })
          .Else(() => { streaked.assign(1) })
      })
      sh.assign(vec4(vAspect, float(1).div(vAspect.sub(0.5).max(0.5)), float(1).div(vCore.mul(vCore)), streaked))
    })
    return sh
  })().toVarying('vSparkSh')
  const vLife: N = Fn(() => {
    const lf = vec4(0, 0, 0, 0).toVar()
    If(drawVert.and(look.greaterThan(0.001)), () => {
      const id: N = instanceIndex.toFloat().toVar()
      // Its own shimmer, and a sputter as it dies: skip gutter sin/fract/Hermite for the first 70% of life.
      const shimmer: N = sin(clock.mul(41).add(id.mul(12.9898))).mul(sin(clock.mul(27.3).add(id.mul(78.233)))).mul(0.2).add(0.82).toVar()
      const vFlicker: N = float(shimmer).toVar()
      If(u.greaterThan(0.7), () => {
        const gutter: N = fract(sin(floor(clock.mul(24)).add(id.mul(7.13))).mul(43758.5453)).greaterThan(0.35).select(float(1), float(0.25))
        vFlicker.assign(shimmer.mul(mix(float(1), gutter, hermite(u, 0.7, 1 / 0.3).mul(0.6))))
      })
      const vFade: N = float(1).sub(u).max(1e-4).pow(1.2)
      const uEmber: N = float(0).toVar()
      If(u.greaterThan(0.5), () => { uEmber.assign(hermite(u, 0.5, 2)) })
      const uHot: N = float(0).toVar()
      If(u.greaterThan(0.35), () => {
        If(u.lessThan(0.95), () => { uHot.assign(hermite(u, 0.35, 1 / 0.6)) })
          .Else(() => { uHot.assign(1) })
      })
      lf.assign(vec4(vFlicker, vFade, uEmber, uHot))
    })
    return lf
  })().toVarying('vSparkLf')
  const aspect: N = vShape.x, invTrailSpan: N = vShape.y, invCore2: N = vShape.z, streaked: N = vShape.w
  const flicker: N = vLife.x, fade: N = vLife.y, uEmber: N = vLife.z, uHot: N = vLife.w
  const back: N = float(1).sub(head).mul(aspect).toVar()
  const cap: N = back.min(0.5).sub(0.5).mul(2).toVar()
  const x: N = corner.x.mul(2).toVar(), q2: N = x.mul(x).add(cap.mul(cap))
  const trail: N = back.sub(0.5).max(0).mul(invTrailSpan).clamp(0, 1)
  // Skip 3 exp() + pow() when look == 0 (flat impact sparks) or on outer quad corners where window == 0.
  const phb: N = Fn(([q2v, backv, trailv, invCore2v, xv, streakedv]: [N, N, N, N, N, N]) => {
    const res = vec3(0, 0, 0).toVar()
    If(look.greaterThan(0.001).and(q2v.lessThan(1.0)), () => {
      const invNarrow2: N = float(1).toVar()
      const cooled: N = float(1).toVar()
      // Skip pow(1.8) and division on round non-streaked stars and on the head cap (trailv == 0).
      If(streakedv.greaterThan(0.001).and(trailv.greaterThan(0.001)), () => {
        const narrow: N = mix(float(1), mix(float(0.28), float(0.12), taper), trailv.mul(streakedv)).toVar()
        invNarrow2.assign(float(1).div(narrow.mul(narrow)))
        cooled.assign(mix(float(1), float(1).sub(trailv).max(1e-4).pow(float(1.8).sub(taper.mul(0.6))), streakedv))
      })
      const edge: N = float(1).sub(q2v).toVar(), window: N = edge.mul(edge).toVar()
      const negQ2InvN2: N = q2v.negate().mul(invNarrow2).toVar()
      const cw: N = cooled.mul(window).toVar()
      // exp(-12) < 6.2e-6: skip pinpoint and bloom exp() outside their narrow luminous cores.
      const pinArg: N = negQ2InvN2.mul(invCore2v).toVar()
      const haloArg: N = negQ2InvN2.mul(4).toVar()
      const about: N = backv.sub(0.5).mul(2).toVar()
      const bloomArg: N = xv.mul(xv).add(about.mul(about)).negate().mul(1 / 0.3).toVar()
      const pin = float(0).toVar(), halo = float(0).toVar(), bloom = float(0).toVar()
      If(pinArg.greaterThan(-12.0), () => { pin.assign(exp(pinArg).mul(cw)) })
      If(haloArg.greaterThan(-12.0), () => { halo.assign(exp(haloArg).mul(cw)) })
      If(bloomArg.greaterThan(-12.0), () => { bloom.assign(exp(bloomArg).mul(window)) })
      res.assign(vec3(pin, halo, bloom))
    })
    return res
  })(q2, back, trail, invCore2, x, streaked).toVar()
  const hotGain: N = solid ? float(1) : hotExposureNode().mul(glow)
  const pin: N = phb.x, halo: N = phb.y, bloom: N = phb.z
  // Fast-path both look == 1 (fireworks) and look == 0 (flat impact sparks) so neither pays the other's ALU.
  const shaded: N = Fn(([pv, hv, bv]: [N, N, N]) => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(look.lessThanEqual(0.001), () => {
      const across: N = float(1).sub(corner.x.mul(2).abs()).max(0).toVar()
      const quadShape: N = across.mul(across.sqrt()).mul(head.mul(0.75).add(0.25))
      const remU: N = float(1).sub(u).max(0).toVar()
      const vertFade: N = opacity.mul(remU.mul(remU.sqrt()))
      out.assign(vec4(solid ? tint : colour.mul(hotGain), quadShape.mul(vertFade)))
    }).ElseIf(look.greaterThan(0.999), () => {
      If(pv.add(hv).add(bv).greaterThan(0.0001), () => {
        if (solid) {
          const litS: N = tint.mul(mix(float(1), float(0.82), pv))
          const shownS: N = opacity.mul(hv.mul(1.5).add(pv.mul(1.2))).min(1).mul(fade.min(1)).mul(flicker)
          out.assign(vec4(litS, shownS))
        } else {
          const emberTint: N = tint.mul(vec3(0.9, 0.35, 0.25))
          const body: N = mix(tint, emberTint, uEmber.max(trail.mul(streaked).mul(0.7)))
          const whiteHot: N = mix(mix(vec3(6, 5.5, 4.8), tint.mul(1.6), 0.3), heated(tint, 0.5), taper)
          const hot: N = mix(whiteHot, body.mul(1.6), uHot)
          const litA = hot.mul(pv).add(body.mul(hv.mul(0.16).add(bv.mul(0.3))))
          out.assign(vec4(litA.mul(hotGain), opacity.mul(fade).mul(flicker)))
        }
      })
    }).Else(() => {
      const across: N = float(1).sub(corner.x.mul(2).abs()).max(0).toVar()
      const quadShape: N = across.mul(across.sqrt()).mul(head.mul(0.75).add(0.25))
      const remU: N = float(1).sub(u).max(0).toVar()
      const vertFade: N = opacity.mul(remU.mul(remU.sqrt()))
      const emberTint: N = tint.mul(vec3(0.9, 0.35, 0.25))
      const body: N = mix(tint, emberTint, uEmber.max(trail.mul(streaked).mul(0.7)))
      const whiteHot: N = mix(vec3(6, 5.5, 4.8), tint.mul(1.6), 0.3)
      const hot: N = mix(whiteHot, body.mul(1.6), uHot)
      if (solid) {
        const litS: N = mix(tint, tint.mul(mix(float(1), float(0.82), pv)), look)
        const shownS: N = mix(quadShape.mul(vertFade), opacity.mul(hv.mul(1.5).add(pv.mul(1.2))).min(1).mul(fade.min(1)).mul(flicker), look)
        out.assign(vec4(litS, shownS))
      } else {
        const litA: N = mix(colour, hot.mul(pv).add(body.mul(hv.mul(0.16).add(bv.mul(0.3)))), look)
        const shownA: N = mix(quadShape.mul(vertFade), opacity.mul(fade).mul(flicker), look)
        out.assign(vec4(litA.mul(hotGain), shownA))
      }
    })
    return out
  })(pin, halo, bloom).toVar()
  m.colorNode = shaded.xyz
  m.opacityNode = shaded.w.mul(varying(halfWeight))
  softenParticle(m, .11)
  return m
}

export class SparkBatch {
  readonly mesh: T.Mesh<T.InstancedBufferGeometry>
  readonly beyond: T.Mesh<T.InstancedBufferGeometry>
  readonly clock = uniform(0)
  /** The narrowest a spark draws, as a share of its distance from the camera (0.004: about a pixel and a half). */
  readonly minWidth = uniform(0.004)
  /** The longest a streak draws, m. */
  readonly maxLength = uniform(3)
  /** How much of the white-hot birth and red cooling a spark shows: 1 for impact sparks; a firework star keeps its own colour. */
  readonly heat = uniform(1)
  /** An incandescent batch only: 0 draws the flat streak, 1 the hot core, tapered trail and halo. */
  readonly look = uniform(1)
  /** An incandescent batch only: 1 draws a spark out to a point behind its head and keeps its own colour in the heat; 0 as the fireworks are. */
  readonly taper = uniform(0)
  private origin!: T.InstancedBufferAttribute
  private velocity!: T.InstancedBufferAttribute
  private settings!: T.InstancedBufferAttribute
  private plane!: T.InstancedBufferAttribute
  private motion!: T.InstancedBufferAttribute
  private tint!: T.InstancedBufferAttribute
  private next = 0
  private maxExpiry = -Infinity
  private attributes!: readonly (readonly [T.InstancedBufferAttribute, number])[]
  private readonly detachHalf: () => void
  private readonly solid: boolean
  private readonly sparkState: SparkBatchState
  private disposed = false
  emitted = 0

  /** Multiplies an additive batch's light, for an owner that brightens a whole batch (fireworks at night). */
  readonly glow = uniform(1)
  /** Multiplies every spark's opacity, for an owner that fades a whole batch. */
  readonly opacity = uniform(1)

  private buffers(capacity: number): T.InstancedBufferGeometry {
    const quad = new T.PlaneGeometry(1, 1), g = new T.InstancedBufferGeometry().copy(quad as unknown as T.InstancedBufferGeometry)
    quad.dispose(); g.instanceCount = capacity
    // WebGPU allows eight vertex buffers to a draw: the quad's corners and six of the spark's own
    // are seven. The quad's normal and uv would make nine (the draw, and the pass with it, are
    // rejected), so they go; the corner gives the uv.
    g.deleteAttribute('normal'); g.deleteAttribute('uv')
    // Stream these buffers to avoid a full upload on every render pass.
    const attr = (size: number) => new T.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(T.StreamDrawUsage)
    this.origin = attr(3); this.velocity = attr(3); this.settings = attr(4); this.plane = attr(4); this.motion = attr(2); this.tint = attr(3)
    this.attributes = [[this.origin, 3], [this.velocity, 3], [this.settings, 4], [this.plane, 4], [this.motion, 2], [this.tint, 3]]
    for (let i = 0; i < capacity; i++) this.settings.setXYZW(i, -1e4, 1, 0, 1)
    g.setAttribute('sparkOrigin', this.origin); g.setAttribute('sparkVelocity', this.velocity); g.setAttribute('sparkSettings', this.settings)
    g.setAttribute('sparkPlane', this.plane); g.setAttribute('sparkMotion', this.motion); g.setAttribute('sparkTint', this.tint)
    return g
  }

  resetCapacity(capacity: number): void {
    const previous = this.mesh.geometry
    this.capacity = capacity
    const geometry = this.buffers(capacity)
    this.mesh.geometry = geometry
    this.beyond.geometry = geometry
    this.next = this.emitted = 0
    this.maxExpiry = -Infinity
    this.lo = this.hi = -1
    this.wrapped = false
    previous.dispose()
  }

  /**
   * `solid`: blended normally in the spark's own colour (a firework's daytime twin).
   * `incandescent`: built with the hot look as well as the flat one (see the file's header).
   */
  constructor(public capacity: number, name: string, solid = false, readonly incandescent = false) {
    this.solid = solid
    this.look.value = incandescent ? 1 : 0
    this.sparkState = {
      clock: this.clock,
      minWidth: this.minWidth,
      maxLength: this.maxLength,
      heat: this.heat,
      look: this.look,
      taper: this.taper,
      glow: this.glow,
      opacity: this.opacity,
    }
    const g = this.buffers(capacity)
    let entry = sharedSparkMaterials.get(solid)
    if (!entry) {
      entry = { material: buildPooledSparkMaterial(solid), refs: 0 }
      sharedSparkMaterials.set(solid, entry)
    }
    entry.refs++
    const mat = entry.material
    this.mesh = new T.Mesh(g, mat); this.mesh.name = name; this.mesh.frustumCulled = false; this.mesh.renderOrder = 4
    this.beyond = new T.Mesh(g, mat); this.beyond.name = `${name} beyond water`
    // Asleep until the first emit(). Its owner's covered warm-up shows it (gear/warm.ts); left in the picture it would also
    // count as gear at work, and its shader would never be left for later (#1477).
    this.mesh.visible = false
    this.mesh.userData.sparkBatchState = this.sparkState
    this.beyond.userData.sparkBatchState = this.sparkState
    this.mesh.onBeforeRender = () => {
      const live = this.emitted > 0 && this.clock.value <= this.maxExpiry
      if (live) {
        this.mesh.geometry.instanceCount = Math.min(this.emitted, this.capacity)
      } else {
        this.mesh.geometry.instanceCount = 1
        // The last spark is out: sleep until the next emit().
        this.mesh.visible = false
      }
    }
    this.beyond.onBeforeRender = () => {
      this.mesh.geometry.instanceCount = this.emitted > 0 && this.clock.value <= this.maxExpiry
        ? Math.min(this.emitted, this.capacity)
        : 1
    }
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 4)
  }

  /** One spark, born now or `delay` seconds from now (a firework's later stages). */
  emit(at: { x: number; y: number; z: number }, velocity: { x: number; y: number; z: number }, spec: SparkSpec, color: T.Color, delay = 0): void {
    if (!Number.isFinite(at.x + at.y + at.z) || !Number.isFinite(velocity.x + velocity.y + velocity.z)) return
    if (!Number.isFinite(spec.life) || !(spec.life > 0) || !Number.isFinite(spec.width) || !Number.isFinite(spec.drag)) return
    if (!Number.isFinite(spec.gravity) || !Number.isFinite(spec.streak) || !Number.isFinite(spec.normal.x + spec.normal.y + spec.normal.z + spec.bounce)) return
    const safeDelay = Number.isFinite(delay) && delay > 0 ? delay : 0
    const i = this.next; const next = i + 1; this.next = next >= this.capacity ? 0 : next; this.emitted++
    const birth = this.clock.value + safeDelay
    const expiry = birth + spec.life
    if (expiry > this.maxExpiry) this.maxExpiry = expiry
    this.mesh.geometry.instanceCount = Math.min(this.emitted, this.capacity)
    if (!this.mesh.visible) this.mesh.visible = true
    this.origin.setXYZ(i, at.x, at.y, at.z); this.velocity.setXYZ(i, velocity.x, velocity.y, velocity.z)
    this.settings.setXYZW(i, birth, spec.life, spec.width, spec.drag)
    this.plane.setXYZW(i, spec.normal.x, spec.normal.y, spec.normal.z, spec.bounce)
    this.motion.setXY(i, spec.gravity, spec.streak); this.tint.setXYZ(i, color.r, color.g, color.b)
    // The slots written this frame, uploaded together by flush: an impact writes a dozen or so
    // sparks in a row, and a range per spark per attribute was a separate upload each.
    if (this.lo < 0) this.lo = this.hi = i
    else if (i === this.hi + 1) this.hi = i
    else this.wrapped = true
  }

  private lo = -1
  private hi = -1
  private wrapped = false
  /** Upload what emit wrote since the last flush: one range per attribute. Call once a frame, before drawing. */
  flush(): void {
    if (this.lo < 0) return
    const whole = this.wrapped, lo = this.lo, n = this.hi - this.lo + 1
    const attrs = this.attributes
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i][0], size = attrs[i][1]
      a.clearUpdateRanges()
      a.addUpdateRange(whole ? 0 : lo * size, whole ? this.capacity * size : n * size)
      a.needsUpdate = true
    }
    this.lo = this.hi = -1; this.wrapped = false
  }

  /** Immediately expire and hide every spark (for world changes or resets). */
  clear(): void {
    const prevCount = Math.min(this.emitted, this.capacity)
    this.next = 0
    this.emitted = 0
    this.maxExpiry = -Infinity
    this.lo = -1
    this.hi = -1
    this.wrapped = false
    this.mesh.geometry.instanceCount = 1
    this.mesh.visible = false
    if (prevCount > 0) {
      for (let i = 0; i < prevCount; i++) this.settings.setXYZW(i, -1e4, 1, 0, 1)
      this.settings.clearUpdateRanges()
      this.settings.addUpdateRange(0, prevCount * 4)
      this.settings.needsUpdate = true
    }
  }

  /** Carry everything already drawn across a world seam. */
  shift(dx: number, dz: number): void {
    this.flush()
    const a = this.origin.array as Float32Array
    for (let i = 0; i < a.length; i += 3) { a[i] += dx; a[i + 2] += dz }
    this.origin.clearUpdateRanges(); this.origin.addUpdateRange(0, a.length); this.origin.needsUpdate = true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachHalf()
    this.beyond.dispose()
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    const entry = sharedSparkMaterials.get(this.solid)
    if (entry) {
      entry.refs--
      if (entry.refs <= 0) {
        sharedSparkMaterials.delete(this.solid)
        entry.material.dispose()
      }
    }
  }
}
