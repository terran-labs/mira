import { bedLies, bedZones } from '../water/sediment'
import { Fn, If, cameraPosition, color, dot, float, floor, fract, hash, max, min, mix, mx_noise_float, select, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { HIGH_ROCK, SIERRA_ROCK } from './rockCover'
import { LAKE_DEEP_FROM, LAKE_DEEP_SHADE, LAKE_DEEP_TO, LAKE_SILT } from './lakeShade'
import type { GroundNode } from './material'

/** Two crystal sizes in rock space. Band-limit each independently, so angled
 * faces keep coarse flecks when fine grains fall below a pixel. */
export function graniteMinerals(p: GroundNode, pixel: GroundNode): GroundNode {
  return Fn(() => {
    const out = vec3(0).toVar()
    const fine = float(1).sub(smoothstep(0.004, 0.013, pixel))
    const coarse = float(1).sub(smoothstep(0.012, 0.041, pixel))
    If(coarse.greaterThan(0), () => {
      // A rotated field cuts across the broader feldspar plates. Narrow
      // transition bands leave angular bright quartz and dark mica edges.
      const q = vec3(p).toVar()
      const plates = mx_noise_float(q.mul(vec3(26, 37, 32))).toVar()
      const chips = float(0).toVar()
      If(fine.greaterThan(0), () => {
        chips.assign(mx_noise_float(q.add(q.yzx.mul(0.38)).sub(q.zxy.mul(0.31)).mul(94)))
      })
      const inclusion = plates.mul(0.63).add(chips.mul(fine)).toVar()
      const crystal = smoothstep(0.295, 0.42, inclusion)
      const feldspar = smoothstep(0.07, 0.24, plates.sub(chips.mul(0.22)))
      const mica = float(1).sub(smoothstep(-0.47, -0.33, inclusion))
      out.assign(vec3(crystal, feldspar, mica).mul(coarse))
    })
    return out
  })()
}

interface SierraJointInputs { side: GroundNode; rear: GroundNode; sideShare: GroundNode }

// Fixed projections keep the phase in world space. Use the native surface
// normal to blend the results, so turning a face never drags a crack across it.
export function sierraJointInputs(p: GroundNode, inverseTile: GroundNode, dx: GroundNode, dy: GroundNode, normal: GroundNode): SierraJointInputs {
  const tile = float(inverseTile)
  const width = (axis: GroundNode) => max(vec3(dx).dot(axis).abs(), vec3(dy).dot(axis).abs())
  const pack = (a: GroundNode, b: GroundNode) => vec4(vec3(p).dot(a), vec3(p).dot(b), width(a), width(b)).toVar()
  const nx = float(normal.x).mul(float(normal.x)), nz = float(normal.z).mul(float(normal.z))
  return {
    side: pack(vec3(tile.mul(8), -0.0035, tile.mul(32)), vec3(tile.mul(-8), 0.0068, tile.mul(8))),
    rear: pack(vec3(tile.mul(32), -0.0045, tile.mul(-8)), vec3(tile.mul(8), 0.0073, tile.mul(8))),
    sideShare: smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar(),
  }
}

function weatheredStone(inside: GroundNode, _joint: SierraJointInputs, slow: GroundNode,
  flecks: GroundNode, grain: GroundNode, footprint: GroundNode,
  exposure: GroundNode, snowpack: GroundNode, rich: boolean): GroundNode {
  // The periodic joint strips that once ran here drew a fine ruled grid on close walls and
  // repeating bars at range (#762). graniteFace draws the granite's joints, ledges and blocks.
  const joints = vec3(0)
  const speckles = float(grain).mul(float(inside)).mul(float(1).sub(smoothstep(0.22, 0.69, footprint)))
  const tone = float(0.74).add(slow.mul(0.075)).add(flecks.mul(0.027)).add(speckles.mul(rich ? 0.07 : 0.045))
    .add(joints.y).clamp(0, 1)
  const shadow = joints.x.clamp(0, 1)
  const relief = joints.z.mul(rich ? 1 : 0.73)
    .mul(float(exposure)).mul(float(1).sub(float(snowpack).mul(0.86)))
  return vec4(tone, shadow, relief, exposure)
}

/**
 * One structural field for stone colour and bump relief. The horizontal phases
 * span an integer number of cycles per tile, including the oblique cross joints.
 * Feather the reused terrain noise at the point where its coordinates wrap.
 */
export function sierraStone(
  p: GroundNode, inverseTile: GroundNode, slope: GroundNode, backdrop: GroundNode, snowpack: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
  granitic = false, joint?: SierraJointInputs,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    // Evaluate scene derivatives before the exposure branch on both backends.
    const projected = granitic && joint ? {
      side: vec4(joint.side).toVar(), rear: vec4(joint.rear).toVar(), sideShare: float(joint.sideShare).toVar(),
    } : null
    const sceneFootprint = projected ? float(footprint).toVar() : footprint
    const tile = float(inverseTile)
    const map = vec2(p.x, p.z).mul(tile).toVar()
    const seam = vec2(0.5).sub(map.add(0.5).fract().sub(0.5).abs())
    const inside = smoothstep(0, tile.mul(SIERRA_ROCK.seam), min(seam.x, seam.y))
    const slow = float(broad).mul(inside).toVar()
    const flecks = float(mid).mul(inside).toVar()
    const exposedSlope = granitic ? smoothstep(SIERRA_ROCK.graniteLo, SIERRA_ROCK.graniteHi, slope)
      : smoothstep(SIERRA_ROCK.lo, SIERRA_ROCK.hi, float(slope).add(slow.mul(SIERRA_ROCK.broad).add(flecks.mul(SIERRA_ROCK.mid))
        .mul(smoothstep(SIERRA_ROCK.slopeLo, SIERRA_ROCK.slopeHi, float(slope)))))
    const exposure = exposedSlope.mul(float(backdrop)).toVar()
    If(exposure.greaterThan(0.001), () => {
      if (projected) {
        out.assign(weatheredStone(inside, projected, slow, flecks, grain, sceneFootprint, exposure, snowpack, rich))
        return
      }
      const y = float(p.y)
      const fold = sin(map.dot(vec2(7, -9)).add(y.mul(0.0016)).mul(Math.PI * 2)).toVar()
      const block = sin(map.dot(vec2(17, 11)).sub(y.mul(0.0033)).mul(Math.PI * 2)).toVar()
      const strike = map.dot(vec2(37, 29)).sub(y.mul(0.0045)).add(fold.mul(0.32))
        .add(slow.mul(0.65)).add(block.mul(0.15)).add(flecks.mul(0.18)).fract().toVar()
      const shear = map.dot(vec2(-23, 39)).add(y.mul(0.013)).sub(fold.mul(0.22))
        .add(block.mul(0.28)).add(flecks.mul(0.24)).fract().toVar()
      const edge = min(strike, float(1).sub(strike)).toVar()
      const cross = min(shear, float(1).sub(shear)).toVar()
      const pixel = float(footprint).mul(tile.mul(77).add(0.018)).toVar()
      const resolved = float(1).sub(smoothstep(0.10, 0.37, pixel))
      const split = smoothstep(-0.25, 0.49, slow.mul(0.63).add(block.mul(0.43))).toVar()
      const main = float(1).sub(smoothstep(0.013, pixel.mul(0.55).add(0.11), edge)).mul(split)
      const minor = float(1).sub(smoothstep(0.018, pixel.mul(0.59).add(0.065), cross))
        .mul(float(1).sub(smoothstep(0.13, 0.31, edge))).mul(smoothstep(-0.20, 0.47, flecks.sub(fold.mul(0.19))))
      const fracture = max(main, minor.mul(0.77)).mul(resolved)
      const wash = smoothstep(0.05, 0.16, strike).mul(float(1).sub(smoothstep(0.20, 0.43, strike)))
        .mul(split).mul(resolved).toVar()
      const ledge = smoothstep(0.11, 0.27, shear).mul(float(1).sub(smoothstep(0.50, 0.79, shear)))
        .mul(split).mul(resolved).toVar()
      const mottle = smoothstep(-0.59, 0.59, slow.mul(0.66).add(flecks.mul(0.48)).add(block.mul(0.28)))
      const crystals = rich ? float(grain).mul(inside).mul(float(1).sub(smoothstep(0.22, 0.76, float(footprint)))).mul(0.16)
        : float(0)
      // Runoff stains follow vertical cracks over tens of metres. Stretch in
      // height only, so walls facing different bearings have the same grain.
      const runoff = mx_noise_float(vec3(p).mul(vec3(0.071, 0.009, 0.071))
        .add(slow.mul(0.81))).mul(inside).toVar()
      const rib = smoothstep(-0.33, 0.33, runoff.add(flecks.mul(0.27))).toVar()
      const stain = float(1).sub(smoothstep(0.009, 0.08, runoff.add(flecks.mul(0.09)).abs()))
        .mul(smoothstep(0.18, 0.55, slope)).mul(resolved)
      const tone = mottle.mul(0.39).add(ledge.mul(0.21)).add(rib.mul(0.42)).add(0.035).add(crystals).clamp(0, 1)
      const shadow = max(max(fracture, wash.mul(0.56)), stain.mul(0.74)).toVar()
      const relief = ledge.mul(rich ? 0.53 : 0.38).sub(fracture.mul(rich ? 0.65 : 0.42))
        .sub(wash.mul(0.15)).mul(exposure).mul(float(1).sub(float(snowpack).mul(0.86)))
      out.assign(vec4(tone, shadow, relief, exposure))
    })
    return out
  })().toVar()
}

