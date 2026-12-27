/**
 * The Murmur in the laboratory (issue #1094): the flock beside a vehicle that is already
 * driving. Mars is hidden from the lobby during the private playtest, so this is where the
 * first study is seen.
 *
 * The vehicle drives on a treadmill: it stays at the middle of the studio, weaving, while the
 * ground runs under it at its speed. The flock is given the vehicle's real attitude and
 * velocity, so what it draws and how its birds face is what a moving vehicle gets in a world.
 *
 * Any vehicle the game registers can be the subject. Link switches for this exhibit:
 *   murmur=<vehicle lab id>   which vehicle drives (default: the first registered)
 *   murmurT=<seconds>         hold the room clock at this moment, for matched stills
 *   murmurStep=1              the clock moves only when a capture calls window.murmurLab.step(seconds)
 *   murmurView=seat           look from the driver's seat toward the drawing
 *   murmurView=eye            the seat's view with the vehicle hidden, to tell the birds from the glass
 *   murmurView=chase          from behind the vehicle, as its driver sees it in the game
 *   murmurView=side           stand off to one side of the vehicle and the drawing ahead of it
 *   murmurView=among          fly inside the flock at the drawing's place, to see birds thin round the camera
 *   murmurHeight=<metres>     fly the vehicle this high (for aircraft)
 *   murmurBirds=<count>       draw this many birds: the laboratory applies no graphics level of its own
 */
import * as THREE from 'three/webgpu'
import { positionWorld, sin, uniform, vec3, mix } from 'three/tsl'
import { gameVehicles } from '../vehicleLab/exhibits/gameVehicles'
import type { LabState } from '../vehicleLab/types'
import { params } from '../../../shared/params'
import { Murmur } from '../../world/murmur/Murmur'
import { murmurBirdSize, murmurBirds, murmurDrawingLength } from '../../world/murmur/params'
import { T_GATHER, type MurmurPerson } from '../../world/murmur/score'
import { sampleVehicleShape, type MurmurShape } from '../../world/murmur/shape'
import type { Exhibit } from './types'

/** Speed of the treadmill, m/s: a buggy at an easy cruise. */
const SPEED = 14
const SEED = 1094

