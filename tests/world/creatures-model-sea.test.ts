import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { validateShaderMesh } from '../lib/shaderScope'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import {
  dolphinJoints, dolphinSkin, reefFishGeometry, REEF_FISH_LENGTH, turtleJoints, turtleSkin,
  octopusJoints, octopusSkin, gardenEelGeometry, pufferJoints, pufferSkin,
  sandGrazerJoints, sandGrazerSkin, sandRayJoints, sandRaySkin, silverFishGeometry, SILVER_FISH_LENGTH,
  mireWalkerJoints, mireWalkerSkin, mudHopperJoints, mudHopperSkin, fryGeometry,
  shellDrifterJoints, shellDrifterSkin,
} from '../../src/world/creatures/seaFauna/models'

type Levels = (THREE.BufferGeometry | undefined)[]
type Parts = Record<string, THREE.Object3D>

function inspect(g: THREE.BufferGeometry, label = 'mesh') {
  const { position, normal, color } = g.attributes
  for (const attr of [position, normal, color, g.attributes.uv]) {
    expect(attr.count).toBe(position.count)
    expect(attr.array.every(Number.isFinite)).toBe(true)
  }
  const index = g.getIndex()!.array
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < index.length; i += 3) {
    a.fromBufferAttribute(normal, index[i])
    b.fromBufferAttribute(normal, index[i+1])
    c.fromBufferAttribute(normal, index[i+2])
    if (!(a.lengthSq() > .99 && b.lengthSq() > .99 && c.lengthSq() > .99)) throw Error(`Missing vertex normal on ${label} at index ${i}`)
    if (a.equals(b) && b.equals(c)) throw Error('Flat triangle at index ' + i)
  }
  return index.length / 3
}

// Inspect the exact buffers handed to the batch before it merges them into skinned draws.
class Sample extends FaunaBatch {
  partsByAnchor = new Map<THREE.Object3D, Levels>()
  override add(anchor: THREE.Object3D, glossy: boolean, levels: Levels) {
    expect(glossy).toBe(anchor.name.endsWith('eyes'))
    this.partsByAnchor.set(anchor, levels)
  }
}

function check(label: string, batch: Sample, joints: Parts, skin: Parts, names: string[], limits: number[]) {
  expect(Object.keys(joints).sort()).toEqual([...names].sort())
  expect(Object.keys(skin).sort()).toEqual([...names, ...('eyes' in skin ? ['eyes'] : [])].sort())
  expect(batch.partsByAnchor.size).toBe(Object.keys(skin).length)
  const totals = [0, 0, 0]
  const geometry = (id: string) => batch.partsByAnchor.get(skin[id])!
  for (const id in skin) {
    const name = id === 'eyes' ? ('head' in joints ? 'head' : 'hood' in joints ? 'hood' : 'body') : id
    const parent = joints[name]
    expect(parent.name).toBe(name)
    expect(skin[id].parent).toBe(parent)
    geometry(id).forEach((g, i) => {
      if (!g && id === 'eyes' && i > 0) return
      totals[i] += inspect(g!, `${label} ${id} level ${i}`)
      if (/L\d*$/.test(id)) {
        const right = id.replace(/L(\d*)$/, 'R$1')
        const a = g!.attributes.position, b = geometry(right)[i]!.attributes.position
        expect(a.count).toBe(b.count)
        const points = Array.from({ length: b.count }, (_, n) =>
          new THREE.Vector3().fromBufferAttribute(b, n).add(joints[right].position))
        const v = new THREE.Vector3()
        for (let n = 0; n < a.count; n++) {
          v.fromBufferAttribute(a, n).add(parent.position)
          v.z *= -1
          if (!points.some(p => p.distanceToSquared(v) <= 1e-6)) throw Error('Unpaired ' + id)
        }
      }
    })
  }
  console.info(label, totals)
  totals.forEach((n, i) => expect(n).toBeLessThanOrEqual(limits[i]))
  return geometry
}

function sample(mobile: boolean) {
  return { mobile, random: randomStream(1), palette: materials(mobile), batch: new Sample() }
}

