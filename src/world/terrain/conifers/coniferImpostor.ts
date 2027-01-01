/**
 * Far conifers as baked impostors (issue 762).
 *
 * Every tree variant's hero mesh is rendered once, behind the loading cover (or one variant a
 * frame where a forest comes to stand in view, bakeImpostorSteps), from an 8 x 8
 * grid of directions over the upper hemisphere (a hemi-octahedral map), into one shared
 * atlas: colour with coverage, and the crown normal in the tree's own frame. A far tree is
 * then one camera-facing quad that blends nearby views and is lit
 * by the scene from the baked normal, so it shades like the mesh it stands in for and its
 * outline is the hero's outline. All far trees of every variant are one draw.
 *
 * Near the mid level's reach the impostor dissolves in with a screen-door dither that the
 * mid mesh mirrors, so the hand-over has no pop and no sorting.
 */
import { windPicture } from '../plantWind'
import * as THREE from 'three/webgpu'
import { CoveredPipelines } from '../../../core/coveredPipelines'
import { drain } from '../../../core/sliced'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import {
  Fn, If, abs, attribute, cameraPosition, cameraViewMatrix, clamp, cos, dot, float, floor, fract, max,
  mrt, normalize, positionLocal, property, screenCoordinate, sin, struct, texture, uniform, uv, varying,
  vec2, vec3, vec4, vertexColor, cross,
  length, log2, mix, smoothstep, step, screenSize, cameraProjectionMatrix, varyingProperty, round, positionPrevious, ivec2, textureLoad, output,
} from 'three/tsl'
import { CONIFER_ALPHA_CUTOFF, sprayTile, sprayUV, type SprayTile } from './coniferAtlas'
import { holdPlantAtNight } from '../barkGround'
import { ditherThreshold } from '../../lod/ditherThreshold'
import { useFoliageLighting } from './coniferMaterial'

export const IMPOSTOR_GRID = 8

/** Stop before a mip averages texels across cells. A phone frame divides
 * down to one texel, a desktop frame to five (#1136). */
export function lastPictureMip(frame: number): number {
  return Math.log2(frame & -frame)
}

// Reserve a texel around the tree in the bake, then undo that scale
// on the quad. Neither the leader nor the foot loses any height.
export const pictureExtent = (frame: number): number => (frame - 2) / frame
/**
 * The far fade: impostors dissolve out over the last share of their draw distance, within these
 * bounds in metres (12% of a phone's 1,200 m is 144 m). Over it a tree is screen-door dithered
 * like the near hand-over, so driving towards a far slope its trees fade in rather than pop.
 */
export const IMPOSTOR_FAR_BAND = { share: 0.12, min: 60, max: 200 } as const

export interface ImpostorVariant {
  /** Bounding radius about `centerY` at unit scale, the half height of a frame. */
  radius: number
  /**
   * Half the width of a frame at unit scale. The radius for most trees; for a tree baked upright
   * (a redwood, 62 m tall and 19 m across) its widest reach from the trunk's line, so the frame's
   * texels are spent on the tree and not on the air beside it.
   */
  halfWidth: number
  centerY: number
  /**
   * Metres inside which this variant is a mesh whatever the forest's mesh reach (a giant redwood's
   * far mesh, ConiferForest): its impostor starts at the farther of the two. Absent for the rest.
   */
  near?: number
  /** Baked upright (bakeImpostors): it fades in over the first half of the band, ahead of its mesh leaving. */
  upright?: boolean
  /** How far its crown's thin parts open to the sky, 1 for as baked (ConiferVariantDef.open). */
  open?: number
  /** Metres a spray is long (ConiferVariantDef.twigLength), or the usual length. */
  twigLength?: number
  /** Block origin in the atlas, in blocks. */
  col: number
  row: number
}

export interface ImpostorAtlas {
  color: THREE.Texture
  normal: THREE.Texture
  variants: ImpostorVariant[]
  cols: number
  rows: number
  frame: number
  bakeMs: number
  dispose(): void
}

/** Direction for a hemi-octahedral cell centre (cx, cy in 0..1). */
export function hemiOctDecode(cx: number, cy: number): THREE.Vector3 {
  const u = cx * 2 - 1, v = cy * 2 - 1
  const px = (u + v) / 2, pz = (u - v) / 2
  const y = 1 - Math.abs(px) - Math.abs(pz)
  return new THREE.Vector3(px, y, pz).normalize()
}

/** Cell coordinates in 0..1 for an upper hemisphere direction. */
export function hemiOctEncode(d: THREE.Vector3): [number, number] {
  const y = Math.max(0, d.y)
  const s = Math.abs(d.x) + y + Math.abs(d.z)
  const px = d.x / s, pz = d.z / s
  return [(px + pz + 1) / 2, (px - pz + 1) / 2]
}

/** A filled texel's alpha: colour to filter from, far below the alpha test, cleared by the last pass. */
const SPREAD_MARK = 1 / 255
/**
 * Multi-radius edge dilation reach in texels (#1495, matching Three.js r188 ImpostorAtlas):
 * searches nearest-ring-first out to 8 texels so deep mipmaps on distant conifers have zero
 * dark or pale silhouette fringing while keeping trunk bark separated from needles.
 */
export const IMPOSTOR_DILATION_RADII = [1, 2, 4, 8] as const
const SPREAD_RING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const

/** Phone 2-to-3-view transition band for the smallest barycentric weight (#1495). */
export const PHONE_THREE_VIEW_LO = 0.22
export const PHONE_THREE_VIEW_HI = 1 / 3

/**
 * Pure CPU mirror of the phone view-blend weight solver (#1495):
 * drops the weakest view when `dropped <= 0.22` (two texture reads per atlas), and smoothly
 * recovers all three continuous barycentric weights approaching the 3-way tie (`1/3`) so
 * circling a conifer near ~20 degrees elevation never snaps height or silhouette.
 */
export function phoneImpostorWeights(wA: number, wB: number, wC: number): {
  order: [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2]
  weights: [number, number, number]
} {
  const dropA = wA < wB && wA < wC
  const dropB = !dropA && wB <= wA && wB < wC
  const order: [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] = dropA ? [1, 2, 0] : dropB ? [0, 2, 1] : [0, 1, 2]
  const w1 = dropA ? wB : wA
  const w2 = dropA || dropB ? wC : wB
  const dropped = dropA ? wA : dropB ? wB : wC
  const firstWeight = Math.max(1e-5, w1 - dropped)
  const secondWeight = Math.max(1e-5, w2 - dropped)
  const total = firstWeight + secondWeight
  const tRaw = Math.max(0, Math.min(1, (dropped - PHONE_THREE_VIEW_LO) / (PHONE_THREE_VIEW_HI - PHONE_THREE_VIEW_LO)))
  const t = tRaw * tRaw * (3 - 2 * tRaw)
  return {
    order,
    weights: [
      (firstWeight / total) * (1 - t) + w1 * t,
      (secondWeight / total) * (1 - t) + w2 * t,
      dropped * t,
    ],
  }
}

