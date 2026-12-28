import { expect, it } from 'vitest'
import { Box3, Group, Matrix4, MeshStandardMaterial, PerspectiveCamera, Ray, Scene, SkinnedMesh, Vector3 } from 'three/webgpu'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { wrapDistance } from '../../shared/wrap'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { glance, walrusVisitor } from '../../src/world/creatures/iceFauna/walrus/visitor'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { createIceFauna } from '../../src/world/creatures/iceFauna'
import { walrusSkeleton, walrusBody, sizes, tusk } from '../../src/world/creatures/iceFauna/walrus/body'
import { place, walrusAt, walrusClock, ROUND } from '../../src/world/creatures/iceFauna/walrus/day'
import { LANE, MARGIN, type HaulOut } from '../../src/world/creatures/iceFauna/walrus/site'
import { walrusMotion } from '../../src/world/creatures/iceFauna/walrus/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { sharedTerrain } from './sharedTerrain'

const bank: HaulOut = { x: 0, z: 0, nx: 1, nz: 0, sea: 0, size: 2048, phase: 0, floor: (x) => Math.min(0, (x + 1) * 0.26) }

it('keeps the high and low detail skins on the same joints through a climb', () => {
  const material = new MeshStandardMaterial()
  try {
    for (const mobile of [false, true]) {
      const batch = new FaunaBatch(),
        group = new Group(),
        m = walrusSkeleton(0)
      group.add(m.root)
      try {
        drain(walrusBody(batch, m, mobile))
        const animate = drain(walrusMotion(m))
        batch.build(group, material, material, false)
        const warm = new Set(batch.warmMeshes(new PerspectiveCamera()))
        const bodies = group.children.filter((c): c is SkinnedMesh => c instanceof SkinnedMesh && !warm.has(c))
        expect(bodies).toHaveLength(3)
        for (const body of bodies) {
          const { skinIndex, skinWeight } = body.geometry.attributes
          expect(body.skeleton.bones.length).toBeLessThanOrEqual(32)
          expect(body.skeleton.bones).toContain(m.ids.neck)
          for (let i = 0; i < skinWeight.count; i++) {
            const sum = skinWeight.getX(i) + skinWeight.getY(i) + skinWeight.getZ(i) + skinWeight.getW(i)
            if (!(Math.abs(1 - sum) < 1e-5)) throw Error('Loose walrus skin at ' + i)
            for (let k = 0; k < 4; k++) if (!body.skeleton.bones[skinIndex.getComponent(i, k)]) throw Error('Lost walrus joint')
          }
        }
        for (let t = 70; t <= 112; t += 0.25) {
          const p = walrusAt(bank, 0, t, place())
          m.root.position.set(p.x, p.y, p.z)
          m.root.rotation.y = p.yaw
          animate(p, t, 0.22, bank)
          m.root.updateMatrixWorld(true)
          if (t === 82) {
            const tip = tusk(m, 0, 1).sub(m.ids.head.userData.p).applyMatrix4(m.ids.head.matrixWorld)
            expect(Math.abs(tip.y - bank.floor(tip.x, tip.z))).toBeLessThan(0.04)
          }
          for (const bone of m.bones)
            if (!bone.matrixWorld.elements.every(Number.isFinite)) throw Error('Lost ' + bone.name + ' at ' + t)
        }
      } finally {
        batch.dispose()
      }
    }
  } finally {
    material.dispose()
  }
})

