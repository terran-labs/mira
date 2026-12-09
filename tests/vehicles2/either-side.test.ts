// An opaque part builds the same shader drawn front-sided or double-sided (skins/bothSides.ts
// oneProgramEitherSide): pairs such as the gecko cape and Cyber's wheel rotors, or the jet's
// nozzles and the torpedo's duct fans, then share one 58 to 65 KB module. Bugs it catches: the
// two sides building different text again, the double-sided normal losing its flip on back
// faces, or the helper touching a part with a normal of its own, a see-through one or a flat one.
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { normalViewGeometry } from 'three/tsl'
import { eitherSideNormal, oneProgramEitherSide } from '../../src/vehicles/skins/bothSides'

type Built = { camera: T.Camera; scene: T.Scene; lightsNode: T.LightsNode; build(): void; fragmentShader: string; vertexShader: string }

function shaders(material: T.Material, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder = T.WGSLNodeBuilder): string {
  const mesh = new T.Mesh(new T.BoxGeometry(), material)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    const sun = new T.DirectionalLight()
    b.camera = new T.PerspectiveCamera(); b.scene = new T.Scene().add(sun); b.lightsNode = new T.LightsNode().setLights([sun])
    b.build()
    return b.vertexShader + '\n' + b.fragmentShader
  } finally { mesh.geometry.dispose() }
}

const pair = (make: (side: T.Side) => T.Material) => [make(T.FrontSide), make(T.DoubleSide)]

it('builds one shader for the front-sided and double-sided versions of an opaque part', () => {
  const kinds: ((side: T.Side) => T.Material)[] = [
    side => new T.MeshStandardNodeMaterial({ side, roughness: .4, metalness: .8 }),
    side => new T.MeshPhysicalNodeMaterial({ side, roughness: .3, clearcoat: 1, clearcoatRoughness: .05 }),
  ]
  for (const make of kinds) {
    const [front, double] = pair(make)
    // Without it the two differ (the control: the test can tell them apart).
    expect(shaders(front)).not.toBe(shaders(double))
    oneProgramEitherSide(front); oneProgramEitherSide(double)
    const f = shaders(front)
    expect(f).toBe(shaders(double))
    // The normal is three's double-sided one: flipped on back faces by the pixel's facing.
    expect(f).toContain('normalViewGeometry * vec3<f32>( ( ( f32( isFront ) * 2.0 ) - 1.0 ) )')
    const [gf, gd] = pair(make)
    oneProgramEitherSide(gf); oneProgramEitherSide(gd)
    expect(shaders(gf, T.GLSLNodeBuilder)).toBe(shaders(gd, T.GLSLNodeBuilder))
  }
})

it('builds one shader for a part whose relief starts from the shared normal', () => {
  const [front, double] = pair(side => new T.MeshStandardNodeMaterial({ side }))
  for (const m of [front, double] as T.MeshStandardNodeMaterial[]) m.normalNode = eitherSideNormal.add(normalViewGeometry.mul(.1)).normalize()
  expect(shaders(front)).toBe(shaders(double))
})

it('leaves alone a see-through, flat, back-sided or self-normalled part', () => {
  const glass = new T.MeshStandardNodeMaterial({ transparent: true, side: T.DoubleSide })
  const flat = new T.MeshStandardNodeMaterial({ flatShading: true })
  const back = new T.MeshStandardNodeMaterial({ side: T.BackSide })
  for (const m of [glass, flat, back]) { oneProgramEitherSide(m); expect(m.normalNode).toBeNull() }
  const own = new T.MeshStandardNodeMaterial(), bump = own.normalNode = normalViewGeometry.normalize()
  oneProgramEitherSide(own)
  expect(own.normalNode).toBe(bump)
})
