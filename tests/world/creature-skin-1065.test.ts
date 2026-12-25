/**
 * The shared rig layer (#1065) on a made up animal: a long body on four legs with a neck, a head and a horn,
 * and nothing about it copied from a real one. What must stay true for every animal built over it.
 */
import { float, vec3 } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Chain, LEDGE, carryHead, limitTurn, mouthToGround, placeOf, standsOn } from '../../src/world/creatures/chain'
import { followGaze } from '../../src/world/creatures/gaze'
import type { CreatureMember, LegSpec, SpeciesSpec } from '../../src/world/creatures/plan'
import { newCreaturePose, type CreaturePose } from '../../src/world/creatures/pose'
import { TREAD_LIMIT, applyCreatureLegs, applyCreaturePose, padTurn, solveLimb, standLeg, type CreatureRig, type LegJoints, type LimbSpec } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { evenSky, groundLightAtNight } from '../../src/world/creatures/worldFauna/coatLight'
import { Sculpt, joint, materials, randomStream, type Coat, type Socket } from '../../src/world/creatures/worldFauna/sculpt'
import { fixed, skinPlacer, strand, type Link } from '../../src/world/creatures/worldFauna/skin'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { LAMP_DARK_GAIN_MAX, lampsAsPainted } from '../../src/vehicles/effects/lampDarkGround'
import { NIGHT_SKY_DIR_Y, STARLIGHT_KEY_SHARE } from '../../src/world/sky/starlightNight'
import { zoneSnowLine, zoneSnowOn } from '../../src/world/terrain/elevationZonesShader'
import { brightnessAt, groundBrightness, setGroundShade, shadeBlue, snowFrom } from '../../src/world/terrain/snowShade'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sumOf } from '../lib/shaderSum'

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z)
const leg = (x: number, z: number, fore: boolean): LegSpec =>
  ({ hipX: x, hipY: .7, hipZ: z, footX: x, footZ: z, upper: .27, lower: .26, cannon: .2, ankle: .06, fore })
const LEGS = [leg(.3, .1, true), leg(.3, -.1, true), leg(-.3, .1, false), leg(-.3, -.1, false)]
const gait = { phases: [0, .25, .5, .75], duty: .7, stride: .6, speed: 1, lift: .1, bob: 0, bobRate: 1, rock: 0, ramp: .5 }
const SPECIES: SpeciesSpec = { legs: LEGS, radius: .6, walk: gait, fast: gait, turnRadius: 1, hurryOver: 4 }
const member = { spec: { species: SPECIES, scale: 1, lag: 0, side: 0 }, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: 1 } as unknown as CreatureMember

/** Neck joints up a slanting line from the chest, and how far through the skin each hands over. */
const LIMIT = 1.1
const NECK = [V(.4, .8), V(.5, .9), V(.6, 1), V(.7, 1.1)]

function animal(ctx: Coat, scene: THREE.Object3D, name = 'Made up animal', chained = true) {
  const root = joint(scene, name), trunk = joint(root, 'Trunk', 0, .7)
  const pelvis = joint(trunk, 'Pelvis', -.3), chest = joint(pelvis, 'Chest', .5)
  const neck = [joint(chest, 'Neck 1', .2, .1), ...[2, 3].map(n => new THREE.Group())] as THREE.Group[]
  for (const n of [1, 2]) { neck[n].name = `Neck ${n + 1}`; neck[n].position.set(.1, .1, 0); neck[n - 1].add(neck[n]) }
  const head = joint(neck[2], 'Head', .1, .1)
  const link = (bone: THREE.Object3D, at: THREE.Vector3, way: THREE.Vector3, soft = .08): Link => ({ bone, at, way, soft })
  const back = strand(root, pelvis, [link(chest, V(0, .7), V(1, 0), .2), ...neck.map((bone, i) => link(bone, NECK[i], V(1, 1))), link(head, NECK[3], V(1, 1), .05)])
  const body = new Sculpt(ctx, root, 'Body', false, back)
  body.loft([[-.5, .7, 0, .02], [-.4, .7, 0, .2], [-.1, .7, 0, .22], [.2, .72, 0, .22], [.4, .8, 0, .18], [.55, .95, 0, .12],
    [.7, 1.1, 0, .1], [.8, 1.15, 0, .08], [.9, 1.12, 0, .02]], 0x998877, { rings: 14, steps: 4, shag: .05, shagDensity: 120 })
  body.over(fixed(root, head)).loft([[.7, 1.15, 0, .02], [.68, 1.4, 0, .004]], 0x332211, { rings: 6, steps: 1 })
  body.finish()
  const legs = LEGS.map((spec): LegJoints => {
    const [upper, lower, cannon, foot] = ['Upper', 'Lower', 'Cannon', 'Foot'].map(each => joint(root, each))
    const girdle = spec.fore ? chest : pelvis
    const bones = { upper, lower, cannon, foot }
    standLeg(bones, spec)
    const down = V(0, -1), hold = strand(root, back, [link(upper, V(0, .66), down, .1), link(lower, lower.position.clone(), down, .05),
      link(cannon, cannon.position.clone(), down, .04), link(foot, V(0, spec.ankle), down, .02)])
    const limb = new Sculpt(ctx, root, 'Leg', false, hold)
    limb.loft([[spec.hipX, .75, spec.hipZ, .06], [spec.hipX, .5, spec.hipZ, .06], [spec.hipX, .25, spec.hipZ, .04], [spec.hipX, 0, spec.hipZ, .04]],
      0x887766, { rings: 8, steps: 6, coat: .03 })
    limb.finish()
    if (chained) { root.updateWorldMatrix(false, true); girdle.attach(upper); upper.attach(lower); lower.attach(cannon); cannon.attach(foot) }
    return bones
  })
  // A rigid part of the old kind in the same skeleton.
  const bell = new Sculpt(ctx, chest, 'Bell')
  bell.oval([.1, -.25, 0], [.04, .04, .04], 0xffcc66)
  const plain = bell.finish()
  const rig: CreatureRig = { root, trunk, legs, fold: [1, .5] }
  return { root, trunk, pelvis, chest, neck, head, legs, rig, plain, run: new Chain(neck, head, [LIMIT, LIMIT, LIMIT], [.3, .35, .35]) }
}

const palette = materials(false), scene = new THREE.Group(), batch = new FaunaBatch()
const coat: Coat = { mobile: false, batch, palette, random: randomStream(7) }
let one: ReturnType<typeof animal>, first: Float32Array[]
const meshesOf = (name: string) => (scene.children as THREE.SkinnedMesh[]).filter(m => m.isSkinnedMesh && m.name.startsWith(`${name},`))
function skinOf(name: string): Float32Array[] {
  scene.updateMatrixWorld(true)
  return meshesOf(name).map(mesh => {
    const placed = skinPlacer(mesh, new THREE.Matrix4()), v = new THREE.Vector3(), out = new Float32Array(mesh.geometry.attributes.position.count * 3)
    for (let i = 0; i < out.length / 3; i++) placed(i, v).toArray(out, i * 3)
    return out
  })
}
const rest = () => { one.run.spread(0, 0); one.head.quaternion.identity(); one.pelvis.rotation.set(0, 0, 0); one.chest.rotation.set(0, 0, 0); scene.updateMatrixWorld(true) }

beforeAll(() => {
  one = animal(coat, scene)
  const twin = () => batch.alike(animal, () => animal({ ...coat, random: randomStream(9) }, scene, 'Twin'))
  twin()
  twin().root.position.set(0, 0, 3)
  batch.build(scene, palette.fur, palette.polished, false, undefined, 24)
  first = skinOf('Made up animal')
})
afterAll(() => { batch.dispose(); palette.dispose() })