/**
 * The granite's sheet-joint field (#762): a 2D noise on the face's own plane (across by a world
 * axis, down by height), shifted by the world's seeded phase. Its zero contour is a joint;
 * positive just above one. graniteFace draws its crack lines and plate sides from it, and the
 * snow lays its ledges on the step above, so keep this signature stable and announce any
 * change to the field's shape.
 */
export function graniteSheetJoint(p: GroundNode, up: GroundNode, phase: GroundNode): GroundNode {
  return Fn(() => {
    const n = vec3(up)
    const at = vec3(p).add(vec3(phase).mul(61)).toVar()
    const nx = float(n.x).mul(n.x), nz = float(n.z).mul(n.z)
    const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
    const sheet = (across: GroundNode) => mx_noise_float(vec2(float(across).mul(0.04), float(at.y).mul(0.0025)).add(41))
    const f = float(0).toVar()
    If(facingX.greaterThan(0), () => { f.addAssign(sheet(at.z).mul(facingX)) })
    If(facingX.lessThan(1), () => { f.addAssign(sheet(at.x).mul(float(1).sub(facingX))) })
    return f
  })()
}

/**
 * The granite's ledge bands (#762): wavy bands about 90 m tall rise up every steep face,
 * warped by a plate noise drawn on the face's own plane. Returns vec4(t, lip, index, height):
 * t runs from 0 at a band's foot to 1 at its lip; lip is the lip's width as a share of the
 * band (at least 4 m, wider when a pixel is larger); index numbers the band; height is its
 * height in metres. graniteFace steps the relief and starts its stains at each lip, and the
 * snow lies on the lips, so keep this signature stable and announce any change to the field.
 */
export function graniteLedge(p: GroundNode, up: GroundNode, phase: GroundNode, broad: GroundNode,
  footprint: GroundNode = float(0)): GroundNode {
  return Fn(() => {
    const n = vec3(up)
    const at = vec3(p).add(vec3(phase).mul(61)).toVar()
    const nx = float(n.x).mul(n.x), nz = float(n.z).mul(n.z)
    const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
    const plates = (across: GroundNode) => mx_noise_float(vec2(float(across).mul(0.011), float(at.y).mul(0.016)).add(203))
    const f = float(0).toVar()
    If(facingX.greaterThan(0), () => { f.addAssign(plates(at.z).mul(facingX)) })
    If(facingX.lessThan(1), () => { f.addAssign(plates(at.x).mul(float(1).sub(facingX))) })
    const band = float(90).mul(float(broad).mul(0.3).add(1)).toVar()
    const q = float(at.y).add(f.mul(30)).div(band).toVar()
    const lip = max(float(4), float(footprint).mul(3)).div(band).min(0.35)
    return vec4(q.fract(), lip, q.floor(), band)
  })()
}

/** Width of a close block's edge groove in metres: about 20 cm, or two pixels when a pixel is larger. */
export function graniteBlockLip(footprint: GroundNode): GroundNode {
  return max(float(0.2), float(footprint).mul(2))
}

/**
 * The granite's close blocks (#762): within about 150 m, rock breaks into straight-edged
 * blocks on the face's own plane. Sheeting rows four to nine metres tall, each with its own
 * dip and offset, are cut into slabs 4 to 20 m wide. Every block is a raised face with its
 * own height and tilt that bevels down to its neighbours, with a hard shadow line under each
 * sheeting lip. Every edge is a ramp at least two pixels wide along the pattern's own axes
 * (dpx and dpy are the position's screen derivatives); a block smaller than about three
 * pixels fades to the mean instead of aliasing.
 * Returns vec4(row, relief, shade, near): row runs from 0 at a block's foot to 1 at its top
 * edge, where snow can sit; relief is in metres; shade is the shadow line under a lip; near is
 * how much of the layer is drawn (0 past about 150 m, where it costs nothing). Keep this
 * signature stable and announce any change to the field.
 */
