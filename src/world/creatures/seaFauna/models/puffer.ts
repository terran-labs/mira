import type * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

export function pufferJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root, 'body')
  return {
    body, tail: joint(body, 'tail', -.085, .007),
    finL: joint(body, 'finL', .014, 0, -.053),
    finR: joint(body, 'finR', .014, 0, .053),
  }
}

export type PufferJoints = ReturnType<typeof pufferJoints>
export type PufferSkin = ReturnType<typeof pufferSkin>

const ivory = color(0xfff0cc), ochre = color(0xf3b33d), lagoon = color(0x386862)
const kelp = color(0x233940), amber = color(0xe5a334)

const spots: Paint = (p, top, side) => {
  const back = mix(ochre, lagoon, smooth(top, -.23, .58))
  const collar = Math.hypot(p.x-.014, p.y)
  const band = Math.abs(p.x-.054 + p.y*.38)
  const bars = (1-smooth(band, .002, .011)) * smooth(Math.abs(side), .55, .85)
  const cheek = mix(back, kelp, bars + 1-smooth(collar, .009, .015))
  const fleck = Math.sin(243*p.x + 8*top) * Math.cos(231*p.y + Math.abs(p.z)*70)
  return mix(cheek, ivory, smooth(-top, .31, .66) + smooth(fleck, .55, .91))
}

export function pufferSkin(ctx: Coat, j: PufferJoints) {
  const body = new Sculpt(ctx, j.body, 'White spotted puffer')
  const tail = new Sculpt(ctx, j.tail, 'Rounded caudal fan')
  const eyes = new Sculpt(ctx, j.body, 'Puffer eyes', true)
  const skin = { rings: 26, steps: 3, grain: .07 }
  body.loft([
    [-.098,.007,0,.005],[-.085,.007,0,.015,.009],[-.068,.006,0,.024,.018],
    [-.051,.003,0,.041,.035],[-.027,0,0,.059,.053],[.002,0,0,.068,.062],
    [.031,0,0,.066,.058],[.055,.001,0,.055,.048],[.074,.001,0,.038,.035],
    [.089,.004,0,.017,.021],[.095,.005,0,.009,.012],
  ], spots, skin)
  for (const s of sides) {
    eyes.oval([.056,.024,s*.043], [.016,.017,.013], 0xf5b94a, 0, 10)
    // Stay below Sculpt's 11 mm cutoff even when the mobile oval samples its equator.
    eyes.oval([.061,.025,s*.05], [.011,.0108,.009], 0x102335, 0, 7)
    eyes.oval([.065,.03,s*.057], [.003,.003,.002], 0xfcffff, 0, 5)
    body.oval([.094,.005+s*.004,0], [.006,.004,.01], s > 0 ? amber : ivory, 0, 5)
    body.loft([[-.052,.007+s*.027,0,.01,.004],[-.057,.007+s*.043,0,.01,.003],
      [-.067,.007+s*.052,0,.007,.002],[-.072,.007+s*.052,0,.001]],
    amber, { ...skin, rings: 7, steps: 2 })
  }
  const fan: Paint = (_p, _top, side, t) => mix(amber, ivory, smooth(t, .65, 1) + .28*Math.abs(side))
  tail.loft([[.012,0,0,.009,.005],[0,0,0,.014,.008],[-.025,0,0,.017,.004],
    [-.051,0,0,.029,.003],[-.065,0,0,.019,.002],[-.067,0,0,.004,.001]],
  fan, { ...skin, rings: 12, steps: 1 })
  function pectoral(pivot: THREE.Group, s: number) {
    const fin = new Sculpt(ctx, pivot, 'Golden pectoral')
    fin.loft([[0,0,-s*.006,.005,.003],[0,0,s*.006,.009,.004],[-.007,0,s*.019,.016,.003],
      [-.016,0,s*.029,.013,.002],[-.021,0,s*.032,.004,.001]],
    fan, { ...skin, axis: [-s,0,0], rings: 10, steps: 1 })
    return fin.finish()
  }
  return { body: body.finish(), tail: tail.finish(), finL: pectoral(j.finL,-1),
    finR: pectoral(j.finR,1), eyes: eyes.finish() }
}
