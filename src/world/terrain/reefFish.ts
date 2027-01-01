import * as THREE from 'three/webgpu'

/** Distances in metres from the mouth, then height of back, belly and half width.
 * Positive Z is forward, as on the freshwater spindle. The tail fits within .83. */
type Section = readonly [number, number, number, number]
type Ray = readonly [number, number, number, number]
type Fish = {
  name: string
  scale: number
  /** Half the swept diameter and full height, with fins, before scaling. */
  reach: number
  height: number
  outline: Section[]
  dorsal: Ray[]
  anal: Ray[]
  tail: [number, number, number]
  fin: number
  edge: number
  eye: [number, number, number]
  lip: number
}

export const PARROTFISH = 2
export const REEF_FISH: Fish[] = [
  {
    name: 'Palette surgeonfish', scale: .57, reach: .49, height: .47,
    outline: [[0,-.035,-.035,0],[.018,-.01,-.055,.019],[.054,.035,-.082,.033],[.11,.113,-.119,.046],
      [.19,.168,-.158,.054],[.28,.183,-.176,.059],[.39,.18,-.168,.055],[.49,.152,-.142,.046],
      [.57,.107,-.099,.033],[.62,.055,-.053,.02],[.665,.03,-.034,.014],[.704,.033,-.037,.011],[.71,0,0,0]],
    dorsal: [[.15,.112,.14,.138],[.19,.159,.192,.195],[.27,.17,.278,.222],[.36,.17,.38,.226],
      [.46,.145,.49,.211],[.54,.11,.59,.168],[.6,.047,.625,.116],[.645,.03,.636,.067]],
    anal: [[.33,-.164,.326,-.174],[.39,-.145,.405,-.199],[.45,-.136,.493,-.185],
      [.54,-.102,.571,-.156],[.59,-.059,.63,-.105],[.642,-.03,.634,-.066]],
    tail: [.132,.755,.03], fin: 0x123188, edge: 0x51d4ff, eye: [.122,.056,.026], lip: -.035,
  },
  {
    name: 'Yellow and blue fusilier', scale: .61, reach: .47, height: .30,
    outline: [[0,.005,.005,0],[.019,.024,-.011,.012],[.045,.036,-.028,.022],[.09,.059,-.049,.033],
      [.16,.082,-.08,.043],[.246,.098,-.094,.05],[.327,.097,-.091,.048],[.42,.082,-.077,.042],
      [.53,.055,-.051,.032],[.61,.032,-.03,.02],[.67,.023,-.021,.013],[.703,.026,-.025,.009],[.71,0,0,0]],
    dorsal: [[.198,.078,.191,.091],[.23,.08,.248,.151],[.27,.089,.296,.15],[.33,.09,.36,.128],
      [.43,.067,.462,.094],[.53,.043,.579,.071],[.59,.023,.617,.041]],
    anal: [[.37,-.075,.396,-.09],[.42,-.065,.478,-.105],[.5,-.045,.562,-.075],[.59,-.025,.609,-.048]],
    tail: [.116,.721,.015], fin: 0x399ccc, edge: 0xd5f5f8, eye: [.098,.024,.022], lip: .005,
  },
  {
    name: 'Steephead parrotfish', scale: .94, reach: .49, height: .42,
    outline: [[0,-.053,-.053,0],[.011,-.024,-.062,.023],[.029,-.017,-.081,.035],[.042,.039,-.091,.047],
      [.071,.095,-.106,.061],[.136,.129,-.126,.073],[.23,.145,-.133,.079],[.344,.135,-.117,.075],
      [.468,.106,-.084,.059],[.564,.075,-.063,.04],[.645,.05,-.047,.023],[.697,.057,-.051,.017],[.706,0,0,0]],
    dorsal: [[.165,.12,.18,.147],[.201,.129,.237,.186],[.268,.12,.301,.184],[.377,.111,.414,.172],
      [.483,.089,.522,.15],[.55,.067,.587,.129],[.606,.047,.66,.09],[.628,.043,.642,.055]],
    anal: [[.351,-.105,.356,-.111],[.39,-.095,.451,-.132],[.49,-.07,.533,-.12],
      [.565,-.051,.636,-.095],[.615,-.04,.648,-.063]],
    tail: [.15,.759,.046], fin: 0x007878, edge: 0x56f4d0, eye: [.145,.054,.022], lip: -.054,
  },
  {
    name: 'Schooling bannerfish', scale: .49, reach: .68, height: .78,
    outline: [[0,-.054,-.054,0],[.017,-.035,-.071,.016],[.055,-.012,-.079,.026],[.114,.076,-.13,.038],
      [.177,.147,-.166,.046],[.258,.208,-.191,.054],[.339,.22,-.194,.055],[.409,.188,-.181,.049],
      [.501,.132,-.145,.037],[.585,.084,-.084,.023],[.641,.041,-.04,.014],[.682,.04,-.04,.012],[.69,0,0,0]],
    dorsal: [[.18,.123,.194,.174],[.25,.18,.296,.298],[.307,.202,.355,.312],[.36,.19,.407,.278],
      [.433,.155,.5,.234],[.529,.102,.611,.179],[.597,.06,.654,.118],[.639,.027,.647,.071]],
    anal: [[.284,-.16,.319,-.207],[.35,-.164,.435,-.25],[.419,-.147,.507,-.24],
      [.51,-.113,.616,-.171],[.584,-.054,.64,-.127],[.626,-.034,.634,-.081]],
    tail: [.111,.825,.038], fin: 0x282838, edge: 0xfff1bb, eye: [.13,.027,.028], lip: -.054,
  },
]

