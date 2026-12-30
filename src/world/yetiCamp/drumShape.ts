import { type BufferAttribute, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { Camp, cos, path, PI, sin, V } from './objects/surface'
import { DRUM, drumSpec, drumStyle, type DrumStyle } from './drumSite'
import type { Detail, Ground } from './fire/hearth'

const TAU = 2 * PI
const cedar = 0x763718, darkCedar = 0x4b2314, cut = 0xd28a4c, knot = 0x51261b, spruce = 0x1b626c
const skin = 0xf4dcb2, rawhide = 0xe8c793, cordDark = 0xb87b45, ochre = 0xa84621, gold = 0xcf8c47
const slate = 0x474c54, slateHi = 0x747b84, snowCol = 0xe3f3fc
const bronze = 0xa87a3b, driftwood = 0x6b4731
const tint = (hex: number, light = 1) => new Color(hex).multiplyScalar(light)
const polar = (a: number, r: number, y: number) => new V(r * cos(a), y, r * sin(a))
export const drumYaw = DRUM.yaw - PI
export const campX = (x: number, z: number) => DRUM.x + cos(drumYaw) * x + sin(drumYaw) * z
export const campZ = (x: number, z: number) => DRUM.z - sin(drumYaw) * x + cos(drumYaw) * z

/** Smooth organic snow-drift collar banking cleanly outside a grounded stone plinth (zero skirt z-fighting). */
function snowCollar(c: Camp, innerR: number, outerR: number, height: number) {
  const cols = c.steps(12, 20, 24, 32)
  c.frame.panel(cols, 3, (u, v) => {
    const a = u * TAU
    const wobble = 1 + .05 * sin(5 * a + .8) + .03 * cos(3 * a)
    const r = innerR + (outerR - innerR) * v * wobble
    const x = r * cos(a), z = r * sin(a)
    const snow = c.ground(x, z)
    const rise = height * (1 - v) * (1 - .45 * v)
    return new V(x, snow - .04 + rise, z)
  }, (_, v) => tint(snowCol, .74 + .26 * (1 - v)), true)
}

/** Grounded carved ring of glacial hearth stones with a crisp flat bevelled top seat (zero interpenetration with timber). */
function stonePlinth(c: Camp, outerR: number, topR: number, seatR: number, topY: number, lobes: number) {
  const cols = c.steps(14, 24, 28, 40)
  const tiers: readonly [r: number, h: number, shade: number][] = [
    [outerR, 0, .74],
    [outerR * .985, .42, .86],
    [topR * 1.02, .82, .96],
    [topR, 1.0, 1.02],
    [seatR, 1.0, .82],
  ]
  const last = tiers.length - 1
  c.frame.panel(cols, last, (u, v) => {
    const a = u * TAU
    const [rBase, hFrac] = tiers[Math.round(v * last)]
    const lobe = Math.abs(sin(lobes * a * .5))
    const bulge = hFrac < 1 ? (.97 + .04 * lobe) : 1
    const r = rBase * bulge
    const x = r * cos(a), z = r * sin(a)
    const footY = c.ground(x, z) - .18
    const rimY = topY * (hFrac < .99 ? (.96 + .04 * lobe) : 1)
    return new V(x, footY + (rimY - footY) * hFrac, z)
  }, (u, v) => {
    const a = u * TAU
    const [, hFrac, shade] = tiers[Math.round(v * last)]
    const crevice = Math.pow(Math.abs(sin(lobes * a * .5)), .35)
    const grain = .08 * sin(17 * a + 5 * v) + .05 * cos(9 * a - 3 * v)
    const baseCol = new Color(slate).lerp(new Color(slateHi), .22 + .38 * hFrac * crevice)
    return baseCol.multiplyScalar(shade * (.78 + .24 * crevice) * (1 + grain))
  }, true)
  // Solid grounded base floor spanning the stone plinth so sloping snow never opens a gap underneath.
  c.frame.panel(c.steps(10, 14, 16, 20), 2, (u, v) => {
    const a = u * TAU, r = outerR * .92 * (1 - .45 * v)
    const x = r * cos(a), z = r * sin(a)
    return new V(x, c.ground(x, z) - .17 + .04 * (1 - v), z)
  }, () => tint(slate, .6), true)
}

/** Stretched top rawhide membrane (UV island shifted +4 in Y for procedural hide shader). */
function topMembrane(c: Camp, radius: number, topY: number) {
  c.frame.panel(c.steps(14, 28, 28, 42), c.steps(1, 3, 3, 5),
    (u, v) => polar(u * TAU, radius * v, topY - .009 * v ** 6),
    (u, v) => tint(skin, 1 - .21 * v ** 5 + .075 * v * cos(16 * u * TAU)))
}

/** Option A (`vertical-drum`): Tall vertical hollowed-cedar standing tribal drum on a weathered stone plinth. */
function buildVerticalDrum(c: Camp, topY: number) {
  stonePlinth(c, .58, .535, .46, .20, 7)
  snowCollar(c, .565, .655, .075)

  // Continuous sculpted hollowed-cedar goblet/pillar profile seated squarely atop the flat stone ledge at y = 0.20.
  const profile: readonly [r: number, y: number, dye: number, flute: number][] = c.detail === 0
    ? [[.48, .20, darkCedar, 0], [.36, .56, darkCedar, 0], [.56, 1.06, cedar, 0], [.59, 1.21, cut, 0], [.55, topY - .01, skin, 0]]
    : [
        [.475, .195, knot, 0],
        [.505, .215, darkCedar, 0],
        [.495, .265, darkCedar, .012],
        [.445, .37, cedar, .022],
        [.38, .47, cedar, .018],
        [.355, .52, knot, 0],
        [.37, .555, spruce, 0],
        [.365, .59, gold, 0],
        [.355, .62, knot, 0],
        [.40, .72, cedar, .01],
        [.485, .86, cedar, 0],
        [.545, 1.00, cedar, 0],
        [.572, 1.11, cedar, 0],
        [.568, 1.145, knot, 0],
        [.598, 1.175, cut, 0],
        [.602, 1.215, cut, 0],
        [.562, topY - .004, skin, 0],
        [.548, topY - .055, knot, 0],
      ]
  const cols = c.steps(16, 28, 32, 48)
  const row = (v: number) => profile[Math.round(v * (profile.length - 1))]
  const stave = (u: number) => Math.round(u * cols) % Math.max(1, Math.round(cols / 16)) === 0
  c.frame.panel(cols, profile.length - 1, (u, v) => {
    const [r, y, dye, flute] = row(v)
    const a = -TAU * u
    const fluting = c.detail && flute ? -flute * (1 - cos(12 * a)) * .5 : 0
    const seam = dye === cedar && c.detail && stave(u) ? -.005 : 0
    return polar(a, r + fluting + seam, y)
  }, (u, v) => {
    const a = TAU * u
    const grain = sin(41 * a + 3 * v + .5 * sin(13 * a + 4 * v))
    const dye = row(v)[2]
    const seamDark = dye === cedar && c.detail && stave(u) ? .64 : 1
    return tint(dye, (.90 + .15 * grain + .12 * sin(5 * a)) * seamDark)
  }, true)

  if (!c.detail) return
  // Braided rawhide waist tension belt and upper hoop collar.
  const beltCols = c.steps(12, 24, 28, 36)
  c.rod(path(beltCols, t => polar(t * TAU, .372, .555)), .019, tint(rawhide, .92))
  c.rod(path(beltCols, t => polar(t * TAU, .604, 1.19)), .015, tint(cordDark, .95))

  // 16 authentic diagonal V/X rawhide tension lashings stretching along the goblet contour from waist to upper hoop.
  const bellyR = (t: number) => {
    // Follows the outer goblet curve cleanly without clipping inside the cedar.
    const r = .376 + .228 * Math.pow(t, .82) + .026 * sin(PI * t)
    return r
  }
  for (let i = 0; i < 16; i++) {
    for (const s of [-1, 1]) {
      const lace = (t: number) => polar(TAU * (i + t * s) / 16, bellyR(t) + (s > 0 ? .008 : -.002) * sin(t * PI), .555 + .635 * t)
      c.rod(path(c.detail === 2 ? 4 : 2, lace), .012, tint(s > 0 ? rawhide : cordDark))
      if (s > 0 && c.detail === 2) c.rod([lace(.44), lace(.56)], .016, tint(i % 2 ? spruce : ochre))
    }
  }
}

/** Option B (`powwow-drum`): Grounded low circular tribal powwow / frame drum on a carved timber-and-stone ring (zero cartoon legs). */
function buildPowwowDrum(c: Camp, topY: number) {
  const baseY = .32
  stonePlinth(c, .64, .615, .55, .19, 8)
  snowCollar(c, .625, .665, .07)

  // Low continuous carved cedar hearth-ring cradle seated cleanly atop the stone plinth at y = 0.19 (zero stool legs!).
  const ringCols = c.steps(16, 28, 32, 44)
  const ringBands: readonly [r: number, y: number, dye: number][] = [
    [.58, .185, knot], [.602, .205, darkCedar], [.605, .265, cedar], [.588, .305, knot], [.612, .35, cut],
  ]
  c.frame.panel(ringCols, ringBands.length - 1, (u, v) => {
    const [r, y] = ringBands[Math.round(v * (ringBands.length - 1))]
    const a = -TAU * u
    // Four subtle carved hearth-light flutes in the low solid skirt ring.
    const carve = c.detail ? -.012 * Math.max(0, cos(4 * a)) ** 2 * sin(PI * v) : 0
    return polar(a, r + carve, y)
  }, (u, v) => {
    const [, , dye] = ringBands[Math.round(v * (ringBands.length - 1))]
    return tint(dye, .88 + .14 * sin(31 * TAU * u + 2 * v))
  }, true)

  // Broad low cylindrical bentwood powwow drum shell (diameter 1.24 m, height 0.62 m).
  const bands: readonly [r: number, y: number, dye: number][] = c.detail === 0
    ? [[.59, baseY, knot], [.62, (baseY + topY) / 2, cedar], [.61, topY - .01, skin]]
    : [
        [.56, baseY, knot],
        [.628, baseY + .035, cut],
        [.630, baseY + .085, cut],
        [.602, baseY + .11, knot],
        [.612, baseY + .15, gold],
        [.605, baseY + .18, cedar],
        [.614, (baseY + topY) / 2, cedar],
        [.605, topY - .15, cedar],
        [.612, topY - .12, spruce],
        [.606, topY - .085, knot],
        [.628, topY - .055, cut],
        [.630, topY - .02, cut],
        [.60, topY - .004, skin],
        [.588, topY - .055, knot],
      ]
  const cols = c.steps(16, 28, 32, 44)
  const row = (v: number) => bands[Math.round(v * (bands.length - 1))]
  const stave = (u: number) => Math.round(u * cols) % Math.max(1, Math.round(cols / 16)) === 0
  c.frame.panel(cols, bands.length - 1, (u, v) => {
    const [r, y, dye] = row(v)
    return polar(-TAU * u, r - (dye === cedar && c.detail && stave(u) ? .006 : 0), y)
  }, (u, v) => {
    const a = TAU * u, grain = sin(37 * a + 2 * v + .5 * sin(11 * a + 3 * v))
    const dye = row(v)[2]
    return tint(dye, (.91 + .16 * grain + .14 * sin(5 * a)) * (dye === cedar && c.detail && stave(u) ? .56 : 1))
  }, true)

  if (!c.detail) return
  // 16 taut crisscrossing rawhide side lashings + subtle hanging ceremonial bone/teal-bead tassels on the hearth side.
  for (let i = 0; i < 16; i++) {
    for (const s of [-1, 1]) {
      const lace = (t: number) => polar(TAU * (i + t * s) / 16, .634 + (.011 + s * .011) * sin(t * PI), baseY + .055 + (topY - baseY - .095) * t)
      c.rod(path(2, lace), .013, tint(s > 0 ? rawhide : cordDark))
      if (s > 0) c.rod([lace(.42), lace(.58)], .018, tint(i % 2 ? spruce : ochre))
    }
  }
  // Four restrained ceremonial hanging charms around the firelit front arc (hearth-facing -Z and flanks).
  if (c.detail === 2) {
    for (const ang of [-PI * .78, -PI * .58, -PI * .42, -PI * .22]) {
      const top = polar(ang, .635, topY - .06)
      const mid = polar(ang, .648, topY - .22)
      const tip = polar(ang, .642, topY - .34)
      c.rod([top, tip], .009, tint(cordDark))
      c.rod([mid.clone().add(new V(0, .024, 0)), mid.clone().add(new V(0, -.024, 0))], .019, tint(spruce))
      c.rod([tip.clone().add(new V(0, .035, 0)), tip], .016, tint(skin, .95))
    }
  }
}

/** Sculpted hammered weathered-bronze gong disc (UV island shifted +9 in Y for metallic bronze shader). */
function buildGongDisc(c: Camp, centerY: number, radius: number) {
  const cols = c.steps(16, 28, 32, 48)
  // Front (+Z, player side) -> turned rolled rim -> back (-Z, hearth side), continuous closed hammered bronze shell.
  const zFront = (r: number) => {
    const u = r / radius
    const boss = u < .35 ? .068 * Math.pow(Math.cos((u / .35) * PI * .5), 1.25) : 0
    const soundStep = u > .66 && u < .78 ? .007 * sin(PI * (u - .66) / .12) : 0
    const dish = .044 * (1 - .20 * u * u)
    const rimDrop = u > .84 ? -.016 * Math.pow((u - .84) / .16, 2) : 0
    return dish + boss + soundStep + rimDrop
  }
  const ringProfile: readonly [r: number, z: number, shade: number][] = c.detail === 0
    ? [
        [0, .112, 1], [.175, .044, .94], [.49, .034, .86],
        [.50, -.034, .84], [.175, -.044, .94], [0, -.112, 1],
      ]
    : [
        [.002, zFront(0), 1],
        [.055, zFront(.055), 1],
        [.115, zFront(.115), .99],
        [.170, zFront(.170), .93],
        [.225, zFront(.225), .92],
        [.305, zFront(.305), .90],
        [.365, zFront(.365), .92],
        [.410, zFront(.410), .88],
        [.465, zFront(.465), .85],
        [.498, .034, .82],
        [.504, 0, .78],
        [.498, -.034, .82],
        [.465, -zFront(.465), .85],
        [.410, -zFront(.410), .88],
        [.365, -zFront(.365), .92],
        [.305, -zFront(.305), .90],
        [.225, -zFront(.225), .92],
        [.170, -zFront(.170), .93],
        [.115, -zFront(.115), .99],
        [.055, -zFront(.055), 1],
        [.002, -zFront(0), 1],
      ]
  const last = ringProfile.length - 1
  c.frame.panel(cols, last, (u, v) => {
    const a = u * TAU
    const [r, z] = ringProfile[Math.round(v * last)]
    const hammer = c.detail === 2 && r > .17 && r < .48 ? .0038 * sin(14 * a + r * 38) * cos(9 * a - r * 24) : 0
    return new V(r * cos(a), centerY + r * sin(a), z + (z >= 0 ? hammer : -hammer))
  }, (u, v) => {
    const a = u * TAU
    const [r, , shade] = ringProfile[Math.round(v * last)]
    // Neutral light vertex color so the TSL hammered-bronze finish() owns hue/patina without double-darkening.
    const sheen = shade * (.95 + .05 * sin(7 * a + r * 28))
    return tint(0xf6f1e6, sheen)
  }, true)
}

/** Option C (`ceremonial-gong`): Stout grounded curved driftwood & antler gate frame suspending a hammered weathered-bronze gong. */
function buildGongFrame(c: Camp, centerY: number) {
  const beamY = 1.72
  // Grounded stone-and-timber dais base + two stout sled-style base shoes (covers all drumFeet, zero cartoon legs!).
  for (const side of [-1, 1]) {
    const sx = side * .48
    // Heavy grounded sled runner shoe running front-to-back in Z.
    c.frame.panel(c.steps(6, 10, 10, 14), c.steps(3, 5, 6, 8), (u, v) => {
      const a = u * TAU
      const z = -.31 + .62 * v
      const w = .13 * (1 - .14 * Math.abs(2 * v - 1))
      const x = sx + w * cos(a)
      const g = c.ground(x, z)
      const h = .19 * (.86 + .14 * cos(PI * (2 * v - 1)))
      const y = sin(a) < 0 ? g - .18 : g + .015 + h * sin(a)
      return new V(x, y, z)
    }, (u, v) => tint(darkCedar, .82 + .18 * sin(u * TAU + v * 4)), true)
    // Weathered glacial anchor stones wedged beside each timber shoe.
    const stonePts = [[-.11, -.21], [-.06, .22]] as const
    for (const [ox, oz] of stonePts) {
      const px = sx + side * ox, pz = oz
      const g = c.ground(px, pz)
      c.frame.panel(c.steps(6, 8, 8, 12), 4, (u, v) => {
        const a = u * TAU, phi = (v - .5) * PI
        const r = (.12 + .016 * sin(3 * a)) * cos(phi)
        return new V(px + r * cos(a), g - .09 + .14 * (sin(phi) + 1) * .5, pz + .11 * cos(phi) * sin(a))
      }, (_, v) => new Color(slate).lerp(new Color(slateHi), .25 + .45 * v), true)
    }
    // Organic snow bank collar tucked cleanly around the outside of each shoe.
    c.frame.panel(c.steps(8, 10, 12, 16), 2, (u, v) => {
      const a = u * TAU
      const rx = (.135 + .045 * v) * cos(a), rz = (.31 + .04 * v) * sin(a)
      const x = sx + rx, z = rz
      return new V(x, c.ground(x, z) - .04 + .06 * (1 - v), z)
    }, (_, v) => tint(snowCol, .76 + .24 * (1 - v)), true)
  }

  // Grounded carved timber threshold sill tying both shoes across the center (plants center/feet cleanly on slopes).
  c.frame.panel(c.steps(6, 8, 8, 12), c.steps(4, 6, 8, 10), (u, v) => {
    const a = u * TAU
    const x = -.48 + .96 * v
    const z = .175 * cos(a)
    const g = c.ground(x, z)
    const y = sin(a) < 0 ? g - .18 : g + .01 + .12 * sin(a)
    return new V(x, y, z)
  }, (u, v) => tint(driftwood, .85 + .15 * sin(23 * v + u * TAU)), true)

  // Two stout gently curved driftwood uprights bowing organically outward then sweeping into the ceremonial top beam.
  for (const side of [-1, 1]) {
    const post = (t: number) => {
      const x = side * (.52 + .06 * sin(PI * t) + .04 * t)
      const y = c.ground(x, 0) - .04 + (beamY + .04 - (c.ground(x, 0) - .04)) * t
      const z = -.035 * sin(PI * t)
      return new V(x, y, z)
    }
    c.rod(path(c.steps(4, 6, 8, 10), post), .068, tint(cedar, .92))
    // Diagonal timber knee braces anchoring the uprights to the sill.
    const kneeA = post(.26), kneeB = new V(side * .33, c.ground(side * .33, 0) + .06, 0)
    c.rod([kneeA, kneeB], .045, tint(darkCedar))
    if (c.detail) {
      // Woven spruce-teal and rawhide lashing collars at the top joints.
      c.rod([post(.86), post(.95)], .082, tint(spruce))
      c.rod([post(.83), post(.86)], .078, tint(rawhide))
    }
  }

  // Sweeping arched ceremonial gate beam with upswept driftwood/antler horn finials (peaking low enough to clear the Drummer's face).
  const beam = (s: number) => {
    const ax = Math.abs(s)
    const x = .84 * s
    const crown = .055 * (1 - ax * ax)
    const hornSweep = .25 * Math.pow(Math.max(0, ax - .55) / .45, 1.7)
    return new V(x, beamY + crown + hornSweep, 0)
  }
  c.rod(path(c.steps(6, 10, 14, 20), t => beam(2 * t - 1)), .064, tint(driftwood, .96))
  // Secondary carved tie rail just beneath the top beam for an authentic Asian/tribal gong gate silhouette.
  if (c.detail) {
    c.rod(path(c.steps(4, 8, 10, 12), t => {
      const s = 2 * t - 1
      return new V(.58 * s, beamY - .12 + .02 * (1 - s * s), 0)
    }), .032, tint(darkCedar, .95))
    for (const end of [-1, 1]) {
      c.rod([beam(.72 * end), beam(.83 * end)], .072, tint(ochre))
      c.rod([beam(.83 * end), beam(.94 * end)], .054, tint(cut))
      if (c.detail === 2) c.rod([beam(.93 * end), beam(1.01 * end)], .034, tint(skin))
    }
  }

  // Braided rawhide suspension cords + forged bronze eyelets hanging the gong cleanly from the inner tie rail.
  for (const s of [-1, 1]) {
    const top = new V(s * .20, beamY + .035, 0)
    const eye = new V(s * .20, centerY + .475, 0)
    c.rod([top, eye], .015, tint(rawhide, .92))
    if (c.detail) {
      c.rod([new V(s * .20, beamY + .05, -.05), new V(s * .20, beamY + .05, .05)], .024, tint(bronze))
      c.rod([new V(s * .20, centerY + .48, -.035), new V(s * .20, centerY + .48, .035)], .022, tint(bronze))
    }
  }

  // Carved mallet rest cradle on the right (+X) upright so the beater rests cleanly when idle.
  if (c.detail) {
    c.rod([new V(.58, 1.00, 0), new V(.58, 1.00, .21)], .024, tint(cut))
    c.rod([new V(.58, 1.00, .21), new V(.58, 1.07, .23)], .02, tint(cut))
  }
}

function withGrain(c: Camp, activeEnd: number, frostEnd: number, isGong: boolean, gongCenterY: number) {
  const g = c.frame.geometry(), p = g.getAttribute('position')
  const uv = new Float32Array(p.count * 2)
  for (let i = 0; i < p.count; i++) {
    if (i >= activeEnd && i < frostEnd) {
      const corner = (i - activeEnd) % 4
      uv[i * 2] = corner % 2 ? 1 : -1
      uv[i * 2 + 1] = corner < 2 ? -5 : -3
    } else if (i < activeEnd && isGong) {
      // Hammered weathered bronze UV band (uv.y shifted +9).
      uv[i * 2] = p.getX(i)
      uv[i * 2 + 1] = (p.getY(i) - gongCenterY) + 9
    } else {
      uv[i * 2] = p.getX(i)
      uv[i * 2 + 1] = p.getZ(i) + (i < activeEnd ? 4 : 0)
    }
  }
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  return g
}

export function drumShape(ground: Ground, detail: Detail, mobile: boolean, style: DrumStyle = drumStyle()) {
  const spec = drumSpec(style)
  const isGong = style === 'ceremonial-gong'
  const y = ground(DRUM.x, DRUM.z)
  const c = new Camp((x, z) => ground(campX(x, z), campZ(x, z)) - y, detail, mobile, 0)

  // Put the vibrating surface first (vertices 0 .. activeEnd) so `shake()` updates only one contiguous range.
  if (isGong) buildGongDisc(c, spec.head, spec.headRadius)
  else topMembrane(c, spec.headRadius, spec.head)
  const activeEnd = c.frame.vertexCount

  // Three crossing frost-dust discs keep a soft round silhouette from any camera angle.
  const grains = c.steps(0, 25, 30, 44)
  for (let i = 0; i < grains; i++) {
    const dye = () => tint(0xe3faff, 1.45)
    c.frame.panel(1, 1, (u, v) => new V(2 * u - 1, 2 * v - 1, 0), dye)
    c.frame.panel(1, 1, (u, v) => new V(0, 2 * u - 1, 2 * v - 1), dye)
    c.frame.panel(1, 1, (u, v) => new V(2 * v - 1, 0, 2 * u - 1), dye)
  }
  const frostEnd = c.frame.vertexCount

  if (style === 'vertical-drum') buildVerticalDrum(c, spec.head)
  else if (style === 'powwow-drum') buildPowwowDrum(c, spec.head)
  else buildGongFrame(c, spec.head)

  const geometry = withGrain(c, activeEnd, frostEnd, isGong, spec.head)
  const p = geometry.getAttribute('position') as BufferAttribute
  const offsets = p.array.slice(activeEnd * 3, frostEnd * 3)
  geometry.rotateY(drumYaw).translate(DRUM.x, y, DRUM.z)

  const restX = Float32Array.from({ length: activeEnd }, (_, i) => p.getX(i))
  const restY = Float32Array.from({ length: activeEnd }, (_, i) => p.getY(i))
  const restZ = Float32Array.from({ length: activeEnd }, (_, i) => p.getZ(i))
  const weights = Float32Array.from({ length: activeEnd }, (_, i) =>
    Math.max(0, 1 - ((p.getX(i) - DRUM.x) ** 2 + (p.getZ(i) - DRUM.z) ** 2) / (spec.headRadius ** 2)))
  const pivotY = y + 1.74
  // Gong normal in camp space points along drum -Z (toward fire) = (-sin(drumYaw), 0, -cos(drumYaw)).
  const swingX = -sin(drumYaw), swingZ = -cos(drumYaw)

  let last = NaN
  function shake(age: number, force: number) {
    const t = age < .42 ? age : -1
    if (last === t) return
    last = t
    if (isGong) {
      // Swinging damped harmonic recoil around the top crossbeam suspension line, plus slight dip at impact.
      const theta = t < 0 ? 0 : .078 * force * Math.cos(24 * t) * Math.exp(-5.5 * t)
      const cs = Math.cos(theta), sn = Math.sin(theta)
      for (let i = 0; i < activeEnd; i++) {
        const dy = restY[i] - pivotY
        const dx = restX[i] - DRUM.x, dz = restZ[i] - DRUM.z
        const proj = dx * swingX + dz * swingZ
        const nextProj = proj * cs - dy * sn
        const nextDy = proj * sn + dy * cs
        const delta = nextProj - proj
        p.setXYZ(i, restX[i] + delta * swingX, pivotY + nextDy, restZ[i] + delta * swingZ)
      }
    } else {
      const dip = t < 0 ? 0 : -.019 * force * Math.cos(87 * t) * Math.exp(-15 * t)
      for (let i = 0; i < activeEnd; i++) p.setY(i, restY[i] + dip * weights[i])
    }
    for (let i = 0; i < grains; i++) {
      const a = i * 2.4, dt = Math.max(0, t - .005 * (i % 4))
      const life = Math.min(1, dt / (.24 + .04 * (i % 5)))
      const r = (isGong ? .38 : spec.headRadius * .86) + .085 * sin(i) + life * .23
      const h = y + spec.head + life * (1 - life) * (.51 + .42 * force + .39 * cos(5 * i))
      const size = (.016 + .008 * sin(13 * i)) * sin(PI * Math.sqrt(life))
      const x = DRUM.x + r * cos(a), z = DRUM.z + r * sin(a)
      for (let j = i * 12; j < (i + 1) * 12; j++) {
        const k = j * 3
        p.setXYZ(activeEnd + j, x + size * offsets[k], h + size * offsets[k + 1], z + size * offsets[k + 2])
      }
    }
    p.clearUpdateRanges()
    p.addUpdateRange(0, frostEnd * 3)
    p.needsUpdate = true
  }

  shake(Infinity, 0)
  return { geometry, shake }
}

export function strikerShape(mobile: boolean) {
  const c = new Camp(() => 0, 1, mobile, 0)
  const rod = (a: number, b: number, r: number, dye: number) =>
    c.rod([new V(a, 0, 0), new V(b, 0, 0)], r, tint(dye))
  rod(-.17, DRUM.shaft, .033, cut)
  // A herringbone hide wrap and the two last turns of dyed wool under
  // the felt. Both sit in the striker draw and follow the grip.
  c.frame.panel(mobile ? 6 : 8, mobile ? 6 : 10, (u, v) => {
    const a = u * TAU, r = .039 + .003 * cos(a * 2 + v * 10 * PI)
    return new V(-.144 + .286 * v, r * cos(a), r * sin(a))
  }, (u, v) => tint(knot, 1 + .43 * cos(u * TAU * 2 + v * 10 * PI)), true)
  rod(-.19, -.145, .047, spruce)
  rod(.41, .52, .048, spruce)
  for (const x of [.145, .41, .47]) rod(x, x + .024, .05, gold)
  c.frame.panel(mobile ? 9 : 12, mobile ? 5 : 7, (u, v) => {
    const a = TAU * u, b = PI * v
    const r = DRUM.felt * sin(b) * (1 + .043 * sin(a * 5 + b))
    return new Vector3(DRUM.shaft - DRUM.felt * cos(b), r * cos(a), r * sin(a))
  }, (u, v) => tint(v < .18 ? ochre : v < .26 ? gold : 0xf6e2bf, .82 + .18 * sin(TAU * 7 * u + 5 * v) + .14 * v))
  return withGrain(c, 0, 0, false, 0)
}
