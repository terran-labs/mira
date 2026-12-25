/**
 * Several noise readings from one copy of the noise (#819). A driver writes a shader's helpers out again
 * at every call, so nine readings round a cave's mouth were nine noises to compile: on a Pixel, a second
 * more before a player could drive. Here one loop takes them in turn. Its length is a uniform, so no
 * compiler can know it and write the loop out again. The readings are the same numbers either way.
 *
 * Call it inside a shader function, under the condition that needs the readings.
 */
import { Loop, array, renderGroup, select, uniform, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'

type N = any // TSL node

/** The noise at `point * scale + plus`, moved in x and z by `sway` times the first reading. */
export interface Reading {
  scale: readonly [x: number, y: number, z: number]
  plus?: readonly [x: number, y: number, z: number]
  sway?: readonly [x: number, z: number]
}

const lengths = new Map<number, N>()
const lengthOf = (count: number): N => {
  let u = lengths.get(count)
  if (!u) lengths.set(count, u = uniform(count, 'int').setGroup(renderGroup))
  return u
}

/** The readings at `p`, in order. */
export function noiseInTurn(p: N, readings: readonly Reading[], noise: (p: N) => N = fastNoise3): N[] {
  const scales: N = array(readings.map(r => vec4(...r.scale, r.sway?.[0] ?? 0))).toConst()
  const shifts: N = array(readings.map(r => vec4(...(r.plus ?? [0, 0, 0]), r.sway?.[1] ?? 0))).toConst()
  const kept: N[] = Array.from({ length: Math.ceil(readings.length / 4) }, () => vec4(0).toVar())
  const swayed = readings.some(r => r.sway)
  Loop({ start: 0, end: lengthOf(readings.length), type: 'int', condition: '<', name: 'turn' } as never, ({ turn }: N) => {
    const scale: N = scales.element(turn).toConst(), shift: N = shifts.element(turn).toConst(), first = kept[0].x
    const at = p.mul(scale.xyz).add(shift.xyz)
    const n: N = noise(swayed ? at.add(vec3(scale.w.mul(first), 0, shift.w.mul(first))) : at).toConst()
    kept.forEach((v, k) => v.addAssign(vec4(...[0, 1, 2, 3].map(j => select(turn.equal(k * 4 + j), n, 0)) as [N, N, N, N])))
  })
  return readings.map((_, i) => kept[i >> 2][['x', 'y', 'z', 'w'][i & 3]])
}
