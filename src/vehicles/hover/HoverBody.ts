import * as T from 'three/webgpu'
import type Node from 'three/src/nodes/core/Node.js'
import { attribute, float, uniform, vec2, vec3 } from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Mat } from '../jetgen/shapes'
import { isSharedGeometry, mergeStatic, mergedSurfaces, standardEmission } from '../skins/mergeStatic'
import { applyShowroom, markReducedShowroomDetail, setRole } from '../skins/showroom'
import { headlightDrl } from '../effects/headlights'
import { markRideInterior } from '../effects/rideVisibility'
import { pickEnergyTint } from '../effects/energyTint'


import type { HoverBuild } from './kit'
import { DuctFan } from './DuctFan'
import { noDecoration } from '../skins/decoration'
import { applySharedPlainShowroom } from '../skins/sharedPlain'
import { fittingTriangles, stage, Torpedo, TORPEDO_AQUA, WATER_JET_START } from './Torpedo'
import { MovingBatch } from '../jetgen/MovingBatch'

/** Triangle budgets per detail level (PATTERN.md rule 4). */
export const R3_BUDGET = [12000, 2500, 500] as const
const DETAILS = [[.55, .5, .45, .4], [.16, .13, .1]]
const count = (g: T.BufferGeometry) => (g.index?.count ?? g.attributes.position.count) / 3

/** Anything that can be built at a detail setting and outlined for the far level. */
export interface HoverSpec { id: string; variant?: string; paint: number; accent: number; build(detail: number, moving?: boolean): HoverBuild; far(deployed?: boolean): T.BufferGeometry[] }

/**
 * Shared geometry for the game. Generating a craft's three levels costs 15 to 40 ms in Node on
 * a desktop, and every hovercraft, bots included, used to generate its own when it spawned.
 * In game use the first craft of a design builds each level and later ones reuse its geometry,
 * with their own materials so colours stay per vehicle. The cache keeps the geometry for the
 * session. The lab does not use it: it rebuilds on demand and disposes what it built.
 */
type Key = 'paint' | 'accent' | 'chrome' | 'frame' | 'trim' | 'canopy' | 'glow' | 'head' | 'tail' | 'chine' | 'wingTip'
interface CachedMesh { geometry: T.BufferGeometry; name: string; cast: boolean; receive: boolean; parent: string; position: T.Vector3; merged?: Key[]; key?: Key }
interface CachedLevel { meshes: CachedMesh[]; ports: [number, number, number][]; beams: [number, number, number][]; clearance: number; detail: number; thruster: T.Vector3; pivots: [string, T.Vector3][] }
const levelCache = new Map<string, CachedLevel>(), farCache = new Map<string, T.BufferGeometry>()
/** Geometry builds since load, for tests and for measuring spawn cost. */
export const hoverBuilds = { count: 0 }

/** The one-draw material mergeStatic makes for packed surfaces, made again over another craft's own materials. */
function mergedMaterial(materials: T.MeshStandardMaterial[]): T.MeshStandardNodeMaterial {
  const idx = attribute('surfaceId', 'float').round().toVar()
  let color: Node<'vec3'> = vec3(0), emission: Node<'vec3'> = vec3(0), hasEmission = false
  let roughness: Node<'float'> = float(0), metalness: Node<'float'> = float(0)
  for (let i = 0; i < materials.length; i++) {
    const m = materials[i]
    const mask = idx.equal(i).select(1, 0).toVar()
    color = color.add(uniform(m.color).mul(mask))
    if (m.emissiveIntensity !== 0) {
      hasEmission = true
      emission = emission.add(uniform(m.emissive).mul(m.emissiveIntensity).mul(mask))
    }
    if (m.roughness !== 0) roughness = roughness.add(mask.mul(m.roughness))
    if (m.metalness !== 0) metalness = metalness.add(mask.mul(m.metalness))
  }
  const vColor = color.toVarying('vSurfColor'), vEmit = hasEmission ? emission.toVarying('vSurfEmit') : emission, vRM = vec2(roughness, metalness).toVarying('vSurfRM')
  const material = new T.MeshStandardNodeMaterial()
  material.colorNode = vColor; material.emissiveNode = vEmit; material.roughnessNode = vRM.x; material.metalnessNode = vRM.y
  mergedSurfaces.set(material, materials); standardEmission.add(vEmit)
  return material
}

