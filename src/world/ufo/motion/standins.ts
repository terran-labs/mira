/**
 * The craft the motion, behaviour and tractor studies show. On the UFO Studies page they are
 * real generated craft: the page installs `generateCraft` through `setCraftFactory`
 * (src/dev/theLab/ufoStudiesCraft.ts). Without it, plain stand-in shapes keep the studies
 * working: a saucer, an orb of light, a pyramid, a tall curved shell, a capsule and lights in
 * formation, each with the same hooks as a Craft (presence, dissolve and glow as TSL uniforms,
 * light levels, formation).
 */
import * as THREE from 'three/webgpu'
import { abs, cameraPosition, color, exp, float, mx_noise_float, normalWorld, positionLocal, positionWorld, pow, smoothstep, uniform, uv } from 'three/tsl'
import type { CraftAnchors, CraftClassId, CraftLight, CraftLike, CraftStyleId, Vec3 } from './contract'
import { formationSlots } from '../encounter/behaviours'
import type { UFloat } from './fx'

/**
 * The craft a study can show, by the generator's own class names (src/world/ufo/craft/types.ts).
 * Each names a class, a form, a size and a style; `ufoStudiesCraft.ts` on the page builds the
 * real craft from this, and `makeStandIn` draws the nearest plain shape when it is absent.
 */
export const CRAFT_CHOICES = {
  orb: { classId: 'orb', form: 'single', scale: 3, style: 'pure-light', label: 'Orb of light (3 m)' },
  formation: { classId: 'orb', form: 'formation', scale: 40, style: 'pure-light', label: 'Lights in formation (40 m)' },
  saucer: { classId: 'saucer', form: 'domed', scale: 18, style: 'pearl-liquid-metal', label: 'Saucer, domed (18 m)' },
  lens: { classId: 'lens', form: 'gimbal', scale: 20, style: 'pearl-liquid-metal', label: 'Lens with halo, the Gimbal shape (20 m)' },
  capsule: { classId: 'capsule', form: 'tic-tac', scale: 12, style: 'pearl-liquid-metal', label: 'Capsule, the Tic Tac (12 m)' },
  'cube-sphere': { classId: 'cube-sphere', form: 'cube-sphere', scale: 8, style: 'obsidian-mirror', label: 'Cube in a sphere (8 m)' },
  jellyfish: { classId: 'jellyfish', form: 'bell', scale: 14, style: 'veiled-glass', label: 'Jellyfish (14 m)' },
  triangle: { classId: 'triangle', form: 'black-triangle', scale: 60, style: 'obsidian-mirror', label: 'Black triangle (60 m)' },
  pyramid: { classId: 'pyramid', form: 'square', scale: 60, style: 'weathered-stone', label: 'Pyramid (60 m)' },
  cigar: { classId: 'cigar', form: 'cigar', scale: 80, style: 'pearl-liquid-metal', label: 'Cigar (80 m)' },
  corona: { classId: 'corona', form: 'ring', scale: 300, style: 'obsidian-mirror', label: 'Corona ring (300 m)' },
  monolith: { classId: 'monolith', form: 'seed', scale: 320, style: 'weathered-stone', label: 'Monolith shell (320 m)' },
  cloudship: { classId: 'cloudship', form: 'cloudship', scale: 900, style: 'obsidian-mirror', label: 'Cloud ship (900 m)' },
} as const satisfies Record<string, { classId: CraftClassId; form: string; scale: number; style: CraftStyleId; label: string }>

export type StandInId = keyof typeof CRAFT_CHOICES
export const STAND_IN_IDS = Object.keys(CRAFT_CHOICES) as StandInId[]
export const STAND_IN_LABELS = Object.fromEntries(STAND_IN_IDS.map(id => [id, CRAFT_CHOICES[id].label])) as Record<StandInId, string>

