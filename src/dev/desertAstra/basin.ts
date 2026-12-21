import * as T from 'three/webgpu'
import { mx_noise_float, positionWorld, sin, vec3 } from 'three/tsl'
import { rng, fbm } from '../../world/terrain/noise'

const { sin: S, cos: C, PI, abs, max } = Math
export const trail = (z: number) => 2.2 * S(.155 * z) * Math.min(1, max(0, -z / 12))
export function height(x: number, z: number) {
  const bank = T.MathUtils.smoothstep(abs(x - trail(z)), 2, 14)
  return .14 * S(z * .57 + x * .24) + .045 * C(x * 1.3) +
    bank * (.56 + .39 * S(z * .72 + x * .43) + .61 * C(x * .67 - z * .33) +
      1.05 * fbm(x / 12, z / 13, 93, 4)) + max(0, -z - 29) * .046
}

export function basin(scene: T.Scene, seed: number, dusk: boolean,
  plants: readonly { x: number; z: number; scale: number; name: string }[]) {
  const random = rng(seed)
  const sand = new T.PlaneGeometry(160, 145, 410, 410)
  sand.rotateX(-PI / 2)
  sand.translate(0, 0, -39)
  const p = sand.getAttribute('position'), colors = []
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), d = abs(x - trail(z))
    p.setY(i, height(x, z))
    const mottling = fbm(x * .41, z * .38, 3, 4)
    const tint = new T.Color(0xffc77a).lerp(new T.Color(0xc26843), .67 * T.MathUtils.smoothstep(d + mottling, 1, 10))
    let occlusion = 0
    for (const plant of plants) {
      const dx = x - plant.x, dz = z - plant.z
      if (abs(dx) > 5 || abs(dz) > 5) continue
      const radius = (plant.name === 'Windbells' ? .88 : 2.38) * plant.scale
      occlusion = max(occlusion, 1 - T.MathUtils.smoothstep(Math.hypot(dx, dz), 0, radius))
    }
    colors.push(...tint.multiplyScalar((1 + .32 * mottling) * (1 - .81 * occlusion)).toArray())
  }
  sand.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  sand.computeVertexNormals()
  const material = new T.MeshStandardNodeMaterial({ vertexColors: true, roughness: .93 })
  const q = positionWorld
  const phase = q.x.mul(12).add(q.z.mul(26)).add(mx_noise_float(q.mul(.5)).mul(8))
  const waves = sin(phase).add(sin(phase.mul(2)).mul(.36))
  material.colorNode = vec3(mx_noise_float(q.mul(95)).mul(.21).add(waves.mul(.09)).add(.96))
  const floor = new T.Mesh(sand, material)
  floor.receiveShadow = true
  scene.add(floor)

  // Each ledge keeps the same wind-carved plan as the ledge underneath it.
  const positions: number[] = [], tints: number[] = []
  function mesa(x: number, z: number, radius: number, h: number) {
    const base = height(x, z) - 2, phase = random() * 6
    const profile = [1.4, 1.18, .86, .86, .71, .73, .68, .72, .69, .7, .64, .64, .69, .68, .58, 0]
    const heights = [0, .15, .26, .34, .41, .52, .54, .56, .68, .7, .72, .88, .9, .98, 1, 1.02]
    const point = (j: number, a: number) => {
      const rr = radius * profile[j] * (1 + .12 * S(5 * a + phase) + .09 * S(11 * a) + .06 * C(17 * a))
      return [x + rr * C(a), base + h * (heights[j] + .019 * S(3 * a + phase) + .008 * C(a * 9)), z + .75 * rr * S(a)]
    }
    for (let j = 0; j < profile.length - 1; j++) for (let i = 0; i < 44; i++) {
      const a = i * PI / 22, b = (i + 1) * PI / 22
      const l = point(j, a), r = point(j, b), u = point(j + 1, a), v = point(j + 1, b)
      const color = new T.Color([0xb84928, 0xdd6635, 0x9b3927, 0xf4914b, 0xc25533][j % 5])
        .multiplyScalar(.82 + .2 * C(12 * a) + random() * .15)
      positions.push(...l, ...u, ...r, ...r, ...u, ...v)
      for (let k = 0; k < 6; k++) tints.push(...color.toArray())
    }
  }
  for (let i = 0; i < 26; i++) {
    const x = (random() - .5) * 158, z = -55 - random() * 37
    mesa(x, z, 5 + 13 * random(), 4 + random() * Math.min(abs(x) * .65, 28))
  }
  for (const side of [-1, 1]) for (let i = 0; i < 7; i++) {
    mesa(side * (14 + random() * 21), -9 - random() * 35, 3 + random() * 5, 6 + random() * 12)
  }
  mesa(12.4, -30, 3.4, 14)
  mesa(8.9, -29, 1.4, 10.2)
  const rock = new T.BufferGeometry()
  rock.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  rock.setAttribute('color', new T.Float32BufferAttribute(tints, 3))
  rock.computeVertexNormals()
  const sandstone = new T.MeshStandardNodeMaterial({ vertexColors: true, flatShading: true })
  const erosion = mx_noise_float(q.mul(vec3(.43, 1.85, .43)))
  const strata = sin(q.y.mul(18).add(erosion.mul(3)).add(q.x.mul(.33)))
  sandstone.colorNode = vec3(strata.mul(.093).add(erosion.mul(.36)).add(.86))
  const cliffs = new T.Mesh(rock, sandstone)
  scene.add(cliffs)
  const stones = new T.InstancedMesh(new T.DodecahedronGeometry(1), new T.MeshStandardMaterial({ roughness: .89 }), 2600)
  const temp = new T.Object3D()
  for (let i = 0; i < stones.count; i++) {
    const z = random() * 52 - 39, x = (random() - .5) * 47
    const shoulder = T.MathUtils.smoothstep(abs(x - trail(z)), 3, 8)
    const r = .018 + random() ** 5 * (.074 + shoulder * (.28 + random() ** 9 * 1.6))
    temp.position.set(x, height(x, z), z)
    temp.rotation.set(.22 * random(), 6 * random(), .32 * random())
    temp.scale.set(r * 1.4, r * (.27 + .48 * random()), r)
    temp.updateMatrix()
    stones.setMatrixAt(i, temp.matrix)
    stones.setColorAt(i, new T.Color(0x8b3f2c).lerp(new T.Color(0xf39757), random()))
  }
  stones.castShadow = stones.receiveShadow = true
  scene.add(stones)

  // Brittle bunch grasses. The centre of the route has sand and small gravel only.
  const grass = new T.BufferGeometry(), straw: number[] = [], gold: number[] = []
  for (let i = 0; i < 1360; i++) {
    const x = (random() - .5) * 42, z = random() * 44 - 33
    if (abs(x - trail(z)) < 3.5 + random() * 1.5) continue
    const y = height(x, z) - .03, size = .1 + random() ** 2 * .54
    for (let j = 0; j < 19; j++) {
      const a = random() * 2 * PI, r = size * random() ** .5, w = .04 * size
      const px = x + r * C(a), pz = z + r * S(a)
      straw.push(x + .29 * r * C(a) - w, y, z + .29 * r * S(a), x + .29 * r * C(a) + w, y, z + .29 * r * S(a),
        px, y + size * (.45 + random()), pz)
      gold.push(.16, .053, .024, .27, .088, .02, .98, .68, .18)
    }
  }
  grass.setAttribute('position', new T.Float32BufferAttribute(straw, 3))
  grass.setAttribute('color', new T.Float32BufferAttribute(gold, 3))
  grass.computeVertexNormals()
  const tufts = new T.Mesh(grass, new T.MeshLambertMaterial({ side: T.DoubleSide, vertexColors: true }))
  tufts.receiveShadow = true
  scene.add(tufts)
  scene.fog = new T.FogExp2(dusk ? 0xb54464 : 0xffc298, dusk ? .015 : .012)
}
