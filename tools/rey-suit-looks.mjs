// A temporary wardrobe for the fixed pose in rey-suit-sheet. Nothing in the game imports it.
import * as T from 'three/webgpu'
import { attribute, float, uv } from 'three/tsl'
import { mergedMaterial, mergedSurfaces } from '../src/vehicles/skins/mergeStatic.ts'
import { loft } from '../src/vehicles/rey/sculptGeometry.ts'

export const studies = {
  current: { name: 'Current suit', finish: 'Ivory, graphite and gold' },
  A: {
    name: 'Reference-Pure Dune Ceramic', finish: 'Bone ceramic, woven sand and brushed champagne',
    ceramic: [0xeee3d0, .52, .04], enamel: [0xf6e5ce, .42, .09],
    suit: [0xc6b398, .93, 0], shell: [0xd8c5ac, .64, .05],
    metal: [0xceba9e, .51, .19], tread: [0x9c8d78, .91, 0],
    gold: [0xc29e74, .45, .24], linen: 0xf4e6d4, binding: 0xe3cfb0, mantle: .25,
  },
  B: {
    name: 'Sun-Bleached Nomad Cream', finish: 'Parchment, ochre linen and fine clay piping',
    ceramic: [0xe8ca9e, .68, .02], enamel: [0xf6dfba, .56, .04],
    suit: [0xc8a57d, .98, 0], shell: [0xdbb889, .81, .02],
    metal: [0xd4ac84, .65, .06], tread: [0xa27d62, .94, 0],
    gold: [0xc18462, .63, .07], linen: 0xe7c69d, binding: 0xc9855e, mantle: .34,
  },
  C: {
    name: 'Refined Desert-Tech Satin', finish: 'Linen ivory, sand pewter and recessed warm grey seams',
    ceramic: [0xeee9dd, .37, .14], enamel: [0xf4f0e5, .31, .15],
    suit: [0xb8ac9a, .86, .03], shell: [0xcac0ae, .44, .23],
    metal: [0xb5a68e, .39, .31], tread: [0x928773, .84, .02],
    gold: [0x998770, .38, .28], linen: 0xe4dbca, binding: 0xbbae98, mantle: 0,
  },
}

// The near body has its own packed order. The head and distant meshes use different slots.
const slots = { ceramic: 0, suit: 1, shell: 2, metal: 3, tread: 4, gold: 5, enamel: 15 }

export function wardrobe(rig) {
  const body = rig.object.getObjectByName('rey-sculpt-0').getObjectByName('rey-sculpt-body')
  const original = body.material
  const sources = mergedSurfaces.get(original)
  if (sources?.length !== 16 || sources[4].color.getHex() !== 0x172432) throw Error('Check near surface order')
  const drape = rig.views[0].drape
  const cloth = drape.object.geometry.attributes.color
  const originalColors = cloth.array.slice()
  const extras = new T.Group()
  rig.torso.add(extras)
  return id => {
    const look = studies[id]
    if (!look) throw Error('Unknown suit study')
    extras.clear()
    cloth.array.set(originalColors)
    cloth.needsUpdate = true
    body.material = original
    if (id !== 'current') {
      const next = sources.map(m => m.clone())
      for (const [key, slot] of Object.entries(slots)) {
        const [hex, roughness, metalness] = look[key]
        next[slot].color.setHex(hex)
        Object.assign(next[slot], { roughness, metalness })
      }
      // Finish values are constants inside the packed material, so rebuild the node graph.
      const material = mergedMaterial(next)
      // Fine diagonal ribs in the flexible panels only. Fade below a sample per thread.
      const thread = uv().x.mul(40).add(uv().y.mul(15))
      const visibility = float(1).sub(thread.fwidth().smoothstep(.22, .52))
      const rib = thread.mul(2 * Math.PI).cos().mul(visibility).mul(.05)
      material.colorNode = material.colorNode.mul(attribute('surfaceId', 'float').equal(slots.suit).select(rib.add(1), 1))
      body.material = material
      dressDrape(drape, look)
      collar(extras, next, look)
      if (look.mantle) gatherLinen(extras, rig, drape, look)
    }
    const palette = mergedSurfaces.get(body.material)
    return ['enamel', 'ceramic', 'suit', 'metal', 'gold'].map(key => '#' + palette[slots[key]].color.getHexString())
  }
}