export const REEF_SWELL = .03
export const SIZE_SPREAD = .12

/** Two loose arcs, with the longer one holding more fish. Across arcs the
 * radial gap alone suffices. Along each arc the shortest chord suffices.
 * Both include the largest neighbours at the tightest part of their orbit. */
export function reefFormation(kind: number, n: number, r: number) {
  const { scale, reach, height } = REEF_FISH[kind]
  const gap = (2*reach+height)*scale*(1+SIZE_SPREAD)/(1-REEF_SWELL)
  const scatter = Math.min(.26, .085*r)
  const outer = Math.max(1.1*r, 2.81-scatter)
  const inner = outer - gap - scatter
  const outside = Math.round(n*outer/(outer+inner))
  const spread = kind === PARROTFISH ? 4 : 2.35
  function arc(radius: number, count: number) {
    const chord = 2*Math.asin(gap/(2*radius))
    const step = Math.max(chord, Math.min(spread/count, 1.8*chord))
    // Keep the gap across the end of the arc too.
    const spare = Math.max(0, Math.min(.55*step, (5.98-count*step)/Math.max(1,count-1)))
    let angle = 0
    return (jitter: number) => {
      const at = angle
      angle += step + spare*jitter
      return at
    }
  }
  const outerArc = arc(outer, outside), innerArc = arc(inner, n-outside)
  return (i: number, jitter: number, offset: number) => {
    // Interleave the two so the lower densities on a phone show both.
    const far = Math.round((i+1)*outside/n) > Math.round(i*outside/n)
    return {
      radius: (far ? outer : inner) + offset*scatter,
      lag: far ? outerArc(jitter) : innerArc(jitter) + .54*gap/outer,
    }
  }
}

// Body paint is projected from both sides in the rest pose. The tail beat never
// moves an eye or a gill over the scales. Fins carry their own colours instead.
const width = 256, height = 144, pitch = .0034
const ink = 0x091333, gold = 0xffcf30, pearl = 0xfff5cf
function blend(a: number, b: number, t: number) {
  if (t <= 0) return a
  if (t >= 1) return b
  const r = a >> 16, g = (a >> 8) & 255, blue = a & 255
  return ((r + ((b >> 16)-r)*t) << 16) | ((g + (((b >> 8)&255)-g)*t) << 8) | (blue + ((b&255)-blue)*t)
}