/**
 * The pads and stern wings already carry packed surface indices. Remap these
 * once into the folding assembly's palette. The fins and water jets join it
 * as plain surfaces. Only positions and normals change during deployment.
 */
function foldBatch(root: T.Group, parts: T.Mesh[]): MovingBatch {
  const batch = new MovingBatch(root, parts, 'Lowwing dive surfaces')
  const ids = new Float32Array(batch.mesh.geometry.attributes.position.count)
  const palette: T.MeshStandardMaterial[] = []
  let offset = 0
  for (const { geometry, material } of parts) {
    const sources = mergedSurfaces.get(material as T.Material) ?? [material as T.MeshStandardMaterial]
    const remap = sources.map(m => {
      const slot = palette.indexOf(m)
      return slot >= 0 ? slot : palette.push(m) - 1
    })
    const local = geometry.getAttribute('surfaceId')
    const count = geometry.index?.count ?? geometry.attributes.position.count
    for (let i = 0; i < count; i++) ids[offset++] = remap[local ? local.getX(geometry.index?.getX(i) ?? i) : 0]
  }
  batch.mesh.geometry.setAttribute('surfaceId', new T.BufferAttribute(ids, 1))
  batch.mesh.material = mergedMaterial(palette)
  return batch
}

/** A generated hovercraft body at one detail level, on the shared vehicle materials. */
export class HoverBody {
  readonly object = new T.Group()
  readonly thruster = new T.Group()
  readonly fan?: DuctFan
  ports: [number, number, number][] = []
  beams: [number, number, number][] = []
  cockpitClearance = Infinity
  /** The generator's detail setting this level settled on to meet its budget. */
  detail = 0
  private readonly paint: T.MeshStandardMaterial
  private readonly accent: T.MeshStandardMaterial
  private readonly moving = new Map<string, T.Group>()
  private readonly wingGroups: { group: T.Group; sign: number }[] = []
  private readonly liftGroups: T.Group[] = []
  private readonly torpedo?: Torpedo
  private readonly foldBatch?: MovingBatch
  private readonly subColors?: { canopy: T.MeshStandardMaterial; chine: T.MeshStandardMaterial; wingTip: T.MeshStandardMaterial }
  private fold = 0
  private trim = 0
  private lastThrottle = Number.NaN
  private lastLightOn: boolean | null = null
  private lastLightBraking = false
  private lastLightNight = NaN
  private lastLightFade?: number
  private lastLightFold = NaN
  private lastLightDrl = NaN
  private readonly aqua = new T.Color(TORPEDO_AQUA)
  private readonly blueGlass = new T.Color(0x35c8ff)
  private readonly head = setRole(new T.MeshStandardMaterial({ color: 0xd8e4ff, emissive: 0xe8f4ff }), 'lamp')
  private readonly tail = setRole(new T.MeshStandardMaterial({ color: 0x400808, emissive: 0xff1605 }), 'lamp')
  private readonly glow: T.MeshStandardMaterial
  private readonly sources: T.Material[] = []
  private readonly glowMeshes: T.Mesh[] = []
  private detach = () => {}
  private shaded = false

