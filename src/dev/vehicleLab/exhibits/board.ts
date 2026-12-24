import { Group, Mesh } from 'three/webgpu'
import { craftMaterial } from '../../../vehicles/omega/craftKit'
import { EnergyHoverboard } from '../../../vehicles/rey/hoverboard'
import { farBoard } from '../../../vehicles/rey/sculptForms'
import type { LabExhibit } from '../types'

const fields = [
  ['Current', 'Twin tips with a single travelling wave.'],
  ['Cove', 'The edges curl up into a shallow cup. An echo of the rim opens out at each end.'],
  ['Needle', 'Two drawn points and a narrow, forward running line.'],
  ['Swallow', 'A split tail with a diagonal band of light flowing from rail to rail.'],
]

export const board: LabExhibit = {
  id: 'board', title: 'Rey’s hoverboard', section: 'Design studies', family: 'rey',
  async designs() {
    return fields.map(([name, note], i) => ({
      id: 'board-' + i, group: 'board', name,
      notes: [note, 'At a distance the board shares the rider’s silhouette. All four use the same far shape.'],
    }))
  },
  async build(info) {
    const object = new Group()
    const field = new EnergyHoverboard(undefined, Number(info.id.slice(-1)))
    for (let i = 0; i < 6; i++) field.update(.1, true, 12, 0, 0)
    object.add(field.object)
    // Isolate the same far form and lamp slot that are packed into the rider in play.
    const lamp = craftMaterial('lamp', 0x68dfff, { glow: 0x68dfff, glowStrength: 1.75 })
    const silhouette = new Group()
    farBoard((_, geometry) => silhouette.add(new Mesh(geometry, lamp)))
    object.add(silhouette)
    silhouette.visible = false
    let landing = false
    return {
      object, groundY: -.55, lods: ['Close', 'Medium', 'Silhouette'],
      controls: [{ kind: 'toggle', id: 'board.cushion', label: 'Landing cushion', value: false, onChange: value => { landing = value } }],
      setLod(index) {
        field.setDetail(index === 0 ? 0 : index === 1 ? 1 : 2)
        silhouette.visible = index === 2
      },
      setColors(_body, accent) { field.setTint(accent) },
      resetColors() { field.setTint('#49e6ff') },
      update(dt, state) {
        field.update(state.animate ? dt : 0, true, state.animate ? 30 * state.throttle : 12,
          state.animate ? state.steer : 0, landing ? 1 : 0)
      },
      dispose() {
        field.dispose()
        for (const child of silhouette.children) if (child instanceof Mesh) child.geometry.dispose()
        lamp.dispose()
      },
    }
  },
}

