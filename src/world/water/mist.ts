/**
 * Procedural lit mist at the foot of every waterfall: one instanced quad batch, one draw,
 * animated and shaded on the GPU. Each fall is wrapped to its image nearest the camera and
 * bent with the curved planet, lit by the scene's sun and sky with forward sun scatter and
 * night exposure attenuation so daytime spray looks airy and night vapour stays dark.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cos, cross, float, fract, inverseSqrt, max, mix, positionWorld, renderGroup,
  select, sin, smoothstep, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { fastFractalNoise3 as mx_fractal_noise_float } from '../../core/shaderF16'
import { createSoftDepthTexture, softParticleDepthFactor } from '../../fx/softDepth'
import { defineParam, params } from '../../../shared/params'
import { retire } from '../../core/retire'
import { applyCurve } from '../curve'
import { caveSkyAccess } from '../terrain/caves/skyAccessNodes'
import { paletteFor } from '../terrain/palettes'
import { windDrift } from '../weather'
import { registerAcrossWater, unregisterAcrossWater } from './acrossSurface'

export interface Fall {
  /** Canonical tile position of the plunge pool. */
  x: number
  y: number
  z: number
  /** Height of the fall, metres. */
  height: number
  /** River channel width at the plunge pool, metres. */
  width?: number
  /** Horizontal unit flow direction at the drop. */
  dirX?: number
  dirZ?: number
  /** Horizontal distance from launch to impact, in metres. */
  run?: number
  chute?: boolean
  /** A steep bed that levels out without a free-falling sheet. */
  impact?: boolean
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const hermite = (x: N, lo: number, invSpan: number): N => smoothstep(lo, lo + 1 / invSpan, x)
const invHermite = (x: N, lo: number, invSpan: number): N => float(1).sub(hermite(x, lo, invSpan))

/** Stable hash to [0, 1). */
function hash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

const LIFETIME = 5

/**
 * Strength of procedural lit mist rising at waterfall plunge pools (0 to 1, 0 turns it off).
 */
export const waterfallMist = defineParam<number>({
  id: 'water.fallMist', label: 'Waterfall mist', group: 'Water', scope: 'client',
  default: 0.65, min: 0, max: 1, step: 0.05,
})

const INV_PI = 1 / Math.PI

function waterTint(): N {
  const colour = new THREE.Color()
  let look = -1
  let lookParam = params.get('terrain.look')
  return uniform(new THREE.Color(0.2, 0.6, 0.7)).setGroup(renderGroup).onRenderUpdate(() => {
    if (!lookParam) lookParam = params.get('terrain.look')
    const now = Number(lookParam?.value ?? 0)
    if (now !== look) { look = now; colour.set(paletteFor(now).seaShallow) }
    return colour
  })
}

