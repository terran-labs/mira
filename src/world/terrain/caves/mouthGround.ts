/**
 * The floor of a cave's mouth on the green worlds (#1842): damp soil with gravel and stones in it, from the edge inwards.
 * The hill's turf used to run down into every cave as a bright lawn and stop there in a straight line.
 *
 * The hill's material draws it on a cave's lip (material.ts) and the cave's stone goes on with it (`groundColourPair`), both
 * from the same place on the ground, so nothing marks where the one mesh ends. It reads no texture: the packs are not bound
 * to the stone. One loop over the four stones nearest to a point, for stones and again for gravel, and only on a mouth's floor.
 */
import { Fn, Loop, dot, float, floor, fract, int, mix, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { LOOK_ALPINE } from '../settings'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Worlds whose open ground is turf, moss or meadow: Alpine, the Archipelago and Mire. */
const GREEN_LOOKS: readonly number[] = [LOOK_ALPINE, 3, 8]
export const greenLook = (look: number): boolean => GREEN_LOOKS.includes(Math.round(look))

export const MOUTH_GROUND = {
  /** Metres under the hill at which turf begins to thin and at which none is left, and how far two fields of noise move that. */
  from: 0.35, bare: 3.2, wander: 1.5, ragged: 0.7,
  /** The floor's slope, as the normal's y: soil lies on it from `steep` up, and covers it from `level` up. */
  steep: 0.46, level: 0.8,
  /** Cells of stones and of gravel, metres. */
  stone: 0.42, gravel: 0.12,
  roughness: 0.84,
  /** The rock of the edge: moss thins out over these metres under the hill, and the cave's own fresh stone comes in over those. */
  moss: [0.2, 2.6], fresh: [1.6, 4.2],
} as const

/** How far a mouth's rock has turned from its hill's weathered rock into fresh stone, `under` metres below the uncut hill. */
export const mouthFresh = (under: N, mid: N, fine: N): N =>
  smoothstep(MOUTH_GROUND.fresh[0], MOUTH_GROUND.fresh[1], float(under).add(float(mid).mul(0.9)).add(float(fine).mul(0.5)))

/** The steep rock of a mouth's edge, `rock`, with the moss that creeps over it from the turf. `up` is its slope, as the normal's y.
 * It starts from nothing at the edge itself, where the hill's own mesh ends, and only darkens the rock: a colour of its own drew that edge. */
export const mouthMoss = (rock: N, under: N, up: N, mid: N, fine: N): N => {
  const share = float(1).sub(smoothstep(MOUTH_GROUND.moss[0], MOUTH_GROUND.moss[1], float(under).add(float(mid).mul(1.3)).add(float(fine).mul(0.8))))
    .mul(float(1).sub(smoothstep(0.55, 0.8, up))).mul(smoothstep(0, 0.9, float(under).add(float(fine).mul(0.3))))
  return mix(vec3(rock), vec3(rock).mul(vec3(0.5, 0.62, 0.3)), share.mul(0.85))
}

/** How much of the ground is bare soil, 0 to 1, `under` metres below the uncut hill. `mid` and `fine` are the land's own noise. */
export function mouthSoil(under: N, up: N, mid: N, fine: N): N {
  const m = MOUTH_GROUND
  return smoothstep(m.from, m.bare, float(under).add(float(mid).mul(m.wander)).add(float(fine).mul(m.ragged)))
    .mul(smoothstep(0, m.from, under)).mul(smoothstep(m.steep, m.level, float(up).add(float(fine).mul(0.12))))
}

/** Stones in cells of 1: how high the nearest one stands here (1 its top, 0 its edge, below 0 bare soil), its tone, and its lean. */
const stones = Fn(([at]: [N]) => {
  const low = floor(at.sub(0.5)).toVar(), best = vec4(-1, 0.5, 0, 0).toVar()
  Loop({ start: int(0), end: int(4), type: 'int', condition: '<' }, ({ i }: { i: N }) => {
    const cell = low.add(vec2(i.mod(int(2)).toFloat(), i.div(int(2)).toFloat())).toVar()
    const h = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.103, 0.0973))).toVar()
    h.addAssign(dot(h, h.yzx.add(33.33)))
    const r = fract(h.xxy.add(h.yzz).mul(h.zyx)).toVar()
    const d = at.sub(cell).sub(0.5).sub(r.xy.sub(0.5).mul(0.5)).div(r.z.mul(r.z).mul(0.34).add(0.14)).toVar()
    // Broken stone, not marbles: each is longer one way.
    const k = float(1).sub(dot(d, d.mul(vec2(r.y.mul(0.9).add(0.7), r.x.mul(0.9).add(0.7))))).toVar()
    best.assign(k.greaterThan(best.x).select(vec4(k, fract(r.x.mul(7.3).add(r.z.mul(3.1))), d), best))
  })
  return best
}, { name: 'mouthStones', type: 'vec4', inputs: [{ name: 'at', type: 'vec2' }] } as never) as unknown as (at: N) => N

