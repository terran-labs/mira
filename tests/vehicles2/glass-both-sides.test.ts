// A see-through double-sided part (Omega's and Cyber's cabin glass) builds one shader for both
// of the passes three draws it in (skins/bothSides.ts). Bugs it catches: the back pass building
// its own shader again (a 50 to 63 KB copy on a cold entry), or the normal losing its flip on
// back faces (the glass lit from the wrong side from inside).
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { normalViewGeometry } from 'three/tsl'
import { oneProgramBothSides } from '../../src/vehicles/skins/bothSides'

type Built = { camera: T.Camera; scene: T.Scene; lightsNode: T.LightsNode; build(): void; fragmentShader: string }

/** The fragment shader of `material` drawn with `side` (as three sets it for each pass). */
function fragment(material: T.Material, side: T.Side, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder = T.WGSLNodeBuilder): string {
  const node = material instanceof T.NodeMaterial ? material : (() => {
    const m = material instanceof T.MeshPhysicalMaterial ? new T.MeshPhysicalNodeMaterial() : new T.MeshStandardNodeMaterial()
    for (const key in material) (m as unknown as Record<string, unknown>)[key] = (material as unknown as Record<string, unknown>)[key]
    return m
  })()
  const mesh = new T.Mesh(new T.BoxGeometry(), node)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const before = node.side
  node.side = side
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    const sun = new T.DirectionalLight()
    b.camera = new T.PerspectiveCamera(); b.scene = new T.Scene().add(sun); b.lightsNode = new T.LightsNode().setLights([sun])
    b.build()
    return b.fragmentShader
  } finally { node.side = before; mesh.geometry.dispose() }
}

const glasses = () => [
  // Omega's (craftKit.ts craftMaterial with opacity and doubleSided).
  new T.MeshStandardMaterial({ color: 0x030508, roughness: 0.04, metalness: 0.16, transparent: true, opacity: 0.86, depthWrite: false, side: T.DoubleSide }),
  // Cyber's (CyberSkin.ts cyber-glass).
  new T.MeshPhysicalMaterial({ color: 0x030508, roughness: 0.04, metalness: 0.16, clearcoat: 1, clearcoatRoughness: 0.02, ior: 1.52, transparent: true, opacity: 0.88, depthWrite: false, side: T.DoubleSide }),
]

it('builds the back and front passes of a see-through double-sided part as one shader', () => {
  for (const glass of glasses()) {
    // Without it, the two passes differ (the control: the test can tell them apart).
    expect(fragment(glass, T.BackSide)).not.toBe(fragment(glass, T.FrontSide))
    oneProgramBothSides(glass)
    const back = fragment(glass, T.BackSide), front = fragment(glass, T.FrontSide)
    expect(back).toBe(front)
    // The flip is the pixel's facing, not a literal: -1 on a back face, 1 on a front face.
    expect(back).toContain('front_facing')
    expect(back).not.toMatch(/normalViewGeometry \* vec3<f32>\( -1\.0 \)/)
  }
})

it('leaves alone what three draws in one pass, and a part with a normal of its own', () => {
  const opaque = new T.MeshStandardMaterial({ side: T.DoubleSide })
  const single = new T.MeshStandardMaterial({ transparent: true, side: T.DoubleSide }); single.forceSinglePass = true
  const front = new T.MeshStandardMaterial({ transparent: true })
  for (const m of [opaque, single, front]) { oneProgramBothSides(m); expect((m as unknown as { normalNode?: unknown }).normalNode).toBeUndefined() }
  const own = new T.MeshStandardNodeMaterial({ transparent: true, side: T.DoubleSide }), bump = own.normalNode = normalViewGeometry.normalize()
  oneProgramBothSides(own)
  expect(own.normalNode).toBe(bump)
})

it('builds for WebGL 2 as well', () => {
  const glass = glasses()[0]
  oneProgramBothSides(glass)
  const glsl = fragment(glass, T.BackSide, T.GLSLNodeBuilder)
  expect(glsl).toContain('gl_FrontFacing')
  expect(glsl).toBe(fragment(glass, T.FrontSide, T.GLSLNodeBuilder))
})
