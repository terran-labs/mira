import * as T from 'three'
import { ground, lakeDistance, mix, noise, random, seed, type Contact } from './land'

function boulder(form: number) {
  const rand = random(seed + form * 64)
  const geometry = new T.SphereGeometry(1, 18, 12)
  const positions = geometry.attributes.position
  const squaring = mix(.56, .81, rand())
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i)
    const r = .77 + .42 * noise(x * 2.8 + y * .74 + form, z * 2.2 + y * 2.1)
    const round = (v: number) => Math.sign(v) * Math.abs(v) ** squaring
    positions.setXYZ(i, round(x) * r + y * .11, round(y) * r + z * .14, round(z) * r - x * .15)
  }
  geometry.computeVertexNormals()
  // The sphere's UV seam has duplicate vertices. Average the normals across it.
  const normals = geometry.attributes.normal
  const a = new T.Vector3(), b = new T.Vector3()
  for (let row = 0; row <= 12; row++) {
    const start = row * 19
    if (row === 0 || row === 12) {
      a.set(0, 0, 0)
      for (let col = 0; col <= 18; col++) a.add(b.fromBufferAttribute(normals, start + col))
      a.normalize()
      for (let col = 0; col <= 18; col++) normals.setXYZ(start + col, a.x, a.y, a.z)
    } else {
      a.fromBufferAttribute(normals, start).add(b.fromBufferAttribute(normals, start + 18)).normalize()
      normals.setXYZ(start, a.x, a.y, a.z)
      normals.setXYZ(start + 18, a.x, a.y, a.z)
    }
  }
  return geometry
}

function blades(form: number) {
  const rand = random(seed + 401 + form)
  const positions: number[] = [], tex: number[] = [], indices: number[] = []
  for (let blade = 0; blade < 13; blade++) {
    const a = rand() * Math.PI * 2
    const h = mix(.28, 1, rand())
    const spread = mix(.02, .48, rand())
    const width = mix(.018, .038, rand())
    const bend = mix(.16, .65, rand())
    const x = Math.cos(a), z = Math.sin(a)
    const i = positions.length / 3
    positions.push(x * spread - z * width, 0, z * spread + x * width,
      x * spread + z * width, 0, z * spread - x * width,
      x * (spread + bend * .30) - z * width * .7, h * .62, z * (spread + bend * .30) + x * width * .7,
      x * (spread + bend * .30) + z * width * .7, h * .62, z * (spread + bend * .30) - x * width * .7,
      x * (spread + bend), h, z * (spread + bend))
    tex.push(0, 0, 1, 0, 0, .62, 1, .62, .5, 1)
    indices.push(i,i+1,i+2, i+1,i+3,i+2, i+2,i+3,i+4)
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new T.Float32BufferAttribute(tex, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function cover(rock: T.Material, grass: T.Material, contacts: Contact[]) {
  const root = new T.Group()
  const rand = random(seed + 415)
  const frame = new T.Object3D()
  const grassTiers: { mesh: T.InstancedMesh; economy: number; full: number }[] = []
  for (let form = 0; form < 3; form++) {
    const rocks = new T.InstancedMesh(boulder(form), rock, 112)
    const tufts = new T.InstancedMesh(blades(form), grass, 330)
    let stones = 0, plants = 0
    const moss = new T.Color('#64713a'), straw = new T.Color('#a49553')
    function addRock(x: number, z: number, size: number) {
      const y = ground(x,z)
      frame.position.set(x, y - size * .17, z)
      frame.rotation.set((rand() - .5) * .54, rand() * 6.28, (rand() - .5) * .51)
      frame.scale.set(size * mix(1, 1.65,rand()), size * mix(.48, .92,rand()), size * mix(.75, 1.36,rand()))
      frame.updateMatrix()
      rocks.setMatrixAt(stones, frame.matrix)
      rocks.setColorAt(stones++, new T.Color().setRGB(mix(.69,1.05,rand()),mix(.74,1.04,rand()),mix(.68,1.05,rand())))
      contacts.push({ x, z, radius: size * 1.95, shade: .82 })
    }
    if (form === 0) {
      addRock(13, 21, 2.1)
      addRock(-10, 26, 1.3)
      addRock(45, -1, 3.5)
      addRock(48, -5, 2.4)
      addRock(41, -5, 1.6)
    }
    for (let i = 0; i < 1250 && stones < rocks.count; i++) {
      const x = mix(-94, 94, rand()), z = mix(-200, 48, rand())
      const shore = lakeDistance(x,z)
      if (shore > -1.05 && (shore < 4.8 || noise(x*.089,z*.099) > .71)) {
        addRock(x,z,mix(.13,shore < 4.8 ? 2.25 : 3.25,rand() ** 3))
      }
    }
    for (let i = 0; i < 7500 && plants < tufts.count; i++) {
      const x = mix(-61, 63, rand()), z = mix(-92, 43, rand())
      const shore = lakeDistance(x,z)
      if (shore < .55 || shore > 29 || noise(x * .25,z * .22) < .46 + rand() * .29) continue
      const y = ground(x,z)
      if (Math.abs(ground(x + .45,z)-y) > .35 || Math.abs(ground(x,z+.45)-y) > .35) continue
      const h = mix(.15, .66,rand() ** 2)
      frame.position.set(x,y-.045,z)
      frame.scale.set(h,h,h)
      frame.rotation.set((rand() - .5) * .33, rand() * 6.28, (rand() - .5) * .33)
      frame.updateMatrix()
      tufts.setMatrixAt(plants,frame.matrix)
      tufts.setColorAt(plants++,moss.clone().lerp(straw,rand() ** 2))
    }
    rocks.count = stones
    tufts.count = plants
    rocks.computeBoundingSphere()
    tufts.computeBoundingSphere()
    root.add(rocks, tufts)
    grassTiers.push({ mesh: tufts, full: plants, economy: Math.round(plants * .59) })
  }
  return {
    root,
    setLow(low: boolean) {
      for (const { mesh, economy, full } of grassTiers) mesh.count = low ? economy : full
    },
  }
}
