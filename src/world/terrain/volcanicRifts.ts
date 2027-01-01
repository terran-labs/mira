/** Exterior volcanic glass. Built only for Fire and old Obsidian saves. */
import { flashSwitches } from '../../core/flashSwitches'
import { Fn, If, cameraPosition, color, float, max, mix, select, sin, smoothstep, time, uniform, vec2, vec3, vec4 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { fireNoise } from '../../vehicles/effects/sprites'
import { FISSURE_N, FISSURE_PHANTOM, FISSURE_WIDTH, type FireFissures } from './fireFissures'
import { bankFissureSample, setBankFissureData } from './lavaBanks'
import { GLASS_FLASH, GLASS_OPEN, RIFT, soilClassifier } from './regionalGeology'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Signal = any

const soil = soilClassifier<Signal>((a, b, x) => smoothstep(a, b, x), (a, b) => a.mul(b), a => float(1).sub(a))

export function exposedGlass(height: Signal, up: Signal, rock: Signal, flow: Signal): Signal {
  return float(1).sub(soil(height, up, rock, flow)).toVar()
}

/** How open to the sky glass lies that stands `up` (its normal's height): 0 on a sheared face, 1 on an open slope. */
export const openGlass = (up: Signal): Signal => smoothstep(GLASS_OPEN[0], GLASS_OPEN[1], up)

/** Holds down the sun's own highlight on glass, and nothing else: the sky, the lamps and the daylight stay as they are. */
class OpenGlassLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly kept: Signal) { super() }

  override direct(input: Signal, builder: THREE.NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    input.reflectedLight.directSpecular.addAssign(flash.mul(this.kept))
  }
}

/**
 * The lighting of ground that carries `glass`; a road is swept, and `paved` keeps its shine. `dark` is what a fissure
 * leaves of the ground's colour (1 outside one): the sun does not flash in an open crack or on its dark lip, where at
 * noon it drew white bevels like folded sheet metal (#898). Asked for when the material is built, not before.
 */
export const openGlassLighting = (up: Signal, glass: Signal, paved: Signal, dark: () => Signal): (() => THREE.PhysicalLightingModel) => Object.assign(
  () => new OpenGlassLighting(float(1).sub(mix(1 - GLASS_FLASH.sheared, 1 - GLASS_FLASH.open, openGlass(up)).mul(glass).mul(float(1).sub(paved))).mul(dark())),
  // Lets the sun's node skip ground turned away from it, as it does for the standard material (terminatorNodes.ts).
  { frontFacesOnly: true },
)

/** 1 while a world's fissures are loaded, then 1 / tile size, half the tile, and metres per texel of the field. */
/**
 * The floor of a fissure: the look the owner chose of three (#898, "Deep ember"). `skin` and `lift` say how much dark
 * skin lies on the melt from the walls inwards, `depth` how far below the lip the floor lies (in half widths, times
 * two), `narrow` how much of the width the melt keeps, `tears` how bright the tears are, `walls` how strongly the melt
 * lights the walls above it.
 */
const FLOOR = { skin: 0.9, lift: -0.25, depth: 4.5, narrow: 2.4, tears: 0.4, walls: 1.6 } as const
/**
 * Below the full ground (a phone at Medium) the floor lies at the lip and there are no walls, to save the page its
 * shader text: so the floor's whole heat filled the whole width, a bright yellow band flat as paint where the full
 * ground shows dark rock with heat far down. There the skin is thicker by `lift` instead, which costs no text: the
 * heat rises from the lips to the middle of the opening (`core`, from the lip at 0 to the middle at 1) and is whole
 * only there (`full`, in the skin's measure), so about two thirds of the width are lit and both sides fade to nothing:
 * an even band was a flat scarlet strip, and a narrow even core a hard line, where the owner's card has a dull ember
 * with soft sides. Its colour is `hue` of the way from ember to molten, times `cap`, which holds the peak under the
 * card's. Along a crack it is not one brightness: it goes with the slow swell that also sets a wall crack's width,
 * down to `low` of itself (a stream of lava at the surface keeps all of it). All of that is the crack in a wall, as
 * the owner's seat shows it; `open` holds the same four for a fissure on open ground, where they left a black river
 * with a trace of dark red: cap, the hue in the middle, the day's share of the night's light, and the dim stretches. `soft` is
 * the edge's softness in pixels (half of it to either side), a pixel wider than on the full ground. `dayWall` is how
 * much of its colour the opening keeps by day outside the melt: with no wall to catch the light the crack itself
 * must be the dark thing, darker than the rock beside it; that is its middle, and at the lip it keeps `dayLip`, half
 * as dark, since one flat tone from lip to lip read as a stain. `dayGlow` is the melt's light by day against the night's
 * (0.6 on the full ground, where most of it is hidden behind the near wall): at most a dull red deep inside.
 */
