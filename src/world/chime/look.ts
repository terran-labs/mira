/**
 * The glass of a Chime cymatics plate and the sand on it (#1095, #1702): generated shapes.
 *
 * A precision-machined obsidian resonator disc framed by an illuminated plasma-bezel energy ring
 * atop a crisp-beveled sci-fi transducer pedestal with four radial stabilizer buttress fins.
 * Plate and pedestal are one draw, and every architectural pylon, arch, and conduit shares the
 * exact same material (zero extra shader pipelines, #1477).
 *
 * The sand is drawn twice over. The plate's own shader carries crisp high-contrast nodal ridges,
 * computed from the figure (figure.ts) in every pixel, so the pattern reads boldly from afar and
 * at every quality level. Near the camera a second draw adds luminous grains creeping to still lines.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, clamp, cos, dot, exp, float, mix, positionGeometry, length, sin, smoothstep, step, texture, uniform, uv, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { ASH_REACH } from './figure'
import { GRID, drumModes } from './drum'
import { GRAIN_MAX } from './params'
import { PLATE_HALF, SKIRT_DEPTH, TABLE_HEIGHT } from './sites'

type N = any // TSL node

export { PLATE_HALF }
/** The ash mesh and glass share this height in the plinth's local coordinates. */
export const PIVOT_HEIGHT = TABLE_HEIGHT - .22
export const PLATE_RISE = 0.22
/**
 * Texture coordinate radial bands (`part = length(uv)`):
 * - 0.00..0.96: Chladni acoustic resonator glass & nodal sand waves
 * - 1.05..2.20: Illuminated precision plasma rim ring (peaks at RIM_CREST = 1.6)
 * - 2.40..5.20: Crisp-beveled dark titanium-obsidian sci-fi pedestal housing (UNDER = 4.0)
 * - 5.60..7.40: Glowing pedestal transducer telemetry strips (ACCENT_UV = 6.4)
 * - >= 8.00:    Sanctuary & satellite rig architecture (STONE_UV = 12, reading `skin`/`shine`)
 */
const RIM_RADII = { near: [1.2, 1.6, 2, 2.4], far: [1.6] } as const
const RIM_CREST = 1.6, RIM_DARK = 2.2, UNDER = 4.0, ACCENT_UV = 6.4
const ACCENT_FROM = 5.5
export const STONE_UV = 12, STONE_FROM = 8
/** Ash on a silent plate, as a share of a full line's cover. */
const LOOSE_COVER = 0.14
/** The drift clock wraps every CLOCK_WRAP seconds; every drift rate is a whole number of turns in that time, so the wrap is seamless. */
const CLOCK_WRAP = 4096
const TURN = (Math.PI * 2) / CLOCK_WRAP
/** How sharply the plate's own sand keeps to the still lines for crisp dark-obsidian vs bright-nodal contrast. */
const LINE_SHARPNESS = 108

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
  /** On architectural meshes (`part >= STONE_FROM`): colour and roughness. Unused on drums. */
  skin: THREE.Vector4
  /**
   * On architectural meshes (`part >= STONE_FROM`): emissive RGB and metalness.
   * On drum plates (`part < STONE_FROM`): `x` = frequency spectrum tint (0 cyan .. 1 solar amber),
   * `y` = live acoustic excitation boost (0..1), `z` = unused, `w` = base metalness (0).
   */
  shine: THREE.Vector4
}

export function createPlateDraw(): PlateDraw {
  return {
    figures: Array.from({ length: 16 }, () => new THREE.Vector4()),
    meta: new THREE.Vector4(1, 0, 0, 1),
    grain: new THREE.Vector4(100, 1, 1, 0.022),
    skin: new THREE.Vector4(0, 0, 0, 0),
    shine: new THREE.Vector4(0, 0, 0, 0),
  }
}