function pigment(kind: number, d: number, y: number) {
  const fish = REEF_FISH[kind], [x, h, r] = fish.eye
  const a = (d-x)/r, b = (y-h)/r
  const eye = a*a + b*b
  if (eye < 1.25) {
    if ((a+.29)**2 + (b-.41)**2 < .046) return 0xffffff
    if (eye < .42) return 0x040e1a
    if (eye < .93) return blend(0xffb627, 0xfffada, .35 - b*.62)
    return 0x172a45
  }
  let c: number
  if (kind === 0) {
    c = blend(0x459fff, 0x1729df, y*3+.4)
    // A curved palette around a blue window. Blend the two lobes before
    // colouring them so their meeting point has neither a ledge nor a cusp.
    const arch = .131 - (d-.34)**2 * 1.65
    const line = ((d-.328)/.234)**2 + ((y-arch)/.036)**2
    const lobe = ((d-.49)/.173)**2 + ((y-.012+.30*(d-.49))/.104)**2
    const window = ((d-.32)/.137)**2 + ((y-.048)/.061)**2
    const smooth = Math.max(0, .6-Math.abs(line-lobe))
    const patch = Math.min(line,lobe) - smooth*smooth/2.4
    c = blend(c,ink, Math.min((1.12-patch)*4.1, (window-.89)*4.5))
    c = blend(c,gold, (d-.556-2*Math.sqrt(y*y+.00014))*100)
  } else if (kind === 1) {
    c = blend(0xdffffa, 0x087ace, .4 + y*16)
    if (y > .075 - .34*(d-.4)) c = gold
    else if (Math.abs(y - .004 - .013*Math.sin(5*d)) < .004) c = 0x93eeff
  } else if (kind === 2) {
    c = blend(0x55e6bf, 0x00626f, .5+y*4.1)
    if (d < .21 && ((d-.132)/.073)**2 + ((y+.018)/.049)**2 < 1) c = 0xffc452
    if (d > .22) {
      const row = y*35, v = row-Math.round(row)
      const u = d*24 + .5*Math.round(row) + v*v
      if (Math.abs(u-Math.round(u)) < .115 && Math.abs(v) < .4) c = blend(c,0xff8198,.83)
    } else {
      if (Math.abs(y - .02 - .019*Math.cos(38*d)) < .005 || Math.abs(y+.077-.21*d) < .004) c = 0x26f1dd
      if (d < .034 + .09*(y+.05) && y < -.013) c = 0xfcf2d9
    }
  } else {
    const band = d - .41*y
    c = band > .148 && band < .266 || band > .406 && band < .577 ? 0x11162b : 0xfff9e7
    if (d > .549 && y > .23 - (d-.47)*1.8) c = gold
    if (d < .052 && y < -.032) c = 0x303043
  }
  // A short smile with a dark corner. A narrow highlight borders the operculum.
  if (d < .069 && Math.abs(y - fish.lip - 2*d*d) < .0036) return 0x171226
  const v = (y-h*.33)/(.6*x)
  const cut = d - x*1.94 + .039*v*v
  if (v > -1.1 && v < .72 && Math.abs(cut)<.006) return blend(c,cut < 0 ? 0xc1fff6 : ink,.63)
  return c
}

export function reefPigments() {
  const data = new Uint8Array(width * height * REEF_FISH.length * 4)
  const map = new THREE.DataTexture(data, width, height * REEF_FISH.length)
  map.colorSpace = THREE.SRGBColorSpace
  map.generateMipmaps = true
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  return map
}

/** Work in strips so the first coat can be painted during shader warmup. */
export function* paintReefFish(map: THREE.DataTexture) {
  const data = map.image.data
  if (!data) throw new Error('Reef fish paint needs a pixel buffer')
  let i = 0
  for (let k = 0; k < REEF_FISH.length; k++) {
    for (let j = 0; j < height; j++) {
      for (let x = 0; x < width; x++) {
        const c = pigment(k, (x+.5)*pitch, (j+.5-height/2)*pitch)
        data[i++] = c >> 16; data[i++] = c >> 8; data[i++] = c; data[i++] = 255
      }
      if (j % 12 === 11) yield
    }
  }
  map.needsUpdate = true
}

