import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { grip, restOf, strand, type Hold, type Shares } from '../../worldFauna/skin'
import { pufferCoat } from './reefPaint'

export function pufferJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = joint(root, 'body')
  const head = joint(body, 'head', .03)
  const rear = joint(body, 'rear', -.041, .004)
  function pectoral(name: string, side: number) {
    const base = joint(body, name, .005, -.003, side*.044)
    return {
      base,
      upper: joint(base, name+' upper ray', -.006, .006, side*.02),
      lower: joint(base, name+' lower ray', -.006, -.006, side*.02),
    }
  }
  return {
    body, head, rear, belly: joint(body, 'belly', .005, .009), tail: joint(rear, 'tail', -.044, .003),
    finL: pectoral('finL',-1), finR: pectoral('finR',1),
    eyeL: joint(head, 'eyeL', .020, .018, -.028), eyeR: joint(head, 'eyeR', .020, .018, .028),
  }
}

export type PufferJoints = ReturnType<typeof pufferJoints>
export type PufferSkin = ReturnType<typeof pufferSkin>

const ivory = color(0xffefc7), honey = color(0xe9a049), umber = color(0x966537)
const crease = color(0x482b26)
const pupil = color(0x0d1926), lid = color(0xa68156), gold = color(0xf7d57c), white = color(0xe9e9e7)

const fan: Paint = (_p, top, side, t) => mix(honey, ivory,
  .18 + .44*smooth(t,.35,.96) + .25*Math.cos(14*top)*Math.abs(side))

const spots: Paint = (p, top, side, t) => {
  if (p.x < -.088) return fan(p,top,side,1-t*4)
  const base = white.clone()

  // The last ring closes the two lips on a narrow, dark seam.
  if (t === 1) return crease
  if (p.x > .09) {
    const lip = mix(ivory, honey, .24 + .54*smooth(top,-.7,.6))
    base.lerp(lip, smooth(p.x,.09,.097))
    base.lerp(crease, smooth(p.x,.094,.098)*smooth(Math.abs(side),.8,1))
  }
  return base
}

// A narrow ridge on either face keeps the fins visible even when viewed
// edge on. The roots bend with the same patch of skin as the full fins.
function distantFins(hold: Hold) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const slots: number[] = [], weights: number[] = [], shares: Shares = new Map()
  for (const s of sides) {
    const start = positions.length / 3
    for (const [x,y,z] of [
      [-.045,.021,0],[-.054,.044,0],[-.064,.051,0],[-.076,.049,0],[-.079,.042,0],[-.065,.016,0],
      [-.062,.036,s*.003],[-.062,.036,-s*.003],
    ]) {
      const p = new THREE.Vector3(x,.007+s*y,z)
      p.toArray(positions,positions.length)
      fan(p,0,0,smooth(y,.025,.056)).multiplyScalar(1.34).toArray(colors,colors.length)
      shares.clear()
      hold.weigh(p,1,shares)
      grip(shares,hold.bones,slots,weights)
    }
    for (let i=0;i<6;i++) {
      const a = start+i, b = start+(i+1)%6
      indices.push(a,b,start+6,b,a,start+7)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(positions.length/3*2),2))
  g.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(slots,4))
  g.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

