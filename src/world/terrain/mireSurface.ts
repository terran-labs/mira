/**
 * The surface of the Mire's bare shore (#919): what the mud is made of between the zones of
 * mireZones.ts. Generated per pixel, no texture read.
 *
 * From the water up the bank:
 *  - a pale scum line where the water stands, and a fainter one where it stood last;
 *  - soft wet mud, pitted, rippled on its high spots, with a film of water lying in its hollows
 *    that catches the sky (never on a slope);
 *  - a drift line of dead reed stems left at high water, and stray stems above it;
 *  - dry crust, cracked into plates whose edges curl up.
 *
 * Two ranges. The film, the lines and the drift line's tone are broad and are drawn at any
 * distance. Plates, pits, ripples and single stems are drawn near the camera only, each faded out
 * before it is finer than a pixel, so nothing shimmers. Nothing here repeats: every pattern is
 * placed by noise the ground already has.
 *
 * Cost on the bare shore near the camera: one cellular read (nine cells), two noise reads and one
 * sine. Beyond `MIRE_SURFACE.reach`, or where plates are finer than a pixel: no read at all.
 * On every other world: the caller's one uniform test.
 */
import { Fn, If, float, max, mix, mx_noise_float, mx_worley_noise_vec2, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { MIRE_MUD_DROWNED } from './mireZones'

// TSL's own node types do not compose across calls.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GroundNode = any

export const MIRE_SURFACE = {
  /** How far from the camera (m) plates, pits, ripples and stems are drawn at all. */
  reach: 34,
  /** Crust plates to the metre: a plate is about 23 cm across. */
  plates: 4.3,
  /** Heights over the water (m) of the drift line of stems, bottom and top. */
  drift: [0.78, 1.02],
  /** A stem's noise cells to the metre, across it and along it: about 2 cm by 28 cm. */
  stem: [34, 3.6],
  /** Ripples to the metre on wet mud. */
  ripple: 9,
  /** Relief, in the ground's height units (material.ts multiplies by terrain.relief). */
  crackDepth: 0.085, curl: 0.034, pitDepth: 0.04, rippleHeight: 0.011, stemHeight: 0.02,
  /** A water film's roughness: a mirror for the sky, broken by the ground's own grain. */
  filmRoughness: 0.055,
} as const

/** Dead reed stems and leaf litter, and the scum the water leaves. Linear albedo, low in colour so neither glows in a headlight. */
export const MIRE_LITTER = 0x9a9072, MIRE_SCUM = 0x8c8c6e

export type MireSurfaceInputs = {
  /** 1 on the Mire with the wetland look on. */
  on: GroundNode
  /** terrain.mireSurface, 0 to 1: how much of the near detail is drawn. */
  amount: GroundNode
  /** The seam-shifted world position the ground's patterns are read at. */
  at: GroundNode
  /** mireGroundZones at this pixel. */
  zones: GroundNode
  /** Metres over the nearest water. */
  above: GroundNode
  /** 1 - normal.y. */
  slope: GroundNode
  /** 0 on open ground to 1 on a cliff. */
  cliff: GroundNode
  /** The pixel's footprint on the ground (m) and its distance from the camera (m). */
  foot: GroundNode
  dist: GroundNode
  /** The ground's 0.7 a metre and 0.09 a metre noises at `at`. */
  fine: GroundNode
  mid: GroundNode
}

/**
 * vec4(height, tone, film, litter): relief to add to the ground's height before its normal is
 * taken; a share to lighten (+) or darken (-) the ground's colour by; how much of a water film
 * lies here, 0 to 1; and how much of the ground is covered by dead stems (above 0) or scum (below 0).
 */
export function mireSurfaceNode(o: MireSurfaceInputs): GroundNode {
  const S = MIRE_SURFACE
  return Fn(() => {
    const out = vec4(0).toVar()
    If(float(o.on).greaterThan(0.5), () => {
      const z = vec4(o.zones).toVar()
      const h = float(o.above).toVar()
      const bare = z.x.add(z.y).mul(float(1).sub(o.cliff)).mul(smoothstep(-MIRE_MUD_DROWNED * 0.3, 0, h)).toVar()
      If(bare.greaterThan(0.01), () => {
        const fine = float(o.fine).toVar(), mid = float(o.mid).toVar()
        const foot = float(o.foot).toVar()
        const q = vec2(o.at.x, o.at.z).toVar()
        const flat = float(1).sub(smoothstep(0.02, 0.085, o.slope)).toVar()
        // 0 on wet mud to 1 on dry crust: the crust dries as it climbs.
        const dry = smoothstep(0.5, 1.3, h.add(fine.mul(0.2)).add(mid.mul(0.25))).mul(float(1).sub(z.y)).toVar()
        const soft = float(1).sub(dry).toVar()

        // A film of water in the hollows of the 0.7 a metre noise: most hollows by the water,
        // only the deepest a metre up the bank, none on a slope. Past where a pool is a pixel
        // wide it is the same share of an even sheen.
        const lowBank = float(1).sub(smoothstep(0.05, 1.45, h)).toVar()
        const pool = smoothstep(0.4, 0.47, fine.mul(-0.5).add(lowBank.mul(0.6)))
        const even = smoothstep(0.3, 0.9, lowBank).mul(0.55)
        const pools = float(1).sub(smoothstep(0.3, 0.9, foot.mul(1.1)))
        const film = mix(even, pool, pools).mul(flat).mul(bare).toVar()

        // The lines the water leaves, level with it: scum at its edge, a faint one 30 cm up.
        const edgeLine = smoothstep(-0.04, 0.004, h).mul(float(1).sub(smoothstep(0.028, 0.075, h.add(fine.mul(0.02)))))
        const oldLine = smoothstep(0.25, 0.29, h.add(mid.mul(0.06))).mul(float(1).sub(smoothstep(0.3, 0.36, h.add(mid.mul(0.06))))).mul(0.4)
        const scum = max(edgeLine, oldLine).mul(smoothstep(-0.55, 0.1, fine.add(mid))).toVar()

        // The drift line: stems lie thick in a band at high water and thin out above it.
        const hd = h.add(mid.mul(0.16)).add(fine.mul(0.05)).toVar()
        const band = smoothstep(S.drift[0] - 0.09, S.drift[0], hd).mul(float(1).sub(smoothstep(S.drift[1], S.drift[1] + 0.16, hd))).toVar()
        const strewn = max(band, smoothstep(S.drift[1], S.drift[1] + 0.5, hd).mul(0.22).mul(float(1).sub(smoothstep(2.2, 3.2, hd)))).toVar()

        const height = float(0).toVar()
        // Damp crust is darker than dry, and the hollows darker again.
        const tone = dry.sub(0.55).mul(0.3).mul(z.x).sub(smoothstep(0.1, 0.6, fine.negate()).mul(soft).mul(0.14)).toVar()
        const litter = strewn.mul(0.2).toVar()

        const near = float(1).sub(smoothstep(S.reach * 0.65, S.reach, o.dist)).mul(o.amount).toVar()
        const cellPixel = foot.mul(S.plates).toVar()
        const plates = float(1).sub(smoothstep(0.15, 0.4, cellPixel)).mul(near).toVar()
        If(plates.greaterThan(0.002), () => {
          // One cellular read. Between two plates of the crust the nearest two sites are equally
          // far: that seam is the crack. At a site in soft mud, a pit.
          const uv = q.mul(S.plates).add(vec2(fine, mid).mul(0.8)).toVar()
          const sites = mx_worley_noise_vec2(uv, 1).toVar()
          const seam = sites.y.sub(sites.x).toVar()
          const cracked = smoothstep(0.1, 0.55, dry).toVar()
          const wide = dry.mul(0.05).add(0.014)
          const crack = float(1).sub(smoothstep(wide.mul(0.3), wide.add(cellPixel.mul(1.4)), seam)).mul(cracked).toVar()
          const curl = float(1).sub(smoothstep(0.05, 0.42, seam)).mul(cracked).mul(float(1).sub(crack)).toVar()
          // About half the sites hold a pit, in groups.
          const some = smoothstep(-0.15, 0.2, sin(uv.x.mul(0.83).add(fine.mul(3))).mul(sin(uv.y.mul(1.21).sub(mid.mul(5)))))
          const pit = float(1).sub(smoothstep(0.045, 0.12, sites.x)).mul(soft).mul(some).toVar()
          const lip = smoothstep(0.1, 0.16, sites.x).mul(float(1).sub(smoothstep(0.16, 0.27, sites.x))).mul(soft).mul(some)
          height.addAssign(curl.mul(S.curl).sub(crack.mul(S.crackDepth)).sub(pit.mul(S.pitDepth)).add(lip.mul(S.pitDepth * 0.25)).mul(plates))
          tone.addAssign(curl.mul(0.2).sub(crack.mul(0.62)).sub(pit.mul(0.4)).mul(plates))
        })

        // Ripples on the high spots of the wet mud: the hollows hold the film.
        const rippled = float(1).sub(smoothstep(0.25, 0.75, foot.mul(S.ripple * 1.6))).mul(near).mul(soft).mul(smoothstep(-0.05, 0.3, fine)).toVar()
        If(rippled.greaterThan(0.002), () => {
          const wave = sin(q.x.mul(S.ripple * 5.1).add(q.y.mul(S.ripple * 3.6)).add(fine.mul(6.5)).add(mid.mul(21))).toVar()
          height.addAssign(wave.mul(S.rippleHeight).mul(rippled))
          tone.addAssign(wave.mul(0.045).mul(rippled))
        })

        // Single stems, where one is wider than a pixel: long thin cells of noise in two directions.
        const stems: GroundNode = float(1).sub(smoothstep(0.25, 0.75, foot.mul(S.stem[0]))).mul(near).toVar()
        If(stems.greaterThan(0.002).and(strewn.greaterThan(0.004)), () => {
          const bent = q.add(vec2(fine, mid).mul(0.22)).toVar()
          const lie = (cos: number, sine: number, seed: number) => mx_noise_float(vec3(
            bent.x.mul(cos).add(bent.y.mul(sine)).mul(S.stem[0]),
            bent.y.mul(cos).sub(bent.x.mul(sine)).mul(S.stem[1]), seed))
          const from = mix(0.66, 0.2, strewn).toVar()
          const a = lie(0.914, 0.407, 3.7).toVar(), b = lie(-0.292, 0.956, 11.3).toVar()
          const laid = max(smoothstep(from, from.add(0.1), a), smoothstep(from.add(0.06), from.add(0.16), b)).toVar()
          litter.assign(mix(litter, laid, stems))
          height.addAssign(laid.mul(S.stemHeight).mul(stems))
          // The mud is dark beside a stem, where it lies pressed in.
          tone.subAssign(smoothstep(from.sub(0.16), from, max(a, b)).mul(float(1).sub(laid)).mul(0.16).mul(stems))
        })

        const lying = float(1).sub(film)
        out.assign(vec4(
          height.mul(lying).mul(bare),
          tone.mul(bare),
          film,
          litter.mul(lying).mul(float(1).sub(scum)).sub(scum).mul(bare),
        ))
      })
    })
    return out
  })()
}
