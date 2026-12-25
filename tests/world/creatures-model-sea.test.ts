import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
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

it.each([false, true])('greets without inflating or detaching the puffer fins and eyes (mobile %s)', mobile => {
  const group = new THREE.Group(), root = new THREE.Group()
  const palette = materials(mobile), batch = new FaunaBatch()
  group.add(root)
  const joints = pufferJoints(root)
  pufferSkin({ mobile, palette, random: randomStream(1), batch }, joints)
  batch.build(group, palette.fur, palette.polished, false)
  // A visitor changes the gaze and fin strokes, never the size of the fish.
  const pivots = [joints.finL.base, joints.finR.base, joints.eyeL, joints.eyeR]
  const coats = group.children.filter(c => c.name.endsWith(' coat')) as THREE.SkinnedMesh[]
  expect(coats).toHaveLength(3)
  for (const turn of [0, -1, .45]) {
    const spot = { x: 0, y: turn ? .125 : .425, z: 0, working: 0, turn }
    posePuffer(joints, 9, 1, spot, 0)
    const body = joints.body.scale.clone(), belly = joints.belly.scale.clone()
    posePuffer(joints, 9, 1, spot, 1)
    expect(joints.body.scale).toEqual(body)
    expect(joints.belly.scale).toEqual(belly)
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

it.each([false,true])('keeps the grazing lip on the head and the paddle on the tail (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const j = sandGrazerJoints(new THREE.Group(), .55)
  expect(j.lip.parent).toBe(j.head)
  expect(j.fluke.parent).toBe(j.tail2)
  check('Sand grazer',ctx.batch,j,sandGrazerSkin(ctx,j),
    ['chest','head','lip','tail1','tail2','fluke','flipperL','flipperR'],[9000,4000,1200])
  ctx.palette.dispose()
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

it.each([false, true])('keeps the turtle skinned, smooth and within budget (mobile %s)', mobile => {
  const ctx = sample(mobile)
  const joints = turtleJoints(new THREE.Group())
  const skin = turtleSkin(ctx, joints)
  check('Green turtle', ctx.batch, joints, skin,
    ['shell','neck','head','foreL','foreR','foreBladeL','foreBladeR','hindL','hindR'], [8000,3500,900])
  ctx.palette.dispose()
})