// Trace the actual intersection of the two posed skins. A closed seam
// has two neighbours at every cut edge, all in the same loop.
function seams(mesh: SkinnedMesh) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes
  const index = mesh.geometry.index!.array
  const points = Array.from({ length: position.count }, () => new Vector3())
  const part = points.map((_, i) => i)
  function find(i: number) {
    while (part[i] !== i) i = part[i]
    return i
  }
  for (let f = 0; f < index.length; f += 3) {
    const group = find(index[f])
    part[find(index[f + 1])] = part[find(index[f + 2])] = group
  }

  // The free paddle folds back against the belly at rest. Follow the
  // socket from its buried rim through the upper arm, up to the elbow.
  const lower = points.map((_, i) => {
    let w = 0
    for (let k = 0; k < 4; k++) {
      const bone = mesh.skeleton.bones[skinIndex.getComponent(i, k)]
      if (/^(fore|aft)[EWT]/.test(bone.name)) w += skinWeight.getComponent(i, k)
    }
    return w >= 0.5
  })
  const limbs = new Map<number, number[]>()
  for (const [i, distal] of lower.entries()) {
    if (distal && !limbs.has(find(i))) limbs.set(find(i), [])
  }
  if (limbs.size !== 4) throw Error('Missing walrus flipper')
  const body: number[] = []
  for (let f = 0; f < index.length; f += 3) {
    const group = find(index[f])
    if (group === find(0)) body.push(f)
    else if (!lower[index[f]] && !lower[index[f + 1]] && !lower[index[f + 2]]) limbs.get(group)?.push(f)
  }

  // Bound consecutive strips together so only nearby triangles need
  // to be intersected. Refit the boxes as the animal moves.
  type Strip = { box: Box3; first: number; halves?: [Strip, Strip]; fit: () => void }
  const used = new Set<number>()
  function strip(faces: number[]): Strip {
    if (!faces.length) throw Error('Missing flipper root')
    const box = new Box3(),
      first = faces[0]
    if (faces.length === 1) {
      for (let j = first; j < first + 3; j++) used.add(index[j])
      const a = points[index[first]],
        b = points[index[first + 1]],
        c = points[index[first + 2]]
      return { box, first, fit: () => box.makeEmpty().expandByPoint(a).expandByPoint(b).expandByPoint(c) }
    }
    const mid = faces.length >> 1
    const a = strip(faces.slice(0, mid)),
      b = strip(faces.slice(mid))
    return {
      box, first, halves: [a, b],
      fit() {
        a.fit()
        b.fit()
        box.copy(a.box).union(b.box)
      },
    }
  }
  const torso = strip(body),
    roots = Array.from(limbs.values(), strip)
  const ray = new Ray(),
    hit = new Vector3()
  const edges = new Map<number, number[]>(),
    cuts: number[] = []
  function pierce(f: number, g: number) {
    for (let j = 0; j < 3; j++) {
      const i = index[f + j],
        k = index[f + ((j + 1) % 3)]
      const a = Math.min(i, k),
        b = Math.max(i, k)
      ray.origin.copy(points[a])
      ray.direction.subVectors(points[b], points[a])
      if (
        ray.intersectTriangle(points[index[g]], points[index[g + 1]], points[index[g + 2]], false, hit) &&
        hit.distanceToSquared(points[a]) <= ray.direction.lengthSq()
      ) {
        // Key each endpoint by its shared edge and opposing face.
        cuts.push((a * position.count + b) * index.length + g)
      }
    }
  }
  function trace(a: Strip, b: Strip) {
    if (!a.box.intersectsBox(b.box)) return
    if (a.halves && b.halves) {
      trace(a.halves[0], b.halves[0])
      trace(a.halves[0], b.halves[1])
      trace(a.halves[1], b.halves[0])
      trace(a.halves[1], b.halves[1])
    } else if (a.halves) {
      trace(a.halves[0], b)
      trace(a.halves[1], b)
    } else if (b.halves) {
      trace(a, b.halves[0])
      trace(a, b.halves[1])
    } else {
      cuts.length = 0
      pierce(a.first, b.first)
      pierce(b.first, a.first)
      if (!cuts.length) return
      if (cuts.length !== 2) throw Error('Ambiguous flipper crossing')
      for (const key of cuts) {
        if (!edges.has(key)) edges.set(key, [])
        edges.get(key)!.push(key === cuts[0] ? cuts[1] : cuts[0])
      }
    }
  }
  return (phase: number) => {
    const place = skinPlacer(mesh, new Matrix4())
    for (const i of used) place(i, points[i])
    torso.fit()
    for (const [i, root] of roots.entries()) {
      root.fit()
      trace(torso, root)
      const start = edges.keys().next().value
      if (start === undefined) throw Error('Detached flipper ' + i + ' at ' + phase)
      let prev = -1,
        key = start
      do {
        const pair = edges.get(key)
        if (pair?.length !== 2) throw Error('Open flipper seam ' + i + ' at ' + phase)
        edges.delete(key)
        const next = pair[0] === prev ? pair[1] : pair[0]
        prev = key
        key = next
      } while (key !== start)
      if (edges.size) throw Error('Separate flipper seam ' + i + ' at ' + phase)
    }
  }
}

