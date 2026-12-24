import { Group } from 'three/webgpu'
import { ZorbShield, ZORB_REST_ALPHA } from '../../../vehicles/zorb'
import type { LabExhibit } from '../types'

const looks = [
  ['Current', 'The existing plasma marble.'],
  ['Tide', 'Soft flowing belts curl toward the poles.'],
  ['Confluence', 'Two angled currents meet on opposite sides of the shell.'],
  ['Fan', 'Long folds of light rise from a common waist.'],
]

export const zorb: LabExhibit = {
  id: 'zorb', title: 'Zorb', section: 'Design studies',
  async designs() {
    return looks.map(([name, note], i) => ({
      id: 'zorb-' + i, group: 'zorb', name,
      notes: [note, 'The distant shell keeps only the edge light and contact glow.'],
    }))
  },
  async build(info) {
    const object = new Group()
    const shell = new ZorbShield(object)
    shell.field = Number(info.id.slice(-1))
    shell.alpha = ZORB_REST_ALPHA
    shell.tint.set('#49e6ff')
    shell.mesh.scale.setScalar(3)
    shell.tetherDir.set(.73, .3, -.6).normalize()
    shell.contact = .42
    return {
      object, groundY: -3, lods: ['Close', 'Medium', 'Silhouette'],
      setLod(index) {
        shell.setDetail(index === 0 ? 0 : index === 1 ? 1 : 2)
        shell.cheap = index === 2 ? 1 : 0
      },
      controls: [
        { kind: 'toggle', id: 'zorb.link', label: 'Grapple contact', value: false, onChange: on => { shell.tether = on ? 1 : 0 } },
        { kind: 'toggle', id: 'zorb.fold', label: 'Half open', value: false, onChange: on => {
          shell.morph.visible = on
          shell.fold = on ? .5 : 0
          shell.morphLight = on ? 1 : 0
        } },
      ],
      setColors(_body, accent) { shell.tint.set(accent) },
      resetColors() { shell.tint.set('#49e6ff') },
      dispose() { shell.dispose() },
    }
  },
}

