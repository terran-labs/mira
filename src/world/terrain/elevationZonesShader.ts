/**
 * The ground shader's part of the elevation zones (#762, elevationZones.ts): zone weights for any consumer (the
 * granite shading can read them instead of repeating the bands), where snow and glacial ice lie, and their colour.
 * Live client settings tune only how the ground looks; tree placement reads the fixed bands in elevationZones.ts.
 */
import { Fn, If, Loop, float, floor, max, min, mix, mx_noise_float, select, sin, smoothstep, step, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import type { GroundNode } from './material'
import { ZONE_ASPECT, ZONE_BANDS, ZONE_SHELTER, ZONE_WIND } from './elevationZones'
import { graniteLedge } from './graniteRock'

const G = { group: 'Terrain' as const, scope: 'client' as const }
/** Snow line on gentle ground, as a share of the summit (ground look only). */
export const zoneSnowLine = defineParam({
  ...G, id: 'zones.snowLine', label: 'Mountain snow line (share of summit)', default: ZONE_BANDS.snow, min: 0.2, max: 1, step: 0.01,
})
/** How soft the snow line is, as a share of the summit. */
export const zoneSnowSoftness = defineParam({
  ...G, id: 'zones.snowSoftness', label: 'Mountain snow line softness', default: 0.07, min: 0.005, max: 0.2, step: 0.005,
})
/** How much lower snow lies on shaded north faces, as a share of the summit. */
export const zoneSnowAspect = defineParam({
  ...G, id: 'zones.snowAspect', label: 'Snow lower on north faces', default: ZONE_ASPECT, min: 0, max: 0.2, step: 0.005,
})
/** Glacial ice line, as a share of the summit. */
export const zoneIceLine = defineParam({
  ...G, id: 'zones.iceLine', label: 'Glacial ice line (share of summit)', default: ZONE_BANDS.ice, min: 0.3, max: 1.2, step: 0.01,
})
/** Snow on the ledges of steep faces: 0 none, 1 every break in the rock above the snow line holds a band. */
export const zoneLedgeSnow = defineParam({
  ...G, id: 'zones.ledgeSnow', label: 'Snow on steep-face ledges', default: 0.75, min: 0, max: 1, step: 0.05,
})
/** Steepest slope (1 - normal.y) that still holds snow fully; above it snow thins to nothing. */
export const zoneSnowHold = defineParam({
  ...G, id: 'zones.snowHold', label: 'Steepest slope that holds snow (1 - up)', default: 0.45, min: 0.05, max: 0.7, step: 0.01,
})
/**
 * Zoned mountain snow on or off (a field switch, read live): 1 the zoned snow and ice, 0 the earlier shelf snow and
 * no zoned snow computed at all. Same default on every channel.
 */
export const zoneSnowOn = defineParam({
  ...G, id: 'zones.snow', label: 'Zoned mountain snow (0: earlier shelf snow)', default: 1, min: 0, max: 1, step: 1,
})
/** Talus and scree strength: 0 off (its branch skipped entirely), 1 full. */
export const zoneTalusAmount = defineParam({
  ...G, id: 'zones.talus', label: 'Talus and scree below the walls', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * Broken rock, scree and gravel on what a granite fissure laid bare (#820, alpineGeo/fissureDressing.ts):
 * 0 leaves a cleft's floor and a gully's bed as the meadow round them, 1 the full dressing.
 */
export const zoneFissureBed = defineParam({
  ...G, id: 'zones.fissureBed', label: 'Broken rock on cleft floors and gully beds', default: 1, min: 0, max: 1, step: 0.05,
})
/** Wind scour on exposed ridges and windward faces: 0 none, 1 bare granite on every crest. */
export const zoneWindScour = defineParam({
  ...G, id: 'zones.windScour', label: 'Wind scour on ridges', default: 0.75, min: 0, max: 1, step: 0.05,
})

/**
 * Zone weights for the ground shader, from world position, normal, the summit height, signed cavity (above 0 in a
 * crevice, below 0 on a crest) and the shared broad and mid noise fields (about -1..1).
 * Returns vec4(montane, subalpine, alpine, snowBand): each the share of that band or higher, 0..1, so a consumer
 * can mix in order (valley colour, then montane, subalpine, alpine rock and talus, snow).
 */
export function zoneWeights(p: GroundNode, normal: GroundNode, summit: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode): GroundNode {
  return Fn(() => {
    const up = vec3(normal)
    const north = max(float(0), up.z.negate()).toVar()
    const e = float(p.y).div(max(float(summit), float(1)))
      .add(north.mul(ZONE_ASPECT * 0.6)).sub(max(float(cavity), float(0)).mul(ZONE_SHELTER))
      .add(float(broad).mul(0.035)).add(float(mid).mul(0.012)).toVar()
    const soft = 0.04
    return vec4(
      smoothstep(ZONE_BANDS.montane - soft, ZONE_BANDS.montane + soft, e),
      smoothstep(ZONE_BANDS.subalpine - soft, ZONE_BANDS.subalpine + soft, e),
      smoothstep(ZONE_BANDS.treeLimit - soft, ZONE_BANDS.treeLimit + soft, e),
      smoothstep(ZONE_BANDS.snow - soft, ZONE_BANDS.snow + soft, e),
    )
  })().toVar()
}

/**
 * Where snow and ice truly lie, and how. Inputs: world position, normal, the summit height, signed cavity, the
 * shared broad, mid and fine noise fields, and uniforms for the live settings (line, softness, aspect, ice line,
 * hold and scour, each a node).
 * Returns vec4(snow cover 0..1, glacial ice 0..1 within the snow, wind scour 0..1, drift depth 0..1 for tint).
 *
 * - The line rises and falls with the terrain: lower on shaded north faces and in hollows, higher on exposed
 *   windward ground, broken by broad and mid noise.
 * - Snow holds on ledges and gentle slopes and thins to nothing on steep faces.
 * - Wind scours crests (cavity below 0) and windward faces down to granite; drifts build in the lee and in hollows.
 * - Edges are soft and broken by fine noise, never a contour line.
 * - Glacial ice takes high, nearly flat bowls inside the snow.
 */
export function zoneSnow(p: GroundNode, normal: GroundNode, summit: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode,
  line: GroundNode, softness: GroundNode, aspect: GroundNode, iceLine: GroundNode, hold: GroundNode, scourAmount: GroundNode,
  ledges: GroundNode = float(0.75), phase: GroundNode = vec3(0), footprint: GroundNode = float(0),
): GroundNode {
  return Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const up = vec3(normal)
    const s = max(float(summit), float(1)).toVar()
    const e = float(p.y).div(s).toVar()
    const soft = max(float(softness), float(0.005)).toVar()
    // Below any possible snow: nothing to do (the common case on low ground).
    const lowest = float(line).sub(float(aspect)).sub(0.08).sub(soft.mul(2))
    If(e.greaterThan(lowest), () => {
      const slope = float(1).sub(up.y).toVar()
      const north = max(float(0), up.z.negate()).toVar()
      const cav = float(cavity).toVar()
      const hollow = max(cav, float(0))
      const crest = max(cav.negate(), float(0))
      // Windward: the face the prevailing wind blows onto. Lee: the face it blows away from.
      const windward = max(float(0), up.x.mul(-ZONE_WIND[0]).add(up.z.mul(-ZONE_WIND[1]))).toVar()
      const lee = max(float(0), up.x.mul(ZONE_WIND[0]).add(up.z.mul(ZONE_WIND[1])))
      const scour = min(float(1), crest.mul(1.6).add(windward.mul(smoothstep(0.06, 0.3, slope)).mul(0.7)))
        .mul(float(scourAmount)).mul(smoothstep(0.35, 0.75, float(broad).mul(0.5).add(float(mid).mul(0.3)).add(0.55))).toVar()
      // The line, shifted by aspect, shelter, lee drifting, and noise.
      const shifted = e.add(north.mul(aspect)).add(hollow.mul(0.06)).add(lee.mul(0.025))
        .add(float(broad).mul(0.045)).add(float(mid).mul(0.018)).sub(windward.mul(0.02)).toVar()
      const band = smoothstep(float(line).sub(soft), float(line).add(soft), shifted).toVar()
      // Holding: full on gentle ground and ledges, thinning on steeper faces, none on cliffs. Hollows hold steeper.
      const holdLimit = float(hold).add(hollow.mul(0.12)).toVar()
      const held = float(1).sub(smoothstep(holdLimit.mul(0.7), holdLimit.add(0.12), slope)).toVar()
      // Soft drift edges broken by fine noise; full cover deep inside the band.
      const raw = band.mul(held).sub(scour.mul(0.85)).toVar()
      // Wind-shaped margins: drift lines stretched across the prevailing wind scallop the edge every ten to thirty
      // metres (detail that holds at 500 m), and the edge itself is crisp, not a soft blob.
      const windAlong = float(p.x).mul(ZONE_WIND[0]).add(float(p.z).mul(ZONE_WIND[1]))
      const windAcross = float(p.z).mul(ZONE_WIND[0]).sub(float(p.x).mul(ZONE_WIND[1]))
      const scallop = mx_noise_float(vec2(windAlong.mul(0.055), windAcross.mul(0.014)).add(vec2(float(broad).mul(0.8), 7.3))).toVar()
      const edge = raw.add(scallop.mul(0.16)).add(float(fine).mul(0.05)).add(float(mid).mul(0.05))
      const gentleCover = smoothstep(0.34, 0.44, edge).toVar()
      // Ledges on steep faces: short, broken shelves of snow on the lips of the granite's ledge bands (graniteLedge),
      // wider where the lip is wider, on faces too steep for full cover but short of sheer. Inside the snow band only,
      // thinned by scour. The sheet joints carry no snow: their contours close into loops on rounded faces and read
      // as chalk scribbles. A shelf under about five pixels tall fades out: thinner, the wandering lip reads as a scrawl.
      const face = smoothstep(holdLimit.mul(0.7), holdLimit.add(0.08), slope).mul(float(1).sub(smoothstep(0.74, 0.9, slope))).toVar()
      const ledge = float(0).toVar()
      If(face.mul(band).mul(float(ledges)).greaterThan(0.01), () => {
        // graniteLedge: t runs from 0 at a band's foot to 1 at its lip, the lip a share of the band.
        const bands = vec4(graniteLedge(p, up, phase, broad))
        const shelf = smoothstep(float(1).sub(bands.y.mul(1.4)), float(1).sub(bands.y.mul(0.75)), bands.x)
          .mul(float(1).sub(smoothstep(float(1).sub(bands.y.mul(0.12)), 1, bands.x)))
        // The shelf's width on screen: its height in metres (about 0.6 of the lip) over the pixel's world footprint,
        // which the caller measures in uniform control flow. No footprint given: treat every shelf as legible.
        const pixels = bands.y.mul(bands.w).mul(0.6).div(max(float(footprint), float(1e-4)))
        const legible = smoothstep(3.5, 7, pixels)
        // Broken into lengths of a few tens of metres along each lip, a different pattern on each band.
        const run = mx_noise_float(vec2(float(p.x).add(p.z).mul(0.035), bands.z.mul(1.73)))
        ledge.assign(shelf.mul(legible).mul(smoothstep(0.05, 0.35, run)).mul(face).mul(band).mul(float(ledges))
          .mul(float(1).sub(scour.mul(0.7))).mul(smoothstep(-0.35, 0.25, float(mid))))
      })
      // Runnels and cling (#807): where gentle snow meets a steeper face, its edge followed the face's crease and read as a
      // paper cut-out. Snow also lies in streaks down moderately steep ground below a snowy top (spindrift and
      // sloughs in shallow gullies), so the white spills across the crease. One noise tap stretched twenty times along
      // height, only on faces the cover cannot hold, inside the band, thinned by scour. Like the ledges it is not
      // driveable cover, so snowCover.ts (the gentle cover's CPU mirror) is unchanged.
      const runnel = float(0).toVar()
      const steepish = smoothstep(holdLimit.mul(0.7), holdLimit.add(0.06), slope).mul(float(1).sub(smoothstep(0.6, 0.82, slope))).toVar()
      If(steepish.mul(band).greaterThan(0.01), () => {
        const n = mx_noise_float(vec3(float(p.x).mul(0.3), float(p.y).mul(0.014), float(p.z).mul(0.3)).add(vec3(1.7, 0.3, 4.1)))
        const streak = smoothstep(0.15, 0.5, n.add(float(fine).mul(0.2)).add(float(mid).mul(0.1)))
        runnel.assign(smoothstep(0.35, 0.55, streak.mul(steepish).mul(band).mul(float(1).sub(scour.mul(0.7)))))
        // Dusting (#807 pass 2b): on coarse ground a facet just past the hold limit stayed bare, so the snow's edge
        // was the facet's straight crease. Snow does cling there, as powder caught in the rock's grain, not as shapes:
        // a partial cover, densest just past the hold limit and gone well before sheer rock, broken by grain at three
        // scales (2.5 m crags, the shared 1.4 m fine field, 0.6 m micro-crevices). The ~11 m field only thins or
        // thickens it, so no smooth-edged blob is ever cut out of a wall. The micro scale fades with the pixel's
        // footprint before it can shimmer.
        const macro = mx_noise_float(vec3(p).mul(0.09).add(vec3(5.3, 1.1, 2.9)))
        const crag = mx_noise_float(vec3(p).mul(0.4).add(vec3(0.7, 3.7, 8.1)))
        const microSeen = float(1).sub(smoothstep(0.12, 0.35, float(footprint))).toVar()
        const micro = float(0).toVar()
        If(microSeen.greaterThan(0.001), () => {
          micro.assign(mx_noise_float(vec3(p).mul(1.7).add(vec3(2.3, 6.1, 0.4))).mul(microSeen))
        })
        const grain = crag.mul(0.35).add(float(fine).mul(0.3)).add(micro.mul(0.35))
        // Tight to the transition: full just past the hold limit, none 0.22 steeper.
        const near = float(1).sub(smoothstep(holdLimit, holdLimit.add(0.22), slope))
        const density = near.mul(band).mul(float(1).sub(scour.mul(0.75))).mul(smoothstep(-0.6, 0.6, macro).mul(0.5).add(0.5))
        // A soft, wide ramp on the grain: powder in the crevices, rock showing through between.
        const dust = smoothstep(float(0.35).sub(density.mul(0.55)), float(0.75).sub(density.mul(0.45)), grain.mul(0.5).add(0.5))
        runnel.assign(max(runnel, dust.mul(density).mul(0.85)))
      })
      const cover = max(max(gentleCover, ledge), runnel).toVar()
      // Ice: high, shaded, concave ground under the snow's top: cirque floors and bowls (north faces and hollows
      // reach it lower through `shifted`), nearly level, cupped by a positive cavity.
      const ice = smoothstep(float(iceLine).sub(0.04), float(iceLine).add(0.05), shifted)
        .mul(float(1).sub(smoothstep(0.05, 0.2, slope))).mul(smoothstep(0.02, 0.25, hollow.add(float(broad).mul(0.08))))
        .mul(float(0.6).add(north.mul(0.4))).mul(cover).toVar()
      out.assign(vec4(cover as GroundNode, ice as GroundNode, scour.mul(band) as GroundNode, smoothstep(0.3, 1, raw) as GroundNode))
    })
    return out
  })().toVar()
}

/** Snow and ice colour: bright in sun, blue in its own shade, deeper blue where drifts are deep; ice glassy blue. */
export function zoneSnowColour(snow: GroundNode, normal: GroundNode, sunDir: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const s = vec4(snow)
    const lit = smoothstep(-0.15, 0.55, vec3(normal).dot(vec3(sunDir))).toVar()
    const sunSnow = mix(vec3(0.93, 0.94, 0.95), vec3(0.98, 0.98, 0.97), smoothstep(-0.4, 0.6, float(fine)))
    const shadeSnow = vec3(0.70, 0.79, 0.91)
    // Sun cups: shallow hollows in sunlit snow, a faint dimple pattern up close.
    const cups = smoothstep(0.2, 0.75, float(fine)).mul(lit).mul(0.07)
    const snowCol = mix(shadeSnow, sunSnow, lit).mul(float(1).sub(s.w.mul(0.05))).mul(float(1).sub(cups)).toVar()
    const ice = mix(vec3(0.50, 0.68, 0.80), vec3(0.66, 0.80, 0.88), smoothstep(-0.5, 0.5, float(mid)))
    return mix(snowCol, ice, s.y)
  })()
}

