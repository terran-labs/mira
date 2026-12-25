/**
 * The glass of a Chime ash plate and the ash on it (issue 1095): generated shapes, three looks.
 *
 * A plate is a square of blown glass with rounded corners and a rolled rim that keeps the ash on,
 * leaning on one thick foot of the same glass, matte, that spreads on the ground under its front
 * lip. Smooth everywhere: no facet, no loaded mesh, no texture. Plate and foot are one draw.
 *
 * The ash is drawn twice over. The plate's own shader carries a fine floor of it, computed from
 * the figure (figure.ts) in every pixel, so the sign reads from any distance and at every quality
 * level. Near the camera a second draw adds grains: soft round flecks lying on the glass, each
 * creeping from where it lay to where the new note leaves it still.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, clamp, cos, exp, float, max, mix, normalView, positionGeometry, positionViewDirection, pow, sin, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { ASH_REACH, PLATE_ROUNDING } from './figure'
import { GRAIN_MAX } from './params'
import { PLATE_HALF } from './sites'

type N = any // TSL node

export { PLATE_HALF }
/** Height above the ground of the point the plate leans about. */
export const PIVOT_HEIGHT = 0.55
/** Height of the plate's top face above the joint, along the plate's own up. */
export const PLATE_RISE = 0.22
/** Thickness of the glass at the plate's middle, for its collider. */
export const PLATE_THICK = 0.12
/** The foot as a cylinder, for its collider: radius, height, and how far forward it stands. */
export const FOOT = { radius: 0.5, height: 0.42, forward: 0.4 } as const
/** Texture coordinates that mean "not the ash face": the rolled rim, then the underside and the foot. */
const RIM = 2, UNDER = 4
/** Rings of the section that are the rolled rim, which alone carries the ember. */
const RIM_RINGS = { near: 11, far: 2 } as const
/** Ash on a silent plate, as a share of a full line's cover. */
const LOOSE_COVER = 0.3
/** The drift clock wraps every CLOCK_WRAP seconds; every drift rate is a whole number of turns in that time, so the wrap is seamless. */
const CLOCK_WRAP = 4096
const TURN = (Math.PI * 2) / CLOCK_WRAP
/** How narrowly the plate's own ash keeps to the still lines. */
const LINE_SHARPNESS = 110

export type PlateDetail = 'near' | 'far'

/**
 * What one plate's draws read each frame, kept on `userData.chime` of its meshes. The materials
 * are shared: these are the only things that differ between plates, so one shader serves all.
 */
export interface PlateDraw {
  /** Sixteen: the figure the ash is leaving (four notes' resonances, then their weights) and the one it is gathering into. */
  figures: THREE.Vector4[]
  /** Floor blend 0..1 from the old figure to the new; whether the old and the new have notes; the grains' fade with distance. */
  meta: THREE.Vector4
  /** Seconds since the note changed; how loose the grains were and are becoming; a grain's size in metres. */
  grain: THREE.Vector4
}

export function createPlateDraw(): PlateDraw {
  return {
    figures: Array.from({ length: 16 }, () => new THREE.Vector4()),
    meta: new THREE.Vector4(1, 0, 0, 1),
    grain: new THREE.Vector4(100, 1, 1, 0.022),
  }
}

function outline(theta: number): number {
  const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta))
  return PLATE_HALF / Math.pow(Math.pow(c, PLATE_ROUNDING) + Math.pow(s, PLATE_ROUNDING), 1 / PLATE_ROUNDING)
}

/** The slab's section from its middle out over the rim and back underneath: share of the outline, metres above the top face. */
const SLAB_NEAR: readonly (readonly [number, number])[] = [
  [0.25, 0], [0.5, 0], [0.75, 0], [0.9, 0],
  [0.92, 0.003], [0.94, 0.01], [0.96, 0.018], [0.98, 0.022], [0.995, 0.014], [1, -0.004], [0.99, -0.028], [0.95, -0.046],
  [0.8, -0.072], [0.5, -0.1], [0.2, -0.114],
]
const SLAB_FAR: readonly (readonly [number, number])[] = [[0.93, 0], [1, 0.006], [0.95, -0.046], [0.5, -0.1]]
/** Rings of the section that are the ash face. */
const FACE_RINGS = { near: 7, far: 1 } as const

interface Soup { position: number[]; normal: number[]; uv: number[]; index: number[] }

