/**
 * One shader for both passes of a see-through double-sided part (a cabin's glass).
 *
 * three draws a transparent double-sided material in two passes, back faces then front faces,
 * by setting the material's side to BackSide and then FrontSide. Its normal for the back pass is
 * the geometry's normal times a literal -1, for the front pass the normal as it is, so the two
 * passes build two shaders that differ in that one line (about 50 to 63 KB of WGSL each, for
 * every such glass, on a cold entry). Here the normal reads the pixel's own facing instead: -1
 * on a back face, 1 on a front face. In the back pass every pixel is a back face and in the
 * front pass a front face, so each pass computes exactly what it did, and both build one shader.
 */
import * as T from 'three/webgpu'
import { faceDirection, nodeObject, normalViewGeometry } from 'three/tsl'

/** Whether the pixel is on a front face, whatever side the material is being drawn with. */
class PixelFrontFacing extends T.Node {
  constructor() { super('bool') }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override generate(builder: any): string {
    return builder.shaderStage === 'fragment' ? builder.getFrontFacing() : 'true'
  }
}

const facing = nodeObject(new PixelFrontFacing()).select(1, -1)
const bothSidesNormal = normalViewGeometry.mul(facing)

/**
 * Give `material` the normal above if three would draw it in two passes and it has no normal of
 * its own. A material with its own normal (a bump, flakes) keeps it, and its two shaders.
 */
export function oneProgramBothSides(material: T.Material): void {
  const m = material as T.Material & { normalNode?: unknown; flatShading?: boolean; isMeshPhysicalMaterial?: boolean; isMeshPhysicalNodeMaterial?: boolean; clearcoatNormalNode?: unknown; clearcoatNormalMap?: unknown }
  if (!m.transparent || m.side !== T.DoubleSide || m.forceSinglePass || m.flatShading || m.normalNode) return
  // A physical material's clear coat takes the same normal by default, built the same way.
  const physical = Boolean(m.isMeshPhysicalMaterial || m.isMeshPhysicalNodeMaterial)
  if (physical && (m.clearcoatNormalNode || m.clearcoatNormalMap)) return
  m.normalNode = bothSidesNormal
  if (physical) m.clearcoatNormalNode = bothSidesNormal
}

/** The normal both sides of an opaque part share: three's own for a double-sided one. */
export const eitherSideNormal = normalViewGeometry.mul(faceDirection)
type Sided = T.Material & { normalNode?: unknown; flatShading?: boolean; isMeshPhysicalMaterial?: boolean; isMeshPhysicalNodeMaterial?: boolean; clearcoatNormalNode?: unknown; clearcoatNormalMap?: unknown; normalMap?: unknown; bumpMap?: unknown }
/** An opaque part drawn front-sided or double-sided, with three's smooth geometry normal. */
export function eitherSideOpaque(material: T.Material): boolean {
  const m = material as Sided
  return !m.transparent && m.side !== T.BackSide && !m.flatShading && !m.normalMap && !m.bumpMap
}
/**
 * One shader for an opaque part whichever side it is drawn with.
 *
 * three gives an opaque double-sided material the geometry's normal times `faceDirection` (1 on a
 * front face, -1 on a back face), and a front-sided one the normal as it is: two shaders, alike
 * but for that factor (58 to 65 KB of WGSL each at the showroom tier, for pairs such as the gecko
 * cape and Cyber's wheel rotors, or the jet's nozzles and the torpedo's duct fans). Given that
 * normal as its own, a front-sided part computes exactly what it did, since every pixel it draws
 * is a front face, and both sides build the same text: one shader module, with a pipeline each
 * for their culling. A physical material's clear coat takes the same normal, as three's default.
 * A part with relief of its own starts it from the same normal (showroom.ts build).
 */
export function oneProgramEitherSide(material: T.Material): void {
  const m = material as Sided
  if (!eitherSideOpaque(m) || m.normalNode) return
  const physical = Boolean(m.isMeshPhysicalMaterial || m.isMeshPhysicalNodeMaterial)
  if (physical && (m.clearcoatNormalNode || m.clearcoatNormalMap)) return
  m.normalNode = eitherSideNormal
  if (physical) m.clearcoatNormalNode = eitherSideNormal
}
