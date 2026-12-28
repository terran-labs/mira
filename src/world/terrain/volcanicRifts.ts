/** Exterior volcanic glass. Built only for Fire and old Obsidian saves. */
import { Fn, If, color, float, max, mix, select, sin, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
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

/**
 * Metres along the ground from here to the line a texel `f` of the field tells of. The vector gives the
 * true distance beside one line; the plain distance refuses the line the vectors of two neighbours would
 * draw between them. The field measures in plan: on a wall a step towards the line also climbs, so the
 * offset is stretched by the slope in its own direction and a line keeps its width along a cliff.
 */
const fissureDistance = (f: Signal, normal: Signal): Signal => {
  const reach = f.xy.length()
  const plan = max(reach, f.w.sub(uCell.mul(FISSURE_PHANTOM)))
  const climb = normal.xz.dot(f.xy).div(max(reach, 0.001)).div(max(normal.y, 0.12))
  return plan.mul(climb.mul(climb).add(1).sqrt())
}
/** Half the width of a line of signed heat `z`: fissureHalfWidth in fireFissures.ts. */
const fissureWidth = (z: Signal): Signal => {
  const heat = z.abs().min(1)
  return mix(mix(FISSURE_WIDTH.crack[0], FISSURE_WIDTH.crack[1], heat), mix(FISSURE_WIDTH.flow[0], FISSURE_WIDTH.flow[1], heat), float(1).sub(smoothstep(-0.02, 0.02, z)))
}

/** RGB is emitted light, W the reflectance of the striated crust and its chipped lip. */
export function volcanicRifts(
  p: Signal, at: Signal, normal: Signal, glass: Signal, natural: Signal,
  big: Signal, mid: Signal, grit: Signal, footprint: Signal,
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
    If(rock.greaterThan(0.001).and(uLoaded.greaterThan(0.5)), () => {
      const uv = vec2(p.x.add(uHalf), p.z.add(uHalf)).mul(uInvSize).toVar()
      const a = bankFissureSample(uv, 0).toVar(), b = bankFissureSample(uv, 1).toVar()
      If(max(a.z.abs(), b.z.abs()).greaterThan(0.004), () => {
        const da = fissureDistance(a, normal), db = fissureDistance(b, normal)
        const wa = fissureWidth(a.z), wb = fissureWidth(b.z)
        const second = db.sub(wb).lessThan(da.sub(wa))
        const d = select(second, db, da).toVar(), halfWidth = select(second, wb, wa).toVar(), signed = select(second, b.z, a.z).toVar()
        const heat = signed.abs().toVar()
        const lava = float(1).sub(smoothstep(-0.02, 0.02, signed))
        const aa = pixel.mul(0.5).max(0.01).toVar()
        // A line thinner than a pixel keeps its light: it dims instead of vanishing.
        const open = float(1).sub(smoothstep(halfWidth.sub(aa), halfWidth.add(aa), d)).mul(halfWidth.mul(2).div(aa).min(1)).mul(smoothstep(0.004, 0.03, heat)).toVar()
        // Flat for the first look at the traces: a crack amber, lava from red where it has cooled to yellow at its source.
        const hot = mix(color(RIFT.molten), mix(color(RIFT.ember), color(RIFT.core), smoothstep(0.15, 0.9, heat)), lava)
        out.xyz.assign(hot.mul(open).mul(rock).mul(heat.mul(0.9).add(0.5)))
        out.w.mulAssign(float(1).sub(open.mul(rock).mul(0.9)))
      })
    })
    return out
  })().toVar()
}
