import { NextJet } from '../../../vehicles/jetgen/NextJet'
import { JET_HEADLIGHT_DEFAULT } from '../../../vehicles/jetgen/headlightBay'
import { SHIPPED_JET } from '../../../vehicles/jetgen/shipped'
import { GROUND_Y } from '../../../vehicles/jetgen/shapes'
import { bays, fitOptics, type Scheme } from '../headlights/optics'
import { beamsFrom } from '../headlights/illumination'
import type { LabExhibit } from '../types'

export const jetHeadlights: LabExhibit = {
  id: 'jet-headlights',
  title: 'Jet headlights',
  section: 'Optical studies',
  family: 'jet',
  paramGroups: [],
  defaultDesign: () => JET_HEADLIGHT_DEFAULT,
  async designs() {
    return [
      ...Object.entries(bays).map(([id, b]) => ({ id, name: b.title, notes: 'notes' in b ? [b.notes] : [] })),
      { id: 'stock', name: 'Stock protruding pods', notes: ['The former twin pods on the nose flanks.'] },
    ]
  },
  async build(info) {
    const scheme = info.id as Scheme
    const jet = new NextJet(SHIPPED_JET)
    jet.setGear(0)
    jet.setThrottle(0)
    jet.showroom()
    const optics = fitOptics(jet.object, scheme)
    const beams = beamsFrom(optics.origins, scheme === 'dual-slit' || scheme === 'wing-root-ribbon')
    jet.object.add(beams.object)
    return {
      object: jet.object,
      groundY: GROUND_Y,
      cockpit: { eye: jet.ridePosition!.position.clone() },
      inspectionTarget: optics.origins.find(origin => origin.x > 0)?.clone(),
      setColors: (body, accent) => jet.setColors(body, accent),
      resetColors: () => jet.setColors(SHIPPED_JET.paint, SHIPPED_JET.accent),
      update(_dt, state) {
        beams.object.visible = state.headlights
        optics.setLit(state.headlights)
      },
      dispose() {
        beams.dispose()
        optics.dispose()
        jet.dispose()
      },
    }
  },
}