export function graniteBlock(p: GroundNode, up: GroundNode, phase: GroundNode, footprint: GroundNode,
  dpx: GroundNode = vec3(0), dpy: GroundNode = vec3(0), zone: GroundNode = float(0)): GroundNode {
  return Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    // Fade by footprint, and never past 150 m whatever the view's angle.
    const near = float(1).sub(smoothstep(0.14, 0.26, float(footprint)))
      .mul(float(1).sub(smoothstep(110, 150, cameraPosition.sub(p).length()))).toVar()
    If(near.greaterThan(0.001), () => {
      const n = vec3(up)
      const at = vec3(p).add(vec3(phase).mul(61)).toVar()
      const nx = float(n.x).mul(n.x), nz = float(n.z).mul(n.z)
      const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
      // Metres per pixel along each of the pattern's axes, the larger of the two screen axes.
      // At a grazing view these differ by ten times or more, so each axis filters on its own.
      const per = (axis: 'x' | 'y' | 'z') => max(float(vec3(dpx)[axis]).abs(), float(vec3(dpy)[axis]).abs())
      const upPx = per('y').max(1e-4).toVar()
      const cells = (across: GroundNode, acrossPx: GroundNode) => {
        const a = float(across), y = float(at.y)
        // A broad, gentle warp: sheeting lines stay straight over tens of metres, yet crowd and
        // spread by about six times, converge and pinch out.
        const warp = mx_noise_float(vec2(a.mul(0.015), y.mul(0.03)).add(311)).toVar()
        // About a third of a wall is blocky; the rest is massive rock with a few long cracks.
        const blocky = smoothstep(0.25, 0.5, float(zone).add(warp.mul(0.15))).toVar()
        // Sheeting rows, each zone tilted its own way.
        const rowF = y.add(a.mul(float(zone).mul(0.3))).div(6).add(warp.mul(1.6)).toVar()
        const row = rowF.floor().toVar()
        const fv = rowF.fract().toVar()
        const dip = hash(row.add(5000).toUint()).toVar()
        const spread = hash(row.add(9000).toUint()).toVar()
        // Joints are dense only in blocky rock: slabs 3 to 8 m there, 15 to 40 m elsewhere.
        const width = mix(mix(float(15), float(40), spread), mix(float(3), float(8), spread), blocky).toVar()
        const colF = a.add(y.mul(dip.sub(0.5).mul(0.35))).div(width).add(dip.mul(13)).toVar()
        const col = colF.floor().toVar()
        const fu = colF.fract().toVar()
        const cell = row.mul(977).add(col).add(40000).toVar()
        // Pixels per cell along each axis; a pattern under about three pixels fades to its mean.
        // Size a cell on screen by the largest footprint along all three world axes: on a face
        // turning away, the axis into the wall can dominate and two face axes undercount it.
        const anyPx = max(max(per('x'), per('y')), per('z')).max(float(acrossPx)).toVar()
        const pxU = anyPx.mul(1.35).div(width).max(1e-5)
        // The row coordinate moves up to about 0.29 a metre with height and 0.12 sideways, so
        // never more than 0.41 a metre in any direction.
        const pxV = anyPx.mul(0.41)
        const shown = smoothstep(3, 6, float(1).div(max(pxU, pxV))).toVar()
        // Which edges show: every edge in blocky rock; in massive rock only a third of the
        // sheeting lines, as long cracks, and no column joints.
        const keepRow = mix(float(0.35), float(1), blocky)
        const showFoot = hash(row.add(222).toUint()).lessThan(keepRow)
        const showTop = hash(row.add(223).toUint()).lessThan(keepRow)
        const showLeft = hash(cell.add(111).toUint()).lessThan(blocky)
        // The right edge is the next block's left edge, so both sides agree.
        const showRight = hash(cell.add(112).toUint()).lessThan(blocky)
        const toEdgeU = min(select(showLeft, fu, float(1)), select(showRight, float(1).sub(fu), float(1)))
        const toEdgeV = min(select(showFoot, fv, float(1)), select(showTop, float(1).sub(fv), float(1)))
        // Every visible edge is a ramp at least two pixels wide and 25 cm in metres.
        // At least four pixels: a metre of relief over fewer lights as a hard bright and dark
        // stripe, and where rows crowd those stripes stack into a comb.
        const bevelU = max(pxU.mul(4), float(0.4).div(width))
        const bevelV = max(pxV.mul(4), float(0.07))
        const inside = smoothstep(0, bevelU, toEdgeU).mul(smoothstep(0, bevelV, toEdgeV)).toVar()
        // Relief bevels to nothing at every cell edge, shown or not, so it is continuous: two
        // blocks either side of a hidden edge never meet in a step with no groove to explain it.
        const allU = min(fu, float(1).sub(fu)), allV = min(fv, float(1).sub(fv))
        const level = smoothstep(0, bevelU, allU).mul(smoothstep(0, bevelV, allV))
        const lift = hash(cell.toUint()).sub(0.5).toVar()
        const tiltU = hash(cell.add(70000).toUint()).sub(0.5)
        const tiltV = hash(cell.add(80000).toUint()).sub(0.5)
        // Blocks stand proud only in blocky rock. Massive rock keeps one surface.
        const face = lift.mul(1.0)
          .add(tiltU.mul(fu.sub(0.5)).mul(width).mul(0.06))
          .add(tiltV.mul(fv.sub(0.5)).mul(0.6))
          // Only clearly blocky rock lifts: a faint lift in massive rock drew a lone pale rim.
          .mul(smoothstep(0.55, 0.9, blocky))
        // A few blocks have fallen away: a sharp recess with a dark back and an overhang above.
        // Fallen-block holes read as dark windows at this scale; none for now.
        const missing = hash(cell.add(33333).toUint()).lessThan(0).toVar()
        const sharp = smoothstep(0, max(pxU.mul(2), float(0.08).div(width)), allU)
          .mul(smoothstep(0, max(pxV.mul(2), float(0.015)), allV))
        // Relief only where a block spans at least about eight pixels.
        const resolved = smoothstep(8, 14, float(1).div(max(pxU, pxV)))
        const relief = select(missing, sharp.mul(-1.2), face.mul(level)).mul(shown).mul(resolved)
        // The dark back and overhang shadow of a missing block.
        const hole = select(missing, sharp.mul(0.55).add(smoothstep(0.7, 0.95, fv).mul(sharp).mul(0.3)), float(0))
        // No drawn edge lines: at a grazing view they knit into a dark cobweb. Edges read from
        // the relief alone, lit by the sun; only a fallen block's hole is shaded.
        const shade = hole.mul(shown).toVar()
        return vec4(fv, relief, shade, 0)
      }
      // One projection only: two block patterns overlaid near a diagonal bearing interfere
      // into a comb. The blocks fade out approaching the 45 degree seam instead, so it draws no
      // line, and the seam band pays one noise tap, not two.
      const share = nx.div(max(nx.add(nz), 0.0001)).toVar()
      const seam = smoothstep(0, 0.1, share.sub(0.5).abs()).toVar()
      // Choose the axis first and build the cells once: an If and Else around two calls would
      // emit the whole block pattern twice in the shader (#762, about 5 KB of WGSL).
      const useSide = share.greaterThan(0.5)
      const picked = vec4(cells(select(useSide, at.z, at.x), select(useSide, per('z'), per('x')))).toVar()
      out.assign(vec4(picked.x, picked.y.mul(seam), picked.z.mul(seam), near))
    })
    return out
  })()
}

/**
 * Smooth value noise with its analytic gradient (#762): vec3(value 0 to 1, d/dx, d/dy) at `uv`,
 * from an integer hash of the four lattice corners and a quintic fade, so the gradient is
 * continuous everywhere: no cells, no screen derivatives. A layout function, emitted once.
 */
const smoothNoise = Fn(([uv]: [GroundNode]) => {
  const cell = floor(vec2(uv)).toVar()
  const f = vec2(uv).sub(cell).toVar()
  const corner = (dx: number, dy: number) => hash(cell.x.add(dx + 32768).toUint().mul(65537)
    .add(cell.y.add(dy + 32768).toUint().mul(2654435761)))
  const a = corner(0, 0).toVar(), b = corner(1, 0).toVar(), c = corner(0, 1).toVar(), d = corner(1, 1).toVar()
  const u = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar()
  const du = f.mul(f).mul(f.mul(f.sub(2)).add(1)).mul(30)
  const k = a.sub(b).sub(c).add(d).toVar()
  const value = a.add(b.sub(a).mul(u.x)).add(c.sub(a).mul(u.y)).add(k.mul(u.x).mul(u.y))
  const grad = du.mul(vec2(b.sub(a).add(k.mul(u.y)), c.sub(a).add(k.mul(u.x))))
  return vec3(value, grad.x, grad.y)
}, { uv: 'vec2', return: 'vec3' })

/**
 * Weathered granite grain on close rock (#762): two octaves of smooth noise about 2 m and 0.6 m
 * across, stretched a little along the rock's horizontal ledges and vertical fractures. Their
 * analytic gradient tilts the normal directly, so the surface is never flat-shaded and never
 * combs at a grazing view; each octave fades out by the pixel's footprint along all three axes
 * before its period drops under about four pixels. The low ground of the coarse octave holds a
 * little crevice shade; the fine one carries a faint mineral speckle.
 * Returns vec4(height slope across the slope, height slope up it, albedo change, how much is drawn).
 */
