import * as T from 'three'
import { ground, lakeDistance, mix, noise, random, seed, type Contact } from './land'

class MeshBuilder {
  private positions: number[] = []
  private tex: number[] = []
  private indices: number[] = []

  vertex(p: T.Vector3, u: number, v: number) {
    const index = this.positions.length / 3
    this.positions.push(p.x, p.y, p.z)
    this.tex.push(u, v)
    return index
  }

  quad(a: number, b: number, c: number, d: number) {
    this.indices.push(a, b, c, b, d, c)
  }

  finish() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(this.tex, 2))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    return g
  }
}

const up = new T.Vector3(0, 1, 0)
const across = new T.Vector3(1, 0, 0)

function stem(builder: MeshBuilder, path: T.Vector3[], root: number, tip: number, sides: number) {
  let previousRing = 0
  for (let i = 0; i < path.length; i++) {
    const point = path[i]
    const axis = path[Math.min(i + 1, path.length - 1)].clone().sub(path[Math.max(i - 1, 0)]).normalize()
    const u = new T.Vector3().crossVectors(axis, Math.abs(axis.y) > .89 ? across : up).normalize()
    const v = new T.Vector3().crossVectors(axis, u)
    const t = i / (path.length - 1)
    const r = mix(root, tip, t)
    let ring = 0
    for (let side = 0; side <= sides; side++) {
      const angle = (side % sides) / sides * Math.PI * 2
      const edge = point.clone().addScaledVector(u, Math.cos(angle) * r).addScaledVector(v, Math.sin(angle) * r)
      const index = builder.vertex(edge, side / sides, t)
      if (!side) ring = index
      if (i && side) builder.quad(previousRing + side - 1, previousRing + side, index - 1, index)
    }
    previousRing = ring
  }
}

function spray(builder: MeshBuilder, from: T.Vector3, to: T.Vector3, width: number, roll: number, ledge: number) {
  const dir = to.clone().sub(from)
  const lateral = new T.Vector3().crossVectors(dir, up).normalize()
  lateral.applyAxisAngle(dir.clone().normalize(), roll)
  let previous = 0
  for (let i = 0; i <= ledge; i++) {
    const t = i / ledge
    const point = from.clone().lerp(to, t)
    point.y -= Math.sin(Math.PI * t) * width * .20
    const left = builder.vertex(point.clone().addScaledVector(lateral, -width), t, 0)
    const right = builder.vertex(point.addScaledVector(lateral, width), t, 1)
    if (i) builder.quad(previous, previous + 1, left, right)
    previous = left
  }
}

export function needleTexture() {
  const size = 256
  const bytes = new Uint8Array(size * size * 4)
  // Store foliage coverage separately from the needle tone so mipmaps retain clean cutout edges.
  for (let i = 0; i < size * size; i++) bytes.set([112, 125, 92], i * 4)
  const rand = random(seed + 115)
  function line(x: number, y: number, xx: number, yy: number, width: number, color: number) {
    const steps = Math.ceil(Math.hypot(xx - x, yy - y) * 1.6)
    for (let i = 0; i <= steps; i++) {
      const u = mix(x, xx, i / Math.max(1, steps)), v = mix(y, yy, i / Math.max(1, steps))
      for (let j = Math.max(0, Math.floor(v - width - 1)); j <= Math.min(size - 1, v + width + 1); j++) {
        for (let k = Math.max(0, Math.floor(u - width - 1)); k <= Math.min(size - 1, u + width + 1); k++) {
          const alpha = Math.round(255 * Math.max(0, Math.min(1, width + .6 - Math.hypot(k - u, j - v))))
          const offset = (j * size + k) * 4
          if (alpha > bytes[offset + 3]) {
            bytes[offset] = color
            bytes[offset + 1] = Math.round(color * 1.16)
            bytes[offset + 2] = Math.round(color * .77)
            bytes[offset + 3] = alpha
          }
        }
      }
    }
  }
  line(11, 128, 250, 126, 1.9, 112)
  for (let branch = 0; branch < 21; branch++) {
    const t = (branch + 1 + rand() * .7) / 23
    const side = branch % 2 ? 1 : -1
    const x = mix(13, 223, t)
    const y = 128 + Math.sin(t * 7.1) * 4
    const length = (27 + 91 * Math.sin(t * Math.PI) ** .72) * mix(.68, 1, rand())
    const endX = Math.min(250, x + mix(17, 45, rand()))
    const endY = y + side * length
    line(x, y, endX, endY, 1.25, 134)
    for (let needle = 0; needle < 39; needle++) {
      const s = (needle + rand()) / 39
      const nx = mix(x, endX, s), ny = mix(y, endY, s)
      const fan = Math.sin(Math.PI * mix(.14, .98, s))
      const reach = (10 + 17 * rand()) * fan
      line(nx, ny, nx + reach * (needle % 2 ? .96 : -.66), ny + side * reach * .63,
        mix(1.05, 1.65, rand()), Math.round(mix(98, 221, rand())))
    }
  }
  const texture = new T.DataTexture(bytes, size, size, T.RGBAFormat)
  texture.generateMipmaps = true
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.needsUpdate = true
  return texture
}