describe('one skin over several bones', () => {
  it('gives every vertex real bones and weights that add up to one, on every level', () => {
    for (const mesh of meshesOf('Made up animal')) {
      const { skinIndex, skinWeight, position } = mesh.geometry.attributes
      let shared = 0
      for (let i = 0; i < position.count; i++) {
        let sum = 0, used = 0
        for (let k = 0; k < 4; k++) {
          const weight = skinWeight.getComponent(i, k)
          expect(weight).toBeGreaterThanOrEqual(0)
          if (weight) { used++; expect(mesh.skeleton.bones[skinIndex.getComponent(i, k)]).toBeDefined() }
          sum += weight
        }
        expect(sum).toBeCloseTo(1, 5)
        if (used > 1) shared++
      }
      expect(shared / position.count).toBeGreaterThan(.2)
    }
  })

  it('is placed off the screen exactly as the shader places it', () => {
    one.run.spread(.4, -1)
    scene.updateMatrixWorld(true)
    const p = new THREE.Vector3(), q = new THREE.Vector3()
    for (const mesh of meshesOf('Made up animal')) {
      const placed = skinPlacer(mesh, new THREE.Matrix4()), { position } = mesh.geometry.attributes
      for (let i = 0; i < position.count; i += 11) {
        mesh.applyBoneTransform(i, q.fromBufferAttribute(position as THREE.BufferAttribute, i))
        expect(placed(i, p).distanceTo(q)).toBeLessThan(1e-6)
      }
    }
    rest()
  })

  it('leaves the skin where it was sculpted while the joints rest', () => {
    for (const mesh of meshesOf('Made up animal')) {
      const placed = skinPlacer(mesh, new THREE.Matrix4()), v = new THREE.Vector3(), { position, skinIndex } = mesh.geometry.attributes
      for (let i = 0; i < position.count; i++) {
        // The bell is sculpted in its own frame; everything else stands in the animal's.
        if (mesh.skeleton.bones[skinIndex.getX(i)] === one.plain) continue
        expect(placed(i, v).distanceTo(new THREE.Vector3().fromBufferAttribute(position as THREE.BufferAttribute, i))).toBeLessThan(1e-5)
      }
    }
  })

  it('keeps its thickness and has no tear when the neck folds right down', () => {
    one.run.spread(0, -1.7)
    const bent = skinOf('Made up animal')[0], mesh = meshesOf('Made up animal')[0], still = first[0], index = mesh.geometry.index!
    const edge = (at: Float32Array, a: number, b: number) => Math.hypot(at[3 * a] - at[3 * b], at[3 * a + 1] - at[3 * b + 1], at[3 * a + 2] - at[3 * b + 2])
    let most = 0
    for (let i = 0; i < index.count; i += 3) for (let k = 0; k < 3; k++) {
      const a = index.getX(i + k), b = index.getX(i + (k + 1) % 3), was = edge(still, a, b)
      if (was > .004) most = Math.max(most, edge(bent, a, b) / was)
    }
    // Skin on the outside of a bend stretches. A tear is an edge many times its length.
    expect(most).toBeLessThan(4)
    // Across the bend, which no joint turns about, the neck is as wide as it was.
    const wide = (at: Float32Array) => {
      let z = 0
      for (let i = 0; i < still.length; i += 3) if (still[i] > .5 && still[i] < .7 && still[i + 1] > .9) z = Math.max(z, Math.abs(at[i + 2]))
      return z
    }
    expect(wide(bent)).toBeGreaterThan(.95 * wide(still))
    rest()
  })

  it('moves a hair with the skin it grows from', () => {
    one.run.spread(.5, -1.2)
    const bent = skinOf('Made up animal')[0], still = first[0]
    // The body's hairs stand within a hair's length of its skin at rest, and must when it bends.
    const mesh = meshesOf('Made up animal')[0], skinIndex = mesh.geometry.attributes.skinIndex
    const skin = 15 * 33, apart = (at: Float32Array, i: number, j: number) => Math.hypot(at[i] - at[j], at[i + 1] - at[j + 1], at[i + 2] - at[j + 2])
    let hairs = 0
    for (let i = skin * 3; i < still.length; i += 3 * 2) {
      let root = 0
      for (let j = 0; j < skin * 3; j += 3) if (apart(still, i, j) < apart(still, i, root)) root = j
      if (still[i + 1] < .9 || apart(still, i, root) > .04) continue
      hairs++
      expect(apart(bent, i, root)).toBeLessThan(.08)
    }
    expect(hairs).toBeGreaterThan(50)
    expect(skinIndex.count).toBeGreaterThan(skin)
    rest()
  })

  it('draws an animal of the same shape over its own joints with the same meshes', () => {
    const twins = meshesOf('Twin')
    expect(new Set(twins.map(m => m.geometry)).size).toBe(twins.length / 2)
    const a = twins[0], b = twins.find(m => m !== a && m.geometry === a.geometry)!
    scene.updateMatrixWorld(true)
    const p = skinPlacer(a, new THREE.Matrix4())(0, new THREE.Vector3()), q = skinPlacer(b, new THREE.Matrix4())(0, new THREE.Vector3())
    expect(q.z - p.z).toBeCloseTo(3, 5)
    // One bone count for the whole batch, so one pipeline.
    expect(new Set((scene.children as THREE.SkinnedMesh[]).filter(m => m.isSkinnedMesh).map(m => m.skeleton.bones.length)).size).toBe(1)
  })

  it('keeps the whole bent skin inside its Zorb shell', () => {
    const poses = [() => rest(), () => { one.run.spread(0, -1.7) }, () => { one.run.spread(1.4, 0) }]
    const shell = batch.fitEllipsoid(one.root, poses)!
    for (const pose of poses) {
      pose()
      for (const at of skinOf('Made up animal').slice(0, 1)) for (let i = 0; i < at.length; i += 3) {
        expect(((at[i] - shell.offsetX) / shell.rx) ** 2 + ((at[i + 1] - shell.offsetY) / shell.ry) ** 2 + (at[i + 2] / shell.rz) ** 2).toBeLessThanOrEqual(1)
      }
    }
    rest()
  })
})