const LEAN = { lift: 0.35, soft: 1, dayWall: 0.25, dayLip: 0.62, dayGlow: 0.2, cap: 0.18, hue: 0.3, full: 0.65, low: 0.15, core: [0, 1], open: { cap: 0.6, hue: 0.7, dayGlow: 0.6, low: 0.5 } } as const
/**
 * Where a rift narrows its heat goes with its width: none below the first half width in metres, all of it from the
 * second. A thin end is a dark crack. Lit, the thin tail of a rift drew its corners as a lightning sign.
 */
const NARROW_DARK = [0.2, 0.5] as const
/** How much of a hot opening's darkness a cold one has (a hot one is deep, and its floor glows). */
const COLD_DARK = 0.43
/** `?fissureFloor=off` draws no fissures at all: to tell a fault of theirs from one of the ground under them. */
const FISSURES_OFF = flashSwitches.fissures0

const uLoaded = uniform(0), uInvSize = uniform(1 / 1024), uHalf = uniform(512), uCell = uniform(4)
let loaded: FireFissures | null = null
let owner: unknown = null

/**
 * Load the current world's fissures (#898, fireFissures.ts), or clear them (null) for a world without
 * any. `by` is the terrain doing it; only that terrain may release them, as with Fire's history.
 */
export function setFireFissures(fissures: FireFissures | null | undefined, by: unknown = null): void {
  owner = by
  const f = fissures ?? null
  if (f === loaded) return
  loaded = f
  setBankFissureData(f ? f.field : null)
  uLoaded.value = f?.ridgeFloors ? 2 : f ? 1 : 0
  if (f) { uInvSize.value = 1 / f.size; uHalf.value = f.size / 2; uCell.value = f.cell }
}

/** A terrain going away releases what it loaded; a newer terrain's fissures stay. */
export function releaseFireFissures(by: unknown): void {
  if (owner === by) setFireFissures(null, null)
}

/** The fissures the ground draws now (tests and diagnostics). */
export function currentFireFissures(): FireFissures | null { return loaded }

/** Half the width of a line of signed heat `z`: fissureHalfWidth in fireFissures.ts. */
const fissureWidth = (z: Signal): Signal => {
  const heat = z.abs().min(1)
  return mix(mix(FISSURE_WIDTH.crack[0], FISSURE_WIDTH.crack[1], heat), mix(FISSURE_WIDTH.flow[0], FISSURE_WIDTH.flow[1], heat), float(1).sub(smoothstep(-0.02, 0.02, z)))
}

/** A colour as a signal: the checker reads a colour node's products as floats and refuses them where a colour goes. */
const tint = (hex: number): Signal => color(hex)