function createMistLighting(): { sunDir: N; sunRad: N; skyRad: N; groundRad: N } {
  let sun: THREE.DirectionalLight | null = null
  let hemi: THREE.HemisphereLight | null = null
  let search = 0
  let lastFrameId = -1
  let lastScene: THREE.Scene | null = null
  const sunDirValue = new THREE.Vector3(0, 1, 0)
  const sunRadValue = new THREE.Color(0.65, 0.65, 0.65)
  const skyRadValue = new THREE.Color(0.35, 0.35, 0.35)
  const groundRadValue = new THREE.Color(0.2, 0.2, 0.2)
  const tmpDir = new THREE.Vector3()

  const sync = (scene: THREE.Scene, frameId: number) => {
    if (scene === lastScene && frameId >= 0 && frameId === lastFrameId) return
    lastScene = scene
    lastFrameId = frameId
    if ((!sun || sun.parent === null || !hemi || hemi.parent === null) && search-- <= 0) {
      sun = null
      hemi = null
      search = 120
      scene.traverse((o) => {
        if (!sun && (o as THREE.DirectionalLight).isDirectionalLight) sun = o as THREE.DirectionalLight
        if (!hemi && (o as THREE.HemisphereLight).isHemisphereLight) hemi = o as THREE.HemisphereLight
      })
    }
    if (!sun && !hemi) {
      sunDirValue.set(0, 1, 0)
      sunRadValue.setRGB(0.65, 0.65, 0.65)
      skyRadValue.setRGB(0.35, 0.35, 0.35)
      groundRadValue.setRGB(0.2, 0.2, 0.2)
      return
    }
    if (sun) {
      tmpDir.copy(sun.position).sub(sun.target.position)
      if (tmpDir.lengthSq() > 1e-6) sunDirValue.copy(tmpDir).normalize()
      else sunDirValue.set(0, 1, 0)
      const k = sun.intensity * INV_PI
      sunRadValue.setRGB(sun.color.r * k, sun.color.g * k, sun.color.b * k)
    } else {
      sunDirValue.set(0, 1, 0)
      sunRadValue.setRGB(0, 0, 0)
    }
    if (hemi) {
      const k = hemi.intensity * INV_PI
      skyRadValue.setRGB(hemi.color.r * k, hemi.color.g * k, hemi.color.b * k)
      groundRadValue.setRGB(hemi.groundColor.r * k, hemi.groundColor.g * k, hemi.groundColor.b * k)
    } else {
      skyRadValue.setRGB(0, 0, 0)
      groundRadValue.setRGB(0, 0, 0)
    }
  }

  return {
    sunDir: uniform(sunDirValue).setGroup(renderGroup).onRenderUpdate((frame) => {
      sync(frame.scene as THREE.Scene, frame.frameId ?? -1)
      return sunDirValue
    }),
    sunRad: uniform(sunRadValue).setGroup(renderGroup).onRenderUpdate(() => sunRadValue),
    skyRad: uniform(skyRadValue).setGroup(renderGroup).onRenderUpdate(() => skyRadValue),
    groundRad: uniform(groundRadValue).setGroup(renderGroup).onRenderUpdate(() => groundRadValue),
  }
}

export class WaterfallMist {
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> | null = null
  /** The one mesh ever made: every world and level gives it new geometry and keeps its shader (#943). */
  private made: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> | null = null
  private falls: readonly Fall[] = []
  /** No falls yet: the mesh is only there for the covered entry to build its shaders with. */
  private idle = false
  private level = -1
  private gravity = 0
  private readonly clock = uniform(0)
  private readonly wind = uniform(new THREE.Vector2())
  private readonly camera = uniform(new THREE.Vector2())
  private readonly tile = uniform(1)
  private readonly invTile = uniform(1)
  private readonly strength = uniform(waterfallMist.value)
  private readonly exposureDim = uniform(1)

  constructor(private readonly parent: THREE.Object3D) {}

  get coveredMesh() { return waterfallMist.value > 0 ? this.mesh : null }

  /**
   * A draw of its own ahead of the world's, for falls that are there. The hidden puff of a world without any needs
   * none: the covered world draw builds its shaders with the rest (Volcanics.precompileMeshes), and a whole extra
   * draw at the front held everything else back by about 0.6 s on a phone (#1477).
   */
  drawCovered(draw: (root: THREE.Mesh) => void): void {
    const mesh = this.coveredMesh
    if (!mesh || this.idle) return
    const visible = mesh.visible, side = mesh.material.side
    try {
      mesh.visible = true
      draw(mesh)
    } finally {
      // The double-sided transparent pass changes side between its two draws.
      mesh.material.side = side
      mesh.visible = visible
    }
  }