/** Precision chamfered slab section: flat acoustic resonator disc out to 0.90, then crisp sci-fi energy bezel. */
const SLAB_NEAR: readonly (readonly [number, number])[] = [
  [0.25, 0], [0.5, 0], [0.75, 0], [0.9, 0],
  [0.915, 0.008], [0.935, 0.024], [0.96, 0.03], [0.985, 0.024], [1.0, 0.006], [1.0, -0.02], [0.975, -0.044], [0.93, -0.056],
  [0.8, -0.072], [0.5, -0.1], [0.2, -0.114],
]
const SLAB_FAR: readonly (readonly [number, number])[] = [[0.9, 0], [1.0, 0.014], [0.96, -0.044], [0.5, -0.1]]
/** Rings of the section that are the ash face (strictly flat at y = TABLE_HEIGHT). */
const FACE_RINGS = { near: 4, far: 1 } as const

interface Soup { position: number[]; normal: number[]; uv: number[]; index: number[] }

function appendSlab(soup: Soup, detail: PlateDetail): void {
  const rings = detail === 'near' ? SLAB_NEAR : SLAB_FAR, segments = detail === 'near' ? 72 : 20
  const face = FACE_RINGS[detail]
  const last = rings.length - 1
  const pos: number[] = [0, 0, 0], uvs: number[] = [0, 0], idx: number[] = []
  for (let i = 0; i < rings.length; i++) {
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2, size = PLATE_HALF, share = rings[i][0]
      const r = size * share
      const x = Math.cos(theta) * r, z = Math.sin(theta) * r
      pos.push(x, rings[i][1], z)
      if (i < face) uvs.push(x / PLATE_HALF, z / PLATE_HALF)
      else {
        const k = (RIM_RADII[detail][i - face] ?? UNDER) / (share * PLATE_HALF)
        uvs.push(x * k, z * k)
      }
    }
  }
  const under = 1 + rings.length * segments
  for (let j = 0; j < segments; j++) {
    pos.push(0, rings[last][1] - 0.004, 0)
    const o = (1 + last * segments + j) * 2
    uvs.push(uvs[o], uvs[o + 1])
  }
  const at = (i: number, j: number) => 1 + i * segments + (j % segments)
  for (let j = 0; j < segments; j++) {
    idx.push(0, at(0, j + 1), at(0, j))
    for (let i = 0; i < last; i++) {
      idx.push(at(i, j), at(i, j + 1), at(i + 1, j))
      idx.push(at(i, j + 1), at(i + 1, j + 1), at(i + 1, j))
    }
    idx.push(at(last, j), at(last, j + 1), under + j)
  }
  const slab = new THREE.BufferGeometry()
  slab.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  slab.setIndex(idx)
  slab.computeVertexNormals()
  const normals = slab.getAttribute('normal')
  const base = soup.position.length / 3
  for (let i = 0; i < pos.length / 3; i++) {
    soup.position.push(pos[i * 3], pos[i * 3 + 1] + PLATE_RISE + PIVOT_HEIGHT, pos[i * 3 + 2])
    soup.normal.push(normals.getX(i), normals.getY(i), normals.getZ(i))
    soup.uv.push(uvs[i * 2], uvs[i * 2 + 1])
  }
  for (const i of idx) soup.index.push(base + i)
  slab.dispose()
}

/** Append one crisp-faceted box prism in pedestal-local space with uniform UV band tag. */
function appendFacetedBox(
  soup: Soup,
  cx: number, cy: number, cz: number,
  sx: number, sy: number, sz: number,
  yaw: number, pitch: number,
  uvTag: number,
): void {
  const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const cosP = Math.cos(pitch), sinP = Math.sin(pitch)
  const xformPos = (lx: number, ly: number, lz: number): [number, number, number] => {
    // Pitch around local Z (radial tilt) then yaw around Y.
    const px = lx * cosP - ly * sinP
    const py = lx * sinP + ly * cosP
    const pz = lz
    return [cx + px * cosY - pz * sinY, cy + py, cz + px * sinY + pz * cosY]
  }
  const xformDir = (lx: number, ly: number, lz: number): [number, number, number] => {
    const px = lx * cosP - ly * sinP
    const py = lx * sinP + ly * cosP
    const pz = lz
    return [px * cosY - pz * sinY, py, px * sinY + pz * cosY]
  }
  const faces: readonly { n: [number, number, number]; v: readonly [number, number, number][] }[] = [
    { n: [1, 0, 0], v: [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]] },
    { n: [-1, 0, 0], v: [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]] },
    { n: [0, 1, 0], v: [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]] },
    { n: [0, -1, 0], v: [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]] },
    { n: [0, 0, 1], v: [[hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz], [-hx, -hy, hz]] },
    { n: [0, 0, -1], v: [[-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz], [hx, -hy, -hz]] },
  ]
  for (const face of faces) {
    const [nx, ny, nz] = xformDir(...face.n)
    const base = soup.position.length / 3
    for (const vert of face.v) {
      const [vx, vy, vz] = xformPos(...vert)
      soup.position.push(vx, vy, vz)
      soup.normal.push(nx, ny, nz)
      soup.uv.push(uvTag, 0)
    }
    soup.index.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
}

