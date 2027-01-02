/**
 * The glass of a Chime ash plate and the ash on it (issue 1095): generated shapes.
 *
 * A level pool of black glass in a rolled rim. A stepped basalt drum under it reaches
 * below the lowest point of the footprint. Plate and drum are one draw.
 *
 * The ash is drawn twice over. The plate's own shader carries a fine floor of it, computed from
 * the figure (figure.ts) in every pixel, so the sign reads from any distance and at every quality
 * level. Near the camera a second draw adds grains: soft round flecks lying on the glass, each
 * creeping from where it lay to where the new note leaves it still.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, clamp, cos, dot, exp, float, mix, positionGeometry, length, sin, smoothstep, step, texture, uniform, uv, vec2, vec3 } from 'three/tsl'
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
 * The texture coordinate is the place on the ash face, and its radius goes on growing past the
 * face's edge (1), so the shader knows every part from one number and nothing crosses the ash:
 * the rolled rim's rings, then the underside and the foot. The ember peaks at RIM_CREST and is
 * gone by RIM_DARK, where the edge turns down, so the line stays thin from the front.
 */
const RIM_RADII = { near: [1.2, 1.6, 2, 2.4], far: [1.6] } as const
const RIM_CREST = 1.6, RIM_DARK = 2.2, UNDER = 4
/**
 * The texture coordinate of the court's stones and brass (stone.ts): beyond every part of a drum, whose foot ends at 5.7.
 * They wear the drums' shader with a look of their own from `skin` and `shine`, so it is built once for all (#1477).
 */
export const STONE_UV = 12, STONE_FROM = 8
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
  /** The court's stones only: colour and roughness, then their own light and metalness. A drum is glass and leaves them at 0. */
  skin: THREE.Vector4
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

/** The slab's section from its middle out over the rim and back underneath: share of the outline, metres above the top face. */
const SLAB_NEAR: readonly (readonly [number, number])[] = [
  [0.25, 0], [0.5, 0], [0.75, 0], [0.9, 0],
  [0.92, 0.003], [0.94, 0.01], [0.96, 0.018], [0.98, 0.022], [0.995, 0.014], [1, -0.004], [0.99, -0.028], [0.95, -0.046],
  [0.8, -0.072], [0.5, -0.1], [0.2, -0.114],
]
const SLAB_FAR: readonly (readonly [number, number])[] = [[0.9, 0], [1, 0.006], [0.95, -0.046], [0.5, -0.1]]
/** Rings of the section that are the ash face. */
const FACE_RINGS = { near: 7, far: 1 } as const

interface Soup { position: number[]; normal: number[]; uv: number[]; index: number[] }

/**
 * How far this plate's edge strays from a true circle at `theta`, as a share of its
 * size: poured by hand, no two alike. Only the rim strays; the ash face keeps its measure.
 */
function pour(theta: number, variant: number): number {
  const a = variant * 2.399, b = variant * 4.113 + 1, c = variant * 1.337 + 2
  return 0.014 * Math.sin(2 * theta + a) + 0.012 * Math.sin(3 * theta + b) + 0.007 * Math.sin(5 * theta + c)
}

