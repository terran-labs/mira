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
  let previous: number[] = []
  for (let i = 0; i <= ledge; i++) {
    const t = i / ledge
    const point = from.clone().lerp(to, t)
    point.y -= Math.sin(Math.PI * t) * width * .30
    const tapered = width * mix(.65, 1.04, Math.sin(t * Math.PI))
    const left = point.clone().addScaledVector(lateral, -tapered)
    const right = point.clone().addScaledVector(lateral, tapered)
    const edges = [builder.vertex(left, t, 0)]
    if (ledge > 1) {
      point.y += Math.sin(t * Math.PI) * width * .43
      edges.push(builder.vertex(point, t, .5))
      right.y -= Math.sin(t * Math.PI) * width * .29
    }
    edges.push(builder.vertex(right, t, 1))
    if (i) for (let edge = 1; edge < edges.length; edge++) {
      builder.quad(previous[edge - 1], previous[edge], edges[edge - 1], edges[edge])
    }
    previous = edges
  }
}

const canopySources = new WeakMap<T.DataTexture, Uint8Array>()

export function needleTexture() {
  const size = 256
  const bytes = new Uint8Array(size * size * 4)
  // Store foliage coverage separately from the needle tone so mipmaps retain clean cutout edges.
  for (let i = 0; i < size * size; i++) bytes.set([112, 125, 92], i * 4)
  const detail = bytes.slice()
  const rand = random(seed + 115)
  // UV.x points from trunk to limb tip. Pack overlapping fans along the
  // whole length with dense centers and porous needle edges.
  function fan(cx: number, cy: number, rx: number, ry: number, lean: number, tone: number) {
    const xExtent = rx + Math.abs(lean) * ry
    for (let y = Math.max(4, Math.floor(cy - ry)); y < Math.min(size - 4, cy + ry); y++) {
      const v = (y - cy) / ry
      for (let x = Math.max(4, Math.floor(cx - xExtent)); x < Math.min(size - 4, cx + xExtent); x++) {
        const u = (x - cx - (y - cy) * lean) / rx
        const radial = u * u + v * v
        if (radial > 1.18) continue
        const striation = noise(x * .48 + y * .32, y * .63)
        const lobes = noise(x * .11, y * .13)
        const edge = .83 + .33 * lobes + .17 * (striation - .5)
        const open = Math.max(0, Math.min(1, (edge - radial) * 4.6))
        const alpha = Math.round(255 * open * (.82 + .18 * striation))
        const offset = (y * size + x) * 4
        if (alpha <= bytes[offset + 3]) continue
        const value = tone * (.77 + .31 * lobes + .25 * striation)
        bytes[offset] = Math.min(255, value)
        bytes[offset + 1] = Math.min(255, value * 1.17)
        bytes[offset + 2] = Math.min(255, value * .77)
        bytes[offset + 3] = alpha

        // Angle the flecks out from the fan's center line. Dense tufts open
        // into combed edges, and the dark gaps get larger at the shoulders.
        const lateral = y - cy
        const along = x - cx - lateral * lean
        const needleAxis = along - Math.abs(lateral) * .37
        const warp = noise(needleAxis * .16, lateral * .12)
        const tine = .5 + .5 * Math.cos((needleAxis * .29 + warp * 1.17) * Math.PI * 2)
        const tuft = noise(needleAxis * .15, lateral * .075 + warp * .73)
        const fiber = noise((along - lateral * .52) * .47, lateral * .19)
        const notch = .079 + .17 * (1 - tine) + .14 * (1 - tuft)
        const rim = Math.max(0, Math.min(1, (edge - radial - notch) * 5.8))
        const porous = radial > .32 && tuft < .29 && tine < .37
        detail[offset + 3] = Math.round(255 * rim * (porous ? .29 : .97))
        const fleck = tone * (.51 + .27 * fiber + .36 * tine + .19 * tuft)
        detail[offset] = Math.min(255, fleck)
        detail[offset + 1] = Math.min(255, fleck * 1.16)
        detail[offset + 2] = Math.min(255, fleck * (.71 + .14 * tuft))
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    const t = (i + .42) / 9
    const x = mix(10, 247, t)
    const sweep = Math.sin(t * Math.PI)
    for (const side of [-1,1]) {
      const cy = 128 + side * mix(24, 58, sweep) + mix(-10, 10, rand())
      fan(x + mix(-6, 8, rand()), cy, mix(23, 34, rand()), mix(33, 53, rand()),
        side * mix(.23,.55,rand()), mix(113,162,rand()))
      fan(x + mix(1, 18, rand()), cy + side * mix(15,29,rand()), mix(12,21,rand()), mix(17,31,rand()),
        side * mix(.12,.43,rand()), mix(132,176,rand()))
    }
    fan(x, 128 + mix(-9,9,rand()), mix(26,35,rand()), mix(25,37,rand()), .17, mix(93,132,rand()))
  }
  const texture = needleMap(detail, size, bytes)
  canopySources.set(texture, bytes)
  return texture
}

function needleMap(bytes: Uint8Array, size: number, coarseSource?: Uint8Array) {
  const texture = new T.DataTexture(bytes, size, size, T.RGBAFormat)
  const mips = needleMips(bytes, size)
  if (coarseSource) {
    // Small cards keep the dense fan footprint after individual needles
    // begin to share the same screen pixel.
    const canopyMips = needleMips(coarseSource, size)
    texture.mipmaps = mips.map((mip, level) => mip.width <= 32 ? canopyMips[level] : mip)
  } else {
    texture.mipmaps = mips
  }
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.needsUpdate = true
  return texture
}

export function distantNeedleTexture(source: T.DataTexture) {
  const { width, height, data } = source.image
  const original = canopySources.get(source) ?? (data as Uint8Array)
  const bytes = original.slice()
  // At treeline distances neighboring shoots occupy the same pixel. Merge small gaps
  // inside a spray before filtering its cutout, leaving the gaps between boughs intact.
  for (let y = 3; y < height - 3; y++) for (let x = 3; x < width - 3; x++) {
    const i = (y * width + x) * 4
    let coverage = original[i + 3]
    let best = i
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const distance = Math.abs(dx) + Math.abs(dy)
      if (distance > 4) continue
      const neighbor = i + (dy * width + dx) * 4
      const candidate = original[neighbor + 3] - distance * 25
      if (candidate > coverage) {
        coverage = candidate
        best = neighbor
      }
    }
    for (let channel = 0; channel < 3; channel++) bytes[i + channel] = original[best + channel]
    bytes[i + 3] = coverage
  }
  return needleMap(bytes, width)
}

function needleMips(base: Uint8Array, size: number) {
  // plants() discards alpha below .39, which is 100 on the byte grid.
  const cutoff = 100
  let covered = 0
  for (let i = 3; i < base.length; i += 4) if (base[i] >= cutoff) covered++
  const targetCoverage = covered / (size * size)
  const mips = [{ data: base, width: size, height: size }]
  let previous = base
  for (let width = size / 2; width >= 1; width /= 2) {
    const data = new Uint8Array(width * width * 4)
    const histogram = new Uint32Array(256)
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4
      const top = (y * width * 4 + x * 2) * 4
      const bottom = top + width * 8
      const a = previous[top + 3], b = previous[top + 7]
      const c = previous[bottom + 3], d = previous[bottom + 7]
      const weight = a + b + c + d
      for (let channel = 0; channel < 3; channel++) {
        const color = previous[top + channel] * a + previous[top + channel + 4] * b +
          previous[bottom + channel] * c + previous[bottom + channel + 4] * d
        data[dst + channel] = weight ? Math.round(color / weight) : previous[top + channel]
      }
      data[dst + 3] = Math.round(weight * .25)
      histogram[data[dst + 3]]++
    }
    let count = 0
    let threshold = 255
    while (threshold > 1) {
      count += histogram[threshold]
      if (count >= targetCoverage * width * width) break
      threshold--
    }
    const scale = Math.max(.82, Math.min(1.85, cutoff / threshold))
    const adjusted = data.slice()
    for (let i = 3; i < adjusted.length; i += 4) adjusted[i] = Math.min(255, Math.round(data[i] * scale))
    mips.push({ data: adjusted, width, height: width })
    previous = data
  }
  return mips
}

