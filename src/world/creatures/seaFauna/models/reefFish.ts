import * as THREE from 'three/webgpu'

export const REEF_FISH_LENGTH = [.18, .09, .14] as const

// Distance from the mouth, upper and lower edges, half beam. The eye
// stripe ends at station 6, the gill cover at 8 and the tail fan starts
// after 18. All dimensions are fractions of the fish's full length.
const profiles = [
  [ // Yellow tang
    [.009,-.016,-.044,.014],[.028,-.008,-.054,.023],[.066,.024,-.072,.034],
    [.114,.101,-.113,.055],[.148,.153,-.149,.067],[.18,.196,-.181,.076],
    [.225,.235,-.209,.083],[.266,.264,-.228,.091],[.286,.279,-.238,.09],
    [.31,.295,-.249,.097],[.378,.326,-.265,.104],[.458,.346,-.275,.101],
    [.533,.344,-.268,.091],[.604,.322,-.244,.075],[.671,.277,-.206,.057],
    [.719,.217,-.161,.042],[.749,.132,-.093,.031],[.779,.067,-.05,.023],
    [.82,.044,-.039,.017],[.868,.077,-.067,.009],[.948,.119,-.11,.006],[1,.14,-.13,.003],
  ],
  [ // Chromis
    [.009,.016,-.018,.014],[.028,.033,-.034,.023],[.066,.059,-.059,.038],
    [.104,.086,-.083,.055],[.136,.105,-.095,.066],[.17,.12,-.106,.074],
    [.211,.132,-.121,.081],[.258,.143,-.132,.085],[.28,.147,-.135,.084],
    [.306,.151,-.14,.089],[.368,.167,-.145,.093],[.431,.171,-.14,.087],
    [.492,.158,-.128,.078],[.551,.139,-.113,.065],[.616,.108,-.093,.048],
    [.668,.085,-.067,.036],[.706,.056,-.046,.028],[.74,.037,-.031,.023],
    [.778,.028,-.026,.016],[.825,.068,-.064,.009],[.928,.147,-.144,.005],[1,.189,-.179,.002],
  ],
  [ // Butterflyfish
    [.012,-.07,-.099,.012],[.05,-.065,-.103,.017],[.117,-.049,-.098,.022],
    [.169,.03,-.103,.033],[.199,.102,-.119,.045],[.212,.135,-.13,.052],
    [.279,.249,-.178,.067],[.295,.267,-.188,.068],[.323,.294,-.208,.066],
    [.348,.311,-.221,.073],[.411,.336,-.247,.078],[.49,.349,-.268,.078],
    [.562,.351,-.269,.07],[.632,.341,-.254,.062],[.688,.316,-.222,.049],
    [.739,.27,-.177,.041],[.78,.193,-.124,.032],[.808,.086,-.069,.022],
    [.841,.05,-.046,.016],[.89,.083,-.074,.01],[.957,.11,-.1,.006],[1,.116,-.108,.003],
  ],
]
const middle = [1,3,5,7,9,11,13,15,17,18,21]
const gold = new THREE.Color(0xffc414), lemon = new THREE.Color(0xfff63d)
const teal = new THREE.Color(0x087489), turquoise = new THREE.Color(0x4bf4d6)
const cream = new THREE.Color(0xfffcdb), ink = new THREE.Color(0x13253b)
const pupil = new THREE.Color(0x040f1d), iris = new THREE.Color(0xf3bf56)
const gleam = new THREE.Color(1.7,1.9,2)
const tau = 2*Math.PI