it.each([
  ['Spinner', false], ['Spinner', true], ['Green turtle', false], ['Green turtle', true],
  ['Sand grazer', false], ['Sand grazer', true],
] as const)('keeps the %s skinned, smooth and within budget (mobile %s)', (animal, mobile) => {
  const root = new THREE.Group(), top = new THREE.Group()
  top.add(root)
  // The batch merges separate glossy eyes into the coat beyond near range.
  // Inspect the indexed body before that merge, then check the actual draws.
  const mantle: Levels = []
  class SampleSwimmer extends FaunaBatch {
    override add(...args: Parameters<FaunaBatch['add']>) {
      if (!args[1] && args[0] === root) mantle.push(...args[2])
      super.add(...args)
    }
  }
  const palette = seaSkin(mobile), batch = new SampleSwimmer()
  const coat = { mobile, palette, batch, random: randomStream(1) }
  const spinner = animal === 'Spinner'
  if (spinner) dolphinSkin(coat,dolphinJoints(root))
  else if (animal === 'Green turtle') turtleSkin(coat,turtleJoints(root))
  else {
    const j = sandGrazerJoints(root,.55)
    expect(j.lip.parent).toBe(j.head)
    expect(j.spine.at(-1)!.parent).toBe(j.spine.at(-2))
    sandGrazerSkin(coat,j)
  }
  batch.build(top, palette.fur, palette.polished, !mobile)
  console.info(animal, batch.triangles)
  const limits = animal === 'Sand grazer' ? [mobile ? 5000 : 9000,4000,1200]
    : [mobile ? 5000 : spinner ? 9000 : 8000, 3000, spinner ? 1200 : 900]
  batch.triangles.forEach((n, i) => {
    expect(n).toBeGreaterThan(0)
    expect(n).toBeLessThanOrEqual(limits[i])
  })
  // The entire mantle, including the fins, is one closed surface. A crack
  // would leave an unpaired edge. A buried sleeve would add another shell.
  const meshes = top.children.filter((m): m is THREE.SkinnedMesh =>
    m instanceof THREE.SkinnedMesh && m.name !== 'Wildlife warm-up')
  expect(meshes.filter(m => m.material === palette.fur)).toHaveLength(3)
  for (const mesh of meshes) {
    const g = mesh.geometry
    inspect(g, mesh.name)
    if (!spinner && mesh.material === palette.fur && mesh.name.includes('near')) {
      // Skinning asks the device for this limit. The offline builder has no device.
      const builder = THREE.NodeBuilder.prototype as THREE.NodeBuilder & { getUniformBufferLimit(): number }
      const limit = vi.spyOn(builder,'getUniformBufferLimit').mockReturnValue(65536)
      try { expect(validateShaderMesh(mesh)).toEqual([]) } finally { limit.mockRestore() }
    }
    if (animal === 'Sand grazer' && mesh.material === palette.fur) {
      const uv = g.attributes.uv
      let saddle = false
      for (let i = 0; i < uv.count; i++) if (uv.getX(i) < -2) saddle = true
      expect(saddle).toBe(!mesh.name.includes('far'))
    }
    if (animal === 'Green turtle' && mesh.material === palette.fur) {
      // On a phone a leading scale can still span four pixels at the
      // switch. Both the shell and the flippers must carry their markings.
      const patterned = !mesh.name.includes('far')
      const uv = g.attributes.uv
      let plates = false, scales = false
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i)
        if (u < -6) scales = true
        else if (u < -4) plates = true
      }
      expect([plates,scales]).toEqual([patterned,patterned])
    }
    const { position, skinIndex, skinWeight } = g.attributes
    for (let i = 0; i < position.count; i++) {
      let sum = 0
      for (let k = 0; k < 4; k++) {
        const w = skinWeight.getComponent(i,k)
        if (!(w >= 0 && mesh.skeleton.bones[skinIndex.getComponent(i,k)])) throw Error('Invalid skin influence')
        sum += w
      }
      if (!(Math.abs(sum - 1) < 1e-6)) throw Error('Missing skin weight')
    }
  }
  expect(mantle).toHaveLength(3)
  for (const g of mantle) {
    if (!g) throw Error('Missing swimming skin')
    const { position } = g.attributes
    const index = g.index!.array, edges = new Set<number>()
    if (spinner) {
      // A welded brow can still fold inside out where the eyelids draw
      // the rows together. Look outwards from inside the head.
      const face = new THREE.Triangle(), n = new THREE.Vector3()
      for (let i = 0; i < index.length; i += 3) {
        const { a, b, c } = face
        a.fromBufferAttribute(position, index[i])
        if (a.x < .33 || a.x > .59) continue
        b.fromBufferAttribute(position, index[i+1])
        c.fromBufferAttribute(position, index[i+2])
        face.getNormal(n)
        if (n.y * (a.y - .01) + n.z * a.z <= 0) throw Error('Folded spinner face')
      }
    }
    for (let i = 0; i < index.length; i++) {
      const a = index[i], b = index[i%3 === 2 ? i-2 : i+1]
      const edge = a * position.count + b
      if (edges.has(edge)) throw Error('Doubled skin edge')
      edges.add(edge)
    }
    for (const edge of edges) {
      const a = Math.floor(edge / position.count), b = edge % position.count
      if (!edges.has(b * position.count + a)) throw Error('Open skin edge')
    }
    expect(position.count - edges.size/2 + index.length/3).toBe(2)
  }
  batch.dispose()
  palette.dispose()
})

