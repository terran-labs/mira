/**
 * `generateCraft`: from options to a drawable craft with its anchors (#630).
 *
 * 1. Seeded draws pick the form and size (each from its own stream, so choosing a form or a
 *    scale by hand leaves the rest of the craft as the seed made it).
 * 2. The class builder writes metres into hull, trim and glow meshes and names its lights,
 *    emitter and veils.
 * 3. Everything is recentred on the hull's bounding box, the hull envelope is measured from
 *    the vertices, and the geometry is stored at unit size under a group scaled to metres.
 */
import * as THREE from 'three/webgpu'
import { archRng } from '../../architecture/grammar'
import { CLASS_BUILDERS, DETAIL, type VeilSpec } from './classes'
import { CraftMeshes, type MeshData, type V3 } from './mesh'
import { sharedMaterials, styleMaterials } from './styles'
import { ufoParams } from './params'
import {
  CRAFT_FORMS, CRAFT_SCALE_RANGE, type Craft, type CraftLight, type CraftOptions, type CraftPart,
  type CraftStyleId, type HullEnvelope, type Vec3,
} from './types'

function hashClass(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return h
}

/** Forms whose greatest extent is a spread of separate lights, not one body. */
const FORM_SCALE_RANGE: Readonly<Record<string, readonly [number, number]>> = {
  'orb:pair': [6, 160],
  'orb:formation': [40, 1200],
}

/** The form and size a seed would choose, without building anything. */
export function craftChoices(o: Pick<CraftOptions, 'classId' | 'seed' | 'form' | 'scale'>): { form: string; scale: number } {
  const forms = CRAFT_FORMS[o.classId]
  const formRng = archRng(Math.imul(o.seed | 0, 0x2c1b3c6d) ^ hashClass(o.classId) ^ 0x51ed)
  const drawn = forms[Math.floor(formRng() * forms.length) % forms.length]
  const form = o.form && forms.includes(o.form) ? o.form : drawn
  const [lo, hi] = FORM_SCALE_RANGE[o.classId + ':' + form] ?? CRAFT_SCALE_RANGE[o.classId]
  // Log-uniform, leaning small: most craft are modest; the enormous ones are rare.
  const sizeRng = archRng(Math.imul(o.seed | 0, 0x297a2d39) ^ hashClass(o.classId) ^ 0xa11ce)
  const u = sizeRng() ** 1.6
  const scale = o.scale !== undefined && o.scale > 0 && Number.isFinite(o.scale) ? o.scale : lo * (hi / lo) ** u
  return { form, scale }
}

interface Bounds { min: V3; max: V3 }
function boundsOf(meshes: MeshData[]): Bounds | undefined {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity]
  for (const m of meshes) for (let i = 0; i < m.positions.length; i += 3) for (let k = 0; k < 3; k++) {
    const v = m.positions[i + k]
    if (v < min[k]) min[k] = v
    if (v > max[k]) max[k] = v
  }
  return min[0] <= max[0] ? { min, max } : undefined
}

/** Measure the hull envelope from vertices in `count` horizontal slices. */
export function measureEnvelope(source: MeshData[], lights: readonly CraftLight[], count = 24): Omit<HullEnvelope, 'boundingRadius'> {
  const b = boundsOf(source)
  if (!b) {
    const y = lights.length ? lights.reduce((s, l) => s + l.position[1], 0) / lights.length : 0
    return { sections: [{ y, rx: 0, rz: 0 }, { y, rx: 0, rz: 0 }], bottomY: y, topY: y, crest: [[0, y, 0]] }
  }
  const y0 = b.min[1], y1 = b.max[1], span = Math.max(1e-6, y1 - y0)
  const rx = new Float64Array(count + 1), rz = new Float64Array(count + 1), seen = new Uint8Array(count + 1)
  const top: V3[] = []
  for (const m of source) for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2]
    const k = Math.round(((y - y0) / span) * count)
    rx[k] = Math.max(rx[k], Math.abs(x)); rz[k] = Math.max(rz[k], Math.abs(z)); seen[k] = 1
    if (y >= y1 - span * 0.04) top.push([x, y, z])
  }
  // Fill empty slices from their neighbours.
  for (let k = 0; k <= count; k++) if (!seen[k]) {
    let a = k - 1; while (a >= 0 && !seen[a]) a--
    let c = k + 1; while (c <= count && !seen[c]) c++
    const pa = a >= 0 ? a : c, pc = c <= count ? c : a
    const f = pc === pa ? 0 : (k - pa) / (pc - pa)
    rx[k] = rx[pa] + (rx[pc] - rx[pa]) * f; rz[k] = rz[pa] + (rz[pc] - rz[pa]) * f
  }
  const sections = Array.from({ length: count + 1 }, (_, k) => ({ y: y0 + (span * k) / count, rx: rx[k], rz: rz[k] }))
  // Spread up to eight crest points by farthest-point sampling.
  const crest: V3[] = []
  if (top.length) {
    crest.push(top.reduce((hi, p) => (p[1] > hi[1] ? p : hi), top[0]))
    while (crest.length < Math.min(8, top.length)) {
      let best = top[0], bestD = -1
      for (const p of top) {
        let d = Infinity
        for (const c of crest) d = Math.min(d, (p[0] - c[0]) ** 2 + (p[2] - c[2]) ** 2)
        if (d > bestD) { bestD = d; best = p }
      }
      if (bestD < span * span * 1e-6) break
      crest.push(best)
    }
  }
  return { sections, bottomY: y0, topY: y1, crest }
}