/** True when the renderer supports Three.js MRT baking (`setMRT`/`getMRT`). */
export function canBakeImpostorMrt(renderer: THREE.WebGPURenderer): boolean {
  return typeof (renderer as { setMRT?: unknown }).setMRT === 'function'
    && typeof (renderer as { getMRT?: unknown }).getMRT === 'function'
}

const ImpostorDilateStruct = struct({ color: 'vec4', normal: 'vec4' }, 'ImpostorDilate')

/**
 * Single-pass MRT multi-radius `[1, 2, 4, 8]` edge-dilation material (#1495).
 * Reads baked `color` (`output`) and `normal` together by integer texel coordinate, preserves
 * every covered texel verbatim, and fills empty texels out to 8 texels from the nearest covered
 * ring within the same view cell (zero cross-cell bleed, zero alpha leakage).
 */
export function buildMrtDilateMaterial(fromColor: THREE.Texture, fromNormal: THREE.Texture, frame: number): THREE.NodeMaterial {
  const material = new THREE.NodeMaterial()
  material.name = 'Conifer impostor MRT edge dilation'
  material.depthTest = false
  material.depthWrite = false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dilated = (Fn as any)(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const at: any = ivec2(floor(screenCoordinate.xy))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hereC: any = textureLoad(fromColor, at)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hereN: any = textureLoad(fromNormal, at)
    const outC = hereC.toVar()
    const outN = hereN.toVar()
    If(hereC.a.lessThan(SPREAD_MARK * 0.5), () => {
      const first = ivec2(floor(screenCoordinate.xy.div(frame)).mul(frame))
      const lastPixel = first.add(ivec2(frame - 1, frame - 1))
      const found = float(0).toVar()
      const sumC = vec3(0, 0, 0).toVar()
      const sumN = vec3(0, 0, 0).toVar()
      for (const reach of IMPOSTOR_DILATION_RADII) {
        If(found.equal(0), () => {
          for (const [dx, dy] of SPREAD_RING) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const p: any = (clamp as any)(at.add(ivec2(dx * reach, dy * reach)), first, lastPixel)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const tapC: any = textureLoad(fromColor, p)
            If(tapC.a.greaterThan(SPREAD_MARK * 0.5), () => {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const tapN: any = textureLoad(fromNormal, p)
              sumC.addAssign(tapC.rgb)
              sumN.addAssign(tapN.rgb)
              found.addAssign(1)
            })
          }
        })
      }
      If(found.greaterThan(0), () => {
        const inv = float(1).div(found)
        outC.assign(vec4(sumC.mul(inv), 0))
        outN.assign(vec4(sumN.mul(inv), 0))
      })
    })
    return ImpostorDilateStruct(outC, outN)
  })().toVar()
  // NodeMaterial uses fragmentNode directly when it is an OutputStructNode (MRTNode).
  material.fragmentNode = mrt({ output: dilated.get('color'), normal: dilated.get('normal') })
  return material
}

/**
 * Single-pass MRT dilation from `fromTarget` into `toTarget` (`count: 2`), generating mipmaps
 * for both attachments on completion (#1495).
 */
function* spreadEdgesMrt(
  renderer: THREE.WebGPURenderer,
  fromTarget: THREE.RenderTarget,
  toTarget: THREE.RenderTarget,
  frame: number,
  inView: boolean,
): Generator<void, void> {
  const material = buildMrtDilateMaterial(fromTarget.textures[0], fromTarget.textures[1], frame)
  const quad = new THREE.QuadMesh(material)
  try {
    yield* onceBuilt(renderer, inView, real => borrow(renderer, () => {
      for (const tex of toTarget.textures) tex.mipmapsAutoUpdate = real
      renderer.autoClear = false
      renderer.setMRT(null)
      renderer.setRenderTarget(toTarget)
      quad.render(renderer)
    }))
    yield
  } finally { material.dispose() }
}

/**
 * Draw, and `inView` ask for the draw's shaders first: they are built off the main thread, and the steps in between
 * wait for them. A frame of the game that builds one itself stands still for as long as it takes (#1247).
 * `draw` is told whether it is the real one; the first only finds out what has to be built and paints nothing.
 */
function* onceBuilt(renderer: THREE.WebGPURenderer, inView: boolean, draw: (real: boolean) => void): Generator<void, void> {
  const ahead = inView ? CoveredPipelines.forRenderer(renderer, {}) : null
  if (ahead) {
    ahead.runHelpers(() => draw(false), false)
    let built = !ahead.pendingCount
    if (!built) void ahead.ready().then(() => { built = true })
    while (!built) yield
  }
  draw(true)
}

/**
 * Spread a baked target's values outward from every covered texel into the empty ones beside it,
 * before its mips are made. Filtering at a leaf's or a trunk's edge then takes the tree's own colour
 * and its own normal: the clear colour is a green that fringes red bark, and the clear normal decodes
 * to straight up, which lit every outline as if it faced the sky. Coverage is left as baked.
 * Two passes, with a pause after each, and `inView` before each until its shader is built.
 */
function* spreadEdges(renderer: THREE.WebGPURenderer, target: THREE.RenderTarget, srgb: boolean, frame: number, pine: ImpostorVariant | undefined, inView: boolean): Generator<void, void> {
  const { width, height } = target
  const scratch = new THREE.RenderTarget(width, height, { depthBuffer: false, generateMipmaps: false })
  scratch.texture.minFilter = THREE.NearestFilter
  scratch.texture.magFilter = THREE.NearestFilter
  // The same encoding as the target, so the texels that only pass through keep their values.
  if (srgb) scratch.texture.colorSpace = THREE.SRGBColorSpace
  const pass = function* (from: THREE.Texture, to: THREE.RenderTarget, last: boolean): Generator<void, void> {
    const material = new THREE.NodeMaterial()
    material.name = 'Conifer impostor edge spread'
    material.depthTest = false
    material.depthWrite = false
    const mark = float(last ? 0 : SPREAD_MARK)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    material.fragmentNode = (Fn as any)(() => {
      // Texel fetches by pixel, so nothing here depends on which way up a target is sampled.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const at: any = ivec2(floor(screenCoordinate.xy))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const here: any = textureLoad(from, at)
      const out = here.toVar()
      If(here.a.lessThan(SPREAD_MARK * 0.5), () => {
        const found = float(0).toVar()
        const sum = vec3(0, 0, 0).toVar()
        const first = ivec2(floor(screenCoordinate.xy.div(frame)).mul(frame))
        const lastPixel = first.add(ivec2(frame - 1, frame - 1))
        for (const reach of IMPOSTOR_DILATION_RADII) {
          If(found.equal(0), () => {
            for (const [dx, dy] of SPREAD_RING) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const tap: any = textureLoad(from, (clamp as any)(at.add(ivec2(dx * reach, dy * reach)), first, lastPixel))
              If(tap.a.greaterThan(SPREAD_MARK * 0.5), () => {
                sum.addAssign(tap.rgb)
                found.addAssign(1)
              })
            }
          })
        }
        If(found.greaterThan(0), () => { out.assign(vec4(sum.div(found), mark)) })
      }).ElseIf(here.a.lessThan(CONIFER_ALPHA_CUTOFF * 0.5), () => {
        // Filled by the pass before: keep the colour, and on the last pass give back zero coverage.
        out.assign(vec4(here.rgb, mark))
      })
      return out
    })()
    const quad = new THREE.QuadMesh(material)
    try {
      yield* onceBuilt(renderer, inView, real => borrow(renderer, () => {
        // Rendering into the target again makes its mips, now from the spread values.
        if (real && last) to.texture.mipmapsAutoUpdate = true
        renderer.setRenderTarget(to)
        quad.render(renderer)
      }))
    } finally { material.dispose() }
  }
  try {
    yield* pass(target.texture, scratch, false)
    yield
    yield* pass(scratch.texture, target, true)
    yield
  } finally { deferTextureDispose(scratch) }
}