it.each([false, true])('binds all eight arms and changes only octopus colour (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const joints = octopusJoints(new THREE.Group())
  const names = ['head','mantle']
  for (let k = 0; k < 8; k++) {
    const a = 'arm' + k
    const chain = ['a','b','c','d','e'].map(link => a+link)
    names.push(...chain)
    const parts: Parts = joints
    for (const [i,id] of chain.entries()) {
      expect(parts[id].parent).toBe(i ? parts[chain[i-1]] : joints.head)
    }
    const links = chain.slice(1).map(id => parts[id])
    for (const [i,link] of links.entries()) {
      expect(link.position.x).toBeGreaterThan(0)
      expect(link.position.length()).toBe(link.position.x)
      if (i) expect(link.position.x).toBeLessThan(links[i-1].position.x)
    }
    expect(links[0].rotation.y * links.at(-1)!.rotation.y).toBeLessThan(0)
  }
  const limits = [10000,4500,1000]
  const calm = octopusSkin(ctx, joints, 0)
  expect(calm.eyes).toBeDefined()
  const first = check('Rust octopus', ctx.batch, joints, calm, names, limits)
  const other = { ...ctx, batch: new Sample() }
  const curious = octopusSkin(other, joints, 1)
  expect(curious.eyes).toBeUndefined()
  const second = check('Sand octopus', other.batch, joints, curious, names, limits)
  for (const id of names) {
    first(id).forEach((a, level) => {
      const b = second(id)[level]!
      if (id.startsWith('arm')) {
        // The cap poles follow the centreline. Opposite poles should
        // meet head on in the open pose, even with variation per arm.
        if (!id.endsWith('a')) {
          const joint = joints[id as keyof typeof joints]
          const prev = first(joint.parent!.name)[level]!.attributes.normal
          const end = new THREE.Vector3().fromBufferAttribute(prev,prev.count-1)
          const start = new THREE.Vector3().fromBufferAttribute(b.attributes.normal,0)
          start.applyQuaternion(joint.quaternion)
          expect(end.dot(start)).toBeLessThan(-.995)
        }
        // A flipped face disappears from a bent arm under back-face culling.
        const { position,normal } = b.attributes
        const idx = b.getIndex()!.array
        // An extended arm must reach the same point at every detail level.
        if (id.endsWith('e')) {
          b.computeBoundingBox()
          let reach = b.boundingBox!.max.x
          for (let joint = joints[id as keyof typeof joints]; joint.parent !== joints.head; joint = joint.parent as THREE.Group) {
            reach += joint.position.x
          }
          expect(reach).toBeCloseTo(.4,5)
        }
        const v = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3()
        for (let i = 0; i < idx.length; i += 3) {
          v.fromBufferAttribute(position,idx[i])
          u.fromBufferAttribute(position,idx[i+1]).sub(v)
          w.fromBufferAttribute(position,idx[i+2]).sub(v)
          v.fromBufferAttribute(normal,idx[i])
          if (u.cross(w).dot(v) <= 0) throw Error('Inside-out surface on ' + id)
        }
      }
      for (const attr of ['position','normal','uv']) {
        expect(a!.attributes[attr].array).toEqual(b.attributes[attr].array)
      }
      expect(a!.getIndex()!.array).toEqual(b.getIndex()!.array)
      expect(a!.attributes.color.array).not.toEqual(b.attributes.color.array)
    })
  }
  ctx.palette.dispose()
})

it.each([0,1,2] as const)('keeps reef fish %i closed with a continuous nose to tail bend', species => {
  const totals = []
  for (const level of [0,1,2] as const) {
    const mesh = reefFishGeometry(species, level)
    const n = inspect(mesh)
    totals.push(n)
    expect(n).toBeLessThanOrEqual([300,120,40][level])
    expect(Object.keys(mesh.attributes).sort()).toEqual(['color','normal','position','uv'])
    expect(mesh.groups).toHaveLength(0)
    const { position, uv } = mesh.attributes
    const xs = new Set<number>(), edges = new Map<number, number>()
    const index = mesh.getIndex()!.array
    for (let i = 0; i < index.length; i++) {
      const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1]
      const edge = a * position.count + b
      edges.set(edge, (edges.get(edge) ?? 0) + 1)
    }
    for (const [edge, n] of edges) {
      const a = Math.floor(edge / position.count), b = edge % position.count
      if (n !== 1 || edges.get(b * position.count + a) !== 1) throw Error('Open or doubled fin')
    }
    const length = REEF_FISH_LENGTH[species]
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i)
      xs.add(x)
      expect(uv.getX(i)).toBeCloseTo(.5 - x / length, 6)
      expect(uv.getY(i)).toBeGreaterThanOrEqual(0)
      expect(uv.getY(i)).toBeLessThanOrEqual(1)
    }
    expect(xs.size).toBeGreaterThanOrEqual(level === 0 ? 6 : 4)
    expect(Math.max(...xs)).toBeCloseTo(length / 2, 6)
    expect(Math.min(...xs)).toBeCloseTo(-length / 2, 6)
    mesh.dispose()
  }
  console.info('Reef fish', species, totals)
})

