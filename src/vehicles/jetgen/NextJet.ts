import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { Builder, COLLAR, GROUND_Y, PETAL, type Leg, type Mat } from './shapes'
import type { JetDesign } from './shipped'
import { setRole } from '../skins/showroom'
import { pickEnergyTint } from '../effects/energyTint'
import { markRideInterior } from '../effects/rideVisibility'

import { isSharedGeometry, markSharedGeometry, mergeStatic, mergedMaterial, mergedSurfaces } from '../skins/mergeStatic'

import { MovingBatch } from './MovingBatch'
import { movingSurfaces } from '../skins/movingSurfaces'
import { holdTail, TailFold, withoutTail } from './TailFold'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { buildHeadlightBay, JET_RIBBON, type OpticalSurface } from './headlightBay'

const clamp01 = (v: number) => Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
const clampRange = (v: number, lo: number, hi: number) => Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0
const ease = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t) }
const INV_GEAR_OPEN = 1 / .3
const INV_GEAR_SWING = 1 / .6
const INV_GEAR_EXTEND = 1 / .4
const RIBBON_GUIDE_LIGHT = new THREE.Color(0xf2f6ff)

/** Build a thin closed FrontSide shell (outer + inset reversed inner) so open nozzle petals need no DoubleSide material (#151). */
function twoSidedShell(outer: THREE.BufferGeometry, inset = 0.004): THREE.BufferGeometry {
  outer.computeVertexNormals()
  const inner = outer.clone()
  const pos = inner.attributes.position, norm = inner.attributes.normal
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, pos.getX(i) - norm.getX(i) * inset, pos.getY(i) - norm.getY(i) * inset, pos.getZ(i) - norm.getZ(i) * inset)
  }
  const idx = inner.index
  if (idx) {
    for (let i = 0; i < idx.count; i += 3) {
      const b = idx.getX(i + 1)
      idx.setX(i + 1, idx.getX(i + 2))
      idx.setX(i + 2, b)
    }
  }
  inner.computeVertexNormals()
  const merged = mergeGeometries([outer, inner], false)
  outer.dispose()
  inner.dispose()
  return merged!
}

type JetMaterialKey = Mat | 'ribbonGuide'

interface CachedOptimizedMesh {
  geometry: THREE.BufferGeometry
  name: string
  castShadow: boolean
  receiveShadow: boolean
  surfaceMats?: JetMaterialKey[]
  mat?: JetMaterialKey
}

interface CachedJetTemplate {
  nozzles: Builder['nozzles']
  hover: Builder['hover']
  eye?: [number, number, number]
  clearance: number
  gimbal?: Builder['gimbal']
  legs: Leg[]
  held?: ReturnType<typeof holdTail>
  staticMeshes: { mat: Mat; geometry: THREE.BufferGeometry }[]
  flaps: { geometry: THREE.BufferGeometry; a: [number, number, number]; b: [number, number, number]; mat: Mat }[]
  ribbon?: { glass: THREE.BufferGeometry; lens: THREE.BufferGeometry }
  optimizedBody?: CachedOptimizedMesh[]
}

const jetTemplateCache = new WeakMap<JetDesign, Map<string, CachedJetTemplate>>()
const MAT_KEYS: Mat[] = ['paint', 'panel', 'accent', 'chrome', 'glass', 'dark', 'glow', 'trim']

function mergePieceGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const mixed = parts.some(g => !g.index) && parts.some(g => g.index)
  const list = mixed ? parts.map(g => g.index ? g.toNonIndexed() : g) : parts
  const merged = mergeGeometries(list)
  new Set([...parts, ...list]).forEach(g => g.dispose())
  return markSharedGeometry(merged)
}