function dressDrape(drape, look) {
  const { detail, tailStart, capeFolds, color } = drape
  const { sides, width } = detail
  const sample = new T.Color()
  for (let i = 0; i < tailStart; i++) {
    sample.setHex(i >= tailStart - width - 1 ? look.binding : look.linen).multiplyScalar(capeFolds.shade[i])
    color.setXYZ(i, sample.r, sample.g, sample.b)
  }
  for (let i = tailStart; i < color.count; i++) {
    const station = detail.stations[Math.floor((i - tailStart) / sides)]
    if (!station || station[2] === 'skin') continue
    const top = Math.sin((i - tailStart) % sides / sides * Math.PI * 2)
    const key = station[2] === 'lip' ? 'gold' : station[2] === 'seal' || top < -.65 ? 'suit'
      : top < 0 ? 'metal' : 'ceramic'
    sample.setHex(look[key][0])
    color.setXYZ(i, sample.r, sample.g, sample.b)
  }
  color.needsUpdate = true
}

function collar(group, surfaces, look) {
  // Step over the lower edge of the existing light. The upper few millimetres stay lit.
  group.add(new T.Mesh(loft([
    [.485, .114, .108, .005], [.491, .117, .111, .005],
    [.502, .116, .110, .005], [.504, .113, .107, .005],
  ], 48), surfaces[slots.metal]))
  // Close the gap between the rim and the base of the neck with a recessed fabric seal.
  group.add(new T.Mesh(loft([
    [.504, .106, .099, .005], [.500, .098, .091, .005],
    [.484, .080, .076, .005], [.482, .062, .058, .005],
  ], 48), surfaces[slots.suit]))
  if (!look.mantle) return
  for (const side of [-1, 1]) {
    const clasp = new T.Mesh(new T.TorusGeometry(.016, .0038, 10, 32), surfaces[slots.gold])
    clasp.position.set(side * .119, .421, -.121)
    clasp.rotation.y = -side * .4
    group.add(clasp)
    const stud = new T.Mesh(new T.SphereGeometry(.013, 24, 12), surfaces[slots.enamel])
    stud.position.copy(clasp.position)
    stud.scale.z = .46
    group.add(stud)
  }
}

// Continue the simulated cape's two open edges over the shoulders to the portrait's gathers.
// The study is posed once. The seam samples the settled drape in local torso coordinates.
function gatherLinen(group, rig, drape, look) {
  const { width, shoulder } = drape.detail
  const position = drape.object.geometry.attributes.position
  const toTorso = rig.torso.matrixWorld.clone().invert().multiply(drape.object.matrixWorld)
  const sample = new T.Vector3()
  const cloth = new T.MeshStandardMaterial({ color: look.linen, roughness: .94, side: T.DoubleSide })
  const binding = new T.MeshStandardMaterial({ color: look.binding, roughness: .81 })
  for (const side of [-1, 1]) {
    const points = [], indices = [], hem = []
    const along = shoulder * 6, across = 24
    const index = row => row * (width + 1) + (side > 0 ? width : 0)
    for (let i = 0; i <= along; i++) {
      const t = i / along, row = Math.min(shoulder - 1, Math.floor(i / 6))
      const edge = new T.Vector3().fromBufferAttribute(position, index(row))
        .lerp(sample.fromBufferAttribute(position, index(row + 1)), i / 6 - row).applyMatrix4(toTorso)
      const wrap = Math.sin(Math.PI * t)
      const lip = new T.Vector3(side * (.119 + .198 * Math.sin(t * 1.64)),
        .421 - look.mantle * t ** 1.18, -.121 - .032 * wrap + .24 * t ** 4)
      hem.push(lip)
      for (let j = 0; j <= across; j++) {
        const v = j / across
        const p = edge.clone().lerp(lip, v)
        const rise = Math.sin(v * Math.PI) * (.009 + .033 * wrap)
        const fold = (.009 + .016 * wrap) * Math.cos(v * 5 * Math.PI + .6 * t) * Math.sin(v * Math.PI)
        p.x += side * rise * t
        p.y += (.56 * rise + fold) * (1 - v)
        p.z -= rise + fold
        points.push(p.x, p.y, p.z)
        const k = i * (across + 1) + j, prev = k - across - 1
        if (i && j) indices.push(prev - 1, prev, k, prev - 1, k, k - 1)
      }
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(points, 3))
    g.setIndex(indices)
    g.computeVertexNormals()
    const mantle = new T.Mesh(g, cloth)
    mantle.receiveShadow = true
    group.add(mantle, new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(hem), 42, .0025, 6), binding))
  }
}