describe('an animal in the light', () => {
  const block = (material: THREE.Material) => {
    const geometry = new THREE.BoxGeometry()
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(3 * geometry.attributes.position.count).fill(.8), 3))
    return new THREE.Mesh(geometry, material)
  }
  const lit = (material: THREE.Material, Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder) =>
    buildStages(block(material), Builder, [new THREE.DirectionalLight(), new HeadlightSpot(0xffffff, 1, 50)])

  it('has a coat and a gloss that every browser can draw, by sun and by headlight, on desktop and phone', () => {
    for (const mobile of [false, true]) {
      const { fur, polished, dispose } = materials(mobile)
      for (const [name, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) for (const material of [fur, polished]) {
        const { vertex, fragment } = lit(material, Builder)
        expect(shaderScopeErrors(vertex, fragment, name), `${material.name}, ${name}`).toEqual([])
      }
      dispose()
    }
  })

  it('keeps a black pupil black in the headlights that raise dark ground, and never shares its shader with a road', () => {
    const { fur, polished, dispose } = materials(false), ground = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
    // Three makes a program's key from a material's own properties, so the mark is one. `userData` is not read.
    expect(Object.keys(fur)).toContain('lampsAsPainted')
    // The lamps raise what is dark by up to so much, and that shows in the shader of the ground.
    const raised = (material: THREE.Material) => new RegExp(`1\\.0, ${LAMP_DARK_GAIN_MAX}\\.0 \\)`).test(lit(material, THREE.WGSLNodeBuilder).fragment)
    expect(raised(ground)).toBe(true)
    expect(raised(fur)).toBe(false)
    expect(raised(polished)).toBe(false)
    // A copy is lit as its own key says, whichever that is.
    const copy = fur.clone()
    expect(raised(copy)).toBe(!Object.keys(copy).includes('lampsAsPainted'))
    expect(raised(lampsAsPainted(copy))).toBe(false)
    copy.dispose()
    ground.dispose(); dispose()
  })

  // Colours as the screen shows them, 0 to 255, measured in the game on 24 December 2026, and what the rule makes of them in linear light.
  type RGB = [number, number, number]
  const lin = (c: RGB) => new THREE.Color(`rgb(${c.join(',')})`).toArray() as RGB, paint = (hex: number) => new THREE.Color(hex).toArray() as RGB
  const under = (light: RGB, coat: RGB) => light.map((v, i) => v * coat[i]) as RGB
  /** Worlds by the number of their ground (palettes.ts). Alpine is granite country. */
  const FIRE = 0, DESERT = 1, ALPINE = 2, GLACIAL = 4, OBSIDIAN = 5
  const evened = (sky: RGB, coat: RGB, night = 0, look = ALPINE) => sumOf(evenSky(vec3(...sky), vec3(...coat), float(shadeBlue(look, look === ALPINE)), float(night)))
  const light = (c: number[]) => .2126 * c[0] + .7152 * c[1] + .0722 * c[2]
  /** Green against the middle of red and blue, or against the red where that is the larger. */
  const greenness = ([r, g, b]: number[]) => g / Math.sqrt(r * Math.max(r, b))
  const WOOL = paint(0xf3deb7)

  it('leaves no turquoise back and no sage flank on a white animal in shade: it is as green as the snow beside it, and no bluer', () => {
    const snow = ([[104, 110, 117], [84, 90, 98]] as RGB[]).map(lin), green = snow.map(greenness), blue = Math.max(...snow.map(c => c[2] / c[0]))
    for (const seen of [[113, 129, 138], [110, 128, 139], [110, 131, 144], [123, 137, 127], [110, 121, 105], [105, 119, 111]] as RGB[]) {
      const sky = lin(seen), coat = evened(sky, WOOL)
      for (const one of green) expect(Math.abs(greenness(coat) / one - 1), `${seen}, off the snow's green`).toBeLessThan(.03)
      expect(coat[2] / coat[0], `${seen}, blue`).toBeLessThan(blue)
      expect(light(coat) / light(sky), `${seen}, brightness`).toBeCloseTo(1, 3)
    }
  })

  // The sky alone is twice as blue as red on a flank, five times and more on a back with the sun high.
  it.each([2.1, 5, 9.5])('keeps a white animal as blue as the snow of its own world under a sky %s times as blue as red', blue => {
    const sky: RGB = [1, .98 * Math.sqrt(blue), blue]
    for (const [what, coat] of [['white', paint(0xf6f4ee)], ['wool', WOOL]] as const) {
      const lit = under(sky, coat), [grey, open] = [evened(lit, coat), evened(lit, coat, 0, GLACIAL)]
      for (const seen of [grey, open]) { expect(light(seen) / light(lit), `${what}, brightness`).toBeCloseTo(1, 3); expect(greenness(seen), `${what}, green`).toBeLessThan(1) }
      // Alpine's shaded snow is nearly grey, every other world's takes the sky's own blue.
      expect(grey[2] / grey[0], `${what} on Alpine`).toBeLessThan(1.42)
      expect(open[2] / open[0] / (lit[2] / lit[0]), `${what} on Glacial`).toBeCloseTo(1, 3)
    }
  })

  // The sky's light on the Desert, in linear light, on a level back and on a side that leans away from the sun: measured on 24 December 2026.
  it.each([['26', [.3651, .891, 2.0151], [.6324, .8916, 1.5628]], ['40', [.447, 1.2696, 3.2854], [.889, 1.3346, 2.6168]]] as [string, RGB, RGB][])(
    'leaves no blue stripe along the back of a cream animal in the shade of the Desert, the sun at %s degrees', (_, back, side) => {
      for (const [what, coat] of [['wool', WOOL], ['a fennec\'s milk', paint(0xffebce)], ['a fennec\'s dune', paint(0xe6b57e)], ['white', paint(0xf6f4ee)]] as const) {
        const [top, flank] = [back, side].map(sky => {
          const lit = under(sky, coat), seen = evened(lit, coat, 0, DESERT)
          expect(light(seen) / light(lit), `${what}, brightness`).toBeCloseTo(1, 3)
          return seen[2] / seen[0]
        })
        expect(top, `${what}, blue against red on the back`).toBeLessThan(1)
        // Tan hair keeps its own warmth on the side, as the sand does.
        if (what !== 'a fennec\'s dune') expect(top / flank, `${what}, how much bluer the back is`).toBeLessThan(1.05)
      }
    })

  it('holds a coat to the ground beside it only where that is as pale as the coat', () => {
    for (let look = 0; look < 10; look++) if (look !== DESERT) expect(shadeBlue(look, false), `ground ${look}`).toBeGreaterThan(100)
  })

  it('makes no white pixel on an outline, where paint and light are read just outside the triangle and fall below zero', () => {
    const near = [-.02, -.012, -.004, -.0005, 0, .0005, .004, .012, .02], light = [.8, 1.1, 1.6]
    for (const r of near) for (const g of near) for (const b of near) {
      const coat: RGB = [r, g, b], sky = under(light as RGB, coat), out = evened(sky, coat)
      expect(Math.min(...out), `paint ${coat}`).toBeGreaterThanOrEqual(0)
      expect(Math.max(...out), `paint ${coat}`).toBeLessThan(.05)
    }
  })

  it('lets a white coat turn green under a green aurora, and feathers and brown hair keep their colour under a blue sky', () => {
    const same = (sky: RGB, coat: RGB, night: number, what: string) => evened(sky, coat, night).forEach((v, i) => expect(v / sky[i], `${what}, ${'rgb'[i]}`).toBeCloseTo(1, 3))
    for (const aurora of [[.3, 1, .5], [.2, 1, .7], [.35, .9, 1]] as RGB[]) same(under(aurora, WOOL), WOOL, 1, `aurora ${aurora}`)
    for (const [what, hex] of [['green feather', 0x3f8f4a], ['blue feather', 0x2f5fa8], ['teal feather', 0x3aa6a0], ['brown hair', 0x7a5636]] as const) same(under([1, 1.5, 2.1], paint(hex)), paint(hex), 0, what)
  })

  it('leaves no white animal black on pale snow at night, and none brighter than the snow by the light of the ground', () => {
    // The night's one low light is 1. Level snow has its share of that and the dim fill; so has an animal, by the way each part of it faces.
    const fill = NIGHT_SKY_DIR_Y * (1 - STARLIGHT_KEY_SHARE) / STARLIGHT_KEY_SHARE, snow = NIGHT_SKY_DIR_Y + fill, moon = V(Math.sqrt(1 - NIGHT_SKY_DIR_Y ** 2), NIGHT_SKY_DIR_Y)
    const had = (n: THREE.Vector3) => Math.max(0, n.dot(moon)) + fill * (1 + n.y) / 2, given = (n: THREE.Vector3) => sumOf(groundLightAtNight(float(n.dot(moon)), float(n.y)))[0]
    for (const [part, n] of [['flank turned right away', V(-1, 0)], ['flank tipped down', V(-.8, -.6)], ['back turned away', V(-.6, .8)], ['flank turned half away', V(-.5, 0, .866)]] as const) expect((had(n) + given(n)) / snow, part).toBeGreaterThan(.35)
    expect(given(V(-1, 0)), 'a body keeps its shape').toBeLessThan(.7 * given(V(-.5, 0, .866)))
    for (let up = -90; up <= 90; up += 10) for (let round = 0; round <= 180; round += 10) {
      const [a, b] = [up, round].map(v => v * Math.PI / 180), n = V(Math.cos(a) * Math.cos(b), Math.sin(a), Math.cos(a) * Math.sin(b)), all = had(n) + given(n)
      expect(all, `${up} up, ${round} round`).toBeLessThan(1.03 * Math.max(snow, had(n)))
      if (n.x > .1) expect(given(n), `${up} up, ${round} round, the moonlit side is as it was`).toBeLessThan(.001)
    }
    expect(given(V(0, -1)) / snow, 'and its belly line stays dark').toBeLessThan(.05)
  })

  it('gives back far less light at night over basalt and black glass than over snow, and all of it over a snow line', () => {
    expect(groundBrightness(GLACIAL)).toBe(1)
    for (const look of [FIRE, OBSIDIAN]) expect(groundBrightness(look), `ground ${look}`).toBeLessThan(.25)
    // Alpine's goats keep 36 m or more under the drawn snow, or 14 m or more over it (measured, 24 December 2026).
    const at = (over: number) => sumOf(brightnessAt(float(300 + over), float(.2), float(300)))[0]
    expect(at(-36)).toBeCloseTo(.2, 5)
    expect(at(14)).toBeCloseTo(1, 5)
  })

  it('takes the snow from where the ground draws it at this moment, not from where it lay as the world was entered', () => {
    const line = zoneSnowLine.value, on = zoneSnowOn.value
    try {
      setGroundShade(GLACIAL, true, 1000, 1e6)
      zoneSnowOn.value = 1
      for (const share of [.5, .8]) { zoneSnowLine.value = share; expect(snowFrom()).toBeCloseTo(1000 * share, 6) }
      zoneSnowOn.value = 0
      expect(snowFrom(), 'the snow taken away').toBe(1e6)
      setGroundShade(GLACIAL, false, 0, 320)
      zoneSnowOn.value = 1
      expect(snowFrom(), 'a world without zones').toBe(320)
    } finally { zoneSnowLine.value = line; zoneSnowOn.value = on; setGroundShade(GLACIAL, false, 0, 1e6) }
  })
})