/**
 * How far this plate's edge strays from the true rounded square at `theta`, as a share of its
 * size: poured by hand, no two alike. Only the rim strays; the ash face keeps its measure.
 */
function pour(theta: number, variant: number): number {
  const a = variant * 2.399, b = variant * 4.113 + 1, c = variant * 1.337 + 2
  return 0.014 * Math.sin(2 * theta + a) + 0.012 * Math.sin(3 * theta + b) + 0.007 * Math.sin(5 * theta + c)
}

function appendSlab(soup: Soup, detail: PlateDetail, variant: number, place: (v: THREE.Vector3, normal: boolean) => void): void {
  const rings = detail === 'near' ? SLAB_NEAR : SLAB_FAR, segments = detail === 'near' ? 84 : 20
  const face = FACE_RINGS[detail]
  const last = rings.length - 1
  const pos: number[] = [0, 0, 0], uvs: number[] = [0, 0], idx: number[] = []
  for (let i = 0; i < rings.length; i++) {
    for (let j = 0; j < segments; j++) {
      // Closer together round the corners, where the outline turns, so none shows a straight edge.
      const t = (j / segments) * Math.PI * 2, theta = t + 0.15 * Math.sin(4 * t), size = outline(theta), share = rings[i][0]
      const r = size * share, edge = i > last - 3 ? 0 : Math.max(0, (share - 0.9) / 0.1)
      const out = size * pour(theta, variant) * edge
      const x = Math.cos(theta) * r, z = Math.sin(theta) * r
      pos.push(x + Math.cos(theta) * out, rings[i][1], z + Math.sin(theta) * out)
      if (i < face) uvs.push(x / PLATE_HALF, z / PLATE_HALF)
      else uvs.push(...(i < RIM_RINGS[detail] ? [RIM, RIM] : [UNDER, UNDER]))
    }
  }
  pos.push(0, rings[last][1] - 0.004, 0)
  uvs.push(UNDER, UNDER)
  const under = 1 + rings.length * segments
  const at = (i: number, j: number) => 1 + i * segments + (j % segments)
  for (let j = 0; j < segments; j++) {
    idx.push(0, at(0, j + 1), at(0, j))
    for (let i = 0; i < last; i++) {
      idx.push(at(i, j), at(i, j + 1), at(i + 1, j))
      idx.push(at(i, j + 1), at(i + 1, j + 1), at(i + 1, j))
    }
    idx.push(at(last, j), at(last, j + 1), under)
  }
  const slab = new THREE.BufferGeometry()
  slab.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  slab.setIndex(idx)
  slab.computeVertexNormals()
  const normals = slab.getAttribute('normal')
  const base = soup.position.length / 3, v = new THREE.Vector3()
  for (let i = 0; i < pos.length / 3; i++) {
    place(v.set(pos[i * 3], pos[i * 3 + 1] + PLATE_RISE, pos[i * 3 + 2]), false)
    soup.position.push(v.x, v.y, v.z)
    place(v.set(normals.getX(i), normals.getY(i), normals.getZ(i)), true)
    soup.normal.push(v.x, v.y, v.z)
    soup.uv.push(uvs[i * 2], uvs[i * 2 + 1])
  }
  for (const i of idx) soup.index.push(base + i)
  slab.dispose()
}

/**
 * The foot: one thick pour of the plate's glass. It spreads on the ground under the front lip,
 * where a driver sees it, gathers as it rises and meets the plate's underside on the plate's own
 * slope. A skirt goes on down below the ground, so no gap shows where the ground falls away.
 */
