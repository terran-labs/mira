/**
 * The conifer foliage and bark material (issue 762).
 *
 * One material draws a whole tree: the atlas carries spray colour and coverage and the
 * bark, the vertex colour carries crown occlusion, and the `leaf` attribute says which
 * vertices are foliage so light glows through backlit sprays and not through bark.
 * Normals are the baked crown normals on both faces of a card: a spray seen from beneath
 * must shade as the underside of the crown, not flip to face the camera.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, atan, cameraViewMatrix, materialColor, positionGeometry, positionLocal, positionPrevious, vec2, vec4, modelPosition, attribute, bumpMap, cameraPosition, cross, dFdx, dFdy, diffuseColor, float, length, mix, normalView, normalViewGeometry, normalWorld, normalize, positionView, positionViewDirection, positionWorld, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { batchCurvePivot } from '../../curve'
import { LEAF_TINT, SubsurfaceLighting, subsurfaceU } from '../surfaceLook'
import { CONIFER_ALPHA_CUTOFF } from './coniferAtlas'
import { barkUV, rootSoilUV } from './coniferAtlasPaint'
import { ditherThreshold } from '../../lod/ditherThreshold'

/** Bump strength for bark relief (three's bumpMap scale on the atlas's green channel). */
export const BARK_RELIEF = 4

/**
 * Where conifer meshes hand over to impostors (coniferImpostor.ts dissolves in over the same
 * band). One forest exists at a time; it sets these each frame. A huge `near` (no impostors
 * baked) keeps every mesh solid. Hero trees stand well inside `near` (hero reach at most 40 m
 * against a mesh reach of at least 60 m wherever heroes are drawn), so hero and mid share this
 * one material and its one pipeline, its one shadow pipeline included.
 */
export const CONIFER_FADE = {
  near: uniform(1e9), band: uniform(15), detailNear: uniform(0), detailBand: uniform(12),
  /**
   * The main camera's position and where mesh shadows end. In the shadow pass
   * `cameraPosition` is the light's camera, so the shadow dissolve measures from this.
   */
  eye: uniform(new THREE.Vector3()), shadowFar: uniform(1e9), shadowBand: uniform(12),
}
/** 1 while drawing a forest's detail layer (per object, no pipeline of its own). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const detailLayer = (uniform(0) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.coniferDetail ? 1 : 0)) as Node<'float'>

/**
 * A mesh's own reach, per object (userData.coniferReach, metres; no pipeline of its own): it stays a
 * mesh out to this where it lies past the level's mesh reach (ConiferForest). A giant redwood's
 * light mesh has one, and a fallen log, which has no picture at all. `farFrom` is where a light mesh
 * fades in (userData.coniferFrom): the band its full mesh fades out over. Every other mesh has neither.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const farNear = (uniform(0) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => Number(object?.userData.coniferReach) || 0) as Node<'float'>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const farFrom = (uniform(-1e9) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.coniferFrom ? CONIFER_FADE.near.value : -1e9)) as Node<'float'>
/**
 * 1 for a mesh that leaves late (userData.coniferLate, per object): every pictured tree (#1109).
 * A 3D crown and its distant billboard do not cover identical pixels, so trading them 50/50
 * through one dither showed sky and wire-mesh halos through the crown. Its next form arrives in
 * full over the first half of the band and this mesh leaves over the second, so one is always whole.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const leavesLate = (uniform(0) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.coniferLate ? 1 : 0)) as Node<'float'>

/**
 * How far from its axis this mesh's trunk stands at the soil (userData.coniferTrunk, metres, per object): wood
 * further out is a bough and keeps its bark. A giant redwood is three times a fir's width there (#1067).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const trunkFoot = (uniform(1.3) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => Number(object?.userData.coniferTrunk) || 1.3) as Node<'float'>

export interface ConiferMaterialOptions {
  /** Bark bump strength; 0 leaves the bump out of the shader entirely (phones, shrubs). */
  relief?: number
  /** Dissolve into the impostors beyond CONIFER_FADE.near (the forest's mesh trees). */
  fade?: boolean
  /** Several axes in one mesh. Follow each limb's own lengthwise UVs. */
  grainFromUV?: boolean
}