describe('limbs that grow out of the body', () => {
  /** A bare body with a leg on each side, on one bone and a leg bone each, at every level. */
  const bare = (mobile: boolean, limbs: boolean, fixedUp?: [number, number, number]) => {
    const top = new THREE.Group(), root = joint(top, 'Bare'), trunk = joint(root, 'Trunk', 0, .7), herd = new FaunaBatch()
    const thighs = [-1, 1].map(side => joint(trunk, 'Thigh', .1, -.1, side * .12))
    const sockets = [-1, 1].map((side): Socket => ({ at: V(.1, .62, side * .19), way: V(0, -.5, side), along: .11, across: .1 }))
    const back = fixed(root, trunk), body = new Sculpt({ mobile, batch: herd, palette, random: randomStream(3) }, root, 'Body', false, back)
    body.loft([[-.5, .7, 0, .03], [-.4, .7, 0, .2], [0, .7, 0, .24], [.35, .75, 0, .2], [.5, .9, 0, .05]], 0x998877, { rings: 22, steps: 5, sockets, fixedUp })
    if (limbs) sockets.forEach((socket, i) => {
      const z = i ? 1 : -1
      body.over(strand(root, back, [{ bone: thighs[i], at: V(.1, .55, z * .2), way: V(0, -1), soft: .1 }]))
      body.limb(socket, [[.1, .57, z * .24, .1], [.1, .48, z * .27, .085], [.1, .3, z * .27, .06], [.1, 0, z * .27, .05]], 0x776655, { rings: 12, steps: 3, axis: [0, 0, 1] })
    })
    body.finish()
    herd.build(top, palette.fur, palette.polished, false)
    return { top, thighs, herd, meshes: top.children.filter(m => (m as THREE.SkinnedMesh).isSkinnedMesh && m.name.startsWith('Bare,')) as THREE.SkinnedMesh[] }
  }
  /** Edges of the skin that do not have exactly two faces, once points in the same place are one. */
  const open = (mesh: THREE.SkinnedMesh) => {
    mesh.parent!.updateMatrixWorld(true)
    const placed = skinPlacer(mesh, new THREE.Matrix4()), v = new THREE.Vector3(), ids = new Map<string, number>(), edges = new Map<string, number>()
    const id = (i: number) => {
      const key = placed(i, v).toArray().map(x => Math.round(x * 1e4)).join(' ')
      if (!ids.has(key)) ids.set(key, ids.size)
      return ids.get(key)!
    }
    const index = mesh.geometry.index!.array
    for (let i = 0; i < index.length; i += 3) {
      const at = [id(index[i]), id(index[i + 1]), id(index[i + 2])]
      if (at[0] === at[1] || at[1] === at[2] || at[2] === at[0]) continue
      // Two faces that share an edge run along it in opposite directions, or one of them is inside out.
      for (let k = 0; k < 3; k++) {
        const a = at[k], b = at[(k + 1) % 3], key = a < b ? `${a} ${b}` : `${b} ${a}`
        edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : 1000))
      }
    }
    return [...edges.values()].filter(n => n !== 1001).length
  }

  it('leaves one closed skin at every level, standing and with a leg swung, on desktop and phone', () => {
    for (const mobile of [false, true]) {
      const one = bare(mobile, true)
      for (const mesh of one.meshes) expect(open(mesh), mesh.name).toBe(0)
      one.thighs[0].rotation.z = .6; one.thighs[1].rotation.z = -.6
      for (const mesh of one.meshes) expect(open(mesh), mesh.name).toBe(0)
      one.herd.dispose()
    }
  })

  it('closes a rigid limb over its own end, with no face from there back to the shoulder', () => {
    for (const mobile of [false, true]) {
      const root = new THREE.Group(), body = new Sculpt({ mobile, palette, random: randomStream(3) }, root, 'Wing')
      const socket: Socket = { at: V(0, .5, .18), way: V(0, 0, 1), along: .08, across: .06 }
      body.loft([[-.4, .5, 0, .03], [-.3, .5, 0, .18], [0, .5, 0, .2], [.3, .5, 0, .18], [.4, .5, 0, .03]], 0x998877, { rings: 22, steps: 5, sockets: [socket] })
      body.limb(socket, [[0, .5, .22, .07], [0, .5, .5, .05], [0, .5, .8, .04], [0, .5, 1.1, .03]], 0x776655, { rings: 12, steps: 3, axis: [0, 1, 0] })
      body.finish()
      const mesh = root.children.find(node => (node as THREE.Mesh).isMesh) as THREE.Mesh
      const { position } = mesh.geometry.attributes, index = mesh.geometry.index!.array
      let end = 0
      for (let i = 0; i < index.length; i += 3) {
        const reach = [index[i], index[i + 1], index[i + 2]].map(at => position.getZ(at))
        // A face at the hand stays at the hand.
        if (Math.max(...reach) < 1.099) continue
        expect(Math.min(...reach)).toBeGreaterThan(.9)
        if (Math.min(...reach) > 1.099) end++
      }
      expect(end).toBeGreaterThan(2)
    }
  })

  it('has one normal where body and limb meet', () => {
    const one = bare(false, true)
    for (const mesh of one.meshes) {
      const { position, normal } = mesh.geometry.attributes, at = new Map<string, THREE.Vector3>(), n = new THREE.Vector3()
      let met = 0
      for (let i = 0; i < position.count; i++) {
        const key = [position.getX(i), position.getY(i), position.getZ(i)].map(x => Math.round(x * 1e5)).join(' ')
        n.fromBufferAttribute(normal as THREE.BufferAttribute, i)
        const other = at.get(key)
        if (!other) at.set(key, n.clone())
        else { met++; expect(other.angleTo(n)).toBeLessThan(.02) }
      }
      expect(met).toBeGreaterThan(8)
    }
    one.herd.dispose()
  })

  it('lays the hair of a limb across its join, with no streak round the shoulder', () => {
    const one = bare(false, true), a = new THREE.Vector3(), b = new THREE.Vector3()
    for (const mesh of one.meshes) {
      const { position, uv } = mesh.geometry.attributes, index = mesh.geometry.index!.array
      const gaps = new Map<number, number>()
      // Only the rims run back from the start of a limb's hair. Three to the metre, as a loft lays it.
      for (let i = 0; i < index.length; i++) for (const to of [index[i % 3 === 2 ? i - 2 : i + 1], index[i % 3 ? i - 1 : i + 2]]) {
        const from = index[i]
        if (!(uv.getX(from) < 0) || uv.getX(to) !== 0) continue
        gaps.set(from, Math.min(gaps.get(from) ?? Infinity, a.fromBufferAttribute(position as THREE.BufferAttribute, from).distanceTo(b.fromBufferAttribute(position as THREE.BufferAttribute, to))))
      }
      expect(gaps.size, mesh.name).toBeGreaterThan(8)
      for (const [from, gap] of gaps) { expect(-uv.getX(from) / 3).toBeGreaterThan(.5 * gap); expect(-uv.getX(from) / 3).toBeLessThan(1.5 * gap) }
    }
    one.herd.dispose()
  })

  it('keeps no point that no face uses', () => {
    for (const mobile of [false, true]) {
      const one = bare(mobile, true)
      for (const { name, geometry } of one.meshes) expect(new Set(geometry.index!.array).size, name).toBe(geometry.attributes.position.count)
      one.herd.dispose()
    }
  })

  it('closes a socket no limb was given', () => {
    const one = bare(false, false)
    for (const mesh of one.meshes) expect(open(mesh), mesh.name).toBe(0)
    one.herd.dispose()
  })

  it('stands every section upright when asked, however the line turns', () => {
    const one = bare(false, false, [0, 1, 0]), { position, uv } = one.meshes[0].geometry.attributes, rings = new Map<number, number>()
    // Every point of a section has the same way along the coat.
    for (let i = 0; i < position.count; i++) {
      const way = uv.getX(i)
      if (rings.has(way)) expect(position.getX(i)).toBeCloseTo(rings.get(way)!, 5)
      else rings.set(way, position.getX(i))
    }
    expect(rings.size).toBe(21)
    one.herd.dispose()
  })
})