/** Draw with the renderer's target, MRT, clear colour and clearing, and put them back: the game's own frames come in between. */
function borrow(renderer: THREE.WebGPURenderer, draw: () => void): void {
  const target = renderer.getRenderTarget(), autoClear = renderer.autoClear
  const clear = renderer.getClearColor(new THREE.Color()), clearAlpha = renderer.getClearAlpha()
  const hasMrt = canBakeImpostorMrt(renderer)
  const prevMrt = hasMrt ? renderer.getMRT() : null
  renderer.autoClear = true
  try { draw() } finally {
    if (hasMrt) renderer.setMRT(prevMrt)
    renderer.setRenderTarget(target)
    renderer.setClearColor(clear, clearAlpha)
    renderer.autoClear = autoClear
  }
}

// Edge-on pine cards can request even the 1 x 1 mip, which mixes every
// tile. Stop at the last separate mip and inset by half a texel of the
// coarser level in the trilinear read.
function bakeSample(map: THREE.Texture) {
  const st = uv()
  if (!map.userData.coniferAtlas) return texture(map, st)
  const side = (map.image as { width: number }).width
  const footprint = max(length(st.dFdx()), length(st.dFdy())).mul(side)
  const level = log2(footprint.max(1)).min(Math.log2(side / 4))
  const inset = level.ceil().exp2().mul(0.5 / side)
  // Sierra spray and pine bark each occupy one square of the 4 x 4 atlas.
  const origin = floor(st.mul(4)).mul(0.25)
  return texture(map, clamp(st, origin.add(inset), origin.add(0.25).sub(inset))).level(level)
}

/**
 * Render every geometry from IMPOSTOR_GRID^2 directions into a colour and a normal atlas.
 * `foliage` is the live material's atlas texture: the bake uses the same sprays.
 * `upright[i]` fits variant i's frame across and up separately (ImpostorVariant.halfWidth): for a
 * tree far taller than it is wide. Every frame's right axis is level, at the pole too (frameBasis),
 * so the tree's widest reach from its trunk line holds it from every direction.
 * `lights`, 0 to 1 per fragment, goes into the normal atlas's alpha for a plant with small lights of its
 * own; without it that alpha repeats the coverage.
 * `fitted[i]` fits variant i's frame across as `upright` does, without the redwoods' coverage gain (#1256).
 * A sparse crown can include its extra shoots and fit the width independently
 * without opting into the redwoods' fade and coverage compensation (#1136).
 */
export function bakeImpostors(renderer: THREE.WebGPURenderer, geometries: THREE.BufferGeometry[], sprays: THREE.Texture,
  frame: number, upright?: readonly boolean[], lights?: THREE.Node<'float'>,
  fitted?: readonly boolean[],
  sparse?: { index: number; shoots: THREE.BufferGeometry }): ImpostorAtlas {
  return drain(bakeImpostorSteps(renderer, geometries.length, i => geometries[i], sprays, frame, upright, lights, fitted, sparse, false))
}

/**
 * The same atlas a step at a time. `oneByOne` makes and paints one kind to a step, for a forest already in view (#1247),
 * and passes the steps before a shader's first use while it is built; otherwise every kind is painted in one draw.
 * Ended early, it takes back what it made.
 */
