import { caveFalls } from './tidalFalls'
import type { Cascade } from './tidalSpring'
import type { Resident } from './geckoWildlife'
import { placeShield, walkableFloor } from './tidalClearance'
import { InstancedMesh, Matrix4, Mesh, Vector3, Vector4 } from 'three/webgpu'
import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { LateJob } from '../../../core/sliced'
import type { Pulse, djTime } from '../../../audio/geckoJam'
import { faunaRange } from '../../../../shared/faunaParams'
import { LodField, registerLodKind, lodFadeSeconds } from '../../lod/lodTransitions'
import { lodFadeValue } from '../../lod/lodFadeNode'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { localPerson, worldPeople } from '../../people'
import { headlightsEnabled } from '../../../vehicles/effects/headlights'
import { attachments, bounce, wallLight, shoreFrame, type Contacts } from './tidalRock'
import { clubCast, raveSkin } from './tidalCrowd'
import type { GeckoActor } from './geckoSocialRig'
import { canopy } from './tidalCanopy'
import { garden } from './tidalGarden'
import { Tissue, pulpit } from './tidalShapes'
import { spring } from './tidalSpring'
import { tidalLight } from './tidalLight'
import { totemsAndSigns } from './tidalTotems'
import { socialShow, slidePoint, type SocialArgs } from './geckoSocial'
import type { Circle } from './geckoSites'

const detail = registerLodKind({
  id: 'mire.tidalStage', levels: ['near', 'far'], reaches: () => [34 * faunaRange.value],
  shadow: 'none', transition: 'dither',
})
type Watch = Pick<import('../caves/Caverns').Caverns, 'watchInterior'>

/** Local cues never advance the score or change another player's dancers. */
export class Invitation {
  private lamp?: boolean
  private called = -Infinity
  private turn = 0
  private lastTurn = -Infinity
  private waving = false
  update(now: number, near: boolean, lights: boolean, wave: boolean, sway: number, horn: boolean) {
    const side = Math.sign(sway)
    const turn = Math.abs(sway) > 0.3 && side !== this.turn
    const dance = turn && now - this.lastTurn < 1.2 && this.turn !== 0
    if (turn) { this.lastTurn = now; this.turn = side }
    const cue = (this.lamp === false && lights) || (!this.waving && wave) || dance || horn
    this.lamp = lights
    this.waving = wave
    if (!near) { this.called = -Infinity; this.turn = 0; return false }
    if (!cue || now - this.called < 1.1) return false
    this.called = now
    return true
  }
  strength(now: number) {
    const t = now - this.called
    return t < 0 || t > 3 ? 0 : Math.min(1, t * 5, (3 - t) * 0.8)
  }
}