/** How strongly the band colours lie over gentle ground (0 leaves the land colour as it is). */
export const zoneTint = defineParam({
  ...G, id: 'zones.tint', label: 'Mountain band colours on gentle ground', default: 0.8, min: 0, max: 1, step: 0.05,
})

/**
 * The colour of gentle ground by band, from zoneWeights: shaded forest floor in the valley and montane forest,
 * dry parkland grass and heather in the subalpine, grey-brown talus and lichen above the tree limit. Broken by the
 * mid and fine noise so a band is a mosaic, never a flat stripe. Rock faces and snow are other layers.
 */
export function zoneGroundColour(weights: GroundNode, normal: GroundNode, cavity: GroundNode, scour: GroundNode,
  mid: GroundNode, fine: GroundNode): GroundNode {
  return Fn(() => {
    const w = vec4(weights)
    const up = vec3(normal)
    const m = smoothstep(-0.5, 0.5, float(mid)).toVar()
    const f = smoothstep(-0.6, 0.6, float(fine)).toVar()
    const valley = mix(vec3(0.055, 0.115, 0.048), vec3(0.11, 0.17, 0.068), m)
    const montane = mix(vec3(0.065, 0.125, 0.052), vec3(0.135, 0.185, 0.078), m)
    // Alpine tundra (#762, palette agreed with the lake lane's tundra cover): sedge turf in olive and straw with rust
    // and russet heath, in drifts of tens of metres (the mid field) set by aspect and moisture. Hollows and shaded
    // north faces hold water and stay olive; sunny, exposed and wind-scoured ground dries to straw. Linear colours.
    // Lifted about 1.5x and moved from brown toward olive (green about equal to red) on 19 December: the gaps between
    // the lake lane's turf patches rendered as dark brown soil (#312b17); the target as rendered is a straw-olive
    // mosaic around #4e4a26, dry sedge #57522b to green sedge #444a26.
    const olive = vec3(0.1, 0.13, 0.055), straw = vec3(0.23, 0.22, 0.105)
    const rust = vec3(0.15, 0.1, 0.05), russet = vec3(0.13, 0.085, 0.05)
    const sunny = max(float(0), up.z), shaded = max(float(0), up.z.negate())
    const wet = smoothstep(0.0, 0.25, float(cavity)).mul(0.6).add(shaded.mul(0.35))
    const dry = sunny.mul(0.45).add(smoothstep(0.0, -0.25, float(cavity)).mul(0.35)).add(float(scour).mul(0.5))
    const drift = m.mul(0.6).add(dry).sub(wet).toVar()
    const turf = mix(olive, straw, smoothstep(0.15, 0.85, drift)).toVar()
    // Heath patches: rust where sunny, russet where shaded, broken by the fine field.
    const heath = mix(russet, rust, smoothstep(0.0, 0.6, sunny.add(f.mul(0.3))))
    turf.assign(mix(turf, heath, smoothstep(0.55, 0.85, m.mul(0.45).add(f.mul(0.35)).add(sunny.mul(0.2))).mul(0.45)))
    // Subalpine: the same turf, a shade wetter.
    const subalpine = mix(turf, olive, float(0.15))
    // Above the tree limit: thinner turf drying toward straw and rust, lichen-crusted fell-field with gravel only on
    // scoured ground, in patches, and toward the top of the band where snow begins (w.w).
    // Lichen-crusted stone: dark grey-green with paler crust, never the pale grey that reads as sand in low sun.
    const lichen = mix(mix(vec3(0.11, 0.12, 0.09), vec3(0.16, 0.17, 0.12), f), vec3(0.08, 0.075, 0.065), smoothstep(0.6, 0.9, m).mul(0.4))
    const fellShare = max(float(scour), w.w.mul(0.7)).mul(0.65).add(smoothstep(0.72, 0.92, f.mul(0.5).add(float(1).sub(m).mul(0.5))).mul(0.35)).min(0.85)
    const alpine = mix(mix(turf, straw, float(0.15)), lichen, fellShare)
    const col = mix(valley, montane, w.x).toVar()
    col.assign(mix(col, subalpine, w.y))
    col.assign(mix(col, alpine, w.z))
    return col
  })()
}

