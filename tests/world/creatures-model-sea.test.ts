import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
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

it.each([false, true])('keeps the dolphin skinned, smooth and within budget (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const joints = dolphinJoints(new THREE.Group())
  const skin = dolphinSkin(ctx, joints)
  const geometry = check('Spinner', ctx.batch, joints, skin, ['chest','head','tail1','tail2','fluke','flipperL','flipperR'], [9000,4000,1200])
  // A mismatched ring leaves a step in the silhouette or a stripe at a joint.
  for (const child of ['head','tail1','tail2'] as const) {
    const parent = child === 'tail2' ? 'tail1' : 'chest'
    const ring = (g: THREE.BufferGeometry, pivot: number) => {
      const { position, color } = g.attributes
      const points = []
      for (let i=0; i<position.count; i++) {
        if (Math.abs(position.getX(i)-pivot) < 1e-6) {
          points.push([position.getY(i),position.getZ(i),color.getX(i),color.getY(i),color.getZ(i)])
        }
      }
      return points
    }
    geometry(child).forEach((g,level) => {
      const points = ring(g!,0)
      expect(points.length).toBeGreaterThan(3)
      expect(points).toEqual(ring(geometry(parent)[level]!,joints[child].position.x))
    })
  }
  ctx.palette.dispose()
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
    expect(n).toBeLessThanOrEqual([900,260,40][level])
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

it('keeps a crowded reef under budget without losing a fish or jumping in the stroke', async () => {
  const { ReefSchools, createReefFishMaterial } = await import('../../src/world/creatures/seaFauna/schools')
  const { REEF_SCHOOLS } = await import('../../src/world/creatures/seaFauna/world')
  const { closedPath } = await import('../../src/world/creatures/swim/plan')
  // Force every school onto the same loop. Unique scales identify each
  // fish through the three buffers even when a turn splits a school.
  const path = closedPath([-2,0,0,0,0,2,-2,2],[1,1,1,1])
  let total = 0
  const plans = REEF_SCHOOLS.map(options => ({
    options, size:512, seed:1, sea:0,
    schools: Array.from({length: options.schools}, () => ({
      y:-4, floor:-10, speed:options.speed, seed:1, path,
      fish:Array.from({length: options.fish}, (_,i) =>
        ({back:i*.02, across:0, up:0, phase:i*.017, scale:1+total++/2048})),
    })),
  }))
  const models = ([0,1,2] as const).map(s => ({
    length:REEF_FISH_LENGTH[s], levels:[reefFishGeometry(s,0),reefFishGeometry(s,1),reefFishGeometry(s,2)] as const,
  }))
  const schools = new ReefSchools(new THREE.Group(),plans,models,createReefFishMaterial(true))
  const frame = (t: number, x: number) => {
    schools.update(t,{x,y:-4,z:0,size:512,reach:1},[])
    const phases = new Map<number,number>()
    let close = 0, triangles = 0
    schools.meshes.forEach(({geometry:g}, k) => {
      const n = (g as THREE.InstancedBufferGeometry).instanceCount
      if (k%3===0) close += n
      triangles += n*g.index!.count/3
      for (let i=0;i<n;i++) phases.set(g.attributes.fishAt.getW(i),g.attributes.fishPose.getW(i))
    })
    expect(phases.size).toBe(total)
    expect(schools.drawn).toBe(total)
    expect(close).toBe(x===0 ? 16 : 0)
    expect(triangles).toBeLessThanOrEqual(40_000)
    return phases
  }
  try {
    const now = 1798154000, held = frame(now,0)
    expect(frame(now,0)).toEqual(held)
    const advance = frame(now+1/60,0)
    for (const [id,phase] of advance) expect((phase-held.get(id)!+1)%1).toBeLessThan(.08)
    expect(frame(now+1/60,32)).toEqual(advance)
    expect(frame(now+1/60,65)).toEqual(advance)
  } finally {
    schools.dispose()
    schools.material.dispose()
    for (const m of models) for (const g of m.levels) g.dispose()
  }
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

it.each([false,true])('keeps the grazing lip on the head and the paddle on the tail (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const j = sandGrazerJoints(new THREE.Group(), .55)
  expect(j.lip.parent).toBe(j.head)
  expect(j.fluke.parent).toBe(j.tail2)
  check('Sand grazer',ctx.batch,j,sandGrazerSkin(ctx,j),
    ['chest','head','lip','tail1','tail2','fluke','flipperL','flipperR'],[9000,4000,1200])
  ctx.palette.dispose()
})

it.each([false,true])('buries the ray disc below its eyes and bends both wings without a seam (mobile %s)', async mobile => {
  const { RAY_BURIED } = await import('../../src/world/creatures/seaFauna/desert')
  const top = new THREE.Group(), root = new THREE.Group()
  top.add(root)
  const batch = new FaunaBatch(), palette = materials(mobile)
  const j = sandRayJoints(root)
  sandRaySkin({batch,palette,mobile,random:randomStream(1)},j)
  batch.build(top,palette.fur,palette.polished,false)
  try {
    batch.triangles.forEach((n,i) => expect(n).toBeLessThanOrEqual([8000,3500,900][i]))
    for (let level=0;level<3;level++) {
      root.userData.level = level
      batch.sync()
      const blended = new Set<number>()
      let eye = -Infinity, disc = -Infinity
      for (const mesh of top.children) if (mesh instanceof THREE.SkinnedMesh && mesh.visible) {
        inspect(mesh.geometry, 'Sand ray')
        const {position:p,skinWeight:w} = mesh.geometry.attributes
        for (let i=0;i<p.count;i++) {
          const z = p.getZ(i)
          if (Math.abs(z) > .11 && w.getY(i) > 0) blended.add(Math.sign(z))
          if (p.getX(i) > .06 && p.getX(i) < .2 && Math.abs(z) < .1) eye = Math.max(eye,p.getY(i))
          else disc = Math.max(disc,p.getY(i))
        }
      }
      expect(eye).toBeGreaterThan(RAY_BURIED)
      expect(disc).toBeLessThan(RAY_BURIED)
      expect(blended.size).toBe(2)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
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

it.each([false,true])('draws the feelers in behind the hood without shrinking the shell (mobile %s)',async mobile => {
  const { flexDrifter } = await import('../../src/world/creatures/seaFauna/models/shellDrifter')
  const top = new THREE.Group(), root = new THREE.Group()
  top.add(root)
  const batch = new FaunaBatch(), palette = materials(mobile)
  const j = shellDrifterJoints(root)
  shellDrifterSkin({batch,palette,mobile,random:randomStream(1)},j)
  batch.build(top,palette.fur,palette.polished,false)
  try {
    batch.triangles.forEach((n,i) => expect(n).toBeLessThanOrEqual([5000,1400,400][i]))
    for (let level=0;level<3;level++) {
      root.userData.level = level
      batch.sync()
      for (const mesh of top.children) if (mesh instanceof THREE.SkinnedMesh && mesh.visible) {
        inspect(mesh.geometry,'Shell drifter')
      }
      const bounds = (phase: number) => {
        flexDrifter(j,phase,0)
        top.updateMatrixWorld(true)
        const box = new THREE.Box3(), v = new THREE.Vector3()
        for (const mesh of top.children) if (mesh instanceof THREE.SkinnedMesh && mesh.visible) {
          const p = mesh.geometry.attributes.position
          for (let i=0;i<p.count;i++) box.expandByPoint(mesh.applyBoneTransform(i,v.fromBufferAttribute(p,i)))
        }
        return box
      }
      const inside = bounds(0), outside = bounds(4*Math.PI)
      expect(inside.min.x).toBeCloseTo(outside.min.x,5)
      expect(inside.max.x).toBeLessThan(outside.max.x)
      expect(inside.max.y).toBeCloseTo(outside.max.y,5)
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})

it.each([false, true])('keeps the turtle skinned, smooth and within budget (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const joints = turtleJoints(new THREE.Group())
  const skin = turtleSkin(ctx, joints)
  check('Green turtle', ctx.batch, joints, skin,
    ['shell','neck','head','foreL','foreR','foreBladeL','foreBladeR','hindL','hindR'], [8000,3500,900])
  ctx.palette.dispose()
})