  /**
   * Replace the falls. `tileSize` is the world's wrap width. A world without any keeps one hidden
   * puff: a river a player pours in build mode (#542) can fall at any moment, and the mist must not
   * build its shaders while they watch.
   */
  set(falls: readonly Fall[], tileSize: number, level = 3, gravity = 9.81): void {
    this.tile.value = tileSize
    this.invTile.value = tileSize > 0 ? 1 / tileSize : 0
    if (this.level === level && this.gravity === gravity && falls.length === this.falls.length && falls.every((fall, i) => {
      const old = this.falls[i]
      return fall.x === old.x
        && fall.y === old.y
        && fall.z === old.z
        && fall.height === old.height
        && fall.width === old.width
        && fall.dirX === old.dirX
        && fall.dirZ === old.dirZ
        && fall.run === old.run && fall.chute === old.chute && fall.impact === old.impact
    })) return
    this.level = level
    this.gravity = gravity
    const tier = Math.min(5, Math.max(0, Math.round(level)))
    const detailed = tier >= 3
    const cap = [48, 80, 144, 1600, 3200, 4800][tier]
    const sources = detailed ? falls : falls.filter(f => !f.chute)
    this.falls = sources.map(fall => ({ ...fall }))
    // Divide the budget between sites before packing, so the last river
    // still gets spray on worlds with many cascades.
    const share = Math.max(1, Math.floor(cap / Math.max(1, sources.length)))
    const batches = sources.map((f, index) => {
      if (index >= cap) return { puffs: 0, veil: 0, count: 0 }
      const plume = f.chute ? (f.impact ? 19 : 6) : Math.round(10 + 4 * Math.sqrt(Math.max(1, f.height)))
      const puffs = Math.min(share, [5, 9, 16, 28, 36, 44][tier], plume)
      const veil = Math.min(share - puffs, f.chute ? 0 : [0, 0, 0, 4, 6, 8][tier])
      const drops = Math.min(share - puffs - veil, [0, 0, 0, 28, 54, 84][tier])
      return { puffs, veil, count: puffs + veil + drops }
    })
    const planned = batches.reduce((sum, b) => sum + b.count, 0)
    this.idle = !planned
    const totalCount = planned || 1
    // Droplets and veils move by this; plain puffs leave it at zero. Every level carries it, so
    // every level draws with the same shader.
    const motion = new Float32Array(totalCount * 3)
    const origins = new Float32Array(totalCount * 3)
    const offsets = new Float32Array(totalCount * 3)
    const settings = new Float32Array(totalCount * 3)
    const seeds = new Float32Array(totalCount * 3)
    let cursor = 0
    for (let index = 0; index < sources.length; index++) {
      const f = sources[index]
      const energy = Math.sqrt(Math.max(1, f.height))
      const { puffs, veil, count } = batches[index]
      const fallWidth = Math.max(2, f.width ?? (2.5 + energy * 0.6))
      const hasDir = Number.isFinite(f.dirX) && Number.isFinite(f.dirZ)
      const dx = hasDir ? f.dirX! : Math.cos(index * 1.7)
      const dz = hasDir ? f.dirZ! : Math.sin(index * 1.7)
      const sx = -dz
      const sz = dx
      // A chute hugs the face. Keep its spray close to the running water,
      // reserving a wider fan for a plunge spreading over a flat pool.
      const latSpan = f.chute ? Math.min(4, fallWidth * 0.62) : Math.max(3.5, fallWidth * 1.15)
      const fwdSpan = f.chute ? 1.1 : Math.max(2.5, fallWidth * 0.6)
      const plumeRadius = f.chute ? (f.impact ? 4.2 : 2.6) : Math.min(6, 1.7 + energy * 0.54 + fallWidth * 0.1)
      const riseHeight = f.chute ? (f.impact ? 3.4 : 1.65) : Math.min(9, 2.4 + energy * 0.95)
      const puffOpacity = f.chute ? (f.impact ? 0.6 : 0.32) : Math.min(0.54, 0.29 + energy * 0.05)
      const baseSeed = index * 131
      for (let i = 0; i < count; i++) {
        const o = cursor
        cursor += 3
        origins[o] = f.x; origins[o + 1] = f.y; origins[o + 2] = f.z
        const r0 = hash(baseSeed + i)
        const r1 = hash(baseSeed + i + 17011)
        const r2 = hash(baseSeed + i + 39019)
        const r3 = hash(baseSeed + i + 61001)
        const lat = (r0 - 0.5) * latSpan
        const fwd = (0.1 + 0.65 * r1) * fwdSpan
        offsets[o] = sx * lat + dx * fwd; offsets[o + 1] = r2 * 0.45; offsets[o + 2] = sz * lat + dz * fwd
        settings[o] = plumeRadius; settings[o + 1] = riseHeight; settings[o + 2] = puffOpacity
        if (i >= puffs + veil) {
          // Ballistic travel. The horizontal drift separates fine droplets
          // from the main curtain. Vertical travel is 0.5 * gravity * t².
          const run = f.run ?? 0
          const spread = (r1 - 0.5) * Math.min(5, fallWidth * 0.6)
          offsets[o] = sx * spread - dx * run
          offsets[o + 1] = f.height
          offsets[o + 2] = sz * spread - dz * run
          const travel = run + 0.25 + 1.5 * r2
          motion[o] = dx * travel + sx * (r3 - 0.5)
          motion[o + 1] = dz * travel + sz * (r3 - 0.5)
          motion[o + 2] = Math.sqrt(Math.max(0.1, gravity) / (2 * Math.max(0.1, f.height)))
          settings[o] = 0.022 + r2 * 0.045
          settings[o + 1] = f.height
          settings[o + 2] = 0.48 + r2 * 0.48
        } else if (i >= puffs) {
          // Slow diffuse veil above the impact foam.
          motion[o + 2] = -0.1
          settings[o] *= 1.4
          settings[o + 1] *= 2
          settings[o + 2] *= 0.32
        }
        seeds[o] = r0; seeds[o + 1] = r1 * Math.PI * 2; seeds[o + 2] = r3
      }
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const geometry = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    geometry.instanceCount = totalCount
    geometry.setAttribute('mistOrigin', new THREE.InstancedBufferAttribute(origins, 3))
    geometry.setAttribute('mistOffset', new THREE.InstancedBufferAttribute(offsets, 3))
    geometry.setAttribute('mistSettings', new THREE.InstancedBufferAttribute(settings, 3))
    geometry.setAttribute('mistSeed', new THREE.InstancedBufferAttribute(seeds, 3))
    geometry.setAttribute('mistMotion', new THREE.InstancedBufferAttribute(motion, 3))
    const mesh = this.made ??= this.make(geometry)
    if (mesh.geometry !== geometry) { mesh.geometry.dispose(); mesh.geometry = geometry }
    mesh.visible = !this.idle && waterfallMist.value > 0
    if (this.mesh) return
    this.mesh = mesh
    registerAcrossWater(mesh, 'above')
    this.parent.add(mesh)
  }

  /** The mesh and its material. Everything a level or a world changes is in the geometry and the uniforms. */
  private make(geometry: THREE.BufferGeometry): THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial> {
    const trajectory = attribute('mistMotion', 'vec3')
    const origin = attribute('mistOrigin', 'vec3')
    const offset = attribute('mistOffset', 'vec3')
    const config = attribute('mistSettings', 'vec3')
    const random = attribute('mistSeed', 'vec3')

    // The image of the fall nearest the camera.
    const shift = this.camera.sub(origin.xz).mul(this.invTile).round().mul(this.tile).toVar()
    const rate = select(trajectory.z.equal(0), float(1 / LIFETIME), trajectory.z.abs())
    const age = fract(this.clock.mul(rate).add(random.x)).toVar()
    const angle = random.y
    const spread = config.x.mul(age.sqrt()).mul(random.z.mul(0.55).add(0.45)).toVar()
    // Newly entrained spray has little horizontal velocity. Only older
    // vapour travels far downwind.
    const drift = this.wind.mul(age.mul(age)).mul(LIFETIME * 0.34).toVar()
    const cloud = vec3(
      origin.x.add(shift.x).add(offset.x).add(angle.cos().mul(spread)).add(drift.x),
      origin.y.add(offset.y).add(age.mul(config.y)).add(0.35),
      origin.z.add(shift.y).add(offset.z).add(angle.sin().mul(spread)).add(drift.y),
    ).toVar()

    const droplet = trajectory.z.greaterThan(0)
    const centre = select(droplet, origin.add(offset).add(vec3(
      shift.x.add(trajectory.x.mul(age)), config.y.mul(age).mul(age).negate(), shift.y.add(trajectory.y.mul(age)),
    )), cloud).toVar()
    const toCamera = cameraPosition.sub(centre).toVar()
    const distSq = max(toCamera.dot(toCamera), 1e-8).toVar()
    // Collapse both close-up (<= 2 m) and distant (>= 240 m) mist quads to zero area so they rasterize zero pixels.
    const active = distSq.greaterThan(4).and(distSq.lessThan(240 * 240)).and(this.strength.greaterThan(0.001)).toVar()
    const q = uv().mul(2).sub(1).toVar()
    // Guard billboard basis, spin trig, and fade/scatter math behind active (< 242 m and strength > 0)
    // so distant waterfalls collapse to a zero-area quad without inverseSqrt, 3x cross, cos/sin, or smoothsteps.
    const distView = Fn(() => {
      const out = vec4(0, 0, 1, 242).toVar()
      If(active, () => {
        const invDist = inverseSqrt(distSq).toVar()
        out.assign(vec4(toCamera.mul(invDist), distSq.mul(invDist)))
      })
      return out
    })().toVar()
    const view = distView.xyz
    const dist = distView.w
    const right = Fn(() => {
      const out = vec3(1, 0, 0).toVar()
      If(active, () => {
        // cross((0,1,0), view) === (view.z, 0, -view.x); cross((0,0,1), view) === (-view.y, view.x, 0).
        const horizSq = view.x.mul(view.x).add(view.z.mul(view.z)).toVar()
        If(horizSq.greaterThan(1e-8), () => {
          out.assign(vec3(view.z, 0, view.x.negate()).mul(inverseSqrt(horizSq)))
        }).Else(() => {
          const alt = vec3(view.y.negate(), view.x, 0).toVar()
          out.assign(alt.mul(inverseSqrt(max(alt.dot(alt), 1e-8))))
        })
      })
      return out
    })().toVar()
    const up = Fn(() => {
      const out = vec3(0, 1, 0).toVar()
      If(active, () => {
        out.assign(cross(view, right))
      })
      return out
    })().toVar()

    const rq = Fn(() => {
      const out = vec2(0, 0).toVar()
      If(active, () => {
        const spinDir = random.z.sub(0.5).sign()
        const spin = random.y.add(age.mul(0.6).mul(spinDir)).toVar()
        const cs = cos(spin).toVar()
        const sn = sin(spin).toVar()
        out.assign(vec2(q.x.mul(cs).sub(q.y.mul(sn)), q.x.mul(sn).add(q.y.mul(cs))))
      })
      return out
    })()

    const activeQuad = select(active, float(1), float(0))
    const halfSize = config.x.mul(age.mul(1.25).add(0.55)).mul(0.55).mul(activeQuad).toVar()
    const material = new THREE.MeshBasicNodeMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    })
    const quad = right.mul(q.x).add(up.mul(q.y)).mul(halfSize)
    // Stretch in the projected direction of travel, including the sideways
    // component when a sheet is seen from above.
    const velocity = vec3(trajectory.x, config.y.mul(age).mul(-2), trajectory.y).mul(trajectory.z)
    const streak = velocity.sub(view.mul(velocity.dot(view))).mul(q.y.mul(0.008)).mul(activeQuad)
    material.positionNode = centre.add(quad).sub(select(droplet, streak, vec3(0)))