/**
 * Crisp-beveled sci-fi resonance pedestal (#1702): 12-sided chamfered dark titanium-obsidian drum
 * with a recessed glowing plasma waist groove, upper transducer collar, and four angled radial
 * buttress stabilizer fins (all strictly within PLATE_HALF so the Rapier cylinder matches 1:1).
 */
function appendFoot(soup: Soup, detail: PlateDetail): void {
  // Each segment tuple is [radiusShare, y, uvTagForSegmentEndingHere].
  const profile: readonly (readonly [number, number, number])[] = detail === 'near'
    ? [
        [0.98, -SKIRT_DEPTH, UNDER],
        [0.98, 0.06, UNDER],
        [0.93, 0.13, UNDER],
        [0.84, 0.15, UNDER],
        [0.80, 0.21, UNDER],
        [0.80, 0.34, UNDER],
        [0.83, 0.355, ACCENT_UV],
        [0.83, 0.405, ACCENT_UV],
        [0.80, 0.42, UNDER],
        [0.80, 0.51, UNDER],
        [0.89, 0.56, UNDER],
        [0.97, 0.60, UNDER],
        [0.98, 0.69, UNDER],
        [0.93, 0.728, UNDER],
        [0.74, 0.728, UNDER],
      ]
    : [
        [0.98, -SKIRT_DEPTH, UNDER],
        [0.98, 0.68, UNDER],
        [0.94, 0.726, UNDER],
        [0.70, 0.726, UNDER],
      ]
  const sides = detail === 'near' ? 12 : 10
  for (let i = 1; i < profile.length; i++) {
    const [r, y] = profile[i - 1], [next, top, uvTag] = profile[i]
    for (let j = 0; j < sides; j++) {
      const angle = (j + 0.5) * 2 * Math.PI / sides
      const n = new THREE.Vector3(Math.cos(angle) * (top - y), (r - next) * PLATE_HALF, Math.sin(angle) * (top - y)).normalize()
      const base = soup.position.length / 3
      for (const k of [j, j + 1]) {
        const a = k * 2 * Math.PI / sides
        for (const [radius, h] of [[r, y], [next, top]] as const) {
          soup.position.push(PLATE_HALF * radius * Math.cos(a), h, PLATE_HALF * radius * Math.sin(a))
          soup.normal.push(n.x, n.y, n.z)
          soup.uv.push(uvTag, 0)
        }
      }
      soup.index.push(base, base + 1, base + 2, base + 2, base + 1, base + 3)
    }
  }
  // Four crisp-beveled sci-fi transducer buttress fins cradling the upper resonator rim.
  if (detail === 'near') {
    for (let f = 0; f < 4; f++) {
      const yaw = (f + 0.5) * Math.PI * 0.5
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
      // Main structural fin body (strictly inside r <= 0.99 * PLATE_HALF and y >= 0.02).
      const rMid = PLATE_HALF * 0.86
      appendFacetedBox(soup, rMid * cosY, 0.39, rMid * sinY, 0.22, 0.58, 0.16, -yaw, 0.14, UNDER)
      // Upper chamfered clamp lug gripping the emitter bezel.
      const rTop = PLATE_HALF * 0.93
      appendFacetedBox(soup, rTop * cosY, 0.67, rTop * sinY, 0.14, 0.14, 0.22, -yaw, 0, UNDER)
      // Glowing plasma telemetry strip inlaid along the fin's outer spine.
      const rGlow = PLATE_HALF * 0.945
      appendFacetedBox(soup, rGlow * cosY, 0.39, rGlow * sinY, 0.045, 0.42, 0.055, -yaw, 0.14, ACCENT_UV)
    }
  }
}