describe('a run of joints', () => {
  it('spreads a turn, so no joint is left stiff and none takes it all', () => {
    one.run.spread(0, -1.5)
    for (const each of one.neck) expect(Math.abs(each.rotation.z)).toBeGreaterThan(.2)
    expect(new THREE.Euler().setFromQuaternion(one.run.turn, 'YZX').z).toBeCloseTo(-1.5, 5)
    rest()
  })

  it('puts the mouth where it is asked while the head faces its own way, and no joint passes its limit', () => {
    const mouth = V(.2, -.05), at = new THREE.Vector3(), turn = new THREE.Quaternion(), unturned = new THREE.Quaternion()
    for (const [goal, yaw, pitch] of [[V(.6, .2), 0, -.7], [V(.5, .35, -.2), .8, 0], [V(.5, .35, .2), -.8, .2]] as [THREE.Vector3, number, number][]) {
      const wanted = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, pitch, 'YZX'))
      one.run.spread(yaw * .6, pitch)
      expect(carryHead(one.run, one.head, mouth, wanted, 2, goal)).toBeLessThan(.002)
      placeOf(one.head, one.chest, at, turn)
      expect(turn.angleTo(wanted)).toBeLessThan(1e-3)
      expect(at.add(mouth.clone().applyQuaternion(turn)).distanceTo(goal)).toBeLessThan(.003)
      for (const each of one.neck) expect(each.quaternion.angleTo(unturned)).toBeLessThan(LIMIT + 1e-6)
    }
    // Out of reach it stretches that way, stays finite and says how far off it is.
    one.run.spread(0, 0)
    expect(carryHead(one.run, one.head, mouth, unturned, 2, V(5, 5))).toBeGreaterThan(1)
    for (const each of one.neck) expect(each.quaternion.angleTo(unturned)).toBeLessThan(LIMIT + 1e-6)
    rest()
  })

  it('gives the same pose for the same question, whatever was asked before', () => {
    const ask = () => { one.run.spread(.3, -1.1); mouthToGround(one.run, one.head, V(.2, -.05), new THREE.Quaternion(), 1, () => .3, 1); return one.neck.map(each => each.quaternion.toArray()) }
    const once = ask()
    one.run.spread(-1, .8)
    expect(ask()).toEqual(once)
    rest()
  })

  it('sinks the chest for a mouth the neck cannot bring all the way down, over feet that stay', () => {
    const chestRest = one.chest.position.clone(), lips = V(.1, -.05), level = new THREE.Quaternion(), at = new THREE.Vector3(), turn = new THREE.Quaternion()
    const mouthHeight = () => { placeOf(one.head, one.root, at, turn); return at.add(lips.clone().applyQuaternion(turn)).y }
    const drink = (ground: number, most?: number) => {
      one.run.spread(0, -1.6)
      return mouthToGround(one.run, one.head, lips, level, 2, () => ground, 1, 0, most === undefined ? undefined : { joint: one.chest, rest: chestRest, most })
    }
    const short = drink(.25)
    expect(short).toBeGreaterThan(.02)
    expect(drink(.25, .3)).toBeLessThan(.002)
    expect(mouthHeight()).toBeCloseTo(.25, 2)
    expect(chestRest.y - one.chest.position.y).toBeCloseTo(short, 2)
    // No deeper than it may, and back up by itself when there is no need.
    expect(drink(.25, .01)).toBeCloseTo(short - .01, 2)
    expect(drink(.6, .3)).toBeLessThan(.002)
    expect(one.chest.position.y).toBe(chestRest.y)
    rest()
  })

  it('lets a tail follow late, by the clock alone', () => {
    const wag = (t: number, out: THREE.Euler) => { out.y = Math.sin(3 * t) }
    const turns = (t: number) => { one.run.trail(t, .1, wag); return one.neck.map(each => each.rotation.y) }
    const now = turns(4), later = turns(4.1)
    expect(turns(4)).toEqual(now)
    // Where the first joint was a moment ago, the second is now.
    expect(later[1] / .35).toBeCloseTo(now[0] / .3, 5)
    rest()
  })

  it('stops a turn at its limit and leaves its direction', () => {
    const turn = new THREE.Quaternion().setFromAxisAngle(V(0, 1), 2)
    limitTurn(turn, .5)
    expect(turn.angleTo(new THREE.Quaternion())).toBeCloseTo(.5, 6)
    expect(turn.y).toBeGreaterThan(0)
  })
})

describe('a limb that is not walking', () => {
  /** An arm of two bones and a hand, straight down at rest, on a body that can lean. */
  const arm = () => {
    const root = new THREE.Group(), ribs = joint(root, 'Ribs', 0, 1.2), upper = joint(ribs, 'Upper', 0, .5, .4), lower = joint(upper, 'Fore', 0, -.6), foot = joint(lower, 'Hand', 0, -.5)
    return { root, ribs, limb: { upper, lower, foot }, spec: { upper: .6, lower: .5, fore: true } satisfies LimbSpec }
  }
  const pad = V(.03, -.1, 0), place = new THREE.Vector3(), turn = new THREE.Quaternion()
  const palm = (a: ReturnType<typeof arm>) => { placeOf(a.limb.foot, a.root, place, turn); return place.clone().add(pad.clone().applyQuaternion(turn)) }

  it('lays its palm where it is wanted, turned as it is wanted, with every bone its own length', () => {
    const a = arm(), wanted = new THREE.Quaternion(), hip = new THREE.Vector3(), knee = new THREE.Vector3(), wrist = new THREE.Vector3()
    for (const lean of [0, .3]) for (const at of [V(.3, .9, .5), V(-.4, 1.1, .3), V(.1, 1.9, .9), V(.6, 1.5, .2)]) {
      a.ribs.rotation.z = lean
      wanted.setFromEuler(new THREE.Euler(.3, .4, .5))
      expect(solveLimb(a.limb, a.root, a.spec, { at, turn: wanted, pad, pole: V(-1, -.3, .2) })).toBeLessThan(1e-6)
      expect(palm(a).distanceTo(at)).toBeLessThan(1e-6)
      expect(turn.angleTo(wanted)).toBeLessThan(1e-5)
      placeOf(a.limb.upper, a.root, hip); placeOf(a.limb.lower, a.root, knee); placeOf(a.limb.foot, a.root, wrist)
      expect(hip.distanceTo(knee)).toBeCloseTo(.6, 6)
      expect(knee.distanceTo(wrist)).toBeCloseTo(.5, 6)
      // The elbow is on the side it was told to be.
      expect(knee.clone().sub(hip.clone().lerp(wrist, .5)).dot(V(-1, -.3, .2))).toBeGreaterThan(0)
    }
  })

  it('stops short of what it cannot reach, whole, and says by how much', () => {
    const a = arm(), at = V(3, 1.7, .4)
    const off = solveLimb(a.limb, a.root, a.spec, { at, turn: new THREE.Quaternion(), pad, pole: V(-1, 0, 0) })
    expect(off).toBeGreaterThan(1)
    expect(palm(a).distanceTo(at)).toBeCloseTo(off, 6)
    expect(place.distanceTo(V(0, 1.7, .4))).toBeCloseTo(1.1, 3)
  })

  it('turns its wrist no further than it may', () => {
    const a = arm(), hand = new THREE.Quaternion(), fore = new THREE.Quaternion(), wanted = new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), 2.6), at = V(.3, 1, .4)
    const off = solveLimb(a.limb, a.root, a.spec, { at, turn: wanted, pad, pole: V(-1, 0, 0), limit: .8 })
    placeOf(a.limb.foot, a.root, place, hand); placeOf(a.limb.lower, a.root, place, fore)
    expect(fore.angleTo(hand)).toBeLessThan(.8 + 1e-5)
    expect(palm(a).distanceTo(at)).toBeCloseTo(off, 6)
    expect(off).toBeLessThan(.02)
  })

  it('takes over a leg from its stance without moving it, and lifts it from there', () => {
    const at = newCreaturePose(4), foot = one.legs[0].foot, spec = LEGS[0]
    LEGS.forEach((each, i) => { at.feet[i].x = each.footX; at.feet[i].z = each.footZ })
    one.rig.tread = undefined
    applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
    placeOf(foot, one.root, place, turn)
    const stood = one.legs[0].lower.getWorldPosition(new THREE.Vector3()), start = place.clone()
    expect(solveLimb(one.legs[0], one.root, spec, { at: start, turn: turn.clone(), pole: V(-1, 0, 0) })).toBeLessThan(1e-6)
    expect(one.legs[0].lower.getWorldPosition(new THREE.Vector3()).distanceTo(stood)).toBeLessThan(1e-6)
    let reached = 0
    // On any slope a foot lies flat on, and with the body stood up until its legs are nearly straight.
    for (const [x, z] of [[.17, 0], [-.36, 0], [.42, .1], [0, -.4]]) for (const taller of [-.1, 0, .05]) {
      const ground = (a: number, b: number) => x * a + z * b
      LEGS.forEach((each, i) => { at.feet[i].y = ground(each.footX, each.footZ) })
      at.y = taller; one.rig.tread = ground
      applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
      one.legs.forEach((leg, i) => {
        const bones = [leg.upper, leg.lower, leg.cannon, leg.foot], places = bones.map(bone => { placeOf(bone, one.root, place, turn); return [place.clone(), turn.clone()] as const })
        // The pose never stands an animal so tall that a leg cannot reach its foot.
        if (places[0][0].distanceTo(places[3][0]) > .77) return
        reached++
        solveLimb(leg, one.root, LEGS[i], { at: places[3][0], turn: places[3][1], pole: V(LEGS[i].fore ? -1 : 1, 0, 0) })
        bones.forEach((bone, k) => {
          placeOf(bone, one.root, place, turn)
          // A knee that is all but straight magnifies the last digit. It stays within half a millimetre.
          expect(place.distanceTo(places[k][0])).toBeLessThan(5e-4)
          if (k < 3) expect(V(0, -1).applyQuaternion(turn).distanceTo(V(0, -1).applyQuaternion(places[k][1]))).toBeLessThan(2e-3)
        })
      })
    }
    expect(reached).toBeGreaterThan(30)
    LEGS.forEach((_, i) => { at.feet[i].y = 0 })
    at.y = 0; one.rig.tread = undefined
    applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
    placeOf(foot, one.root, place)
    expect(solveLimb(one.legs[0], one.root, spec, { at: V(NaN, 0), turn: turn.clone(), pole: V(-1, 0, 0) })).toBe(Infinity)
    placeOf(foot, one.root, start)
    expect(start).toEqual(place)
    // On its toe, then in the air: the toe stays where it is asked and the heel is free.
    const toe = V(.06, 0, 0), up = start.clone().add(V(.1, .15))
    expect(solveLimb(one.legs[0], one.root, spec, { at: up, turn: padTurn(V(.5, 1), V(1, 0), new THREE.Quaternion()), pad: toe, pole: V(-1, 0, 0) })).toBeLessThan(1e-6)
    placeOf(foot, one.root, place, turn)
    expect(place.add(toe.clone().applyQuaternion(turn)).distanceTo(up)).toBeLessThan(1e-6)
    applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
  })
})