// Desktop relief only. The inset is the repeating part of the bark tile,
// excluding soil. Explicit mips are safe in the per-pixel distance branch.
// `place` is the point in the tree's own frame, as the pixel stage has it.
// Only the hollow mixes long, unwrapped bark coordinates with atlas
// coordinates on its leaves and log. Take derivatives before wrapping,
// otherwise every tile edge samples the coarsest mip of the whole tree.
function hollowPaint(atlas: THREE.Texture) {
  const [x,y] = barkUV('redwood',0,0), [u,v] = barkUV('redwood',1,1)
  const tiled = uv().x.greaterThan(2)
  const tile = uv().sub(vec2(20,0)), size = vec2(u-x,v-y)
  const flat = tiled.select(tile.mul(size),uv())
  const st = tiled.select(tile.fract().mul(size).add(vec2(x,y)),uv())
  const colour = texture(atlas,st).grad(dFdx(flat),dFdy(flat))
  return { st, colour, tiled }
}

function closeRedwoodBark(atlas: THREE.Texture, place: Node<'vec3'>, grainFromUV = false) {
  const [x, y] = barkUV('redwood', 0, 0)
  const [u, v] = barkUV('redwood', 1, 1)
  return Fn(() => {
    const hollow = grainFromUV ? hollowPaint(atlas) : null
    const colour = (hollow?.colour ?? materialColor).toVar()
    const d2 = positionView.dot(positionView)
    const st = hollow?.st ?? uv()
    If(st.x.greaterThanEqual(x).and(st.y.lessThanEqual(v)).and(d2.lessThan(25)), () => {
      const origin = vec2(x, y), size = vec2(u - x, v - y)
      const tile = st.sub(origin).div(size)
      const p = place
      // Undo the trunk twist. Thirteen wraps with eleven splits apiece
      // give roughly 9 cm ropes at the stem and 12 cm round the flare.
      const turn = atan(p.z, p.x).sub(p.y.mul(0.009)).mul(13 / (2 * Math.PI))
      const trunk = vec2(turn, p.y.mul(0.36))
      const along = tile.mul(vec2(2, 3))
      const ropeUV = grainFromUV ? along : p.x.abs().greaterThan(3.2).select(along, trunk)
      const rope = texture(atlas, ropeUV.fract().mul(size).add(origin)).level(float(0))
      const threads = tile.mul(vec2(8, 13)).add(vec2(rope.g.mul(0.15), 0))
      const fibre = texture(atlas, threads.fract().mul(size).add(origin)).level(float(0))
      const groove = smoothstep(0.025, 0.19, rope.g)
      const light = fibre.g.sub(0.12).mul(3.8).add(0.53).add(groove.mul(0.8))
      // Leave islands of pale lichen on the shaded crests.
      // North in the camera's frame: the world normal itself would be one more input from the vertex stage.
      const shade = smoothstep(0, 0.7, normalViewGeometry.dot(cameraViewMatrix.mul(vec4(0, 0, 1, 0)).xyz).negate())
      const patch = shade.mul(groove).mul(smoothstep(0.11, 0.21, fibre.b))
      const bark = mix(colour.rgb, rope.rgb, float(0.38)).mul(light).add(vec3(0.12, 0.14, 0.1).mul(patch))
      colour.rgb.assign(mix(bark, colour.rgb, smoothstep(4, 25, d2)))
    }).ElseIf(st.x.greaterThan(0.75).and(st.y.lessThan(y)).and(d2.lessThan(100)), () => {
      // Project the soil on the torn face. The log axis is local X.
      const [a, b] = rootSoilUV(0, 0)
      const [c, d] = rootSoilUV(1, 1)
      const plane = place.zy.add(place.x.mul(vec2(0.31, -0.46)))
      const coarse = plane.mul(3.7).fract().mul(vec2(c - a, d - b)).add(vec2(a, b))
      const fine = plane.mul(16).fract().mul(vec2(c - a, d - b)).add(vec2(a, b))
      const grit = texture(atlas, coarse).level(float(0)).r.add(texture(atlas, fine).level(float(0)).r)
      const contrast = grit.sub(0.26).mul(3.7).clamp(-0.72, 0.88)
      colour.rgb.mulAssign(contrast.mul(float(1).sub(smoothstep(36, 100, d2))).add(1))
    })
    return colour
  })()
}

