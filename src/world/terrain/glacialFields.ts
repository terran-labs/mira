import { hash2, smoothstep } from './noise'

/** The existing ice recipe. The Alpine Moon keeps its separate look. */
export const LOOK_GLACIAL = 4

export const GLACIAL_FIELD = {
  tau: 2 * Math.PI,
  flowBend: 0.58,
  tongueBend: 0.44,
  tongueWeight: 0.40,
  flowWeight: 0.14,
  edgeStart: -0.07,
  edgeEnd: 0.11,
} as const

export type GlacialFieldPhases = readonly [number, number, number]

/** Derive the visual phases once from the terrain seed, never from its name or room. */
export function glacialFieldPhases(seed: number): GlacialFieldPhases {
  const phase = (stream: number) => Math.fround(hash2(seed, stream, 0x676c6163) * (GLACIAL_FIELD.tau / 0x100000000))
  return [phase(0), phase(1), phase(2)]
}

/**
 * Glacier coverage from world metres. Integer harmonics make both tile seams continuous.
 * Broad basins join into ice fields, with curved tongues extending into the lunar ground.
 * A rendered surface can mask these fields by depth or infrastructure without changing terrain.
 */
export function sampleGlacialField(x: number, z: number, size: number, phases: GlacialFieldPhases): number {
  const u = x / size
  const v = z / size
  const { tau, flowBend, tongueBend, tongueWeight, flowWeight, edgeStart, edgeEnd } = GLACIAL_FIELD
  const flow = Math.sin(tau * (u + v) + phases[0])
  const basin = Math.cos(tau * (u - v) + phases[1] + flowBend * flow)
  const tongue = Math.sin(tau * (2 * u + v) + phases[2] + tongueBend * basin)
  return smoothstep(edgeStart, edgeEnd, basin + tongueWeight * tongue + flowWeight * flow)
}