export function* bakeImpostorSteps(renderer: THREE.WebGPURenderer, count: number, geometryOf: (kind: number) => THREE.BufferGeometry,
  sprays: THREE.Texture, frame: number, upright?: readonly boolean[], lights?: THREE.Node<'float'>, fitted?: readonly boolean[],
  sparse?: { index: number; shoots: THREE.BufferGeometry }, oneByOne = true): Generator<void, ImpostorAtlas> {
  // Frames with unlike texels across and up, whose edges take the tree's own colour.
  const fine = !!upright?.some(Boolean) || !!fitted?.some(Boolean)
  let bakeMs = 0, began = performance.now()
  const pause = function* (): Generator<void, void> {
    if (!oneByOne) return
    bakeMs += performance.now() - began
    yield
    began = performance.now()
  }
  const n = IMPOSTOR_GRID
  // Two rows of blocks for up to eight variants, three for up to twelve and four beyond, keeping the
  // atlas compact: sixteen variants pack 4 by 4.
  const blockRows = count > 12 ? 4 : count > 8 ? 3 : 2
  const cols = Math.ceil(count / blockRows)
  const rows = Math.ceil(count / cols)
  const width = cols * n * frame, height = rows * n * frame
  const useMrt = canBakeImpostorMrt(renderer)
  const makeSingle = (srgb: boolean) => {
    const target = new THREE.RenderTarget(width, height, { depthBuffer: true, generateMipmaps: true })
    target.texture.minFilter = THREE.LinearMipmapLinearFilter
    target.texture.magFilter = THREE.LinearFilter
    if (srgb) target.texture.colorSpace = THREE.SRGBColorSpace
    // The draw picks its mip from the projected height. Keep the taps
    // bilinear within each level so none reaches over the cell border.
    return target
  }
  const makeMrtTarget = (depthBuffer: boolean, generateMipmaps: boolean) => {
    const target = new THREE.RenderTarget(width, height, { count: 2, depthBuffer, generateMipmaps })
    // Names must match the MRTNode keys ('output', 'normal') during bake/dilation.
    target.textures[0].name = 'output'
    target.textures[1].name = 'normal'
    target.textures[0].colorSpace = THREE.SRGBColorSpace
    const minF = generateMipmaps ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter
    const magF = generateMipmaps ? THREE.LinearFilter : THREE.NearestFilter
    for (const tex of target.textures) {
      tex.minFilter = minF
      tex.magFilter = magF
    }
    return target
  }
  // In MRT mode with fitted frames (`fine`), bake into a scratch target with the depth buffer,
  // then run one MRT [1, 2, 4, 8] edge-dilation pass directly into `atlasTarget` (no persistent depth buffer).
  const mrtAtlasTarget = useMrt ? makeMrtTarget(!fine, true) : null
  const mrtBakeTarget = useMrt && fine ? makeMrtTarget(true, false) : null
  const colorTarget = useMrt ? null : makeSingle(true)
  const normalTarget = useMrt ? null : makeSingle(false)
  if (colorTarget) colorTarget.texture.name = 'Conifer impostor colour'
  if (normalTarget) normalTarget.texture.name = 'Conifer impostor normal'
  const clearMrt = useMrt
    ? mrt({ output, normal: vec4(0.5, 0.5, 0, 0) })
        .setClearColor('output', 0x2c4630, 0)
        .setClearColor('normal', new THREE.Color().setRGB(0.5, 0.5, 0, THREE.LinearSRGBColorSpace), 0)
    : null

  // The pine needs a bounded read for its fine shoots. Applying that LOD to
  // the other meshes loses anisotropic filtering on edge-on redwood sprays.
  const materials = (pine: boolean) => {
    const colour = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
    const tex = pine ? bakeSample(sprays) : texture(sprays, uv())
    let albedo = tex.rgb
    if (!pine && upright?.some(Boolean)) {
      // At a metre per texel the coarsest spray mips pull cinnamon from
      // the adjoining bark tile. Limit the red channel to the needle
      // palette here, before edge spreading. Keep wood and alpha intact.
      const [u, v] = sprayUV('pine', 0, 0)
      const [endU, endV] = sprayUV('pine', 1, 1)
      const needle = uv().x.greaterThanEqual(u).and(uv().x.lessThanEqual(endU))
        .and(uv().y.greaterThanEqual(v)).and(uv().y.lessThanEqual(endV))
      albedo = vec3(needle.select(tex.r.min(tex.g.mul(0.4)), tex.r), tex.g, tex.b)
    }
    colour.colorNode = albedo.mul(vertexColor())
    colour.opacityNode = tex.a
    colour.alphaTest = CONIFER_ALPHA_CUTOFF
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const packedNormal = vec3(octEncode(attribute('normal', 'vec3')).mul(0.5).add(0.5) as any, attribute('leaf', 'float'))
    if (useMrt) {
      // Single-pass MRT bake (#1495): write albedo to attachment 0 ('output') and packed crown
      // normal + leaf weight + opaque coverage/lights to attachment 1 ('normal') in one geometry
      // pass. Fragments failing `alphaTest` are already discarded and Three.js forces opaque
      // `output.a = 1.0`, so `normal.a` must also write `1.0` (never raw `tex.a`) when `lights`
      // is absent, keeping `normalTex.a` identical to `colorTex.a` for close twig-edge blending.
      colour.mrtNode = mrt({ normal: vec4(packedNormal, lights ?? float(1)) })
      return { colour, normals: null as THREE.MeshBasicNodeMaterial | null }
    }
    const normals = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
    // Crown normal in two channels and the foliage weight in the third, so impostors light
    // their bark and sprays as the meshes do.
    normals.colorNode = packedNormal
    normals.opacityNode = tex.a
    normals.alphaTest = CONIFER_ALPHA_CUTOFF
    if (lights) normals.outputNode = vec4(output.rgb, lights)
    return { colour, normals }
  }
  const regular = materials(false)
  const pine = sparse ? materials(true) : undefined

  const scene = new THREE.Scene()
  const variants: ImpostorVariant[] = []
  const m = new THREE.Matrix4(), basis = new THREE.Matrix4(), shift = new THREE.Matrix4(), place = new THREE.Matrix4()
  const meshes: THREE.InstancedMesh[] = []
  const built = new Set<typeof regular>()
  let standing: { mesh: THREE.InstancedMesh; look: typeof regular }[] = []
  const placeKind = (i: number): void => {
    const geometry = geometryOf(i)
    const shoots = sparse?.index === i ? sparse.shoots : undefined
    const parts = shoots ? [geometry, shoots] : [geometry]
    const box = new THREE.Box3()
    for (const part of parts) {
      part.computeBoundingBox()
      box.union(part.boundingBox!)
    }
    const centerY = (box.min.y + box.max.y) / 2
    // A sphere round the vertical centre that holds every vertex.
    let radius = 0, across = 0
    for (const part of parts) {
      const pos = part.getAttribute('position')
      for (let k = 0; k < pos.count; k++) {
        radius = Math.max(radius, Math.hypot(pos.getX(k), pos.getY(k) - centerY, pos.getZ(k)))
        across = Math.max(across, Math.hypot(pos.getX(k), pos.getZ(k)))
      }
    }
    radius /= pictureExtent(frame)
    // An upright or fitted frame is as wide as the tree's widest reach, with a texel and a half of empty gutter
    // each side so the next frame's edge never filters into it.
    const halfWidth = upright?.[i] || fitted?.[i] || shoots ? Math.min(radius, across / (1 - 3 / frame)) : radius
    const col = i % cols, row = Math.floor(i / cols)
    variants.push({ radius, halfWidth, centerY, col, row, upright: !!upright?.[i] })
    const look = shoots && pine ? pine : regular
    const layers = parts.map(part => new THREE.InstancedMesh(part, look.colour, n * n))
    for (let fy = 0; fy < n; fy++) for (let fx = 0; fx < n; fx++) {
      const d = hemiOctDecode((fx + 0.5) / n, (fy + 0.5) / n)
      const { right, up } = frameBasis(d)
      // Rows of the rotation are the frame's right, up and view: the view direction maps to +z.
      basis.set(right.x, right.y, right.z, 0, up.x, up.y, up.z, 0, d.x, d.y, d.z, 0, 0, 0, 0, 1)
      shift.makeTranslation(0, -centerY, 0)
      const cell = frame / (2 * radius)
      place.makeTranslation((col * n + fx + 0.5) * frame, (row * n + fy + 0.5) * frame, 0)
      m.copy(place).multiply(new THREE.Matrix4().makeScale(frame / (2 * halfWidth), cell, cell)).multiply(basis).multiply(shift)
      for (const mesh of layers) mesh.setMatrixAt(fy * n + fx, m)
    }
    for (const mesh of layers) {
      mesh.frustumCulled = false
      meshes.push(mesh)
      standing.push({ mesh, look })
      scene.add(mesh)
    }
  }
  /** Paint what stands in the scene into both targets, over what they hold unless this is the first. */
  const draw = (first: boolean, last: boolean): void => borrow(renderer, () => {
    const depth = Math.max(...variants.map(v => v.radius)) * frame
    const camera = new THREE.OrthographicCamera(0, width, height, 0, -depth * 4, depth * 4)
    camera.position.z = depth * 2
    camera.updateProjectionMatrix()
    renderer.autoClear = first
    if (useMrt && mrtAtlasTarget && clearMrt) {
      const target = mrtBakeTarget ?? mrtAtlasTarget
      for (const tex of target.textures) tex.mipmapsAutoUpdate = last && !fine
      renderer.setClearColor(0x2c4630, 0)
      renderer.setMRT(clearMrt)
      renderer.setRenderTarget(target)
      for (const { mesh, look } of standing) mesh.material = look.colour
      renderer.render(scene, camera)
      return
    }
    // Two-pass fallback when renderer lacks MRT support.
    for (const target of [colorTarget!, normalTarget!]) target.texture.mipmapsAutoUpdate = last && !fine
    renderer.setClearColor(0x2c4630, 0)
    renderer.setRenderTarget(colorTarget!)
    for (const { mesh, look } of standing) mesh.material = look.colour
    renderer.render(scene, camera)
    for (const { mesh, look } of standing) mesh.material = look.normals!
    renderer.setClearColor(0x808000, 0)
    renderer.setRenderTarget(normalTarget!)
    renderer.render(scene, camera)
  })
  const paint = function* (first: boolean, last: boolean): Generator<void, void> {
    const fresh = standing.some(({ look }) => !built.has(look))
    for (const _ of onceBuilt(renderer, oneByOne && fresh, real => draw(first, real && last))) yield* pause()
    for (const { look } of standing) built.add(look)
    scene.clear()
    standing = []
  }
  const dispose = (): void => {
    if (mrtAtlasTarget) deferTextureDispose(mrtAtlasTarget)
    if (colorTarget) deferTextureDispose(colorTarget)
    if (normalTarget) deferTextureDispose(normalTarget)
  }
  let whole = false
  try {
    for (let i = 0; i < count; i++) {
      placeKind(i)
      const last = i === count - 1
      if (!oneByOne && !last) continue
      yield* paint(!oneByOne || i === 0, last)
      yield* pause()
    }
    // Only for an atlas with fitted frames, the same switch as the anisotropy above: every other
    // atlas (fire flora) keeps the texels it has always had.
    if (fine) {
      if (useMrt && mrtBakeTarget && mrtAtlasTarget) {
        for (const _ of spreadEdgesMrt(renderer, mrtBakeTarget, mrtAtlasTarget, frame, oneByOne)) yield* pause()
      } else {
        const isolated = sparse && variants[sparse.index]
        for (const _ of spreadEdges(renderer, colorTarget!, true, frame, isolated, oneByOne)) yield* pause()
        for (const _ of spreadEdges(renderer, normalTarget!, false, frame, isolated, oneByOne)) yield* pause()
      }
    }
    if (mrtAtlasTarget) {
      mrtAtlasTarget.textures[0].name = 'Conifer impostor colour'
      mrtAtlasTarget.textures[1].name = 'Conifer impostor normal'
    }
    whole = true
  } finally {
    if (mrtBakeTarget) deferTextureDispose(mrtBakeTarget)
    for (const mesh of meshes) mesh.dispose()
    regular.colour.dispose()
    regular.normals?.dispose()
    pine?.colour.dispose()
    pine?.normals?.dispose()
    if (!whole) dispose()
  }
  const outColor = mrtAtlasTarget ? mrtAtlasTarget.textures[0] : colorTarget!.texture
  const outNormal = mrtAtlasTarget ? mrtAtlasTarget.textures[1] : normalTarget!.texture
  return { color: outColor, normal: outNormal, variants, cols, rows, frame, bakeMs: bakeMs + performance.now() - began, dispose }
}