export function createTidalVenue(site: Circle, game: Game, caves: Watch, seed: number, steps: SocialArgs['steps'], seats: Resident[] = [], size = 0) {
  const { yaw, ground } = shoreFrame(site)
  const frame = new Matrix4().makeRotationY(yaw), placed = new Matrix4()
  const skin = raveSkin(), actors: GeckoActor[] = []
  const updates = new WeakMap<Mesh, (beat: number, actors: GeckoActor[], frame: Matrix4, player?: { x: number; z: number }) => void>()
  const floor = walkableFloor(site)
  const pose = new Matrix4()
  const lights = tidalLight(), lod = new LodField(detail, 1)
  const invitation = new Invitation(), wake = new Vector4()
  const player = new Vector3(), previous = new Vector3()
  const sea = site.tidal!.tidalHall!.sea - site.y
  let splashed = -Infinity, waiting = true, lastBeat = -Infinity
  let perches: Contacts['perches'] = []
  let reflect: ((active: boolean) => void) | undefined
  let live: Mesh[] = [], warming: Mesh[] = [], cancel: (() => void) | undefined
  let work: LateJob | undefined, rockId = -1, arrival = 0

  let falls: ReturnType<typeof caveFalls>, pending: ReturnType<typeof caveFalls>
  function retire(meshes: Mesh[]) {
    for (const m of meshes) {
      if (m.material === lights.glass) unregisterAcrossWater(m)
      m.removeFromParent()
      m.geometry.dispose()
      if (m instanceof InstancedMesh) m.dispose()
    }
    meshes.length = 0
  }
  function withdraw() {
    work?.drop()
    cancel?.()
    cancel = undefined
    pending?.dispose()
    pending=undefined
    retire(warming)
  }
  function* prepare(rock: Mesh) {
    const contacts = yield* attachments(site, rock)
    const light = yield* bounce(site, rock, contacts)
    const drops: Cascade[]=[]
    for (const near of [true, false]) {
      const lodLevel = near ? 0 : 1
      const mobile = resolvedQualityProfile() === 'mobile'
      const solid = new Tissue(near, mobile), glass = new Tissue(near, mobile)
      yield* canopy(solid, glass, contacts.roof, contacts.mouthRoof, ground, sea, lights.count)
      yield* wallLight(site,rock,glass)
      yield* pulpit(solid, ground)
      yield* spring(solid, glass, ground, sea, contacts.source, contacts.waterfall, near ? drops : undefined)
      yield* garden(solid, glass, contacts, ground, sea, seed)
      yield* totemsAndSigns(solid, glass, ground, sea)
      for (const tissue of [solid, glass]) {
        const clear = tissue === glass
        const mesh = new Mesh(yield* tissue.geometry(), clear ? lights.glass : lights.solid)
        mesh.visible = false
        mesh.name = mesh.material.name + (near ? ' near' : ' far')
        mesh.rotation.y = yaw
        mesh.position.set(site.x, site.y, site.z)
        mesh.userData.tidalLod = lodLevel
        if (clear) registerAcrossWater(mesh, 'above')
        game.scene.add(mesh)
        warming.push(mesh)
        yield
      }
      const cast = yield* clubCast(near, mobile, contacts.roof, sea, skin, seed, floor.constrain)
      updates.set(cast.bodies, cast.update)
      for (const mesh of [cast.bodies, ...cast.wardrobe.meshes]) {
        mesh.visible = false
        mesh.rotation.y = yaw
        mesh.position.set(site.x, site.y, site.z)
        mesh.userData.tidalLod = lodLevel
        game.scene.add(mesh)
        warming.push(mesh)
      }
    }
    // Scene membership alone is insufficient. No draw until the renderer
    // has prepared the actual buffers, including the translucent variant.
    if (!falls) pending=caveFalls(game.scene,site,drops,yaw,size)
    cancel = game.warmHiddenMeshes([...warming,...(pending?.meshes ?? [])], () => {
      if (falls) falls.refit(drops)
      else falls=pending
      pending=undefined
      retire(live)
      live = warming
      warming = []
      reflect?.(false)
      reflect = light
      reflect?.(true)
      lights.focus(contacts.roof,sea)
      perches = contacts.perches
      cancel = undefined
    })
  }
  const stop = caves.watchInterior(site.tidal!, rock => {
    if (rockId === rock.id) return
    rockId = rock.id
    withdraw()
    work = new LateJob(prepare(rock))
  })
  const response = { x: 0, z: 0, strength: 0 }
  return {
    get ready() { return live.length > 0 },
    colour: lights.colour,
    warm() { return warming.length ? [...warming,...(pending?.meshes ?? [])] : [...live,...(falls?.meshes ?? [])] },
    async cover(yieldFrame: (label: string) => Promise<void>, visit = false) {
      while (work && !work.done) await work.covered(yieldFrame, 'Tidal cave', 3)
      if (visit) {
        await game.warmArrivalMeshes([...warming,...(pending?.meshes ?? [])])
        if (live.length) arrival = 1
      }
    },
    beforeFrame() {
      if (work && !work.done) void work.sliced(1.25)
      falls?.hide()
      for (const r of seats) r.gone=true
      for (const m of live) m.visible = false
      lod.begin()
    },
    play(
      dt: number,
      centre: Vector3,
      target: { x: number; y: number; z: number },
      distance: number,
      fade: number,
      clock: ReturnType<typeof djTime>,
      beat: Pulse,
      now: number,
      count: number,
      cheer: () => void,
      draw: SocialArgs['draw'],
    ) {
      if (!live.length) return
      arrival = Math.min(1, arrival + dt / Math.max(0.001, lodFadeSeconds.value))
      const level = lod.step(0, distance, dt)
      for (let i = 0; i < live.length; i++) {
        const m = live[i]
        const l = Number(m.userData.tidalLod ?? 0)
        if (l !== level && l !== lod.from[0]) continue
        m.userData.fade = lodFadeValue(lod.mix[0], l !== level, fade * arrival)
        m.position.copy(centre)
        m.visible = true
      }
      falls?.show(dt,centre,game.camera?.position ?? centre)
      frame.setPosition(centre)
      player.copy(target).sub(centre).applyAxisAngle(up, -yaw)
      const own = game.scene.userData.playerVehicleCache?.active
      const rey = own?.kind === 'rey'
      const near = player.lengthSq() < 16 * 16
      const horn = near && !!localPerson(worldPeople())?.honked
      if (dt > 0 && invitation.update(
        now,
        near,
        headlightsEnabled.value,
        rey && !!own.waving,
        rey ? game.input.state.x + game.input.state.w : 0,
        horn,
      ) && !horn) cheer()
      response.x = player.x
      response.z = player.z
      response.strength = invitation.strength(now)
      if (dt > 0) {
        const step = player.distanceToSquared(previous)
        if (!waiting && player.y < sea + 1.9 && step > dt * dt * 0.36 && step < 16 && now - splashed > 0.57) {
          wake.set(player.x, player.z, 0, 1)
          splashed = now
        } else if (clock.remaining <= 1 && lastBeat < clock.beat - (1 - clock.remaining) && lastBeat > clock.beat - 2) {
          const p = slidePoint(1)
          wake.set(p.x, p.z, 0, 1)
          splashed = now
        }
        lastBeat = clock.beat
        waiting = false
        previous.copy(player)
      }
      wake.z = Math.min(6, Math.max(0, now - splashed) * 4)
      wake.w = Math.max(0, 1 - wake.z / 6)
      lights.update(clock, beat, wake, response.strength)
      actors.length = 0
      socialShow({
        steps,
        count,
        clock,
        perches,
        ground,
        player: response,
        draw(i, local, airborne) {
          if (i>=7 && !airborne) floor.constrain(local)
          const actor = draw(i, placed.multiplyMatrices(frame, local), airborne)
          if (actor) actors.push(actor)
          return actor
        },
      })
      let written=0
      for (const m of live) {
        if (!m.visible) continue
        const sync=updates.get(m)
        if (!sync || !(m instanceof InstancedMesh)) continue
        sync(clock.beat, actors, frame, response)
        // Near and far draw the same prefix during handover. Shield each seat once.
        for (;written<m.count && written<seats.length;written++) {
          m.getMatrixAt(written,pose)
          placeShield(seats[written],pose,frame)
        }
      }
      // Hide empty instanced accessory meshes so unused slots cost zero draw calls.
      for (const m of live) {
        if (m.visible && m instanceof InstancedMesh && m.count === 0) m.visible = false
      }
    },
    dispose() {
      falls?.dispose()
      stop()
      reflect?.(false)
      withdraw()
      retire(live)
      lights.dispose()
      skin.material.dispose()
    },
  }
}
const up = new Vector3(0, 1, 0)