function getJetTemplate(
  design: JetDesign,
  detail: number,
  flaps: boolean,
  glow: boolean,
  tail: boolean,
  ribbon: boolean,
): CachedJetTemplate {
  let byKey = jetTemplateCache.get(design)
  if (!byKey) { byKey = new Map(); jetTemplateCache.set(design, byKey) }
  const key = `${detail}:${flaps ? 1 : 0}:${glow ? 1 : 0}:${tail ? 1 : 0}:${ribbon ? 1 : 0}`
  const existing = byKey.get(key)
  if (existing) return existing

  const b = new Builder(detail, design.hard ?? false, design.smooth ?? false, flaps)
  const held = tail ? holdTail() : undefined
  design.build(held ? withoutTail(b, held) : b)
  const pieces = b.pieces
  const clearance = b.eye ? b.cockpitClearance() : Infinity
  const staticMeshes: { mat: Mat; geometry: THREE.BufferGeometry }[] = []
  for (const mat of MAT_KEYS) {
    const parts = pieces.filter(p => p.mat === mat).map(p => p.geometry)
    if (!parts.length) continue
    if (mat === 'glow' && !glow) { parts.forEach(g => g.dispose()); continue }
    staticMeshes.push({ mat, geometry: mergePieceGeometries(parts) })
  }
  let headlightRibbon: CachedJetTemplate['ribbon']
  if (ribbon) {
    const panel = staticMeshes.find(entry => entry.mat === 'panel')!
    const host = new THREE.Mesh(panel.geometry, [])
    const parts: Record<OpticalSurface, THREE.BufferGeometry[]> = { chrome: [], dark: [], glass: [], lens: [] }
    for (const side of [-1, 1]) {
      buildHeadlightBay([host], JET_RIBBON, side, (geometry, surface) => {
        // The Forge comparison uses two-sided shells. In the opaque body draw both
        // recesses must face forward. The clipped glass already follows the wing winding.
        if (surface !== 'glass' && side > 0) {
          const index = geometry.index!
          for (let i = 0; i < index.count; i += 3) {
            const next = index.getX(i + 1)
            index.setX(i + 1, index.getX(i + 2))
            index.setX(i + 2, next)
          }
          geometry.computeVertexNormals()
        }
        if (surface === 'chrome' || surface === 'dark') {
          geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2))
        }
        parts[surface].push(geometry)
      }, { reveal: 12, reflector: 16, flutes: 4, lens: 12 })
    }
    if (host.geometry !== panel.geometry) panel.geometry.dispose()
    panel.geometry = markSharedGeometry(host.geometry)
    for (const mat of ['chrome', 'dark'] as const) {
      const entry = staticMeshes.find(item => item.mat === mat)!
      entry.geometry = mergePieceGeometries([entry.geometry, ...parts[mat]])
    }
    headlightRibbon = { glass: mergePieceGeometries(parts.glass), lens: mergePieceGeometries(parts.lens) }
  }
  const cachedFlaps = b.flaps.map(f => {
    f.geometry.translate(-f.a[0], -f.a[1], -f.a[2])
    return { geometry: markSharedGeometry(f.geometry), a: f.a, b: f.b, mat: f.mat }
  })
  const template: CachedJetTemplate = {
    nozzles: b.nozzles,
    hover: b.hover,
    eye: b.eye,
    clearance,
    gimbal: b.gimbal,
    legs: b.legs,
    held,
    staticMeshes,
    ribbon: headlightRibbon,
    flaps: cachedFlaps,
  }
  byKey.set(key, template)
  return template
}

interface BuiltLeg { spec: Leg; pivot: THREE.Group; piston: THREE.Group; foot: THREE.Group; doors: { group: THREE.Group; axis: 'x' | 'z'; sign: number }[]; upper: number; travel: number; axis: 'x' | 'z'; stowed: number }

/**
 * One generated jet: five merged meshes (paint, chrome, glass, dark, glow) plus three
 * landing gear legs that fold out of the hull behind doors.
 */
export class NextJet {
  readonly object = new THREE.Group()
  /** Rear nozzle positions and hover port positions, for exhaust and dust effects. */
  readonly nozzles: Builder['nozzles']
  readonly hover: Builder['hover']
  readonly gear = new THREE.Group()
  readonly materials: Record<Mat, THREE.Material>
  private readonly paint: THREE.MeshStandardMaterial
  private readonly canopy: THREE.MeshStandardMaterial
  private readonly accent: THREE.MeshStandardMaterial
  private detachShowroom?: () => void
  private readonly glow: THREE.MeshStandardMaterial
  private glowMesh?: THREE.Mesh
  private readonly legs: BuiltLeg[] = []
  private readonly geometries: THREE.BufferGeometry[] = []
  private gearBatches: MovingBatch[] = []
  /** The main thruster's petals and the boom thrusters' collars: one material, one draw. */
  private nozzleBatch?: MovingBatch
  private airframeBatch?: MovingBatch
  private flapBatches: MovingBatch[] = []
  private lastBatchedGear = -1
  /** Control surfaces: a handle at the hinge, the hinge axis, and which way the trailing edge moves. */
  private readonly flaps: { group: THREE.Group; axis: THREE.Vector3; normal: THREE.Vector3; side: number; tail?: true; lastAngle?: number }[] = []
  /** The tail ring as parts that stow for hover (TailFold.ts), when the jet was built with `tail`. */
  tail?: TailFold
  /** Current control deflection, each -1..1: x is pitch, y is roll, z is yaw. */
  readonly controls = new THREE.Vector3()
  gearAmount = 0
  private gearSet = false
  /** The pilot's eye, for the ride camera. Present when the design has a real cockpit. */
  ridePosition?: THREE.Object3D
  /** Metres from the eye to the nearest canopy or tub surface. */
  clearance = Infinity
  /**
   * True when the design has a real cockpit. Whatever the ride camera follows must then carry
   * `userData.cockpit = true` (PATTERN.md rule 3), so the pilot sees the tub, rim and nose. It is
   * set on this object for the labs; Jet.ts must set it on its own root when it adopts a design.
   */
  cockpit = false
  /** Sits at the main thruster's exit and holds its four vectoring vanes. */
  readonly thruster = new THREE.Group()
  /** Current deflection: x is pitch, y is yaw, in radians. */
  readonly vector = new THREE.Vector2()
  private readonly vanes: { group: THREE.Group; axis: 'x' | 'y'; sign: number }[] = []
  /** A gimballed collar on each boom thruster's lip, and which side of the jet it is on. */
  private readonly pods: { group: THREE.Group; side: number }[] = []
  private vectorSet = false
  private readonly podVector = new THREE.Vector2()
  private readonly template: CachedJetTemplate
  private readonly ribbonGuide?: THREE.MeshStandardMaterial