export function pufferSkin(ctx: Coat, j: PufferJoints) {
  if (!ctx.batch) throw new Error('The pufferfish needs a batch for its bending fins')
  // The eyes and beak follow the head. Keep the belly between the two spine bends.
  const root = j.body.parent!, V = THREE.Vector3
  const belly = strand(root, j.body, [
    // A low cut leaves a point at the keel.
    { bone: j.belly, at: new V(0,-.004,0), way: new V(-.1,-1,0), soft: .041 },
  ])
  const front = strand(root, belly, [
    { bone: j.head, at: j.head.position, way: new V(1,0,0), soft: .021 },
  ])
  const hold = strand(root, front, [
    { bone: j.rear, at: j.rear.position, way: new V(-1,0,0), soft: .028 },
    { bone: j.tail, at: j.rear.position.clone().add(j.tail.position), way: new V(-1,0,0), soft: .022 },
  ])
  const body = new Sculpt(ctx, j.body, 'White spotted puffer', false, hold)
  // Keep the eye and mouth on the same patch of skin as the sides
  // narrow. The outer arc of the tail survives alternate rings dropping.
  body.loft([
    [-.154,.007,0,.002,.0006],[-.151,.007,0,.016,.0015],[-.144,.007,0,.026,.002],
    [-.134,.007,0,.030,.003],[-.121,.007,0,.026,.004],[-.098,.007,0,.013,.005],[-.085,.007,0,.011,.009],
    [-.069,.008,0,.021,.018],[-.052,.006,0,.035,.031],[-.031,.003,0,.048,.044],
    [-.008,.001,0,.057,.053],[.017,0,0,.060,.056],[.039,0,0,.056,.052],
    [.056,.001,0,.047,.044],[.071,.002,0,.035,.034],[.082,.003,0,.022,.026],
    [.090,.005,0,.013,.018],[.095,.005,0,.006,.012],
    [.0974,.005,0,.003,.0105],[.098,.005,0,.0009,.009],
  ], spots, { rings: 26, nearRings: ctx.mobile ? 24 : 34, steps: 1, fixedUp: [0,1,0] })
  const ridges = new Sculpt(ctx, j.body, 'Dorsal and anal fins', false, hold)
  for (const s of sides) {
    ridges.loft([[-.055,.007+s*.018,0,.011,.004],[-.06,.007+s*.034,0,.011,.003],
      [-.065,.007+s*.042,0,.012,.0025],[-.068,.007+s*.048,0,.008,.002],[-.069,.007+s*.051,0,.001]],
    fan, { rings: 8, nearRings: ctx.mobile ? 7 : 8, steps: 1, near: true })
  }
  ridges.finish()
  ctx.batch.add(j.body, false, [undefined,undefined,ctx.batch.worn ? undefined : distantFins(hold)], {
    root, bones: hold.bones, frame: restOf(j.body,root), rests: hold.bones.map(b => restOf(b,root)),
  })
  function pectoral({ base, upper, lower }: PufferJoints['finL'], s: number) {
    // The buried end follows the same skin as the flank. Out past the
    // gill the rays fan apart, with the middle shared between them.
    const out = new V(0,0,s)
    const blade = strand(root, hold, [
      { bone: base, at: new V(0,0,s*.059), way: out, soft: .009 },
      { bone: upper, at: new V(0,0,s*.069), way: out, soft: .009 },
      { bone: lower, at: base.position, way: new V(0,-1,0), soft: .014 },
    ])
    const fin = new Sculpt(ctx, base, 'Golden pectoral', false, blade)
    fin.loft([[0,0,-s*.006,.005,.003],[0,0,s*.006,.009,.004],[-.006,0,s*.021,.017,.003],
      [-.016,0,s*.032,.015,.002],[-.026,0,s*.035,.004,.001]],
    fan, { axis: [-s,0,0], rings: 10, nearRings: ctx.mobile ? 7 : 10, steps: 3 })
    return fin.finish()
  }
  function eye(pivot: THREE.Group, s: number) {
    const eye = new Sculpt(ctx, pivot, 'Puffer eyes', true)
    // The painted iris and its catchlight take over at middle distance.
    eye.loft([
      [0,0,0,.018],[.0055,.0025,s*.008,.017],
      [.0077,.0035,s*.0112,.014],[.009,.0041,s*.013,.0115],
      [.0101,.0046,s*.0147,.009],[.011,.005,s*.016,.002],
    ], (_p,top,_side,t) => [umber,lid,mix(gold,lid,smooth(top,.3,1)),gold,pupil,pupil][Math.round(t*5)].clone(),
    { axis: [-s,0,.69], rings: 10, nearRings: ctx.mobile ? 13 : 17, steps: 1, near: 'only' })
    eye.oval([.013,.009,s*.012],[.0024,.0022,.0021],0xfcffff,0,5,'only')
    return eye.finish()
  }
  return { body: body.finish(false,pufferCoat), finL: pectoral(j.finL,-1), finR: pectoral(j.finR,1),
    eyeL: eye(j.eyeL,-1), eyeR: eye(j.eyeR,1) }
}