// The desktop pine carries its leaf weight alongside the shoot displacement.
// Both the crown and the trunk's blend into the ground need the same weight.
export const coniferLeaf = Fn((_: unknown[], builder: { object: THREE.Object3D }) =>
  builder.object instanceof THREE.Mesh && builder.object.geometry.hasAttribute('pineShoot')
    ? attribute('pineShoot', 'vec4').w : attribute('leaf', 'float'))

// rootInGround wraps the prototype's setupPosition and reads the placed vertex afterwards.
class DesktopConiferMaterial extends THREE.MeshStandardNodeMaterial {
  override setupPosition(builder: THREE.NodeBuilder & { needsPreviousData(): boolean }) {
    if (builder.object instanceof THREE.InstancedMesh && builder.object.geometry.hasAttribute('pineShoot')) {
      // Widen the shoot in tree space. Asking for another instance matrix after
      // instancing costs four more vertex locations, taking us from 15 to 19.
      const distance = length(batchCurvePivot('instance').sub(cameraPosition))
      const shift = attribute('pineShoot', 'vec4').xyz.mul(smoothstep(72, 132, distance)).toVar()
      positionLocal.addAssign(shift)
      if (builder.needsPreviousData()) positionPrevious.addAssign(shift)
    }
    return super.setupPosition(builder)
  }
}

export function coniferMaterial(atlas: THREE.Texture, options: ConiferMaterialOptions | number = {}): THREE.MeshStandardNodeMaterial {
  const { relief = BARK_RELIEF, fade = false } = typeof options === 'number' ? { relief: options } : options
  const Material = fade && relief > 0 ? DesktopConiferMaterial : THREE.MeshStandardNodeMaterial
  const material = new Material({
    vertexColors: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide,
    map: atlas, alphaTest: CONIFER_ALPHA_CUTOFF,
  })
  material.name = 'Conifer sprays'
  material.userData.foliage = true
  // Where the scene pass is multisampled (desktop, relief > 0), spray edges resolve to partial
  // coverage instead of flickering on and off. Single-sample mobile targets (relief === 0) disable
  // alphaToCoverage so WGSL omits per-pixel fwidth + smoothstep across dense punch-through layers (#1193).
  material.alphaToCoverage = relief > 0
  // Use the same wrapped trunk origin as the CPU and billboard. Measuring
  // individual fragments left the near branches opaque at mesh removal.
  const root = Fn((_: unknown[], builder: { object: THREE.Object3D }) =>
    builder.object instanceof THREE.InstancedMesh ? batchCurvePivot('instance') : modelPosition)()
  // A browser allows a pixel shader 16 inputs and refuses to draw a plant that asks for more (#1067), so what this
  // one needs goes in a single input. The distance is the same all over a tree: it takes the whole number, in
  // eighths of a metre, and the leaf share the middle half of the fraction, clear of the next number. Beside them
  // is the point in the tree's own frame, for the close bark.
  const both = fade ? length(root.sub(cameraPosition)).mul(8).floor().add(coniferLeaf().mul(0.5).add(0.25)) : null
  const carried = both && relief > 0 ? vec4(positionGeometry, both).toVarying('vPlaceLeafRange') : null
  const packed = (carried ? carried.w : both?.toVarying('vLeafRange') ?? null) as Node<'float'> | null
  const leaf = (packed ? packed.fract().sub(0.25).mul(2).clamp() : coniferLeaf()) as Node<'float'>
  // Foliage keeps the baked crown normal. Bark takes relief from its own painted plates:
  // dark fissures read as recessed, so a trunk catches light on its ridges up close.
  const hollow = typeof options !== 'number' && options.grainFromUV ? hollowPaint(atlas) : null
  if (relief > 0) {
    material.colorNode = closeRedwoodBark(atlas, (carried?.xyz ?? positionGeometry) as Node<'vec3'>,
      typeof options !== 'number' && options.grainFromUV)
    const barkRelief = bumpMap(texture(atlas, hollow?.st ?? uv()).g, float(relief), normalViewGeometry)
    material.normalNode = leaf.greaterThan(0.5).select(normalViewGeometry, barkRelief)
  } else {
    material.normalNode = normalViewGeometry
    if (hollow) material.colorNode = hollow.colour
  }
  // Every scatter pattern goes in the mask, so the leaf texture is never read inside a branch
  // that changes from pixel to pixel; there, sky showed through the crown (ditherThreshold, #1158).
  // Mobile (relief === 0) skips per-pixel positionView derivatives in sprayOpacity, fading only
  // the inner core shell against its existing crown normal (#1193).
  const spray = sprayOpacity(atlas, leaf, relief === 0)
  material.opacityNode = hollow ? hollow.tiled.select(float(1),spray) : spray
  // Evaluate the screen-door dither threshold once per fragment and reuse it for both eye clearance
  // and mesh-to-impostor hand-over (#1193).
  const threshold = ditherThreshold().toVar()
  const clearOfEye = foliageClearOfEye(leaf, threshold)
  material.maskNode = clearOfEye
  if (packed) {
    // Masked where the dither hands the pixel to the impostor.
    const distance = packed.floor().div(8)
    const toImpostor = distance.sub(CONIFER_FADE.near.max(farNear)).sub(CONIFER_FADE.band.mul(leavesLate).mul(0.5))
      .div(CONIFER_FADE.band.mul(leavesLate.mul(-0.5).add(1))).clamp()
    // 1 for every mesh but a far one, which rises over the first half of the band past the mesh reach.
    const fromMid = distance.sub(farFrom).div(CONIFER_FADE.band.mul(0.5)).clamp()
    // The detail layer dissolves out from detailNear - detailBand to detailNear.
    const detailOut = distance.sub(CONIFER_FADE.detailNear.sub(CONIFER_FADE.detailBand)).div(CONIFER_FADE.detailBand).clamp()
    const out = toImpostor.max(detailOut.mul(detailLayer))
    material.maskNode = out.lessThanEqual(threshold).and(fromMid.greaterThanEqual(threshold)).and(clearOfEye)
    // Mesh shadows end where the forest stops choosing shadow casters, dissolved over a band
    // in the shadow map so the ground's shadow thins out instead of switching off a tree.
    const fromEye = length(positionWorld.sub(CONIFER_FADE.eye))
    const shadowOut = fromEye.sub(CONIFER_FADE.shadowFar.sub(CONIFER_FADE.shadowBand)).div(CONIFER_FADE.shadowBand).clamp()
    material.maskShadowNode = shadowOut.lessThanEqual(ditherThreshold())
  }
  useFoliageLighting(material, leaf)
  return material
}

