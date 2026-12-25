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

// Shape each section before the loft binds the skin and computes its normals.
// The upper half keeps its eye sockets. The keel lifts clear of the tail and lips.
const shapeAndPaint: Paint = (p, top, side, t) => {
  if (p.y < 0) p.y *= 1 - .4*smooth(p.x,-.089,-.056)*(1-smooth(p.x,.072,.09))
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

// The two faces meet along the rim. Light rays cross the darker membrane
// from a common root buried in the same bending skin as the tail stock.
function fins(hold: Hold, steps: number, side = 0) {
  const positions: number[] = [], colors: number[] = [], indices: number[] = []
  const slots: number[] = [], weights: number[] = [], shares: Shares = new Map()
  const vertex = (p: THREE.Vector3, shade: THREE.Color) => {
    p.toArray(positions, positions.length)
    shade.toArray(colors, colors.length)
    shares.clear()
    hold.weigh(p, 1, shares)
    grip(shares, hold.bones, slots, weights)
  }
  // One row of vertices two thirds of the way out lets the membrane
  // thin to a shared edge. Only the colour varies from ray to ray.
  const fan = (base: THREE.Vector3, reach: THREE.Vector3, arc: THREE.Vector3, height: number) => {
    const normal = new THREE.Vector3().crossVectors(reach, new THREE.Vector3(0,1,0)).normalize()
    for (const face of sides) {
      const start = positions.length / 3
      vertex(base, honey)
      for (let i = 0; i <= steps; i++) {
        const t = i/steps, angle = 3.8*(t-.5)
        const rim = base.clone().add(reach).addScaledVector(arc, Math.cos(angle))
        rim.y += height*Math.sin(angle)
        const mid = base.clone().lerp(rim, 2/3).addScaledVector(normal, face*.0015*Math.sin(t*Math.PI))
        vertex(mid, mix(honey, ivory, i%2 ? .12 : .78))
        vertex(rim, mix(honey, ivory, i%2 ? .35 : .96))
        if (!i) continue
        const a = start+2*i-1
        if (face > 0) indices.push(start,a,a+2, a,a+1,a+2, a+1,a+3,a+2)
        else indices.push(start,a+2,a, a,a+2,a+1, a+1,a+2,a+3)
      }
    }
  }
  const V = THREE.Vector3
  if (side) {
    fan(new V(.005,-.003,side*.044), new V(-.011,0,side*.021), new V(-.015,0,side*.014), .017)
  } else {
    fan(new V(-.079,.007,0), new V(-.053,0,0), new V(-.022,0,0), .030)
  }
  if (!side) for (const s of sides) for (const face of sides) {
    const start = positions.length / 3
    vertex(new THREE.Vector3(-.059, .007+s*.009, face*.0015), honey)
    for (let i = 0; i <= steps; i++) {
      const angle = 3.32*i/steps
      const x = -.063 + .018*Math.cos(angle) - .006*Math.sin(angle)
      const y = .007 + s*(.015 + .033*Math.sin(angle))
      vertex(new THREE.Vector3(x, y, 0), mix(honey, ivory, i%2 ? .16 : .92))
      if (!i) continue
      const k = start + i
      if (s === face) indices.push(start, k, k+1)
      else indices.push(start, k+1, k)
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
  const batch = ctx.batch
  if (!batch) throw new Error('The pufferfish needs a batch for its bending fins')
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
  // narrow. The fin grows from inside the narrow tail stock.
  body.loft([
    [-.101,.007,0,.010,.002],[-.094,.007,0,.012,.005],[-.085,.007,0,.011,.009],
    [-.069,.008,0,.021,.018],[-.052,.006,0,.035,.031],[-.042,.0045,0,.0418,.038],
    [-.031,.003,0,.048,.044],[-.019,.0018,0,.0535,.0495],[-.008,.001,0,.057,.053],
    [.004,0,0,.0593,.055],[.017,0,0,.060,.056],[.028,0,0,.059,.055],
    [.039,0,0,.056,.052],[.048,.0004,0,.052,.0485],[.056,.001,0,.047,.044],
    [.064,.0015,0,.0412,.039],[.071,.002,0,.035,.034],[.082,.003,0,.022,.026],
    [.090,.005,0,.013,.018],[.095,.005,0,.006,.012],
    [.0974,.005,0,.003,.0105],[.098,.005,0,.0009,.009],
  ], shapeAndPaint, { rings: 22, nearRings: ctx.mobile ? 18 : 26, steps: 1, fixedUp: [0,1,0] })
  const addFins = (skin: Hold, counts: number[], side = 0) => {
    if (!batch.worn) batch.add(j.body, false, counts.map(n => fins(skin, n, side)), {
      root, bones: skin.bones, frame: restOf(j.body,root), rests: skin.bones.map(b => restOf(b,root)),
    })
  }
  addFins(hold, [ctx.mobile ? 24 : 32, 16, 6])
  function pectoral({ base, upper, lower }: PufferJoints['finL'], s: number) {
    // The buried end follows the same skin as the flank. Out past the
    // gill the rays fan apart, with the middle shared between them.
    const out = new V(0,0,s)
    const blade = strand(root, hold, [
      { bone: base, at: new V(0,0,s*.059), way: out, soft: .009 },
      { bone: upper, at: new V(0,0,s*.069), way: out, soft: .009 },
      { bone: lower, at: base.position, way: new V(0,-1,0), soft: .014 },
    ])
    addFins(blade, [ctx.mobile ? 18 : 26, 12, 8], s)
    return base
  }
  function eye(pivot: THREE.Group, s: number) {
    const eye = new Sculpt(ctx, pivot, 'Puffer eyes', true)
    // The painted iris and its catchlight take over at middle distance.
    eye.loft([
      [0,0,0,.018],[.0055,.0025,s*.008,.017],
      [.0077,.0035,s*.0112,.014],[.009,.0041,s*.013,.0115],
      [.0101,.0046,s*.0147,.009],[.011,.005,s*.016,.002],
    ], (_p,top,_side,t) => [umber,lid,mix(gold,lid,smooth(top,.3,1)),gold,pupil,pupil][Math.round(t*5)].clone(),
    { axis: [-s,0,.69], rings: 10, nearRings: ctx.mobile ? 24 : 17, steps: 1, near: 'only' })
    eye.oval([.013,.009,s*.012],[.0024,.0022,.0021],0xfcffff,0,5,'only')
    return eye.finish()
  }
  return { body: body.finish(false,pufferCoat), finL: pectoral(j.finL,-1), finR: pectoral(j.finR,1),
    eyeL: eye(j.eyeL,-1), eyeR: eye(j.eyeR,1) }
}