    // Mist inside a cave is lit only by the sky light that reaches it (#715).
    const lit = createMistLighting(), access = caveSkyAccess(positionWorld)
    const light = { sunDir: lit.sunDir, sunRad: lit.sunRad.mul(access), skyRad: lit.skyRad.mul(access), groundRad: lit.groundRad.mul(access) }
    const tint = waterTint()
    // Carry per-vertex rotated quad coords, age, distance, billboard basis, fade, and forward sun
    // scatter as varyings so mist fragments skip all billboard trig, cross products, and 4 smoothsteps.
    const fadeFwd = Fn(() => {
      const out = vec2(0, 0).toVar()
      If(active, () => {
        const lifeFade: N = float(1).toVar()
        If(age.lessThan(0.16), () => { lifeFade.assign(hermite(age, 0, 1 / 0.16)) })
          .ElseIf(age.greaterThan(0.38), () => { lifeFade.assign(invHermite(age, 0.38, 1 / 0.62)) })
        // nearFade [2, 7] and farFade [130, 240] are disjoint: skip both Hermites across [7, 130] m.
        const distFade = float(1).toVar()
        If(dist.lessThan(7), () => { distFade.assign(hermite(dist, 2, 1 / 5)) })
          .ElseIf(dist.greaterThan(130), () => { distFade.assign(invHermite(dist, 130, 1 / 110)) })
        const fwdDot = view.negate().dot(light.sunDir).max(0).toVar()
        const forwardScatter = fwdDot.mul(fwdDot).mul(fwdDot).mul(0.55)
        out.assign(vec2(lifeFade.mul(distFade).mul(config.z).mul(this.strength), forwardScatter))
      })
      return out
    })()
    const vMistRQ = vec4(rq, age, dist).toVarying('vMistRQ')
    // Project the orthonormal billboard basis onto sunDir and world Y in the vertex stage so
    // mist fragments drop 3 interpolated floats and skip 3 vec3 muls + normalize(vec3).
    const vMistSunDots = vec3(right.dot(light.sunDir), up.dot(light.sunDir), view.dot(light.sunDir)).toVarying('vMistSunDots')
    const vMistYBasis = vec3(right.y, up.y, view.y).toVarying('vMistYBasis')
    const vMistFadeFwd = fadeFwd.toVarying('vMistFadeFwd')
    const vMistSoft = halfSize.mul(0.85).toVarying('vMistSoft')
    const mistDepthTex = createSoftDepthTexture()
    // Tint and exposureDim are uniform per draw: evaluate directly instead of burning a vec3 varying slot.
    const mistTint = mix(tint, vec3(0.95, 0.98, 1), 0.72).mul(this.exposureDim)
    const vRq = vMistRQ.xy
    const vAge = vMistRQ.z
    const vDist = vMistRQ.w