export function frameBasis(d: THREE.Vector3): { right: THREE.Vector3; up: THREE.Vector3 } {
  const ref = Math.abs(d.y) > 0.999 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0)
  const right = new THREE.Vector3().crossVectors(ref, d).normalize()
  const up = d.y < 0 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3().crossVectors(d, right).normalize()
  return { right, up }
}

/** Shader counterpart of frameBasis. Below the centre we sample the horizon view.
 * Keep that picture upright too, or the top leans towards the eye and grows on a slope. */
export function impostorBasis(toCam: THREE.Node<'vec3'>) {
  const view = normalize(toCam)
  const ref = abs(view.y).greaterThan(0.999).select(vec3(0, 0, -1), vec3(0, 1, 0))
  const right = normalize(cross(ref, view))
  const up = view.y.lessThan(0).select(vec3(0, 1, 0), normalize(cross(view, right)))
  return { right, up }
}

/** Uniforms the forest drives each frame. */
export interface ImpostorUniforms {
  /** Where impostors finish fading in, and the band they fade over (metres). */
  near: { value: number }
  band: { value: number }
  /** World size for the wrap, 0 for none. */
  worldSize: { value: number }
  /** Trees further than this are not drawn. */
  far: { value: number }
}

/**
 * Per instance: `tree` = (x, y, z, yaw) at the foot, `form` = (girth, height, variant, tint).
 * The geometry is one quad, all instances.
 */
export function impostorGeometry(capacity: number): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2))
  g.setIndex([0, 1, 2, 0, 2, 3])
  g.setAttribute('tree', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4))
  g.setAttribute('form', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4))
  g.instanceCount = 0
  return g
}

export { ditherThreshold }

/** Octahedral encoding of a unit normal into two channels, y up (bake). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const octEncode = (Fn as any)(([n]: [any]) => {
  const s = abs(n.x).add(abs(n.y)).add(abs(n.z))
  const a = n.x.div(s), b = n.z.div(s)
  const sa = a.greaterThanEqual(0).select(float(1), float(-1)), sb = b.greaterThanEqual(0).select(float(1), float(-1))
  const fa = (float(1) as any).sub(abs(b)).mul(sa), fb = (float(1) as any).sub(abs(a)).mul(sb)
  return n.y.lessThan(0).select(vec2(fa, fb), vec2(a, b))
})

/** The inverse of octEncode (impostor). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const octDecode = (Fn as any)(([e]: [any]) => {
  const y = (float(1) as any).sub(abs(e.x)).sub(abs(e.y))
  const sx = e.x.greaterThanEqual(0).select(float(1), float(-1)), sz = e.y.greaterThanEqual(0).select(float(1), float(-1))
  const x = y.lessThan(0).select((float(1) as any).sub(abs(e.y)).mul(sx), e.x)
  const z = y.lessThan(0).select((float(1) as any).sub(abs(e.x)).mul(sz), e.y)
  return normalize(vec3(x, y, z))
})

/**
 * Twigs on a distant tree's edge (#1256). A phone's picture is 64 texels up a 20 m fir, so at 42 m a
 * texel covers some six pixels and the outline is square blocks. There the painted spray decides which
 * pixels between clearly in and clearly out are leaf.
 */
export interface TwigEdges {
  /** The live spray atlas. */
  sprays: THREE.Texture
  /** The spray of each variant in the picture atlas; none keeps that variant's plain edge. */
  tiles: readonly (SprayTile | undefined)[]
  /** 0 for the plain edge, 1 for full twigs. */
  strength: () => number
  /** How much light and shade the same spray draws inside the crown (#1498). */
  shade: () => number
  /** On top of each kind's own openness, for all of them. */
  open: () => number
  /** The share of the leaf sheen that a crown's leaves give together. */
  sheen: () => number
}
/**
 * The leaves are whole sprays laid in two layers of bricks, each spray turned and flipped by its own
 * brick's number, so that no row, rib or mirror line shows (#1498). In metres and radians.
 */
