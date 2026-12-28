/** Exterior volcanic glass. Built only for Fire and old Obsidian saves. */
import { Fn, If, cameraPosition, color, float, max, mix, select, sin, smoothstep, time, uniform, vec2, vec3, vec4 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { FISSURE_PHANTOM, FISSURE_WIDTH, type FireFissures } from './fireFissures'
import { bankFissureSample, setBankFissureData } from './lavaBanks'
import { GLASS_FLASH, GLASS_OPEN, RIFT, soilClassifier } from './regionalGeology'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Signal = any

const soil = soilClassifier<Signal>((a, b, x) => smoothstep(a, b, x), (a, b) => a.mul(b), a => float(1).sub(a))

export function exposedGlass(height: Signal, up: Signal, rock: Signal, flow: Signal): Signal {
  return float(1).sub(soil(height, up, rock, flow)).toVar()
}

/** How open to the sky glass lies that stands `up` (its normal's height): 0 on a sheared face, 1 on an open slope. */
const openGlass = (up: Signal): Signal => smoothstep(GLASS_OPEN[0], GLASS_OPEN[1], up)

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

/** The lighting of ground that carries `glass`; a road is swept, and `paved` keeps its shine. */
export const openGlassLighting = (up: Signal, glass: Signal, paved: Signal): (() => THREE.PhysicalLightingModel) => Object.assign(
  () => new OpenGlassLighting(float(1).sub(mix(1 - GLASS_FLASH.sheared, 1 - GLASS_FLASH.open, openGlass(up)).mul(glass).mul(float(1).sub(paved)))),
  // Lets the sun's node skip ground turned away from it, as it does for the standard material (terminatorNodes.ts).
  { frontFacesOnly: true },
)

/** 1 while a world's fissures are loaded, then 1 / tile size, half the tile, and metres per texel of the field. */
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
  uLoaded.value = f ? 1 : 0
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
  big: Signal, mid: Signal, grit: Signal, footprint: Signal, daylight: () => Signal, plated = true,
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
    If(rock.greaterThan(0.001).and(uLoaded.greaterThan(0.5)).and(pixel.lessThan(FISSURE_WIDTH.crack[1] * 2)), () => {
      const uv = vec2(p.x.add(uHalf), p.z.add(uHalf)).mul(uInvSize).toVar()
      const a = bankFissureSample(uv, 0).toVar(), b = bankFissureSample(uv, 1).toVar()
      If(max(a.z.abs(), b.z.abs()).greaterThan(0.004), () => {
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
        const aside = mix(throwOf(held), throwOf(held.add(1)), smoothstep(0.9, 1, level.fract())).sub(0.5).mul(2.2)
          .add(fold(up.mul(0.29).add(mid)).mul(2.2)).add(fold(up.mul(0.9).add(5)).mul(0.5)).add(fold(up.mul(2.7)).mul(0.16))
        // The width changes slowly, over 15 to 50 m, and closes here and there.
        const wide = sin(up.mul(0.35)).mul(0.33).add(sin(up.mul(0.13).add(2)).mul(0.4)).add(0.5).clamp(0, 1).toVar()
        const dir = mix(toLine, across, wall).toVar()
        // Where it stands across the line, metres, below zero on one side; a ragged lip from the ground's own grit,
        // which breaks the field's straight 8 m pieces and is strongest where the crack is narrow.
        const halfWidth = mix(fissureWidth(f.z), wide.mul(1.2).add(0.05).mul(smoothstep(0.03, 0.3, heat)).mul(smoothstep(0.01, 0.04, wide)), wall).toVar()
        const s = mix(reach.mul(climb.mul(climb).add(1).sqrt()).negate(), f.xy.dot(across).negate().sub(aside), wall)
          .add(grit.mul(float(0.2).sub(smoothstep(0.2, 1.1, halfWidth).mul(0.1)))).toVar()
        const d = s.abs().add(refuse).toVar()
        const aa = pixel.mul(0.5).max(0.01).toVar()
        // A line thinner than a pixel keeps its light: far off it dims instead of holding one bright pixel.
        const thin = halfWidth.mul(2).div(aa).min(1).mul(smoothstep(0.004, 0.03, heat)).mul(rock)
          .mul(float(1).sub(smoothstep(FISSURE_WIDTH.crack[1] * 4 / 3, FISSURE_WIDTH.crack[1] * 2, pixel))).toVar()
        const open = float(1).sub(smoothstep(halfWidth.sub(aa), halfWidth.add(aa), d)).toVar()
        // Depth: the eye's ray is followed down to the floor, deeper where the crack is wider. Only what is seen
        // through the opening shines from the floor; at a slant the near wall hides it and shows its own dull red.
        const view = cameraPosition.sub(p).normalize().toVar(), facing = view.dot(normal).toVar()
        // The floor lies about one and a quarter widths below the lip (a stream of lava at the surface). Its border and
        // its pattern are both moved by the eye's direction, so the far wall shows and the near lip cuts the floor off.
        const sunk: Signal = view.sub(normal.mul(facing)).mul(halfWidth.mul(2.5).min(3)).div(max(0.2, facing)).mul(lava.oneMinus()).toVar()
        const slip: Signal = sunk.xz.dot(dir).toVar()
        const floorAt = float(1).sub(s.sub(slip).abs().add(refuse).div(max(halfWidth, 0.02))).clamp(0, 1).toVar()
        // The floor is cooling lava. Its leading voice at every distance is the heat across the width: open and nearly
        // white in the middle, redder towards the walls, almost black at them.
        const across1: Signal = mix(floorAt, heat.mul(floorAt.mul(0.5).add(0.5)), lava)
        const glow: Signal = mix(tint(RIFT.ember).mul(0.5), mix(tint(RIFT.molten), tint(RIFT.core), smoothstep(0.55, 1, across1)).mul(1.4), smoothstep(0.02, 0.6, across1))
        // The plates are compiled only into the full ground (`plated`); below it the floor is the gradient alone,
        // which is all a phone's pixel holds beyond some 15 m.
        const crust = (): Signal => {
        // On it, crust in plates of 0.3 to 0.8 m with straight sides, like broken slate: three families of parallel
        // breaks at uneven distances, taken at the floor's own depth. A threshold on soft noise gave round patches.
        const at3: Signal = p.sub(sunk)
        const on: Signal = vec2(at3.x.add(at3.z.mul(0.37)), at3.y.add(at3.z.mul(0.93)).sub(at3.x.mul(0.21))).toVar()
        const breakAt = (lean: Signal, turn: number): Signal => {
          const t = on.dot(lean).div(0.55).add(turn).toVar()
          return vec2(t.fract().sub(throwOf(t.floor()).mul(0.6).add(0.2)).abs().mul(0.55), t.floor())
        }
        const b1: Signal = breakAt(vec2(1, 0.12), 0).toVar(), b2: Signal = breakAt(vec2(-0.45, 0.89), 3.3).toVar(), b3: Signal = breakAt(vec2(-0.55, -0.83), 7.1).toVar()
        // Seams 3 to 10 cm, widest in the hot middle, brightest where three plates meet.
        const seamWide = across1.mul(0.035).add(0.015).add(pixel.mul(0.7))
        const lit = (g: Signal): Signal => float(1).sub(smoothstep(seamWide, seamWide.add(pixel).add(0.01), g))
        const seams = lit(b1.x).add(lit(b2.x)).add(lit(b3.x)).min(1.5)
        // In the middle the plates are few and torn: each has its own throw, and the hotter the place the more are gone.
        const gone = smoothstep(0, 0.12, across1.mul(1.25).sub(0.3).sub(throwOf(b1.y.add(b2.y.mul(7)).add(b3.y.mul(13)))))
        // A plate is black rock with a rough skin that catches a little red from the seams beside it.
        const skin: Signal = tint(RIFT.ember).mul(grit.max(0).mul(0.12).add(0.03)).add(glow.mul(float(1).sub(smoothstep(0, 0.14, b1.x.min(b2.x).min(b3.x))).mul(0.1)))
        const plates: Signal = mix(skin, glow, seams.max(gone).min(1)).add(glow.mul(seams.sub(1).max(0).mul(0.6)))
        // From afar the plates are below a pixel and only their mean is left: the heat across the width.
        return mix(plates, glow.mul(across1.mul(0.6).add(0.4)), smoothstep(0.05, 0.14, pixel))
        }
        const floor: Signal = plated ? crust() : glow.mul(across1.mul(0.6).add(0.4))
        // The walls: rock going in, black at the top and dull red further down, lit from below. How far down the eye's
        // ray meets the wall is how far in from the lip it started, against how far it slips.
        const down: Signal = halfWidth.sub(s.abs()).div(max(slip.abs(), 0.02)).clamp(0, 1)
        const side: Signal = tint(RIFT.ember).mul(down.mul(down).mul(0.55))
        const fire: Signal = mix(side, floor, smoothstep(0.02, 0.1, floorAt))
        // The lip: a dark edge with thickness round the opening, and a thin bright rim only where the crack is narrow
        // and its floor close under it.
        const lip = float(1).sub(smoothstep(halfWidth, halfWidth.add(aa).add(0.14), d)).toVar()
        out.w.mulAssign(float(1).sub(lip.mul(thin).mul(0.93)))
        const rim = lip.sub(open).max(0).mul(float(1).sub(smoothstep(0.15, 0.5, halfWidth))).mul(0.22)
        // Its light on the rock beside it: it runs out to nothing by itself, a few metres from a wide part and well
        // inside the field's reach. None by day.
        const day = daylight().toVar()
        const out1 = d.sub(halfWidth).max(0).div(halfWidth.mul(4).add(3)).oneMinus().max(0)
        const spill: Signal = out1.mul(out1).mul(smoothstep(0.25, 1, halfWidth)).mul(open.oneMinus())
          .mul(day.oneMinus()).mul(0.08)
        const breath = sin(time.mul(0.5).add(up.mul(0.05))).mul(0.07).add(0.93)
        // By day a dark seam with a hint of heat, never neon.
        out.xyz.assign(fire.mul(open).mul(mix(float(1), float(0.22), day)).add(tint(RIFT.molten).mul(spill.add(rim))).mul(thin).mul(heat.mul(0.6).add(0.55)).mul(breath))
      })
    })
    return out
  })().toVar()
}