/** The plain shape drawn for each choice when the generator is absent. */
type Shape = 'saucer' | 'orb' | 'pyramid' | 'monolith' | 'capsule' | 'formation'
const SHAPE_OF: Record<StandInId, Shape> = {
  orb: 'orb', formation: 'formation', saucer: 'saucer', lens: 'saucer', capsule: 'capsule', 'cube-sphere': 'orb', jellyfish: 'orb',
  triangle: 'pyramid', pyramid: 'pyramid', cigar: 'capsule', corona: 'monolith', monolith: 'monolith', cloudship: 'monolith',
}

export interface StandIn extends CraftLike {
  readonly id: StandInId
  readonly form: string
}

export type CraftFactory = (id: StandInId, seed: number) => StandIn
let factory: CraftFactory = (id, seed) => makeStandIn(id, seed)
/** Swap the craft every study draws: the UFO Studies page installs the real generator here. */
export function setCraftFactory(f: CraftFactory): void { factory = f }
export function makeCraft(id: StandInId, seed: number): StandIn { return factory(id, seed) }

interface PresenceUniforms { presence: UFloat; dissolve: UFloat; glow: UFloat }

function presenceUniforms(): PresenceUniforms {
  return { presence: uniform(1), dissolve: uniform(0), glow: uniform(0) }
}

/** A hull surface that can dissolve into noise, with a lit edge where it breaks up. */
function hullMaterial(u: PresenceUniforms, base: number, edge: number, opts: { metalness?: number; roughness?: number; noiseScale?: number } = {}): THREE.MeshStandardNodeMaterial {
  const m = new THREE.MeshStandardNodeMaterial({ color: base, metalness: opts.metalness ?? 0.55, roughness: opts.roughness ?? 0.32 })
  m.transparent = true
  const n = mx_noise_float(positionLocal.mul(opts.noiseScale ?? 0.35)).mul(0.5).add(0.5)
  const threshold = u.dissolve.mul(1.15).sub(0.07)
  const mask = smoothstep(threshold.sub(0.035), threshold.add(0.035), n)
  m.opacityNode = mask.mul(u.presence)
  const rim = float(1).sub(smoothstep(0, 0.06, abs(n.sub(threshold)))).mul(smoothstep(0.001, 0.05, u.dissolve))
  // A broad soft rim at the silhouette: simple surfaces read as huge (research taxonomy, section 7).
  const view = cameraPosition.sub(positionWorld).normalize()
  const fres = pow(float(1).sub(abs(normalWorld.dot(view))), 3)
  m.emissiveNode = color(edge).mul(rim.mul(3).add(u.glow.mul(0.6)).add(fres.mul(0.12)))
  return m
}

/** A soft halo around a light: a gaussian, added, never a hard disc. */
function haloMaterial(tint: number, level: UFloat, presence: UFloat): THREE.SpriteNodeMaterial {
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const p = uv().sub(0.5).mul(2)
  const r2 = p.dot(p)
  const core = exp(r2.mul(-18)).mul(1.4)
  const halo = exp(r2.mul(-4.5)).mul(0.45)
  m.colorNode = color(tint).mul(core.add(halo)).mul(level).mul(presence)
  m.opacityNode = float(1)
  // Added light: fog would tint the zero-light corners of the quad and draw a faint square.
  m.fog = false
  return m
}

class Lights {
  readonly levels: UFloat[] = []
  readonly sprites: THREE.Sprite[] = []
  constructor(group: THREE.Group, lights: readonly CraftLight[], presence: UFloat, sizeBoost = 1) {
    for (const l of lights) {
      const level = uniform(0.6)
      const tint = new THREE.Color().setRGB(l.colour[0], l.colour[1], l.colour[2]).getHex()
      const s = new THREE.Sprite(haloMaterial(tint, level, presence))
      s.position.set(l.position[0], l.position[1], l.position[2])
      s.scale.setScalar(l.size * 7 * sizeBoost)
      group.add(s)
      this.levels.push(level)
      this.sprites.push(s)
    }
  }
  set(levels: ArrayLike<number>): void {
    for (let i = 0; i < this.levels.length; i++) this.levels[i].value = Number.isFinite(levels[i]) ? Math.max(0, levels[i]) : 0.6
  }
}