const TWIG_LENGTH = 1.3
const TWIG_LAYERS = [{ turn: 0.17, size: 1 }, { turn: -0.78, size: 0.86 }] as const
/** How far a spray may turn from its layer, both ways together, and how much it overhangs its brick. */
const TWIG_TURN = 1.5
const TWIG_GROW = 1.15
/** The most a spray may be fainter than the next, so that the gaps between them are of all sizes. */
const TWIG_VARY = 0.4
/** Light on the leaves of a spray, and in the shade between them. */
const TWIG_SHADE = { deep: 0.4, lit: 1.25 }
/** How much of a crown is leaves in front: there the two above cancel out. For where the leaves are too small to draw. */
const TWIG_FRONT = (1 - TWIG_SHADE.deep) / (TWIG_SHADE.lit - TWIG_SHADE.deep)
/** Mean alpha of both layers together where one spray's own is `mean`; the overhang adds a fifth. */
export const twigMean = (mean: number): number => 1 - (1 - Math.min(1, mean * 1.2 * (1 - TWIG_VARY / 2))) ** 2
/** The most of the alpha a spray may add or take. */
const TWIG_REACH = 0.8

/**
 * How strongly a spray of mean alpha `mean` may push the coverage without a leaf in clear air or a hole
 * in a full crown. With a spray's alpha d, coverage + push * (d - mean) crosses the alpha test for the
 * same share of an even edge as the plain coverage does, so the outline neither swells nor thins.
 * `full` is what a full texel's coverage is after its gain.
 */
export function twigPush(mean: number, full = 1): number {
  const spare = 0.08
  return Math.max(0, Math.min(TWIG_REACH, (CONIFER_ALPHA_CUTOFF - spare) / (1 - mean), (full * (1 - spare / 4) - CONIFER_ALPHA_CUTOFF) / mean))
}

/**
 * Desktop blends three baked views. Phones usually read only the two strongest views,
 * adding the third near a three-way tie (#1495). `glow` turns the baked lights into the light they
 * give, for an atlas baked with them: no read beyond the normal's own. Such a plant is also held up at night as its
 * near shape is (`holdPlantAtNight`).
 */