function appendFoot(soup: Soup, detail: PlateDetail, lean: (v: THREE.Vector3, normal: boolean) => void): void {
  const levels = detail === 'near' ? 14 : 4, segments = detail === 'near' ? 36 : 12
  const pos: number[] = [], idx: number[] = [], top = new THREE.Vector3()
  for (let i = 0; i <= levels; i++) {
    // The first ring is the skirt's, straight below the second.
    const t = Math.max(0, i - 1) / (levels - 1), gather = 1 - Math.pow(1 - t, 1.4), waist = 1 - 0.16 * Math.sin(Math.PI * gather)
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2, c = Math.cos(theta), s = Math.sin(theta)
      // Slow lumps, as thick glass sags while it cools; gone where it joins the plate.
      const lump = 1 + (0.07 * Math.sin(3 * theta + 2.6 * t + 0.7) + 0.045 * Math.sin(5 * theta - 3.4 * t)) * (1 - t * t)
      lean(top.set(0.52 * c, PLATE_RISE - 0.075, 0.08 + 0.46 * s), false)
      const x = 0.74 * c + (top.x - 0.74 * c) * gather
      const centre = 0.68 + (0.1 - 0.68) * gather, z = 0.68 + 0.74 * s + (top.z - 0.68 - 0.74 * s) * gather
      pos.push(x * waist * lump, i === 0 ? -0.35 : top.y * t, centre + (z - centre) * waist * lump)
    }
  }
  for (let i = 0; i < levels; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * segments + j, b = i * segments + (j + 1) % segments
      idx.push(a, a + segments, b, b, a + segments, b + segments)
    }
  }
  const foot = new THREE.BufferGeometry()
  foot.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  foot.setIndex(idx)
  foot.computeVertexNormals()
  const normals = foot.getAttribute('normal'), base = soup.position.length / 3
  for (let i = 0; i < pos.length / 3; i++) {
    soup.position.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2])
    soup.normal.push(normals.getX(i), normals.getY(i), normals.getZ(i))
    soup.uv.push(UNDER, UNDER)
  }
  for (const i of idx) soup.index.push(base + i)
  foot.dispose()
}

/**
 * A plate on its stand, standing on y = 0 and leaning `tilt` radians toward +z. `near` is the
 * full shape; `far` is a separate, plainer one for distance (a discrete level, not a thinning).
 * `variant` is any number: it gives the poured edge its own shape.
 */
export function buildPlateGeometry(detail: PlateDetail, tilt: number, variant = 0): THREE.BufferGeometry {
  const a = Number.isFinite(tilt) ? tilt : 0, ca = Math.cos(a), sa = Math.sin(a)
  const leaning = (v: THREE.Vector3, normal: boolean): void => {
    const y = v.y * ca - v.z * sa, z = v.y * sa + v.z * ca
    v.y = normal ? y : y + PIVOT_HEIGHT
    v.z = z
  }
  const soup: Soup = { position: [], normal: [], uv: [], index: [] }
  appendFoot(soup, detail, leaning)
  // The slab last: see-through glass is drawn in this order, so the foot shows through the plate from above.
  appendSlab(soup, detail, variant, leaning)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(soup.position, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(soup.normal, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(soup.uv, 2))
  geometry.setIndex(soup.index)
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** One plate's grains: a small flat quad drawn once a grain, with buffers long enough for any level. */
export function buildGrainGeometry(): THREE.InstancedBufferGeometry {
  const quad = new THREE.PlaneGeometry(1, 1)
  quad.rotateX(-Math.PI / 2)
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setAttribute('position', quad.getAttribute('position'))
  geometry.setAttribute('normal', quad.getAttribute('normal'))
  geometry.setAttribute('uv', quad.getAttribute('uv'))
  geometry.setIndex(quad.getIndex())
  const fromTo = new THREE.InstancedBufferAttribute(new Float32Array(GRAIN_MAX * 4), 4)
  const seed = new THREE.InstancedBufferAttribute(new Float32Array(GRAIN_MAX * 4), 4)
  geometry.setAttribute('aChimeFromTo', fromTo)
  geometry.setAttribute('aChimeSeed', seed)
  geometry.instanceCount = 0
  // The grains keep to the plate: a fixed box in the plate's own frame.
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-PLATE_HALF, 0, -PLATE_HALF), new THREE.Vector3(PLATE_HALF, PLATE_RISE + 0.1, PLATE_HALF))
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, PLATE_RISE, 0), PLATE_HALF * 1.5)
  return geometry
}

interface GlassLook {
  glass: [number, number, number]; rough: number; ash: [number, number, number]; clear: boolean
  /** The light in the rolled rim and, at `face` of its strength, under the ash. */
  glow: [number, number, number]; face: number
  /** The ember light the ash itself holds, so a sign reads pale on dark glass by night as by day. */
  ember: [number, number, number]
}

