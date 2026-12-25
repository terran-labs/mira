import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { validateShaderMesh } from '../lib/shaderScope'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { mireFins } from '../../src/world/creatures/seaFauna/mireFins'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { posePuffer } from '../../src/world/creatures/seaFauna/dwellers'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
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
  ['Mire walker', false], ['Mire walker', true], ['Mud hopper', false], ['Mud hopper', true],
] as const)('keeps the %s skinned, smooth and within budget (mobile %s)', (animal, mobile) => {
  const root = new THREE.Group(), top = new THREE.Group()
  top.add(root)
  // The batch merges separate glossy eyes into the coat beyond near range.
  // Inspect the indexed body before that merge, then check the actual draws.
  const mantle: Levels = []
  class SampleSwimmer extends FaunaBatch {
    override add(...args: Parameters<FaunaBatch['add']>) {
      if (!mantle.length && !args[1] && args[0] === root) mantle.push(...args[2])
      super.add(...args)
    }
  }
  const palette = seaSkin(mobile), batch = new SampleSwimmer()
  const coat = { mobile, palette, batch, random: randomStream(1) }
  const spinner = animal === 'Spinner'
  const fins = animal === 'Mire walker' || animal === 'Mud hopper' ? mireFins(coat) : undefined
  if (fins) {
    if (animal === 'Mire walker') {
      const j = mireWalkerJoints(root)
      expect(j.gills).toHaveLength(6)
      for (const gill of j.gills) expect(gill.parent).toBe(j.head)
      mireWalkerSkin(coat,j,fins)
    } else {
      const j = mudHopperJoints(root)
      for (const eye of j.eyes) expect(eye.parent).toBe(j.head)
      for (const { arm,tip } of j.arms) {
        expect(arm.parent).toBe(j.body)
        expect(tip.parent).toBe(arm)
      }
      mudHopperSkin(coat,j,fins)
    }
    // A submerged fin must not appear in front of the surface on a leap.
    expect(waterSortOf(fins.sample)).toBe('split')
    expect(fins.sample.children.some(c => c.userData.waterFarHalf)).toBe(true)
    inspect(fins.sample.geometry,animal + ' fin')
  }
  else if (spinner) dolphinSkin(coat,dolphinJoints(root))
  else if (animal === 'Green turtle') turtleSkin(coat,turtleJoints(root))
  else {
    const j = sandGrazerJoints(root,.55)
    expect(j.lip.parent).toBe(j.head)
    expect(j.spine.at(-1)!.parent).toBe(j.spine.at(-2))
    sandGrazerSkin(coat,j)
  }
  batch.build(top, palette.fur, palette.polished, !mobile)
  console.info(animal, batch.triangles)
  const limits = animal === 'Mire walker' ? [mobile ? 5000 : 6000,1500,400]
    : animal === 'Mud hopper' ? [3000,900,300]
    : animal === 'Sand grazer' ? [mobile ? 5000 : 9000,4000,1200]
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
  fins?.dispose()
  batch.dispose()
  palette.dispose()
})