export function reefFish(kind: number) {
  const shape = REEF_FISH[kind]
  const pos: number[] = [], col: number[] = [], surf: number[] = [], index: number[] = []
  const rgb = new THREE.Color()
  function point(d: number, y: number, x: number, pigment: number | null, edge: number) {
    const u = d/.83, i = pos.length/3
    pos.push(x,y,.42-d)
    // Reuse the three colour channels to stay within eight vertex buffers.
    if (pigment === null) col.push(d/(pitch*width), (kind+.5+y/(pitch*height))/REEF_FISH.length, -1)
    else { rgb.setHex(pigment); col.push(rgb.r,rgb.g,rgb.b) }
    surf.push(u*u,u,edge,pigment === null ? 0 : 1)
    return i
  }
  const sides = 10
  let last: number[] = []
  for (const [d,top,bottom,w] of shape.outline) {
    const row: number[] = []
    for (let i = 0; i < sides; i++) {
      const angle = i*Math.PI*2/sides, v = Math.sin(angle)
      row.push(!w && i ? row[0] : point(d,(top+bottom+(top-bottom)*v)/2,w*Math.cos(angle),null,v))
    }
    if (last.length) for (let i = 0; i < sides; i++) {
      const j = (i+1)%sides
      if (last[i] !== last[j]) index.push(last[i],row[i],last[j])
      if (row[i] !== row[j]) index.push(row[i],row[j],last[j])
    }
    last = row
  }

  // Continuous fans, with the base buried just inside the back or belly.
  function fan(rays: Ray[], dorsal: boolean) {
    let prev = -1
    for (const [d,y,s,t] of rays) {
      let colour = shape.fin, trim = shape.edge
      if ((kind === 1 || kind === 3) && dorsal && s > .45) colour = trim = gold
      if (kind === 3 && !dorsal) colour = trim = s < .4 || s > .56 ? pearl : ink
      if (kind === 3 && dorsal && (s < .39 || y >= .25)) colour = trim = pearl
      const end = point(s,t,0,trim,1)
      point(d,y,0,colour,0)
      if (prev >= 0) index.push(prev,prev+1,end, end,prev+1,end+1)
      prev = end
    }
  }
  fan(shape.dorsal,true)
  fan(shape.anal,false)
  if (kind === 3) fan([[.279,.25,.324,.273],[.345,.36,.378,.348],[.457,.425,.463,.404],
    [.586,.455,.587,.44],[.72,.454,.72,.445],[.835,.476,.834,.472]],true)

  // Fork depth and the length of the outer lobes distinguish each tail.
  const [span, cleft, root] = shape.tail
  const start = pos.length/3
  // Carry the outer rays around each tip instead of cutting the lobe flat.
  const tips = [[.86,.003],[.92,.008],[.965,.014],[.992,.023],[1,.035]]
  const half = 5 + tips.length
  for (let i = 0; i <= 2*half; i++) {
    const n = Math.abs(i-half)
    const a = n <= 5 ? n*.16 : tips[n-6][0]
    const q = Math.sign(i-half)*a
    const edge = cleft + (.83-cleft)*a**1.7 - (n <= 5 ? 0 : tips[n-6][1])
    const c = kind === 2 ? 0x0f9191 : gold
    const tip = kind === 0 && a > .75 ? ink : kind === 2 ? 0x67ffdb : 0xffe665
    point(.664, q*root, 0, c,0)
    point((.664+edge)*.5, q*(root+span)*.53, .006*a, kind === 0 && a > .81 ? ink : c,.52)
    point(edge,q*span, .01*a,tip,1)
    if (i) for (const k of [0,1]) {
      const p = start + 3*i + k
      index.push(p-3,p,p+1, p-3,p+1,p-2)
    }
  }

  const shoulder = shape.eye[0]*2.03, w = shape.outline[6][3]
  for (const s of [-1,1]) {
    const base = pos.length/3
    for (let i = 0; i <= 7; i++) {
      const f = i/7, bend = Math.sin(f*Math.PI)
      point(shoulder+.018*f, .018-.043*f, s*w*.69, shape.fin,0)
      point(shoulder+.082+.074*bend-.057*f, .037-.114*f, s*(w+.025+.049*bend), kind === 0 ? gold : shape.edge,1)
      const p = base+2*i
      if (i) index.push(p-2,p,p+1,p-2,p+1,p-1)
    }
    const y = kind === 3 ? -.186 : kind === 0 ? -.152 : kind === 1 ? -.08 : -.12
    const p = point(shoulder,y*.77,s*.018,shape.fin,0)
    point(shoulder+.048,y*1.18,s*.037,shape.fin,.56)
    point(shoulder+.117,y*1.32,s*.051,shape.edge,1)
    point(shoulder+.08,y*.77,s*.015,shape.fin,0)
    index.push(p,p+1,p+2,p,p+2,p+3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos,3))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  return {
    pos: geometry.attributes.position.array as Float32Array, nor: geometry.attributes.normal.array as Float32Array,
    col: new Float32Array(col), surf: new Float32Array(surf), index: new Uint16Array(index),
  }
}