    const qLenSq = q.lengthSq()
    // Merge noise, softDisc, wispMask, and puff lighting so empty quad corners (|q|^2 >= 1.44 or
    // softDisc == 0) skip all 4 FBM octaves, sqrt, normalize, dot, pow, and lighting mixes.
    const mistShade = Fn(() => {
      const out = vec4(0, 0, 0, 0).toVar()
      const r2 = qLenSq.toVar()
      If(r2.lessThan(1.44).and(vMistFadeFwd.x.greaterThan(0.001)), () => {
        const noiseCoord = vec3(
          vRq.mul(1.85).add(vec2(random.z.mul(41.7), random.y.mul(11.3))),
          vAge.mul(0.55).add(random.x.mul(19.1)),
        )
        const coarse = mx_fractal_noise_float(noiseCoord, 2, 2, 0.5).mul(0.5).add(0.5).toVar()
        const radialDist = r2.sqrt().add(coarse.sub(0.5).mul(0.42)).toVar()
        If(radialDist.lessThan(0.98), () => {
          const sd = float(1).toVar()
          If(radialDist.greaterThan(0.08), () => { sd.assign(invHermite(radialDist, 0.08, 1 / 0.9)) })
          const fine = float(0.5).toVar()
          // Skip fine 2-octave FBM past 110 m where high-frequency mist detail falls below a pixel.
          If(vDist.lessThan(110), () => {
            fine.assign(mx_fractal_noise_float(
              vec3(vRq.mul(4.1).add(vec2(random.x.mul(29.3), random.z.mul(53.1))), vAge.mul(0.85)),
              2, 2, 0.5,
            ).mul(0.5).add(0.5))
          })
          const fbm = coarse.mul(0.62).add(fine.mul(0.38)).toVar()
          // Skip sd.pow(0.7) + Hermite when fbm <= 0.18 (sd <= 1 => wispMask == 0) and skip pow(0.7) on solid core (sd >= 0.999).
          const wispMask = float(0).toVar()
          If(fbm.greaterThan(0.18), () => {
            const sdPow = float(1).toVar()
            If(sd.lessThan(0.999), () => { sdPow.assign(sd.pow(0.7)) })
            const wIn = fbm.mul(sdPow).toVar()
            If(wIn.greaterThan(0.18), () => {
              If(wIn.lessThan(0.78), () => { wispMask.assign(hermite(wIn, 0.18, 1 / 0.6)) }).Else(() => { wispMask.assign(1) })
            })
          })
          const zBulge = float(0.28284271).toVar()
          const invNorm = float(1).toVar()
          // Orthonormal basis norm^2 is r2 + zBulge^2 = max(1, r2 + 0.08): skip inverseSqrt on the 92% interior
          // and skip sqrt on the outer rim (r2 >= 0.92 -> zBulge = sqrt(0.08)).
          If(r2.lessThan(0.92), () => {
            zBulge.assign(float(1).sub(r2).sqrt())
          }).Else(() => {
            invNorm.assign(inverseSqrt(r2.add(0.08)))
          })
          const nLocal = vec3(q.x, q.y, zBulge).mul(invNorm).toVar()
          const ndotl = nLocal.dot(vMistSunDots).clamp(-1, 1).toVar()
          const wrapDiffuse = float(0).toVar()
          If(ndotl.greaterThan(-0.35), () => {
            If(ndotl.lessThan(0.85), () => { wrapDiffuse.assign(hermite(ndotl, -0.35, 1 / 1.2)) }).Else(() => { wrapDiffuse.assign(1) })
          })
          const normalY = nLocal.dot(vMistYBasis)
          const hemiFactor = normalY.mul(0.5).add(0.5)
          const ambient = mix(light.groundRad, light.skyRad, hemiFactor)
          const direct = light.sunRad.mul(wrapDiffuse.add(vMistFadeFwd.y))
          const densityShade = mix(0.82, 1.08, coarse)
          const soft = softParticleDepthFactor(vMistSoft, {
            depthTex: mistDepthTex,
            nearFade: false,
            minRange: 0.5,
            maxRange: 4.0,
          })
          const illumination = ambient.add(direct).mul(densityShade).toVar()
          If(trajectory.z.greaterThan(0), () => {
            const glint = smoothstep(0.68, 0.98, ndotl).mul(2.4)
            illumination.addAssign(light.sunRad.mul(glint).add(light.skyRad.mul(0.55)))
          })
          out.xyz.assign(mistTint.mul(illumination))
          out.w.assign(sd.mul(mix(0.35, 1, wispMask)).mul(vMistFadeFwd.x).mul(soft))
        })
      })
      return out
    })().toVar()
    material.colorNode = mistShade.xyz
    material.opacityNode = mistShade.w