export function buildPlateGeometry(detail: PlateDetail, _variant = 0): THREE.BufferGeometry {
  const soup: Soup = { position: [], normal: [], uv: [], index: [] }
  appendFoot(soup, detail)
  appendSlab(soup, detail)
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
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-PLATE_HALF, 0, -PLATE_HALF), new THREE.Vector3(PLATE_HALF, PLATE_RISE + 0.1, PLATE_HALF))
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, PLATE_RISE, 0), PLATE_HALF * 1.5)
  return geometry
}

/** Precision dark obsidian-indigo resonator glass and luminous crystalline Chladni sand (#1702). */
const GLASS = [0.009, 0.014, 0.024] as const, GLASS_ROUGH = 0.06
const ASH = [0.92, 0.96, 1.0] as const
/** Crisp anodized gunmetal-obsidian sci-fi pedestal housing. */
const PEDESTAL_METAL = [0.055, 0.065, 0.084] as const
const PEDESTAL_LIGHT = [0.009, 0.013, 0.018] as const
/** Frequency-reactive plasma palette: low harmonic cyan -> mid aqua-gold -> high solar amber. */
const CYAN_EMIT = [0.16, 0.92, 1.15] as const
const AQUA_EMIT = [0.48, 1.02, 0.80] as const
const GOLD_EMIT = [1.28, 0.70, 0.16] as const

export interface ChimeLook {
  readonly plate: THREE.MeshStandardNodeMaterial
  readonly grains: THREE.MeshStandardNodeMaterial
  /** The light inside the glass (chime.glow), and a slow clock for the loose ash's drift. */
  setFrame(glow: number, seconds: number): void
  dispose(): void
}

/**
 * The two materials every plate shares. `curved` bends them with the planet, as all world
 * scenery is; the laboratory's stage is flat.
 */