/**
 * The bare floor at `at` (flat metres): its colour, and with `leans` in w how its stones lean (`mouthLean`).
 * `foot` is a pixel's width on the ground; stones finer than that give way to their mean tone.
 * A phone draws the stones alone, with the gravel's mean tone in the soil (`stonesOnly`), and only the mesh that lights the stones asks for `leans`.
 */
export const mouthGround = (at: N, foot: N, mid: N, fine: N, rockDark: N, rockLight: N, { stonesOnly, leans }: { stonesOnly: boolean; leans: boolean }): N => {
  const m = MOUTH_GROUND, dark = vec3(rockDark), light = vec3(rockLight)
  // Earth is the rock worn fine, browner and, in here, damp: darkest in the hollows where water stands.
  const dry = smoothstep(-0.45, 0.4, float(mid)).toVar()
  const out = mix(vec3(dot(dark, vec3(0.2126, 0.7152, 0.0722))), dark, 0.5).mul(vec3(1.12, 0.9, 0.68))
    .mul(mix(float(0.34), float(0.66), dry)).mul(float(fine).mul(0.3).add(1)).toVar()
  const lean = leans ? vec2(0).toVar() : null
  const lay = (size: number, share: N, strength: number, turn: number) => {
    const s = stones(vec2(at.x.add(at.z.mul(turn)), at.z.sub(at.x.mul(turn))).mul(1 / size)).toVar()
    const seen = float(1).sub(smoothstep(0.22, 0.7, float(foot).mul(1 / size))).toVar()
    const lies = float(s.y).lessThan(share).select(float(1), float(0)).toVar()
    const on = smoothstep(0, 0.22, s.x).mul(lies).toVar()
    // Dusty and damp like the soil they lie in: with the rock's full tone they read as white crumbs from ten metres off.
    const stone = mix(dark, light, fract(s.y.mul(13.7)).mul(0.45)).mul(mix(float(0.44), float(0.72), dry)).toVar()
    // The soil is darkest right round a stone, where it holds the damp and no light comes.
    const shade = mix(float(1), float(0.55), lies.mul(smoothstep(-0.9, 0, s.x)).mul(float(1).sub(on)))
    const close = mix(out.mul(shade), stone.mul(smoothstep(-0.1, 0.7, s.x).mul(0.45).add(0.6)), on)
    out.assign(mix(mix(out, stone, float(share).mul(0.3)), close, seen))
    lean?.addAssign(s.zw.mul(on).mul(seen).mul(strength))
  }
  if (stonesOnly) out.assign(mix(out, mix(dark, light, 0.22).mul(0.58), 0.16))
  else lay(m.gravel, smoothstep(-0.5, 0.45, float(fine).mul(0.6).add(float(mid).mul(0.5))).mul(0.75).add(0.15).toVar(), 0.42, 0.37)
  lay(m.stone, smoothstep(-0.2, 0.6, float(mid).add(float(fine).mul(0.3))).mul(0.5).add(0.1).toVar(), 0.6, -0.21)
  if (!lean) return vec4(out, 0)
  const l = lean.mul(0.25).add(0.5).clamp(0, 0.996)
  return vec4(out, l.x.mul(255).floor().add(l.y))
}

/** How the stones of `mouthGround` lean: what to add to the normal's x and z. */
export const mouthLean = (ground: N): N => vec2(ground.w.floor().div(255), ground.w.fract()).sub(0.5).mul(4)