it.each([false, true])('keeps all eight arms joined and the same reach through a colour change (mobile %s)', mobile => {
  const palette = materials(mobile)
  const build = (coat: 0 | 1) => {
    const batch = new FaunaBatch(), group = new THREE.Group(), root = new THREE.Group()
    group.add(root)
    const joints = octopusJoints(root)
    octopusSkin({ mobile, palette, random: randomStream(1), batch }, joints, coat)
    batch.build(group, palette.fur, palette.polished, false)
    const meshes = group.children.filter(c => c.name.endsWith(' coat')) as THREE.SkinnedMesh[]
    expect(meshes).toHaveLength(3)
    return { batch, group, joints, meshes }
  }
  const rust = build(0), sand = build(1)
  // An arm that stops following the curl, or a gap through the web, shows up when it reaches.
  const tips: THREE.Vector3[] = []
  for (let k = 0; k < 8; k++) {
    const joints: Parts = rust.joints
    const arm = 'arm' + k
    joints[arm+'a'].rotation.z = .45*Math.cos(k)
    for (const link of ['b','c','d','e']) joints[arm+link].rotation.y = (k%2 ? 1 : -1) * .8
    tips.push(joints[arm+'e'].localToWorld(new THREE.Vector3(.049,0,0)))
  }
  rust.group.updateMatrixWorld(true)
  rust.meshes.forEach((mesh, level) => {
    const a = mesh.geometry, b = sand.meshes[level].geometry
    inspect(a)
    inspect(b)
    // Recolouring updates a prefix of the draw. The glossy eyes sit at the end at a distance.
    for (const attr of ['position','normal','uv','skinIndex','skinWeight']) {
      expect(a.attributes[attr].array.slice(0,b.attributes[attr].array.length)).toEqual(b.attributes[attr].array)
    }
    expect(a.index!.array.slice(0,b.index!.count)).toEqual(b.index!.array)
    expect(a.attributes.color.array.slice(0,b.attributes.color.array.length)).not.toEqual(b.attributes.color.array)
    const at = skinPlacer(mesh, new THREE.Matrix4()), p = new THREE.Vector3()
    const edges: number[][] = Array.from({length:b.attributes.position.count}, () => [])
    const index = b.index!.array
    for (let i = 0; i < index.length; i += 3) {
      const u = index[i], v = index[i+1], w = index[i+2]
      edges[u].push(v)
      edges[v].push(w)
      edges[w].push(u)
    }
    // A reversed face or an open seam leaves a one-way edge on the continuous skin.
    const skin = new Set([0])
    for (const i of skin) for (const n of edges[i]) {
      if (!edges[n].includes(i)) throw Error('Open web or inside-out arm')
      skin.add(n)
    }
    const found = new Set<number>()
    for (const i of skin) {
      at(i,p)
      for (let k = 0; k < 8; k++) if (p.distanceToSquared(tips[k]) < 1e-10) found.add(k)
    }
    expect(found.size).toBe(8)
    expect(rust.batch.triangles[level]).toBeLessThanOrEqual([10000,4500,1000][level])
  })
  console.info('Octopus', rust.batch.triangles)
  rust.batch.dispose()
  sand.batch.dispose()
  palette.dispose()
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
  const group = new THREE.Group(), root = new THREE.Group()
  const palette = materials(mobile), batch = new FaunaBatch()
  group.add(root)
  const joints = pufferJoints(root)
  pufferSkin({ mobile, palette, random: randomStream(1), batch }, joints)
  batch.build(group, palette.fur, palette.polished, false)
  // A turn or a puff must never pull an eye or fin away from the body.
  const pivots = [joints.finL.base, joints.finR.base, joints.eyeL, joints.eyeR]
  const coats = group.children.filter(c => c.name.endsWith(' coat')) as THREE.SkinnedMesh[]
  expect(coats).toHaveLength(3)
  for (const turn of [0, -1, .45]) {
    posePuffer(joints, 9, 1, { x: 0, y: turn ? .125 : .425, z: 0, working: 0, turn }, 1)
    group.updateMatrixWorld(true)
    for (const mesh of coats) {
      const at = skinPlacer(mesh, new THREE.Matrix4()), index = mesh.geometry.index!.array
      const { bones } = mesh.skeleton, { skinIndex } = mesh.geometry.attributes
      const points = Array.from({length:skinIndex.count}, (_, i) => at(i, new THREE.Vector3()))
      for (const pivot of pivots) {
        const out = new THREE.Vector3(0,0,Math.sign(pivot.position.z)).transformDirection(pivot.parent!.matrixWorld)
        const ray = new THREE.Ray(pivot.getWorldPosition(new THREE.Vector3()), out)
        const hit = new THREE.Vector3()
        let inside = false
        for (let i = 0; i < index.length; i += 3) {
          const bone: THREE.Object3D = bones[skinIndex.getX(index[i])]
          if (bone !== joints.body && bone !== joints.belly && bone !== joints.head) continue
          if (ray.intersectTriangle(points[index[i]],points[index[i+1]],points[index[i+2]],false,hit)) {
            inside = true
            break
          }
        }
        expect(inside).toBe(true)
      }
    }
  }
  coats.forEach((mesh, level) => {
    inspect(mesh.geometry)
    expect(batch.triangles[level]).toBeLessThanOrEqual([3000,1200,300][level])
  })
  console.info('Puffer', batch.triangles)
  batch.dispose()
  palette.dispose()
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