/** The three looks offered to the owner (chime.plateLook). */
export const GLASS_LOOKS: readonly GlassLook[] = [
  // 1 Black obsidian over ember light.
  { glass: [0.012, 0.012, 0.018], rough: 0.07, glow: [1, 0.3, 0.05], face: 0, ash: [0.46, 0.45, 0.43], ember: [0.1, 0.062, 0.036], clear: false },
  // 2 Smoked see-through glass with magenta veins.
  { glass: [0.02, 0.012, 0.028], rough: 0.05, glow: [1, 0.1, 0.5], face: 0, ash: [0.46, 0.45, 0.43], ember: [0.1, 0.066, 0.07], clear: true },
  // 3 Milky opal: pale glass, so its ash is dark.
  { glass: [0.62, 0.6, 0.56], rough: 0.3, glow: [0.7, 0.5, 0.34], face: 0.07, ash: [0.07, 0.065, 0.06], ember: [0, 0, 0], clear: false },
]

export function glassLook(look: number): GlassLook {
  const i = Number.isFinite(look) ? Math.round(look) - 1 : 0
  return GLASS_LOOKS[Math.min(GLASS_LOOKS.length - 1, Math.max(0, i))]
}

export interface ChimeLook {
  readonly plate: THREE.MeshStandardNodeMaterial
  readonly grains: THREE.MeshStandardNodeMaterial
  /** True when the glass is see-through: its draws take part in the water's draw order. */
  readonly clear: boolean
  /** The light inside the glass (chime.glow), and a slow clock for the loose ash's drift. */
  setFrame(glow: number, seconds: number): void
  dispose(): void
}

/**
 * The two materials every plate shares. `curved` bends them with the planet, as all world
 * scenery is; the laboratory's stage is flat.
 */