export function createChimeLook(curved: boolean): ChimeLook {
  const glow = uniform(1), clock = uniform(0)
  const draw = (object: N): PlateDraw | undefined => object?.userData?.chime as PlateDraw | undefined
  const figures: N[] = Array.from({ length: 16 }, (_, i) =>
    uniform(new THREE.Vector4()).onObjectUpdate(({ object }: N) => draw(object)?.figures[i]))
  const meta: N = uniform(new THREE.Vector4(1, 0, 0, 1)).onObjectUpdate(({ object }: N) => draw(object)?.meta)
  const grain: N = uniform(new THREE.Vector4(100, 1, 1, 0.022)).onObjectUpdate(({ object }: N) => draw(object)?.grain)
  const skin: N = uniform(new THREE.Vector4(0, 0, 0, 0)).onObjectUpdate(({ object }: N) => draw(object)?.skin)
  const shine: N = uniform(new THREE.Vector4(0.32, 0.25, 0, 0)).onObjectUpdate(({ object }: N) => draw(object)?.shine)

  const disk = new THREE.DataTexture(drumModes(), GRID + 1, GRID + 1)
  disk.minFilter = disk.magFilter = THREE.LinearFilter
  disk.needsUpdate = true
  const p = uv() as N
  const coord = p.mul(.5).add(.5).mul(GRID).add(.5).div(GRID + 1)
  const modes = texture(disk, coord).level(float(0)).mul(255).sub(128).div(127)

  // Frequency-reactive iridescent spectrum shared by the nodal sand ridges, energy rim, and grains.
  const freqPalette = (tint: N): N => {
    const low = mix(vec3(...CYAN_EMIT), vec3(...AQUA_EMIT), clamp(tint.mul(2), 0, 1))
    return mix(low, vec3(...GOLD_EMIT), clamp(tint.sub(0.5).mul(2), 0, 1))
  }

  const cover = (q: N, base: number, has: N): N => {
    let moved: N = float(0)
    for (let i = 0; i < 4; i++) {
      const nm = figures[base + i], cw = figures[base + 4 + i]
      const first = cos(nm.x.mul(q.x)).mul(cos(nm.y.mul(q.y))).add(cw.z.mul(cos(nm.y.mul(q.x))).mul(cos(nm.x.mul(q.y))))
      const second = cos(nm.z.mul(q.x)).mul(cos(nm.w.mul(q.y))).add(cw.w.mul(cos(nm.w.mul(q.x))).mul(cos(nm.z.mul(q.y))))
      moved = moved.add(cw.x.mul(first)).add(cw.y.mul(second))
    }
    const motion = figures[base].x.lessThan(0).select(dot(modes, figures[base + 4]), moved)
    return mix(float(LOOSE_COVER), exp(motion.mul(motion).mul(-LINE_SHARPNESS)), has)
  }

  const plate = new THREE.MeshStandardNodeMaterial({ roughness: GLASS_ROUGH, metalness: 0 })
  plate.name = 'Chime ash plate'
  const part = length(p).toVar()
  const stone = step(STONE_FROM, part)
  const accent = step(ACCENT_FROM, part).mul(float(1).sub(stone))

  const ash = Fn(() => {
    const amount = float(0).toVar()
    If(part.lessThan(0.96), () => {
      const q = p.mul(0.5).add(0.5).mul(Math.PI).toVar()
      const lines = mix(cover(q, 0, meta.y), cover(q, 8, meta.z), meta.x)
      // Crystalline sand grain micro-texture so nodal ridges read as fine illuminated particles.
      const speck = fastNoise3(vec3(p.x.mul(150), p.y.mul(150), 3.7)).mul(0.5).add(0.5)
      const drift = fastNoise3(vec3(p.x.mul(31), p.y.mul(31), 9.1)).mul(0.5).add(0.5)
      const inside = float(1).sub(smoothstep(ASH_REACH - 0.03, ASH_REACH + 0.04, part))
      amount.assign(clamp(lines.mul(speck.mul(0.65).add(drift.mul(0.22)).add(0.45)).mul(inside), 0, 1))
    })
    return amount
  })().toVar()

  // Subtle etched scientific acoustic reticle rings & cardinal ticks inside the mirror obsidian bed.
  const reticle = Fn(() => {
    const mark = float(0).toVar()
    If(part.lessThan(0.92), () => {
      const r1 = float(1).sub(smoothstep(0.004, 0.012, abs(part.sub(0.32))))
      const r2 = float(1).sub(smoothstep(0.004, 0.012, abs(part.sub(0.62))))
      const r3 = float(1).sub(smoothstep(0.005, 0.014, abs(part.sub(0.88))))
      const axis = float(1).sub(smoothstep(0.003, 0.009, abs(p.x)).min(smoothstep(0.003, 0.009, abs(p.y))))
      const ringBand = smoothstep(0.26, 0.30, part).mul(float(1).sub(smoothstep(0.87, 0.90, part)))
      mark.assign(clamp(r1.mul(0.45).add(r2.mul(0.45)).add(r3.mul(0.85)).add(axis.mul(ringBand).mul(0.3)), 0, 1))
    })
    return mark
  })().toVar()

  const under = smoothstep(2.4, 3.2, part)
  const rolled = smoothstep(1.08, RIM_CREST, part).mul(float(1).sub(smoothstep(RIM_CREST, RIM_DARK, part)))
  const machined = Fn(() => {
    const grainMetal = float(1).toVar()
    If(part.greaterThan(2.4).and(part.lessThan(ACCENT_FROM)), () => {
      const at = positionGeometry as N
      grainMetal.assign(fastNoise3(at.mul(14)).mul(0.14).add(fastNoise3(at.mul(52)).mul(0.08)).add(1))
    })
    return grainMetal
  })().toVar()

  const freqTint = clamp(shine.x, 0, 1)
  const excitation = clamp(shine.y, 0, 1)
  const activeTone = freqPalette(freqTint)
  // Slight iridescent phase gradient across the plate radius makes standing waves look unmistakably futuristic.
  const sandTone = mix(activeTone, freqPalette(clamp(freqTint.add(0.28), 0, 1)), smoothstep(0.2, 0.85, part))
  const pulseWave = sin(clock.mul(1800 * TURN)).mul(0.08).add(1)
  const glassColour = vec3(...GLASS), ashColour = vec3(...ASH)
  const pedestalColour = vec3(...PEDESTAL_METAL).mul(machined)

  const drumColour = mix(
    mix(mix(glassColour, pedestalColour, under), ashColour, ash),
    vec3(0.04, 0.06, 0.08),
    accent,
  )
  const drumRough = mix(
    mix(mix(float(GLASS_ROUGH), clamp(machined.mul(0.32), 0.24, 0.44), under), float(0.75), smoothstep(0, 0.25, ash)),
    float(0.18),
    accent,
  )
  const drumMetal = mix(
    mix(float(0.05), float(0.34), under).mul(float(1).sub(smoothstep(0, 0.25, ash))),
    float(0.20),
    accent,
  )
  const sandGlow = sandTone.mul(float(0.68).add(excitation.mul(0.95))).mul(ash)
  const reticleGlow = activeTone.mul(reticle).mul(float(0.14).add(excitation.mul(0.18))).mul(float(1).sub(ash))
  const rimGlow = activeTone.mul(rolled).mul(float(0.85).add(excitation.mul(1.15))).mul(pulseWave)
  const accentGlow = activeTone.mul(accent).mul(float(0.95).add(excitation.mul(1.35))).mul(pulseWave)
  const pedestalGlow = vec3(...PEDESTAL_LIGHT).mul(machined).mul(under).mul(float(1).sub(accent))
  const drumLight = sandGlow.add(reticleGlow).add(rimGlow).add(accentGlow).add(pedestalGlow).mul(glow)

  // By 0 or 1, never between: architectural meshes (`stone === 1`) read `skin` & `shine` directly.
  plate.colorNode = mix(drumColour, skin.xyz, stone)
  plate.roughnessNode = mix(drumRough, skin.w, stone)
  plate.metalnessNode = mix(drumMetal, shine.w, stone)
  plate.emissiveNode = mix(drumLight, shine.xyz, stone)
  if (curved) applyCurve(plate)

  const grains = new THREE.MeshStandardNodeMaterial({ roughness: 0.85, metalness: 0, transparent: true, depthWrite: false })
  grains.name = 'Chime ash grains'
  const fromTo = attribute('aChimeFromTo', 'vec4') as N, seed = attribute('aChimeSeed', 'vec4') as N
  const k0 = clamp(grain.x.sub(seed.y).div(seed.z), 0, 1)
  const k = k0.mul(k0).mul(float(3).sub(k0.mul(2)))
  const loose = mix(grain.y, grain.z, k)
  const phase = seed.x.mul(6.283)
  const wander = vec2(sin(clock.mul(202 * TURN).add(phase)), cos(clock.mul(150 * TURN).add(phase.mul(1.7)))).mul(loose).mul(0.01)
  const shiver = vec2(sin(clock.mul(24120 * TURN).add(phase.mul(3))), cos(clock.mul(26728 * TURN).add(phase.mul(5)))).mul(k.mul(float(1).sub(k))).mul(0.014)
  const where = mix(fromTo.xy, fromTo.zw, k).add(wander).add(shiver)
  const size = grain.w.mul(seed.w.mul(0.8).add(0.65))
  const corner = positionGeometry as N
  grains.positionNode = vec3(
    where.x.mul(PLATE_HALF).add(corner.x.mul(size)),
    seed.x.mul(0.005).add(PLATE_RISE + 0.003),
    where.y.mul(PLATE_HALF).add(corner.z.mul(size)),
  )
  const c = (uv() as N).sub(0.5).mul(2)
  const soft = clamp(float(1).sub(c.dot(c)), 0, 1)
  const grainTone = freqPalette(clamp(shine.x, 0, 1))
  grains.colorNode = ashColour.mul(seed.w.mul(0.25).add(0.95))
  grains.emissiveNode = grainTone.mul(seed.w.mul(0.45).add(0.68)).mul(float(0.72).add(clamp(shine.y, 0, 1).mul(0.95))).mul(glow)
  grains.opacityNode = soft.mul(soft).mul(0.95).mul(meta.w)
  if (curved) applyCurve(grains)

  return {
    plate, grains,
    setFrame(amount: number, seconds: number): void {
      glow.value = Number.isFinite(amount) ? Math.max(0, amount) : 1
      clock.value = Number.isFinite(seconds) ? ((seconds % CLOCK_WRAP) + CLOCK_WRAP) % CLOCK_WRAP : 0
    },
    dispose(): void { plate.dispose(); grains.dispose(); disk.dispose() },
  }
}