/** Radius of a hull envelope at height y, along a horizontal direction (dx, dz). */
export function envelopeRadiusAt(env: HullEnvelope, y: number, dx = 1, dz = 0): number {
  const s = env.sections
  if (y <= s[0].y || y >= s[s.length - 1].y) return 0
  let i = 1
  while (i < s.length - 1 && s[i].y < y) i++
  const a = s[i - 1], b = s[i]
  const f = (y - a.y) / Math.max(1e-9, b.y - a.y)
  const rx = a.rx + (b.rx - a.rx) * f, rz = a.rz + (b.rz - a.rz) * f
  const l = Math.hypot(dx, dz) || 1
  const ux = dx / l, uz = dz / l
  // Radius of the ellipse in that direction.
  return rx > 0 && rz > 0 ? 1 / Math.sqrt((ux / rx) ** 2 + (uz / rz) ** 2) : 0
}

function geometryOf(m: MeshData, inv: number, colour?: V3): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  const pos = new Float32Array(m.positions.length)
  for (let i = 0; i < pos.length; i++) pos[i] = m.positions[i] * inv
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m.normals), 3))
  if (colour) {
    const c = new Float32Array(pos.length)
    for (let i = 0; i < c.length; i += 3) { c[i] = colour[0]; c[i + 1] = colour[1]; c[i + 2] = colour[2] }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3))
    // Glow bodies carry a level per vertex so a light's own body dims with its halo.
    g.setAttribute('aLevel', new THREE.BufferAttribute(new Float32Array(pos.length / 3).fill(1), 1).setUsage(THREE.DynamicDrawUsage))
  }
  const vertexCount = pos.length / 3
  g.setIndex(vertexCount > 65535 ? new THREE.BufferAttribute(new Uint32Array(m.indices), 1) : new THREE.BufferAttribute(new Uint16Array(m.indices), 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/** Halo sprites for every light, in unit space. */
function haloMesh(lights: readonly CraftLight[], inv: number): THREE.Mesh | undefined {
  if (!lights.length) return
  const plane = new THREE.PlaneGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  const a = new Float32Array(lights.length * 4), t = new Float32Array(lights.length * 4)
  lights.forEach((l, i) => {
    a.set([l.position[0] * inv, l.position[1] * inv, l.position[2] * inv, l.size * inv * 2], i * 4)
    t.set([l.colour[0], l.colour[1], l.colour[2], l.phase], i * 4)
  })
  g.setAttribute('aLight', new THREE.InstancedBufferAttribute(a, 4))
  g.setAttribute('aTint', new THREE.InstancedBufferAttribute(t, 4))
  g.setAttribute('aLevel', new THREE.InstancedBufferAttribute(new Float32Array(lights.length).fill(1), 1).setUsage(THREE.DynamicDrawUsage))
  ;(g.getAttribute('aLight') as THREE.InstancedBufferAttribute).setUsage(THREE.DynamicDrawUsage)
  g.instanceCount = lights.length
  const mesh = new THREE.Mesh(g, sharedMaterials().halo)
  mesh.frustumCulled = false
  mesh.renderOrder = 3
  return mesh
}

function veilMesh(v: VeilSpec, inv: number, seed: number): THREE.Mesh {
  const shared = sharedMaterials()
  const paint = (g: THREE.BufferGeometry) => {
    const n = g.getAttribute('position').count
    const c = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) c.set(v.colour, i * 3)
    g.setAttribute('color', new THREE.BufferAttribute(c, 3))
    return g
  }
  if (v.kind === 'aura') {
    const mesh = new THREE.Mesh(paint(new THREE.SphereGeometry(1, 48, 24)), shared.aura)
    mesh.scale.set(v.radii[0] * inv, v.radii[1] * inv, v.radii[2] * inv)
    mesh.position.set(v.centre[0] * inv, v.centre[1] * inv, v.centre[2] * inv)
    mesh.renderOrder = 2
    return mesh
  }
  if (v.kind === 'disc') {
    const mesh = new THREE.Mesh(paint(new THREE.CircleGeometry(1, 96)), shared.disc)
    mesh.scale.setScalar(v.radius * inv)
    mesh.position.set(v.centre[0] * inv, v.centre[1] * inv, v.centre[2] * inv)
    mesh.lookAt(new THREE.Vector3(...v.normal).add(mesh.position))
    mesh.renderOrder = 2
    return mesh
  }
  // A cloud bank: puffs in a thick torus round the rim, thinner over the top.
  const rng = archRng(seed ^ 0xc10d)
  const plane = new THREE.PlaneGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  const puff = new Float32Array(v.count * 4), seeds = new Float32Array(v.count * 4)
  for (let i = 0; i < v.count; i++) {
    const a = rng() * Math.PI * 2
    const rim = rng() < 0.75
    const r = rim ? v.radius * (0.78 + rng() * 0.4) : v.radius * Math.sqrt(rng()) * 0.8
    const y = rim ? (rng() - 0.6) * v.height : v.height * (0.15 + rng() * 0.35)
    // Fewer puffs at the far levels, each larger in proportion, so the bank keeps its cover.
    const grow = Math.sqrt(220 / Math.max(1, v.count))
    puff.set([Math.cos(a) * r * inv, y * inv, Math.sin(a) * r * inv, v.radius * (0.26 + rng() * 0.22) * grow * inv], i * 4)
    seeds.set([rng(), rng(), rng(), y < 0 ? 1 : 0.2], i * 4)
  }
  g.setAttribute('aPuff', new THREE.InstancedBufferAttribute(puff, 4))
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4))
  const tint = new Float32Array(g.getAttribute('position').count * 3)
  for (let i = 0; i < tint.length; i += 3) tint.set(v.colour, i)
  g.setAttribute('color', new THREE.BufferAttribute(tint, 3))
  g.instanceCount = v.count
  const mesh = new THREE.Mesh(g, shared.cloud)
  mesh.frustumCulled = false
  mesh.renderOrder = 4
  return mesh
}