it('keeps one closed seam at each shoulder and hip through the whole round', () => {
  const material = new MeshStandardMaterial()
  for (const [i] of sizes.entries()) {
    for (const mobile of [false, true]) {
      const group = new Group(),
        batch = new FaunaBatch(),
        m = walrusSkeleton(i)
      group.add(m.root)
      try {
        drain(walrusBody(batch, m, mobile))
        const animate = drain(walrusMotion(m))
        batch.build(group, material, material, false)
        const warm = new Set(batch.warmMeshes(new PerspectiveCamera()))
        const skins = group.children.filter((c): c is SkinnedMesh => c instanceof SkinnedMesh && !warm.has(c))
        expect(skins.length).toBeGreaterThan(0)
        // Only the near skin changes on mobile. Sample the common
        // middle and far skins once per animal.
        const check = (mobile ? skins.slice(0, 1) : skins).map(seams)
        const p = place()
        for (let t = 0; t < ROUND; t += 1) {
          walrusAt(bank, i, t, p)
          m.root.position.set(p.x, p.y, p.z)
          m.root.rotation.y = p.yaw
          animate(p, t, Math.sin(t) * 0.3, bank)
          m.root.updateMatrixWorld(true)
          for (const probe of check) probe(p.phase)
        }
      } finally {
        batch.dispose()
      }
    }
  }
  material.dispose()
})

it('pulls past both fixed tusk tips with the rear still in the water', () => {
  const top = { u: 0.26, y: 0.18, du: 0.32, dy: 0.018 }
  const edge = { ...bank, purchase: { 0: top, 2: top, 3: top }, floor: (x: number) => Math.min(0, (x - top.u) * 0.52) }
  for (const index of [0, 2, 3]) {
    const m = walrusSkeleton(index)
    const animate = drain(walrusMotion(m))
    const p = place()
    const tips = [-1, 1].map((s) => tusk(m, s, 1).sub(m.ids.head.userData.p))
    const pins = tips.map((tip) => tip.clone())
    let start = 0
    for (let frame = 0; frame <= 80; frame++) {
      const t = 82 + frame / 20
      walrusAt(edge, index, t - (index >= 2 ? ROUND / 2 : 0), p)
      m.root.position.set(p.x, p.y, p.z)
      m.root.rotation.y = p.yaw
      animate(p, t, Math.sin(t), edge)
      m.root.updateMatrixWorld(true)
      const hips = m.ids.hips.matrixWorld.elements
      const chest = m.ids.chest.matrixWorld.elements
      if (!frame) start = chest[12]
      if (!(hips[13] < 0 && chest[13] > hips[13] && hips[13] > edge.floor(hips[12])))
        throw Error('Rear lost support at ' + t + ' for ' + m.root.name)
      if (index === 3) continue
      for (const [i, tip] of tips.entries()) {
        const point = tip.clone().applyMatrix4(m.ids.head.matrixWorld)
        if (!frame) {
          const v = point.z - (index === 0 ? -LANE : LANE)
          expect(point.x).toBeCloseTo(top.u + top.du * v, 3)
          expect(point.y).toBeCloseTo(top.y + top.dy * v, 3)
          pins[i].copy(point)
        }
        if (point.distanceTo(pins[i]) >= 0.02) throw Error('Tusk slipped at ' + t + ' for ' + m.root.name)
      }
    }
    expect(m.ids.chest.matrixWorld.elements[12]).toBeGreaterThan(start)
  }
})

it('keeps each planted paddle and the resting belly on the same patch of ice', () => {
  // A succession of small moves can drag a flipper several metres.
  // Compare with touchdown, not just the previous frame.
  for (const [i, scale] of sizes.entries()) {
    const m = walrusSkeleton(i),
      animate = drain(walrusMotion(m)),
      p = place()
    const pads = ['foreW1', 'foreW-1', 'aftW1', 'aftW-1'].map((name) => ({
      bone: m.ids[name],
      last: undefined as { x: number; z: number } | undefined,
    }))
    let bed: { x: number; z: number } | undefined
    let planted = false
    for (let frame = 0; frame <= ROUND * 20; frame++) {
      const t = frame / 20
      walrusAt(bank, i, t, p)
      m.root.position.set(p.x, p.y, p.z)
      m.root.rotation.y = p.yaw
      animate(p, t, 0, bank)
      m.root.updateMatrixWorld(true)
      if (p.rest === 1) {
        bed ??= { x: p.x, z: p.z }
        if (Math.hypot(p.x - bed.x, p.z - bed.z) > 0.01) throw Error(m.root.name + ' drifted at rest at ' + t)
      } else bed = undefined
      for (const pad of pads) {
        const v = pad.bone.matrixWorld.elements,
          x = v[12],
          z = v[14]
        // The underside sits six centimetres below the full-sized wrist.
        if (bank.floor(x, z) < 0 || v[13] > 0.062 * scale) {
          pad.last = undefined
          continue
        }
        planted = true
        pad.last ??= { x, z }
        if (Math.hypot(x - pad.last.x, z - pad.last.z) > 0.05) throw Error(m.root.name + ' slid on ' + pad.bone.name + ' at ' + t)
      }
    }
    expect(planted, m.root.name).toBe(true)
  }
})