export function createChimeLook(look: number, curved: boolean): ChimeLook {
  const spec = glassLook(look)
  const glow = uniform(1), clock = uniform(0)
  const draw = (object: N): PlateDraw | undefined => object?.userData?.chime as PlateDraw | undefined
  const figures: N[] = Array.from({ length: 16 }, (_, i) =>
    uniform(new THREE.Vector4()).onObjectUpdate(({ object }: N) => draw(object)?.figures[i]))
  const meta: N = uniform(new THREE.Vector4(1, 0, 0, 1)).onObjectUpdate(({ object }: N) => draw(object)?.meta)
  const grain: N = uniform(new THREE.Vector4(100, 1, 1, 0.022)).onObjectUpdate(({ object }: N) => draw(object)?.grain)

  // How much ash the figure starting at `base` leaves at q (the plate's unit square times pi).
  const cover = (q: N, base: number, has: N): N => {
    let moved: N = float(0)
    for (let i = 0; i < 4; i++) {
      const nm = figures[base + i], cw = figures[base + 4 + i]
      const first = cos(nm.x.mul(q.x)).mul(cos(nm.y.mul(q.y))).add(cw.z.mul(cos(nm.y.mul(q.x))).mul(cos(nm.x.mul(q.y))))
      const second = cos(nm.z.mul(q.x)).mul(cos(nm.w.mul(q.y))).add(cw.w.mul(cos(nm.w.mul(q.x))).mul(cos(nm.z.mul(q.y))))
      moved = moved.add(cw.x.mul(first)).add(cw.y.mul(second))
    }
    return mix(float(LOOSE_COVER), exp(moved.mul(moved).mul(-LINE_SHARPNESS)), has)
  }

  const plate = new THREE.MeshStandardNodeMaterial({ roughness: spec.rough, metalness: 0 })
  plate.name = 'Chime ash plate'
  const p = uv() as N
  const ash = Fn(() => {
    const amount = float(0).toVar()
    const r = pow(pow(abs(p.x), PLATE_ROUNDING).add(pow(abs(p.y), PLATE_ROUNDING)), 1 / PLATE_ROUNDING).toVar()
    If(r.lessThan(0.96), () => {
      const q = p.mul(0.5).add(0.5).mul(Math.PI).toVar()
      const lines = mix(cover(q, 0, meta.y), cover(q, 8, meta.z), meta.x)
      // Ash is not paint: two scales of grain break the cover up.
      const speck = fastNoise3(vec3(p.x.mul(150), p.y.mul(150), 3.7)).mul(0.5).add(0.5)
      const drift = fastNoise3(vec3(p.x.mul(31), p.y.mul(31), 9.1)).mul(0.5).add(0.5)
      const inside = float(1).sub(smoothstep(ASH_REACH - 0.04, ASH_REACH + 0.05, r))
      amount.assign(clamp(lines.mul(speck.mul(speck).mul(1.1).add(drift.mul(0.25)).add(0.2)).mul(inside), 0, 1))
    })
    return amount
  })().toVar()
  // The glass keeps its own colour at every hour: the rolled rim alone holds an ember, a thin even
  // line of it. The face is dark, so the ash is the brightest thing on it; the foot is matte.
  const faceRadius = pow(pow(abs(p.x), PLATE_ROUNDING).add(pow(abs(p.y), PLATE_ROUNDING)), 1 / PLATE_ROUNDING)
  const under = smoothstep(2.4, 3.2, faceRadius), rolled = smoothstep(0.96, 1.5, faceRadius).mul(float(1).sub(under))
  const facing = clamp((normalView as N).dot(positionViewDirection), 0, 1)
  const rim = pow(float(1).sub(facing), 3)
  const glassColour = vec3(...spec.glass), ashColour = vec3(...spec.ash), glowColour = vec3(...spec.glow), ember = vec3(...spec.ember)
  plate.colorNode = mix(glassColour, ashColour, ash)
  plate.roughnessNode = mix(mix(float(spec.rough), float(0.82), under), float(0.95), ash)
  const light = mix(mix(float(spec.face), float(0.07), rolled), float(spec.face), under)
  plate.emissiveNode = mix(glowColour.mul(light), ember, ash).mul(glow)
  if (spec.clear) {
    plate.transparent = true
    plate.depthWrite = false
    // Clear face on, darker toward its edges as real glass is; ash is never see-through.
    plate.opacityNode = max(ash, mix(float(0.5), float(0.94), rim))
  }
  if (curved) applyCurve(plate)

  const grains = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0, transparent: true, depthWrite: false })
  grains.name = 'Chime ash grains'
  const fromTo = attribute('aChimeFromTo', 'vec4') as N, seed = attribute('aChimeSeed', 'vec4') as N
  // Each grain starts after its own delay and takes its own time: the loudest glass clears first.
  const k0 = clamp(grain.x.sub(seed.y).div(seed.z), 0, 1)
  const k = k0.mul(k0).mul(float(3).sub(k0.mul(2)))
  const loose = mix(grain.y, grain.z, k)
  const phase = seed.x.mul(6.283)
  // Loose ash drifts a little where it lies; ash on the move shivers with the glass.
  const wander = vec2(sin(clock.mul(202 * TURN).add(phase)), cos(clock.mul(150 * TURN).add(phase.mul(1.7)))).mul(loose).mul(0.01)
  const shiver = vec2(sin(clock.mul(24120 * TURN).add(phase.mul(3))), cos(clock.mul(26728 * TURN).add(phase.mul(5)))).mul(k.mul(float(1).sub(k))).mul(0.012)
  const where = mix(fromTo.xy, fromTo.zw, k).add(wander).add(shiver)
  const size = grain.w.mul(seed.w.mul(0.8).add(0.6))
  const corner = positionGeometry as N
  grains.positionNode = vec3(
    where.x.mul(PLATE_HALF).add(corner.x.mul(size)),
    seed.x.mul(0.004).add(PLATE_RISE + 0.003),
    where.y.mul(PLATE_HALF).add(corner.z.mul(size)),
  )
  // A soft round fleck that is gone before its quad's edge: no hard edge, no cut-out.
  const c = (uv() as N).sub(0.5).mul(2)
  const soft = clamp(float(1).sub(c.dot(c)), 0, 1)
  grains.colorNode = ashColour.mul(seed.w.mul(0.35).add(0.95))
  grains.emissiveNode = ember.mul(seed.w.mul(0.5).add(0.75)).mul(glow)
  grains.opacityNode = soft.mul(soft).mul(0.9).mul(meta.w)
  if (curved) applyCurve(grains)

  return {
    plate, grains, clear: spec.clear,
    setFrame(amount: number, seconds: number): void {
      glow.value = Number.isFinite(amount) ? Math.max(0, amount) : 1
      // Wrapped so the shader's single precision keeps the drift smooth after hours in a room.
      clock.value = Number.isFinite(seconds) ? ((seconds % CLOCK_WRAP) + CLOCK_WRAP) % CLOCK_WRAP : 0
    },
    dispose(): void { plate.dispose(); grains.dispose() },
  }
}
