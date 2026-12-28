import { Matrix4, PerspectiveCamera, Quaternion, Scene, SkinnedMesh, Vector3 } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import { CREATURE_PLANS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { CHIME_NOTICE, chimeEncounter, type ChimeVisitor } from '../../src/world/creatures/obsidianFauna/chimeEncounter'
import type { Game } from '../../src/core/Game'
import { mountChime } from '../../src/world/creatures/obsidianFauna/chimeSite'
import { chimeStage } from '../../src/audio/song/chimeStage'
import { chimePlates } from '../../src/world/chime/params'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { forEachWildlife, wildlifeCompanyAt, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { createChime, type ChimeBones } from '../../src/world/creatures/obsidianFauna/chime'

// Slice the projected skin along the inside bisector of a folded elbow.
// A patch of sky enclosed by the two halves of the arm gives two disjoint
// intervals instead of one. Restrict the projection to this arm.
function checkElbow(mesh: SkinnedMesh, arm: ChimeBones['hands'][number], pose: string) {
  const { upper, lower, fold } = arm
  const into = new Matrix4().compose(lower.getWorldPosition(new Vector3()),
    fold.getWorldQuaternion(new Quaternion()), new Vector3(1,1,1)).invert()
  const at = skinPlacer(mesh, into)
  const { skinIndex, skinWeight } = mesh.geometry.attributes
  const own = mesh.skeleton.bones.map(b => b.uuid === upper.uuid || b.uuid === lower.uuid || b.uuid === fold.uuid)
  if (!own.some(Boolean)) return false
  const points: Vector3[] = []
  for (let i = 0; i < skinIndex.count; i++) {
    if (own[skinIndex.getX(i)] && skinWeight.getX(i) > 0) points[i] = at(i,new Vector3())
  }
  const spans: number[][] = [], idx = mesh.geometry.index!
  for (let i = 0; i < idx.count; i += 3) {
    const a = points[idx.getX(i)], b = points[idx.getX(i+1)], c = points[idx.getX(i+2)]
    if (!a || !b || !c || Math.min(a.y,b.y,c.y)>0 || Math.max(a.y,b.y,c.y)<0) continue
    const span: number[] = []
    for (const [p,q] of [[a,b],[b,c],[c,a]]) {
      if ((p.y > 0) !== (q.y > 0)) span.push(p.x + (q.x-p.x)*p.y/(p.y-q.y))
    }
    if (span.length) spans.push(span.sort((a,b)=>a-b))
  }
  if (!spans.length) return false // The separate polished surface has no arms.
  let end = -Infinity
  for (const [a,b] of spans.sort((a,b)=>a[0]-b[0])) {
    if (Number.isFinite(end) && a > end+.001) throw Error(`${pose} side ${arm.s} has an elbow gap from ${end} to ${a} m`)
    end = Math.max(end,b)
  }
  expect(end).toBeGreaterThan(0)
  return true
}

it.each([false,true])('keeps the resting singer visible between notes at every distance (mobile %s)', mobile => {
  const c = createChime(mobile)
  const saved = skyAccessLight.night
  try {
    skyAccessLight.night = 0
    c.pose('listen')
    expect(c.response.length()).toBe(0)
    c.pose('sing',0,2)
    const peak = c.response.z
    skyAccessLight.night = 1
    c.pose('listen')
    const rest = c.response.clone()
    expect(rest.x).toBeGreaterThan(0)
    expect(rest.y).toBeGreaterThan(rest.x)
    expect(rest.z).toBeGreaterThan(rest.y)
    for (const level of [0,1,2]) {
      c.pose('listen',level,0)
      expect(c.response).toEqual(rest)
      const keel = c.bones.breast.position.x
      c.pose('listen',level,.9)
      expect(c.bones.breast.position.x).toBeGreaterThan(keel)
      expect(c.response.z).toBeGreaterThan(rest.z)
      expect(c.response.z).toBeLessThan(peak)
      c.pose('sing',level,2)
      expect(c.response.z).toBeCloseTo(peak)
    }
  } finally {
    skyAccessLight.night = saved
    c.dispose()
  }
})

describe.each(['adult','child','elder'] as const)('Chime %s', age => {
  it('shows no holes through either elbow as the forearms fold', () => {
    const c = createChime(false,age)
    try {
      for (const name of ['listen','sing','walk','blow'] as const) {
        const times = Array.from({ length:19 }, (_,i) => i*.215)
        if (name === 'sing') times.push(1.46, 2.22)
        for (const t of times) for (const level of [0,1,2]) {
          c.pose(name,level,t)
          for (const arm of c.bones.hands) {
            const found = c.object.children.some(node => node.visible && node instanceof SkinnedMesh &&
              checkElbow(node,arm,`${name} at ${t}s level ${level}`))
            expect(found).toBe(true)
          }
        }
      }
    } finally { c.dispose() }
  })

  it.each([false, true])('keeps both grips and planted soles through detail changes (mobile %s)', mobile => {
    const c = createChime(mobile,age)
    const { hands, legs, mouth } = c.bones
    try {
      expect(c.boneCount).toBeLessThanOrEqual(32)
      expect(Math.max(...c.triangles)).toBeLessThanOrEqual(12_000)
      const p = new Vector3()
      // Compare the actual skin at the tips. A complete skeleton can still
      // leave a foot, a hand or the end of the crest behind in a coarser mesh.
      const { tailTip, crest, head, f } = c.bones
      const tips = [
        tailTip.localToWorld(new Vector3(-.38,-.117,0)),
        crest.localToWorld(new Vector3(f.bellX-crest.position.x,f.bellY-crest.position.y,0)),
        head.localToWorld(new Vector3(.439,-.06,0)),
        ...legs.map(l => l.toes.localToWorld(new Vector3(.289,.021,0))),
        ...hands.map(a => a.fingers.localToWorld(new Vector3(0,-.13,-a.s*.043))),
      ]
      for (const level of [0,1,2]) {
        c.pose('listen',level)
        const active = new Set(), gap = tips.map(() => Infinity)
        const litEyes = new Set<number>()
        c.object.traverseVisible(node => {
          if (!(node instanceof SkinnedMesh)) return
          const at = skinPlacer(node, new Matrix4())
          const { skinWeight, skinIndex, uv } = node.geometry.attributes
          for (let i = 0; i < skinWeight.count; i++) {
            for (let k = 0; k < 4; k++) {
              if (skinWeight.getComponent(i,k) > 0) active.add(node.skeleton.bones[skinIndex.getComponent(i,k)])
            }
            at(i,p)
            tips.forEach((tip,j) => { gap[j] = Math.min(gap[j], p.distanceTo(tip)) })
            // At road distance the iris must carry the glint without the small white oval.
            if (uv.getY(i) > .981) litEyes.add(Math.sign(head.worldToLocal(p).z))
          }
        })
        expect(litEyes, `eye glints at level ${level}`).toEqual(new Set([-1,1]))
        expect(active.size).toBe(c.boneCount)
        // The bell has a hollow bore. Its wall sits further from the axis.
        expect(gap[1]).toBeLessThan((f.rim + .005)*f.scale)
        expect(Math.max(...gap.filter((_,j) => j !== 1))).toBeLessThan(.04*f.scale)
        for (const pose of ['listen','sing','blow'] as const) {
          expect(c.pose(pose, level), pose).toBeLessThan(.001)
          for (const { toes, foot } of legs) {
            expect(toes.getWorldPosition(p).y).toBeCloseTo(0, 5)
            expect(toes.localToWorld(p.set(.2, 0, 0)).y).toBeCloseTo(0, 5)
            expect(foot.localToWorld(p.set(0, c.bones.heel, 0)).y).toBeGreaterThan(0)
          }
        }
      }
      const feet = legs.map(l => l.toes.localToWorld(new Vector3(.21,0,0)))
      for (let i = 0; i <= 48; i++) {
        expect(c.pose('listen', i%3, i/10)).toBeLessThan(.001)
        legs.forEach((l,j) => expect(l.toes.localToWorld(p.set(.21,0,0)).distanceTo(feet[j])).toBeLessThan(.001))
      }
      // Follow the real lathe from its first touch on the melt through
      // inflation. Neither hand may leave the cold length of the pipe.
      let firstRadius = 0
      for (let i = 0; i <= 44; i++) {
        expect(c.pose('blow',i%3,i/10), 'holding the pipe').toBeLessThan(.001)
        const end = c.bulb.localToWorld(p.set(0,1.183,0))
        if (i === 0) {
          firstRadius = c.bulb.scale.x
          expect(end.y).toBeLessThanOrEqual(0)
        }
        if (i === 44) {
          expect(end.y).toBeGreaterThan(0)
          expect(c.bulb.scale.x).toBeGreaterThan(firstRadius)
        }
        for (const { foot, s } of hands) {
          mouth.worldToLocal(foot.localToWorld(p.set(0, -.117, -s*.062)))
          expect(Math.hypot(p.y,p.z)).toBeLessThan(.001)
          expect(p.x).toBeGreaterThan(0)
          expect(p.x).toBeLessThan(.92)
        }
      }
      const hot = c.bulb.material.emissiveIntensity
      c.pose('blow',0,7)
      expect(c.bulb.material.emissiveIntensity).toBeLessThan(hot)
      for (const { foot, s } of hands) {
        mouth.worldToLocal(foot.localToWorld(p.set(0, -.117, -s*.062)))
        expect(Math.hypot(p.y,p.z)).toBeLessThan(.001)
      }
      // The glow must not jump from the breast to the bell at a level change.
      // The instrument, unlike the pipe, sounds with a closed jaw.
      const onset = [Infinity,Infinity,Infinity]
      for (let i = 0; i <= 45; i++) {
        expect(c.pose('sing',i%3,i/10)).toBeLessThan(.001)
        expect(c.bones.jaw.rotation.z).toBeCloseTo(0)
        for (let k = 0; k < 3; k++) {
          if (c.response.getComponent(k) > 0) onset[k] = Math.min(onset[k],i)
        }
      }
      expect(onset[0]).toBeLessThan(onset[1])
      expect(onset[1]).toBeLessThan(onset[2])
      expect(Number.isFinite(onset[2])).toBe(true)
      expect(c.response.length()).toBeCloseTo(0)
      // The bird can read a fixed point ahead while its pelvis rolls.
      // Check both the root-relative head and the direction of its muzzle.
      c.pose('walk',0,0)
      const skull = head.getWorldPosition(new Vector3())
      const facing = head.getWorldQuaternion(new Quaternion())
      let headRange = 0, sway = 0
      for (let i = 1; i <= 48; i++) {
        c.pose('walk',i%3,i*f.beat/48)
        headRange = Math.max(headRange, head.getWorldPosition(p).sub(c.bones.root.position).distanceTo(skull))
        sway = Math.max(sway, Math.abs(c.bones.hip.getWorldPosition(p).z))
        expect(head.getWorldQuaternion(new Quaternion()).angleTo(facing)).toBeLessThan(.001)
      }
      expect(headRange).toBeLessThan(sway)
      // Both feet cross a ridge and a cross slope. Follow two separated
      // points on each support foot so a pivot about a planted toe fails too.
      const glass = (x: number, z: number) => .08*Math.sin(3*x+.4)+.12*x-.21*z
      const stance = legs.map(() => [new Vector3(), new Vector3()])
      for (let i = 0; i <= 96; i++) {
        const cycle = i / 48
        expect(c.pose('walk', i%3, cycle*c.bones.f.beat, glass)).toBeLessThan(.001)
        legs.forEach(({ s, toes },j) => {
          const phase = (i + (s > 0 ? 0 : 24)) % 48
          if (phase === 37) {
            toes.getWorldPosition(p)
            expect(p.y).toBeGreaterThan(glass(p.x,p.z))
          }
          if (phase > 24) return
          for (const end of [-.148,.289]) {
            toes.localToWorld(p.set(end,0,0))
            expect(p.y).toBeGreaterThanOrEqual(glass(p.x,p.z)-.001)
          }
          for (let k = 0; k < 2; k++) {
            toes.localToWorld(p.set(k ? .266 : -.11,0,0))
            expect(p.y).toBeGreaterThanOrEqual(glass(p.x,p.z)-.001)
            if (!phase || !i) stance[j][k].copy(p)
            else expect(p.distanceTo(stance[j][k])).toBeLessThan(.001)
          }
        })
      }
    } finally { c.dispose() }
  })
})

describe('Chime visitor', () => {
  const car: ChimeVisitor = { id: 7, x: 0, z: 8, vx: 0, vz: 0, radius: 1.5 }

  it('listens before answering, without restarting a note on a paused frame', () => {
    const hear = chimeEncounter(1.62)
    const start = hear(17, [car])
    expect(start.cue).toBeUndefined()
    expect(hear(18, [car]).look).toBeGreaterThan(0)
    const breath = hear(19,[car]).cue!
    expect(breath.visitorId).toBe(car.id)
    expect(breath.breathAt).toBeLessThan(breath.noteAt)
    expect(breath.gain).toBe(0)
    const phrase = hear((breath.noteAt+breath.endAt)*.5,[car])
    expect(phrase.cue!.gain).toBeGreaterThan(0)
    expect(hear((breath.noteAt+breath.endAt)*.5,[])).toBe(phrase)
    expect(hear(breath.endAt,[car]).cue!.gain).toBe(0)
    expect(hear(27,[car]).cue).toBeUndefined()
  })

  it('finishes the writing before naming an offline vehicle and remembers it after a switch', () => {
    const hear = chimeEncounter(1.62)
    const hovercraft = { ...car, vehicle: 'hovercraft' as const }
    hear(0, [hovercraft])
    for (const t of [2, 4, 8, 12]) {
      const cue = hear(t, [hovercraft]).cue!
      expect(cue.plate).toBe(Math.floor(t/4))
      expect(cue.visitorId).toBeUndefined()
    }
    const answer = hear(15, [{ ...car, vehicle: 'jet' }]).cue!
    expect(answer.vehicle).toBe('hovercraft')
    expect(answer.visitorId).toBe(car.id)
    expect(answer.noteAt).toBeCloseTo(16)
  })

  it.each([undefined, 'hovercraft'] as const)('replays the room’s answer for a late listener with vehicle %s', vehicle => {
    const home = { x: 1018, z: -50, yaw: Math.PI/2, size: 2048 }
    const sent: CreatureEvent[] = []
    const singer = chimeEncounter(1.62, home)
    setCreatureRoom({ active: () => true, speaksFor: id => id === car.id, send: e => sent.push(e) })
    try {
      singer(17,[car])
      expect(singer(19,[car]).cue).toBeUndefined()
      expect(sent).toHaveLength(1)
      const record = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
      if (vehicle) record.chimeVehicle = vehicle
      expect(record.plan).toBe(CREATURE_PLANS.fireChime)
      expect(singer(record.start,[car]).cue).toBeUndefined()
      resetCreatureEvents([record])
      const t = record.start + 2
      const cue = singer(t,[{ ...car, vehicle: 'jet' }]).cue!
      expect(cue.vehicle).toBe(vehicle)
      expect(cue.visitorId).toBe(car.id)
      expect(cue.gain).toBeGreaterThan(0)
      expect(singer(t-.02,[car]).cue).toEqual(cue)
      expect(singer(t+.01,[car]).cue?.visitorId).toBe(car.id)
      const other = chimeEncounter(1.62, home)
      resetCreatureEvents([record])
      expect(other(t,[]).cue).toEqual(cue)
      expect(other(record.end,[]).cue).toBeUndefined()
      expect(sent).toHaveLength(1)
    } finally {
      resetCreatureEvents()
      setCreatureRoom(undefined)
    }
  })

  it('keeps a step and the turn of the head through a small room clock correction', () => {
    const move = chimeEncounter(1.62)
    const passing = { ...car, vz: -2 }
    move(17,[passing])
    const mid = move(20,[passing])
    expect(mid.strides).toBeGreaterThan(0)
    expect(mid.look).toBeGreaterThan(0)
    expect(move(19.98,[passing])).toEqual(mid)
    expect(move(20.02,[passing]).strides).toBeGreaterThan(mid.strides)
  })

  it.each([false,true])('steps across the path and returns without skating (along row %s)', along => {
    const c = createChime()
    const visitor = chimeEncounter(c.bones.f.beat)
    const home = c.bones.root.position.clone()
    const v = along ? { ...car, x: 9, z: 0, vx: -2 } : { ...car, vz: -2 }
    const support = c.bones.legs.map(() => new Vector3())
    const point = new Vector3()
    try {
      for (let i=0; i<=360; i++) {
        const t = 17+i/30
        const motion = visitor(t,i<165 ? [v] : [])
        expect(c.pose('listen',i%3,t,undefined,motion)).toBeLessThan(.001)
        const {root,legs} = c.bones
        if (!i) expect(root.position.distanceTo(home)).toBeLessThan(.001)
        if (i === 160) expect(along ? root.position.z : root.position.x).toBeGreaterThan(v.radius)
        for (const [j,leg] of legs.entries()) {
          leg.toes.localToWorld(point.set(-.135,0,0))
          if (i && Math.abs(point.y) < 1e-7 && Math.abs(support[j].y) < 1e-7) {
            expect(point.distanceTo(support[j])).toBeLessThan(.001)
          }
          support[j].copy(point)
        }
      }
      expect(c.bones.root.position.distanceTo(home)).toBeLessThan(.001)
    } finally { c.dispose() }
  })
})

it('keeps the singer visible at 60 m and carries its cue beyond sight until animals are switched off', () => {
  const scene = new Scene(), camera = new PerspectiveCamera()
  const game = { scene, camera, add() {}, remove() {} } as unknown as Game
  const before = faunaRange.value
  let voice = 0, word = -1
  const actor = mountChime(game, {heightAt: () => 0}, 2048, {x:0,y:0,z:0,yaw:0,site:2}, {
    seed: 982014,
    voice(site,cue) { word = site; voice = cue?.gain ?? 0 },
  })
  try {
    params.set(faunaRange.def.id,.35)
    camera.position.set(60,1.6,0)
    actor.update(.65)
    expect(actor.singer!.object.visible).toBe(true)
    expect(actor.singer!.response.z).toBeGreaterThan(0)
    camera.position.set(100,1.6,0)
    actor.update(.75)
    expect(actor.singer!.object.visible).toBe(false)
    expect(word).toBe(2)
    expect(voice).toBeGreaterThan(0)
    expect(chimeStage.part?.cue?.gain).toBe(voice)
    params.set(faunaRange.def.id,0)
    camera.position.set(1,1.6,0)
    actor.update(.85)
    expect(actor.singer!.object.visible).toBe(false)
    expect(voice).toBe(0)
    expect(chimeStage.present).toBe(false)
  } finally {
    actor.dispose()
    params.set(faunaRange.def.id,before)
  }
})

it('keeps the singer on the wildlife list as it steps aside and removes it on leaving Fire', () => {
  const before = wildlifeSourceCount()
  const scene = new Scene(), camera = new PerspectiveCamera()
  const game = { scene, camera, add() {}, remove() {} } as unknown as Game
  const site = { x: 3, y: 0, z: 2, yaw: 0, site: 0 }
  const actor = mountChime(game, {heightAt: () => 0}, 2048, site, { seed: 4 })
  const positions: number[] = []
  setWorldVehicles(() => [{id: 8, x: site.x, y: 1, z: site.z+10, vx: 0, vz: -2}])
  try {
    expect(wildlifeSourceCount()).toBe(before+1)
    // Search is available before anybody has looked at the singer.
    expect(actor.whereabouts('chime')).toMatchObject({ x:site.x, y:site.y, z:site.z })
    const search = () => creatureFinds([forEachWildlife], site, 2048).find(h => h.live === 'fire-chime')
    expect(search()).toMatchObject({ name: 'Chime', x: site.x, z: site.z })
    expect(wildlifeCompanyAt(site.x, site.z+CHIME_NOTICE-.1, 2048)).toBe(true)
    const homes: number[] = []
    forEachWildlife((x,_y,z,_r,_buffer,id,label,_admirable,notices) => {
      if (id === 'fire-chime') {
        expect(label).toBe('Chime')
        expect(notices).toBe(CHIME_NOTICE)
        homes.push(x,z)
      }
    })
    expect(homes).toEqual([site.x,site.z])
    for (const t of [0,3]) {
      actor.update(t)
      forEachWildlife((x,_y,z,r,_buffer,id) => {
        if (id !== 'fire-chime') return
        expect(r).toBeGreaterThan(0)
        expect(z).toBeCloseTo(site.z)
        positions.push(x)
      })
      expect(chimeStage.present).toBe(t === 0)
      // Move the camera out of range after the first sighting.
      camera.position.set(400,0,400)
    }
    expect(positions).toHaveLength(2)
    expect(positions[0]).toBeCloseTo(site.x)
    expect(positions[1]).toBeGreaterThan(positions[0])
    expect(search()?.x).toBeCloseTo(positions[1])
    expect(actor.whereabouts('chime')?.x).toBe(site.x)
    camera.position.set(12,1,0)
    actor.update(3.1)
    expect(chimeStage.present).toBe(true)
  } finally {
    setWorldVehicles(() => [])
    actor.dispose()
  }
  expect(wildlifeSourceCount()).toBe(before)
  expect(chimeStage.present).toBe(false)
  expect(actor.whereabouts('chime')).toBeUndefined()
})

it('protects an off-screen singer only within draw range, with wildlife on and the plates above lava', () => {
  const scene = new Scene(), camera = new PerspectiveCamera()
  camera.position.set(300,2,0)
  const game = { scene, camera, add() {}, remove() {} } as unknown as Game
  let lava = 0
  const place = { x:0, y:4, z:0, yaw:0, site:0 }
  const actor = mountChime(game, { heightAt: () => 4 }, 2048, place, { liquidHeightAt: () => lava })
  const car = { id:7, x:0, y:5, z:6, vx:0, vz:-20, radius:1.5 }
  const before = chimePlates.value, range = faunaRange.value
  const hits: number[] = []
  const found = () => creatureFinds([forEachWildlife],place,2048).some(f => f.live === 'fire-chime')
  setWorldVehicles(() => [car])
  setVehicleDeflector((id,_vx,_vy,vz) => { if (id === car.id) hits.push(vz); return true })
  try {
    actor.update(0)
    car.z = 1.5
    actor.update(.225)
    expect(hits).toHaveLength(0)
    camera.position.set(12,2,0)
    params.set(faunaRange.def.id,0)
    actor.update(1)
    expect(hits).toHaveLength(0)
    params.set(faunaRange.def.id,range)
    actor.update(2)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toBeGreaterThan(0)
    camera.position.set(1,5,2)
    params.set(chimePlates.def.id,false)
    actor.update(3)
    expect(actor.singer!.object.visible).toBe(false)
    expect(actor.whereabouts('chime')).toBeUndefined()
    expect(found()).toBe(false)
    lava = 6
    params.set(chimePlates.def.id,true)
    actor.update(4)
    expect(actor.singer!.object.visible).toBe(false)
    expect(found()).toBe(false)
    expect(hits).toHaveLength(1)
    lava = 0
    actor.update(5)
    expect(actor.singer!.object.visible).toBe(true)
    expect(found()).toBe(true)
  } finally {
    setWorldVehicles(() => [])
    setVehicleDeflector(() => false)
    params.set(chimePlates.def.id,before)
    params.set(faunaRange.def.id,range)
    actor.dispose()
  }
  expect(scene.getObjectByName('creature-zorb-shield')).toBeUndefined()
})