it('slides until the shelf drops away and finds its feet again in the shallows', () => {
  // At the same point in a stroke, the calf can swim where an adult still touches.
  for (const t of [23.5, 75]) {
    const onShelf = (i: number, depth: number) =>
      walrusAt({ ...bank, floor: () => -depth }, i, t - (i >= 2 ? ROUND / 2 : 0), place())
    for (const i of [0, 2, 3]) {
      expect(onShelf(i, 0).water).toBe(0)
      expect(onShelf(i, 0.2).water).toBeGreaterThan(0)
      expect(onShelf(i, 0.2).water).toBeLessThan(1)
      expect(onShelf(i, 1).water).toBe(1)
    }
    expect(onShelf(0, 0.4).water).toBeLessThan(1)
    expect(onShelf(2, 0.4).water).toBeLessThan(1)
    expect(onShelf(3, 0.4).water).toBe(1)
  }
})

it('makes room for a returning swimmer, keeps the calf above its mother and rests shoulder to shoulder', () => {
  const group = sizes.map(() => place())
  const rest = sizes.map(() => 0)
  let ride = false,
    catches = 0
  const previous = sizes.map(() => place())
  // Broadest part of the rib cage in metres, after scaling each body.
  const radius = [0.6, 0.45, 0.45, 0.224]
  for (let frame = 0; frame <= ROUND * 24; frame++) {
    const t = frame / 24
    for (let i = 0; i < group.length; i++) {
      const p = walrusAt(bank, i, t, group[i])
      const q = previous[i]
      if (p.act === 'rest') rest[i] += 1 / 24
      if ((i === 0 || i === 2) && p.act === 'haul out' && q.act !== 'haul out') catches++
      if (frame && !(Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < 0.5 + 1.5 / 24)) throw Error('Walrus jumped at ' + t)
      Object.assign(q, p)
      for (let j = 0; j < i; j++) {
        const b = group[j]
        const gap = Math.hypot(p.x - b.x, p.z - b.z, p.y - b.y) - radius[i] - radius[j]
        if (gap < -0.06) throw Error('Bodies cross at ' + t + ' for ' + i + ' and ' + j)
        if (i === j + 1 && p.rest === 1 && b.rest === 1 && gap > 0.1) throw Error('The heap is apart at ' + t)
      }
    }
    if (group[3].ride > 0.999) {
      ride = true
      if (group[3].y <= group[2].y || Math.hypot(group[2].x - group[3].x, group[2].z - group[3].z) > 0.3)
        throw Error('Lost rider at ' + t)
    }
  }
  expect(ride).toBe(true)
  expect(catches).toBe(2)
  expect(Math.min(...rest)).toBeGreaterThanOrEqual(150)
})

it('stops the return in the water for a parked hull, then finishes without jumping', () => {
  const clock = walrusClock()
  const car = { id: 7, x: 1, z: -LANE, y: 0, hull: 2.6 }
  const p = place()
  let x = -Infinity,
    waited = false,
    last = -Infinity
  for (let frame = 0; frame <= 120 * 30; frame++) {
    const now = 50 + frame / 30,
      parked = now < 117
    const t = clock(bank, now, parked ? [car] : [])
    walrusAt(bank, 0, t, p)
    if (parked && !(Math.hypot(p.x - car.x, p.z - car.z) > car.hull + 1.8)) throw Error('Hull entry at ' + now)
    if (parked && now > 99 && t - last < 0.001) waited = true
    if (frame && Math.abs(p.x - x) > 0.5 + 1.5 / 30) throw Error('Return jumped at ' + now)
    last = t
    x = p.x
  }
  expect(waited).toBe(true)
  expect(p.act).toBe('rest')
})