export function graniteGrain(p: GroundNode, up: GroundNode, phase: GroundNode,
  dpx: GroundNode, dpy: GroundNode): GroundNode {
  return Fn(() => {
    const out = vec4(0).toVar()
    const slope = float(1).sub(vec3(up).y)
    const reach = float(1).sub(smoothstep(80, 140, cameraPosition.sub(p).length()))
    const on = smoothstep(0.15, 0.3, slope).mul(reach).toVar()
    If(on.greaterThan(0.001), () => {
      const at = vec3(p).add(vec3(phase).mul(61)).toVar()
      // A pure world axis across the slope, fading out at the diagonal where it changes: a
      // blended axis folds on curved domes into chevrons.
      const n = vec3(up)
      const nx = float(n.x).mul(n.x), nz = float(n.z).mul(n.z)
      const share = nx.div(max(nx.add(nz), 0.0001)).toVar()
      const seam = smoothstep(0, 0.12, share.sub(0.5).abs())
      const uv = vec2(select(share.greaterThan(0.5), at.z, at.x), at.y).toVar()
      const per = (axis: 'x' | 'y' | 'z') => max(float(vec3(dpx)[axis]).abs(), float(vec3(dpy)[axis]).abs())
      const pixel = max(max(per('x'), per('y')), per('z')).max(1e-4).toVar()
      // An octave `across` by `tall` metres: its gradient in height per metre, faded by footprint.
      // Its lattice is turned by `turn` radians so value noise's square grid never lines up
      // with the wall; the gradient is turned back so the light stays exact.
      const octave = (across: number, tall: number, height: number, salt: number, turn: number) => {
        const c = Math.cos(turn), sn = Math.sin(turn)
        const shown = smoothstep(4, 10, float(Math.min(across, tall)).div(pixel)).toVar()
        const q = uv.div(vec2(across, tall)).toVar()
        const nv = vec3(smoothNoise(vec2(q.x.mul(c).sub(q.y.mul(sn)), q.x.mul(sn).add(q.y.mul(c))).add(salt))).toVar()
        const back = vec2(nv.y.mul(c).add(nv.z.mul(sn)), nv.z.mul(c).sub(nv.y.mul(sn)))
        return { shown, value: nv.x, slope: back.div(vec2(across, tall)).mul(height).mul(shown) }
      }
      const coarse = octave(1.6, 2.4, 0.35, 0, 0.4)
      const fine = octave(0.5, 0.7, 0.08, 71.3, -0.65)
      const crevice = smoothstep(0.4, 0.05, coarse.value).mul(coarse.shown).mul(0.18)
      const speckle = fine.value.sub(0.5).mul(fine.shown).mul(0.1)
      const drawn = on.mul(seam).toVar()
      const g = coarse.slope.add(fine.slope).mul(drawn)
      out.assign(vec4(g.x, g.y, speckle.sub(crevice).mul(drawn), drawn))
    })
    return out
  })()
}

/**
 * Large-scale granite structure that survives at a kilometre (#762). Returns a colour
 * multiplier in xyz and shading relief in metres in w; the ground computes it once per pixel
 * and shares it between colour and normal.
 *
 * - Ledges: wavy bands about 90 m tall, warped by a plate field, rise up every face. Each band
 *   ends at a lip, which is an exfoliation step in the relief and the edge of a plate of its
 *   own tone.
 * - Stains: three widths, about 1.5, 5 and 20 m. They start under a lip and fade toward the
 *   foot of the band, most faint and a few strong, and widen where the slope eases. Their
 *   tone is dark water streak, rust or pale mineral bloom by region.
 * - Joints: shadowed grooves about 1.5 m wide wander down steep walls in broken segments.
 *
 * Each field is drawn on the face's own plane: across the slope by a world axis, down it by
 * height alone, so streaks run down the fall line on any wall or slab whatever its bearing.
 * Close rock within about 150 m (graniteBlock) adds straight-edged blocks with flat faces,
 * grooved edges and their own heights and tilts, and crystal grain, each faded by footprint.
 *
 * No texture reads. 2D noise taps per projection on steep rock past about 80 m: streaks,
 * seeps, veins, sheet joints and ledge plates, five on phones, six on rich tiers. Within
 * 150 m the blocks add one. The grain is a hash and adds no noise. A face takes one projection, or both in a narrow band near
 * the diagonal. Gentle ground below slope 0.08 takes none.
 */