/**
 * Foliage light (issue 762, Track 1). On top of the shared subsurface glow:
 *  - a lift of the sky's own light into the foliage, warm from below where the ground bounces it
 *    back and cooler from above, so sunlit outer sprays read bright green against the inner crown
 *    (whose vertex colour is already dark) instead of every crown flattening into one silhouette;
 *  - a faint waxy sheen where a spray turns edge on to the eye on its sunlit side.
 * Both follow the scene's own light (the sky's irradiance, the sun's colour), so dusk and night
 * dim them with everything else. Bark is untouched. No texture reads, no new pipeline.
 * The distant pictures use both, or every crown darkens where its mesh hands over (#1498).
 */
export const FOLIAGE_LIGHT = { sky: uniform(0.16), bounce: uniform(0.3), sheen: uniform(0.05) }
const BOUNCE_TINT = vec3(1.0, 0.84, 0.52)

class FoliageLighting extends SubsurfaceLighting {
  constructor(private readonly leafWeight: Node<'float'>, private readonly even: Node<'float'> | null) { super(leafWeight, LEAF_TINT, false, 'needles') }

  override direct(input: Parameters<SubsurfaceLighting['direct']>[0], builder: THREE.NodeBuilder): void {
    super.direct(input, builder)
    const { lightDirection, lightColor, reflectedLight } = input as unknown as { lightDirection: Node<'vec3'>; lightColor: Node<'vec3'>; reflectedLight: { directDiffuse: Node<'vec3'> } }
    const leaf = this.leafWeight.clamp()
    const nl = normalView.dot(lightDirection).clamp()
    const rim = float(1).sub(normalView.dot(positionViewDirection).abs()).clamp()
    const rim4 = this.even ?? rim.mul(rim).mul(rim).mul(rim)
    ;(reflectedLight.directDiffuse as any).addAssign((lightColor as any).mul(leaf.mul(nl).mul(rim4).mul(FOLIAGE_LIGHT.sheen)))
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    const { irradiance, reflectedLight } = (builder as unknown as { context: { irradiance: Node<'vec3'>; reflectedLight: { indirectDiffuse: Node<'vec3'> } } }).context
    const leaf = this.leafWeight.clamp()
    const down = float(0.5).sub(normalWorld.y.mul(0.5))
    const lift = vec3(FOLIAGE_LIGHT.sky).add(BOUNCE_TINT.mul(down.mul(FOLIAGE_LIGHT.bounce)))
    ;(reflectedLight.indirectDiffuse as any).addAssign((irradiance as any).mul(diffuseColor.rgb).mul(lift).mul(leaf))
  }
}