function crown(form: number, lod: number) {
  const rand = random(seed + form * 141)
  const wood = new MeshBuilder(), needles = new MeshBuilder()
  const sway = (rand() - .47) * .23
  const breadth = mix(.96, 1.28, rand())
  const bare = mix(.09, .22, rand())
  const center = (t: number) => new T.Vector3(sway * t ** 1.45, t, .026 * Math.sin(t * 4.5) * t)
  stem(wood, Array.from({ length: 6 }, (_, i) => center(i / 5)), .029, .002, lod === 0 ? 9 : 5)
  const windward = rand() * Math.PI * 2
  for (let i = 0; i < 34; i++) {
    const progress = (i + rand() * .71) / 34
    const height = mix(bare, .985, progress)
    const azimuth = windward + i * 2.39996 + (rand() - .5) * .62
    const exposed = mix(.68, 1.22, .5 + .5 * Math.cos(azimuth - windward))
    const reach = Math.pow(1 - progress, .70) * .30 * breadth * exposed * mix(.64, 1.23, rand())
    const roll = (rand() - .46) * .84
    const sweep = mix(-.60, .12, rand())
    const forkRandom = random(seed + form * 563 + i * 331)
    if (lod === 2 && i % 3 === 1) continue
    const base = center(height)
    const dir = new T.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth))
    const elbow = base.clone().addScaledVector(dir, reach * .51)
    elbow.y += sweep * reach * .39
    const tip = base.clone().addScaledVector(dir, reach)
    tip.y += reach * (sweep + .2)
    if (lod < 2) stem(wood, [base, elbow, tip], reach * .056, reach * .006, lod === 0 ? 5 : 4)
    spray(needles, base.clone().lerp(elbow, .31), tip, reach * .40, roll, lod === 2 ? 1 : 2)
    const forks = lod === 0 ? 5 : lod === 1 ? 3 : 1
    for (let fork = 0; fork < forks; fork++) {
      const t = .19 + fork * .14
      const split = base.clone().lerp(tip, t)
      split.y -= Math.sin(t * Math.PI) * reach * .073
      const twig = dir.clone().applyAxisAngle(up, (fork % 2 ? 1 : -1) * mix(.48, 1.0, forkRandom()))
      const end = split.clone().addScaledVector(twig, reach * mix(.39, .66, forkRandom()))
      end.y += reach * mix(-.22, .14, forkRandom())
      spray(needles, split, end, reach * mix(.17, .27, forkRandom()), roll + (fork % 2 ? -.81 : .81), lod === 2 ? 1 : 2)
      if (lod === 0 && fork < 2) stem(wood, [split, end], reach * .013, reach * .002, 4)
    }
  }
  return { wood: wood.finish(), needles: needles.finish() }
}

