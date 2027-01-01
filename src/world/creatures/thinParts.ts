import { Color, type MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import {
  Fn, If, attribute, cameraProjectionMatrix, materialColor, max, mix, modelViewMatrix,
  normalLocal, positionLocal, screenSize, smoothstep, varyingProperty, vec3, vec4,
} from 'three/tsl'

// The batch already carries float RGB. Negative red marks a thin ring, with the
// radius in tenths of a millimetre and the original linear red (0..4) below it.
// Keep the texture coordinates, normals, bone weights and vertex input count intact.
export function thinRed(red: number, radius: number): number {
  return -(Math.round(radius * 10000) + red * .25)
}

const prepared = new WeakSet<MeshStandardNodeMaterial>()

/** For a phone coat only. These animals use ground shade on phones. The colour
 * and depth draws share positionNode and the same perspective camera. */
export function thinParts(skin: MeshStandardNodeMaterial, part: 'stroke' | { padWidth: Node<'float'>; light: number; dark: number }) {
  if (prepared.has(skin)) return
  prepared.add(skin)
  function tint(hex: number) {
    const c = new Color(hex)
    return vec3(c.r, c.g, c.b)
  }
  const paint = varyingProperty('vec3', 'vAnimalPaint')
  skin.vertexColors = false
  const base = (skin.colorNode as Node<'vec3'> | null) ?? materialColor.rgb
  skin.colorNode = base.mul(paint)
  skin.positionNode = Fn(() => {
    const ink = attribute('color', 'vec3')
    const p = positionLocal.toVar()
    paint.assign(ink)
    If(ink.r.lessThan(0), () => {
      // normalLocal includes the size of the animal after skinning. The cross
      // sections are triangular for bristles, at least four sided for legs.
      const scale = max(normalLocal.length(), .0001)
      const depth = modelViewMatrix.mul(vec4(positionLocal, 1)).z.negate()
      const focal = cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y
      const pixel = max(depth.mul(2).div(focal.mul(screenSize.y)), .00001)
      const code = ink.r.negate()
      const radius = code.floor().mul(.0001).mul(scale)
      // A diagonal needs at least sqrt(2) pixels across to connect edge to
      // edge. A hexagon presents as little as sqrt(3) radii, a triangle 1.5.
      const floor = part === 'stroke' ? pixel : pixel.mul(1.15).min(part.padWidth.mul(scale).mul(.1))
      const width = max(radius, floor)
      const coverage = radius.div(width)
      const colour = vec3(code.fract().mul(4), ink.g.abs(), ink.b)
      if (part === 'stroke') {
        // A shin can cross both sand and blue water. Keep most of its own tone.
        paint.assign(mix(tint(0xafa797), colour, coverage.mul(.28).add(.72)))
      } else {
        // Fade the straw into its own root colour, never pinch the shaft
        // into disconnected dots while the pad is still visible.
        const dots = part.padWidth.mul(scale).div(pixel)
        const straw = ink.g.lessThan(0).select(tint(part.dark), tint(part.light))
        paint.assign(mix(colour, straw, coverage.sqrt().mul(smoothstep(8, 32, dots))))
      }
      p.addAssign(normalLocal.mul(width.sub(radius).div(scale)))
    })
    return p
  })()
}