/**
 * `even` is for a distant picture: the share of the sheen its leaves, turned every way, give together. Its
 * smooth normals would draw the sheen of each point as pale contour lines (#1498).
 */
export function useFoliageLighting(material: THREE.MeshStandardNodeMaterial, leaf: Node<'float'>, even: Node<'float'> | null = null): void {
  material.setupLightingModel = () => new FoliageLighting(leaf, even)
  // The shared subsurface preview switch finds the material the same way as before.
  ;(material as unknown as { __miraSubsurface?: { grazing: boolean; active: unknown } }).__miraSubsurface = { grazing: false, active: subsurfaceU }
}

/**
 * Spray coverage, dissolved where a card turns edge on to the eye: a card seen along its
 * plane is a straight line, which reads as a stick, not foliage. Bark keeps full coverage.
 * When `lean` is true (phones, relief === 0), skip screen-space positionView derivatives and
 * dissolve only the inner core shell (SHELL_LEAF) using the already-available crown normal,
 * saving dFdx/dFdy/cross/2x normalize on every overlapping main-pass and shadow-pass layer (#1193).
 */
export function sprayOpacity(atlas: THREE.Texture, leaf: Node<'float'>, lean = false): Node<'float'> {
  if (lean) {
    const shell = leaf.greaterThan(0.5).and(leaf.lessThan(0.985)).select(float(1), float(0))
    const facing = normalViewGeometry.dot(positionViewDirection).abs()
    const edge = mix(float(1), smoothstep(0.25, 0.55, facing), shell)
    return texture(atlas, uv()).bias(float(0.6)).a.mul(edge) as Node<'float'>
  }
  const face = normalize(cross(dFdx(positionView), dFdy(positionView)))
  const facing = face.dot(normalize(positionView)).abs()
  // One gentle curve at every distance: a spray seen along its plane is a line, which reads
  // as a stick near and as a streak up the spire far, so only the most grazing cards go.
  // A curve that changed with distance (stronger near) made a card change as the player
  // drove towards it. The inner shell (foliage weight SHELL_LEAF) dissolves more strongly
  // wherever it turns edge on, or its outline reads as dark streaks up the crown.
  const shell = leaf.lessThan(0.985).select(float(1), float(0))
  const edge = smoothstep(0.04, 0.2, facing).mul(mix(float(1), smoothstep(0.25, 0.55, facing), shell))
  // A slight mip bias on coverage: the mips keep their coverage, so this trades needle
  // flicker at mid range for a steadier outline.
  return texture(atlas, uv()).bias(float(0.6)).a.mul(mix(float(1), edge, leaf)) as Node<'float'>
}

/**
 * Foliage right at the camera dissolves in the impostor hand-over's dither: gone inside
 * 1 m, solid beyond 2.5 m, so a camera among the boughs sees past them, not a green wall.
 */
function foliageClearOfEye(leaf: Node<'float'>, threshold: Node<'float'>): Node<'bool'> {
  const near = smoothstep(1, 2.5, positionView.length())
  return leaf.lessThan(0.5).or(near.greaterThanEqual(threshold)) as Node<'bool'>
}