export const exhibits: Exhibit[] = [{
  id: 'murmur',
  label: 'The Murmur draws your vehicle',
  // The Creatures page stages every tile under water; a flock belongs in open air.
  category: 'FX',
  parameters: [murmurBirds.def.id, murmurBirdSize.def.id, murmurDrawingLength.def.id],
  async build(_look, ctx) {
    const query = new URLSearchParams(globalThis.location?.search ?? '')
    const entry = gameVehicles.find(v => v.id === query.get('murmur')) ?? gameVehicles[0]
    const [design] = await entry.designs()
    const model = await entry.build(design, { ...ctx, status() {} })
    const pinned = query.has('murmurT') ? Number(query.get('murmurT')) : Number.NaN
    const height = Number(query.get('murmurHeight') ?? 0) || 0
    const camera = query.get('murmurView')
    const stepped = query.get('murmurStep') === '1'
    if (query.has('murmurBirds')) params.set(murmurBirds.def.id, Number(query.get('murmurBirds')))

    const object = new THREE.Group()
    model.setLod?.(0)
    // The laboratory cycles a vehicle's special (a buggy's water wings) while it animates. Off here.
    const special = model.controls?.find(c => c.id === 'game.special')
    if (special?.kind === 'cycle') special.onChange(special.options.indexOf('Off'))
    model.object.position.y = height - model.groundY
    object.add(model.object)

    // The ground, running past: rust with darker drifts, so the vehicle's travel shows.
    const travel = uniform(new THREE.Vector2())
    const ground = new THREE.MeshBasicNodeMaterial()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const at: any = positionWorld.xz.add(travel)
    const drift = sin(at.x.mul(0.11)).mul(sin(at.y.mul(0.07).add(at.x.mul(0.03)))).mul(0.5).add(0.5)
    const stones = sin(at.x.mul(0.9)).mul(sin(at.y.mul(1.3))).mul(0.5).add(0.5)
    ground.colorNode = mix(vec3(0.56, 0.3, 0.18), vec3(0.74, 0.47, 0.3), drift).mul(stones.mul(0.12).add(0.9))
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), ground)
    floor.rotation.x = -Math.PI / 2
    object.add(floor)

    const state: LabState = {
      time: 0, night: false, headlights: false, braking: false,
      throttle: 0.5, steer: 0, pitch: 0, yaw: 0, animate: true,
    }
    // The chase view here looks exactly along the travel, over open ground.
    const view = { yaw: 0, pitch: 0, scale: 1 }
    const person: MurmurPerson = { id: 1, x: 0, y: height, z: 0, vx: 0, vy: 0, vz: -SPEED, qx: 0, qy: 0, qz: 0, qw: 1, view }
    const people = [person]
    // Start in the rest before a gather, with the vehicle already at speed.
    let clock = Number.isFinite(pinned) ? pinned : T_GATHER - 3
    const pose = (): void => {
      // A gentle weave, so the drawing has a turning subject to copy.
      const yaw = 0.3 * Math.sin(clock * (Math.PI * 2 / 21))
      model.object.rotation.set(0, yaw, 0)
      const q = model.object.quaternion
      person.qx = q.x; person.qy = q.y; person.qz = q.z; person.qw = q.w
      view.yaw = yaw
      person.vx = -Math.sin(yaw) * SPEED
      person.vz = -Math.cos(yaw) * SPEED
      state.time = clock
      state.steer = -0.3 * Math.cos(clock * (Math.PI * 2 / 21))
    }
    pose()
    model.update?.(0, state)

    let shape: MurmurShape | null = null
    try {
      shape = await sampleVehicleShape(model.object, SEED)
    } catch (error) {
      model.dispose?.()
      throw error
    }
    const murmur = new Murmur(object, {
      home: () => ({ seed: SEED, x: 0, y: 40, z: 0 }),
      roomTime: () => clock,
      people: () => people,
      shape: () => shape,
      ground: () => 0,
      target: () => ({ x: 400, z: -300 }),
    })

    const eye = model.cockpit?.eye.clone() ?? new THREE.Vector3(0, 1.4, 0)
    // From the seat the cabin and its tinted glass would stand between the camera and the sky.
    if (camera === 'seat') for (const part of model.cockpit?.hide ?? []) part.visible = false
    if (camera === 'eye') model.object.visible = false
    const from = new THREE.Vector3(), to = new THREE.Vector3()
    let owed = 0
    if (stepped) (globalThis as { murmurLab?: unknown }).murmurLab = { step(seconds: number) { owed += seconds }, clock: () => clock }
    return {
      object,
      radius: 46,
      update(frameDt) {
        // A stepped capture owns the clock: each frame it takes covers exactly the time it asked for.
        const dt = stepped ? owed : frameDt
        owed = 0
        if (!Number.isFinite(pinned)) clock += dt
        pose()
        travel.value.x += person.vx * dt
        travel.value.y += person.vz * dt
        model.update?.(dt, state)
        murmur.update()
        if (camera === 'chase' || camera === 'seat' || camera === 'eye' || camera === 'side' || camera === 'among') {
          const anchor = murmur.frame.anchor
          model.object.updateWorldMatrix(true, false)
          if (camera === 'seat' || camera === 'eye') {
            from.copy(eye).applyMatrix4(model.object.matrixWorld)
            to.fromArray(anchor)
          } else if (camera === 'chase') {
            const reach = Math.hypot(person.vx, person.vz) || 1
            const fx = person.vx / reach, fz = person.vz / reach
            from.set(-fx * 8, height + 3, -fz * 8)
            to.set(fx * 40, height + 7, fz * 40)
            if (ctx.camera.fov !== 70) { ctx.camera.fov = 70; ctx.camera.updateProjectionMatrix() }
          } else if (camera === 'among') {
            // In the thick of it, looking the way the subject travels.
            from.fromArray(anchor)
            to.set(anchor[0] + person.vx, anchor[1], anchor[2] + person.vz)
          } else {
            // Level with the space between them, low, so both sit in one frame against the sky.
            from.set(anchor[0] * 0.5 - anchor[2] * 0.95, height + 5, anchor[2] * 0.5 + anchor[0] * 0.95)
            to.set(anchor[0] * 0.55, (anchor[1] + height) * 0.6, anchor[2] * 0.55)
          }
          ctx.camera.position.copy(from)
          ctx.camera.lookAt(to)
        }
      },
      dispose() {
        murmur.dispose()
        floor.geometry.dispose()
        ground.dispose()
        model.dispose?.()
      },
    }
  },
}]
