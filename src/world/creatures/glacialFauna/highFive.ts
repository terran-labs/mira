import * as T from 'three/webgpu'
import { registerPartner, STRIKE, type ContactPartner, type NpcContact } from '../../npcContact'
import { keepsake } from '../keepsakes'
import { padTurn, solveLimb } from '../rig'
import { palmPad } from './yetiHands'
import type { YetiSkeleton } from './yetiSkeleton'

const up = new T.Vector3(0, 1, 0)
const frame = new T.Quaternion(), head = new T.Vector3(), gaze = new T.Vector3()
const axisTurn = new T.Quaternion(1, 0, 0, 0)
const straight = new T.Quaternion()
const saved = [new T.Quaternion(), new T.Quaternion(), new T.Quaternion()]
const goal = { at: new T.Vector3(), turn: new T.Quaternion(), pad: new T.Vector3(), pole: new T.Vector3(.05, -.7, 1) }

/** The right pad faces +X on a Yeti. Solve in the skeleton's scaled root
 * frame after ordinary camp gestures, before the skin batch copies bones. */
export function highFive(b: YetiSkeleton, contact: NpcContact) {
  const arm = b.arms[1], n = contact.meetNormal, w = contact.weight
  const { root, skull } = b
  const hug = contact.hug
  const turn = Math.atan2(n.z, -n.x)
  const delta = T.MathUtils.euclideanModulo(turn - root.rotation.y + Math.PI, 2 * Math.PI) - Math.PI
  // Lead with the right shoulder so the two right hands can cross the midline.
  b.chest.rotation.y += w * (.65 + T.MathUtils.clamp(delta, -.75, .75)) + hug * delta
  if (hug) {
    // Cheek beside the hood, forearms outside the ribs and pads around the cape.
    skull.rotation.x += .24 * hug
    skull.rotation.y += .52 * hug
    skull.rotation.z -= .08 * hug
    b.jaw.rotation.z -= .11 * hug
  }
  if (!w) {
    if (hug) embrace(b, contact, hug)
    return 0
  }
  // Look down to Rey's eyes, then follow his fingers into the strike.
  const focus = T.MathUtils.smoothstep(contact.elapsed, .16, .34) * (1 - T.MathUtils.smoothstep(contact.elapsed, .57, .84))
  gaze.copy(contact.rider)
  gaze.y += .74 + contact.hop
  gaze.lerp(contact.meetPoint, focus).sub(skull.getWorldPosition(head))
  gaze.applyQuaternion(skull.parent!.getWorldQuaternion(frame).invert())
  const pitch = Math.atan2(gaze.y, Math.hypot(gaze.x, gaze.z))
  skull.rotation.set(skull.rotation.x * (1 - w),
    T.MathUtils.lerp(skull.rotation.y, T.MathUtils.clamp(Math.atan2(-gaze.z, gaze.x), -.9, .9), w),
    T.MathUtils.lerp(skull.rotation.z, T.MathUtils.clamp(pitch, -.72, .55), w) - contact.nod, 'YZX')
  root.worldToLocal(goal.at.copy(contact.meetPoint).addScaledVector(n, contact.pullback))
  root.getWorldQuaternion(frame).invert()
  goal.turn.setFromAxisAngle(up, turn).multiply(axisTurn).premultiply(frame)
  palmPad(b, goal.pad)
  saved[0].copy(arm.upper.quaternion)
  saved[1].copy(arm.lower.quaternion)
  saved[2].copy(arm.foot.quaternion)
  const miss = solveLimb(arm, root, b.spec, goal)
  arm.upper.quaternion.slerp(saved[0], 1 - w)
  arm.lower.quaternion.slerp(saved[1], 1 - w)
  arm.foot.quaternion.slerp(saved[2], 1 - w)
  arm.fingers.quaternion.slerp(straight, w)
  if (hug) embrace(b, contact, hug)
  return miss * root.scale.x
}