export function graniteFace(p: GroundNode, normal: GroundNode, phase: GroundNode, broad: GroundNode,
  mid: GroundNode, footprint: GroundNode, rich: boolean, fineField: GroundNode = float(0),
  dpx: GroundNode = vec3(0), dpy: GroundNode = vec3(0), closeRock = true,
  grain: GroundNode | null = null): GroundNode {
  return Fn(() => {
    const out = vec4(1, 1, 1, 0).toVar()
    const up = vec3(normal)
    const slope = float(1).sub(up.y).toVar()
    If(slope.greaterThan(0.08), () => {
      const steep = smoothstep(0.22, 0.62, slope).toVar()
      // Each world shifts every field by its own seeded phase.
      const at = vec3(p).add(vec3(phase).mul(61)).toVar()
      const nx = float(up.x).mul(up.x), nz = float(up.z).mul(up.z)
      const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
      // a: streaks (5 m), seeps (20 m). b: fine streaks (1.5 m), veins. The ledge bands come from
      // graniteLedge, shared with the snow's lips.
      // The sheet joints come from graniteSheetJoint, shared with the snow's ledges.
      const fields = (across: GroundNode) => {
        const a = float(across), y = float(at.y)
        return {
          a: vec4(
            mx_noise_float(vec2(a.mul(0.11), y.mul(0.0065))),
            mx_noise_float(vec2(a.mul(0.032), y.mul(0.0017)).add(151)),
            float(0),
            float(0),
          ),
          // Aplite veins: pale dykes that wander across the grain of the wall.
          b: vec2(rich ? mx_noise_float(vec2(a.mul(0.33), y.mul(0.018)).add(13)) : float(0),
            // Veins are faint at a phone's range; the rich tiers alone pay for them.
            rich ? mx_noise_float(vec2(a.mul(0.014).add(y.mul(0.009)), y.mul(0.016).sub(a.mul(0.006))).add(377)) : float(0)),
        }
      }
      // Both projections, cross-faded near the diagonal. Reading the noise once on a blended
      // coordinate is smaller, but on a curved dome that coordinate folds back on itself and
      // mirrors the pattern into chevrons.
      const fa = vec4(0).toVar(), fb = vec2(0).toVar()
      If(facingX.greaterThan(0), () => {
        const f = fields(at.z)
        fa.addAssign(f.a.mul(facingX))
        fb.addAssign(f.b.mul(facingX))
      })
      If(facingX.lessThan(1), () => {
        const f = fields(at.x)
        fa.addAssign(f.a.mul(float(1).sub(facingX)))
        fb.addAssign(f.b.mul(float(1).sub(facingX)))
      })
      const foot = float(footprint)
      // Metres per pixel across the slope and up it, each the larger of the two screen axes.
      const per = (axis: 'x' | 'y' | 'z') => max(float(vec3(dpx)[axis]).abs(), float(vec3(dpy)[axis]).abs())
      const acrossPx = mix(per('x'), per('z'), facingX).max(1e-4).toVar()
      const upPx = per('y').max(1e-4).toVar()
      const pixel = max(acrossPx, upPx).toVar()
      // A layer whose features are smaller than about three pixels across fades to its mean.
      const resolves = (period: number) => smoothstep(3, 6, float(period).div(acrossPx))
      const sheet = float(graniteSheetJoint(p, normal, phase)).toVar()

      // Ledge bands: height rises through each band; t runs from 0 at its foot to 1 at its lip.
      const ledge = vec4(graniteLedge(p, normal, phase, broad, foot)).toVar()
      const t = ledge.x.toVar()
      const lip = ledge.y.toVar()
      const step = t.mul(float(1).sub(smoothstep(float(1).sub(lip), 1, t))).toVar()
      // Streaks begin just under the lip and fade toward the band's foot.
      const head = smoothstep(0, 0.8, t).mul(float(1).sub(smoothstep(float(1).sub(lip.mul(1.5)), 1, t)))
      // Most streaks are faint; the 20 m field picks the few strong ones.
      const strength = smoothstep(-0.3, 0.6, fa.y).pow(2).mul(0.8).add(0.2)
      // Stains pool and widen where a wall eases into a slab.
      const ease = smoothstep(0.15, 0.3, slope).mul(float(1).sub(smoothstep(0.35, 0.55, slope))).mul(0.14)
      const streak = smoothstep(0.0, 0.5, fa.x.add(ease)).mul(strength).mul(resolves(9))
      const fine = rich ? smoothstep(0.12, 0.5, fb.x.add(ease)).mul(strength).mul(0.6).mul(resolves(3)) : float(0)
      const seep = smoothstep(0.2, 0.55, fa.y.add(ease)).mul(0.5)
      const wallMask = smoothstep(0.12, 0.45, slope).toVar()
      const stain = max(max(streak, fine), seep).mul(head.mul(0.75).add(0.25)).mul(wallMask).toVar()
      // Regional stain tone from the existing 83 m noise: water black, rust, or pale bloom.
      const region = float(broad).add(float(mid).mul(0.35)).toVar()
      const stainTone = mix(vec3(0.3, 0.3, 0.31), vec3(0.74, 0.56, 0.42), smoothstep(0.3, 0.55, region))
      const stained = mix(stainTone, vec3(1.08, 1.07, 1.04), smoothstep(-0.45, -0.65, region))

      // Joints: a feathered groove about 1.5 m wide. Its field changes about 0.064 a metre
      // across the wall; once the groove is narrower than a pixel and a half it stops growing
      // and fades instead, so a joint never smears into a wide dark band at a grazing view.
      const ink = (field: GroundNode, natural: number, perMetre: number) => {
        const w = max(float(natural), acrossPx.mul(perMetre * 1.5))
        return float(1).sub(smoothstep(w.mul(0.3), w, float(field).abs())).mul(float(natural).div(w))
      }
      // Broken into segments tens of metres long that taper rather than stop.
      // A joint is a seam running down the wall. Where its contour turns to close round a
      // hump or hollow of the field (a horseshoe or an 8), the field hardly changes across the
      // slope; read it three metres over and draw the joint only where it changes briskly.
      // A mask, so one read on the face's main projection is enough (the narrow diagonal band
      // may mask a joint a little early); a second blended joint field cost a kilobyte of WGSL.
      const mainAcross = select(facingX.greaterThan(0.5), at.z, at.x).add(3)
      const besideSheet = mx_noise_float(vec2(mainAcross.mul(0.04), float(at.y).mul(0.0025)).add(41))
      const seam = smoothstep(0.05, 0.12, besideSheet.sub(sheet).abs())
      const cracks = ink(sheet, 0.05, 0.064).mul(seam).mul(smoothstep(0.35, 0.6, slope))
        .mul(smoothstep(-0.6, 0.3, float(mid))).toVar()

      // Plates: each band and each side of a joint takes its own tone.
      // Blend across both the lip and the joint so no plate edge draws a line of its own.
      const plateId = ledge.z.add(1024)
      const across = smoothstep(-0.25, 0.25, sheet)
      const plateA = mix(hash(plateId.toUint()), hash(plateId.add(517).toUint()), across)
      const plateB = mix(hash(plateId.sub(1).toUint()), hash(plateId.add(516).toUint()), across)
      const plate = mix(plateB, plateA, smoothstep(0, 0.3, t)).sub(0.5)
        .mul(float(1).sub(smoothstep(2, 8, foot))).toVar()
      // Tone by zone: weathered rock paler and warmer, fresh rock darker and cooler.
      const zoneTone = mix(vec3(1.07, 1.05, 1.01), vec3(0.9, 0.92, 0.95), smoothstep(-0.35, 0.45, float(broad).add(float(mid).mul(0.25))))
      const tone = zoneTone.mul(plate.mul(0.12).add(1)).mul(mix(vec3(0.94, 0.95, 0.97), vec3(1.04, 1.02, 0.99), smoothstep(-0.2, 0.2, sheet)))
      const lichen = smoothstep(0.25, 0.7, float(mid)).mul(float(1).sub(steep.mul(0.6))).mul(0.35)
      // Veins: about half a metre wide, only in some regions, faded with the footprint.
      const vein = ink(fb.y, 0.012, 0.03)
        .mul(smoothstep(0.15, 0.45, float(broad).negate())).mul(wallMask).toVar()

      // Close rock, within about 150 m: straight-edged blocks with flat faces, grooved edges
      // and their own heights and tilts, and crystal grain. Each fades by footprint.
      const close = vec4(1, 1, 1, 0).toVar()
      // Phones up to High omit the close layer from the shader (about 12 KB of WGSL), as the
      // route look omits its cells: what a phone resolves at range is all drawn above.
      const block = (closeRock ? vec4(graniteBlock(p, normal, phase, foot, dpx, dpy, broad)) : vec4(0, 0, 0, 0)).toVar()
      if (closeRock) If(block.w.greaterThan(0.001), () => {
        const near = block.w
        // Flat block faces stepping at their edges; raised blocks weather a little paler.
        const plateRelief = block.y.toVar()
        // Occlusion in the grooves and holes; only a slight tone step from block to block.
        const recess = block.z.mul(0.55)
        const plateTone = block.y.mul(0.04).clamp(-0.1, 0.1)
        // Crystal grain: feldspar pale, quartz grey, biotite dark, about 3 cm, gone by 20 m.
        // The grain is a 3D lattice, so its footprint is the largest along all three axes.
        const grainPx = max(max(per('x'), per('y')), per('z'))
        const grainOn = float(1).sub(smoothstep(0.01, 0.02, grainPx))
          .mul(float(1).sub(smoothstep(10, 18, cameraPosition.sub(p).length()))).toVar()
        const grainTone = vec3(1).toVar()
        If(grainOn.greaterThan(0.001), () => {
          const cell = vec3(p).mul(33).floor().add(1e6)
          const h = hash(cell.z.add(hash(cell.y.add(hash(cell.x.toUint()).mul(65536)).toUint()).mul(65536)).toUint())
          const crystal = mix(vec3(0.94, 0.95, 0.98), vec3(1.07, 1.05, 1.02), smoothstep(0.4, 0.44, h))
          const mica = mix(crystal, vec3(0.42), float(1).sub(smoothstep(0.12, 0.15, h)))
          const pink = mix(mica, vec3(1.1, 1.02, 0.98), smoothstep(0.9, 0.93, h))
          grainTone.assign(mix(vec3(1), pink, grainOn))
        })
        const tint = vec3(plateTone.mul(near).add(1))
          .mul(float(1).sub(recess.mul(near)))
          .mul(grainTone)
        close.assign(vec4(tint, plateRelief.mul(near)))
      })

      const colour = tone
        // Up close a stain is softer, never ink. (Breaking it up with the 1.4 m field drew a
        // speckled band where that field aliases at range, so it is not used here.)
        .mul(mix(vec3(1), stained, stain.mul(mix(float(0.9), float(0.55), block.w))))
        .mul(float(1).sub(cracks.mul(0.6)))
        .mul(mix(vec3(1), vec3(0.78, 0.8, 0.7), lichen))
        .mul(mix(vec3(1), vec3(1.32, 1.3, 1.26), vein))
        .mul(close.xyz)
        // Close grain: shade in its crevices and a faint mineral speckle.
        .mul(grain ? float(1).add(vec4(grain).z) : float(1))
      // Relief in metres: a step at each lip, a groove at each joint.
      // Exfoliation steps read on domes and slabs; sheer walls keep only a faint lip.
      const dome = smoothstep(0.1, 0.25, slope).mul(float(1).sub(smoothstep(0.5, 0.75, slope)).mul(0.75).add(0.25))
      const relief = step.sub(0.5).mul(2).mul(dome).sub(cracks.mul(0.8))
      out.assign(vec4(colour, relief.add(close.w)))
    })
    return out
  })()
}