describe('nothing twitches', () => {
  /** The most any of these turns between two moments of a slow, even change, some ten of them to a frame of play. */
  const jump = (nodes: THREE.Object3D[], steps: number, at: (f: number) => void) => {
    let most = 0
    const before = nodes.map(() => new THREE.Quaternion())
    for (let i = 0; i <= steps; i++) {
      at(i / steps)
      nodes.forEach((node, k) => {
        expect(Number.isFinite(node.quaternion.x + node.quaternion.w)).toBe(true)
        expect(node.quaternion.length()).toBeCloseTo(1, 6)
        if (i) most = Math.max(most, before[k].angleTo(node.quaternion))
        before[k].copy(node.quaternion)
      })
    }
    return most
  }

  it('in a neck that goes down, comes up and swings round, through every limit on the way', () => {
    const level = new THREE.Quaternion(), lips = V(.1, -.05), nodes = [...one.neck, one.head]
    const chest = { joint: one.chest, rest: one.chest.position.clone(), most: .2 }
    for (const yaw of [0, .5, 1.4]) for (const land of [.02, .25, .5]) {
      expect(jump(nodes, 1500, f => { one.run.spread(yaw * f, -1.6 * f); mouthToGround(one.run, one.head, lips, level, 1, () => land, f, 0, chest) })).toBeLessThan(.06)
    }
    one.chest.position.copy(chest.rest)
    rest()
  })

  it('in a head that sways over the edge of a ledge, and the lips stay up there with the feet', () => {
    const level = new THREE.Quaternion(), lips = V(.1, -.05), nodes = [...one.neck, one.head], at = new THREE.Vector3(), turn = new THREE.Quaternion()
    const chest = { joint: one.chest, rest: one.chest.position.clone(), most: .5 }
    const footing = (y: (x: number) => number) => ({ x: 0, z: 0, hx: 1, hz: 0, feet: LEGS.map(leg => ({ x: leg.footX, y: y(leg.footX), z: leg.footZ })) })
    const lipsAt = () => { placeOf(one.head, one.root, at, turn); return at.add(turned.copy(lips).applyQuaternion(turn)) }, turned = new THREE.Vector3()
    // As sheer as the ground's triangles get, and metres deep, a hand's breadth beside where the mouth comes down.
    const down = (x: number, z: number) => .35 - 4 * Math.max(0, Math.min(1, (z - .05) / .5)), up = (x: number, z: number) => .7 - down(x, z)
    for (const edge of [down, up]) {
      standsOn(one.root, footing(() => .35))
      let low = Infinity, high = -Infinity
      expect(jump([...nodes], 1500, f => {
        one.run.spread(.35 * Math.sin(12 * f), -1.4)
        mouthToGround(one.run, one.head, lips, level, 1, edge, 1, 0, chest)
        low = Math.min(low, lipsAt().y); high = Math.max(high, at.y)
      })).toBeLessThan(.06)
      expect(low).toBeGreaterThan(.35 - LEDGE - 1e-3)
      expect(high).toBeLessThan(.35 + LEDGE + 1e-3)
    }
    // The slope its feet are on is no ledge, up or down: there the lips are on the grass wherever they end up.
    for (const slope of [-.45, -.2, .2, .45]) {
      const grass = (x: number) => .35 + slope * x
      standsOn(one.root, footing(grass))
      one.run.spread(0, -1.2)
      expect(mouthToGround(one.run, one.head, lips, level, 1, grass, 1, 0, chest)).toBeLessThan(.002)
      expect(lipsAt().y).toBeCloseTo(grass(at.x), 2)
    }
    // Nowhere is no place to go, and it says so.
    one.run.spread(0, -1)
    expect(carryHead(one.run, one.head, lips, level, 1, V(NaN, 0))).toBe(Infinity)
    for (const node of nodes) expect(Number.isFinite(node.quaternion.w)).toBe(true)
    standsOn(one.root, { x: 0, z: 0, hx: 1, hz: 0, feet: LEGS.map(leg => ({ x: leg.footX, y: 0, z: leg.footZ })) })
    one.chest.position.copy(chest.rest)
    rest()
  })

  /** A long neck on a body that stands on its feet, as stiff as asked. */
  const grazer = (limits: number[]) => {
    const root = new THREE.Group(), trunk = joint(root, 'Trunk', 0, .705), chest = joint(trunk, 'Chest', .25, .06)
    const neck = [joint(chest, 'Neck', .1, -.02)]
    for (const [x, y] of [[.142, .045], [.119, .094]]) neck.push(joint(neck[neck.length - 1], 'Neck', x, y))
    const head = joint(neck[2], 'Head', .093, .121)
    chest.rotation.z = -.14
    return { root, trunk, chest, head, nodes: [...neck, head], run: new Chain(neck, head, limits, [.5, .31, .19]) }
  }
  /** Three degrees for a millimetre: a breath moves a goal that far in a frame, and nobody sees a neck turn by so little. */
  const TWITCH = .053

  it('in a mouth taken anywhere ahead and out along the flank, whether the neck can bring it there or not', () => {
    const lips = V(.2, -.08), level = new THREE.Quaternion(), goal = V(0, 0), wanted = new THREE.Quaternion(), way = V(0, 0)
    let seed = 7
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
    for (const limit of [.5, .8, 1.1]) {
      const { nodes, run, head } = grazer([limit, limit, limit])
      const end = () => V(1, 0, 0).applyEuler(new THREE.Euler(0, 1.8 * random() - .9, 2 * random() - 1, 'YZX')).multiplyScalar(.27 + .19 * random()).add(nodes[0].position).add(lips)
      let reached = 0, all = 0
      for (let line = 0; line < 20; line++) {
        const a = end(), b = end(), steps = Math.ceil(a.distanceTo(b) * 1000)
        expect(jump(nodes, steps, f => {
          run.spread(0, -.4)
          if (carryHead(run, head, lips, level, 1, goal.lerpVectors(a, b, f)) < .002) reached++
          all++
        })).toBeLessThan(TWITCH)
      }
      // A neck that bends well brings the mouth to most of them; some are further than it is long.
      if (limit > 1) expect(reached / all).toBeGreaterThan(.5)
      // Round past the shoulder and along its own flank, as an animal grooms.
      const flank = new THREE.CatmullRomCurve3([V(.6, .1, .05), V(.45, .1, .35), V(.1, .1, .4), V(-.25, .1, .32), V(-.5, .1, .25)])
      expect(jump(nodes, Math.ceil(flank.getLength() * 1000), f => {
        run.spread(-1.8 * f, -.3)
        carryHead(run, head, lips, wanted.setFromEuler(new THREE.Euler(0, -2.6 * f, -.2, 'YZX')), 1.1, flank.getPointAt(f, way))
      })).toBeLessThan(TWITCH)
    }
  })

  it('in a head lowered to the grass on any slope, or where the slope turns ahead, and the lips are never in the ground', () => {
    const { root, trunk, chest, head, nodes, run } = grazer([1.06, .84, .78]), lips = V(.232, -.202), turn = new THREE.Quaternion(), at = V(0, 0)
    const feet = [[.3, .1], [.3, -.1], [-.38, .1], [-.38, -.1]]
    /** How high its lips are over this ground, its body along `slope` and its face held down whatever the slope. */
    const graze = (slope: number, ground: (x: number) => number) => {
      trunk.rotation.z = Math.atan(slope)
      standsOn(root, { x: 0, z: 0, hx: 1, hz: 0, feet: feet.map(([x, z]) => ({ x, y: ground(x), z })) })
      root.updateMatrixWorld(true)
      run.spread(0, -1.69)
      chest.getWorldQuaternion(turn).invert().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -.72)))
      // The head comes to its stop on the way down a slope, and from there on it swings with the neck.
      mouthToGround(run, head, lips, turn, 1.31, ground, 1)
      root.updateMatrixWorld(true)
      head.localToWorld(at.copy(lips))
      return at.y - ground(at.x)
    }
    let low = Infinity, high = -Infinity
    const steepest = Math.tan(29 * Math.PI / 180)
    expect(jump(nodes, 1100, f => {
      const slope = steepest * (2 * f - 1), over = graze(slope, x => slope * x)
      low = Math.min(low, over); high = Math.max(high, over)
    })).toBeLessThan(TWITCH / 5)
    expect(low).toBeGreaterThan(0)
    expect(high).toBeLessThan(.02)
    // Ground that turns up or down just ahead of its feet, wherever that is.
    low = Infinity
    for (const slope of [-.25, 0, .25]) for (const change of [-.3, .3]) {
      expect(jump(nodes, 700, f => { low = Math.min(low, graze(slope, x => slope * x + change * Math.max(0, x - .3 - .7 * f))) })).toBeLessThan(TWITCH)
    }
    expect(low).toBeGreaterThan(0)
  })

  it('in a bite of grass up a steep slope, which takes the neck through its stop on the way down', () => {
    const { root, trunk, chest, head, run, nodes } = grazer([1.06, .84, .78]), lips = V(.232, -.202), turn = new THREE.Quaternion(), at = V(0, 0)
    const { smoothstep } = THREE.MathUtils, give = { joint: chest, rest: chest.position.clone(), most: .115 }
    for (const degrees of [25, 29, 35, 40, 45]) {
      const lean = trunk.rotation.z = degrees * Math.PI / 180, ground = (x: number) => Math.tan(lean) * x
      standsOn(root, { x: 0, z: 0, hx: 1, hz: 0, feet: [[.3, .1], [.3, -.1], [-.38, .1], [-.38, -.1]].map(([x, z]) => ({ x, y: ground(x), z })) })
      const bite = (f: number) => {
        const dip = smoothstep(f, 0, 1)
        chest.position.copy(give.rest)
        run.spread(0, -(1.69 + lean) * dip)
        root.updateMatrixWorld(true)
        chest.getWorldQuaternion(turn).invert().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, (lean - .72) * dip)))
        mouthToGround(run, head, lips, turn, 1.31, ground, smoothstep(dip, .62, 1), .012, give)
      }
      // Down in 1.2 seconds. A joint that turns by a degree more in one frame than in the one before is seen to hitch.
      let last = 0, hitch = 0
      for (let frame = 0; frame < 72; frame++) {
        const by = jump(nodes, 1, f => bite((frame + f) / 72))
        hitch = Math.max(hitch, Math.abs(by - last)); last = by
      }
      expect(hitch * 180 / Math.PI).toBeLessThan(.8)
      root.updateMatrixWorld(true)
      head.localToWorld(at.copy(lips))
      expect(at.y - ground(at.x)).toBeCloseTo(.012, 3)
    }
  })

  it('in a leg that is stretched too far and then sat down on, until its bones lie level and past it', () => {
    const old = animal({ ...coat, batch: new FaunaBatch() }, new THREE.Group(), 'Sits down', false), at = newCreaturePose(4), v = new THREE.Vector3()
    LEGS.forEach((spec, i) => { Object.assign(at.feet[i], { x: spec.footX, y: 0, z: spec.footZ, hx: 1, hz: 0 }) })
    // Supply flat ground so this tests a bending leg. Without tread, these
    // unchained joints use the rigid meadow animals' original axes.
    old.rig.tread = () => 0
    const shins = old.legs.map(leg => leg.lower), ends = new Set<boolean>()
    expect(jump(old.legs.flatMap(leg => [leg.upper, leg.lower, leg.cannon]), 3000, f => {
      at.y = .1 - .51 * f
      applyCreaturePose(old.rig, member, at)
      for (const bone of shins) ends.add(v.set(0, -1, 0).applyQuaternion(bone.quaternion).y > 0)
    })).toBeLessThan(.06)
    expect(ends.size, 'a shin passes through level').toBe(2)
  })

  it('in a limb that reaches past its length and folds right up, with every bone ending where the next begins', () => {
    const legs = one.legs[0], bones = [legs.upper, legs.lower, legs.cannon, legs.foot], spec = LEGS[0], turn = new THREE.Quaternion()
    const a = new THREE.Vector3(), b = new THREE.Vector3(), q = new THREE.Quaternion(), lengths = [spec.upper, spec.lower, spec.cannon]
    expect(jump(bones, 3000, f => {
      padTurn(V(.6 * f, 1, .5 * f), V(1, 0, .8 * f), turn)
      solveLimb(legs, one.root, spec, { at: V(spec.footX + 1.1 * f, .5 * f, spec.footZ + .3 * f), turn, pad: V(.05 * f, 0), pole: V(-1, 0, .3), limit: .9 })
      lengths.forEach((length, i) => {
        placeOf(bones[i], one.root, a, q)
        a.add(new THREE.Vector3(0, -length, 0).applyQuaternion(q))
        placeOf(bones[i + 1], one.root, b, q)
        if (i === 2) b.add(new THREE.Vector3(0, spec.ankle, 0).applyQuaternion(q))
        expect(a.distanceTo(b)).toBeLessThan(1e-6)
      })
    })).toBeLessThan(.06)
    // A pole along the limb and toes along the surface's own normal say nothing, and break nothing.
    placeOf(legs.upper, one.root, a)
    expect(solveLimb(legs, one.root, spec, { at: V(a.x + .5, a.y), turn: padTurn(V(0, 0, 1), V(0, 0, 1), turn), pole: V(1, 0) })).toBeLessThan(1e-6)
    for (const bone of bones) expect(bone.quaternion.length()).toBeCloseTo(1, 6)
  })
})