    applyCurve(material)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    mesh.name = 'waterfall-mist'
    return mesh
  }

  private readonly drift = { x: 0, y: 0, z: 0 }

  update(dt: number, cameraX: number, cameraZ: number, cameraY = 0, exposureDim = 1): void {
    if (Number.isFinite(dt) && dt > 0) this.clock.value += dt
    if (!this.mesh || !Number.isFinite(cameraX + cameraY + cameraZ)) return
    const str = waterfallMist.value
    let show = str > 0 && !this.idle
    if (show && this.falls.length > 0 && this.tile.value > 0) {
      const tile = this.tile.value
      const halfTile = tile * 0.5
      const invTile = this.invTile.value
      show = false
      for (let i = 0; i < this.falls.length; i++) {
        const f = this.falls[i]
        const rawX = cameraX - f.x, rawZ = cameraZ - f.z
        const dx = rawX > -halfTile && rawX < halfTile ? -rawX : Math.round(rawX * invTile) * tile - rawX
        const dz = rawZ > -halfTile && rawZ < halfTile ? -rawZ : Math.round(rawZ * invTile) * tile - rawZ
        const dy = f.y - cameraY
        if (dx * dx + dy * dy + dz * dz < 260 * 260) { show = true; break }
      }
    }
    this.mesh.visible = show
    if (!show) return
    this.strength.value = str
    this.exposureDim.value = Number.isFinite(exposureDim) ? Math.max(0, exposureDim) : 1
    // The wind where the camera is: mist is only seen nearby, and one sample keeps it one draw.
    windDrift(cameraX, cameraY, cameraZ, this.drift)
    this.wind.value.set(this.drift.x, this.drift.z)
    this.camera.value.set(cameraX, cameraZ)
  }

  private hide(): void {
    if (!this.mesh) return
    unregisterAcrossWater(this.mesh)
    this.parent.remove(this.mesh)
    this.mesh = null
  }

  /** No falls here. The mesh is kept, out of the scene, for the next world that has some. */
  clear(): void {
    this.falls = []
    this.hide()
  }

  dispose(): void {
    this.clear()
    if (!this.made) return
    this.made.geometry.dispose()
    this.made.material.dispose()
    retire(this.made)
    this.made = null
  }
}