function envelopeFor(sections: { y: number; rx: number; rz: number }[], crest: Vec3[], extra = 0): CraftAnchors['hullEnvelope'] {
  const bottomY = sections[0].y, topY = sections[sections.length - 1].y
  let r = 0
  for (const s of sections) r = Math.max(r, Math.hypot(Math.max(s.rx, s.rz), s.y))
  return { sections, bottomY, topY, crest, boundingRadius: r + extra }
}

function finish(id: StandInId, seed: number, group: THREE.Group, anchors: CraftAnchors, u: PresenceUniforms, lights: Lights, extra: { update?: (dt: number) => void; formation?: (m: number) => void; dispose?: () => void } = {}): StandIn {
  const mats = new Set<THREE.Material>()
  const geos = new Set<THREE.BufferGeometry>()
  group.traverse(o => {
    const mesh = o as THREE.Mesh
    if (mesh.geometry) geos.add(mesh.geometry)
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(mat)) mat.forEach(m => mats.add(m)); else if (mat) mats.add(mat)
  })
  return {
    id, form: CRAFT_CHOICES[id].form, classId: CRAFT_CHOICES[id].classId, seed, scale: SCALE_OF[SHAPE_OF[id]], object: group, anchors,
    update: dt => extra.update?.(dt),
    dispose: () => { for (const g of geos) g.dispose(); for (const m of mats) m.dispose(); extra.dispose?.() },
    setPresence(presence, dissolve, glow) { u.presence.value = presence; u.dissolve.value = dissolve; u.glow.value = glow },
    setLightLevels: levels => lights.set(levels),
    setFormation: extra.formation ?? (() => {}),
  }
}

function lathe(profile: [number, number][], segments = 64): THREE.LatheGeometry {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments)
}

const SCALE_OF: Record<Shape, number> = { saucer: 18, orb: 3, pyramid: 60, monolith: 320, capsule: 12, formation: 40 }