/** RGB is emitted light, W the reflectance of the striated crust and its chipped lip. */
export function volcanicRifts(
  p: Signal, at: Signal, normal: Signal, glass: Signal, natural: Signal,
  big: Signal, mid: Signal, grit: Signal, footprint: Signal, daylight: () => Signal, plated = true, phoneDistance: Signal = null, fireGround = false,
): Signal {
  return Fn(() => {
    const out = vec4(0, 0, 0, 1).toVar()
    const rock = smoothstep(0.48, 0.93, float(glass)).mul(float(natural)).toVar()
    const pixel = float(footprint).toVar()
    If(rock.greaterThan(0.001).and(pixel.lessThan(0.85)), () => {
      // Flow banding: glass that folded over itself while it still ran. The run leans, and the ground's own noise turns
      // it as fast as the lean carries it, so nothing keeps to a level. `slow` gathers thin layers into a family round one
      // fold and spaces them unevenly; `turn` pushes neighbours apart by different amounts, or a broad crag would show ten
      // stripes of one width side by side, and gives each family a brighter one. They swell and pinch along their length,
      // and lie in patches with soft ends. A layer leaves before it is finer than a few pixels, and its patch keeps a sheen.
      const run = at.dot(vec3(3.8, 4.2, -3.1)).add(big.mul(50)).add(mid.mul(44)).add(grit.mul(4.4)).toVar()
      const slow = sin(run.mul(0.43).add(mid.mul(6))).toVar(), turn = sin(run.mul(1.7)).toVar()
      const layer = sin(run.mul(6).add(slow.mul(4)).add(turn.mul(2.4)).add(grit.mul(1.5))).mul(0.5).add(0.5)
      const from = float(0.45).sub(grit.mul(0.9)).sub(turn.mul(0.25)).clamp(0.1, 0.85)
      const single = smoothstep(from, 1, layer).mul(smoothstep(0, 1, turn).mul(0.4).add(0.34))
      const patch = smoothstep(-0.3, 0.25, slow.mul(0.5).add(grit.mul(0.6)).add(mid.mul(1.5)))
      const near = float(1).sub(smoothstep(0.012, 0.045, pixel))
      const stria = single.sub(0.08).mul(near).add(0.1).mul(patch)
      // An open slope has none: under a low sun they drew it as a contour map (#898).
      out.w.addAssign(stria.mul(float(1).sub(openGlass(normal.y))).mul(rock).mul(float(1).sub(smoothstep(0.12, 0.3, pixel))))
    })
    // The traced lines (#898): the world's field, where the mountain has any. Two sheets, because lines that touch
    // cannot share one (fireFissures.ts); the ground draws the nearer line, measured from its own edge.
    // Not on far ground: where the widest fissure is under a pixel there is nothing to see and nothing is read.
    // It fades over the last third of that distance, so no line switches off.
    if (!FISSURES_OFF) If(rock.greaterThan(0.001).and(uLoaded.greaterThan(0.5)).and(pixel.lessThan(FISSURE_WIDTH.crack[1] * 2)), () => {
      const uv = vec2(p.x.add(uHalf), p.z.add(uHalf)).mul(uInvSize).toVar()
      const a = bankFissureSample(uv, 0).toVar()
      const ridge = uLoaded.greaterThan(1.5)
      // On pressure ridges this is a row in the same texture array.
      // Read the narrow seam at its own scale, even on the phone.
      const station = vec2(a.y, a.w).add(.5).div(FISSURE_N)
      const b = bankFissureSample(fireGround ? select(ridge, station, uv) : uv, 1).toVar()
      const drawFloor = () => {
        If(a.z.greaterThan(.53).and(a.w.sub(a.w.round()).abs().lessThan(.001)), () => {
          const heat = b.z.mul(smoothstep(.53, .76, a.z)).toVar()
          const halfWidth = fissureWidth(heat).min(1).toVar()
          const across = a.x.sub(b.x).add(grit.mul(.28)).abs().toVar()
          const aa = pixel.mul(.6).max(.015)
          const opening = smoothstep(halfWidth.sub(aa), halfWidth.add(aa), across).oneMinus().toVar()
          const core = across.div(halfWidth).oneMinus().clamp().toVar()
          const day = daylight().toVar()
          // As on the river, two turned fields of value noise part the
          // crust along a main vein and short branches. Here it barely drifts.
          const molten = core.mul(heat).toVar()
          const skin = float(1).toVar()
          If(pixel.lessThan(.18).and(opening.greaterThan(.001)), () => {
            const w = p.xz.mul(1.18).add(vec2(mid.mul(2.8), grit.mul(.56).add(sin(time.mul(.09)).mul(.065)))).toVar()
            const n = fireNoise(w).toVar()
            const twig = fireNoise(vec2(w.x.mul(.8).sub(w.y.mul(.6)), w.x.mul(.6).add(w.y.mul(.8))).mul(2.3).add(vec2(17.3, 5.1)))
            const gap = n.sub(.5).abs().toVar()
            const width = pixel.mul(.5).add(.026)
            const trunk = smoothstep(width.mul(.2), width, gap).oneMinus()
            const branch = smoothstep(0, width.mul(.86), twig.sub(.5).abs()).oneMinus().mul(smoothstep(.04, .29, gap).oneMinus())
            const pool = smoothstep(.63, .76, n.add(core.mul(.14)))
            const exposed = max(pool, max(trunk, branch.mul(.85)))
            skin.assign(mix(exposed.mul(.97).add(.03), float(1), smoothstep(.04, .18, pixel)))
          })
          const melt = mix(tint(RIFT.ember), tint(RIFT.core), smoothstep(.14, .86, molten.mul(skin)))
          const hot = opening.mul(smoothstep(.08, .32, heat)).mul(halfWidth.mul(2).div(aa).min(1))
            .mul(smoothstep(-.035, .24, molten)).mul(skin)
          // The bank sees the melt below it. Cool horizontal plates and
          // the top half of the cut receive no light from the floor.
          const above = p.y.sub(b.y).toVar()
          const wall = max(above, a.x.abs().mul(.49)).mul(b.w).oneMinus().clamp()
            .mul(smoothstep(-.45, 0, above)).mul(normal.xz.length()).toVar()
          const light = tint(RIFT.molten).mul(wall).mul(heat).mul(.96).mul(opening.oneMinus())
          const fade = smoothstep(1, 2.5, pixel).oneMinus().mul(rock)
          out.xyz.assign(melt.mul(hot).mul(heat.mul(1.2).add(.18)).add(light).mul(fade).mul(day.mul(-.7).add(1)))
          out.w.mulAssign(float(1).sub(opening.mul(fade).mul(.8)))
        })
      }
      const drawFissure = () => {
        const f: Signal = select(b.xy.length().sub(fissureWidth(b.z)).lessThan(a.xy.length().sub(fissureWidth(a.z))), b, a).toVar()
        const heat = f.z.abs().min(1).toVar(), lava = float(1).sub(smoothstep(-0.02, 0.02, f.z)).toVar()
        const reach = max(f.xy.length(), 0.001).toVar(), toLine = f.xy.div(reach).toVar()
        // The plain distance refuses the line that the vectors of two neighbours would draw between them.
        const refuse = f.w.sub(uCell.mul(FISSURE_PHANTOM)).sub(reach).max(0)
        // On a slope: the map's distance, stretched where a step towards the line also climbs.
        const flat = normal.xz.length().toVar(), climb = normal.xz.dot(toLine).div(max(normal.y, 0.12))
        // On a wall the map cannot hold a crack's steps and swelling (a 70 m crack down a cliff is two texels), but
        // the vector to the line is exact. So a wall gets its own two directions: along it (the vector taken across
        // the slope) and up (the height), and the course and width are functions of the height, each line with its
        // own heights. Between 40 and 55 degrees the one hands over to the other, so nothing is done twice.
        const wall = smoothstep(0.84, 1.43, flat.div(max(normal.y, 0.12))).toVar()
        const across = vec2(normal.z.negate(), normal.x).div(max(flat, 0.001)).toVar()
        const up = p.y.add(p.xz.add(f.xy).dot(vec2(0.92, 1.21))).toVar()
        const level = up.div(11).add(mid.mul(0.45)).toVar(), held = level.floor().toVar()
        const throwOf = (k: Signal): Signal => k.mul(127.1).sin().mul(43758.5).fract()
        // Obsidian breaks in straight facets: a stretch held for some ten metres, then a quick jump aside, and
        // between the jumps a folded line with corners, not a wave. Both lips take the same course, as torn pieces do.
        // (Straight pieces between thrown corners. A folded wave has its corners at equal distances: a lightning bolt.)
        const fold = (x: Signal): Signal => mix(throwOf(x.floor()), throwOf(x.floor().add(1)), x.fract()).sub(0.5)
        // (The finest fold, 16 cm, and the ragged lip are left to the full ground: a phone's pixel holds neither.)
        const coarse = mix(throwOf(held), throwOf(held.add(1)), smoothstep(0.9, 1, level.fract())).sub(0.5).mul(2.2)
          .add(fold(up.mul(0.29).add(mid)).mul(2.2)).add(fold(up.mul(0.9).add(5)).mul(0.5))
        const aside = plated ? coarse.add(fold(up.mul(2.7)).mul(0.16)) : coarse
        // The width changes slowly, over 15 to 50 m, and closes here and there.
        const wide = sin(up.mul(0.35)).mul(0.33).add(sin(up.mul(0.13).add(2)).mul(0.4)).add(0.5).clamp(0, 1).toVar()
        const dir = mix(toLine, across, wall).toVar()
        // Where it stands across the line, metres, below zero on one side; a ragged lip from the ground's own grit,
        // which breaks the field's straight 8 m pieces and is strongest where the crack is narrow.
        const halfWidth = mix(fissureWidth(f.z), wide.mul(1.2).add(0.05).mul(smoothstep(0.03, 0.3, heat)).mul(smoothstep(0.01, 0.04, wide)), wall).toVar()
        const view = cameraPosition.sub(p).normalize().toVar(), facing = view.dot(normal).toVar()
        // What a pixel covers along the ground: at a flat angle several times its own size. The edge is as soft as
        // that, and the ragged lip gives way to it, or a bend seen from the foot shows teeth along both edges.
        const aa = pixel.mul(plated ? 0.5 : LEAN.soft).div(facing.max(0.3)).max(0.01).toVar()
        const smoothLip: Signal = mix(reach.mul(climb.mul(climb).add(1).sqrt()).negate(), f.xy.dot(across).negate().sub(aside), wall)
        const s = (plated ? smoothLip.add(grit.mul(float(0.2).sub(smoothstep(0.2, 1.1, halfWidth).mul(0.1))).mul(float(1).sub(smoothstep(0.03, 0.12, aa)))) : smoothLip).toVar()
        const d = s.abs().add(refuse).toVar()
        // A line thinner than a pixel keeps its light: far off it dims instead of holding one bright pixel.
        const thin = halfWidth.mul(2).div(aa).min(1).mul(smoothstep(0.004, 0.03, heat)).mul(rock)
          .mul(float(1).sub(smoothstep(FISSURE_WIDTH.crack[1] * 4 / 3, FISSURE_WIDTH.crack[1] * 2, pixel))).toVar()
        const open = float(1).sub(smoothstep(halfWidth.sub(aa), halfWidth.add(aa), d)).toVar()
        // Depth: the eye's ray is followed down to the floor, deeper where the crack is wider. Only what is seen
        // through the opening shines from the floor; at a slant the near wall hides it and shows its own dull red.
        // The floor lies below the lip (a stream of lava at the surface). Its border and its pattern are both
        // moved by the eye's direction, so the far wall shows and the near lip cuts the floor off.
        // (Not below the full ground: there the floor lies at the lip, which saves the phone page its text.)
        const sunk: Signal = plated ? view.sub(normal.mul(facing)).mul(halfWidth.mul(2 * FLOOR.depth).min(2.4 * FLOOR.depth)).div(max(0.2, facing)).mul(lava.oneMinus()).toVar() : vec3(0)
        const slip: Signal = plated ? sunk.xz.dot(dir).toVar() : float(0)
        const floorDistance = phoneDistance ? d : s.sub(slip).abs().add(refuse)
        const floorAt = float(1).sub(floorDistance.div(max(halfWidth, 0.02))).clamp(0, 1).toVar()
        // Across the width: 1 in the middle, 0 at the walls (`FLOOR.narrow` keeps the melt to the middle).
        // (Below the full ground it is flat across the opening and falls off over the outer third: kept to the middle
        // it was a thin sharp line with corners down the opening, a lightning sign where the full ground has a soft band.)
        const inner = plated ? floorAt.mul(FLOOR.narrow).sub(FLOOR.narrow - 1).max(0) : smoothstep(LEAN.core[0], LEAN.core[1], floorAt)
        const across1: Signal = mix(inner, heat.mul(inner.mul(0.5).add(0.5)), lava).toVar()
        // The floor is melt under a dark skin that grows from the walls inwards. One value says how much skin; it
        // is the leading voice at every distance, and all a pixel holds from afar or below the full ground (`plated`).
        // No pattern of closed pieces lies on it: grid, round patches and a trellis of plates all read as a tiling.
        const skin: Signal = across1.oneMinus().mul(FLOOR.skin).add(plated ? FLOOR.lift : LEAN.lift).toVar()
        const streak = float(0).toVar()
        if (plated) If(pixel.lessThan(0.14), () => {
          // Close by the flow moves the skin: warped waves several metres long in the world, so that inside a crack
          // one or two metres wide they run along it (the under-lava glow is made the same way, lavaMedium.ts).
          const w: Signal = p.sub(sunk)
          const near = float(1).sub(smoothstep(0.05, 0.14, pixel))
          const flow = sin(w.x.mul(0.9).add(sin(w.z.mul(0.7).add(w.y.mul(0.8))).mul(1.3))).mul(sin(w.z.mul(0.8).sub(sin(w.x.mul(0.6).sub(w.y.mul(0.9))).mul(1.3)))).toVar()
          // (The waves move the skin only where there is melt: at a wall they opened red windows in the rock.)
          // Now and then a loose raft in the middle, longer than wide.
          const raft = smoothstep(0.8, 0.9, sin(w.x.mul(0.61).add(w.z.mul(0.2)).add(w.y.mul(0.5))).mul(sin(w.z.mul(0.67).sub(w.x.mul(0.23)).add(w.y.mul(0.3)).add(1.7)))).mul(smoothstep(0.55, 0.8, across1))
          // A few long tears in the skin, along the flow: where the place across the width meets a level that
          // wanders along the crack. The two sides get different levels, and a tear ends where its own wave falls.
          const sideOf = toLine.dot(vec2(0.6, 0.8)).toVar()
          const level = sin(w.x.mul(0.53).sub(w.z.mul(0.71)).add(w.y.mul(0.6)).add(flow.mul(1.5)).add(sideOf.mul(1.7))).mul(0.3).add(0.45).add(sideOf.mul(across1.oneMinus()).mul(0.3))
          const fine = pixel.add(0.017)
          const tear = float(1).sub(smoothstep(fine, fine.mul(2), across1.sub(level).abs())).mul(smoothstep(-0.2, 0.3, sin(w.x.mul(0.31).add(w.z.mul(0.43)).add(w.y.mul(0.37)).add(2)))).mul(smoothstep(0.03, 0.12, across1))
            // Not all of one age: some are dull red.
            .mul(sin(w.x.mul(0.27).sub(w.z.mul(0.19)).add(w.y.mul(0.2)).add(sideOf.mul(2))).mul(0.33).add(0.67))
          skin.assign(mix(skin, skin.add(flow.mul(0.4).mul(smoothstep(0, 0.4, across1))).max(raft.mul(1.1)).sub(tear.mul(FLOOR.tears)), near))
          // Open melt is not one flat yellow: slow darker streaks along the flow, orange in yellow, without edges.
          streak.assign(flow.mul(0.15).add(0.15).mul(near))
        })
        // Dark where the skin is whole, hot where there is none, and every red and orange between.
        // Phones have no streaks. The smoothstep below already clamps the heat.
        const hot = phoneDistance ? skin.oneMinus() : skin.oneMinus().clamp(0, 1).mul(streak.oneMinus()).toVar()
        // At the foot of a cliff the opening is a crack in a steep face, with no
        // surface lava. Use the resolved core up close and fade to the dim wall
        // ember in the distance. Keep the wall's shape at every distance.
        const closed: Signal = plated ? wall : wall.mul(lava.oneMinus()).toVar()
        const far = phoneDistance ? smoothstep(32, 60, phoneDistance) : null
        const shut: Signal = far ? closed.mul(far) : closed
        const wallGlow: Signal = plated ? float(0) : mix(inner, smoothstep(0, LEAN.full, hot), closed)
        const glow: Signal = far ? mix(floorAt, wallGlow, far) : wallGlow
        const dim: Signal = plated ? float(0) : mix(float(LEAN.open.low), float(LEAN.low), shut)
        // The linear position across a resolved opening leaves room for a narrow
        // amber centre. The softened wall mask flattens out across the middle.
        const ember = mix(tint(RIFT.ember), tint(RIFT.molten), glow.mul(closed.oneMinus()).mul(LEAN.open.hue - LEAN.hue).add(LEAN.hue))
        const leanTint = far ? mix(ember, tint(RIFT.core), smoothstep(0.72, 1, glow).mul(far.oneMinus())) : ember
        const cap = mix(float(LEAN.open.cap), float(LEAN.cap), closed)
        const floor: Signal = plated ? mix(mix(tint(RIFT.ember).mul(0.1), mix(tint(RIFT.ember), tint(RIFT.molten), 0.5), smoothstep(0, 0.3, hot)), mix(tint(RIFT.molten), tint(RIFT.core).mul(1.15), smoothstep(0.6, 1, hot)), smoothstep(0.3, 0.6, hot))
          : leanTint.mul(glow).mul(mix(glow, float(1), shut))
            .mul(wide.mul(dim.oneMinus()).add(dim).max(lava)).mul(far ? mix(float(1.6), cap, far) : cap)
        // The walls: rock going in, black at the top and dull red further down, lit from below. How far down the eye's
        // ray meets the wall is how far in from the lip it started, against how far it slips.
        // (Measured from the nearer lip, which is not the lip the ray came in over: so the wall is brightest along the
        // middle of the opening and dark again before the floor. Measured rightly it was one even band, and by day a
        // red brown crack where the owner's card has a near black one with a dark side in it. The card wins.)
        // Lava at the surface has no wall above it.
        const down: Signal = plated ? halfWidth.sub(s.abs()).div(max(slip.abs(), 0.02)).clamp(0, 1).mul(lava.oneMinus()).toVar() : float(0)
        const side: Signal = mix(tint(RIFT.ember), tint(RIFT.molten), 0.3).mul(down.mul(down).mul(FLOOR.walls))
        const fire: Signal = plated ? mix(side, floor, smoothstep(0, 0.3, floorAt)) : floor
        // The lip: one dark edge with thickness round the opening, broader by day, when the dark must carry the crack
        // (not round lava at the surface: there it was a black blot wider than the stream).
        const day = daylight().toVar()
        // (Its width goes by the pixel itself, not by the softness at a flat angle, which spread it into a blot.)
        const lip = float(1).sub(smoothstep(halfWidth, halfWidth.mul(day.mul(0.5).mul(lava.oneMinus()).add(1)).add(pixel.mul(0.5)).add(0.14), d)).toVar()
        // By night the opening and its lip are black. By day the far wall catches the light, most at its top, the
        // floor keeps a little, and the lip is only shaded: a crack by day is rock with depth, never black ink.
        // The crust of a stream at the surface is rock in daylight: the lava ends, then a hand's width of scorched lip.
        const inDay = plated ? mix(down.oneMinus().mul(0.5).add(0.1), mix(float(0.3), float(0.75), lava), smoothstep(0, 0.3, floorAt))
          : mix(mix(float(LEAN.dayLip), float(LEAN.dayWall), floorAt), float(0.75), lava)
        // A cold opening is shaded rock, not a void: on a wall a wide cold arm read as a hole in the mountain. At every
        // hour: in the shade at noon the ground counts as dark, and the arm was as black as at night.
        out.w.mulAssign(float(1).sub(thin.mul(mix(float(COLD_DARK), float(1), smoothstep(0.1, 0.45, heat))).mul(open.mul(mix(float(0.93), inDay.oneMinus(), day)).add(lip.sub(open).max(0).mul(mix(float(0.93), float(0.55), day))))))
        // Its light on the rock beside it: it runs out to nothing by itself, a few metres from a wide part and well
        // inside the field's reach. None by day.
        // By the true distance over the ground, never the wall's own measure across: that one stays small all the
        // way up and down a wall and lit it as a band.
        const out1 = reach.mul(climb.mul(climb).add(1).sqrt()).add(refuse).sub(halfWidth).max(0).div(halfWidth.mul(2).add(0.3)).oneMinus().max(0)
        const spill: Signal = out1.mul(out1).mul(smoothstep(0.25, 1, halfWidth)).mul(open.oneMinus())
          .mul(day.oneMinus()).mul(0.06)
        const breath = plated ? sin(time.mul(0.5).add(up.mul(0.05))).mul(0.07).add(0.93) : float(1)
        // By day the melt still reads as hot from 30 m, amber, at six tenths of the night's light.
        out.xyz.assign(fire.mul(open).mul(mix(float(1), plated ? float(0.6) : mix(float(LEAN.open.dayGlow), float(LEAN.dayGlow), shut), day)).mul(smoothstep(NARROW_DARK[0], NARROW_DARK[1], halfWidth)).add(tint(RIFT.molten).mul(spill)).mul(thin).mul(heat.mul(0.6).add(0.55)).mul(breath))
      }
      // Only Fire can load pressure ridges. Keep Kalraith's two ordinary sheets intact.
      const active = max(a.z.abs(), b.z.abs()).greaterThan(0.004)
      if (fireGround) If(ridge, drawFloor).ElseIf(active, drawFissure)
      else If(active, drawFissure)
    })
    return out
  })().toVar()
}