/** Falls from the river data: the foot of the steepest stretch of every drop. */
export function fallsFromRivers(
  rivers: readonly {
    points: readonly { x: number; y: number; z: number }[]
    width?: number
    drops?: readonly { height: number; steepest?: { start: number; end: number; height: number } }[]
  }[],
): Fall[] {
  const falls: Fall[] = []
  for (const r of rivers) {
    for (const d of r.drops ?? []) {
      const s = d.steepest
      if (!s) continue
      const lip = r.points[Math.min(r.points.length - 1, Math.max(0, s.start))]
      const foot = r.points[Math.min(r.points.length - 1, s.end)]
      const dx = foot.x - lip.x
      const dz = foot.z - lip.z
      const len = Math.sqrt(dx * dx + dz * dz)
      falls.push({
        x: foot.x,
        y: foot.y,
        z: foot.z,
        height: s.height,
        run: len,
        width: r.width,
        ...(len > 1e-4 ? { dirX: dx / len, dirZ: dz / len } : {}),
      })
    }
  }
  return falls
}

/** Additional launch sites follow long rock chutes between the main plunge pools.
 * Sample in world metres so quality changes never move a source. */
export function cascadeSpraySources(
  rivers: readonly { points: readonly { x: number; y: number; z: number }[]; width: number }[],
  iceLine: number,
): Fall[] {
  const sources: Fall[] = []
  for (const { points, width } of rivers) {
    let lip = points[0]
    let last: Fall | undefined
    for (let i = 1; i < points.length; i++) {
      const p = points[i], height = lip.y - p.y
      const dx = p.x - lip.x, dz = p.z - lip.z, run = Math.hypot(dx, dz)
      if (lip.y < iceLine && height < 6 && run < 10) continue
      if (lip.y < iceLine && height >= 4 && run > 0.1 && height > run * 0.55) {
        last = { x: p.x, y: p.y, z: p.z, height, width, dirX: dx / run, dirZ: dz / run, run, chute: true }
        sources.push(last)
      } else if (last) {
        // A chute that hugs its bed never creates a ballistic drop. Put
        // the denser cloud on the last steep reach before the runout.
        last.impact = true
        last = undefined
      }
      lip = p
    }
    if (last) last.impact = true
  }
  return sources
}