export function makeStandIn(id: StandInId, seed: number): StandIn {
  const group = new THREE.Group()
  group.name = 'ufo-standin-' + id
  const u = presenceUniforms()
  const warm: Vec3 = [1, 0.86, 0.66], cool: Vec3 = [0.7, 0.86, 1]
  switch (SHAPE_OF[id]) {
    case 'saucer': {
      // A lenticular disc with a low dome, rim lights and one brighter "front" light.
      const R = 9
      const prof: [number, number][] = []
      for (let i = 0; i <= 24; i++) {
        const a = (i / 24) * Math.PI
        const r = Math.sin(a) * R
        const y = -Math.cos(a) * (a < Math.PI / 2 ? 1.1 : 1.6)
        prof.push([Math.max(0.001, r), y])
      }
      const hull = new THREE.Mesh(lathe(prof), hullMaterial(u, 0xa9adb2, 0xbfe6ff, { metalness: 0.25, roughness: 0.38 }))
      hull.geometry.computeVertexNormals()
      const domeProf: [number, number][] = []
      for (let i = 0; i <= 12; i++) { const a = (i / 12) * (Math.PI / 2); domeProf.push([Math.max(0.001, Math.cos(a) * 3.2), 1.3 + Math.sin(a) * 1.7]) }
      const dome = new THREE.Mesh(lathe(domeProf, 48), hullMaterial(u, 0x6f7f8c, 0xbfe6ff, { metalness: 0.1, roughness: 0.18 }))
      group.add(hull, dome)
      const lights: CraftLight[] = []
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2
        lights.push({ position: [Math.sin(a) * R * 0.98, 0, -Math.cos(a) * R * 0.98], colour: i === 0 ? [1, 1, 1] : warm, size: i === 0 ? 0.45 : 0.3, kind: 'running', phase: i / 8 })
      }
      const L = new Lights(group, lights, u.presence)
      const anchors: CraftAnchors = {
        centreOfLift: [0, 0, 0], undersideEmitter: { position: [0, -1.5, 0], normal: [0, -1, 0], radius: 2.2 }, lights,
        hullEnvelope: envelopeFor([{ y: -1.6, rx: 2, rz: 2 }, { y: 0, rx: R, rz: R }, { y: 1.3, rx: 3.2, rz: 3.2 }, { y: 3, rx: 0.5, rz: 0.5 }], [[0, 3, 0]], 1),
      }
      return finish(id, seed, group, anchors, u, L)
    }
    case 'orb': {
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.6, 32, 16), new THREE.MeshBasicNodeMaterial({ color: 0xffffff }))
      ;(core.material as THREE.MeshBasicNodeMaterial).colorNode = color(0xfff3dc).mul(u.presence.mul(1.6).add(u.glow))
      ;(core.material as THREE.MeshBasicNodeMaterial).opacityNode = u.presence
      ;(core.material as THREE.MeshBasicNodeMaterial).transparent = true
      group.add(core)
      const lights: CraftLight[] = [{ position: [0, 0, 0], colour: warm, size: 0.9, kind: 'orb', phase: 0 }]
      const L = new Lights(group, lights, u.presence, 1.4)
      const anchors: CraftAnchors = {
        centreOfLift: [0, 0, 0], undersideEmitter: { position: [0, -0.6, 0], normal: [0, -1, 0], radius: 0.5 }, lights,
        hullEnvelope: envelopeFor([{ y: 0, rx: 0, rz: 0 }, { y: 0.001, rx: 0, rz: 0 }], [[0, 0, 0]], 3),
      }
      return finish(id, seed, group, anchors, u, L)
    }
    case 'pyramid': {
      // Faceted is the design for pyramids (art style: sharp angles belong to sci-fi solids).
      const geo = new THREE.ConeGeometry(30, 42, 4, 1)
      geo.rotateY(Math.PI / 4)
      const hull = new THREE.Mesh(geo.toNonIndexed(), hullMaterial(u, 0x3a3634, 0xffc98a, { metalness: 0.3, roughness: 0.3, noiseScale: 0.12 }))
      hull.geometry.computeVertexNormals()
      geo.dispose()
      group.add(hull)
      const lights: CraftLight[] = [[21, -21], [21, 21], [-21, 21], [-21, -21]].map(([x, z], i) => ({ position: [x, -21, z] as Vec3, colour: warm, size: 1.1, kind: 'running' as const, phase: i / 4 }))
      lights.push({ position: [0, 21.5, 0], colour: cool, size: 1.3, kind: 'core', phase: 0 })
      const L = new Lights(group, lights, u.presence)
      const anchors: CraftAnchors = {
        centreOfLift: [0, -7, 0], undersideEmitter: { position: [0, -21, 0], normal: [0, -1, 0], radius: 8 }, lights,
        hullEnvelope: envelopeFor([{ y: -21, rx: 30, rz: 30 }, { y: 21, rx: 0.1, rz: 0.1 }], [[0, 21, 0]], 2),
      }
      return finish(id, seed, group, anchors, u, L)
    }
    case 'monolith': {
      // A vast smooth shell standing on edge, gently curved; dark and matte so haze reads on it.
      const H = 320, W = 150, D = 26
      const prof: [number, number][] = []
      for (let i = 0; i <= 40; i++) {
        const a = (i / 40) * Math.PI
        prof.push([Math.max(0.01, Math.sin(a) * (W / 2) * (0.55 + 0.45 * Math.sin(a))), -Math.cos(a) * (H / 2)])
      }
      const geo = lathe(prof, 96)
      geo.scale(1, 1, D / W)
      geo.computeVertexNormals()
      const hull = new THREE.Mesh(geo, hullMaterial(u, 0x2c2d2f, 0xd9e6ff, { metalness: 0.15, roughness: 0.72, noiseScale: 0.02 }))
      group.add(hull)
      const lights: CraftLight[] = [{ position: [0, -H / 2 + 6, 0], colour: cool, size: 3, kind: 'core', phase: 0 }]
      const L = new Lights(group, lights, u.presence)
      const sections = []
      for (let i = 0; i <= 8; i++) { const a = (i / 8) * Math.PI; const r = Math.max(0.5, Math.sin(a) * (W / 2) * (0.55 + 0.45 * Math.sin(a))); sections.push({ y: -Math.cos(a) * (H / 2), rx: r, rz: r * D / W }) }
      const anchors: CraftAnchors = {
        centreOfLift: [0, 0, 0], undersideEmitter: { position: [0, -H / 2, 0], normal: [0, -1, 0], radius: 10 }, lights,
        hullEnvelope: envelopeFor(sections, [[0, H * 0.42, 0], [W * 0.2, H * 0.36, 0], [-W * 0.2, H * 0.36, 0]], 4),
      }
      return finish(id, seed, group, anchors, u, L)
    }
    case 'capsule': {
      const geo = new THREE.CapsuleGeometry(2.4, 7.2, 12, 32)
      geo.rotateX(Math.PI / 2)
      const hull = new THREE.Mesh(geo, hullMaterial(u, 0xe9e8e4, 0xffffff, { metalness: 0.05, roughness: 0.55, noiseScale: 0.6 }))
      group.add(hull)
      const lights: CraftLight[] = [{ position: [0, -2.2, 0], colour: [0.9, 0.95, 1], size: 0.35, kind: 'core', phase: 0 }]
      const L = new Lights(group, lights, u.presence)
      const anchors: CraftAnchors = {
        centreOfLift: [0, 0, 0], undersideEmitter: { position: [0, -2.4, 0], normal: [0, -1, 0], radius: 1.4 }, lights,
        hullEnvelope: envelopeFor([{ y: -2.4, rx: 1, rz: 4 }, { y: 0, rx: 2.4, rz: 6 }, { y: 2.4, rx: 1, rz: 4 }], [[0, 2.4, 0]], 0.5),
      }
      return finish(id, seed, group, anchors, u, L)
    }
    case 'formation': {
      // Lights with no body between them: rigid patterns whose members rearrange.
      const N = 7, spacing = 5.5
      const lights: CraftLight[] = []
      const slots = formationSlots(seed, N, 0, spacing, new Float32Array(N * 3))
      for (let i = 0; i < N; i++) lights.push({ position: [slots[i * 3], slots[i * 3 + 1], slots[i * 3 + 2]], colour: i % 3 === 0 ? [1, 0.62, 0.42] : warm, size: 0.5, kind: 'orb', phase: i / N })
      const L = new Lights(group, lights, u.presence, 1.3)
      const buf = new Float32Array(N * 3)
      const anchors: CraftAnchors = {
        centreOfLift: [0, 0, 0], undersideEmitter: { position: [0, 0, 0], normal: [0, -1, 0], radius: 0.4 }, lights,
        hullEnvelope: envelopeFor([{ y: 0, rx: 0, rz: 0 }, { y: 0.001, rx: 0, rz: 0 }], [[0, 0, 0]], spacing * N * 0.6),
      }
      return finish(id, seed, group, anchors, u, L, {
        formation: m => {
          formationSlots(seed, N, m, spacing, buf)
          for (let i = 0; i < N; i++) L.sprites[i].position.set(buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2])
        },
      })
    }
  }
}

/** Half the greatest extent, from the envelope. */
export function halfSizeOf(c: CraftLike): number {
  return Math.max(0.5, c.scale / 2)
}