const inward = new T.Vector3(), fingers = new T.Vector3()
function embrace(b: YetiSkeleton, contact: NpcContact, weight: number) {
  const n = contact.meetNormal
  b.root.getWorldQuaternion(frame).invert()
  for (let i = 0; i < 2; i++) {
    const arm = b.arms[i], s = arm.s
    goal.at.copy(contact.rider).add(contact.embrace).addScaledVector(n, -.19)
    goal.at.x += s * n.z * .225
    goal.at.z -= s * n.x * .225
    goal.at.y += .19 + s * .036
    b.root.worldToLocal(goal.at)
    inward.set(n.x - s * n.z * .55, .25, n.z + s * n.x * .55).applyQuaternion(frame)
    fingers.set(s * n.z, -.16, -s * n.x).applyQuaternion(frame)
    padTurn(fingers, inward, goal.turn)
    palmPad(b, goal.pad)
    goal.pole.set(.33, -.65, s)
    saved[0].copy(arm.upper.quaternion)
    saved[1].copy(arm.lower.quaternion)
    saved[2].copy(arm.foot.quaternion)
    solveLimb(arm, b.root, b.spec, goal)
    arm.upper.quaternion.slerp(saved[0], 1 - weight)
    arm.lower.quaternion.slerp(saved[1], 1 - weight)
    arm.foot.quaternion.slerp(saved[2], 1 - weight)
    arm.fingers.rotation.z = T.MathUtils.lerp(arm.fingers.rotation.z, .54, weight)
  }
  goal.pole.set(.05, -.7, 1)
}

// A pair of short noise transients through the game's existing muted cue bus.
function clap() {
  const bus = (globalThis as { mira?: { audio?: { cueOutput?: GainNode } } }).mira?.audio?.cueOutput
  if (!bus || bus.context.state !== 'running') return
  const ctx = bus.context, noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * .105), ctx.sampleRate)
  const samples = noise.getChannelData(0)
  let seed = 1755, previous = 0
  for (let i = 0; i < samples.length; i++) {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0
    const t = i / ctx.sampleRate, raw = seed / 2147483648
    const env = .31 * Math.exp(-t * 83) + (t < .012 ? 0 : .16 * Math.exp(-55 * (t - .012)))
    samples[i] = env * (raw - previous * .58)
    previous = raw
  }
  const source = ctx.createBufferSource()
  source.buffer = noise
  source.connect(bus)
  source.onended = () => source.disconnect()
  source.start()
}

export function greetingHands(scene: T.Object3D, group: T.Group, skeletons: YetiSkeleton[]) {
  // The family is made again whenever the ground by its home is shaped. A new material is a new shader and a held frame, so the
  // mesh, its shape and its material are left to the next making (keepsakes.ts) and freed by their keeper when the world goes.
  const kept = keepsake('palm snow', () => {
    const sparks = new T.InstancedMesh(new T.OctahedronGeometry(1), new T.MeshBasicMaterial({ color: 0xffefbd }), 14)
    sparks.name = 'Palm snow'
    sparks.frustumCulled = false
    return { sparks, dispose() { sparks.dispose(); sparks.geometry.dispose(); sparks.material.dispose() } }
  })
  const { sparks } = kept
  // It may come back from a making that ended mid high-five.
  sparks.visible = false
  group.add(sparks)
  const flake = new T.Object3D()
  const partners: ContactPartner[] = skeletons.map(b => ({
    root: b.root, shoulder: b.arms[1].upper, reach: (b.spec.upper + b.spec.lower) * b.root.scale.x,
  }))
  const remove = partners.map(p => registerPartner(scene, p))
  return {
    sparks, partners,
    update() {
      sparks.visible = false
      for (let i = 0; i < partners.length; i++) {
        const contact = partners[i].contact
        if (!contact || !partners[i].root.visible) continue
        const miss = highFive(skeletons[i], contact)
        if (contact.skipHighFive) continue
        const t = contact.elapsed - STRIKE
        if (!contact.clapped && t >= 0 && t <= .12 && miss < .025) {
          contact.clapped = true
          clap()
        }
        if (!contact.clapped || t > .39) continue
        sparks.visible = true
        sparks.position.copy(contact.meetPoint)
        for (let j = 0; j < sparks.count; j++) {
          const a = j * 2.4, radius = (.55 + .17 * (j % 4)) * (t + .105)
          flake.position.set(Math.cos(a) * radius, (t + .065) * (1.72 - 4 * t - j * .18), Math.sin(a) * radius)
          flake.scale.setScalar(.019 * (1 - t / .39))
          flake.rotation.set(a, t * 9, 0)
          flake.updateMatrix()
          sparks.setMatrixAt(j, flake.matrix)
        }
        sparks.instanceMatrix.needsUpdate = true
      }
    },
    dispose() {
      for (const off of remove) off()
      sparks.removeFromParent()
      // Does nothing while the family keeps it; outside a keeping it frees the mesh, its shape and its material.
      kept.dispose()
    },
  }
}
