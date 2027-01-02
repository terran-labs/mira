/**
 * World arch (#993): visual looks during a crossing between worlds.
 *
 * Three candidate looks, selected by the client development setting `arch.crossingLook`:
 *  - 0: none (default, zero extra shaders compiled, zero draws).
 *  - 1: WRAP. The ring's two wound Helix bands continue past the surface as twin ribbons of
 *       light that wind round the car and the screen edge in the ring's own proportions, then
 *       unwind forward into the new world on release.
 *  - 2: POOL. An expanding wave on still water stood on edge carries the new world behind it,
 *       with a thin sky-mirror film that peels off on release.
 *  - 3: ORBIT. The sun, departing world and next world on their solar orbits (from `solarOrder`
 *       and `lobbyLook`), the next world growing until its sky opens into the world you stand in.
 *
 * Rules:
 *  - Loaded only from `WorldArch.ts` (lazy-loaded by `archSlot.ts`), so with `world.arch` off
 *    not one byte loads or runs.
 *  - Only the chosen look builds and compiles its material, behind the loading cover or settings
 *    veil (`precompileMeshes`), so nothing compiles in view.
 *  - Draws at `ARCH_SHEET_WIPE_ORDER + 2` with `depthTest: true, depthWrite: false` in front of
 *    `uHoldDepth`, keeping the vehicle cleanly in front and the far world readable behind.
 *  - Preserves destination alpha (`blendSrcAlpha = Zero, blendDstAlpha = One`) so the held
 *    picture's `glowShare` marks stay intact.
 *  - Never lengthens a crossing: hold motion uses asymptotic progress and incommensurate phases
 *    so 1 s and 12 s holds neither run out nor visibly loop, and exit finishes inside `FarView`'s
 *    existing 0.6 s dissolve.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraProjectionMatrix, clamp, cos, exp, float, max, min, mix, sin,
  smoothstep, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { planetById } from '../planetRecipes'
import { biomeColour } from './archGlyphs'
import { ARCH_SHEET_WIPE_ORDER } from './FarView'
import { worldArch } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Development selector for crossing looks: 0 none (default), 1 WRAP, 2 POOL, 3 ORBIT. */
export const archCrossingLook = defineParam({
  id: 'arch.crossingLook',
  label: 'World arch crossing look: 0 none, 1 wrap, 2 pool, 3 orbit',
  group: 'Graphics',
  scope: 'client',
  get hidden() { return !worldArch.value },
  default: 0,
  min: 0,
  max: 3,
  step: 1,
})

export type CrossingMode = 0 | 1 | 2 | 3

export interface CrossingStartInfo {
  readonly fromRecipe: string
  readonly toRecipe: string
  readonly fromLook: number
}

/** Helix ring proportions from archShapes.ts RINGS[2]: 3 half-turns, split twin rails. */
const HELIX_HALF_TURNS = 3
const WRAP_SEGMENTS_DESKTOP = 80
const WRAP_SEGMENTS_MOBILE = 44
const WRAP_ACROSS = 2
const WATER_EXEMPT = 'world arch crossing overlay, drawn over the held picture and never beyond water'