export function impostorMaterial(atlas: ImpostorAtlas, uniforms: ImpostorUniforms, views: 2 | 3 = 3,
  glow?: (lights: THREE.Node<'float'>) => THREE.Node<'vec3'>, twigs?: TwigEdges): THREE.MeshStandardNodeMaterial {
  const n = IMPOSTOR_GRID
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, metalness: 0, side: THREE.DoubleSide })
  material.name = 'Conifer impostors'
  material.userData.foliage = true
  const tree = attribute('tree', 'vec4'), form = attribute('form', 'vec4')
  const near = uniform(uniforms.near.value).onRenderUpdate(() => uniforms.near.value)
  const band = uniform(uniforms.band.value).onRenderUpdate(() => uniforms.band.value)
  const worldSize = uniform(uniforms.worldSize.value).onRenderUpdate(() => uniforms.worldSize.value)
  const far = uniform(uniforms.far.value).onRenderUpdate(() => uniforms.far.value)
  // Variant table as constants: radius, centre height and block per variant index.
  const table = atlas.variants
  const pick = (f: (v: ImpostorVariant) => number): THREE.Node<'float'> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let node: any = float(f(table[0]))
    if (table.every(v => f(v) === f(table[0]))) return node
    // One step for each change along the table: neighbours alike share theirs.
    for (let i = 1; i < table.length; i++) if (f(table[i]) !== f(table[i - 1])) node = form.z.greaterThan(i - 0.5).select(float(f(table[i])), node)
    return node as THREE.Node<'float'>
  }
  const radius = pick(v => v.radius), halfWidth = pick(v => v.halfWidth), centerY = pick(v => v.centerY)
  const col = pick(v => v.col), row = pick(v => v.row)
  // Where a variant has a mesh reach of its own its impostor starts there; an atlas with none
  // (every atlas before redwoods) keeps the one uniform.
  const meshReach = table.some(v => (v.near ?? 0) > 0) ? max(near, pick(v => v.near ?? 0)) : near
  // Every pictured tree's impostor is whole by the middle of the band, where its 3D mesh starts
  // to leave (coniferMaterial.ts leavesLate), so one of the two forms is always solid (#1109).
  const riseBand = band.mul(0.5)

  // Three baked views round the true direction, blended by barycentric weight, so the
  // image turns smoothly as you pass instead of snapping every 22 degrees.
  // Pack the vertex-computed yaw with the first view to stay within the varying limit.
  const viewA = varyingProperty('vec4', 'vImpostorUVA')
  const uvA = viewA.xy, yawCS = viewA.zw
  const viewB = varyingProperty('vec4', 'vImpostorUVB')
  const uvB = viewB.xy, mip = viewB.z, inset = viewB.w
  const uvC = varyingProperty('vec2', 'vImpostorUVC')
  const phoneWeights = property('vec3')
  const weights = views === 3 ? varyingProperty('vec3', 'vImpostorWeights')
    : varying(phoneWeights, 'vImpostorWeights').setInterpolation('flat')
  // Four values of the whole tree in one: a device need only pass 16 variables between the stages (#1256).
  const whole = varyingProperty('vec4', 'vImpostorWhole')
  const fade = whole.x, yawV = whole.y, coverageGain = whole.z, tint = whole.w
  // Twig edges: the spray's place in its atlas; the pixel's place in sprays, in the tree's own frame,
  // with the spray's mip and how far thin parts open; and the push, the spray's mean, how much of the effect is left here, and the mips to step down.
  const twigTile = twigs ? varyingProperty('vec4', 'vImpostorTwigTile') : null
  const twigAt = twigs ? varyingProperty('vec4', 'vImpostorTwigAt') : null
  const twigHow = twigs ? varyingProperty('vec4', 'vImpostorTwigHow') : null
  const twigStrength = twigs ? uniform(twigs.strength()).onRenderUpdate(() => twigs.strength()) : null
  const twigShade = twigs ? uniform(twigs.shade()).onRenderUpdate(() => twigs.shade()) : null
  const twigSheen = twigs ? uniform(twigs.sheen()).onRenderUpdate(() => twigs.sheen()) : null
  const allOpen = twigs ? uniform(twigs.open()).onRenderUpdate(() => twigs.open()) : null

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  material.positionNode = Fn((_: unknown[], builder: any) => {
    const girth = form.x, height = form.y, yaw = tree.w
    const base = tree.xyz.toVar()
    // Draw each tree at the image nearest the camera across the world's seam.
    If(worldSize.greaterThan(0), () => {
      base.x.addAssign(worldSize.mul(round(cameraPosition.x.sub(base.x).div(worldSize))))
      base.z.addAssign(worldSize.mul(round(cameraPosition.z.sub(base.z).div(worldSize))))
    })
    const center = base.add(vec3(0, centerY.mul(height), 0))
    const toCam = cameraPosition.sub(center).toVar()
    const dist = length(cameraPosition.sub(base))
    // View direction in the tree's unit frame: undo its yaw and its stretch.
    const c = cos(yaw), s = sin(yaw)
    const local = vec3(c.mul(toCam.x).sub(s.mul(toCam.z)), toCam.y, s.mul(toCam.x).add(c.mul(toCam.z)))
    const d = normalize(local.div(vec3(girth, height, girth))).toVar()
    d.y.assign(max(d.y, 0.02))
    const sum = abs(d.x).add(d.y).add(abs(d.z))
    const px = d.x.div(sum), pz = d.z.div(sum)
    // Continuous grid position, cell centres at whole numbers; the quad of four cells round
    // it splits into two triangles, and the one it falls in names three views and weights.
    const g = clamp(vec2(px.add(pz).add(1).mul(0.5), px.sub(pz).add(1).mul(0.5)).mul(n).sub(0.5), 0, n - 1).toVar()
    const c0 = clamp(g.floor(), 0, n - 2), f = g.sub(c0).clamp(0, 1)
    const upper = f.x.add(f.y).greaterThan(1)
    const cellA = upper.select(c0.add(vec2(1, 1)), c0)
    const cellB = c0.add(vec2(1, 0)), cellC = c0.add(vec2(0, 1))
    const wA = upper.select(f.x.add(f.y).sub(1), float(1).sub(f.x).sub(f.y))
    const wB = upper.select(float(1).sub(f.y), f.x)
    const wC = upper.select(float(1).sub(f.x), f.y)
    const { right, up } = impostorBasis(toCam)
    const corner = positionLocal.xy.mul(pictureExtent(atlas.frame))
    // Inside the mesh reach and past the draw distance nothing of the quad shows: collapse it to
    // its centre so it costs no fragments (it used to cover the screen near the camera, all discarded).
    const shown = dist.greaterThan(meshReach).and(dist.lessThan(far)).select(float(1), float(0))
    const picture = center.add(right.mul(corner.x.mul(halfWidth).mul(girth).mul(shown))).add(up.mul(corner.y.mul(radius).mul(height).mul(shown)))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const frameUV = (cell: any) => {
      const xy = vec2(col, row).mul(n).add(cell).add(corner.mul(0.5).add(0.5)).div(vec2(atlas.cols * n, atlas.rows * n))
      // Render target rows run top down when sampled.
      return vec2(xy.x, xy.y.oneMinus())
    }
    // Pick by height as the upright frames can be much narrower. Both
    // taps of the trilinear read must fit inside this view, including
    // the softer normal read for twigs. Pack the bounds alongside UV B.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const projY = (cameraProjectionMatrix as any).element(1).element(1) as THREE.Node<'float'>
    const across = radius.mul(height).mul(1 / atlas.frame).mul(abs(projY)).mul(screenSize.y).div(dist).max(1e-5)
    const rawLod = log2(across).negate()
    const lod = rawLod.clamp(0, lastPictureMip(atlas.frame))
    const margin = lod.ceil().exp2().mul(0.5 / atlas.frame).max(1 / atlas.frame)
    if (views === 3) {
      viewA.assign(vec4(frameUV(cellA), c, s))
      viewB.assign(vec4(frameUV(cellB), lod, margin))
      uvC.assign(frameUV(cellC))
      weights.assign(vec3(wA, wB, wC))
    } else {
      // Fade out the runner-up where the two lesser views trade places.
      // A hard swap there used to replace up to half the crown at once.
      const dropA = wA.lessThan(wB).and(wA.lessThan(wC)), dropB = wB.lessThanEqual(wA).and(wB.lessThan(wC))
      const first = dropA.select(cellB, cellA), second = dropA.or(dropB).select(cellC, cellB)
      const w1 = dropA.select(wB, wA), w2 = dropA.or(dropB).select(wC, wB)
      const dropped = dropA.select(wA, dropB.select(wB, wC))
      const firstWeight = w1.sub(dropped).max(1e-5)
      const secondWeight = w2.sub(dropped).max(1e-5)
      const total = firstWeight.add(secondWeight)
      viewA.assign(vec4(frameUV(first), c, s))
      viewB.assign(vec4(frameUV(second), lod, margin))
      uvC.assign(frameUV(dropA.select(cellA, dropB.select(cellB, cellC))))
      // At the centre both differences vanish and the chosen pair can flip in one
      // frame. Recover the original three weights there, in the same order as the UVs (#1495).
      const pair = vec3(firstWeight.div(total), secondWeight.div(total), 0)
      phoneWeights.assign(mix(pair, vec3(w1, w2, dropped), smoothstep(PHONE_THREE_VIEW_LO, PHONE_THREE_VIEW_HI, dropped)))
    }
    // Visible share: rises to full over the first half of the hand-over band while the 3D mesh
    // stays solid (#1109), and falls over the far band before the draw distance, both through the
    // screen-door dither, so a distant tree dissolves in as you approach instead of popping.
    const farBand = far.mul(IMPOSTOR_FAR_BAND.share).clamp(IMPOSTOR_FAR_BAND.min, IMPOSTOR_FAR_BAND.max)
    const shownShare = clamp(dist.sub(meshReach).div(riseBand), 0, 1).mul(clamp(far.sub(dist).div(farBand), 0, 1))
    // Texels per pixel, for keeping the outline as full in small mips as at full size.
    const pixels = radius.mul(height).mul(2 * pictureExtent(atlas.frame)).div(dist).mul(400)
    const level = max(float(0), log2(float(atlas.frame).div(max(pixels, 1))))
    // The bake closes gaps between sprays. An upright tree's lower gain opens them again:
    // 0.68 cuts at 0.74 at the handover. Keep the distant mip boost.
    const gain = level.mul(0.15).add(1).mul(pick(v => v.upright ? 0.68 : 1))
    whole.assign(vec4(shownShare, yaw, gain, form.w))
    if (twigs) {
      const levels = twigs.sprays.mipmaps as unknown as { data: ArrayLike<number>; width: number }[] | undefined
      const sprays = table.map((_, i) => sprayTile(twigs.tiles[i] ?? 'fir', levels)).map(t => ({ ...t, mean: twigMean(t.mean) }))
      const of = (f: (i: number) => number) => pick(v => f(table.indexOf(v)))
      twigTile!.assign(vec4(of(i => sprays[i].u), of(i => sprays[i].v), of(i => sprays[i].width), of(i => sprays[i].height)))
      const texels = (levels?.[0]?.width ?? 1024) / (atlas.frame * TWIG_GROW), sprayLength = pick(v => v.twigLength ?? TWIG_LENGTH)
      twigAt!.assign(vec4(corner.mul(vec2(halfWidth, radius)).div(sprayLength),
        log2(radius.mul(2 * pictureExtent(atlas.frame)).mul(twigTile!.z).mul(texels).div(sprayLength).div(across).max(1)), pick(v => v.open ?? 1).mul(allOpen!)))
      // Pixels a texel covers up the tree. Twigs are whole from two and gone at one, where the
      // picture's own mips and coverageGain take over.
      const how = smoothstep(1, 2, across).mul(twigStrength!).mul(of(i => twigs.tiles[i] ? 1 : 0))
      twigHow!.assign(vec4(of(i => twigPush(sprays[i].mean, table[i].upright ? 0.68 : 1)), of(i => sprays[i].mean),
        how, mix(rawLod, float(1), how).clamp(0, lastPictureMip(atlas.frame))))
    }
    // The motion vectors see the quad where it is drawn now. A billboard turns with the
    // camera, but slowly at the distances impostors are drawn, so this keeps its history.
    const world = windPicture(picture, base, centerY.mul(height).mul(2))
    if (builder.needsPreviousData()) positionPrevious.assign(world)
    return world
  })()

  // All blended views share the same point within their cells.
  const cells = vec2(atlas.cols * n, atlas.rows * n)
  const local = fract(uvA.mul(cells))
  const shift = local.clamp(vec2(inset), vec2(inset.oneMinus())).sub(local).div(cells)
  const blend = (map: THREE.Texture, level = mip) => {
    const read = (at: THREE.Node<'vec2'>) => texture(map, at.add(shift)).level(level)
    const two = read(uvA).mul(weights.x).add(read(uvB).mul(weights.y))
    if (views === 3) return two.add(read(uvC).mul(weights.z))
    return Fn(() => {
      const result = two.toVar()
      // One decision for the whole tree. The explicit mip needs no derivatives.
      If(weights.z.greaterThan(0), () => { result.addAssign(read(uvC).mul(weights.z)) })
      return result
    })()
  }
  const colorTex = blend(atlas.color)
  // Twigs need an edge wider than the one texel the bake gives. The normal picture's alpha is the same
  // coverage, so there it is read one mip down: a wider, softer edge for no read of its own.
  const normalTex = blend(atlas.normal, twigHow?.w)
  // The same leaves serve the edge, the gaps and the shade between them.
  const twig = twigs ? (() => {
    // Leaf texels only: a trunk keeps its plain edge.
    const how = twigHow!.z.mul(smoothstep(0.35, 0.65, normalTex.z))
    // The two sides of the trunk mirror each other's slope, never each other's leaves.
    const at = vec2(abs(twigAt!.x).add(step(twigAt!.x, 0).mul(31.7)).add(yawV.mul(3.7)), twigAt!.y)
    const aspect = twigTile!.w.div(twigTile!.z)
    const layers = TWIG_LAYERS.map(({ turn, size }, k) => {
      const c = Math.cos(turn) / size, s = Math.sin(turn) / size
      const across = at.y.mul(c).sub(at.x.mul(s)).div(aspect), row = across.floor()
      const along = at.x.mul(c).add(at.y.mul(s)).add(row.mul(0.618)).add(k * 0.37), brick = along.floor()
      // A number of its own for each brick, by multiplication only: phones disagree about large sines.
      const seed = fract(vec3(brick, row, k + 1).mul(vec3(0.1031, 0.103, 0.0973)))
      const mixed = seed.add(dot(seed, seed.yzx.add(33.33)))
      const own = fract(mixed.xx.add(mixed.yz).mul(mixed.zy))
      const tilt = own.x.sub(0.5).mul(TWIG_TURN), ct = cos(tilt), st = sin(tilt)
      const du = along.sub(brick).sub(0.5), dv = across.sub(row).sub(0.5).mul(aspect)
      const uv = vec2(du.mul(ct).add(dv.mul(st)), dv.mul(ct).sub(du.mul(st)).div(aspect).mul(step(0.5, own.y).mul(2).sub(1)))
      // The rim of every spray is clear, so holding the read inside the tile draws nothing beyond it.
      return texture(twigs.sprays, twigTile!.xy.add(uv.div(TWIG_GROW).add(0.5).clamp(0.01, 0.99).mul(twigTile!.zw))).level(twigAt!.z).a
        .mul(fract(own.y.mul(2)).mul(-TWIG_VARY).add(1))
    })
    const spray = max(layers[0], layers[1])
    return { how, spray, lean: spray.sub(twigHow!.y).mul(how) }
  })() : null
  // The meshes' instance tint, warm-shifted as coniferForest.ts sets it. Between
  // the leaves of the spray lies more of the same crown in shade, not sky (#1498).
  const leaves = colorTex.rgb.mul(vec3(tint, tint.mul(0.98), tint.mul(0.94)))
  const front = twig && smoothstep(0.05, 0.75, twig.spray)
  material.colorNode = twig
    ? leaves.mul(mix(float(1), mix(float(TWIG_SHADE.deep), float(TWIG_SHADE.lit), front!), twig.how.mul(twigShade!))) : leaves
  // Mips average coverage away; give it back so a far crown stays solid.
  // Masked by the screen-door dither in maskNode (never opacity, #1158), arriving over the first
  // half of the handover band while the 3D mesh stays solid (#1109).
  material.maskNode = fade.greaterThanEqual(ditherThreshold())
  // The bake decides where sky shows: only where its softened coverage is thin does `open` lower it far
  // enough for a gap in the spray to be a hole. In a thick clump the gap is the shade above.
  material.opacityNode = twig
    ? mix(colorTex.a, normalTex.a, twig.how).mul(coverageGain).min(1).oneMinus().mul(mix(float(1), twigAt!.w, twig.how)).oneMinus()
      .add(twig.lean.mul(twigHow!.x))
    : colorTex.a.mul(coverageGain)
  material.alphaTest = CONIFER_ALPHA_CUTOFF
  // Multisampled desktop targets resolve partial needle coverage; single-sample mobile (views === 2)
  // skips alphaToCoverage so WGSL omits per-pixel fwidth + smoothstep across hundreds of quads (#1193).
  material.alphaToCoverage = views === 3
  material.normalNode = Fn(() => {
    const local = octDecode(normalTex.xy.mul(2).sub(1))
    // Rotate back by the instance yaw using the vertex-computed (cos, sin).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c: any = yawCS.x, s: any = yawCS.y
    const world = vec3(c.mul(local.x).add(s.mul(local.z)), local.y, s.mul(local.x).negate().add(c.mul(local.z)))
    return normalize(cameraViewMatrix.mul(vec4(normalize(world), 0)).xyz)
  })()
  if (glow) material.emissiveNode = glow(normalTex.a)
  // The leaves in front carry the sheen, not the shade between them.
  useFoliageLighting(material, normalTex.z, twig ? mix(float(TWIG_FRONT), front!, twig.how).mul(twigSheen!) : float(0))
  if (glow) holdPlantAtNight(material, normalTex.z)
  return material
}
