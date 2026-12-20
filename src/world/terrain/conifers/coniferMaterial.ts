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
import { attribute, bumpMap, cameraPosition, cross, dFdx, dFdy, float, length, mix, normalViewGeometry, normalize, positionView, positionWorld, smoothstep, texture, uniform, uv } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { CONIFER_ALPHA_CUTOFF } from './coniferAtlas'
import { ditherThreshold } from './coniferImpostor'

/** Bump strength for bark relief (three's bumpMap scale on the atlas's green channel). */
export const BARK_RELIEF = 4

/**
 * Where conifer meshes hand over to impostors (coniferImpostor.ts dissolves in over the same
 * band). One forest exists at a time; it sets these each frame. A huge `near` (no impostors
 * baked) keeps every mesh solid. Hero trees stand well inside `near` (hero reach at most 40 m
 * against a mesh reach of at least 60 m wherever heroes are drawn), so hero and mid share this
 * one material and its one pipeline, its one shadow pipeline included.
 */
export const CONIFER_FADE = { near: uniform(1e9), band: uniform(15), detailNear: uniform(0), detailBand: uniform(12) }
/** 1 while drawing a forest's detail layer (per object, no pipeline of its own). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const detailLayer = (uniform(0) as any).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => (object?.userData.coniferDetail ? 1 : 0)) as Node<'float'>

export interface ConiferMaterialOptions {
  /** Bark bump strength; 0 leaves the bump out of the shader entirely (phones, shrubs). */
  relief?: number
  /** Dissolve into the impostors beyond CONIFER_FADE.near (the forest's mesh trees). */
  fade?: boolean
}

export function coniferMaterial(atlas: THREE.Texture, options: ConiferMaterialOptions | number = {}): THREE.MeshStandardNodeMaterial {
  const { relief = BARK_RELIEF, fade = false } = typeof options === 'number' ? { relief: options } : options
  const material = new THREE.MeshStandardNodeMaterial({
    vertexColors: true, roughness: 0.82, metalness: 0, side: THREE.DoubleSide,
    map: atlas, alphaTest: CONIFER_ALPHA_CUTOFF,
  })
  material.name = 'Conifer sprays'
  // Where the scene pass is multisampled (desktop), spray edges resolve to partial coverage
  // instead of flickering on and off; three keeps it off on single-sample targets (phones).
  material.alphaToCoverage = true
  // Foliage keeps the baked crown normal. Bark takes relief from its own painted plates:
  // dark fissures read as recessed, so a trunk catches light on its ridges up close.
  if (relief > 0) {
    const barkRelief = bumpMap(texture(atlas, uv()).g, float(relief), normalViewGeometry)
    material.normalNode = attribute('leaf', 'float').greaterThan(0.5).select(normalViewGeometry, barkRelief)
  } else {
    material.normalNode = normalViewGeometry
  }
  const coverage = sprayOpacity(atlas)
  if (fade) {
    // Zero coverage where the dither hands the pixel to the impostor; the alpha test drops it.
    const distance = length(positionWorld.sub(cameraPosition))
    const toImpostor = distance.sub(CONIFER_FADE.near).div(CONIFER_FADE.band).clamp()
    // The detail layer dissolves out from detailNear - detailBand to detailNear.
    const detailOut = distance.sub(CONIFER_FADE.detailNear.sub(CONIFER_FADE.detailBand)).div(CONIFER_FADE.detailBand).clamp()
    const out = toImpostor.max(detailOut.mul(detailLayer))
    material.opacityNode = out.greaterThan(ditherThreshold()).select(float(0), coverage)
  } else {
    material.opacityNode = coverage
  }
  useSubsurfaceLighting(material, attribute('leaf', 'float'), LEAF_TINT, false)
  return material
}

/**
 * Spray coverage, dissolved where a card turns edge on to the eye: a card seen along its
 * plane is a straight line, which reads as a stick, not foliage. Bark keeps full coverage.
 */
export function sprayOpacity(atlas: THREE.Texture): Node<'float'> {
  const face = normalize(cross(dFdx(positionView), dFdy(positionView)))
  const facing = face.dot(normalize(positionView)).abs()
  // Only near: from eye level most of a fir's flat sprays are side on, and dissolving them
  // at 40 m leaves the crown see-through. Past 16 m a card seen edge on stays.
  // The inner shell (foliage weight SHELL_LEAF) always dissolves where it turns edge on,
  // or its outline reads as dark streaks up the crown.
  const leaf = attribute('leaf', 'float')
  const shell = leaf.lessThan(0.985).select(float(1), float(0))
  const far = smoothstep(8, 16, positionView.length()).mul(float(1).sub(shell))
  // Far away only the most grazing cards go: a spray seen exactly along its plane is a
  // line at any distance (they converge on the spire as streaks), but a gentler fade
  // would empty the crown from eye level.
  const edge = mix(smoothstep(0.06, 0.32, facing).mul(mix(float(1), smoothstep(0.25, 0.55, facing), shell)), smoothstep(0.02, 0.12, facing), far)
  // Foliage right at the camera dissolves in the impostor hand-over's dither: gone inside
  // 1 m, solid beyond 2.5 m, so a camera among the boughs sees past them, not a green wall.
  const near = smoothstep(1, 2.5, positionView.length())
  const keep = near.greaterThanEqual(ditherThreshold()).select(float(1), float(0))
  // A slight mip bias on coverage: the mips keep their coverage, so this trades needle
  // flicker at mid range for a steadier outline.
  return texture(atlas, uv()).bias(float(0.6)).a.mul(mix(float(1), edge.mul(keep), attribute('leaf', 'float'))) as Node<'float'>
}