/** Build one procedural BufferGeometry containing both wound Helix bands and their split companion rails. */
function buildWrapGeometry(mobile: boolean): THREE.BufferGeometry {
  const segs = mobile ? WRAP_SEGMENTS_MOBILE : WRAP_SEGMENTS_DESKTOP
  const cols = WRAP_ACROSS + 1
  const rows = segs + 1
  // 2 wound bands (-1, +1) x 2 split rails per band (0 main, 1 companion) = 4 continuous ribbons.
  const ribbons = 4
  const vertsPerRibbon = rows * cols
  const totalVerts = ribbons * vertsPerRibbon
  const positions = new Float32Array(totalVerts * 3)
  const wrapData = new Float32Array(totalVerts * 4)
  const indices: number[] = []

  let vOffset = 0
  for (let bandIdx = 0; bandIdx < 2; bandIdx++) {
    const band = bandIdx === 0 ? -1 : 1
    for (let strand = 0; strand < 2; strand++) {
      const base = vOffset
      for (let i = 0; i <= segs; i++) {
        const s = i / segs
        for (let j = 0; j <= WRAP_ACROSS; j++) {
          const v = (j / WRAP_ACROSS) * 2 - 1
          const p3 = vOffset * 3
          // Nominal placeholder bounds; the vertex shader places every vertex in camera view space.
          positions[p3] = v * 0.5
          positions[p3 + 1] = band * 0.5
          positions[p3 + 2] = -1 - s * 10
          const d4 = vOffset * 4
          wrapData[d4] = s
          wrapData[d4 + 1] = v
          wrapData[d4 + 2] = band
          wrapData[d4 + 3] = strand
          vOffset++
        }
      }
      for (let i = 0; i < segs; i++) {
        for (let j = 0; j < WRAP_ACROSS; j++) {
          const a = base + i * cols + j
          const b = a + 1
          const c = a + cols
          const d = c + 1
          indices.push(a, c, b, b, c, d)
        }
      }
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('wrapData', new THREE.BufferAttribute(wrapData, 4))
  geo.setIndex(indices)
  return geo
}

/** Configure premultiplied RGB blending while leaving the scene's `glowShare` alpha untouched. */
function setPremulPreserveAlpha(material: THREE.Material): void {
  material.transparent = true
  material.depthTest = true
  material.depthWrite = false
  material.blending = THREE.CustomBlending
  material.blendEquation = THREE.AddEquation
  material.blendSrc = THREE.OneFactor
  material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendEquationAlpha = THREE.AddEquation
  material.blendSrcAlpha = THREE.ZeroFactor
  material.blendDstAlpha = THREE.OneFactor
}

function accentColor(recipe: string, lookFallback: number, out: THREE.Color): THREE.Color {
  const planet = planetById(recipe)
  const look = typeof planet?.values['terrain.look'] === 'number' ? planet.values['terrain.look'] : lookFallback
  const hex = MONUMENT_ACCENT_HEX[look]
  if (hex !== undefined) return out.setHex(hex)
  const [r, g, b] = biomeColour(recipe as never)
  return out.setRGB(r, g, b)
}

export class CrossingLook {
  private readonly scene: THREE.Scene
  private readonly mobile: () => boolean
  private readonly meshes = new Map<CrossingMode, THREE.Mesh>()
  private active = false
  private mode: CrossingMode = 0
  private elapsed = 0
  private releasing = false
  private readonly carView = new THREE.Vector3()
  private readonly invView = new THREE.Matrix4()
  private cachedMatchMedia: typeof matchMedia | null = null
  private reducedMotionQuery: MediaQueryList | null = null

  // Shared uniforms across looks (updated on CPU once per frame only while crossing).
  private readonly uTime: N = uniform(0)
  private readonly uRelease: N = uniform(0)
  private readonly uCalm: N = uniform(0)
  private readonly uHoldDepth: N = uniform(20)
  /** (aspect, tanHalfFov, nearZ, farZ) of the current frame's camera. */
  private readonly uViewMetrics: N = uniform(new THREE.Vector4(16 / 9, Math.tan(Math.PI / 6), 0.85, 18))
  /** Vehicle center in camera view space: (x, y, z) where z < 0 is ahead of the camera. */
  private readonly uCarView: N = uniform(new THREE.Vector3(0, -1.1, -8))
  /** 1 / toneMappingExposure so display radiance stays consistent by day and night. */
  private readonly uInvExposure: N = uniform(3.2)
  private readonly uFromColor: N = uniform(new THREE.Color(0x9ad4f5))
  private readonly uToColor: N = uniform(new THREE.Color(0xb8c8e8))

  constructor(scene: THREE.Scene, mobile: () => boolean) {
    this.scene = scene
    this.mobile = mobile
  }

  get selectedMode(): CrossingMode {
    const raw = Math.round(Number(archCrossingLook.value) || 0)
    return (raw >= 1 && raw <= 3 ? raw : 0) as CrossingMode
  }

  owns(object: object): boolean {
    for (const mesh of this.meshes.values()) if (mesh === object) return true
    return false
  }

  /** Build and yield only the currently selected look so nothing compiles while at default 0. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (mesh) yield mesh
  }

  private isReducedMotion(): boolean {
    try {
      if (typeof matchMedia !== 'function') return false
      if (this.cachedMatchMedia !== matchMedia) {
        this.cachedMatchMedia = matchMedia
        this.reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)')
      }
      return this.reducedMotionQuery?.matches ?? false
    } catch {
      return false
    }
  }

  private ensureMesh(mode: CrossingMode): THREE.Mesh | null {
    if (mode === 0) return null
    const existing = this.meshes.get(mode)
    if (existing) return existing
    let mesh: THREE.Mesh | null = null
    if (mode === 1) mesh = this.createWrapMesh()
    if (!mesh) return null
    mesh.renderOrder = ARCH_SHEET_WIPE_ORDER + 2
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.userData.waterSortExempt = WATER_EXEMPT
    this.scene.add(mesh)
    this.meshes.set(mode, mesh)
    return mesh
  }

  /** Look 1 (WRAP): two wound Helix bands continuing past the ring plane round the car and screen edge. */
  private createWrapMesh(): THREE.Mesh {
    const mobile = this.mobile()
    const geo = buildWrapGeometry(mobile)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-crossing-wrap'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)

    const data: N = attribute('wrapData', 'vec4')
    const sAttr: N = data.x
    const vAttr: N = data.y
    const band: N = data.z
    const strand: N = data.w

    m.vertexNode = Fn(() => {
      const t: N = this.uTime
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x
      const tanHalfFov: N = this.uViewMetrics.y
      const nearZ: N = this.uViewMetrics.z
      const farZ: N = this.uViewMetrics.w

      // On release, the ribbons glide forward into the new world and unwind outward past the edges.
      const sFlow: N = clamp(sAttr.add(easeRel.mul(0.28)), 0, 1).toVar()
      // Non-linear depth spacing gives denser curvature near the screen edge and round the car.
      const depthCurve: N = sFlow.mul(sFlow).mul(0.45).add(sFlow.mul(0.55)).toVar()
      const z: N = mix(nearZ, farZ, depthCurve).negate().toVar()
      const depth: N = z.negate().toVar()

      // Visible frustum half-extents at this depth keep proportions balanced on desktop and upright phones.
      const halfH: N = depth.mul(tanHalfFov).toVar()
      const halfW: N = halfH.mul(aspect).toVar()

      // Smoothly ease the tunnel axis from screen center at the ring edge to the car's body and toward the vista.
      const carWeight: N = sin(sFlow.mul(Math.PI)).mul(0.75).toVar()
      const cx: N = this.uCarView.x.mul(carWeight)
      const cy: N = this.uCarView.y.mul(mix(float(0.18), float(0.82), carWeight))

      // Radial envelope: hugs the screen border near s=0, wraps cleanly round the car mid-way, tapers ahead.
      const breathe: N = float(1).sub(calm).mul(sin(t.mul(0.61).add(sFlow.mul(3.4))).mul(0.035).add(sin(t.mul(1.07).sub(sFlow.mul(2.1))).mul(0.02)))
      const envNear: N = mix(float(0.95), float(0.58), smoothstep(0.0, 0.48, sFlow))
      const envFar: N = mix(envNear, float(0.32), smoothstep(0.42, 1.0, sFlow)).toVar()
      const openOut: N = float(1).add(easeRel.mul(1.55))
      const rxRaw: N = halfW.mul(envFar.add(breathe)).mul(openOut)
      const ryRaw: N = halfH.mul(envFar.add(breathe)).mul(openOut)
      // Guarantee generous clearance around the vehicle body even on narrow portrait phone screens.
      const nearCar: N = exp(sFlow.sub(0.42).mul(sFlow.sub(0.42)).mul(-14.0))
      const minClearX: N = mix(float(0.25), float(2.5), nearCar)
      const minClearY: N = mix(float(0.25), float(2.1), nearCar)
      const rx: N = max(rxRaw, minClearX).toVar()
      const ry: N = max(ryRaw, minClearY).toVar()

      // Helix double-band orbit: 3 half-turns along the run, unwinding smoothly during release.
      const twistSpan: N = float(Math.PI * HELIX_HALF_TURNS * 0.58).mul(float(1).sub(easeRel.mul(0.78)))
      const spin: N = float(1).sub(calm).mul(t.mul(0.42))
      const baseAngle: N = float(0.35).add(band.mul(Math.PI * 0.5).add(float(Math.PI * 0.5)))
      // Paired companion rail trails slightly behind its main rail in azimuth, echoing Helix's split gap.
      const angle: N = baseAngle.add(sFlow.mul(twistSpan)).add(spin).add(strand.mul(0.14).mul(band)).toVar()
      const ca: N = cos(angle).toVar()
      const sa: N = sin(angle).toVar()

      // Spine center in view space.
      const spineX: N = cx.add(ca.mul(rx))
      const spineY: N = cy.add(sa.mul(ry))

      // Local radial & tangential basis perpendicular to the sightline.
      const rad: N = vec3(ca, sa, 0).toVar()
      const tan: N = vec3(sa.negate(), ca, 0).toVar()

      // Local Helix twist of the band cross-section (matches oculusFrame's 3 half-turns).
      const localTwist: N = sFlow.mul(Math.PI * HELIX_HALF_TURNS).add(band.mul(0.8)).add(spin.mul(1.5)).mul(float(1).sub(easeRel.mul(0.75))).toVar()
      const ct: N = cos(localTwist).toVar()
      const st: N = sin(localTwist).toVar()

      // Split rail offset along the twisted frame (Helix split = 1 vs half = 0.63 -> open sky between rails).
      const scaleUnit: N = min(halfW, halfH).mul(0.145).mul(mix(float(1.15), float(0.62), sFlow)).toVar()
      const splitOffset: N = mix(float(-0.55), float(0.82), strand).mul(scaleUnit).toVar()
      const offDir: N = rad.mul(ct).add(tan.mul(st)).toVar()
      const widthDir: N = rad.mul(st.negate()).add(tan.mul(ct)).add(vec3(0, 0, ct.mul(0.28))).toVar()

      // Main band is wider and silken; companion rail is a slender luminous accent strip.
      const halfWidth: N = mix(float(1.05), float(0.46), strand).mul(scaleUnit).mul(float(1).add(easeRel.mul(0.35)))
      const pos: N = vec3(spineX, spineY, z).add(offDir.mul(splitOffset)).add(widthDir.mul(vAttr.mul(halfWidth)))
      return cameraProjectionMatrix.mul(vec4(pos, 1))
    })()

    const shaded: N = Fn(() => {
      const s: N = sAttr
      const v: N = vAttr
      const t: N = this.uTime
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()

      // Fast, continuous emergence from the ring edge on crossing; smooth fade before release finishes.
      const entryProgress: N = float(1).sub(exp(t.mul(-3.6))).toVar()
      const leadEdge: N = smoothstep(s.sub(0.16), s.add(0.06), entryProgress.mul(1.22))
      const entryFade: N = smoothstep(0.0, 0.14, t)
      const relClear: N = float(1).sub(smoothstep(0.0, 0.92, easeRel))
      const relSweep: N = smoothstep(easeRel.mul(0.85).sub(0.12), easeRel.mul(0.85).add(0.18), s)
      const ends: N = smoothstep(0.0, 0.09, s).mul(smoothstep(1.0, 0.78, s))
      const envelope: N = leadEdge.mul(entryFade).mul(relClear).mul(relSweep).mul(ends).toVar()

      // Soft feathered width profile: zero hard edges, crisp Helix inlay filament inside a silken aura.
      const edgeMask: N = float(1).sub(smoothstep(0.62, 1.0, abs(v)))
      const silk: N = exp(v.mul(v).mul(-4.2)).mul(edgeMask).toVar()
      // Outer inlay hairline matches Helix's `hair` strip; companion rail carries a centered fine filament.
      const inlayPos: N = mix(float(0.32), float(0.0), strand)
      const inlayDist: N = v.sub(inlayPos)
      const core: N = exp(inlayDist.mul(inlayDist).mul(mix(float(-52.0), float(-36.0), strand))).mul(edgeMask).toVar()
      const subThread: N = exp(v.add(0.36).mul(v.add(0.36)).mul(-34.0)).mul(float(1).sub(strand)).mul(edgeMask)

      // Incommensurate traveling silk waves so 1 s and 12 s holds never visibly loop or run out.
      const flowT: N = t.mul(float(1).sub(calm))
      const w1: N = sin(s.mul(13.0).sub(flowT.mul(2.9)).add(band.mul(1.7)).add(v.mul(1.9)))
      const w2: N = sin(s.mul(21.03).sub(flowT.mul(4.71)).sub(v.mul(3.1)).add(strand.mul(2.3)))
      const w3: N = mobile ? float(0) : sin(s.mul(8.09).add(flowT.mul(1.79)).add(v.mul(2.5)))
      const stream: N = w1.mul(0.24).add(w2.mul(0.16)).add(w3.mul(0.11)).add(0.78).toVar()
      const pulse: N = clamp(w1.mul(0.5).add(0.5), 0, 1).mul(clamp(w2.mul(0.5).add(0.5), 0, 1)).toVar()

      // Hue shifts from the departing world's ring accent near the camera to the destination's ahead.
      const hue: N = mix(this.uFromColor, this.uToColor, smoothstep(0.18, 0.84, s)).toVar()
      const coreTint: N = mix(hue, vec3(0.95, 0.98, 1.0), 0.52)

      // Exposed radiance stays restrained and local: silky translucent ribbon body + crisp luminous hairline.
      const strandGain: N = mix(float(1.0), float(0.74), strand)
      const bodyLight: N = hue.mul(silk.mul(0.42).add(subThread.mul(0.34))).mul(stream)
      const coreLight: N = coreTint.mul(core.mul(float(1.45).add(pulse.mul(0.55))))
      const rgb: N = bodyLight.add(coreLight).mul(envelope).mul(strandGain).mul(this.uInvExposure)
      // Subtle translucent dark-glass backing under the broad ribbon keeps contrast against sunlit ground and sky.
      const alpha: N = clamp(silk.mul(0.24).add(core.mul(0.14)).mul(envelope).mul(strandGain), 0, 0.42)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-wrap'
    return mesh
  }

  /** Called when the vehicle passes the arch plane and the held view covers the screen. */
  begin(info: CrossingStartInfo): void {
    this.hide()
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (!mesh) return
    this.mode = mode
    this.active = true
    this.elapsed = 0
    this.releasing = false
    accentColor(info.fromRecipe, info.fromLook, this.uFromColor.value)
    accentColor(info.toRecipe, info.fromLook, this.uToColor.value)
    this.uTime.value = 0
    this.uRelease.value = 0
    this.uCalm.value = this.isReducedMotion() ? 1 : 0
    mesh.visible = true
  }

  /** Called when `WorldArch.fill(false)` starts the 0.6 s dissolve (or clears immediately on `atOnce`). */
  release(atOnce: boolean): void {
    if (!this.active) return
    if (atOnce) { this.hide(); return }
    this.releasing = true
  }

  /** Each frame while filling or handing back. Never extends `release` or blocks hand-back. */
  update(
    camera: THREE.PerspectiveCamera,
    dt: number,
    holdDepth: number,
    exposure: number,
    dissolve: number,
    carWorldPos?: THREE.Vector3,
  ): void {
    if (!this.active || this.mode === 0) return
    const mesh = this.meshes.get(this.mode)
    if (!mesh) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.elapsed += step
    const rel = this.releasing ? Math.min(1, Math.max(0, dissolve)) : 0
    if (this.releasing && rel >= 0.999) { this.hide(); return }

    this.uTime.value = this.elapsed
    this.uRelease.value = rel
    this.uCalm.value = this.isReducedMotion() ? 1 : 0

    const safeHold = Math.max(6, Number.isFinite(holdDepth) && holdDepth > 0 ? holdDepth : 20)
    this.uHoldDepth.value = safeHold
    const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360)
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.1 ? camera.aspect : 16 / 9
    const nearZ = Math.max(0.75, camera.near + 0.5)
    const farZ = Math.max(nearZ + 2, safeHold - 0.55)
    this.uViewMetrics.value.set(aspect, tanHalfFov, nearZ, farZ)

    const expSafe = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    // Keep exposed display radiance consistent across day (0.28) and night (1.0).
    this.uInvExposure.value = 1 / Math.max(expSafe, 0.08)

    if (carWorldPos) {
      camera.updateMatrixWorld()
      this.invView.copy(camera.matrixWorld).invert()
      this.carView.copy(carWorldPos).applyMatrix4(this.invView)
      this.carView.z = Math.min(-2.5, Math.max(-(farZ - 1.2), this.carView.z))
      this.uCarView.value.copy(this.carView)
    } else {
      this.uCarView.value.set(0, -1.0, -Math.min(8, farZ * 0.5))
    }

    mesh.visible = true
  }

  hide(): void {
    this.active = false
    this.releasing = false
    this.mode = 0
    for (const mesh of this.meshes.values()) mesh.visible = false
  }

  dispose(): void {
    this.hide()
    for (const mesh of this.meshes.values()) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.meshes.clear()
  }
}