it.each([false, true])('keeps the puffer fins and eyes attached during inflation (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const joints = pufferJoints(new THREE.Group())
  const skin = pufferSkin(ctx, joints)
  for (const part of [joints.finL, joints.finR, joints.tail]) expect(part.parent).toBe(joints.body)
  check('Puffer', ctx.batch, joints, skin, ['body','tail','finL','finR'], [3000,1200,300])
  ctx.palette.dispose()
})

it('keeps every garden eel bend anchored at the burrow', () => {
  const totals = []
  for (const level of [0,1,2] as const) {
    const mesh = gardenEelGeometry(level)
    const n = inspect(mesh)
    totals.push(n)
    expect(n).toBeLessThanOrEqual([200,80,24][level])
    const { position, uv } = mesh.attributes
    expect(uv.getY(0)).toBe(0)
    expect(uv.getY(position.count-1)).toBe(1)
    for (let i = 0; i < position.count; i++) {
      expect(uv.getY(i)).toBeCloseTo(position.getY(i) / .4, 6)
    }
    mesh.dispose()
  }
  console.info('Garden eel', totals)
})

it.each([false,true])('carries both outer ray panels with their inner hinges (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const j = sandRayJoints(new THREE.Group())
  expect(j.wingL2.parent).toBe(j.wingL1)
  expect(j.wingR2.parent).toBe(j.wingR1)
  check('Sand ray',ctx.batch,j,sandRaySkin(ctx,j),
    ['body','wingL1','wingL2','wingR1','wingR2','tail1','tail2'],[8000,3500,900])
  ctx.palette.dispose()
})

function schoolMesh(mesh: THREE.BufferGeometry, length: number, budget: number) {
  const n = inspect(mesh)
  expect(n).toBeLessThanOrEqual(budget)
  const {position,uv} = mesh.attributes
  const u = []
  for (let i=0;i<position.count;i++) {
    u.push(uv.getX(i))
    expect(uv.getX(i)).toBeCloseTo(.5-position.getX(i)/length,6)
  }
  expect(Math.min(...u)).toBe(0)
  expect(Math.max(...u)).toBe(1)
  mesh.dispose()
  return n
}

it('keeps the silver school bend continuous through the fork', () => {
  const totals = ([0,1,2] as const).map(i => schoolMesh(silverFishGeometry(i),SILVER_FISH_LENGTH,[300,120,40][i]))
  console.info('Silver fish',totals)
})

it.each([false,true])('binds the mire walker plumes to the head (mobile %s)',mobile => {
  const ctx = sample(mobile)
  const j = mireWalkerJoints(new THREE.Group())
  expect(j.gillsL.parent).toBe(j.head)
  expect(j.gillsR.parent).toBe(j.head)
  check('Mire walker',ctx.batch,j,mireWalkerSkin(ctx,j),
    ['body','head','tail1','tail2','legFL','legFR','legHL','legHR','gillsL','gillsR'],[6000,1500,400])
  ctx.palette.dispose()
})

it.each([false,true])('keeps the hopper eyes and walking fins attached (mobile %s)',mobile => {
  const ctx = sample(mobile)
  const j = mudHopperJoints(new THREE.Group())
  check('Mud hopper',ctx.batch,j,mudHopperSkin(ctx,j),
    ['body','head','finBack','tail','finL','finR'],[3000,900,300])
  ctx.palette.dispose()
})

it('can bend the fry without a separate lighting mesh', () => {
  const totals = ([0,1] as const).map(i => schoolMesh(fryGeometry(i),.03,[24,8][i]))
  console.info('Fry',totals)
})

it.each([false,true])('keeps the drifter feelers with the retracting hood (mobile %s)',mobile => {
  const ctx = sample(mobile)
  const j = shellDrifterJoints(new THREE.Group())
  expect(j.tentacles.parent).toBe(j.hood)
  check('Shell drifter',ctx.batch,j,shellDrifterSkin(ctx,j),['shell','hood','tentacles'],[5000,1400,400])
  ctx.palette.dispose()
})
