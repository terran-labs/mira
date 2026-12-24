import { Group } from 'three/webgpu'
import { generateCraft } from '../../../world/ufo/craft'
import { OPAL_SHAPES } from '../../../world/ufo/motion/opalVisitSwitch'
import type { LabExhibit } from '../types'

const profiles = [
  ['Current', 'The original encounter hull.'],
  ['Mantle', 'Broad shoulders, lowered tips and a low, wide crystal.'],
  ['Spire', 'A high keel, swept tips and a tall sliver of light.'],
  ['Lyre', 'A divided crest, recurved wings and an open crown.'],
] as const

const studies = OPAL_SHAPES.flatMap(shape => profiles.map(([name, note], opalHull) => ({
  id: shape.id + '-' + opalHull, name, notes: [shape.label + ', ' + shape.visitScale + ' m', note],
  group: shape.id, shape, opalHull,
})))

export const opal: LabExhibit = {
  id: 'opal', title: 'Opal visitors', section: 'Design studies', groupLabel: 'Shape',
  paramGroups: ['UFO Studies'],
  heading(group) { return 'Opal visitors, ' + (group ?? 'triangle') },
  async designs() { return studies },
  async build(info) {
    const { shape, opalHull } = studies.find(s => s.id === info.id)!
    const { seed, classId, form, finish: style, visitScale: scale } = shape
    // Same seed, size and finish as the visit. Rotate +X to the lab's forward axis.
    const object = new Group()
    object.rotation.y = Math.PI / 2
    const levels = ([0, 1, 2] as const).map(lod => {
      const craft = generateCraft({ seed, classId, form, scale, style, opalHull, lod })
      craft.object.visible = lod === 0
      object.add(craft.object)
      return craft
    })
    let current = 0
    return {
      object, groundY: -scale * .6, lods: ['Close', 'Medium', 'Silhouette'],
      lodDistances: [3 * scale, 10 * scale],
      setLod(index) {
        if (!levels[index] || index === current) return
        levels[current].object.visible = false
        current = index
        levels[current].object.visible = true
      },
      update(dt, state) { if (state.animate) levels[current].update(dt) },
      dispose() { for (const craft of levels) craft.dispose() },
    }
  },
}