/** A cell's two random numbers, 0..1. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cellHash = (g: any) => sin(vec2(g.dot(vec2(127.1, 311.7)), g.dot(vec2(269.5, 183.3)))).mul(43758.5453).fract()

/**
 * Broken stones (#762): jittered cells `size` metres across at `at`. Returns vec3(distance to the cell's own point,
 * distance to the border with the next cell, both in metres, and the cell's random number). Nine cells, no texture.
 */
const stoneCells = Fn(([at, size]: [GroundNode, GroundNode]) => {
  const cellAt = vec2(at).div(size).toVar()
  const cell = floor(cellAt).toVar()
  const fr = cellAt.sub(cell).toVar()
  const f1 = float(9).toVar(), f2 = float(9).toVar(), id = float(0).toVar()
  // Each loop needs its own WGSL variable name: destructuring ({ i: j }) only renames the JS binding, and two loops both
  // named `i` shadow each other, so only the three diagonal neighbours were ever visited.
  const namedLoop = Loop as unknown as (range: object, body: (v: Record<string, GroundNode>) => void) => void
  const span = (name: string) => ({ start: -1, end: 2, type: 'int', condition: '<', name })
  namedLoop(span('sj'), ({ sj }) => {
    namedLoop(span('si'), ({ si }) => {
      const off = vec2(float(si), float(sj))
      const h = cellHash(cell.add(off)).toVar()
      const r = off.add(h.mul(0.76).add(0.12)).sub(fr).toVar()
      const d2 = r.dot(r).toVar()
      f2.assign(min(f2, max(f1, d2)))
      id.assign(select(d2.lessThan(f1), h.x, id))
      f1.assign(min(f1, d2))
    })
  })
  const near: GroundNode = f1.sqrt().toVar()
  return vec3(near.mul(size) as GroundNode, f2.sqrt().sub(near).mul(size) as GroundNode, id)
}, { at: 'vec2', size: 'float', return: 'vec3' })