function appendSlab(soup: Soup, detail: PlateDetail, variant: number): void {
  const rings = detail === 'near' ? SLAB_NEAR : SLAB_FAR, segments = detail === 'near' ? 84 : 20
  const face = FACE_RINGS[detail]
  const last = rings.length - 1
  const pos: number[] = [0, 0, 0], uvs: number[] = [0, 0], idx: number[] = []
  for (let i = 0; i < rings.length; i++) {
    for (let j = 0; j < segments; j++) {
      const theta = (j / segments) * Math.PI * 2, size = PLATE_HALF, share = rings[i][0]
      const r = size * share, edge = i > last - 3 ? 0 : Math.max(0, (share - 0.9) / 0.1)
      const out = size * pour(theta, variant) * edge
      const x = Math.cos(theta) * r, z = Math.sin(theta) * r
      pos.push(x + Math.cos(theta) * out, rings[i][1], z + Math.sin(theta) * out)
      if (i < face) uvs.push(x / PLATE_HALF, z / PLATE_HALF)
      else {
        const k = (RIM_RADII[detail][i - face] ?? UNDER) / (share * PLATE_HALF)
        uvs.push(x * k, z * k)
      }
    }
  }
  // The underside's middle, once a segment with that segment's coordinate: one shared middle point
  // would run the coordinate back across the ash face on its way there.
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

// Pairs of bevels catch the light at the base and lip. Keep the shoulder
// under the entire face, including the downhill side of the largest drum.
function appendFoot(soup: Soup, detail: PlateDetail): void {
  const profile = detail === 'near'
    ? [[1, -SKIRT_DEPTH], [1, .08], [.96, .14], [.9, .16], [.87, .2], [.87, .49],
      [.9, .53], [.98, .56], [1, .6], [1, .68], [.96, .722], [.76, .722]]
    : [[1, -SKIRT_DEPTH], [1, .68], [.95, .722], [.7, .722]]
  const sides = detail === 'near' ? 24 : 12
  for (let i = 1; i < profile.length; i++) {
    const [r, y] = profile[i - 1], [next, top] = profile[i]
    for (let j = 0; j < sides; j++) {
      const angle = (j + .5) * 2 * Math.PI / sides
      const n = new THREE.Vector3(Math.cos(angle) * (top-y), (r-next) * PLATE_HALF, Math.sin(angle) * (top-y)).normalize()
      const base = soup.position.length / 3
      for (const k of [j, j + 1]) {
        const a = k * 2 * Math.PI / sides
        for (const [radius, h] of [profile[i - 1], profile[i]]) {
          soup.position.push(PLATE_HALF * radius * Math.cos(a), h, PLATE_HALF * radius * Math.sin(a))
          soup.normal.push(n.x, n.y, n.z)
          soup.uv.push(UNDER, UNDER)
        }
      }
      soup.index.push(base, base+1, base+2, base+2, base+1, base+3)
    }
  }
}

export function buildPlateGeometry(detail: PlateDetail, variant = 0): THREE.BufferGeometry {
  const soup: Soup = { position: [], normal: [], uv: [], index: [] }
  appendFoot(soup, detail)
  appendSlab(soup, detail, variant)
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

/** Black obsidian (the canon lead, 24 December 2026): the glass and the ash on it. */
const GLASS = [0.012, 0.012, 0.018] as const, GLASS_ROUGH = 0.07
const ASH = [0.46, 0.45, 0.43] as const
/** The foot: the same glass left rough, a shade lighter so it is a shape and not a hole at dusk. */
const FOOT_GLASS = [0.03, 0.029, 0.031] as const, FOOT_LIGHT = [0.0075, 0.0072, 0.0078] as const
/** The ember in the crest of the rolled rim, and the light the ash itself holds, so a sign reads pale on dark glass by night as by day. */
const RIM_EMBER = [.14, .042, .009] as const, ASH_EMBER = [.22, .13, .061] as const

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
  const shine: N = uniform(new THREE.Vector4(0, 0, 0, 0)).onObjectUpdate(({ object }: N) => draw(object)?.shine)

  const disk = new THREE.DataTexture(drumModes(), GRID + 1, GRID + 1)
  disk.minFilter = disk.magFilter = THREE.LinearFilter
  disk.needsUpdate = true
  const p = uv() as N
  // Centre each grid point on its texel. Interpolate displacement before squaring.
  const coord = p.mul(.5).add(.5).mul(GRID).add(.5).div(GRID + 1)
  const modes = texture(disk, coord).level(float(0)).mul(255).sub(128).div(127)

  // How much ash the figure starting at `base` leaves at q (the plate's unit square times pi).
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
  const ash = Fn(() => {
    const amount = float(0).toVar()
    If(part.lessThan(0.96), () => {
      const q = p.mul(0.5).add(0.5).mul(Math.PI).toVar()
      const lines = mix(cover(q, 0, meta.y), cover(q, 8, meta.z), meta.x)
      // Ash is not paint: two scales of grain break the cover up.
      const speck = fastNoise3(vec3(p.x.mul(150), p.y.mul(150), 3.7)).mul(0.5).add(0.5)
      const drift = fastNoise3(vec3(p.x.mul(31), p.y.mul(31), 9.1)).mul(0.5).add(0.5)
      const inside = float(1).sub(smoothstep(ASH_REACH - 0.04, ASH_REACH + 0.05, part))
      amount.assign(clamp(lines.mul(speck.mul(speck).mul(1.1).add(drift.mul(0.25)).add(0.2)).mul(inside), 0, 1))
    })
    return amount
  })().toVar()
  // The glass keeps its own colour at every hour. The rolled rim alone holds an ember, a thin line
  // along its crest; the face is dark, so the ash is the brightest thing on it.
  const under = smoothstep(2.4, 3.2, part), rolled = smoothstep(1.05, RIM_CREST, part).mul(float(1).sub(smoothstep(RIM_CREST, RIM_DARK, part)))
  // The foot was never polished: two scales of pitting in its colour, its sheen and its little light.
  const pitted = Fn(() => {
    const rough = float(1).toVar()
    If(part.greaterThan(2.4).and(part.lessThan(STONE_FROM)), () => {
      const at = positionGeometry as N
      rough.assign(fastNoise3(at.mul(7)).mul(0.35).add(fastNoise3(at.mul(38)).mul(0.45)).add(1))
    })
    return rough
  })().toVar()
  const glassColour = vec3(...GLASS), ashColour = vec3(...ASH), ember = vec3(...ASH_EMBER)
  const drum = {
    colour: mix(mix(glassColour, vec3(...FOOT_GLASS).mul(pitted), under), ashColour, ash),
    // A little ash already dulls the glass. Blended evenly, a loose plate comes out half polished and the
    // sun's reflection spreads over the whole of it.
    rough: mix(mix(float(GLASS_ROUGH), clamp(pitted.mul(0.84), 0.6, 1), under), float(0.95), smoothstep(0, 0.22, ash)),
    light: mix(vec3(...RIM_EMBER).mul(rolled).add(vec3(...FOOT_LIGHT).mul(pitted).mul(under)), ember, ash).mul(glow),
  }
  // By 0 or 1, never between: a drum's own numbers come through untouched.
  plate.colorNode = mix(drum.colour, skin.xyz, stone)
  plate.roughnessNode = mix(drum.rough, skin.w, stone)
  plate.metalnessNode = shine.w
  plate.emissiveNode = mix(drum.light, shine.xyz, stone)
  if (curved) applyCurve(plate)

  // soft-particle-exempt: Ash lies on the chime plate like a decal. Depth fading would erase the pattern.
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
    plate, grains,
    setFrame(amount: number, seconds: number): void {
      glow.value = Number.isFinite(amount) ? Math.max(0, amount) : 1
      // Wrapped so the shader's single precision keeps the drift smooth after hours in a room.
      clock.value = Number.isFinite(seconds) ? ((seconds % CLOCK_WRAP) + CLOCK_WRAP) % CLOCK_WRAP : 0
    },
    dispose(): void { plate.dispose(); grains.dispose(); disk.dispose() },
  }
}