describe('a gaze', () => {
  it('goes to somebody eyes first and chest last, and lets them pass behind without flipping round', () => {
    const parts = ['eyes', 'head', 'neck', 'chest'] as const, limit = .64, dt = 1 / 60
    let gaze = followGaze(undefined, 0, limit, dt)
    for (let i = 0; i < 20; i++) gaze = followGaze(gaze, 1.2, limit, dt)
    expect(gaze.eyes).toBeGreaterThan(gaze.head)
    expect(gaze.head).toBeGreaterThan(gaze.neck)
    expect(gaze.neck).toBeGreaterThan(gaze.chest)
    expect(gaze.chest).toBeGreaterThan(0)
    // Straight across its back at a walk, with a wobble right behind it.
    for (let i = 0; i < 240; i++) {
      const before = { ...gaze }
      gaze = followGaze(gaze, 1.2 + i / 240 * 2.4 + .1 * Math.sin(i), limit, dt)
      for (const part of parts) {
        expect(gaze[part]).toBeGreaterThan(0)
        expect(Math.abs(gaze[part] - before[part])).toBeLessThan(.05)
      }
    }
    // A slow frame and a fast one arrive together, and no time is no movement.
    const slow = { ...gaze }, fast = { ...gaze }
    for (let i = 0; i < 6; i++) followGaze(slow, .1, limit, 1 / 30)
    for (let i = 0; i < 24; i++) followGaze(fast, .1, limit, 1 / 120)
    for (const part of parts) expect(slow[part]).toBeCloseTo(fast[part], 9)
    expect(followGaze({ ...slow }, -1, limit, 0)).toEqual(slow)
    // Round to its other side: every part comes over in its own time and rests on them there.
    for (let i = 0; i < 300; i++) gaze = followGaze(gaze, -1.2, limit, dt)
    for (const part of parts) expect(gaze[part]).toBeCloseTo(-limit, 2)
  })
})

