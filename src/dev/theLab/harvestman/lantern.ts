import * as T from 'three/webgpu'
import type { Model } from '../types'
import { coat, type Detail } from '../../../world/creatures/harvestman/coat'
import { ridge } from './index'
import { HIP, walkingStudy } from '../../../world/creatures/harvestman/walk'

const levels = ['near', 'middle', 'far'] as const
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({value, label}))

/** One crossing in the laboratory, with no route, clock or registration in a live biome. */
export function lantern() {
  const study = walkingStudy(), object = new T.Group(), ground = ridge()
  object.add(ground, study.root)
  const target = new T.Vector3()
  const whole = { yaw:1.02, pitch:.15, lens:30, at:target, across:3.55 }
  const face = { yaw:Math.PI / 2, pitch:.14, lens:22, at:target, across:.71 }
  const path = { yaw:.46, pitch:.17, lens:32, at:target, across:3.9 }
  const first = study.member.legs[0]
  const end = first.pre + first.move + first.post
  let mode = 'standing', level: Detail = 0, time = 0
  let skin = coat(study, level)
  function drop() {
    skin.removeFromParent()
    skin.geometry.dispose()
    skin.material.dispose()
    skin.skeleton.dispose()
  }
  function at(seconds: number) {
    time = Math.min(end, seconds)
    const p = study.at(time, mode !== 'crossing')
    if (mode === 'face') target.set(p.x + .07, p.y + HIP, p.z)
    else target.set(p.x + .2, p.y + .69, p.z)
  }
  at(0)
  return {
    object, dry:true, radius:4.9, study, at, end,
    get skin() { return skin },
    get view() { return mode === 'face' ? face : mode === 'crossing' ? path : whole },
    own(node: T.Object3D) { return node !== ground },
    choices() {
      return [
        { id:'pose', label:'Pose', value:mode, options:options({ standing:'Standing', face:'Face', crossing:'Over the root' }),
          set(value: string) { mode = value; at(0) } },
        { id:'detail', label:'Detail', value:levels[level], options:options({ near:'Near', middle:'Middle', far:'Far' }),
          set(value: string) {
            const next = levels.findIndex(l => l === value)
            if (next < 0 || next === level) return
            drop()
            level = next as Detail
            skin = coat(study, level)
            at(time)
          } },
      ]
    },
    update(dt: number) { if (mode === 'crossing' && time < end) at(time + dt) },
    dispose() {
      drop()
      ground.geometry.dispose()
      ground.material.dispose()
    },
  } satisfies Model & { study: typeof study; at: typeof at; end: number; skin: typeof skin }
}
