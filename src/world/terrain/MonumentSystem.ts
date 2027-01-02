/**
 * Draws the world's seed-driven procedural landmark (`data.monument`) and secondary monolith
 * architecture (`data.architectures`, including angular ramps, spine bridges, overlooks,
 * chevron arcades, and split kickers) with primitive Rapier colliders. Zero external models
 * or bitmaps: one shared procedural stone/obsidian/inlay material across everything.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, atan, attribute, float, fract, length, max, mix, modelPosition, modelViewMatrix, normalWorld, positionGeometry, positionLocal, positionView, positionWorld, sin, uniform, uv, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import type { System } from '../../core/Game'
// The stone's grain, mottling and streaks: half-precision simplex where the GPU has shader-f16, the
// same MaterialX noise as before on WebGL 2 and on GPUs without it (core/shaderF16.ts).
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { GROUP_ALL, GROUP_TERRAIN, RAMP_DECK_GROUPS, RAPIER, groups } from '../../core/physics'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import { params } from '../../../shared/params'
import { worldArch } from '../arch/params'
import { glacialDetailMask } from '../sky/glacialOrbitNodes'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { paletteFor } from "./palettes"
import { worldSeaKind } from './settings'
import { type GroundTiles, sameValue } from './groundTiles'
import type { HeightSampler } from './sampler'
import { worldMonumentEffect, worldMonumentVariant, type MonumentPlacement } from './monumentLayout'
import { GLACIAL_ICE, MONUMENT_ACCENT_HEX, type MonumentCollider, type MonumentShape, type ShapeMesh, buildMonumentShapeSteps, clampMonumentVariant, monumentVariantBeside } from './monumentShapes'
import { type ArchitecturePlacement, worldArchitecture } from './architectureLayout'
import { architectureFinish, structureDetail, structureInlay, structurePolish } from './architectureFinish'
import { buildArchitectureShape } from './architectureShapes'
import { landmarkResonance, stepResonance } from './landmarkResonance'
import { clearSanctuary, sanctuaryVisit } from './sanctuaryVisit'
import { monumentPhenomena } from '../../../shared/previewParams'
import { landmarkAnswer } from '../../audio/params'
import { freezeMatrix } from '../staticMatrix'
import { conduitGlow, wakeFlare } from './bioGlow'
import {
  createArchitecturalSolidMaterial, monumentColliderDesc, sharedArchitecturalSolidMaterial, syncSharedArchitecturalSolid,
  type ArchitecturalSolidState, type ArchitecturalSolidUniforms,
} from './archMaterial'
export {
  createArchitecturalSolidMaterial, monumentColliderDesc, sharedArchitecturalSolidMaterial, syncSharedArchitecturalSolid,
  type ArchitecturalSolidState, type ArchitecturalSolidUniforms,
} from './archMaterial'

interface PlacedCollider {
  collider: RAPIER.Collider
  ox: number
  oy: number
  oz: number
}

const MOTE_COUNT = 28
const BOLT_STEP = 100 / MOTE_COUNT

const hermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> => {
  const shifted = lo === 0 ? x : x.sub(lo)
  const u = (invSpan === 1 ? shifted : shifted.mul(invSpan)).clamp(0, 1).toVar()
  return u.mul(u).mul(float(3).sub(u.mul(2)))
}
const invHermite = (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number): THREE.Node<'float'> =>
  float(1).sub(hermite(x, lo, invSpan))

const MONUMENT_ACTIVATE_R = 220
const MONUMENT_PRUNE_R = 280
const MONUMENT_SYNC_STEP = 6
const MONUMENT_MOVER_ACTIVATE_R = 120
const MONUMENT_MOVER_PRUNE_R = 160
const MONUMENT_MOVER_POLL_TICKS = 15
/** Secondary architectures beyond this toroidal distance from spawn are built lazily when streamColliders is on (#151). */
const MONUMENT_ARCH_EAGER_R = 500
/** Max camera distance (beyond arch radius + 16 m) at which place() materializes a deferred secondary arch (#151). */
const MONUMENT_ARCH_VISUAL_BUILD_R = 440

interface ArchEntry {
  placement: ArchitecturePlacement
  /** Built solid mesh, or null while deferred in streaming boot mode (#151). */
  mesh: THREE.Mesh | null
  /** Its draped paving, bent with the ground rather than with the structure (#484). */
  paving: THREE.Mesh | null
  height: number
  specs: MonumentCollider[]
  yaw: number
  colliders: PlacedCollider[]
  colTileX: number
  colTileZ: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
  shDSq: number
}