export function reefFishGeometry(species: 0 | 1 | 2, level: 0 | 1 | 2) {
  const length = REEF_FISH_LENGTH[species], profile = profiles[species]
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = []
  const tang = species === 0, chromis = species === 1
  const close = level === 0
  const lip = [-.03, 0, -.086][species]
  const tint = new THREE.Color()
  const fin = chromis ? teal : gold
  const tail = chromis ? turquoise : tang ? lemon : cream
  const fork = [.043,.174,.013][species]

  function vertex(u: number, y: number, z: number, paint: THREE.Color, paddle = 0) {
    positions.push((.5-u)*length,y*length,z*length)
    colors.push(paint.r,paint.g,paint.b)
    uv.push(u,paddle)
  }
  // A closed sweep with a pole at each end. The body runs nose to tail.
  // The lenses and the paired sculling blades run out across the beam.
  function sweep(rings: number, sides: number, point: (i: number, a: number) => void) {
    const start = positions.length/3
    point(-1,0)
    for (let i=0;i<rings;i++) {
      const row = start+1+i*sides
      for (let k=0;k<sides;k++) {
        point(i,tau*k/sides)
        const a = row+k, b = row+(k+1)%sides
        if (!i) indices.push(start,a,b)
        else indices.push(a-sides,a,b, a-sides,b,b-sides)
        if (i===rings-1) indices.push(row+sides,b,a)
      }
    }
    point(rings,0)
  }

  if (level===2) {
    // Original four-ring distant silhouette, including the deep V in the chromis.
    const far = [
      [[.17,.153,.146,.066],[.46,.345,.268,.095],[.82,.046,.042,.018],[1,.138,.128,.006]],
      [[.12,.095,.081,.059],[.425,.171,.139,.082],[.78,.028,.028,.017],[1,.186,.176,.005]],
      [[.21,.148,.094,.046],[.49,.341,.267,.076],[.84,.054,.049,.016],[1,.116,.108,.006]],
    ][species]
    sweep(4,5,(i,a) => {
      if (i<0) return vertex(0,lip,0,tang ? gold : chromis ? teal : cream)
      if (i===4) return vertex([.968,.841,.994][species],0,0,tail)
      const [u,up,down,r] = far[i]
      const h = Math.cos(a)>.99 ? 1 : Math.cos(a)>0 ? .08 : -.94
      const y = h*(h>0 ? up : down)+(i ? 0 : .031*(1-Math.abs(h)))
      const z = Math.sign(Math.sin(a))*Math.sqrt(1-h*h)*r*(Math.abs(h)>.91 ? .26 : 1)
      if (tang) tint.lerpColors(lemon,gold,.13+.81*Math.abs(h))
      else if (chromis) tint.lerpColors(turquoise,h<0 ? cream : teal,h<0 ? -.78*h : h)
      else tint.lerpColors(cream,gold,THREE.MathUtils.smoothstep(h,.34,.72))
      if (tang && i===2 && h===.08) tint.copy(cream)
      vertex(i===3 ? u-[.04,.172,.012][species]*(1-Math.abs(h)) : u,y,z,tint)
    })
  } else {
    const rows = close ? profile.length : middle.length
    sweep(rows,close ? 14 : 8,(row,a) => {
      if (row<0) return vertex(0,lip,0,ink)
      if (row===rows) return vertex(1-fork+.003,0,0,tail)
      const i = close ? row : middle[row]
      const [u,top,bottom,width] = profile[i]
      const h = Math.cos(a), edge = Math.abs(h), flank = 1-h*h
      const fan = i>18
      const gill = i===7 || i===8
      const arch = gill ? .019*flank : 0
      const band = !tang && !chromis && (i===5 || i===6)
      const blade = i>=8 && i<=17
      const height = (top-bottom)*.5
      const y = (top+bottom)*.5+h*height
      // At the edge of each fin the two flanks almost meet. Across the
      // belly and the shoulders they form a full, gently tapering muscle.
      const web = blade ? THREE.MathUtils.smoothstep(edge,.49,.91) : 0
      const z = Math.sin(a)*(width*(1-.89*web)+(i===7 ? .004 : 0))
      let along = u+arch
      if (fan) {
        const t = (u-profile[18][0])/(1-profile[18][0])
        along -= fork*t*(1-Math.pow(edge,chromis ? 1.35 : 2))
        tint.lerpColors(tail,fin,.22+.35*edge)
        tint.multiplyScalar(1+.14*Math.cos(6*a))
      } else if (tang) {
        tint.lerpColors(lemon,gold,.07+.79*edge)
        if (i===18 && edge<.32) tint.copy(cream)
      } else if (chromis) {
        tint.lerpColors(turquoise,h<0 ? cream : teal,h<0 ? -.75*h : h)
      } else {
        if (i>=4 && i<=7) along += .029*h
        tint.lerpColors(cream,gold,THREE.MathUtils.smoothstep(h,.3,.76))
        if (band) tint.copy(ink)
      }
      if (i===0 && edge<.32) tint.copy(ink)
      if (i===8) tint.multiplyScalar(.65)
      if (blade && web>0) tint.multiplyScalar(1+.11*Math.cos(i*Math.PI)*web)
      vertex(along,y,z,tint)
    })

    const eyeU = [.181,.162,.246][species]
    const eyeY = [.063,.042,.059][species]
    const radius = [.038,.041,.032][species]
    const cheek = [.073,.068,.059][species]
    for (const side of [-1,1]) {
      // Follow the slope of the cheek. A dark disc, fine iris and outer
      // rim keep the pupil sharp even on the seven-sided middle lens.
      const lens = (u: number, y: number, rise: number, shade: THREE.Color) =>
        vertex(u,y,side*(cheek+.21*(u-eyeU)-.12*(y-eyeY)+radius*rise),shade)
      const rings = close ? 3 : 2
      sweep(rings,close ? 12 : 7,(i,a) => {
        if (i<0) return lens(eyeU,eyeY,.42,pupil)
        if (i===rings) return lens(eyeU,eyeY,-.54,ink)
        const r = radius*(i===0 ? .69 : i===1 && close ? .86 : 1)
        lens(eyeU-r*Math.cos(a),eyeY+side*r*Math.sin(a),[.32,.25,.06][i],i===0 ? pupil : i===1 ? iris : ink)
      })
      if (close) sweep(1,6,(i,a) => {
        const r = i===0 ? radius*.165 : 0
        lens(eyeU-.26*radius-r*Math.cos(a),eyeY+(.32*radius+side*r*Math.sin(a)),i<0 ? .48 : i ? .29 : .42,gleam)
      })

      // The root is embedded under the gill. The tip opens into a fan,
      // and the second UV component gives the shader its stroke weight.
      const count = close ? 4 : 2
      sweep(count,close ? 4 : 3,(i,a) => {
        const t = (i+1)/(count+1)
        const spread = Math.sin(Math.PI*t)**.66
        const chord = Math.cos(a)*spread
        const u = .295+.245*t+.042*chord
        const y = -.013-.088*t-.045*chord+side*.009*spread*Math.sin(a)
        const z = profile[9][3]-.019+.105*t+.009*chord
        tint.lerpColors(chromis ? turquoise : cream,fin,.22+.53*t)
        vertex(u,y,side*z,tint,t*t)
      })

      if (close && tang) {
        // White scalpel folded into the narrow wrist of the tail.
        sweep(1,6,(i,a) => {
          const t = i===0 ? 1 : 0
          vertex(.796-.032*t*Math.cos(a),.003+side*.008*t*Math.sin(a),side*(i<0 ? .034 : i ? .01 : .026)+side*t*.009*Math.cos(a),cream)
        })
      }
    }
  }
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  mesh.setIndex(indices)
  mesh.userData.reefTurn = true
  mesh.computeVertexNormals()
  return mesh
}