describe('feet on a slope', () => {
  it('puts a chain of leg bones exactly where the old side by side ones go', () => {
    const old = animal({ ...coat, batch: new FaunaBatch() }, new THREE.Group(), 'Side by side', false), ground = (x: number, z: number) => .2 * x + .1 * z
    const a = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Quaternion(), q = new THREE.Quaternion()
    for (const swing of [0, .2, .5, .9]) {
      const at = pose(ground)
      at.pitch = .1; at.roll = -.05; at.feet[1].swing = at.feet[2].swing = swing
      for (const { rig } of [one, old]) { rig.tread = ground; applyCreaturePose(rig, member, at); applyCreatureLegs(rig, member, at) }
      one.legs.forEach((bones, i) => {
        for (const part of ['upper', 'lower', 'cannon', 'foot'] as const) {
          placeOf(bones[part], one.root, a, p); placeOf(old.legs[i][part], old.root, b, q)
          expect(a.distanceTo(b)).toBeLessThan(1e-6)
          expect(p.angleTo(q)).toBeLessThan(1e-5)
        }
      })
    }
  })

  const pose = (ground: (x: number, z: number) => number, hx = 1, hz = 0): CreaturePose => {
    const at = newCreaturePose(4)
    at.hx = hx; at.hz = hz; at.yaw = Math.atan2(-hz, hx)
    LEGS.forEach((spec, i) => {
      const foot = at.feet[i]
      foot.x = spec.footX * hx - spec.footZ * hz; foot.z = spec.footX * hz + spec.footZ * hx
      foot.y = ground(foot.x, foot.z); foot.hx = hx; foot.hz = hz
    })
    return at
  }
  const sole = (foot: THREE.Object3D, x = 0, z = 0) => foot.localToWorld(V(x, 0, z))

  it('lays a planted foot on the ground under it, whichever way the animal faces, and never moves it', () => {
    const hill = (x: number, z: number) => .3 * x - .2 * z
    for (const [hx, hz] of [[1, 0], [0, 1], [-.6, .8]]) {
      const at = pose(hill, hx, hz)
      one.rig.tread = hill
      applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
      one.root.updateMatrixWorld(true)
      one.legs.forEach(({ foot }, i) => {
        const middle = sole(foot)
        expect(middle.distanceTo(V(at.feet[i].x, at.feet[i].y, at.feet[i].z))).toBeLessThan(1e-6)
        for (const [x, z] of [[.05, 0], [-.05, 0], [0, .05], [0, -.05]]) {
          const edge = sole(foot, x, z)
          expect(Math.abs(edge.y - hill(edge.x, edge.z))).toBeLessThan(.002)
        }
      })
    }
  })

  it('turns no further than its limit on a cliff, and lies on the ledge at the lip of one', () => {
    const up = new THREE.Vector3()
    const lean = (ground: (x: number, z: number) => number, i = 0) => {
      const at = pose(ground)
      one.rig.tread = ground
      applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
      return up.set(0, 1, 0).applyQuaternion(one.legs[i].foot.getWorldQuaternion(new THREE.Quaternion())).angleTo(V(0, 1))
    }
    expect(lean(x => 3 * x)).toBeCloseTo(TREAD_LIMIT, 5)
    expect(lean(x => x > LEGS[0].footX + .02 ? -8 : 0)).toBeCloseTo(0, 6)
    expect(lean(x => x > LEGS[0].footX + .02 ? 8 : 0)).toBeCloseTo(0, 6)
  })

  it('rests across the foot of a rise, and does not sink into it', () => {
    // The first pair is under a nanny's hind foot on Alpine: her hoof went 46 mm into the ground.
    for (const [before, after] of [[.06, .75], [-.3, .3], [0, .5], [-.6, -.1]]) for (const [hx, hz] of [[1, 0], [0, 1], [-1, 0]]) {
      const level = pose(() => 0, hx, hz).feet[0], bank = (x: number) => (x > level.x ? after : before) * (x - level.x)
      const at = pose(bank, hx, hz)
      one.rig.tread = bank
      applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
      one.root.updateMatrixWorld(true)
      const gaps = [[.06, 0], [-.06, 0], [0, .06], [0, -.06], [0, 0]].map(([x, z]) => {
        const edge = sole(one.legs[0].foot, x, z)
        return edge.y - bank(edge.x)
      })
      expect(Math.min(...gaps)).toBeGreaterThan(-.001)
      expect(Math.min(...gaps)).toBeLessThan(.003)
    }
  })

  it('eases the foot off its slope and onto the next without a jump', () => {
    // The second is level and then rises, just where the foot comes down.
    for (const hill of [(x: number) => .35 * x, (x: number) => .7 * Math.max(0, x - LEGS[0].footX - .28)]) {
      one.rig.tread = hill
      let last: THREE.Quaternion | undefined, height = NaN
      for (let n = 0; n <= 200; n++) {
        const at = pose(hill), foot = at.feet[0]
        foot.swing = n / 200; foot.stance = n % 200 ? 0 : 1
        foot.x += .3 * foot.swing; foot.y = hill(foot.x) + .1 * Math.sin(Math.PI * foot.swing)
        applyCreaturePose(one.rig, member, at); applyCreatureLegs(one.rig, member, at)
        one.root.updateMatrixWorld(true)
        const { y } = sole(one.legs[0].foot)
        if (last) {
          expect(last.angleTo(one.legs[0].foot.quaternion)).toBeLessThan(.06)
          expect(Math.abs(y - height)).toBeLessThan(.006)
        }
        last = one.legs[0].foot.quaternion.clone()
        height = y
      }
    }
  })

  it('solves a leg from the shoulder it hangs from, wherever the back has taken it', () => {
    one.rig.tread = undefined
    const at = pose(() => 0)
    applyCreaturePose(one.rig, member, at)
    const hip = new THREE.Vector3()
    const girdles = one.legs.map(({ upper }) => { placeOf(upper, one.root, hip); return hip.clone() })
    one.pelvis.rotation.set(0, .06, .05); one.chest.rotation.set(0, .08, -.12)
    applyCreatureLegs(one.rig, member, at)
    one.root.updateMatrixWorld(true)
    for (const bones of one.legs) {
      placeOf(bones.upper, one.root, hip)
      expect(hip.distanceTo(girdles[one.legs.indexOf(bones)])).toBeGreaterThan(.005)
      const at = (node: THREE.Object3D, y: number) => one.root.worldToLocal(node.localToWorld(V(0, y)))
      expect(at(bones.upper, 0).distanceTo(hip)).toBeLessThan(1e-6)
      // The bones still meet at the knee, the hock and the hoof.
      for (const [bone, length, next] of [[bones.upper, .27, bones.lower], [bones.lower, .26, bones.cannon], [bones.cannon, .2, undefined]] as [THREE.Object3D, number, THREE.Object3D?][]) {
        expect(at(bone, -length).distanceTo(next ? at(next, 0) : at(bones.foot, .06))).toBeLessThan(2e-3)
      }
    }
    rest()
  })
})
