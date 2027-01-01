/** Shared by the Rift colony and the vehicle drawing exhibit in the lab. */
import * as THREE from 'three/webgpu'
import { abs, cameraPosition, cos, cross, float, length, mix, normalize, positionGeometry, sin, smoothstep, step, vec3 } from 'three/tsl'
import { applyCurve } from '../curve'
import { murmurBirdSize } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Birds shrink to nothing between these distances from the camera, metres. */
const NEAR_FROM = 5, NEAR_TO = 20
/**
 * With fewer birds than this each is drawn wider, up to `WIDEST` times, so a drawing is about as
 * dark on a phone as on a desktop.
 */
const FULL_FLOCK = 4000, WIDEST = 1.9
/**
 * A bird on station spreads its wings and tail: this much wider, and this long for its span against
 * `SLIM` in flight. Outlines must be a few pixels deep. The temporal upscaler (src/fx/post/TAAUNode.ts)
 * takes the flock for sky, and as the driver turns it mixes any thinner line away with the sky beside it.
 */
const SPREAD = 1.4, BROAD = 0.8, SLIM = 0.55
/** The flock is drawn out to this distance, metres, shrinking over the last fifth. */
const FAR = 900

export function wingspan(count: number): number {
  return murmurBirdSize.value * Math.min(WIDEST, Math.max(1, (FULL_FLOCK / Math.max(1, count)) ** .4))
}

export function birdGeometry(): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry()
  // One bird: two triangles hinged on its spine. x is across the wings, z along the body.
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    0, 0, 0.5, 0, 0, -0.35, -1, 0, -0.1,
    0, 0, 0.5, 1, 0, -0.1, 0, 0, -0.35,
  ]), 3))
  return g
}

export function setWings(mat: THREE.MeshBasicNodeMaterial, at: N, heading: N, held: N,
  phase: N, flap: N, width: N, scale: N): void {
  const forward: N = normalize(heading)
  const right: N = normalize(cross(forward, vec3(0, 1, 0)).add(vec3(0, 0, 1e-4)))
  const up: N = cross(right, forward)
  // Holding its station a bird rears up on its wings. Level, a flock ahead of the driver would show
  // them nothing but wing edges.
  const rear = held.mul(phase.mul(0.5).add(0.65))
  const nose: N = forward.mul(cos(rear)).add(up.mul(sin(rear)))
  const top: N = up.mul(cos(rear)).sub(forward.mul(sin(rear)))

  const beat = sin(mix((flap as N).x, (flap as N).y, step(0.5, phase)).add(phase.mul(7.3)).mul(Math.PI * 2))
  const span: N = (width as N).mul(mix(1, (scale as N).mul(SPREAD), held)), own: N = positionGeometry
  const wing = right.mul(own.x.mul(span).mul(0.5))
    .add(nose.mul(own.z.mul(span).mul(mix(SLIM, BROAD, held))))
    .add(top.mul(abs(own.x).mul(beat).mul(span).mul(0.3)))

  const away = length(at.sub(cameraPosition))
  const shown = smoothstep(NEAR_FROM, NEAR_TO, away).mul(float(1).sub(smoothstep(FAR * 0.8, FAR, away)))
  mat.positionNode = at.add(wing.mul(shown))

  // A dark bird against the sky, its wingtips a shade lighter than its body.
  const feather = mix(vec3(0.05, 0.045, 0.045), vec3(0.11, 0.095, 0.085), abs(own.x))
  // The scene's fog node puts the shared air on it, as on every opaque world mesh.
  mat.colorNode = feather
  applyCurve(mat)
}