/**
 * Talus and scree (#762): broken granite below the walls and on the bare ground of the alpine band, readable at
 * three distances without a texture:
 * - far: paler fans streaked down the fall line (about 8 m apart), strongest in hollows at the foot of walls;
 * - middle: blocks of differing tone, two to five metres across;
 * - near: stones about 60 cm across with dark gaps between them, faded out with distance before they shimmer.
 * Slope, band weights and position only, so it follows any landform. `p` is the world position, `eye` the camera's.
 * Returns vec4(colour, amount).
 */
export function zoneTalus(p: GroundNode, eye: GroundNode, weights: GroundNode, normal: GroundNode, cavity: GroundNode,
  mid: GroundNode, fine: GroundNode, cells = true, scour: GroundNode = float(0), footprint: GroundNode = float(0),
  bed: GroundNode = float(0)): GroundNode {
  return Fn(() => {
    const w = vec4(weights)
    const up = vec3(normal)
    const slope = float(1).sub(up.y)
    // Mid-steep ground, about 25 to 50 degrees, below the walls; and the bare gentle fell-field of the alpine band.
    const scree = smoothstep(0.1, 0.2, slope).mul(float(1).sub(smoothstep(0.36, 0.5, slope)))
    // Full strength on mid-steep ground, a little more in hollows at a wall's foot.
    const foot = float(1).add(smoothstep(0.0, 0.3, max(float(cavity), float(0))).mul(0.2))
    // Stony fell-field on gentle ground only where wind scours it bare, and toward the top of the band (w.w, snow).
    const fell = w.z.mul(float(1).sub(smoothstep(0.1, 0.2, slope))).mul(max(float(scour), w.w)).mul(0.95)
    // A fissure's bed (#820) is broken rock whatever its slope or band: `bed` is fissureBedAmount.
    const amount = max(max(scree.mul(foot).mul(max(w.y.mul(0.9), w.z)), fell), float(bed)).min(1).toVar()
    const col = vec3(0.3, 0.29, 0.27).toVar()
    If(amount.greaterThan(0.002), () => {
      const xz = vec2(float(vec3(p).x), float(vec3(p).z)).toVar()
      const steep = smoothstep(0.08, 0.2, slope).toVar()
      // Each pattern fades out before it is small enough on screen to alias (the pixel's world footprint, measured by
      // the caller in uniform control flow).
      const px = max(float(footprint), float(1e-4)).toVar()
      const seen = (size: number) => float(1).sub(smoothstep(size * 0.15, size * 0.35, px))
      // Streaks down the fall line, drawn on the face's own plane as the granite does: across the slope by a world
      // axis (z on faces turned toward x, x on faces turned toward z, blended near the diagonal), down it by height.
      // Never project world position onto the per-pixel normal: at a kilometre from the origin its small wobbles
      // swing the coordinate by metres and the streaks break into horizontal bands.
      const nx = float(up.x).mul(up.x), nz = float(up.z).mul(up.z)
      const facingX = smoothstep(0.36, 0.64, nx.div(max(nx.add(nz), 0.0001))).toVar()
      const height = float(vec3(p).y)
      // Rock-fall streaks: pale bands of fresh debris running straight down the face, each its own tone along its
      // length, parted by thin dark runnels; a gentle warp keeps them from reading as ruled lines. `width` metres apart.
      const stripes = (across: GroundNode, width: number, salt: number) => {
        const warp = mx_noise_float(vec2(float(across).mul(0.6 / width), height.mul(0.15 / width)).add(vec2(salt, 2.3))).mul(0.9)
        const u = float(across).div(width).add(warp).toVar()
        const lane = u.floor()
        const side = u.fract().sub(0.5).abs().mul(2)
        // Each lane's own tone, changing slowly down its length so streaks start and stop.
        const tone = mx_noise_float(vec2(lane.mul(1.37).add(salt), height.mul(0.6 / width)))
        const runnel = smoothstep(0.7, 0.95, side)
        return vec2(tone, runnel)
      }
      const onFace = (width: number, salt: number) => {
        const a = vec2(stripes(xz.x, width, salt)), b = vec2(stripes(xz.y, width, salt + 5.1))
        return mix(a, b, facingX)
      }
      // Broad fans about 30 m apart that hold at a distance; finer streaks about 6 m apart close up. On gentle
      // fell-field the streaks fade: only live scree is combed by falling rock.
      const fans = vec2(onFace(30, 7.7)).mul(seen(30)).toVar()
      const runs = vec2(0, 0).toVar()
      const runsSeen = seen(6).toVar()
      // The finer streak scale only on rich tiers: lean phones keep the broad fans (both projections, no seams).
      if (cells) If(runsSeen.greaterThan(0.001), () => { runs.assign(vec2(onFace(6, 3.1)).mul(runsSeen)) })
      const streak = fans.x.mul(0.5).add(runs.x.mul(0.5)).mul(steep)
      const runnels = max(fans.y.mul(0.6), runs.y).mul(steep).toVar()
      const blocks = mx_noise_float(xz.mul(0.32).add(vec2(float(mid).mul(0.6), 1.7))).mul(seen(3)).toVar()
      // Stones while a metre covers several pixels (to about 100 m on a desktop at fov 50), whatever the distance.
      // Blocks while two metres cover several pixels (about 150 m on a desktop at fov 50), whatever the distance.
      const near = seen(2).mul(float(1).sub(smoothstep(160, 220, vec3(p).sub(vec3(eye)).length()))).toVar()
      const gaps = float(1).toVar()
      If(near.greaterThan(0.001), () => {
        if (cells) {
          // Packed angular blocks: each cell one block, its face a flat facet of its own brightness (as a tilted face
          // catches more or less sun), crevices of varying width, and a few darker cells of gravel fill. Never a
          // radial gradient inside a block: that reads as a dimple, not a stone.
          const c = vec3(stoneCells(xz, float(2.1)))
          // Crevices broken along their length (a noise gate) and only half as dark, so the cell net never draws as
          // continuous paving lines; the blocks read by their own facet brightness. Relief per block would need the
          // normal; colour alone is kept subtle.
          const breakup = smoothstep(-0.2, 0.35, mx_noise_float(xz.mul(0.9).add(vec2(11.3, 2.9))))
          const crevice = mix(float(1), smoothstep(c.z.mul(0.1).add(0.05), c.z.mul(0.15).add(0.22), c.y), breakup)
          const facet = mix(float(0.62), c.z.mul(0.5).add(0.72), step(0.2, c.z))
          gaps.assign(mix(float(1), crevice.mul(0.45).add(0.55).mul(facet), near))
        } else {
          // Lean tiers: one noise tap, softer.
          const stones = mx_noise_float(xz.mul(1.05).add(vec2(5.3, float(fine).mul(0.25))))
          gaps.assign(mix(float(1), smoothstep(-0.18, -0.06, stones).mul(0.35).add(0.65), near))
        }
      })
      const tone = smoothstep(-0.45, 0.45, streak.mul(0.6).add(blocks.mul(0.4)))
      // Darker on the fell-field (gentle ground) than on fresh scree below the walls, so it never reads as sand.
      const fresh = mix(float(0.55), float(1), steep)
      col.assign(mix(vec3(0.14, 0.14, 0.12), vec3(0.58, 0.56, 0.52).mul(fresh), tone).mul(mix(float(0.22), float(1), gaps)))
      // Runnels: the dark grooves between streaks, where finer debris and water run.
      col.assign(col.mul(float(1).sub(runnels.mul(0.45))))
      // A little lichen on stones that have lain longest: the gentle fell-field more than live scree.
      col.assign(mix(col, vec3(0.34, 0.33, 0.24), smoothstep(0.35, 0.8, blocks).mul(float(1).sub(steep)).mul(0.35)))
    })
    return vec4(col, amount)
  })()
}

/**
 * How much of a pixel is a fissure's broken bed (#820), 0..1, from the per-cell bed mask the fissure
 * dressing writes into the terrain's rock-mask channel (alpineGeo/fissureDressing.ts). The mask is one
 * value per 4 m cell, interpolated, and the shared mid and fine fields decide where along its slope the
 * rock ends: grass patches and the wet line end in ragged tongues, never on the grid. No noise of its own and no texture.
 */
export function fissureBedAmount(mask: GroundNode, mid: GroundNode, fine: GroundNode): GroundNode {
  // The mask changes by about a quarter over a metre at most, so this much noise moves the edge two
  // metres either way (the mid field, 11 m across) and frays it at blade scale (the fine field, 2.6 m).
  // The second factor keeps ground with no mask at all free of it, whatever the noise.
  return smoothstep(0.44, 0.56, float(mask).add(float(mid).mul(0.42)).add(float(fine).mul(0.2)))
    .mul(smoothstep(0.02, 0.12, float(mask)))
}