function crown(form: number, lod: number) {
  const rand = random(seed + form * 141)
  const wood = new MeshBuilder(), needles = new MeshBuilder()
  const sway = (rand() - .47) * .23
  const breadth = mix(.96, 1.28, rand())
  const bare = mix(.09, .22, rand())
  const center = (t: number) => new T.Vector3(sway * t ** 1.45, t, .026 * Math.sin(t * 4.5) * t)
  stem(wood, Array.from({ length: 6 }, (_, i) => center(i / 5)), .024, .0016, lod === 0 ? 9 : 5)
  const windward = rand() * Math.PI * 2
  for (let i = 0; i < 34; i++) {
    const progress = (i + rand() * .71) / 34
    const height = mix(bare, .985, progress)
    const azimuth = windward + i * 2.39996 + (rand() - .5) * .62
    const exposed = mix(.68, 1.22, .5 + .5 * Math.cos(azimuth - windward))
    const gap = .83 + .17 * Math.sin(progress * 23.1 + form * 1.8) ** 2
    const reach = Math.pow(1 - progress, .64) * .35 * breadth * exposed * gap * mix(.63, 1.19, rand())
    const roll = (rand() - .46) * .84
    const sweep = mix(-.48, .12, rand())
    const forkRandom = random(seed + form * 563 + i * 331)
    if (lod === 2 && i % 2 === 1) continue
    const base = center(height)
    const dir = new T.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth))
    const elbow = base.clone().addScaledVector(dir, reach * .51)
    elbow.y += sweep * reach * .39
    const tip = base.clone().addScaledVector(dir, reach)
    tip.y += reach * (sweep + .2)
    if (lod < 2) {
      const branchEnd = base.clone().lerp(tip, .64)
      stem(wood, lod === 0 ? [base, elbow, branchEnd] : [base, branchEnd], reach * .025, reach * .0013, 4)
    }
    const farPitch = i % 4 > 1 ? -.74 : .74
    // Use the existing planes for longer, broader fans, with a second
    // pitched layer covering the root and drooping over the bare limb.
    const mainStart = base.clone().lerp(tip, .035)
    const mainEnd = tip.clone()
    mainEnd.y -= reach * .11
    const nearPitch = roll * .54 + (i % 2 ? -.29 : .29)
    spray(needles, mainStart, mainEnd, reach * (lod === 2 ? .59 : .40),
      lod === 2 ? roll * .32 + farPitch : nearPitch, lod === 2 ? 1 : 2)
    const forks = lod === 0 ? 5 : lod === 1 ? 3 : 1
    for (let fork = 0; fork < forks; fork++) {
      const t = lod === 0 ? .09 + fork * .151 : lod === 1 ? .08 + fork * .24 : .10
      const split = base.clone().lerp(tip, t)
      split.y -= Math.sin(t * Math.PI) * reach * .072
      const side = fork % 2 ? 1 : -1
      const twig = dir.clone().applyAxisAngle(up, side * mix(.39,.95,forkRandom()))
      const extent = lod === 0 ? mix(.28,.48,forkRandom()) : mix(.47,.67,forkRandom())
      const end = split.clone().addScaledVector(twig, reach * extent)
      end.y -= reach * mix(.035,.24,forkRandom())
      const spread = mix(.185,.285,forkRandom()) * (lod === 2 ? 1.83 : 1)
      const pitch = lod === 2 ? -farPitch : nearPitch + side * .52
      spray(needles, split, end, reach * spread, pitch, lod === 0 ? 2 : 1)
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

export function makeForest(bark: T.Material, needles: T.Material, distantNeedles: T.Material, contacts: Contact[]) {
  const rand = random(seed + 93)
  const groups: Tree[][] = Array.from({ length: 4 }, () => [])
  const frame = new T.Object3D()
  const pale = new T.Color('#769054'), dark = new T.Color('#425e39')
  const barkInShade = new T.Color('#9a9d8f')
  function add(x: number, z: number, h: number, rotation: number, treeline = 28) {
    const y = ground(x, z)
    if (y < .22 || y > treeline) return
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
    // Place the tall lake framing behind and outside the two granite sightlines.
    [-13.2, 14, 16, 2.6], [-15.1, 7, 12, .7], [-18.5, 14, 15, 1.9],
    [-11.5, 23, 12, .2], [-16, 5, 10, 1.4], [-15.5, 25, 16, 2.2],
    [16.7, 11, 13, .5], [20.3, 6, 19.5, 2.8], [19.6, 1, 15, 3.3], [19.8, 14, 13, 1.0],
    [17.8, 21, 12, 2.3], [15.2, 32, 18, .8], [22.2, -7, 14, 1.6],
    [-35, 1, 20, 2.1], [-29, -9, 16, 3.5], [-42, 1, 22, .2],
  ]) add(x, z, h, turn)
  // The lake looks toward the valley mouth. Keep the downhill faces and water open,
  // with dense stands planted in pockets along both shores and at the foot of the talus.
  function grove(x: number, z: number, h: number, treeline: number) {
    const shore = lakeDistance(x,z)
    const y = ground(x,z)
    const dx = ground(x+1.6,z)-y, dz = ground(x,z+1.6)-y
    if (shore < 1.6 || shore > 25 || Math.hypot(dx,dz) > 2.4) return
    if (groups.some(group => group.some(tree => (tree.x-x) ** 2 + (tree.z-z) ** 2 < 4.5))) return
    add(x,z,h,rand()*6.28,treeline)
  }
  for (let z = -205; z <= -132; z += 3.3) for (let x = -65; x <= 73; x += 3.25) {
    const px = x + (rand()-.5)*2.3, pz = z + (rand()-.5)*2.2
    const shelter = noise(px*.16,pz*.10)
    if (shelter < .35 || rand() > .71) continue
    grove(px,pz,mix(6.5,17.8,rand() ** 1.37),46)
  }
  for (let z = -130; z <= -35; z += 3.9) for (const side of [-1,1]) {
    for (let x = 26; x < 62; x += 3.7) {
      const px = (x + (rand()-.5)*2.8)*side, pz = z + (rand()-.5)*2.7
      if (noise(px*.12,pz*.078) < .39 || rand() > .48) continue
      grove(px,pz,mix(5.8,14.7,rand() ** 1.75),25)
    }
  }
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
    const foliage = new T.InstancedMesh(geometry.needles, lod === 2 ? distantNeedles : needles, trees.length)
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
        if (d > (low ? 256 : 315)) continue
        const lod = d < (low ? 16 : 36) ? 0 : d < (low ? 44 : 92) ? 1 : 2
        const { stems, foliage } = bins[form][lod]
        const i = counts[lod]++
        stems.setMatrixAt(i, tree.matrix)
        if (lod === 2) stems.setColorAt(i, barkInShade)
        foliage.setMatrixAt(i, tree.matrix)
        foliage.setColorAt(i, tree.tint)
      }
      bins[form].forEach(({ stems, foliage }, lod) => {
        stems.count = foliage.count = counts[lod]
        stems.visible = foliage.visible = counts[lod] > 0
        stems.instanceMatrix.needsUpdate = true
        if (stems.instanceColor) stems.instanceColor.needsUpdate = true
        foliage.instanceMatrix.needsUpdate = true
        if (foliage.instanceColor) foliage.instanceColor.needsUpdate = true
      })
    })
  }
  return { root, update }
}

