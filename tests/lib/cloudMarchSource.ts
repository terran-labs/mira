/** The cloud march's own shader source, for tests of what is built into it (issue 1053). */
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'

/** How many texture reads a shader's source holds. */
export const shaderReads = (src: string): number => (src.match(/\b(textureSampleLevel|textureSample|textureLoad|textureLod|texelFetch|texture)\s*\(/g) ?? []).length

/** The sky's haze as the game hands it to the march (AlienSkyMesh.haze): without it the march leaves its haze out. */
const hazeInput = () => {
  const n = (v: number) => uniform(v), v3 = () => uniform(new THREE.Vector3(1, 1, 1))
  return {
    strength: n(1), density: n(0.0004), height: n(40), aerialDensity: n(0.0001), aerialHeight: n(1600), camDensity: n(0.0004), camAerialDensity: n(0.0001), curvedK: n(0), aerialCurvedK: n(0), uniformDensity: n(0),
    camAbove: n(2), invR: n(0), mid: v3(), toward: v3(), side: v3(), away: v3(), towardDelta: v3(), awayDelta: v3(), sunXZ: uniform(new THREE.Vector2(1, 0)), lobe: n(4), tint: v3(), tintNorm: v3(), tintAmount: n(0),
  }
}

/** A number the march works out once a frame, and what works it out. */
export interface FrameValue { value: unknown; update(frame: { renderId: number }): void }

/**
 * The cloud march as Cinematic builds it, through three's own shader builder. `clouds` adds to what the world tells the march.
 * That object is handed back, for a test to change as the game does, with the numbers the march reads anew each frame.
 */
export function marchSource(Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, f16: boolean, options: { airFloor?: boolean; skySun?: boolean; groundLight?: boolean; shape?: number; softEdge?: boolean; steps?: number } = {}, clouds: Record<string, unknown> = {}): { vertex: string; fragment: string; clouds: Record<string, unknown>; perFrame: FrameValue[] } {
  const camera = { projInv: uniform(new THREE.Matrix4()), camWorld: uniform(new THREE.Matrix4()), camPos: uniform(new THREE.Vector3(0, 6, 0)) }
  const source = {
    sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(), sunColor: new THREE.Color(1, 0.98, 0.95), horizonColor: new THREE.Color(0.5, 0.7, 0.95),
    clouds: { coverage: 0.2, density: 0.16, atmosphere: 1, scale: 0.00017, elevation: 0.8, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, look: 2, haze: hazeInput(), ...clouds } as Record<string, unknown>,
  }
  const volume = cloudVolumeStrata(texture(new THREE.DepthTexture(2, 2)), camera as never, source as never, { scale: 0.5, steps: 24, lightTaps: 3, look: 2, adaptive: true, ...options }) as unknown as { node: THREE.Node }
  const material = new THREE.MeshBasicNodeMaterial()
  material.fragmentNode = volume.node
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const b = new Builder(mesh, renderer) as unknown as { scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; vertexShader: string; fragmentShader: string; updateNodes: FrameValue[] }
  b.scene = new THREE.Scene(); b.scene.add(mesh); b.camera = new THREE.PerspectiveCamera(); b.lightsNode = new THREE.LightsNode().setLights([new THREE.HemisphereLight()])
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader, clouds: source.clouds, perFrame: b.updateNodes }
}