it.each([100, 135, 200])('shares the round with a fresh arrival after a %i second wait', (wait) => {
  const clock = walrusClock()
  const parked = [{ id: 7, x: 1, z: -LANE, y: 0, hull: 2.6 }]
  const group = sizes.map(() => place())
  const heat = sizes.map(() => 0)
  // Start in open water. By 90 s the bull has stopped at the parked car.
  const leave = 90 + wait
  let at = 0,
    biggestStep = 0,
    biggestFlush = 0
  for (let frame = 0; frame <= (leave + 300 - 50) * 20; frame++) {
    const now = 50 + frame / 20
    const previous = at
    at = clock(bank, now, now < leave ? parked : [])
    if (now === leave) expect(now - at).toBeGreaterThanOrEqual(wait)
    for (let i = 0; i < group.length; i++) {
      const p = group[i]
      const { x, y, z, act } = p
      walrusAt(bank, i, at, p)
      const warmth = clock.warmth(i, p, now)
      if (frame) {
        if (at - previous > 1 && (act !== 'rest' || p.act !== 'rest')) throw Error('Skipped a swim at ' + now)
        biggestStep = Math.max(biggestStep, Math.hypot(x - p.x, y - p.y, z - p.z))
        biggestFlush = Math.max(biggestFlush, Math.abs(heat[i] - warmth))
      }
      heat[i] = warmth
    }
  }
  expect(biggestStep).toBeLessThan(0.5 + 1.5 / 20)
  expect(biggestFlush).toBeLessThan(0.04)
  const fresh = walrusClock()(bank, leave + 300, [])
  expect(at).toBe(fresh)
  for (let i = 0; i < group.length; i++) {
    const guest = walrusAt(bank, i, fresh, place())
    expect(group[i]).toEqual(guest)
    expect(heat[i]).toBeCloseTo(guest.warm)
  }
})

it('waits for the room before looking over and repeats the gesture for a late visitor', () => {
  const sent: CreatureEvent[] = []
  const visitor = { id: 3, x: 4, y: 0.9, z: 13 }
  const ask = walrusVisitor()
  setCreatureRoom({ active: () => true, speaksFor: (id) => id === 3, send: (e) => sent.push(e) })
  try {
    const now = 1_800_000_000
    expect(ask(bank, now, [visitor])).toBeUndefined()
    expect(sent).toHaveLength(1)
    const accepted = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
    expect(accepted).toBeTruthy()
    resetCreatureEvents([accepted])
    const arrival = accepted.start + 5
    const earlier = ask(bank, arrival, [visitor])
    const later = walrusVisitor()(bank, arrival, [])
    const cow = walrusAt(bank, 1, arrival, place())
    expect(glance(cow, bank.size, 1, arrival, later)).toBeGreaterThan(0)
    expect(glance(cow, bank.size, 1, arrival, earlier)).toBe(glance(cow, bank.size, 1, arrival, later))
    expect(glance(cow, bank.size, 1, accepted.end, later)).toBe(0)
    resetCreatureEvents([])
    expect(ask(bank, arrival, [])).toBeUndefined()
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents([])
  }
})

it('puts the public link and the map beside open water and clears both when the lead closes', () => {
  const seed = 526290
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()),
    keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const leads = keeper.plan
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), add() {}, remove() {} } as unknown as Game
  setSeaLeads(true, (x, z) => leadEdgeAt(leads, x, z), null, leads)
  const fauna = createIceFauna({ data, game, sampler: new HeightSampler(data) })
  try {
    const h = fauna.walrusHome()
    if (!h) throw Error('No open lead for the public walrus link')
    const marks = () => {
      let count = 0
      forEachWildlifeMark((m) => {
        if (m.kind === 'walrus') count++
      })
      return count
    }
    expect(marks()).toBe(1)
    const here = fauna.whereabouts('walrus', 1800000000)!
    expect(leadEdgeAt(leads, here.x, here.z)).toBeGreaterThan(0)
    expect(here.herd).toHaveLength(3)
    for (let t = 0; t < ROUND; t += 0.5) {
      for (const i of [0, 2, 3]) {
        const p = walrusAt(h, i, t - h.phase, place())
        if (p.water > 0.99 && h.floor(p.x, p.z) > -0.6 * sizes[i]) throw Error('Swimming on ice at ' + t + ' for ' + i)
        for (const s of fauna.plan().seals)
          for (const [x, z] of [s.a, s.b]) if (wrapDistance(x, z, p.x, p.z, h.size) < MARGIN) throw Error('Walrus in the seal lane')
      }
    }
    setSeaLeads(false, () => Infinity, null)
    expect(fauna.whereabouts('walrus', 1800000000)).toBeUndefined()
    expect(marks()).toBe(0)
  } finally {
    fauna.dispose()
    setSeaLeads(false, () => Infinity, null)
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})