export function brushTexture() {
  const size = 128
  const rgba = new Uint8Array(size * size * 4)
  const rand = random(seed + 903)
  for (let pixel = 0; pixel < size * size; pixel++) rgba.set([133,146,96,0], pixel * 4)
  for (let j = 0; j < 23; j++) {
    const t = (j + .3 + rand() * 1.6) / 24
    const sign = j % 2 ? 1 : -1
    const span = 8 + 33 * Math.sin(Math.PI * t) ** .76
    const x = 8 + t * 105, y = 64 + sign * mix(.22,1,rand()) * span
    const angle = mix(.18, .91, rand()) * sign
    const c = Math.cos(angle), s = Math.sin(angle)
    const length = mix(6,12,rand()), breadth = mix(2,6,rand())
    const tone = mix(115,207,rand())
    for (let row = Math.max(0,Math.floor(y-15)); row < Math.min(size,y+16); row++) {
      for (let col = Math.max(0,Math.floor(x-15)); col < Math.min(size,x+16); col++) {
        const u = ((col-x)*c+(row-y)*s)/length, v = ((row-y)*c-(col-x)*s)/breadth
        const edge = Math.abs(v) - Math.max(0, 1 - u*u) ** .79
        if (Math.abs(u) > 1 || edge > .08) continue
        const k = (row * size + col) * 4
        const value = tone * mix(.75,1,Math.abs(v)) + 17 * Math.max(0,1-Math.abs(v)*7) + u*9
        rgba[k] = value
        rgba[k+1] = Math.min(255,value*1.12)
        rgba[k+2] = value*.75
        rgba[k+3] = Math.round(255 * Math.min(1,(.08-edge)*7))
      }
    }
  }
  const texture = new T.DataTexture(rgba, size, size, T.RGBAFormat)
  texture.generateMipmaps = true
  texture.magFilter = T.LinearFilter
  texture.minFilter = T.LinearMipmapLinearFilter
  texture.needsUpdate = true
  return texture
}