function hash(i: number): number {
  let n = Math.imul(i + 1, 0x45d9f3b)
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

/**
 * `?monumentVariant=-1..8` opens the visit on that landmark design (-1 the world's own). Read once at start and
 * nothing when absent; the parameter still changes it live afterwards.
 */
let queryRead = false
function readVariantQuery(): void {
  if (queryRead) return
  queryRead = true
  if (typeof location === 'undefined') return
  const raw = new URLSearchParams(location.search).get('monumentVariant')
  if (raw !== null && raw !== '') params.set(worldMonumentVariant.def.id, clampMonumentVariant(Number(raw)))
}

export class Monument implements System {
  private readonly group = new THREE.Group()
  private readonly mainGroup = new THREE.Group()
  /**
   * The landmark's paving. The stone is bent with the planet as one rigid piece about its
   * centre (`rigidCurveRoot`), which draws a point d metres out about d^2 / 2R higher than the
   * ground there: 15 cm at an Alpine dial's rim. Paving lies on the ground, so it is bent per
   * vertex like the ground and stays where the wheels rest (#484).
   */
  private readonly pavingGroup = new THREE.Group()
  private readonly archGroup = new THREE.Group()
  private readonly solidMaterial: THREE.MeshStandardNodeMaterial
  private readonly releaseSolidMaterial: () => void
  private readonly archSolidState: ArchitecturalSolidState
  private readonly finish = uniform(new THREE.Vector4())
  private readonly archLamp = uniform(new THREE.Color())
  private readonly archLampScaled = uniform(new THREE.Color())
  private readonly archTuning = uniform(new THREE.Vector3(1, 1, 1))
  private readonly clock = uniform(0)
  private readonly pillar = uniform(0)
  private readonly bolt = uniform(0)
  private readonly skyWhite = new THREE.Color(4, 4, 6)
  private readonly sanctuaryOptics = Boolean(monumentPhenomena.value)
  private readonly effect = uniform(1)
  private readonly emissiveGain = uniform(2.1)
  private readonly fxColor = uniform(new THREE.Color(0x48e8d8))
  /** The biome's accent before the landmark's answer brightens it (landmarkResonance.ts). */
  private readonly accent = new THREE.Color(0x48e8d8)
  private readonly lastCamera = { x: 0, y: 0, z: 0, set: false }
  // Where the motes play (#225): 0 a column rising over the courtyard, 1 inside a ring's
  // opening, given by its centre, the two unit vectors of its plane, its normal and its radius,
  // all in the landmark's group. Uniforms, so a change of design builds no shader.
  private readonly ringMode = uniform(0)
  private readonly ringCentre = uniform(new THREE.Vector3())
  private readonly ringU = uniform(new THREE.Vector3(1, 0, 0))
  private readonly ringV = uniform(new THREE.Vector3(0, 1, 0))
  private readonly ringN = uniform(new THREE.Vector3(0, 0, 1))
  private readonly ringRadius = uniform(10)
  private readonly fxMaterial: THREE.SpriteNodeMaterial
  private solidMesh: THREE.Mesh | null = null
  private pavingMesh: THREE.Mesh | null = null
  private fxMesh: THREE.Mesh | null = null
  private warmSolidMesh: THREE.Mesh | null = null
  private warmPavingMesh: THREE.Mesh | null = null
  private warmFxMesh: THREE.Mesh | null = null
  private warmArchMesh: THREE.Mesh | null = null
  private readonly warmCamPos = new THREE.Vector3()
  private readonly warmCamDir = new THREE.Vector3()
  private pendingMain = false
  private warmRevision = 0
  private disposed = false
  private placement: MonumentPlacement | null = null
  private mainColliderSpecs: MonumentCollider[] = []
  private mainYaw = 0
  private colliders: PlacedCollider[] = []
  private archEntries: ArchEntry[] = []
  private unbuiltArchCount = 0
  private hasSynced = false
  private archEnabled: boolean = Boolean(worldArchitecture.value)
  private colTileX = NaN
  private colTileZ = NaN
  private syncX = Infinity
  private syncZ = Infinity
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private drawDistance = 1600
  private builtVariant = -1
  private height = 24

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly streamColliders = false,
    /** Defer heavy main monument mesh/paving/mote CPU build into `warmCpuDuringBatch()` (#151). Default `false` (synchronous). */
    private readonly deferMain = false,
  ) {
    this.group.name = 'monument'
    this.mainGroup.name = 'monument-primary'
    this.archGroup.name = 'monument-architectures'
    this.mainGroup.userData.rigidCurveRoot = true
    this.pavingGroup.name = 'monument-paving'
    this.group.add(this.mainGroup)
    this.group.add(this.pavingGroup)
    this.group.add(this.archGroup)
    readVariantQuery()

    this.archSolidState = {
      mode: 0,
      finish: this.finish,
      archLampScaled: this.archLampScaled,
      archTuning: this.archTuning,
      clock: this.clock,
      emissiveGain: this.emissiveGain,
      fxColor: this.fxColor,
    }
    const dry = this.sampler.data.settings.dry > 0
    const seaIsWater = Number(worldSeaKind.value) === 1
    const sharedSolid = sharedArchitecturalSolidMaterial(this.scene, !dry && seaIsWater)
    syncSharedArchitecturalSolid(this.scene, dry, seaIsWater)
    this.solidMaterial = sharedSolid.material
    this.releaseSolidMaterial = sharedSolid.release

    const mSeed = attribute('moteSeed', 'vec3')
    const sanctuaryOptics = this.sanctuaryOptics
    const h = attribute('moteHeight', 'float')
    const ends = attribute('boltEnds', 'vec4')
    const boltDelta = sanctuaryOptics ? Fn(() => {
      const delta = vec2(0, 1).toVar()
      If(this.bolt.greaterThan(0), () => {
        delta.assign(modelViewMatrix.mul(vec4(ends.z.sub(ends.x), BOLT_STEP, ends.w.sub(ends.y), 0)).xy)
      })
      return delta
    })().toVar() : vec2(0, 1)
    const radiusAttr = attribute('moteRadius', 'float')
    const age = fract(this.clock.mul(1 / 5.5).add(mSeed.x)).toVar()
    const fxMat = new THREE.SpriteNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
    // Uniform-branch sanctuary pillar/bolt BEFORE column/ring mote trig so active bolts/pillars skip all 5 trig calls.
    const motePos = Fn(() => {
      const out = vec3(0).toVar()
      const evalAmbientMote = () => {
        If(this.effect.greaterThan(0.001), () => {
          If(this.ringMode.greaterThan(0.5), () => {
            const way = mSeed.x.sub(0.5).sign()
            const turn = mSeed.y.mul(Math.PI * 2).add(this.clock.mul(mSeed.x.mul(0.22).add(0.16)).mul(way)).add(sin(this.clock.mul(0.41).add(mSeed.z.mul(17))).mul(0.5)).toVar()
            const reach = this.ringRadius.mul(mSeed.z.sqrt().mul(0.66).add(0.16)).mul(sin(this.clock.mul(0.6).add(mSeed.x.mul(23))).mul(0.08).add(1)).toVar()
            out.assign(
              this.ringCentre.add(this.ringU.mul(turn.cos().mul(reach))).add(this.ringV.mul(turn.sin().mul(reach)))
                .add(this.ringN.mul(sin(this.clock.mul(0.5).add(mSeed.y.mul(31))).mul(0.55))),
            )
          }).Else(() => {
            const angle = mSeed.y.mul(Math.PI * 2).add(age.mul(2.1)).toVar()
            const rad = radiusAttr.mul(mSeed.z.mul(0.55).add(0.15)).toVar()
            const rise = float(0.8).add(age.mul(14.5))
            out.assign(vec3(angle.cos().mul(rad), rise, angle.sin().mul(rad)))
          })
        })
      }
      if (sanctuaryOptics) {
        If(this.pillar.add(this.bolt).greaterThan(0), () => {
          out.assign(vec3(0, h.mul(100).add(1), 0))
          If(this.bolt.greaterThan(0), () => {
            out.x.assign(ends.x.add(ends.z).mul(0.5))
            out.z.assign(ends.y.add(ends.w).mul(0.5))
          })
        }).Else(evalAmbientMote)
      } else {
        evalAmbientMote()
      }
      return out
    })().toVar()
    fxMat.positionNode = motePos
    // Rise [0, 0.18] and fall [0.55, 1.0] never overlap: evaluate only the active Hermite.
    const fade = Fn(() => {
      const f = float(1).toVar()
      If(age.lessThan(0.18), () => { f.assign(hermite(age, 0, 1 / 0.18)) })
        .ElseIf(age.greaterThan(0.55), () => { f.assign(invHermite(age, 0.55, 1 / 0.45)) })
      return f
    })()
    // The foot of a ring is buried: its light fades out before the ground.
    const clear = Fn(() => {
      const c = float(1).toVar()
      If(this.ringMode.greaterThan(0.001), () => {
        const rc = float(0).toVar()
        If(motePos.y.greaterThan(0.3), () => {
          If(motePos.y.lessThan(2.4), () => { rc.assign(hermite(motePos.y, 0.3, 1 / 2.1).mul(0.5)) })
            .Else(() => { rc.assign(0.5) })
        })
        c.assign(mix(float(1), rc, this.ringMode))
      })
      return c
    })()
    const moteAlphaV = fade.mul(0.42).mul(clear).toVar()
    const moteAlpha = moteAlphaV.toVarying('vMoteAlpha')
    // Broad and faint in a ring, so the motes run together into one soft light; collapse to zero area when effect or ambient alpha is zero.
    const effectOn = this.effect.greaterThan(0.001).select(float(1), float(0)).toVar()
    const ambientOn = moteAlphaV.greaterThan(0.001).select(effectOn, float(0)).toVar()
    const sz = float(0.55).add(mSeed.z.mul(0.65)).mul(mix(float(1), float(2.6), this.ringMode)).toVar()
    fxMat.scaleNode = vec2(sz.mul(ambientOn), sz.mul(ambientOn))
    if (sanctuaryOptics) {
      // Each billboard spans consecutive knots, projected onto the camera plane. Its ends
      // overlap slightly so the channel stays joined through sharp bends at any view angle.
      fxMat.scaleNode = Fn(() => {
        const active = this.pillar.greaterThan(0).select(effectOn, ambientOn)
        const size = vec2(sz.add(this.pillar.mul(6)), sz.add(this.pillar.mul(11))).mul(active).toVar()
        If(this.bolt.greaterThan(0), () => { size.assign(vec2(1.2, boltDelta.length().add(0.45)).mul(effectOn)) })
        return size
      })()
      fxMat.rotationNode = Fn(() => {
        const angle = float(0).toVar()
        If(this.bolt.greaterThan(0), () => { angle.assign(atan(boltDelta.x.negate(), boltDelta.y)) })
        return angle
      })()
    }
    const evalDisc = () => {
      const moteUv = uv().sub(0.5).toVar()
      const out = float(0).toVar()
      const rSq = moteUv.dot(moteUv).toVar()
      If(rSq.lessThan(0.25), () => {
        If(rSq.lessThanEqual(0.0025), () => { out.assign(1) })
          .Else(() => {
            const d = invHermite(rSq.sqrt(), 0.05, 1 / 0.45).toVar()
            out.assign(d.mul(d))
          })
      })
      return out
    }
    fxMat.opacityNode = sanctuaryOptics ? Fn(() => {
      const opacity = float(0).toVar()
      If(this.bolt.greaterThan(0), () => {
        const cross = uv().x.sub(0.5).abs().mul(2).toVar()
        If(cross.lessThan(1.0), () => {
          const core = float(0).toVar()
          If(cross.lessThan(0.32), () => {
            If(cross.greaterThan(0.05), () => { core.assign(invHermite(cross, 0.05, 1 / 0.27)) })
              .Else(() => { core.assign(1) })
          })
          const halo = float(0.35).toVar()
          If(cross.greaterThan(0.05), () => { halo.assign(invHermite(cross, 0.05, 1 / 0.95).mul(0.35)) })
          opacity.assign(core.add(halo).mul(this.bolt))
        })
      }).Else(() => {
        const alphaW = moteAlpha.add(this.pillar.mul(0.65)).toVar()
        If(alphaW.greaterThan(0.001), () => {
          opacity.assign(evalDisc().mul(alphaW))
        })
      })
      return opacity.mul(this.effect)
    })() : Fn(() => {
      const opacity = float(0).toVar()
      If(moteAlpha.greaterThan(0.001), () => {
        opacity.assign(evalDisc().mul(moteAlpha).mul(this.effect))
      })
      return opacity
    })()
    // Uniform per draw: evaluate directly instead of spending a vec3 varying slot.
    fxMat.colorNode = mix(this.fxColor, vec3(1, 1, 1), float(0.25))
    fxMat.maskNode = glacialDetailMask()
    applyCurve(fxMat)
    this.fxMaterial = fxMat

    // The monument moves only to re-seat across the seam (mainGroup, update), and the
    // architecture only per piece: kept out of the per-render matrix walk (staticMatrix.ts).
    freezeMatrix(this.group); freezeMatrix(this.mainGroup); freezeMatrix(this.pavingGroup); freezeMatrix(this.archGroup)
    scene.add(this.group)
    this.rebuildInternal(this.deferMain)
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = metres
  }

  private buildShapeGeometry(shape: { position: Float32Array; normal: Float32Array; color: Float32Array; surf: Float32Array; index?: Uint32Array }, site: MonumentPlacement | ArchitecturePlacement): THREE.BufferGeometry {
    const palette = paletteFor(this.sampler.data.settings.look)
    const soil = new THREE.Color(palette.groundDark).lerp(new THREE.Color(palette.groundLight), 0.5)
    const n = new THREE.Vector3()
    const face = new THREE.Vector3()
    const groundNormal = { x: 0, y: 1, z: 0 }
    for (let i = 0; i < shape.position.length; i += 3) {
      const lx = shape.position[i], lz = shape.position[i + 2]
      const x = site.x + lx * site.dirZ + lz * site.dirX
      const z = site.z - lx * site.dirX + lz * site.dirZ
      const height = site.y + shape.position[i + 1] - this.sampler.heightAt(x, z)
      // Keep the engraved courtyard readable. Soil creeps across its outer paving.
      const edge = typeof site.kind === "number" && shape.normal[i + 1] > 0.8
        ? THREE.MathUtils.smoothstep(Math.sqrt(lx * lx + lz * lz), site.radius * 0.52, site.radius * 0.9) : 1
      const contact = edge * (1 - THREE.MathUtils.smoothstep(height, 0, 1.2))
      if (contact === 0) continue
      shape.color[i] = THREE.MathUtils.lerp(shape.color[i], soil.r, contact)
      shape.color[i + 1] = THREE.MathUtils.lerp(shape.color[i + 1], soil.g, contact)
      shape.color[i + 2] = THREE.MathUtils.lerp(shape.color[i + 2], soil.b, contact)
      shape.surf[i + 1] *= 1 - contact
      this.sampler.normalAt(x, z, groundNormal)
      n.set(groundNormal.x * site.dirZ - groundNormal.z * site.dirX, groundNormal.y,
        groundNormal.x * site.dirX + groundNormal.z * site.dirZ)
      n.multiplyScalar(contact).addScaledVector(face.fromArray(shape.normal, i), 1 - contact).normalize().toArray(shape.normal, i)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(shape.position, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(shape.color, 3))
    if (typeof site.kind === 'string') {
      for (let i = 2; i < shape.surf.length; i += 3) shape.surf[i] = -1 - shape.surf[i]
    }
    geometry.setAttribute('surf', new THREE.BufferAttribute(shape.surf, 3))
    if (shape.index && shape.index.length > 0) geometry.setIndex(new THREE.BufferAttribute(shape.index, 1))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return geometry
  }

  private buildCollider(
    spec: MonumentCollider,
    origin: { x: number; y: number; z: number; scale: number },
    yaw: number,
    enabled: boolean,
  ): PlacedCollider {
    const { desc, ox, oy, oz } = monumentColliderDesc(spec, origin, yaw)
    const collider = this.world.createCollider(desc)
    collider.setEnabled(enabled)
    return { collider, ox, oy, oz }
  }

  /** A paving mesh for a site, turned with it; placed and shown by `place`. */
  private buildPaving(paving: ShapeMesh, site: MonumentPlacement | ArchitecturePlacement, yaw: number, name: string): THREE.Mesh {
    const mesh = new THREE.Mesh(this.buildShapeGeometry(paving, site), this.solidMaterial)
    mesh.userData.archSolid = this.archSolidState
    // A slab 16 cm thick casts nothing worth a shadow pass draw; it receives the stone's.
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.name = name
    mesh.rotation.y = yaw
    return mesh
  }

  /** Total secondary architecture sites tracked in the current world. */
  get archSiteCount(): number { return this.archEntries.length }
  /** Number of secondary architecture sites whose geometry is currently built. */
  get builtArchCount(): number { return this.archEntries.length - this.unbuiltArchCount }
  /** True once the primary monument geometry has been built (or when the world has no monument). */
  get mainBuilt(): boolean { return !this.pendingMain }

  private clearWarmMeshes(): void {
    if (this.warmSolidMesh) {
      this.mainGroup.remove(this.warmSolidMesh)
      this.warmSolidMesh.geometry.dispose()
      retire(this.warmSolidMesh)
      this.warmSolidMesh = null
    }
    if (this.warmPavingMesh) {
      this.pavingGroup.remove(this.warmPavingMesh)
      this.warmPavingMesh.geometry.dispose()
      retire(this.warmPavingMesh)
      this.warmPavingMesh = null
    }
    if (this.warmFxMesh) {
      unregisterAcrossWater(this.warmFxMesh)
      this.mainGroup.remove(this.warmFxMesh)
      this.warmFxMesh.geometry.dispose()
      retire(this.warmFxMesh)
      this.warmFxMesh = null
    }
  }

  /**
   * 1-triangle placeholder using exact `buildShapeGeometry` vertex attributes (`position`, `normal`,
   * `color`, `surf`) and `Uint32` index buffer so covered precompile compiles `solidMaterial`
   * while the main monument builds inside `warmCpuDuringBatch()` (#151).
   */
  private buildWarmShapeGeometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]), 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]), 3))
    geometry.setAttribute('surf', new THREE.BufferAttribute(new Float32Array(9), 3))
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array([0, 1, 2]), 1))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    return geometry
  }

  private ensureWarmSolidMesh(): THREE.Mesh {
    if (this.warmSolidMesh) return this.warmSolidMesh
    const mesh = new THREE.Mesh(this.buildWarmShapeGeometry(), this.solidMaterial)
    mesh.userData.archSolid = this.archSolidState
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.name = 'monument-structure-warm'
    freezeMatrix(mesh)
    this.mainGroup.add(mesh)
    markStaticCurveTree(mesh)
    this.warmSolidMesh = mesh
    return mesh
  }

  private ensureWarmPavingMesh(): THREE.Mesh {
    if (this.warmPavingMesh) return this.warmPavingMesh
    const mesh = new THREE.Mesh(this.buildWarmShapeGeometry(), this.solidMaterial)
    mesh.userData.archSolid = this.archSolidState
    mesh.castShadow = false
    mesh.receiveShadow = true
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.name = 'monument-paving-warm'
    freezeMatrix(mesh)
    this.pavingGroup.add(mesh)
    markStaticCurveTree(mesh)
    this.warmPavingMesh = mesh
    return mesh
  }

  /**
   * 1-triangle `architectural-solid` warm placeholder kept in `archGroup` with `frustumCulled = false`
   * and positioned 4 m in front of the camera during covered precompilation (#408). Ensures every
   * CSM shadow cascade compiles the shadow-casting `architectural-solid` variant at boot even on
   * worlds like Moon where the central monument sits beyond shadow/horizon range from spawn.
   */
  private ensureWarmArchMesh(): THREE.Mesh {
    if (!this.warmArchMesh) {
      const mesh = new THREE.Mesh(this.buildWarmShapeGeometry(), this.solidMaterial)
      mesh.userData.archSolid = this.archSolidState
      mesh.userData.rigidCurveRoot = true
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      mesh.visible = false
      mesh.name = 'monument-architecture-warm'
      freezeMatrix(mesh)
      this.archGroup.add(mesh)
      markStaticCurveTree(mesh)
      this.warmArchMesh = mesh
    }
    if (this.camera) {
      this.camera.getWorldDirection(this.warmCamDir)
      this.warmCamPos.copy(this.camera.position).addScaledVector(this.warmCamDir, 4)
      this.warmArchMesh.position.copy(this.warmCamPos)
      this.warmArchMesh.updateMatrix()
      this.warmArchMesh.updateMatrixWorld(true)
    }
    return this.warmArchMesh
  }

  private ensureWarmFxMesh(): THREE.Mesh {
    if (this.warmFxMesh) return this.warmFxMesh
    const plane = new THREE.PlaneGeometry(1, 1)
    const fxGeom = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    fxGeom.instanceCount = 1
    if (this.sanctuaryOptics) {
      fxGeom.setAttribute('boltEnds', new THREE.InstancedBufferAttribute(new Float32Array(4), 4))
      fxGeom.setAttribute('moteHeight', new THREE.InstancedBufferAttribute(new Float32Array([0.5]), 1))
    }
    fxGeom.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(new Float32Array([0.5, 0.5, 0.5]), 3))
    fxGeom.setAttribute('moteRadius', new THREE.InstancedBufferAttribute(new Float32Array([4]), 1))
    const mesh = new THREE.Mesh(fxGeom, this.fxMaterial)
    mesh.frustumCulled = false
    mesh.renderOrder = 2
    mesh.visible = false
    mesh.name = 'monument-resonance-warm'
    registerAcrossWater(mesh, 'above')
    freezeMatrix(mesh)
    this.mainGroup.add(mesh)
    markStaticCurveTree(mesh)
    this.warmFxMesh = mesh
    return mesh
  }

  private clear(): void {
    this.warmRevision++
    this.pendingMain = false
    this.clearWarmMeshes()
    if (this.warmArchMesh) {
      this.archGroup.remove(this.warmArchMesh)
      this.warmArchMesh.geometry.dispose()
      retire(this.warmArchMesh)
      this.warmArchMesh = null
    }
    if (this.solidMesh) {
      this.mainGroup.remove(this.solidMesh)
      this.solidMesh.geometry.dispose()
      retire(this.solidMesh)
      this.solidMesh = null
    }
    if (this.pavingMesh) {
      this.pavingGroup.remove(this.pavingMesh)
      this.pavingMesh.geometry.dispose()
      retire(this.pavingMesh)
      this.pavingMesh = null
    }
    if (this.fxMesh) {
      unregisterAcrossWater(this.fxMesh)
      this.mainGroup.remove(this.fxMesh)
      this.fxMesh.geometry.dispose()
      retire(this.fxMesh)
      this.fxMesh = null
    }
    for (const c of this.colliders) {
      if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    }
    this.colliders = []
    this.mainColliderSpecs = []
    this.mainYaw = 0
    for (const entry of this.archEntries) {
      if (entry.mesh) {
        this.archGroup.remove(entry.mesh)
        entry.mesh.geometry.dispose()
        retire(entry.mesh)
      }
      if (entry.paving) {
        this.archGroup.remove(entry.paving)
        entry.paving.geometry.dispose()
        retire(entry.paving)
      }
      for (const c of entry.colliders) {
        if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
      }
    }
    this.archEntries = []
    this.unbuiltArchCount = 0
    this.hasSynced = false
    this.colTileX = NaN
    this.colTileZ = NaN
    this.syncX = Infinity
    this.syncZ = Infinity
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.placement = null
    landmarkResonance.active = false
    clearSanctuary()
    landmarkResonance.swell = 0
    this.lastPlaceX = NaN
  }

  private createDeferredArchEntry(a: ArchitecturePlacement): ArchEntry {
    const yaw = Math.atan2(a.dirX, a.dirZ)
    const shD = 1040 + a.radius + 16
    this.unbuiltArchCount++
    return {
      placement: a,
      mesh: null,
      paving: null,
      height: 24 * a.scale,
      specs: [],
      yaw,
      colliders: [],
      colTileX: NaN,
      colTileZ: NaN,
      topAngle: 0,
      topAngleInvR: -1,
      horizBase: 0,
      shDSq: shD * shD,
    }
  }

  private ensureArchBuilt(entry: ArchEntry, wx: number, wz: number, markCurve = true): void {
    if (entry.mesh !== null) return
    const a = entry.placement
    const yaw = entry.yaw
    const sinY = Math.sin(yaw)
    const cosY = Math.cos(yaw)
    const shape = buildArchitectureShape(a, (lx, lz) => {
      const x = lx * a.scale, z = lz * a.scale
      return (this.sampler.heightAt(a.x + x * cosY + z * sinY, a.z - x * sinY + z * cosY) - a.y) / a.scale
    })
    const mesh = new THREE.Mesh(this.buildShapeGeometry(shape, a), this.solidMaterial)
    mesh.userData.archSolid = this.archSolidState
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = `monument-architecture-${a.kind}`
    mesh.rotation.y = yaw
    mesh.position.set(wx, a.y, wz)
    freezeMatrix(mesh)
    this.archGroup.add(mesh)
    // The long launch deck must bend along the driving surface. A single rigid pivot
    // projects the lip above a tyre that is supported at the same flat-world position.
    if (a.kind !== 'launch-ramp') mesh.userData.rigidCurveRoot = true
    let paving: THREE.Mesh | null = null
    if (shape.paving) {
      paving = this.buildPaving(shape.paving, a, yaw, `monument-architecture-${a.kind}-paving`)
      paving.position.set(wx, a.y, wz)
      freezeMatrix(paving)
      this.archGroup.add(paving)
    }
    entry.mesh = mesh
    entry.paving = paving
    entry.height = shape.height
    entry.topAngleInvR = -1
    entry.specs = [...shape.colliders, ...shape.fitted]
    if (!this.streamColliders) {
      for (const spec of entry.specs) {
        entry.colliders.push(this.buildCollider(spec, a, yaw, this.archEnabled))
      }
      entry.colTileX = a.x
      entry.colTileZ = a.z
    }
    this.unbuiltArchCount--
    if (markCurve) {
      markStaticCurveTree(this.group)
      this.lastPlaceX = NaN
    }
  }

  /** The design to stand here now: the one asked for, or this world's (-1), or its answer to the arch. */
  private wantedVariant(): number {
    return monumentVariantBeside(worldArch.value, worldMonumentVariant.value, this.placement?.kind ?? -1)
  }

  private mainShapeSteps(m: MonumentPlacement): Generator<SliceStep, MonumentShape> {
    const yaw = Math.atan2(m.dirX, m.dirZ), sinY = Math.sin(yaw), cosY = Math.cos(yaw)
    return buildMonumentShapeSteps(m, this.builtVariant, (lx, lz) => {
      const x = lx * m.scale, z = lz * m.scale
      return (this.sampler.heightAt(m.x + x * cosY + z * sinY, m.z - x * sinY + z * cosY) - m.y) / m.scale
    })
  }

  private buildMainMonument(m: MonumentPlacement, shape = drain(this.mainShapeSteps(m))): void {
    const yaw = Math.atan2(m.dirX, m.dirZ)
    const sinY = Math.sin(yaw)
    const cosY = Math.cos(yaw)
    this.height = shape.height
    this.mainTopAngleInvR = -1
    // The fx mesh is not turned with the structure, so the opening is turned here.
    const ap = shape.aperture
    this.ringMode.value = ap ? 1 : 0
    if (ap) {
      const turned = (v: readonly [number, number, number], out: THREE.Vector3): THREE.Vector3 =>
        out.set(v[0] * cosY + v[2] * sinY, v[1], -v[0] * sinY + v[2] * cosY)
      turned(ap.c, this.ringCentre.value)
      turned(ap.u, this.ringU.value)
      turned(ap.v, this.ringV.value)
      this.ringN.value.crossVectors(this.ringU.value, this.ringV.value)
      // Inside the opening with room to spare for the widest mote.
      this.ringRadius.value = Math.max(1, ap.r - 1.6)
    }
    const mesh = new THREE.Mesh(this.buildShapeGeometry(shape, m), this.solidMaterial)
    mesh.userData.archSolid = this.archSolidState
    mesh.castShadow = true
    mesh.receiveShadow = true
    mesh.name = 'monument-structure'
    mesh.rotation.y = yaw
    freezeMatrix(mesh)
    this.mainGroup.add(mesh)
    this.solidMesh = mesh
    if (shape.paving) {
      const paving = this.buildPaving(shape.paving, m, yaw, 'monument-paving')
      freezeMatrix(paving)
      this.pavingGroup.add(paving)
      this.pavingMesh = paving
    }

    // Subtle resonance motes (28 sprites, 1 draw): rising over a courtyard, or dancing inside a ring.
    const count = MOTE_COUNT
    const seeds = new Float32Array(count * 3)
    const radii = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      seeds[i * 3] = hash(m.seed + i * 3)
      seeds[i * 3 + 1] = hash(m.seed + i * 3 + 1)
      seeds[i * 3 + 2] = hash(m.seed + i * 3 + 2)
      radii[i] = Math.max(2.5, m.radius * 0.58)
    }
    const plane = new THREE.PlaneGeometry(1, 1)
    const fxGeom = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
    plane.dispose()
    fxGeom.instanceCount = count
    if (this.sanctuaryOptics) {
      const ends = new Float32Array(count * 4)
      let x = 0, z = 0
      for (let i = 0; i < count; i++) {
        const nextX = Math.sin(i * 0.7) * 3 + (hash(m.seed + i * 2) - 0.5) * 5
        const nextZ = Math.sin(i * 0.53) * 2 + (hash(m.seed + i * 2 + 1) - 0.5) * 3
        ends.set([x, z, nextX, nextZ], i * 4)
        x = nextX; z = nextZ
      }
      fxGeom.setAttribute('boltEnds', new THREE.InstancedBufferAttribute(ends, 4))
      fxGeom.setAttribute('moteHeight', new THREE.InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => (i + 0.5) / count), 1))
    }
    fxGeom.setAttribute('moteSeed', new THREE.InstancedBufferAttribute(seeds, 3))
    fxGeom.setAttribute('moteRadius', new THREE.InstancedBufferAttribute(radii, 1))
    const fxMesh = new THREE.Mesh(fxGeom, this.fxMaterial)
    fxMesh.frustumCulled = false
    fxMesh.renderOrder = 2
    fxMesh.name = 'monument-resonance'
    registerAcrossWater(fxMesh, 'above')
    freezeMatrix(fxMesh)
    this.mainGroup.add(fxMesh)
    this.fxMesh = fxMesh

    const mainSpecs = [...shape.colliders, ...shape.fitted]
    this.mainColliderSpecs = mainSpecs
    this.mainYaw = yaw
    if (!this.streamColliders) {
      for (const spec of mainSpecs) {
        this.colliders.push(this.buildCollider(spec, m, yaw, true))
      }
      this.colTileX = m.x
      this.colTileZ = m.z
    }
  }

  /** Synchronously materialize the deferred main monument if not yet built (#151). */
  ensureMainBuilt(markCurve = true, shape?: MonumentShape): void {
    if (!this.pendingMain || this.disposed || !this.placement) return
    this.pendingMain = false
    this.clearWarmMeshes()
    this.buildMainMonument(this.placement, shape)
    if (markCurve) {
      markStaticCurveTree(this.group)
      this.lastPlaceX = NaN
      this.place()
    }
    if (this.hasSynced && Number.isFinite(this.syncX) && Number.isFinite(this.syncZ)) {
      const px = this.syncX, pz = this.syncZ
      this.syncX = this.syncZ = Infinity
      this.syncColliders(px, pz)
    }
  }

  /** The deferred main monument, a piece at a time, before an entry needs it (ProceduralTerrain.aheadSteps). */
  *aheadSteps(): Generator<SliceStep, void> {
    const rev = this.warmRevision
    if (!this.pendingMain || !this.placement) return
    const shape = yield* this.mainShapeSteps(this.placement)
    if (rev === this.warmRevision) this.ensureMainBuilt(true, shape)
  }

  /** Build the deferred main monument geometry while entry pipelines compile (#151). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (!this.pendingMain || this.disposed) return
    const rev = this.warmRevision
    await yieldFrame('Building landmark')
    if (rev !== this.warmRevision || this.disposed || !this.pendingMain) return
    this.ensureMainBuilt(true)
  }

  /** `changed`: the ground that moved since the last one, in the same world. A landmark none of it lies under stays as it is (#542). */
  rebuild(changed?: GroundTiles | null): void {
    if (changed && this.stands(changed)) return
    this.rebuildInternal(false)
  }

  private stands(changed: GroundTiles): boolean {
    const { monument = null, architectures = [] } = this.sampler.data
    if (!sameValue(this.placement, monument) || !sameValue(this.archEntries.map(e => e.placement), architectures)) return false
    if (this.wantedVariant() !== this.builtVariant || Boolean(worldArchitecture.value) !== this.archEnabled) return false
    // The ground is read under every corner and a step beside it. What is not built yet reads the new ground when it is.
    const moved = (at: { x: number; z: number }, ...parts: (THREE.Mesh | null)[]): boolean => parts.some(part => {
      if (!part) return false
      const { center, radius } = part.geometry.boundingSphere!
      return changed.touches(at.x, at.z, Math.hypot(center.x, center.z) + radius + 4)
    })
    return !(monument && moved(monument, this.solidMesh, this.pavingMesh)) && !this.archEntries.some(e => moved(e.placement, e.mesh, e.paving))
  }

  private rebuildInternal(deferMain: boolean): void {
    this.clear()
    syncSharedArchitecturalSolid(this.scene, this.sampler.data.settings.dry > 0, Number(worldSeaKind.value) === 1)
    const m = this.sampler.data.monument ?? null
    const archs = this.sampler.data.architectures ?? []
    this.placement = m
    this.builtVariant = this.wantedVariant()
    this.archEnabled = Boolean(worldArchitecture.value)
    this.archGroup.visible = this.archEnabled
    if (!m && !archs.length) {
      this.group.visible = false
      return
    }
    this.group.visible = true

    const finish = architectureFinish(this.sampler.data.settings.look)
    this.finish.value.set(finish.polish, 1 / Math.max(finish.courseHeight, 0.01), finish.rake, finish.patina)
    this.archLamp.value.setHex(finish.lamp)
    const accentKind = m ? m.kind : (archs[0]?.look ?? 0)
    this.accent.setHex(MONUMENT_ACCENT_HEX[accentKind] ?? 0x48e8d8)
    this.fxColor.value.copy(this.accent)

    if (m) {
      this.mainGroup.visible = true
      this.mainYaw = Math.atan2(m.dirX, m.dirZ)
      this.mainTopAngleInvR = -1
      // The landmark's voice and answer (landmarkResonance.ts): populate synchronously even when
      // main geometry is deferred so audio and layout queries see the landmark immediately (#151).
      const r = landmarkResonance
      r.active = true; r.kind = m.kind; r.seed = m.seed; r.radius = m.radius
      r.x = m.x; r.y = m.y + 4 * m.scale; r.z = m.z
      if (deferMain) {
        this.height = 24 * m.scale
        this.pendingMain = true
      } else {
        this.buildMainMonument(m)
      }
    } else {
      this.mainGroup.visible = false
    }

    // Secondary procedural monolith architecture (angular launch ramps, spines, overlooks, arcades).
    // When collider streaming is on, keep secondary sites within ~500 m of spawn eager (and at
    // least the single nearest arch if there is no main monument, so precompileMeshes() still
    // warms solidMaterial) and defer distant architectures until approach (#151).
    if (archs.length > 0) {
      const spawn = this.sampler.data.layout.spawns?.[0]
      const refX = spawn ? spawn.x : 0
      const refZ = spawn ? spawn.z : 0
      const size = this.sampler.data.size, halfSize = size * 0.5, invSize = 1 / size
      const eagerSq = MONUMENT_ARCH_EAGER_R * MONUMENT_ARCH_EAGER_R
      let nearestIdx = 0
      let bestDistSq = Infinity
      const distSqs = this.streamColliders ? new Float64Array(archs.length) : null
      if (distSqs) {
        for (let i = 0; i < archs.length; i++) {
          const a = archs[i]
          const dx = a.x - refX, dz = a.z - refZ
          const wx = dx > halfSize || dx < -halfSize ? dx - size * Math.round(dx * invSize) : dx
          const wz = dz > halfSize || dz < -halfSize ? dz - size * Math.round(dz * invSize) : dz
          const d2 = wx * wx + wz * wz
          distSqs[i] = d2
          if (d2 < bestDistSq) { bestDistSq = d2; nearestIdx = i }
        }
      }
      for (let i = 0; i < archs.length; i++) {
        const a = archs[i]
        const entry = this.createDeferredArchEntry(a)
        this.archEntries.push(entry)
        const buildNow = !this.streamColliders || distSqs![i] <= eagerSq || (!m && i === nearestIdx)
        if (buildNow) this.ensureArchBuilt(entry, a.x, a.z, false)
      }
    }

    markStaticCurveTree(this.group)
    this.place()
  }

  private syncArchEnabled(): boolean {
    const enabled = Boolean(worldArchitecture.value)
    if (enabled === this.archEnabled) return enabled
    this.archEnabled = enabled
    this.archGroup.visible = enabled
    if (this.streamColliders) {
      if (!enabled) {
        for (const entry of this.archEntries) {
          for (const c of entry.colliders) {
            if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
          }
          entry.colliders.length = 0
          entry.colTileX = NaN
          entry.colTileZ = NaN
        }
      } else {
        this.syncX = Infinity
        this.syncZ = Infinity
      }
      return enabled
    }
    for (const entry of this.archEntries) {
      for (const c of entry.colliders) {
        if (c.collider.isValid()) c.collider.setEnabled(enabled)
      }
    }
    return enabled
  }

  private readonly colPos = { x: 0, y: 0, z: 0 }
  private readonly streamTileOut = { x: NaN, z: NaN }

  private syncStreamSite(
    site: { x: number; y: number; z: number; scale: number; radius: number },
    specs: readonly MonumentCollider[],
    yaw: number,
    active: PlacedCollider[],
    curTileX: number,
    curTileZ: number,
    enabled: boolean,
    px: number,
    pz: number,
    size: number,
    halfSize: number,
    invSize: number,
    activeMovers: number,
  ): { x: number; z: number } {
    const out = this.streamTileOut
    if (!enabled || !specs.length) {
      if (active.length > 0) {
        for (let i = 0; i < active.length; i++) {
          const col = active[i].collider
          if (col.isValid()) this.world.removeCollider(col, true)
        }
        active.length = 0
      }
      out.x = NaN
      out.z = NaN
      return out
    }
    const dsx = site.x - px
    const dsz = site.z - pz
    const wx = dsx > halfSize || dsx < -halfSize ? site.x - size * Math.round(dsx * invSize) : site.x
    const wz = dsz > halfSize || dsz < -halfSize ? site.z - size * Math.round(dsz * invSize) : site.z
    const pdx = wx - px
    const pdz = wz - pz
    const pd2 = pdx * pdx + pdz * pdz
    const coords = this.moverCoords
    let tx = wx
    let tz = wz
    let keep = false

    if (active.length > 0) {
      const pruneR = MONUMENT_PRUNE_R + site.radius
      if (pd2 <= pruneR * pruneR) {
        keep = true
      } else if (activeMovers > 0) {
        const mPruneR = MONUMENT_MOVER_PRUNE_R + site.radius
        const mPruneSq = mPruneR * mPruneR
        for (let j = 0; j < activeMovers; j++) {
          const mx = coords[j * 2]
          const mz = coords[j * 2 + 1]
          const dmx = site.x - mx
          const dmz = site.z - mz
          const mwx = dmx > halfSize || dmx < -halfSize ? site.x - size * Math.round(dmx * invSize) : site.x
          const mwz = dmz > halfSize || dmz < -halfSize ? site.z - size * Math.round(dmz * invSize) : site.z
          const mdx = mwx - mx
          const mdz = mwz - mz
          if (mdx * mdx + mdz * mdz <= mPruneSq) {
            tx = mwx
            tz = mwz
            keep = true
            break
          }
        }
      }
      if (!keep) {
        for (let i = 0; i < active.length; i++) {
          const col = active[i].collider
          if (col.isValid()) this.world.removeCollider(col, true)
        }
        active.length = 0
        out.x = NaN
        out.z = NaN
        return out
      }
      if (tx !== curTileX || tz !== curTileZ) {
        const pos = this.colPos
        for (let i = 0; i < active.length; i++) {
          const c = active[i]
          if (c.collider.isValid()) {
            pos.x = tx + c.ox
            pos.y = site.y + c.oy
            pos.z = tz + c.oz
            c.collider.setTranslation(pos)
          }
        }
      }
      out.x = tx
      out.z = tz
      return out
    }

    const actR = MONUMENT_ACTIVATE_R + site.radius
    if (pd2 <= actR * actR) {
      keep = true
    } else if (activeMovers > 0) {
      const mActR = MONUMENT_MOVER_ACTIVATE_R + site.radius
      const mActSq = mActR * mActR
      for (let j = 0; j < activeMovers; j++) {
        const mx = coords[j * 2]
        const mz = coords[j * 2 + 1]
        const dmx = site.x - mx
        const dmz = site.z - mz
        const mwx = dmx > halfSize || dmx < -halfSize ? site.x - size * Math.round(dmx * invSize) : site.x
        const mwz = dmz > halfSize || dmz < -halfSize ? site.z - size * Math.round(dmz * invSize) : site.z
        const mdx = mwx - mx
        const mdz = mwz - mz
        if (mdx * mdx + mdz * mdz <= mActSq) {
          tx = mwx
          tz = mwz
          keep = true
          break
        }
      }
    }
    if (keep) {
      const origin = { x: tx, y: site.y, z: tz, scale: site.scale }
      for (let i = 0; i < specs.length; i++) {
        active.push(this.buildCollider(specs[i], origin, yaw, true))
      }
      out.x = tx
      out.z = tz
      return out
    }
    out.x = NaN
    out.z = NaN
    return out
  }

  /** Shift and stream Rapier colliders around the player and movers (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return
    if (this.pendingMain) this.ensureMainBuilt(true)
    this.syncArchEnabled()
    this.hasSynced = true
    const moved = !(Math.abs(px - this.syncX) < MONUMENT_SYNC_STEP && Math.abs(pz - this.syncZ) < MONUMENT_SYNC_STEP)
    if (!this.streamColliders) {
      if (!moved) return
      this.syncX = px
      this.syncZ = pz
      const size = this.sampler.data.size
      const halfSize = size * 0.5
      const invSize = 1 / size
      const pos = this.colPos
      const m = this.placement
      if (m && this.colliders.length) {
        const dmx = m.x - px, dmz = m.z - pz
        const wx = dmx > halfSize || dmx < -halfSize ? m.x - size * Math.round(dmx * invSize) : m.x
        const wz = dmz > halfSize || dmz < -halfSize ? m.z - size * Math.round(dmz * invSize) : m.z
        if (wx !== this.colTileX || wz !== this.colTileZ) {
          this.colTileX = wx
          this.colTileZ = wz
          for (const c of this.colliders) {
            if (c.collider.isValid()) { pos.x = wx + c.ox; pos.y = m.y + c.oy; pos.z = wz + c.oz; c.collider.setTranslation(pos) }
          }
        }
      }
      for (const entry of this.archEntries) {
        const a = entry.placement
        const dax = a.x - px, daz = a.z - pz
        const wx = dax > halfSize || dax < -halfSize ? a.x - size * Math.round(dax * invSize) : a.x
        const wz = daz > halfSize || daz < -halfSize ? a.z - size * Math.round(daz * invSize) : a.z
        if (wx === entry.colTileX && wz === entry.colTileZ) continue
        entry.colTileX = wx
        entry.colTileZ = wz
        for (const c of entry.colliders) {
          if (c.collider.isValid()) { pos.x = wx + c.ox; pos.y = a.y + c.oy; pos.z = wz + c.oz; c.collider.setTranslation(pos) }
        }
      }
      return
    }

    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MONUMENT_MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const body = movers[i]
        if (!body.isValid()) continue
        const t = body.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const m = this.placement
    if (m) {
      const res = this.syncStreamSite(
        m, this.mainColliderSpecs, this.mainYaw, this.colliders,
        this.colTileX, this.colTileZ, true,
        px, pz, size, halfSize, invSize, activeMovers,
      )
      this.colTileX = res.x
      this.colTileZ = res.z
    }
    for (let i = 0; i < this.archEntries.length; i++) {
      const entry = this.archEntries[i]
      if (entry.mesh === null && this.archEnabled) {
        const a = entry.placement
        const dsx = a.x - px, dsz = a.z - pz
        const wx = dsx > halfSize || dsx < -halfSize ? a.x - size * Math.round(dsx * invSize) : a.x
        const wz = dsz > halfSize || dsz < -halfSize ? a.z - size * Math.round(dsz * invSize) : a.z
        const pdx = wx - px, pdz = wz - pz
        const actR = MONUMENT_ACTIVATE_R + a.radius
        if (pdx * pdx + pdz * pdz <= actR * actR) {
          this.ensureArchBuilt(entry, wx, wz)
        } else if (activeMovers > 0) {
          const mActR = MONUMENT_MOVER_ACTIVATE_R + a.radius
          const mActSq = mActR * mActR
          const coords = this.moverCoords
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2], mz = coords[j * 2 + 1]
            const dmx = a.x - mx, dmz = a.z - mz
            const mwx = dmx > halfSize || dmx < -halfSize ? a.x - size * Math.round(dmx * invSize) : a.x
            const mwz = dmz > halfSize || dmz < -halfSize ? a.z - size * Math.round(dmz * invSize) : a.z
            const mdx = mwx - mx, mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= mActSq) {
              this.ensureArchBuilt(entry, mwx, mwz)
              break
            }
          }
        }
      }
      if (entry.mesh === null) continue
      const res = this.syncStreamSite(
        entry.placement, entry.specs, entry.yaw, entry.colliders,
        entry.colTileX, entry.colTileZ, this.archEnabled,
        px, pz, size, halfSize, invSize, activeMovers,
      )
      entry.colTileX = res.x
      entry.colTileZ = res.z
    }
  }

  private mainTopAngle = 0
  private mainTopAngleInvR = -1
  private mainHorizBase = 0
  private lastPlaceX = NaN
  private lastPlaceZ = NaN
  private lastPlaceDrawDist = NaN
  private lastPlaceArch = false
  private lastPlaceInvR = NaN
  private lastPlaceHsX = NaN
  private lastPlaceHsZ = NaN
  private lastPlaceEyeM = NaN
  private lastPlaceSeaA = NaN

  private place(): void {
    const cam = this.camera?.position
    if (!cam) return
    const hs = horizonState()
    const hsInvR = hs.invR
    if (
      cam.x === this.lastPlaceX && cam.z === this.lastPlaceZ
      && this.drawDistance === this.lastPlaceDrawDist
      && this.archEnabled === this.lastPlaceArch
      && hsInvR === this.lastPlaceInvR
      && (hsInvR <= 0 || (hs.x === this.lastPlaceHsX && hs.z === this.lastPlaceHsZ && hs.eyeAngleMargin === this.lastPlaceEyeM && hs.seaHorizonAngle === this.lastPlaceSeaA))
    ) return
    this.lastPlaceX = cam.x; this.lastPlaceZ = cam.z
    this.lastPlaceDrawDist = this.drawDistance; this.lastPlaceArch = this.archEnabled
    this.lastPlaceInvR = hsInvR; this.lastPlaceHsX = hs.x; this.lastPlaceHsZ = hs.z
    this.lastPlaceEyeM = hs.eyeAngleMargin; this.lastPlaceSeaA = hs.seaHorizonAngle
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const camX = cam.x, camZ = cam.z
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const drawDist = this.drawDistance
    const m = this.placement
    if (m) {
      const dmx = m.x - camX, dmz = m.z - camZ
      const wx = dmx > halfSize || dmx < -halfSize ? m.x - size * Math.round(dmx * invSize) : m.x
      const wz = dmz > halfSize || dmz < -halfSize ? m.z - size * Math.round(dmz * invSize) : m.z
      if (this.mainGroup.position.x !== wx || this.mainGroup.position.z !== wz || this.mainGroup.position.y !== m.y) {
        this.mainGroup.position.set(wx, m.y, wz)
        this.mainGroup.updateMatrix()
        this.pavingGroup.position.copy(this.mainGroup.position)
        this.pavingGroup.updateMatrix()
      }
      const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
      const maxD = drawDist + m.radius
      let visible = distSq <= maxD * maxD
      if (visible && hsInvR > 0) {
        const top = m.y + this.height
        let maxDist: number
        if (top > 0) {
          if (this.mainTopAngleInvR !== hsInvR) {
            this.mainTopAngleInvR = hsInvR
            this.mainTopAngle = Math.acos(hsR / (hsR + top + 2))
            this.mainHorizBase = this.mainTopAngle * hsR + m.radius + 6
          }
          maxDist = eyeDist + this.mainHorizBase
        } else {
          maxDist = seaDist + m.radius + 6
        }
        const hdx = wx - hsX, hdz = wz - hsZ
        if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
      }
      this.mainGroup.visible = visible
      this.pavingGroup.visible = visible
      if (this.solidMesh) {
        const shD = 1040 + m.radius
        this.solidMesh.castShadow = distSq <= shD * shD
      }
    } else {
      this.mainGroup.visible = false
      this.pavingGroup.visible = false
    }
    if (this.archEnabled) {
      const entries = this.archEntries
      let builtThisFrame = false
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const a = entry.placement
        const dax = a.x - camX, daz = a.z - camZ
        const wx = dax > halfSize || dax < -halfSize ? a.x - size * Math.round(dax * invSize) : a.x
        const wz = daz > halfSize || daz < -halfSize ? a.z - size * Math.round(daz * invSize) : a.z
        const dx = wx - camX, dz = wz - camZ, distSq = dx * dx + dz * dz
        const maxD = drawDist + a.radius + 16
        let visible = distSq <= maxD * maxD
        if (visible && hsInvR > 0) {
          const top = a.y + entry.height + 6
          let maxDist: number
          if (top > 0) {
            if (entry.topAngleInvR !== hsInvR) {
              entry.topAngleInvR = hsInvR
              entry.topAngle = Math.acos(hsR / (hsR + top + 2))
              entry.horizBase = entry.topAngle * hsR + a.radius + 8
            }
            maxDist = eyeDist + entry.horizBase
          } else {
            maxDist = seaDist + a.radius + 8
          }
          const hdx = wx - hsX, hdz = wz - hsZ
          if (hdx * hdx + hdz * hdz > maxDist * maxDist) visible = false
        }
        if (entry.mesh === null) {
          if (visible && this.hasSynced) {
            const buildD = Math.min(drawDist, MONUMENT_ARCH_VISUAL_BUILD_R) + a.radius + 16
            if (distSq <= buildD * buildD) {
              if (!builtThisFrame) {
                this.ensureArchBuilt(entry, wx, wz)
                builtThisFrame = true
              } else {
                // Amortize deferred visual builds to at most 1 per frame; re-check next frame.
                this.lastPlaceX = NaN
                continue
              }
            } else {
              continue
            }
          } else {
            continue
          }
        }
        const mesh = entry.mesh!
        if (mesh.position.x !== wx || mesh.position.z !== wz || mesh.position.y !== a.y) {
          mesh.position.set(wx, a.y, wz)
          mesh.updateMatrix()
          if (entry.paving) { entry.paving.position.copy(mesh.position); entry.paving.updateMatrix() }
        }
        mesh.visible = visible
        if (entry.paving) entry.paving.visible = visible
        mesh.castShadow = distSq <= entry.shDSq
      }
    }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.solidMesh) yield this.solidMesh
    else if (this.pendingMain) yield this.ensureWarmSolidMesh()
    else {
      const built = this.archEntries.find(e => e.mesh !== null)?.mesh
      if (built) yield built
    }
    // Always yield a camera-proximal shadow-casting `architectural-solid` warm mesh so CSM
    // cascades compile it even when the monument/arches sit beyond shadow range from spawn (#408).
    if (this.placement || this.archEntries.length > 0) {
      yield this.ensureWarmArchMesh()
    }
    // Same material on its own object: prepared with the stone, never first built in view.
    const paving = this.pavingMesh ?? this.archEntries.find(e => e.paving)?.paving
    if (paving) yield paving
    else if (this.pendingMain) yield this.ensureWarmPavingMesh()
    if (this.fxMesh) yield this.fxMesh
    else if (this.pendingMain) yield this.ensureWarmFxMesh()
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt: number): void {
    // A new design is new geometry and colliders on the same material: no shader is built.
    if (this.wantedVariant() !== this.builtVariant) {
      const px = Number.isFinite(this.syncX) ? this.syncX : this.colTileX
      const pz = Number.isFinite(this.syncZ) ? this.syncZ : this.colTileZ
      this.rebuild()
      if (Number.isFinite(px) && Number.isFinite(pz)) this.syncColliders(px, pz)
    } else if (this.pendingMain) {
      this.ensureMainBuilt(true)
    }
    this.syncArchEnabled()
    const inlay = structureInlay.value
    this.archTuning.value.set(structureDetail.value, structurePolish.value, inlay)
    this.archLampScaled.value.copy(this.archLamp.value).multiplyScalar(inlay)
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.clock.value += safeDt
    const eff = Math.max(0, Math.min(2, worldMonumentEffect.value))
    this.effect.value = eff
    const breath = Math.sin(this.clock.value * 0.7) * 0.1 + 0.9
    this.emissiveGain.value = breath * (Math.min(1, eff) * 0.4 + 0.6) * 2.1
    if (this.fxMesh) this.fxMesh.visible = eff > 0.01
    this.place()
    this.answer(safeDt, eff)
  }

  /**
   * Step the landmark's answer from the camera (a chase camera rides with the vehicle, so its
   * speed is the vehicle's) and let the inlay light brighten with the same swell the voice
   * sings (src/audio/landmarkVoice.ts). Its slow breath is the shader's own, which the voice
   * follows. Nothing is allocated and no shader is built.
   */
  private answer(dt: number, eff: number): void {
    const r = landmarkResonance, cam = this.camera?.position
    r.effect = eff
    if (!cam || !this.placement) return
    r.x = this.mainGroup.position.x; r.z = this.mainGroup.position.z
    stepResonance(r, dt, cam.x, cam.y, cam.z, this.lastCamera)
    r.clock = this.clock.value
    const lift = r.swell * Math.max(0, Math.min(2, landmarkAnswer.value)) * Math.min(1, eff) * 0.9
    this.fxColor.value.copy(this.accent).multiplyScalar(1 + lift)
    const visit = sanctuaryVisit
    this.pillar.value = monumentPhenomena.value && visit.effect === 5 ? visit.strength : 0
    this.bolt.value = monumentPhenomena.value && visit.effect === 3 ? Math.max(0, 1 - visit.elapsed * 2) : 0
    if (this.bolt.value) this.fxColor.value.lerp(this.skyWhite, this.bolt.value)
    if (this.pillar.value) this.fxColor.value.setHSL((visit.elapsed * 0.1) % 1, 0.85, 0.62).multiplyScalar(2)
    if (monumentPhenomena.value && visit.charge) {
      this.fxColor.value.multiplyScalar(1 + visit.charge * (0.5 + 0.5 * Math.sin(visit.charge * 32)))
    }
  }

  dispose(): void {
    this.disposed = true
    this.clear()
    this.releaseSolidMaterial()
    this.fxMaterial.dispose()
    this.scene.remove(this.group)
  }
}