  /**
   * @param detail 1 is full detail, lower values cut the triangle count (see Builder).
   * @param o.flaps build the control surfaces as moving parts even below detail 0.4.
   * @param o.glow false leaves out the nozzles' and ports' own glow: the game jet's exhaust
   *   (JetPlume, the shared thruster shader) lights the throat with its white-hot root instead,
   *   so that material is never compiled. The labs keep it.
   * @param o.ribbon fit the production headlights to the close airframe.
   * @param o.tail build the tail ring as parts that fold away (setTailFold), and the fins that
   *   carry it with clean roots. Without it the jet is built exactly as the design says.
   */
  constructor(readonly design: JetDesign, readonly detail = 1, o: { flaps?: boolean; glow?: boolean; tail?: boolean; ribbon?: boolean } = {}) {
    // The vehicle pattern (src/vehicles/PATTERN.md): no look is authored here. Each surface is
    // tagged with a role and the shared showroom shading builds the scales, clear coat, flakes,
    // canopy, night fill and lava glow, the same as on every other vehicle. The plain numbers
    // below are only what shading tier 0 shows.
    this.paint = setRole(new THREE.MeshStandardMaterial({ color: design.paint, metalness: .8, roughness: .3 }), 'paint')
    this.accent = setRole(new THREE.MeshStandardMaterial({ color: design.accent, metalness: .85, roughness: .26 }), 'accent')
    // The shared force field stays nearly clear from the pilot's seat.
    this.canopy = setRole(new THREE.MeshStandardMaterial({ color: design.accent, metalness: .65, roughness: .18 }), 'canopy')
    this.canopy.name = 'Cockpit'; this.canopy.userData.separate = true
    // Keep glow separate so the shared shader can read throttle per mesh.
    this.glow = setRole(new THREE.MeshStandardMaterial({ color: design.accent }), 'glow')
    this.glow.userData.separate = true
    this.materials = {
      paint: this.paint,
      // Faceted wings and fins carry flat normals in their geometry, so they share the paint.
      panel: this.paint,
      accent: this.accent,
      chrome: setRole(new THREE.MeshStandardMaterial({ color: 0xe9edf2, metalness: 1, roughness: .14 }), 'chrome'),
      glass: this.canopy,
      // Matte dark surfaces: intake mouths, nozzle walls, gear skids. Trim keeps its own numbers.
      dark: setRole(new THREE.MeshStandardMaterial({ color: 0x0b0c0f, metalness: .4, roughness: .55 }), 'trim'),
      glow: this.glow,
      // Cockpit interior, tub and rim: fully matte and dark so it takes no highlight (the owner,
      // 4 December 2026, #213), its own numbers as the trim role allows.
      trim: setRole(new THREE.MeshStandardMaterial({ color: 0x1b1e24, metalness: 0, roughness: 1 }), 'trim'),
    }
    const template = this.template = getJetTemplate(design, detail, o.flaps ?? false, o.glow !== false, Boolean(o.tail), Boolean(o.ribbon))
    this.nozzles = template.nozzles; this.hover = template.hover
    if (template.eye) { this.ridePosition = new THREE.Object3D(); this.ridePosition.position.set(...template.eye); this.object.add(this.ridePosition); this.clearance = template.clearance; this.cockpit = true }
    for (const entry of template.staticMeshes) {
      const mat = entry.mat
      const mesh = new THREE.Mesh(entry.geometry, this.materials[mat]); mesh.name = `jet-${mat}`; mesh.castShadow = mat !== 'glow' && mat !== 'glass'; mesh.receiveShadow = mat !== 'glow' && mat !== 'glass'
      this.object.add(mesh)
      if (mat === 'glow') { this.glowMesh = mesh; mesh.userData.glow = .8 }
    }
    if (template.ribbon) {
      const optics = new THREE.Group()
      optics.name = 'Wing-root headlights'
      const glass = new THREE.Mesh(template.ribbon.glass, new THREE.MeshPhysicalMaterial({
        color: 0x98c9de, metalness: .1, roughness: .04, clearcoat: 1,
        transparent: true, opacity: .115, depthWrite: false,
      }))
      glass.name = 'Jet ribbon windows'
      optics.add(glass)
      this.object.add(optics)

      this.ribbonGuide = setRole(new THREE.MeshStandardMaterial({
        color: 0x80aabb, emissive: 0x000000, metalness: .46, roughness: .15,
      }), 'lamp')
      // This direct opaque leaf is packed into the body as its own palette slot.
      this.object.add(new THREE.Mesh(template.ribbon.lens, this.ribbonGuide))
    }
    if (template.gimbal) {
      // Thrust vectoring: the barrel is fixed. Four curved petals continue its lip and narrow
      // toward the exit; the top and bottom pair hinge for pitch, the side pair for yaw.
      const { y, z, halfWidth, halfHeight } = template.gimbal, length = PETAL.length, arc = 82 * Math.PI / 180
      this.thruster.position.set(0, y, z); this.object.add(this.thruster)
      const petal = (centre: number, px: number, py: number, axis: 'x' | 'y') => {
        const group = new THREE.Group(); group.position.set(px, py, 0); this.thruster.add(group)
        // A slice of a cone, opened out along +Z from the lip and shaped to the nozzle's outline.
        const raw = new THREE.CylinderGeometry(PETAL.exit, 1, length, Math.max(4, Math.round(10 * this.detail)), 1, true, centre - arc / 2, arc)
        raw.rotateX(Math.PI / 2); raw.translate(0, 0, length / 2); raw.scale(halfWidth, halfHeight, 1); raw.translate(-px, -py, 0)
        const g = this.own(twoSidedShell(raw))
        // Like the hull round it, a moving part takes shadows; it casts none of its own.
        const mesh = new THREE.Mesh(g, this.materials.chrome); mesh.castShadow = false; mesh.receiveShadow = true; group.add(mesh)
        this.vanes.push({ group, axis, sign: 0 })
      }
      petal(Math.PI, 0, halfHeight, 'x'); petal(0, 0, -halfHeight, 'x'); petal(Math.PI / 2, halfWidth, 0, 'y'); petal(Math.PI * 1.5, -halfWidth, 0, 'y')
      // Each boom thruster ends in a short collar that sleeves its lip and gimbals on it: up and
      // down together for pitch, opposite ways for roll, sideways for yaw.
      for (const n of this.nozzles) {
        if (Math.abs(n.x) < .01) continue
        const group = new THREE.Group(); group.position.set(n.x, n.y, n.z); this.object.add(group)
        const raw = new THREE.CylinderGeometry(n.r * COLLAR.exit, n.r * 1.05, COLLAR.reach + .015, Math.max(6, Math.round(14 * this.detail)), 1, true)
        raw.rotateX(Math.PI / 2); raw.translate(0, 0, (COLLAR.reach - .015) / 2)
        const g = this.own(twoSidedShell(raw))
        const mesh = new THREE.Mesh(g, this.materials.chrome); mesh.castShadow = false; mesh.receiveShadow = true; group.add(mesh)
        this.pods.push({ group, side: Math.sign(n.x) })
      }
      this.setVector(0, 0)
    }
    for (const f of template.flaps) {
      const a = new THREE.Vector3(...f.a), axis = new THREE.Vector3(...f.b).sub(a).normalize()
      const group = new THREE.Group(); group.position.copy(a); this.object.add(group)
      const mesh = new THREE.Mesh(f.geometry, this.materials[f.mat]); mesh.castShadow = false; mesh.receiveShadow = f.mat !== 'glow' && f.mat !== 'glass'; group.add(mesh)
      // The trailing edge lies toward +Z of the hinge, so turning about the hinge moves it along this.
      this.flaps.push({ group, axis, normal: new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 0, 1)).normalize(), side: Math.sign((f.a[0] + f.b[0]) / 2) })
    }
    if (template.held) {
      // The ring's panels wear the jet's own materials, and its two moving longerons the petals'
      // chrome, so in the game each joins a draw that is already there (optimize).
      this.tail = new TailFold(template.held, this.materials, this.materials.chrome, detail, { hard: design.hard ?? false, smooth: design.smooth ?? false, flaps: o.flaps ?? false })
      this.object.add(this.tail.object)
      for (const part of [...this.tail.panels, ...this.tail.nodes]) this.own(part.geometry)
      for (const f of this.tail.flaps) { this.own((f.group.children[0] as THREE.Mesh).geometry); this.flaps.push(f) }
    }
    if (this.cockpit) {
      this.object.userData.cockpit = true
      // The cockpit tub and rim fade in ride view without depth or wire: the outline is the shell's (#653).
      markRideInterior(this.object, m => m === this.materials.trim)
    }
    this.object.add(this.gear)
    template.legs.forEach(l => this.legs.push(this.buildLeg(l)))
    this.setGear(0)
  }

  private own<T extends THREE.BufferGeometry>(g: T): T { this.geometries.push(g); return g }

  /**
   * Merge the fixed body and draw every moving assembly in batches: the gear in one per material,
   * the four vectoring petals in one and the control surfaces in one per material.
   */
  optimize(o: { staticGear?: boolean } = {}): void {
    if (this.optimized) return
    this.optimized = true
    const meshes = (root: THREE.Object3D) => { const list: THREE.Mesh[] = []; root.traverse(o => { if (o instanceof THREE.Mesh) list.push(o) }); return list }
    const byMaterial = (root: THREE.Object3D, sources: THREE.Mesh[], name: string) =>
      [...new Set(sources.map(o => o.material))].map(material => new MovingBatch(root, sources.filter(o => o.material === material), name))
    if (!o.staticGear) this.gearBatches = byMaterial(this.gear, meshes(this.gear), 'jet-gear-batch')
    this.lastBatchedGear = this.gearAmount
    // A folding tail adds no draw: its two moving longerons ride with the petals and its panels
    // with the control surfaces. The surfaces come first, so the vertices that move every frame
    // in flight are one run of the buffer.
    const nozzleParts = [...(this.thruster.parent ? meshes(this.thruster) : []), ...this.pods.flatMap(p => meshes(p.group)), ...(this.tail?.nodes ?? [])]
    const flapParts = [...this.flaps.flatMap(f => meshes(f.group)), ...(this.tail?.panels ?? [])]
    if (o.staticGear) {
      // At middle distance the gear pose is fixed. Keep the canopy in its own draw.
      const parts = [...nozzleParts, ...flapParts]
      for (const part of this.object.children) {
        if (part instanceof THREE.Mesh && !part.material.userData.separate) parts.push(part)
      }
      if (this.gear.parent) parts.push(...meshes(this.gear))
      this.airframeBatch = movingSurfaces(this.object, parts, 'jet-airframe-batch')
      return
    }
    if (nozzleParts.length) this.nozzleBatch = new MovingBatch(this.object, nozzleParts, 'jet-nozzle-batch')
    this.flapBatches = byMaterial(this.object, flapParts, 'jet-flap-batch')
    // Batches keep their handles. Only merge the fixed direct body leaves.
    const moving = new Set([...this.flapBatches.map(b => b.mesh), this.nozzleBatch?.mesh])
    const body = new THREE.Group()
    for (const o of [...this.object.children]) if (o instanceof THREE.Mesh && !moving.has(o)) body.add(o)
    if (this.template.optimizedBody) {
      const materialFor = (key: JetMaterialKey) => key === 'ribbonGuide' ? this.ribbonGuide! : this.materials[key]
      for (const entry of this.template.optimizedBody) {
        const mat = entry.surfaceMats
          ? mergedMaterial(entry.surfaceMats.map(k => materialFor(k) as THREE.MeshStandardMaterial))
          : materialFor(entry.mat!)
        const mesh = new THREE.Mesh(entry.geometry, mat)
        mesh.name = entry.name
        mesh.castShadow = entry.castShadow
        mesh.receiveShadow = entry.receiveShadow
        if (entry.mat === 'glow') { this.glowMesh = mesh; mesh.userData.glow = .8 }
        this.object.add(mesh)
      }
      if (this.cockpit) markRideInterior(this.object, m => m === this.materials.trim)
      return
    }
    mergeStatic(body)
    {
      const matToKey = new Map<THREE.Material, JetMaterialKey>()
      for (const k of MAT_KEYS) if (!matToKey.has(this.materials[k])) matToKey.set(this.materials[k], k)
      if (this.ribbonGuide) matToKey.set(this.ribbonGuide, 'ribbonGuide')
      const cached: CachedOptimizedMesh[] = []
      for (const o of body.children) {
        if (!(o instanceof THREE.Mesh)) continue
        markSharedGeometry(o.geometry)
        const m = o.material as THREE.Material
        const sources = mergedSurfaces.get(m)
        cached.push(sources
          ? { geometry: o.geometry, name: o.name, castShadow: o.castShadow, receiveShadow: o.receiveShadow, surfaceMats: sources.map(s => matToKey.get(s)!) }
          : { geometry: o.geometry, name: o.name, castShadow: o.castShadow, receiveShadow: o.receiveShadow, mat: matToKey.get(m)! })
      }
      this.template.optimizedBody = cached
    }
    for (const o of [...body.children]) this.object.add(o)
    if (this.cockpit) markRideInterior(this.object, m => m === this.materials.trim)
  }
  private optimized = false

  /** The batched moving parts' meshes (after optimize): control surfaces, petals and collars. */
  movingParts(): THREE.Mesh[] {
    if (this.airframeBatch) return [this.airframeBatch.mesh]
    return [...this.flapBatches.map(b => b.mesh), ...(this.nozzleBatch ? [this.nozzleBatch.mesh] : [])]
  }

  private updateGearBatches(): void {
    const batches = this.gearBatches
    if (!batches.length || this.lastBatchedGear === this.gearAmount) return
    this.lastBatchedGear = this.gearAmount
    for (let i = 0; i < batches.length; i++) batches[i].update()
  }

  /**
   * Hand the materials to the shared showroom shading. Call once the jet is in a scene. Until
   * then, and at shading tier 0, the plain tagged materials show.
   */
  showroom(): void {
    this.detachShowroom ??= applySharedPlainShowroom(this.object)
  }

  setHeadlampLevel(level: number): void {
    // The plain packed material keeps a live reference to the colour. Its intensity is
    // captured at merge time, so change the colour to drive emission through every tier.
    const safeLevel = Number.isFinite(level) ? Math.max(0, level) : 0
    this.ribbonGuide?.emissive.copy(RIBBON_GUIDE_LIGHT).multiplyScalar(17 * safeLevel)
  }

  private buildLeg(spec: Leg): BuiltLeg {
    const [hx, hy, hz] = spec.hinge, total = hy - (GROUND_Y + .042), upper = total * .62, travel = total - upper
    const { paint, chrome, dark } = this.materials
    const pivot = new THREE.Group(); pivot.position.set(hx, hy, hz); this.gear.add(pivot)
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D) => { const o = new THREE.Mesh(this.own(g), m); o.castShadow = false; o.receiveShadow = m !== this.materials.glow && m !== this.materials.glass; parent.add(o); return o }
    // Small fittings need few sides even in the close view; keep their articulation.
    const fittings = this.detail >= .4
    const radial = fittings ? Math.max(4, Math.round(8 * Math.min(1, this.detail))) : 3
    // The remote gear silhouette keeps the strut, oleo and skid. Small joints,
    // braces and doors disappear together on the middle model.
    const latitude = Math.max(2, Math.round(4 * Math.min(1, this.detail)))
    // Faired upper strut, a knuckle at the hinge and a drag brace.
    mesh(new THREE.CylinderGeometry(.07, .055, upper, radial).translate(0, -upper / 2, 0), paint, pivot).scale.set(1, 1, 1.5)
    if (fittings) mesh(new THREE.SphereGeometry(.085, radial, latitude), chrome, pivot)
    const along = spec.fold === 'in' ? 'x' : 'z', back = spec.fold === 'fore' ? -1 : spec.fold === 'aft' ? 1 : -Math.sign(hx)
    if (fittings) {
      const brace = mesh(new THREE.CylinderGeometry(.018, .018, upper * .8, radial).translate(0, -upper * .4, 0), chrome, pivot)
      brace.position[along] = back * upper * .42
      brace.rotation[along === 'x' ? 'z' : 'x'] = (along === 'x' ? -1 : 1) * back * .55
    }
    // Chrome oleo that telescopes out of the strut, carrying a skid that stays level.
    const piston = new THREE.Group(); pivot.add(piston)
    mesh(new THREE.CylinderGeometry(.03, .03, travel + .06, radial).translate(0, -(travel - .06) / 2, 0), chrome, piston)
    const foot = new THREE.Group(); foot.position.y = -travel; piston.add(foot)
    const sole = fittings ? new THREE.CapsuleGeometry(.06, .34, latitude, radial).rotateX(Math.PI / 2)
      : new THREE.BoxGeometry(.12, .12, .46)
    mesh(sole, dark, foot).scale.set(1.7, .7, 1)
    if (fittings) mesh(new THREE.SphereGeometry(.05, radial, latitude), chrome, foot).position.y = .03
    // Two doors that open like a clamshell along the stowed strut.
    const doors: BuiltLeg['doors'] = [], length = upper + .3, half = .15
    if (fittings) for (const side of [1, -1]) {
      const group = new THREE.Group(); this.gear.add(group)
      if (along === 'z') {
        group.position.set(hx + side * half, hy - .1, hz + back * (length / 2 - .12))
        mesh(new THREE.BoxGeometry(half, .016, length).translate(-side * half / 2, 0, 0), paint, group)
        doors.push({ group, axis: 'z', sign: side })
      } else {
        group.position.set(hx + back * (length / 2 - .12), hy - .1, hz + side * half)
        mesh(new THREE.BoxGeometry(length, .016, half).translate(0, 0, -side * half / 2), paint, group)
        doors.push({ group, axis: 'x', sign: -side })
      }
    }
    const axis: 'x' | 'z' = spec.fold === 'in' ? 'z' : 'x'
    const stowed = spec.fold === 'aft' ? -1.62 : spec.fold === 'fore' ? 1.62 : -Math.sign(hx) * 1.62
    return { spec, pivot, piston, foot, doors, upper, travel, axis, stowed }
  }

  /** 0 is stowed and hidden, 1 is down and locked: doors open, strut swings, oleo extends. */
  setGear(amount: number): void {
    const g = clamp01(amount)
    if (this.gearSet && g === this.gearAmount) return
    this.gearSet = true
    this.gearAmount = g
    const vis = g > .001
    if (this.gear.visible !== vis) this.gear.visible = vis
    const open = ease(g * INV_GEAR_OPEN), swing = 1 - ease((g - .12) * INV_GEAR_SWING), retract = 1 - ease((g - .6) * INV_GEAR_EXTEND)
    const doorOpen = 1.5 * open
    const legs = this.legs
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i]
      const angle = l.stowed * swing
      if (l.axis === 'x') { l.pivot.rotation.x = angle; l.foot.rotation.x = -angle }
      else { l.pivot.rotation.z = angle; l.foot.rotation.z = -angle }
      l.piston.position.y = -l.upper + retract * l.travel
      const doors = l.doors
      for (let j = 0; j < doors.length; j++) {
        const d = doors[j]
        if (d.axis === 'x') d.group.rotation.x = d.sign * doorOpen
        else d.group.rotation.z = d.sign * doorOpen
      }
    }
    this.updateGearBatches()
  }

  /** Lowest point of each foot in the jet's frame, for tests and for placing a collider. */
  footHeights(): number[] {
    // Parents first: under a scaled jet (jetgen/size.ts) a stale parent matrix would mix the
    // scaled foot positions with an unscaled inverse.
    this.object.updateWorldMatrix(true, true)
    const inverse = new THREE.Matrix4().copy(this.object.matrixWorld).invert()
    return this.legs.map(l => l.foot.getWorldPosition(new THREE.Vector3()).applyMatrix4(inverse).y - .042)
  }

  /**
   * Vector the thrusters, in radians, each limited to `limit` (20 degrees by default, as in
   * VhiclJet.cs 161). Positive pitch turns the exhaust up, positive yaw turns it to the right
   * seen from behind. The main thruster's top and bottom petals move together for pitch and the
   * side petals for yaw; the boom collars tilt with pitch, opposite ways with roll (positive
   * turns the right one's exhaust up) and sideways with yaw.
   */
  setVector(pitch: number, yaw: number, roll = 0, limit = .35, pods = 1): void {
    const safeLimit = Number.isFinite(limit) && limit >= 0 ? limit : .35
    const safePods = Number.isFinite(pods) ? pods : 1
    const x = clampRange(pitch, -safeLimit, safeLimit), y = clampRange(yaw, -safeLimit, safeLimit), r = clampRange(roll, -safeLimit, safeLimit)
    if (x === this.vector.x && y === this.vector.y && r === this.podVector.x && safePods === this.podVector.y && this.vectorSet) return
    this.vectorSet = true
    this.vector.set(x, y); this.podVector.set(r, safePods)
    const vanes = this.vanes
    for (let i = 0; i < vanes.length; i++) {
      const v = vanes[i]
      if (v.axis === 'x') v.group.rotation.x = -x
      else v.group.rotation.y = y
    }
    // `pods` scales the boom collars' swing: they vector less than the main petals (jet.nacelleVector).
    const podList = this.pods
    const yPods = y * safePods
    for (let i = 0; i < podList.length; i++) {
      const p = podList[i]
      p.group.rotation.set(-clampRange(x + r * p.side, -safeLimit, safeLimit) * safePods, yPods, 0, 'YXZ')
    }
    this.nozzleBatch?.update()
    this.airframeBatch?.update()
  }

  /**
   * Deflect the control surfaces, each input -1..1. Positive pitch is nose up, positive roll is
   * right wing down and positive yaw is nose right. Every surface turns about its own hinge by
   * how far that would move its trailing edge the way an aeroplane's would go: up for nose up,
   * up on the right and down on the left for a roll to the right, and to the right for nose
   * right. A sloping panel therefore answers all three, a vertical one only yaw. Up to `travel`
   * radians (20 degrees by default).
   */
  setControls(pitch: number, roll: number, yaw: number, travel = .35): void {
    const safeTravel = Number.isFinite(travel) ? travel : .35
    const p = clampRange(pitch, -1, 1), r = clampRange(roll, -1, 1), y = clampRange(yaw, -1, 1)
    if (p === this.controls.x && r === this.controls.y && y === this.controls.z && safeTravel === this.travel) return
    this.controls.set(p, r, y); this.travel = safeTravel
    this.turnFlaps(true)
  }
  private travel = .35
  private lastFlapGain = NaN

  private turnFlaps(controlsChanged: boolean): void {
    const { x: p, y: r, z: y } = this.controls
    // The ring's surfaces centre and lock as its fold begins (TailFold.controlGain).
    const gain = this.tail?.controlGain ?? 1
    if (controlsChanged || gain !== this.lastFlapGain) {
      this.lastFlapGain = gain
      const travel = this.travel
      const flaps = this.flaps
      for (let i = 0; i < flaps.length; i++) {
        const f = flaps[i]
        if (!controlsChanged && !f.tail) continue
        const wanted = f.normal.y * (p + r * f.side) + f.normal.x * y
        const angle = travel * clampRange(wanted, -1, 1) * (f.tail ? gain : 1)
        if (angle !== f.lastAngle) {
          f.lastAngle = angle
          f.group.quaternion.setFromAxisAngle(f.axis, angle)
        }
      }
    }
    const batches = this.flapBatches
    for (let i = 0; i < batches.length; i++) batches[i].update()
    this.airframeBatch?.update()
  }

  /**
   * Fold the tail ring away, 0 (flight, as the design builds it) to 1 (stowed for hover), on a
   * jet built with `tail`. The pose is a pure function of the amount, so it can stop or turn
   * back anywhere.
   */
  setTailFold(amount: number): void {
    if (!this.tail?.pose(amount)) return
    this.turnFlaps(false)
    this.nozzleBatch?.update()
  }

  /** Triangles in the whole model, landing gear included. */
  triangles(): number {
    let count = 0
    this.object.traverse(o => { if (o instanceof THREE.Mesh) { const g = o.geometry as THREE.BufferGeometry; count += (g.index ? g.index.count : g.getAttribute('position').count) / 3 } })
    return Math.round(count)
  }

  /** Glow strength for the nozzles and hover ports, 0..1. */
  setThrottle(amount: number): void {
    if (!this.glowMesh) return
    const g = .2 + .6 * clamp01(amount)
    if (this.glowMesh.userData.glow !== g) this.glowMesh.userData.glow = g
  }

  /** `trim` (issue 529): the intakes, nozzle walls and gear skids, and the cockpit's tub and rim. */
  setColors(paint: THREE.ColorRepresentation, accent: THREE.ColorRepresentation, trim?: THREE.ColorRepresentation): void {
    const energy = pickEnergyTint(accent, [paint, trim])
    this.paint.color.set(paint); this.accent.color.set(accent); this.canopy.color.set(energy); this.glow.color.set(energy)
    if (trim !== undefined) for (const key of ['dark', 'trim'] as const) (this.materials[key] as THREE.MeshStandardMaterial).color.set(trim)
  }

  dispose(): void {
    this.detachShowroom?.()
    this.object.traverse(o => { if (o instanceof THREE.Mesh) { if (!isSharedGeometry(o.geometry)) o.geometry.dispose(); for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose() } })
    this.geometries.forEach(g => { if (!isSharedGeometry(g)) g.dispose() })
    new Set(Object.values(this.materials)).forEach(m => m.dispose())
    this.ribbonGuide?.dispose()
    this.object.removeFromParent()
    retire(this.object)
  }
}