export function sierraShelfSnow(p: GroundNode, normal: GroundNode, summit: GroundNode, line: GroundNode,
  broad: GroundNode, mid: GroundNode, cavity: GroundNode): GroundNode {
  const up = vec3(normal)
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = float(p.y).sub(line).div(summit).add(lee.mul(0.035))
    .add(float(cavity).max(0).mul(0.055)).add(float(broad).mul(0.074)).add(float(mid).mul(0.035))
  return smoothstep(-0.036, 0.041, drift).mul(smoothstep(0.58, 0.88, up.y))
}

// ---- #762 lake lane: the submerged lake bed and its wet margin (owned by the lake worker) ----
// The glacial basin's water is clear, so what lies under it is what a player sees in the shallows.
// The pale capillary silt and moraine gravel of the dry bank read as milky water there. Below the
// waterline the bed becomes wet, darker granite cobbles in a brown-olive silt with a little algae,
// darkening a step with depth (the water's own absorption does the rest). A narrow band just above
// the waterline is wet and darker. Nothing above that band changes.

/**
 * One cobble in its cell: coverage, a tone and a hue shift, all zero at its edge. About half the
 * cells hold none; the rest vary in size and are stretched along a random axis, so the bed reads as
 * scattered stones rather than a pattern of dots.
 */
const lakeCobble = Fn(([cell, point]: [GroundNode, GroundNode]) => {
  const h = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.1030, 0.0973))).toVar()
  h.addAssign(dot(h, h.yxz.add(33.33)))
  const r = fract(h.xxy.add(h.yzz).mul(h.zyx)).toVar()
  const r2 = fract(r.zxy.mul(17.37).add(r.yzx)).toVar()
  const present = smoothstep(0.1, 0.18, r2.x)
  const delta = point.sub(cell.add(0.5).add(r.xy.sub(0.5).mul(0.7))).toVar()
  // Stretch along a random direction: a flattened, elongated stone (offset avoids zero-length normalize).
  const axis = vec2(r2.y.sub(0.5).add(1e-5), r2.z.sub(0.5)).normalize()
  const along = dot(delta, axis), across = dot(delta, vec2(axis.y.negate(), axis.x))
  const size = mix(float(0.3), float(0.66), r.z).toVar()
  const d2 = along.mul(along).mul(0.55).add(across.mul(across).mul(1.5)).div(size.mul(size)).toVar()
  const cover = float(1).sub(smoothstep(0.62, 1, d2)).mul(present)
  // Each stone has its own tone (some darker than the silt, some lighter) and a slightly lit crown.
  const crown = float(1).sub(smoothstep(0.0, 1, d2))
  return vec3(cover, crown.mul(0.25).add(fract(r.z.mul(7.13)).mul(0.75)).mul(cover), r2.y.sub(0.5).mul(cover))
}, { cell: 'vec2', point: 'vec2', return: 'vec3' })

/** The lake's grey-olive glacial silt with its film of algae, from the ground's mid and fine noise. */
export function lakeSilt(mid: GroundNode, fine: GroundNode): GroundNode {
  const silt = mix(color(LAKE_SILT.dark), color(LAKE_SILT.light), float(fine).mul(0.5).add(0.5)).toVar()
  return mix(silt, color(LAKE_SILT.algae), smoothstep(-0.4, 0.5, float(mid)).mul(0.5))
}

/** What each channel of the bed keeps `depth` metres under the lake (lakeShade.ts lakeDeepShade). */
export function lakeDeepShadeNode(depth: GroundNode): GroundNode {
  return mix(vec3(1), vec3(...LAKE_DEEP_SHADE), smoothstep(LAKE_DEEP_FROM, LAKE_DEEP_TO, depth))
}

/**
 * The bed's mean tone `depth` metres under the lake, without its stones: the silt and the stones'
 * average the bed fades to at a distance, darkened with depth as the bed is. A plant rooted in the
 * bed fades into this at its foot (#1237, material.ts groundBedColour).
 */
export function lakeBedMean(depth: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return mix(lakeSilt(mid, fine), color(LAKE_SILT.mean), 0.45).mul(lakeDeepShadeNode(depth))
}