  /**
   * `game` defers the shared shading until `showroom()`: the tiers and the night and lava
   * passes register with the owning vehicle, which only exists once the craft is attached.
   * It also shares generated geometry between craft of the same design (see `levelCache`).
   */
  constructor(readonly design: HoverSpec, readonly level: 0 | 1 | 2, private readonly game = false, private readonly morph = false) {
    const spec = design
    const detailPaint = new T.MeshStandardMaterial({ color: design.paint, metalness: .8, roughness: .24 })
    this.paint = setRole(detailPaint, 'paint')
    this.accent = setRole(new T.MeshStandardMaterial({ color: design.accent, roughness: .4 }), 'accent')
    const energyTint = pickEnergyTint(design.accent, [design.paint])
    this.glow = setRole(new T.MeshStandardMaterial({ color: energyTint, emissive: energyTint, emissiveIntensity: 2, transparent: true, depthWrite: false, side: T.DoubleSide, blending: T.AdditiveBlending }), 'glow')
    this.glow.forceSinglePass = true
    this.sources.push(this.paint, this.accent, this.glow, this.head, this.tail)
    this.object.userData.vehicleColors = { body: this.paint.color, accent: this.glow.color }
    if (level === 2) {
      const key = `${spec.variant ?? spec.id}:${morph}`
      let far = game ? farCache.get(key) : undefined
      if (!far) {
        const pieces = spec.far(morph)
        far = mergeGeometries(pieces.map(g => { const n = g.toNonIndexed(); n.deleteAttribute('uv'); g.dispose(); return n }))
        far.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(far.getAttribute('position').count), 1))
        hoverBuilds.count++
        if (game) farCache.set(key, far)
      }
      const silhouette = new T.Mesh(far, this.paint)
      if (morph) silhouette.name = 'torpedo-silhouette'
      silhouette.receiveShadow = true
      this.object.add(silhouette)
      markReducedShowroomDetail(this.object)
      return
    }
    const canopy = setRole(new T.MeshStandardMaterial({ color: design.accent, transparent: true, opacity: .18, depthWrite: false, side: T.DoubleSide }), 'canopy')
    canopy.forceSinglePass = true
    const chrome = setRole(new T.MeshStandardMaterial({ color: 0xd5dce2, metalness: 1, roughness: .18 }), 'chrome')
    const frame = setRole(new T.MeshStandardMaterial({ color: 0x171c24, metalness: .3, roughness: .6 }), 'frame')
    // Cockpit tub and rim: fully matte, so it takes no highlight (the owner, 4 December 2026, #213).
    const trim = setRole(new T.MeshStandardMaterial({ color: 0x161c22, roughness: 1, metalness: 0 }), 'trim')
    this.sources.push(canopy, chrome, frame, trim)
    // The third colour (issue 529): the dark frame and the cockpit's tub and rim.
    this.trimMats.push(frame, trim)
    const chine = morph ? setRole(this.accent.clone(), 'accent') : this.accent
    const wingTip = morph ? setRole(this.accent.clone(), 'accent') : this.accent
    if (morph) {
      chine.emissiveIntensity = wingTip.emissiveIntensity = 1
      this.sources.push(chine, wingTip)
      this.subColors = { canopy, chine, wingTip }
      // The pooled force-field shader reads the model accent as its canopy tint.
      // The body finish still reads its own paint and accent materials.
      this.object.userData.vehicleColors.accent = canopy.color
    }
    const table: Record<Key, T.MeshStandardMaterial> = { paint: detailPaint, accent: this.accent, chrome, frame, trim, canopy, glow: this.glow, head: this.head, tail: this.tail, chine, wingTip }
    this.thruster.name = 'air-thruster'
    const cacheKey = `${spec.variant ?? spec.id}:${level}:${morph}`, hit = game ? levelCache.get(cacheKey) : undefined
    if (hit) {
      this.ports = hit.ports; this.beams = hit.beams; this.cockpitClearance = hit.clearance; this.detail = hit.detail
      this.thruster.position.copy(hit.thruster)
      for (const [name, pivot] of hit.pivots) this.movingGroup(name).position.copy(pivot)
      for (const c of hit.meshes) {
        const mesh = new T.Mesh(c.geometry, c.merged ? mergedMaterial(c.merged.map(k => table[k])) : table[c.key!])
        mesh.name = c.name; mesh.castShadow = c.cast; mesh.receiveShadow = c.receive; mesh.position.copy(c.position)
        const parent = c.parent === this.thruster.name ? this.thruster : this.moving.get(c.parent) ?? this.object
        parent.add(mesh)
      }
      if (this.thruster.children.length) this.object.add(this.thruster)
    } else {
      this.build(spec, level, table)
      if (game) {
        // Remember what the merge produced, by material role, so later craft can make it again over their own materials.
        const keyOf = (m: T.Material) => (Object.keys(table) as Key[]).find(k => table[k] === m)
        const meshes: CachedMesh[] = []
        let complete = true
        this.object.traverse(o => {
          if (!(o instanceof T.Mesh)) return
          const packed = mergedSurfaces.get(o.material as T.Material), merged = packed?.map(keyOf), key = packed ? undefined : keyOf(o.material as T.Material)
          if (packed ? merged!.some(k => !k) : !key) { complete = false; return }
          meshes.push({ geometry: o.geometry, name: o.name, cast: o.castShadow, receive: o.receiveShadow, parent: o.parent!.name, position: o.position.clone(), merged: merged as Key[] | undefined, key })
        })
        const pivots = Array.from(this.moving, ([name, group]): [string, T.Vector3] => [name, group.position.clone()])
        if (complete) levelCache.set(cacheKey, { meshes, ports: this.ports, beams: this.beams, clearance: this.cockpitClearance, detail: this.detail, thruster: this.thruster.position.clone(), pivots })
      }
    }
    // The cockpit tub and rim fade in ride view without depth or wire: the outline is the shell's (#653).
    markRideInterior(this.object, m => m === trim)
    // Add after caching static geometry: instance poses belong to each craft.
    if (level === 0 && spec.id === 'h4-low') {
      this.fan = new DuctFan(chrome, game)
      this.fan.object.position.copy(this.thruster.position)
      this.fan.object.position.z -= .075
      this.object.add(this.fan.object)
    }
    if (morph) {
      for (const [name, group] of this.moving) {
        if (name.startsWith('wing-')) this.wingGroups.push({ group, sign: name === 'wing-R' ? -1 : 1 })
        else this.liftGroups.push(group)
      }
      const luminous = () => setRole(new T.MeshStandardMaterial({ color: TORPEDO_AQUA, roughness: .4 }), 'accent')
      const edge = luminous(), drive = luminous()
      this.sources.push(edge, drive)
      this.torpedo = new Torpedo(this.object, { paint: detailPaint, chrome, edge, drive }, level === 1)
      this.torpedo.pose(0, 0)
      // The separate Lantern rig poses and replaces individual fittings after
      // setSubPose. Only GameHover owns the whole assembly through every pose.
      if (game) {
        const parts = [...this.torpedo.fittings]
        for (const group of this.moving.values()) group.traverse(o => { if (o instanceof T.Mesh) parts.push(o) })
        // Leave a draw for the fading pad fields during a dive. The fixed hull
        // goes last so its vertices upload once, outside the moving range.
        if (level === 1) for (const mesh of this.object.children) {
          if (mesh instanceof T.Mesh && mergedSurfaces.has(mesh.material)) parts.push(mesh)
        }
        this.foldBatch = foldBatch(this.object, parts)
        this.sources.push(this.foldBatch.mesh.material as T.Material)
      }
    }
    this.object.traverse(o => { if (o instanceof T.Mesh && o.material === this.glow) this.glowMeshes.push(o) })
    if (!game) this.detach = applyShowroom(this.object, noDecoration)
    this.setLights(false, false)
  }

  private movingGroup(name: string): T.Group {
    let group = this.moving.get(name)
    if (!group) {
      group = new T.Group()
      group.name = name
      this.moving.set(name, group)
      this.object.add(group)
    }
    return group
  }

  /** Generate one level and merge its static parts into as few draws as the roles allow. */
  private build(spec: HoverSpec, level: 0 | 1, table: Record<Key, T.MeshStandardMaterial>): void {
    hoverBuilds.count++
    // Step the generator's detail down until the level fits its budget, fittings included.
    let built!: HoverBuild
    const deployed = this.game && this.morph
    const reserve = (deployed ? fittingTriangles(level === 1) : 0) + (level === 0 && spec.id === 'h4-low' ? 328 : 80)
    for (const detail of DETAILS[level]) {
      built = spec.build(detail, this.morph); this.detail = detail
      // Only the game submarine spends the retired pad glow allowance on its fittings.
      const pieces = deployed ? built.builder.pieces.filter(p => p.mat !== 'glow') : built.builder.pieces
      const total = [...pieces.map(p => p.geometry), ...built.head, ...built.tail].reduce((n, g) => n + count(g), 0)
      if (total + reserve <= R3_BUDGET[level] || detail === DETAILS[level].at(-1)) break
      for (const g of [...built.builder.pieces.map(p => p.geometry), ...built.head, ...built.tail]) g.dispose()
    }
    const b = built.builder
    this.ports = b.hover; this.beams = built.beams; this.cockpitClearance = b.cockpitClearance()
    const materials: Record<Mat, T.MeshStandardMaterial> = { paint: table.paint, panel: table.paint, accent: table.accent, chrome: table.chrome, dark: table.frame, glass: table.canopy, trim: table.trim, glow: table.glow }
    const add = (geometry: T.BufferGeometry, material: T.Material, name: string, parent = this.object) => {
      const mesh = new T.Mesh(geometry, material)
      mesh.name = name; mesh.castShadow = mesh.receiveShadow = material !== table.glow && material !== table.canopy
      parent.add(mesh)
    }
    // No seat or dash blocks: the kit's tub is the whole interior, one smooth matte surface
    // (the owner, 4 December 2026, #213).
    // The nozzle and lift-port glows are retired: the craft's exhaust is drawn by the shared
    // thruster program (GameHover's plume), so this material is never compiled.
    for (const part of b.pieces) {
      const { geometry, mat } = part
      if (mat === 'glow') { geometry.dispose(); continue }
      const tag = this.morph ? built.movingParts?.get(geometry) : undefined
      const isWing = tag?.startsWith('wing-')
      const parent = tag && tag !== 'chine' ? this.movingGroup(tag) : this.object
      if (isWing) {
        if (mat === 'paint') {
          geometry.computeBoundingBox()
          const box = geometry.boundingBox!
          parent.position.set(0, box.max.y - .05, (box.min.z + box.max.z) / 2)
        }
        geometry.translate(0, -parent.position.y, -parent.position.z)
      }
      const material = tag === 'chine' ? table.chine : isWing && mat === 'accent' ? table.wingTip : materials[mat]
      add(geometry, material, `round3-${mat}`, parent)
    }
    for (const g of built.head) add(g, table.head, 'round3-headlamp')
    for (const g of built.tail) add(g, table.tail, 'round3-taillamp')
    if (level === 0 && b.gimbal) {
      // Two rudder vanes in the exhaust of a central thruster.
      this.thruster.position.set(0, b.gimbal.y, b.gimbal.z)
      for (const x of [-.08, .08]) {
        const vane = new T.Mesh(new T.BoxGeometry(.018, Math.min(.25, b.gimbal.halfHeight * 1.7), .09), table.chrome)
        // Inside the lip, so they read as part of the nozzle and not as blocks behind it.
        // Receive shadows like the rest of the hull so the vanes share the merged showroom shader.
        vane.receiveShadow = true
        vane.position.set(x, 0, -.045); this.thruster.add(vane)
      }
      this.object.add(this.thruster)
    }
    mergeStatic(this.object)
  }

  /** Game use: call once the craft is attached to its vehicle. */
  showroom(): void {
    if (!this.game || this.shaded) return
    this.shaded = true
    // All detail levels including the level-2 silhouette route through the shared showroom so
    // distant silhouettes reuse the compiled merged16|p pipeline at shading >= 1 (and shared-plain-palette at 0) (#151).
    this.detach = applySharedPlainShowroom(this.object)
  }

  private readonly energyColor = new T.Color('#49e6ff')

  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation, trim?: T.ColorRepresentation): void {
    this.paint.color.set(body); this.accent.color.set(accent)
    this.energyColor.set(pickEnergyTint(accent, [body, trim]))
    this.glow.color.copy(this.energyColor); this.glow.emissive.copy(this.energyColor)
    if (trim !== undefined) for (const m of this.trimMats) m.color.set(trim)
    this.colorSub()
  }
  /** Materials the trim colour repaints (issue 529). */
  private readonly trimMats: T.MeshStandardMaterial[] = []

  private colorSub(): void {
    const colors = this.subColors
    if (!colors) return
    if (this.fold <= 0) {
      colors.canopy.color.copy(this.energyColor)
      colors.canopy.opacity = .18
      colors.chine.color.copy(this.accent.color)
      colors.wingTip.color.copy(this.accent.color)
      colors.chine.emissive.setRGB(0, 0, 0)
      colors.wingTip.emissive.setRGB(0, 0, 0)
      return
    }
    const sub = stage(this.fold, .55, 1)
    colors.canopy.color.copy(this.accent.color).lerp(this.blueGlass, sub)
    colors.canopy.opacity = .18 + .12 * sub
    const chine = stage(this.fold, .5, .9), tip = stage(this.fold, .7, 1)
    colors.chine.color.copy(this.accent.color).lerp(this.aqua, chine)
    colors.wingTip.color.copy(this.accent.color).lerp(this.aqua, tip)
    colors.chine.emissive.copy(this.aqua).multiplyScalar(.55 * chine)
    colors.wingTip.emissive.copy(this.aqua).multiplyScalar(.55 * tip)
  }

  /** `trim`: stern plane deflection, radians (#716): the swept wings turn as all-moving stern planes. */
  setSubPose(fold: number, trim: number): void {
    if (!this.torpedo || (fold === this.fold && trim === this.trim)) return
    const foldChanged = fold !== this.fold
    this.fold = fold
    this.trim = trim
    // The wings pitch about their roots with the plane command, in full once they have swept back.
    const incidence = trim * stage(fold, .55, 1)
    const wingsPitch = this.wingGroups
    for (let i = 0; i < wingsPitch.length; i++) wingsPitch[i].group.rotation.x = incidence
    if (foldChanged) {
      const sweep = stage(fold, .3, .75) * (26 * Math.PI / 180)
      const retract = stage(fold, .05, WATER_JET_START) * .14
      const wings = this.wingGroups
      for (let i = 0; i < wings.length; i++) wings[i].group.rotation.y = wings[i].sign * sweep
      const lifts = this.liftGroups
      for (let i = 0; i < lifts.length; i++) lifts[i].position.y = retract
      this.colorSub()
    }
    this.torpedo.pose(fold, trim)
    this.foldBatch?.update()
  }

  spinSub(dt: number, throttle: number): void { this.torpedo?.spin(dt, throttle) }

  drawCoveredSub(draw: () => void): void {
    if (!this.torpedo) { draw(); return }
    const { fold, trim } = this
    // Submit the real deployed meshes, with their parent transforms and material state.
    try {
      this.setSubPose(1, 0)
      draw()
    } finally {
      this.setSubPose(fold, trim)
    }
  }
  setSubDetail(on: boolean): void {
    if (this.fan) this.fan.object.visible = on
    this.thruster.visible = on
  }
  setVector(yaw: number): void { if (this.thruster.visible) this.thruster.rotation.y = yaw }
  setThrottle(amount: number, running = true): void {
    // Zero throttle still idles outside a zorb; inside it the drive is completely quiet.
    const value = running ? .3 + Math.max(0, Math.min(1, amount)) * .7 : 0
    if (value === this.lastThrottle) return
    this.lastThrottle = value
    this.glow.emissiveIntensity = value * 2
    const glows = this.glowMeshes
    for (let i = 0; i < glows.length; i++) glows[i].userData.glow = value
  }
  setLights(on: boolean, braking: boolean, night = 1, fade?: number): void {
    const drlParam = Math.max(0, headlightDrl.value)
    if (on === this.lastLightOn && braking === this.lastLightBraking && night === this.lastLightNight && fade === this.lastLightFade && this.fold === this.lastLightFold && drlParam === this.lastLightDrl) return
    this.lastLightOn = on; this.lastLightBraking = braking; this.lastLightNight = night; this.lastLightFade = fade; this.lastLightFold = this.fold; this.lastLightDrl = drlParam
    // mergeStatic keeps references to emissive colours, so update colours, not copied scalars.
    // Always-on HDR DRL floor (~12.0 -> 3.6 exposed at 0.3 daylight exposure) clears the bloom
    // threshold in daylight and rises at night, while turning fully dark inside a Zorb (`on = false`).
    const level = fade === undefined ? night : fade
    const drl = 12 * drlParam
    const headStrength = on ? (drlParam > 0 ? drl + (15.5 - drl) * level : 3 * level) : 0
    if (this.fold <= 0) {
      this.head.emissive.set(0xe8f4ff).multiplyScalar(headStrength)
    } else {
      const sub = stage(this.fold, .55, 1)
      this.head.emissive.set(0xe8f4ff).lerp(this.aqua, sub).multiplyScalar(fade === undefined ? Math.max(headStrength, 12 * sub) : headStrength)
    }
    const dark = Math.max(night, level)
    this.tail.emissive.set(0xff1605).multiplyScalar(braking ? 14.5 : on ? 6.0 * (0.25 + 0.75 * dark) : 0.2)
  }
  triangles(): number {
    let n = 0
    this.object.traverse(o => { if (o instanceof T.Mesh) n += count(o.geometry) * (o instanceof T.InstancedMesh ? o.count : 1) })
    return n
  }
  dispose(): void {
    this.fan?.object.dispose()
    this.detach()
    this.foldBatch?.dispose()
    const geometries = new Set<T.BufferGeometry>(), materials = new Set(this.sources)
    this.object.traverse(o => { if (o instanceof T.Mesh) { geometries.add(o.geometry); for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m) } })
    // In game use the geometry belongs to the shared cache and outlives this craft.
    // Even in non-game builds, module-cached Torpedo fittings are shared across craft and must stay intact.
    if (!this.game) geometries.forEach(g => { if (!isSharedGeometry(g)) g.dispose() })
    materials.forEach(m => m.dispose())
  }
}
