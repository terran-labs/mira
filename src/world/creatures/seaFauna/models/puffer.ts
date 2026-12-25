import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strand } from '../../worldFauna/skin'

export function pufferJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root, 'body')
  const head = joint(body, 'head', .03)
  const rear = joint(body, 'rear', -.041, .004)
  function pectoral(name: string, side: number) {
    const base = joint(body, name, .005, -.003, side*.053)
    return {
      base,
      upper: joint(base, name+' upper ray', -.006, .006, side*.02),
      lower: joint(base, name+' lower ray', -.006, -.006, side*.02),
    }
  }
  return {
    body, head, rear, belly: joint(body, 'belly', .005, .009), tail: joint(rear, 'tail', -.044, .003),
    finL: pectoral('finL',-1), finR: pectoral('finR',1),
    eyeL: joint(head, 'eyeL', .024, .025, -.040), eyeR: joint(head, 'eyeR', .024, .025, .040),
  }
}

export type PufferJoints = ReturnType<typeof pufferJoints>
export type PufferSkin = ReturnType<typeof pufferSkin>

const ivory = color(0xffefc7), honey = color(0xe9a049), umber = color(0x966537)
const crease = color(0x482b26)
const lagoon = color(0x386661), kelp = color(0x193a40), pupil = color(0x0d1926)

const fan: Paint = (_p, top, side, t) => mix(honey, ivory,
  .18 + .44*smooth(t,.35,.96) + .25*Math.cos(14*top)*Math.abs(side))

const spots: Paint = (p, top, side, t) => {
  if (p.x < -.088) return fan(p,top,side,1-t*4)
  const belly = smooth(-top,.15,.65)
  const base = mix(umber, lagoon, smooth(top,-.36,.49)).lerp(ivory,belly)
  const collar = Math.hypot(p.x-.009,p.y+.002)
  const orbit = Math.hypot(p.x-.054,p.y-.025)
  const dark = 1-smooth(Math.min(collar,orbit),.016,.026)
  base.lerp(kelp,dark*smooth(Math.abs(side),.46,.8))
  // Arc the saddles towards the gill. Each one crosses a row retained on
  // the far body, with a dark row between them even on the small profile.
  const arc = 1 - top
  const back = 1 - smooth(Math.abs(p.x + .049 - .019*arc), .004, .024)
  const front = 1 - smooth(Math.abs(p.x - .027 - .011*arc), .006, .023)
  const bands = Math.max(back,front) * smooth(top,-.39,.28)
  base.lerp(ivory, .89*bands*(1-dark*.62))

  // The last ring closes the two lips on a narrow, dark seam.
  if (t === 1) return crease
  if (p.x > .09) {
    const lip = mix(ivory, honey, .24 + .54*smooth(top,-.7,.6))
    base.lerp(lip, smooth(p.x,.09,.097))
    base.lerp(crease, smooth(p.x,.094,.098)*smooth(Math.abs(side),.8,1))
  }
  return base
}

export function pufferSkin(ctx: Coat, j: PufferJoints) {
  // The eyes and beak follow the head. Keep the belly free to swell
  // between the two bends in the spine.
  const root = j.body.parent!, V = THREE.Vector3
  const belly = strand(root, j.body, [
    { bone: j.belly, at: new V(0,-.025,0), way: new V(-.19,-1,0), soft: .032 },
  ])
  const front = strand(root, belly, [
    { bone: j.head, at: j.head.position, way: new V(1,0,0), soft: .021 },
  ])
  const hold = strand(root, front, [
    { bone: j.rear, at: j.rear.position, way: new V(-1,0,0), soft: .028 },
    { bone: j.tail, at: j.rear.position.clone().add(j.tail.position), way: new V(-1,0,0), soft: .022 },
  ])
  const body = new Sculpt(ctx, j.body, 'White spotted puffer', false, hold)
  body.loft([
    [-.151,.007,0,.007,.001],[-.143,.007,0,.027,.003],
    [-.119,.007,0,.025,.004],[-.098,.007,0,.014,.006],[-.085,.007,0,.014,.01],
    [-.069,.008,0,.025,.021],[-.052,.006,0,.044,.04],[-.031,.003,0,.059,.056],
    [-.008,.001,0,.068,.064],[.017,0,0,.07,.066],[.039,0,0,.065,.061],
    [.056,.001,0,.055,.051],[.071,.002,0,.04,.039],[.082,.003,0,.024,.028],
    [.090,.005,0,.013,.018],[.095,.005,0,.006,.012],
    [.0974,.005,0,.003,.0105],[.098,.005,0,.0009,.009],
  ], spots, { rings: 23, steps: 2, fixedUp: [0,1,0] })
  for (const s of sides) {
    body.loft([[-.056,.007+s*.025,0,.01,.004],[-.059,.007+s*.04,0,.009,.003],
      [-.071,.007+s*.052,0,.008,.002],[-.081,.007+s*.053,0,.001]],
    fan, { rings: 8, steps: 1, near: true })
  }
  function pectoral({ base, upper, lower }: PufferJoints['finL'], s: number) {
    // The buried end follows the same skin as the flank. Out past the
    // gill the rays fan apart, with the middle shared between them.
    const out = new V(0,0,s)
    const blade = strand(root, hold, [
      { bone: base, at: new V(0,0,s*.068), way: out, soft: .009 },
      { bone: upper, at: new V(0,0,s*.078), way: out, soft: .009 },
      { bone: lower, at: base.position, way: new V(0,-1,0), soft: .014 },
    ])
    const fin = new Sculpt(ctx, base, 'Golden pectoral', false, blade)
    fin.loft([[0,0,-s*.006,.005,.003],[0,0,s*.006,.009,.004],[-.006,0,s*.021,.017,.003],
      [-.016,0,s*.032,.015,.002],[-.026,0,s*.035,.004,.001]],
    fan, { axis: [-s,0,0], rings: 10, steps: 1 })
    return fin.finish()
  }
  function eye(pivot: THREE.Group, s: number) {
    // The pupil, iris and two light rings face along the eye's own axis.
    const eye = new Sculpt(ctx, pivot, 'Puffer eyes', true)
    eye.loft([
      [-.006,0,-s*.009,.005],[-.003,0,-s*.005,.014],[0,0,0,.018],
      [.004,0,s*.007,.017],[.007,0,s*.011,.014],[.009,0,s*.014,.011],
      [.010,0,s*.016,.007],[.011,0,s*.017,.002],
    ], (_p,_top,_side,t) => [kelp,kelp,ivory,lagoon,honey,pupil,pupil,pupil][Math.round(t*7)].clone(),
    { axis: [-s,0,.62], rings: 12, nearRings: 15, steps: 1 })
    eye.oval([.011,.006,s*.014],[.0028,.0026,.0024],0xfcffff,0,5,'only')
    return eye.finish()
  }
  return { body: body.finish(), finL: pectoral(j.finL,-1), finR: pectoral(j.finR,1),
    eyeL: eye(j.eyeL,-1), eyeR: eye(j.eyeR,1) }
}