/** The bed under the Sierra lake and the wet band at its edge; `ground` everywhere else. */
function sierraLakeBed(p: GroundNode, ground: GroundNode, mid: GroundNode, fine: GroundNode, footprint: GroundNode,
  waterHeight: GroundNode, slope: GroundNode, broad: GroundNode, rock: GroundNode): GroundNode {
  return Fn(() => {
    const y = float(waterHeight).toVar()
    const out = vec3(ground).toVar()
    If(y.lessThan(0.45), () => {
      const edge = y.add(float(mid).mul(0.12)).toVar()
      // Wet margin: darker and slightly olive from 0.45 m above the waterline down to it.
      const wetBand = float(1).sub(smoothstep(0.05, 0.45, edge))
      out.assign(mix(out, out.mul(vec3(0.62, 0.64, 0.6)), wetBand))
      const submerged = float(1).sub(smoothstep(-0.18, 0.06, edge)).toVar()
      If(submerged.greaterThan(0.001), () => {
        // Cobbles about 0.5 m across, fading to their average tone before they can alias.
        // Warp the lattice a little so rows and columns never line up.
        const warp = vec2(sin(float(p.z).mul(1.3).add(float(p.x).mul(0.37))), sin(float(p.x).mul(1.1).sub(float(p.z).mul(0.29))))
        const pt = vec2(p.x, p.z).mul(1.9).add(warp.mul(0.35)).toVar()
        const base = pt.sub(0.5).floor().toVar()
        const stones = lakeCobble(base, pt).add(lakeCobble(base.add(vec2(1, 0)), pt))
          .add(lakeCobble(base.add(vec2(0, 1)), pt)).add(lakeCobble(base.add(vec2(1, 1)), pt)).toVar()
        const near = float(1).sub(smoothstep(0.08, 0.45, footprint))
        const cover = stones.x.min(1).mul(near).toVar()
        const inv = float(1).div(stones.x.max(1))
        const tone = stones.y.mul(inv).toVar()
        const hue = stones.z.mul(inv).toVar()
        // Grey-olive glacial silt: a warmer brown read as a flat mud band at 40 m, where the cobbles fade.
        const algae = lakeSilt(mid, fine)
        // Wet granite and darker basalt-like cobbles, some warmer, some cooler: close to the silt in value.
        // Packed stones: the gaps between them are dark silt in shadow, and the stones' tones straddle
        // the silt's so no single stone stands out as a pale dot.
        const cobble = mix(color(0x24241e), color(0x4c483c), tone.add(float(fine).mul(0.12)).clamp(0, 1))
          .mul(vec3(float(1).add(hue.mul(0.3)), float(1), float(1).sub(hue.mul(0.22))))
        const average = mix(algae, color(LAKE_SILT.mean), 0.45)
        const gaps = mix(algae, algae.mul(0.72), stones.x.min(1).mul(near))
        const zones = bedZones(y.negate(), slope, float(broad), float(mid))
        const fines = mix(vec3(0.156, 0.127, 0.082), algae, zones.silt)
        const bed = mix(fines, mix(mix(gaps, cobble, cover), average, float(1).sub(near)), zones.stone)
        // Soft mottle about 3 m and 0.8 m across: algae films and the light under ripples. It
        // breaks the 4 m terrain planes that otherwise read through clear water as flat facets
        // with straight edges, and it crosses cell edges without following them.
        const mottle = mx_noise_float(vec3(float(p.x).mul(0.33), float(p.z).mul(0.33), float(3.1)))
          .mul(0.6).add(mx_noise_float(vec3(float(p.x).mul(1.25), float(1.7), float(p.z).mul(1.25))).mul(0.4))
        const mottled = bed.mul(float(1).add(mottle.mul(mix(float(0.16), float(0.3), smoothstep(0.1, 1.2, y.negate())))))
        // Darker and greener with depth, sooner than before: shelves 1 m down are already dim,
        // and the water's absorption deepens it further.
        out.assign(mix(out, mix(out, mottled, bedLies(slope, rock)).mul(lakeDeepShadeNode(y.negate())), submerged))
      })
    })
    return out
  })()
}
/**
 * The dry bank above the Sierra lake, from the waterline to about 2.6 m up (#762, the lake lane).
 * It was pale moraine gravel all the way round, the dominant flaw from every view. The reference's
 * banks are dark damp soil and turf running to the water, with sand or gravel only in a few small
 * coves. `gravel` is the old bank colour, kept in the coves; `meadow` is the hillside above, which
 * the turf meets without a seam. Procedural only: no sampled texture (the ground is at its limit).
 */
function sierraLakeBank(p: GroundNode, gravel: GroundNode, meadow: GroundNode, broad: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const y = float(p.y).toVar()
    // A few small coves keep their sand and gravel: a field about 50 m across, nudged by the 11 m one.
    const coveField = mx_noise_float(vec3(float(p.x).mul(0.021), float(7.3), float(p.z).mul(0.021))).add(float(broad).mul(0.22))
    const cove = smoothstep(0.34, 0.5, coveField).toVar()
    // Turf: tussocky deep woodland emerald moss, darker and damper nearer the water.
    const tussock = smoothstep(-0.35, 0.45, float(mid).mul(0.55).add(float(fine).mul(0.65))).toVar()
    const turf = mix(color(0x214822), color(0x3b6e2e), tussock).mul(mix(float(0.62), float(1), smoothstep(0.15, 2.2, y)))
    // Rich dark damp woodland humus & wet peaty earth at the waterline (-0.4..+0.88 m).
    const edge = float(1).sub(smoothstep(0.08, 0.88, y.add(float(fine).mul(0.16)).add(float(mid).mul(0.12))))
    const soil = mix(color(0x1f1d1a), color(0x312c26), float(fine).mul(0.5).add(0.5))
    const bank = mix(turf, soil, edge.mul(float(1).sub(tussock.mul(0.38))))
    // Meet the meadow at the top of the band.
    const banked = mix(bank, meadow, smoothstep(1.3, 2.6, y))
    return mix(banked, vec3(gravel).mul(0.82), cove)
  })()
}
/**
 * The meadow and forest floor (#762, procedural fallback): fresh lush mountain-meadow green
 * (#265424 to #457a34) broken by cool dark woodland humus and pine-needle duff (#2c2620 to #443728).
 */
function sierraMeadowFloor(mottled: GroundNode, pale: GroundNode, dark: GroundNode, soilTone: GroundNode, warmLight: GroundNode): GroundNode {
  const turf = mix(color(0x265424), color(0x457a34), mottled)
  const duff = mix(color(0x2c2620), color(0x443728), float(warmLight).mul(0.55))
  return mix(turf, duff, float(pale).mul(1.8).clamp(0, 0.62))
    .mul(float(1).add(soilTone).sub(float(dark).mul(0.45)))
}

/**
 * Grassy slopes keep their turf (#762, the lake lane). The talus blend put grey scree on every
 * slope over about grade 0.3, so the hillside above the turfed bank read as a pale grey slope.
 * Below the rock and alpine bands, slopes up to about grade 0.55 stay meadow; steeper ground,
 * bare rock and the alpine band keep the scree and granite exactly as before.
 */
function sierraTurfedSlope(hillside: GroundNode, meadow: GroundNode, slope: GroundNode, rock: GroundNode, alpine: GroundNode): GroundNode {
  const grassy = float(1).sub(smoothstep(0.12, 0.2, slope))
    .mul(float(1).sub(float(rock).clamp(0, 1))).mul(float(1).sub(float(alpine).clamp(0, 1)))
  return mix(hillside, meadow, grassy)
}
/**
 * The floor under a grove (#762): deep cool woodland humus and rusty pine-needle litter in
 * canopy shadow, broken by dappled sunlit shafts through gaps in the crowns.
 */
function sierraForestFloor(ground: GroundNode, canopy: GroundNode, rock: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  const can = float(canopy).toVar()
  const shade = smoothstep(0.08, 0.72, can).mul(float(1).sub(float(rock).clamp(0, 1))).toVar()
  const dapple = smoothstep(0.14, 0.68, float(fine).mul(0.62).add(float(mid).mul(0.38)))
    .mul(float(1).sub(smoothstep(0.64, 0.94, can)))
  // Dry needle duff reflects roughly a tenth of the light on it, red-brown (the Alpine lead, 24
  // December 2026: the darker litter here before read as black under the redwoods).
  const litter = mix(color(0x3d2c1e), color(0x604630), smoothstep(-0.5, 0.6, float(fine).mul(0.7).add(float(mid).mul(0.3))))
  const needles = mix(litter, color(0x7d4c2e), smoothstep(0.45, 0.90, can).mul(0.52))
  const dappled = mix(needles, vec3(ground).mul(vec3(0.90, 0.93, 0.80)), dapple.mul(0.55))
  return mix(ground, dappled, shade.mul(0.88))
}
// ---- end of the lake lane's block ----