export function makeUnderstory(material: T.Material, contacts: Contact[]) {
  const root = new T.Group()
  const rand = random(seed + 402)
  const frame = new T.Object3D()
  const shadow = new T.Color('#314c30'), sunlit = new T.Color('#879e4e')
  for (let form = 0; form < 3; form++) {
    const builder = new MeshBuilder()
    for (let stem = 0; stem < 13; stem++) {
      const angle = stem * 2.40 + rand() * .56
      const direction = new T.Vector3(Math.cos(angle),0,Math.sin(angle))
      const end = direction.clone().multiplyScalar(mix(.35, .77, rand()))
      end.y = mix(.33, 1.05, rand())
      const from = new T.Vector3().lerp(end,mix(.09,.35,rand()))
      spray(builder,from,end,mix(.15,.25,rand()),mix(-.43,.65,rand()),2)
      const shoot = end.clone().addScaledVector(direction.clone().applyAxisAngle(up,mix(.32,1.26,rand())),.26)
      shoot.y += mix(-.14,.25,rand())
      spray(builder,from.clone().lerp(end,.54),shoot,.135,mix(.27,.83,rand()),1)
    }
    const batch = new T.InstancedMesh(builder.finish(), material, 39)
    let count = 0
    function plant(x: number, z: number, size: number) {
      const y = ground(x,z)
      if (y < .19 || count >= batch.instanceMatrix.count) return
      frame.position.set(x,y-.11,z)
      frame.rotation.set(0,rand()*6.28,(rand()-.5)*.31)
      frame.scale.set(size * mix(.83,1.27,rand()),size,size)
      frame.updateMatrix()
      batch.setColorAt(count,shadow.clone().lerp(sunlit, rand() ** 1.9))
      batch.setMatrixAt(count++,frame.matrix)
      contacts.push({ x, z, radius: size * 1.01, shade: .55 })
    }
    if (form === 0) {
      for (const [x,z,size] of [
        [-11.4,14.8,1.20], [-9.2,15.4,1.18], [-10.2,11.8,1.12], [-13.9,9,1.45], [-12.3,19.6,1.35],
        [13.7,10.2,1.28], [14.5,8.8,1.41], [14.7,15.2,1.18], [15.1,7.5,.96], [12.8,9.2,1.15],
        [-27.5,14.3,1.30], [-26.9,13.5,.87], [-29.1,14.7,1.30], [-28.7,8.9,1.52],
      ]) plant(x,z,size)
    }
    for (let attempt = 0; attempt < 450 && count < 39; attempt++) {
      const x = mix(-44,42,rand()), z = mix(-49,33,rand())
      const shore = lakeDistance(x,z)
      if (shore < .36 || shore > 16 || noise(x*.23,z*.18) < .50) continue
      plant(x,z,mix(.42,1.34,rand() ** 1.7))
    }
    batch.count = count
    batch.computeBoundingSphere()
    root.add(batch)
  }
  return root
}