interface Tree {
  matrix: T.Matrix4
  tint: T.Color
  x: number
  z: number
}

export function makeForest(bark: T.Material, needles: T.Material, contacts: Contact[]) {
  const rand = random(seed + 93)
  const groups: Tree[][] = Array.from({ length: 4 }, () => [])
  const frame = new T.Object3D()
  const pale = new T.Color('#769054'), dark = new T.Color('#425e39')
  function add(x: number, z: number, h: number, rotation: number) {
    const y = ground(x, z)
    if (y < .22 || y > 28) return
    frame.position.set(x, y - .16, z)
    frame.scale.set(h * mix(.73, 1.12, rand()), h, h * mix(.73, 1.1, rand()))
    frame.rotation.set((rand() - .5) * .12, rotation, (rand() - .5) * .12)
    frame.updateMatrix()
    groups[Math.floor(rand() * groups.length)].push({
      matrix: frame.matrix.clone(), tint: dark.clone().lerp(pale, rand()), x, z,
    })
    contacts.push({ x, z, radius: h * .27, shade: .70 })
  }
  for (const [x, z, h, turn] of [
    [-10, 14, 17, 2.6], [-13, 7, 12, .7], [-17, 14, 15, 1.9],
    [-9, 22, 13, .2], [-16, 5, 10, 1.4], [-13, 24, 16, 2.2],
    [13, 11, 15, .5], [17, 1, 17, 3.3], [17, 14, 14, 1.0],
    [15, 21, 12, 2.3], [12, 32, 18, .8], [21, -7, 15, 1.6],
    [-35, 1, 20, 2.1], [-29, -9, 16, 3.5], [-42, 1, 22, .2],
  ]) add(x, z, h, turn)
  for (let i = 0; i < 1420; i++) {
    const x = mix(-118, 118, rand()), z = mix(-240, 39, rand())
    const shore = lakeDistance(x,z)
    if (shore < 1.4 || (x > 36 && x < 76 && z > -44 && z < 4)) continue
    const grove = noise(x * .079,z * .067)
    if (rand() > grove * .93 || groups.some(group => group.some(t => (t.x-x) ** 2 + (t.z-z) ** 2 < 5))) continue
    const h = mix(4.5, 15, rand() ** 1.6) * (z > -28 ? 1 : .92)
    add(x, z, h, rand() * Math.PI * 2)
  }
  const root = new T.Group()
  const bins = groups.map((trees, form) => [0,1,2].map((lod) => {
    const geometry = crown(form, lod)
    const stems = new T.InstancedMesh(geometry.wood, bark, trees.length)
    const foliage = new T.InstancedMesh(geometry.needles, needles, trees.length)
    for (const mesh of [stems, foliage]) {
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
      mesh.frustumCulled = false
      root.add(mesh)
    }
    return { stems, foliage }
  }))
  function update(eye: T.Vector3, low: boolean) {
    groups.forEach((trees, form) => {
      const counts = [0, 0, 0]
      for (const tree of trees) {
        const d = Math.hypot(tree.x - eye.x, tree.z - eye.z)
        if (d > (low ? 205 : 280)) continue
        const lod = d < (low ? 16 : 36) ? 0 : d < (low ? 44 : 92) ? 1 : 2
        const { stems, foliage } = bins[form][lod]
        const i = counts[lod]++
        stems.setMatrixAt(i, tree.matrix)
        foliage.setMatrixAt(i, tree.matrix)
        foliage.setColorAt(i, tree.tint)
      }
      bins[form].forEach(({ stems, foliage }, lod) => {
        stems.count = foliage.count = counts[lod]
        stems.visible = foliage.visible = counts[lod] > 0
        stems.instanceMatrix.needsUpdate = true
        foliage.instanceMatrix.needsUpdate = true
        if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true
      })
    })
  }
  return { root, update }
}