export function generateCraft(options: CraftOptions): Craft {
  const { classId } = options
  const seed = options.seed | 0
  const lod = options.lod ?? 0
  let style: CraftStyleId = options.style ?? 'obsidian-mirror'
  const { form, scale } = craftChoices(options)
  const rng = archRng(Math.imul(seed, 0x9e3779b1) ^ hashClass(classId))
  const meshes = new CraftMeshes()
  const result = CLASS_BUILDERS[classId](meshes, rng, form, scale, DETAIL[lod])

  // Recentre on the bounding box of everything solid (lights alone for an orb formation), and
  // size it so its greatest extent is exactly `scale`: builders draw proportions, and a few
  // forms (an orb with satellites, a bipyramid) reach past the size they were asked for.
  const solid = [meshes.parts.hull, meshes.parts.trim, meshes.parts.glow]
  const b = boundsOf(solid)
  const centre: V3 = b ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2] : [0, 0, 0]
  const extent = b ? Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : 0
  const fit = extent > 0 && Number.isFinite(extent) ? scale / extent : 1
  const shift = (p: Vec3): V3 => [(p[0] - centre[0]) * fit, (p[1] - centre[1]) * fit, (p[2] - centre[2]) * fit]
  for (const m of solid) for (let i = 0; i < m.positions.length; i += 3) {
    m.positions[i] = (m.positions[i] - centre[0]) * fit
    m.positions[i + 1] = (m.positions[i + 1] - centre[1]) * fit
    m.positions[i + 2] = (m.positions[i + 2] - centre[2]) * fit
  }
  const lights: CraftLight[] = result.lights.map(l => ({ ...l, position: shift(l.position), size: l.size * fit }))
  const veils: VeilSpec[] = result.veils.map(v => {
    if (v.kind === 'aura') return { ...v, centre: shift(v.centre), radii: [v.radii[0] * fit, v.radii[1] * fit, v.radii[2] * fit] as V3 }
    if (v.kind === 'disc') return { ...v, centre: shift(v.centre), radius: v.radius * fit }
    return { ...v, centre: shift(v.centre), radius: v.radius * fit, height: v.height * fit }
  })

  // The envelope comes from the hull and its second surface; an orb's body is its glow.
  const bodies = [meshes.parts.hull, meshes.parts.trim].filter(m => m.positions.length)
  const env = measureEnvelope(bodies.length ? bodies : [meshes.parts.glow], lights)
  let boundingRadius = 0
  for (const m of solid) for (let i = 0; i < m.positions.length; i += 3) boundingRadius = Math.max(boundingRadius, Math.hypot(m.positions[i], m.positions[i + 1], m.positions[i + 2]))
  // Halos reach the slider's largest setting, so the radius holds whatever it is set to and
  // the anchors stay a pure function of the options.
  const haloReach = ufoParams.haloReach.param.def.max ?? 14
  for (const l of lights) boundingRadius = Math.max(boundingRadius, Math.hypot(...l.position) + l.size * haloReach)
  for (const v of veils) {
    const reach = v.kind === 'aura' ? Math.max(...v.radii) : v.kind === 'disc' ? v.radius : v.radius * 1.5
    boundingRadius = Math.max(boundingRadius, Math.hypot(...v.centre) + reach)
  }
  const hullEnvelope: HullEnvelope = { ...env, boundingRadius }
  const hb = boundsOf(bodies.length ? bodies : [meshes.parts.glow])
  const centreOfLift: V3 = hb ? [(hb.min[0] + hb.max[0]) / 2, (hb.min[1] + hb.max[1]) / 2, (hb.min[2] + hb.max[2]) / 2] : [0, 0, 0]
  const emitter = result.emitter
    ? { position: shift(result.emitter.position), normal: result.emitter.normal, radius: result.emitter.radius * fit }
    : { position: [centreOfLift[0], env.bottomY, centreOfLift[2]] as Vec3, normal: [0, -1, 0] as Vec3, radius: scale * 0.1 }

  // Three objects at unit size under a group scaled to metres.
  const inv = 1 / scale
  const object = new THREE.Group()
  object.name = `ufo-${classId}-${form}-${seed}`
  const body = new THREE.Group()
  body.scale.setScalar(scale)
  object.add(body)
  const parts: CraftPart[] = []
  const shared = sharedMaterials()
  const surfaceFor = (role: 'hull' | 'trim') => role === 'trim' && classId === 'cube-sphere' ? shared.shell : styleMaterials(style).hull
  let swayBase: Float32Array | undefined
  let swayMesh: THREE.Mesh | undefined
  for (const role of ['hull', 'trim', 'glow'] as const) {
    const data = meshes.parts[role]
    if (!data.indices.length) continue
    const g = geometryOf(data, inv, role === 'glow' ? result.glowColour : undefined)
    const mesh = new THREE.Mesh(g, role === 'glow' ? shared.glow : surfaceFor(role))
    mesh.name = `${object.name}-${role}`
    mesh.castShadow = role === 'hull'
    mesh.receiveShadow = role === 'hull'
    if (role === 'trim' && classId === 'cube-sphere') mesh.renderOrder = 1
    body.add(mesh)
    parts.push({ role, mesh })
    if (data.sway.length) {
      swayBase = (g.getAttribute('position').array as Float32Array).slice()
      swayMesh = mesh
    }
  }
  const halo = haloMesh(lights, inv)
  if (halo) { body.add(halo); parts.push({ role: 'halo', mesh: halo }) }
  for (const v of veils) {
    const mesh = veilMesh(v, inv, seed)
    body.add(mesh)
    parts.push({ role: 'veil', mesh })
  }
  const swayAlong = meshes.parts.trim.sway

  // Hooks for motion: presence, per-light levels and formation morph. All write values that
  // shaders read per object or per instance; none builds a material or pipeline.
  const glowPart = parts.find(p => p.role === 'glow')
  const glowLevel = glowPart?.mesh.geometry.getAttribute('aLevel') as THREE.BufferAttribute | undefined
  const glowPos = glowPart?.mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  const glowBase = glowPos ? (glowPos.array as Float32Array).slice() : undefined
  const haloGeo = halo?.geometry
  const haloLight = haloGeo?.getAttribute('aLight') as THREE.InstancedBufferAttribute | undefined
  const haloLevel = haloGeo?.getAttribute('aLevel') as THREE.InstancedBufferAttribute | undefined
  const haloBase = haloLight ? (haloLight.array as Float32Array).slice() : undefined
  const lightBodies = result.lightBodies ?? []
  const formationA = lights.map(l => l.position)
  const formationB = result.formationB?.map(p => shift(p))

  let clock = 0
  const spinAxis = result.spin ? new THREE.Vector3(...result.spin.axis).normalize() : undefined
  const spinPart = result.spin ? parts.find(p => p.role === result.spin!.role) : undefined
  const triangles = meshes.triangles()

  return {
    classId, seed, style, lod, scale, form, variant: result.variant, object, parts, triangles,
    anchors: { centreOfLift, undersideEmitter: emitter, lights, hullEnvelope },
    setPresence(presence, dissolve, glow) {
      for (const p of parts) Object.assign(p.mesh.userData, { ufoPresence: presence, ufoDissolve: dissolve, ufoGlow: glow })
    },
    setLightLevels(levels) {
      if (haloLevel) {
        const a = haloLevel.array as Float32Array
        for (let i = 0; i < a.length; i++) { const v = levels[i]; a[i] = Number.isFinite(v) ? Math.max(0, v) : 1 }
        haloLevel.needsUpdate = true
      }
      if (glowLevel && lightBodies.length) {
        const a = glowLevel.array as Float32Array
        for (const [li, start, end] of lightBodies) { const v = levels[li]; a.fill(Number.isFinite(v) ? Math.max(0, v) : 1, start, end) }
        glowLevel.needsUpdate = true
      }
    },
    setFormation(morph) {
      if (!formationB || !haloLight || !haloBase) return
      const m = Math.min(1, Math.max(0, morph))
      const n = lights.length
      const hp = haloLight.array as Float32Array
      const gp = glowPos?.array as Float32Array | undefined
      for (let i = 0; i < n; i++) {
        // Each member moves on its own beat, rising a little as it goes.
        const lag = (i / Math.max(1, n - 1)) * 0.35
        const u = Math.min(1, Math.max(0, (m - lag) / 0.65))
        const e = u * u * (3 - 2 * u)
        const a = formationA[i], b = formationB[i]
        const dx = (b[0] - a[0]) * e, dy = (b[1] - a[1]) * e + Math.sin(e * Math.PI) * scale * 0.04, dz = (b[2] - a[2]) * e
        hp[i * 4] = haloBase[i * 4] + dx * inv; hp[i * 4 + 1] = haloBase[i * 4 + 1] + dy * inv; hp[i * 4 + 2] = haloBase[i * 4 + 2] + dz * inv
        const body = lightBodies.find(x => x[0] === i)
        if (gp && glowBase && body) for (let v = body[1]; v < body[2]; v++) {
          gp[v * 3] = glowBase[v * 3] + dx * inv; gp[v * 3 + 1] = glowBase[v * 3 + 1] + dy * inv; gp[v * 3 + 2] = glowBase[v * 3 + 2] + dz * inv
        }
      }
      haloLight.needsUpdate = true
      if (glowPos) { glowPos.needsUpdate = true; glowPart!.mesh.geometry.computeBoundingSphere() }
    },
    setStyle(next) {
      style = next
      ;(this as { style: CraftStyleId }).style = next
      for (const p of parts) if (p.role === 'hull' || (p.role === 'trim' && classId !== 'cube-sphere')) p.mesh.material = styleMaterials(next).hull
    },
    update(dt) {
      clock += dt
      if (spinAxis && spinPart && result.spin) spinPart.mesh.rotateOnAxis(spinAxis, result.spin.rate * dt)
      if (swayBase && swayMesh) {
        const attr = swayMesh.geometry.getAttribute('position') as THREE.BufferAttribute
        const arr = attr.array as Float32Array
        const amp = 0.05 * ufoParams.tendrilSway.param.value
        for (let i = 0, v = 0; i < arr.length; i += 3, v++) {
          const s = swayAlong[v] * swayAlong[v]
          const ph = swayBase[i + 1] * 9 + swayBase[i] * 3
          arr[i] = swayBase[i] + Math.sin(clock * 0.55 + ph) * amp * s
          arr[i + 2] = swayBase[i + 2] + Math.cos(clock * 0.43 + ph * 1.3) * amp * s
        }
        attr.needsUpdate = true
      }
    },
    dispose() {
      for (const p of parts) p.mesh.geometry.dispose()
      object.removeFromParent()
    },
  }
}
