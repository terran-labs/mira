import { Fn, If, Loop, abs, dot, float, length, max, min, mix, clamp, screenSize, step, uv, vec2, vec3 } from 'three/tsl'
import { mergedGlassPair } from './mergedPair'
import { glassOptics } from './optics'
import { textFaceLimit, whiteInkFace, regularGlass, type RegularUniforms } from './regular'

type N = any // TSL expression with a shader-dependent node type.

export interface GlassSurfaces {
  pairSlots?: N
  nativeSlots?: N
  surfaceCount?: N
  bounds?: N
  capacity: number
  viewport: N
  clips?: N // Visible scrollport in canvas coordinates.
  presentation?: N // Effective DOM opacity, bevel weight, ink luminance ceiling and pressed brightness.
  boxes: N // Centre and half-size in CSS pixels, origin at top left.
  radii: N // Top left, top right, bottom left, bottom right.
  filters: N
  bodies: N
}

/** Compose over display-encoded RGB. Sample and original must use the same colour space. */
export function composeGlass(original: N, sample: (at: N) => N, glass: GlassSurfaces, material: N, filtered?: (uv: N, width: N) => N, blurred?: (uv: N) => N, mergePair = true, tuning?: RegularUniforms, native?: boolean): N {
  return Fn(() => {
    const result = original.toVar()
    const size = glass.viewport.xy.max(vec2(1)).toVar()
    const invSize = vec2(1).div(size).toVar()
    const uvCur = uv().toVar()
    const pixel = uvCur.mul(size).toVar()
    const pixelsPerPoint = screenSize.x.mul(invSize.x).toVar()
    const clear = glass.viewport.w.greaterThan(.5).toVar()
    const dark = glass.viewport.z
    const clearCutoff = float(0.5).div(pixelsPerPoint.max(1e-4)).toVar()
    const haloPad = clear.select(clearCutoff, float(14)).toVar()
    const pair = mergePair && filtered && blurred ? glass.pairSlots : undefined
    const loopSurfaces = () => {
      Loop(glass.surfaceCount ?? glass.capacity, ({ i }: { i: N }) => {
      const box: N = glass.boxes.element(i)
      const local = pixel.sub(box.xy).toVar()
      const absLocal = abs(local).toVar()
      // Pre-reject by AABB + positive width before fetching clips/nativeSlots uniform arrays (~90% of screen).
      If(box.z.greaterThan(0).and(absLocal.x.lessThanEqual(box.z.add(haloPad))).and(absLocal.y.lessThanEqual(box.w.add(haloPad))), () => {
        const single = pair ? pair.z.lessThanEqual(0).or(i.notEqual(pair.x).and(i.notEqual(pair.y))) : float(1).greaterThan(0)
        const clip = glass.clips?.element(i)
        let inside = clip ? single.and(pixel.x.greaterThanEqual(clip.x)).and(pixel.y.greaterThanEqual(clip.y))
          .and(pixel.x.lessThan(clip.z)).and(pixel.y.lessThan(clip.w)) : single
        if (native !== undefined && glass.nativeSlots) {
          inside = inside.and(glass.nativeSlots.element(i).equal(Number(native)))
        }
        If(inside, () => {
          const presentation = glass.presentation?.element(i)
          const opacity = presentation?.x ?? float(1)
          // Skip SDF, gradient, capsule exp(), hairline, and optics shading on fully faded surfaces.
          If(opacity.greaterThan(0.001), () => {
          const corners: N = glass.radii.element(i)
          const sx = step(0, local.x).toVar()
          const top = mix(corners.x, corners.y, sx)
          const bottom = mix(corners.z, corners.w, sx)
          const radius = mix(top, bottom, step(0, local.y)).toVar()
          const q = vec2(absLocal.sub(box.zw).add(radius) as N).toVar()
          const maxQ = max(q.x, q.y).toVar()
          // Interior pixels of a rounded rectangle (~90% of button/card area) have q.x <= 0 && q.y <= 0:
          // outer === (0, 0), skipping length(outer) sqrt() and outer/outerLen division.
          const outer = vec2(0).toVar()
          const outerLen = float(0).toVar()
          const roundDistance = maxQ.sub(radius).toVar()
          If(maxQ.greaterThan(0), () => {
            const o = max(q, vec2(0)).toVar()
            const oLen = length(o).toVar()
            outer.assign(o)
            outerLen.assign(oLen)
            roundDistance.assign(oLen.sub(radius))
          })
          // Since capsule join >= 0, pixels already past the halo (14 px) or past AA coverage in clear mode
          // have zero contribution and skip gradient division, capsule exp(), and all shading.
          If(roundDistance.lessThan(haloPad), () => {
          // Keep the same filtered detail sample across the face. Switching to the
          // unfiltered composite at a fixed inset left a rectangle in short cards.
          const side = step(q.y, q.x).toVar()
          const rawGrad = vec2(side, float(1).sub(side)).toVar()
          If(outerLen.greaterThan(0.001), () => {
            rawGrad.assign(outer.div(outerLen))
          })
          const gradient = rawGrad.mul(local.sign()).toVar()
          // SwiftUI's continuous capsule rolls into the cap a fraction of a
          // point before a circular arc would. Skip exp() on circles and rectangular cards.
          const short = min(box.z, box.w).toVar()
          const spine = max(box.z, box.w).sub(short).toVar()
          const join = float(0).toVar()
          If(spine.greaterThan(0.001).and(radius.greaterThan(short.mul(0.9))), () => {
            const horizontal = step(box.w, box.z).toVar()
            const along = mix(local.y.abs(), local.x.abs(), horizontal)
            const capPosition = along.sub(spine).sub(short.mul(.12)).div(max(short.mul(.28), .01)).toVar()
            const cap2 = capPosition.mul(capPosition).toVar()
            // exp(-12.25) < 5e-6: skip exp() across the flat middle spine of wide capsule pills.
            If(cap2.lessThan(12.25), () => {
              const acrossNormal = mix(gradient.x.abs(), gradient.y.abs(), horizontal).toVar()
              const invShort = float(1).div(short.max(1e-4)).toVar()
              join.assign(cap2.negate().exp().mul(short.mul(.017))
                .mul(acrossNormal.mul(acrossNormal)).mul(clamp(spine.mul(invShort), 0, 1))
                .mul(clamp(radius.mul(invShort).sub(.9).mul(10), 0, 1)))
            })
          })
          const distance = roundDistance.add(join).toVar()
          const coverage = clamp(float(.5).sub(distance.mul(pixelsPerPoint)), 0, 1).toVar()
          const under = result.rgb.toVar()
          // Skip exterior hairline/halo shading on fully covered interior pixels (~90% of button area).
          If(clear.not().and(coverage.lessThan(0.999)), () => {
            const d = max(distance, 0).toVar()
            // The half-point contour ends at half coverage. Its antialiasing
            // footprint is one backing pixel, including at fractional scale.
            const hair = clamp(float(.5).sub(d).mul(pixelsPerPoint).add(.5), 0, 1).toVar()
            const opacity = float(0).toVar()
            // Hairline spans ~1 px of the 14 px halo ring: skip luma/div/direction on ~93% of halo pixels.
            If(hair.greaterThan(0.001), () => {
              const luma = dot(under, vec3(.2126, .7152, .0722)).toVar()
              const lightOpacity = float(.90).sub(luma.mul(.59)).toVar()
              const lOver = max(luma.sub(.5), 0).toVar()
              const darkOpacity = lightOpacity.add(lOver.mul(lOver).mul(1.22).div(max(luma, .001)))
              const pole = gradient.y.mul(gradient.y)
              const direction = float(1).sub(pole.mul(mix(.69, 1, dark)))
              opacity.assign(mix(lightOpacity, darkOpacity, dark).mul(hair).mul(direction).mul(tuning?.edges.y ?? 1).min(1))
            })
            const halo = float(.014).mul(max(gradient.y.add(.2).mul(1 / 1.2), 0))
              .mul(clamp(float(1).sub(d.mul(1 / 14)), 0, 1))
            under.mulAssign(float(1).sub(halo).mul(float(1).sub(opacity)))
          })
          If(coverage.greaterThan(0), () => {
            const body = vec3(0).toVar()
            If(clear, () => {
              body.assign(glassOptics(box.zw, distance, gradient, uvCur, size, material, glass.filters.element(i), glass.bodies.element(i), sample, invSize))
            }).Else(() => {
              const opticalSize = presentation ? mix(box.zw, vec2(radius.max(1)), presentation.y) : box.zw
              body.assign(regularGlass(opticalSize, distance, gradient, uvCur, size, dark, sample, filtered, blurred, tuning ? undefined : presentation?.y, tuning, invSize))
            })
            if (presentation) {
              body.addAssign(vec3(1).sub(body).mul(presentation.w.mul(tuning?.edges.z ?? .405)))
            }
            const inked = tuning ? whiteInkFace(body, distance, presentation?.z ?? float(textFaceLimit), tuning, uvCur) : body
            under.addAssign(inked.sub(under).mul(coverage))
          })
          result.xyz.addAssign(under.sub(result.xyz).mul(opacity))
          })
          })
        })
      })
      })
    }
    if (glass.bounds) {
      const gb = glass.bounds
      If(pixel.x.greaterThanEqual(gb.x.sub(haloPad)).and(pixel.x.lessThanEqual(gb.z.add(haloPad)))
        .and(pixel.y.greaterThanEqual(gb.y.sub(haloPad)).and(pixel.y.lessThanEqual(gb.w.add(haloPad)))), loopSurfaces)
    } else {
      loopSurfaces()
    }
    if (pair && filtered && blurred) {
      If(pair.z.greaterThan(0), () => {
        const merged = mergedGlassPair(result, glass.boxes.element(pair.x.toInt()), glass.boxes.element(pair.y.toInt()),
          glass.viewport, pixelsPerPoint, sample, filtered, blurred, glass.presentation?.element(pair.y.toInt()).w, pair.z, tuning, invSize)
        if (glass.presentation) {
          result.addAssign(merged.sub(result).mul(glass.presentation.element(pair.x.toInt()).x))
        } else {
          result.assign(merged)
        }
      })
    }
    return result
  })()
}