/** Dry meadow, granular moraine gravel and shadowed granite under windblown snow. */
export function sierraLandColour(
  p: GroundNode, normal: GroundNode, summit: GroundNode, stone: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, footprint: GroundNode, snowLine: GroundNode | null,
  granitic = false, shelfSnow?: GroundNode, sunward?: GroundNode, closeGrain?: GroundNode,
  face?: GroundNode, canopy?: GroundNode, zoneTop?: GroundNode, zoned?: GroundNode, inland?: GroundNode,
): GroundNode {
  const y = float(p.y)
  const up = vec3(normal)
  const slope = float(1).sub(up.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const mottled = smoothstep(-0.48, 0.51, float(broad).mul(0.65).add(float(mid).mul(0.35)))
  const chips = smoothstep(-0.39, 0.48, float(mid).mul(0.38).add(float(fine).mul(0.73))).toVar()
  const grit = float(0).toVar()
  if (!granitic) {
    const near = float(1).sub(smoothstep(0.035, 0.21, footprint)).toVar()
    If(near.greaterThan(0.001), () => { grit.assign(mx_noise_float(vec3(p).mul(5.7)).mul(near)) })
  }
  // The finer fragments go quiet with the raster. Keep the existing 1.4 m
  // and 11 m fields as independent, low-contrast mid-distance soil cues.
  const duff = granitic ? float(closeGrain ?? 0).toVar() : float(0)
  const pale = duff.sub(0.018).max(0).min(0.24)
  const dark = duff.negate().sub(0.015).max(0).min(0.24)
  const litterBed = float(fine).mul(float(1).sub(smoothstep(0.28, 0.67, float(footprint).mul(0.7))))
  const leanSoil = float(mid).mul(float(1).sub(smoothstep(0.24, 0.65, float(footprint).mul(0.09))))
    .clamp(-0.52, 0.52)
  const soilTone = leanSoil.mul(0.15).add(litterBed.mul(0.12)).clamp(-0.14, 0.14)
  const warmLight = float(sunward ?? 0)
  // #762 lake lane (meadow and forest floor, owned by the lake worker): the ground between the
  // grass is dark olive close to the blades' bodies, so gaps no longer read as bare soil; the pale
  // close-grain patches become brown duff and litter instead of beige.
  const meadow = granitic
    ? sierraMeadowFloor(mottled, pale, dark, soilTone, warmLight)
    : mix(color(0x273d1e), color(0x838347), mottled).mul(float(0.79).add(chips.mul(0.39)).add(grit.mul(0.57)))
  // #762: granite reflects about 0.25 to 0.35 of light. The earlier 0.55 bleached under a
  // morning sun on the walls that face it, and a beige cast read as sand up close.
  const granite = mix(color(granitic ? 0x5c5b58 : 0x464a50), color(granitic ? 0x9d9a93 : 0xcabfae), stone.x)
    .mul(mix(vec3(1), granitic ? vec3(0.26, 0.26, 0.27) : vec3(0.21, 0.26, 0.32), stone.y))
  // A sunlit face once took a strong cream cast here and read as a different rock from the
  // shaded peak beside it (#762). Keep only a slight warmth.
  // Sunlit faces lean slightly warm. Shade's colour comes from the sky light itself
  // (sky.fillSaturation, #762), so the rock no longer compensates for a blue fill.
  const litGranite = granitic && sunward
    ? granite.mul(mix(vec3(1), vec3(1.05, 1.02, 0.96), sunward))
    : granite
  const dryGranite = granitic && face ? litGranite.mul(vec4(face).xyz) : litGranite
  // High ground goes over to bare rock. On a zoned world (#762, Alpine revision 1) the band is
  // a share of the true top, not the layout's summit (which can miss the outer ridges by half),
  // and only ground steep enough to shed soil goes bare: gentle high ground stays turf, heath
  // and talus. A saved world without zones keeps its band.
  const on = float(zoned ?? 0)
  const top = mix(float(summit), float(zoneTop ?? summit), on)
  const alpine = smoothstep(top.mul(HIGH_ROCK.lo), top.mul(HIGH_ROCK.hi), y.add(float(broad).mul(HIGH_ROCK.wander)))
    .mul(mix(float(1), smoothstep(HIGH_ROCK.slopeLo, HIGH_ROCK.slopeHi, slope), on))
  const rock = max(float(stone.w), alpine.mul(SIERRA_ROCK.high)).toVar()
  const talus = smoothstep(0.055, 0.25, slope).mul(float(1).sub(smoothstep(0.30, 0.53, slope)))
    .mul(granitic ? max(float(0.46), hollow.mul(0.68)) : chips)
  const scree = mix(color(0x776f61), dryGranite, granitic ? float(0.48) : float(0.39).add(chips.mul(0.44)))
  const screeHill = mix(mix(meadow, dryGranite, rock), scree, talus.mul(0.58))
  // #762 lake lane: turf, not grey scree, on the grassy slopes above the lake bank.
  const hillside = granitic ? sierraTurfedSlope(screeHill, meadow, slope, rock, alpine) : screeHill
  // The glacial basin has a physical water surface at world y=0.
  const bank = float(1).sub(granitic ? smoothstep(SIERRA_ROCK.bankLo, SIERRA_ROCK.bankHi, y.add(float(mid).mul(SIERRA_ROCK.bankMid)))
    : smoothstep(SIERRA_ROCK.shoreLo, SIERRA_ROCK.shoreHi, y.add(float(mid).mul(SIERRA_ROCK.shoreMid))))
  const wet = float(1).sub(smoothstep(-0.32, 0.90, y.add(float(mid).mul(granitic ? 0.17 : 0.48))))
  // Pale exposed silt belongs to the narrow capillary band above the lake.
  // Recesses stay damp and the rest of the bank resolves as muted mineral soil.
  const strandY = y.add(leanSoil.mul(0.095))
  const silt = smoothstep(-0.04, 0.14, strandY).mul(float(1).sub(smoothstep(0.22, 0.62, strandY)))
    .mul(float(1).sub(hollow.mul(0.68).clamp(0, 0.68))).mul(litterBed.mul(0.13).add(0.27))
  const gravel = granitic
    ? mix(mix(color(0x747168), color(0x918775), silt), color(0x979489), pale.mul(0.69))
      .mul(float(1).add(soilTone.mul(0.76)).sub(dark.mul(0.54)))
      .mul(float(1).sub(wet.mul(hollow.mul(0.16).add(0.21)).clamp(0, 0.40)))
    : mix(color(0x534c40), color(0xa59b87), chips)
      .mul(mix(float(1), float(0.64), wet)).mul(grit.mul(0.85).add(1))
  // #762 lake lane: the bank is turf and damp soil to the water, gravel only in a few coves.
  const ground = mix(hillside, granitic ? sierraLakeBank(p, gravel, meadow, broad, mid, fine) : gravel, bank).toVar()
  if (granitic && canopy) ground.assign(sierraForestFloor(ground, canopy, rock, mid, fine))
  const waterHeight = inland ? mix(y, inland.y, inland.x) : y
  ground.assign(sierraLakeBed(p, ground, mid, fine, footprint, waterHeight, slope, broad, rock))
  if (snowLine === null) return ground.mul(float(1).sub(hollow.mul(0.22)))
  if (granitic && shelfSnow) {
    const snow = mix(color(0xbfc4c7), color(0xf6f3e9), mottled)
    return mix(ground, snow, shelfSnow).mul(float(1).sub(hollow.mul(0.22)))
  }
  // The same snow line as the landscape settings. Flurries rest on ledges
  // below the line, leaving windward ribs and sheer walls exposed.
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = y.sub(snowLine).div(summit).add(lee.mul(0.075)).add(hollow.mul(0.13))
    .add(float(broad).mul(0.15)).add(float(mid).mul(0.072)).add(float(fine).mul(0.012))
  const shelf = up.y.add(float(mid).mul(granitic ? 0.11 : 0.19)).add(lee.mul(0.09)).sub(stone.y.mul(0.14))
  const snowLand = smoothstep(-0.088, 0.028, drift).mul(smoothstep(0.32, 0.69, shelf))
  const powder = mix(color(0xb9cfdf), color(0xfffdf4), mottled)
  return mix(ground, powder, snowLand).mul(float(1).sub(hollow.mul(0.22)))
}
