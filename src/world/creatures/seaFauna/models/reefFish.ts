import * as THREE from 'three/webgpu'
import { schoolEye } from './schoolEye'

export const REEF_FISH_LENGTH = [.18, .09, .14] as const

// Stations from the snout to the tips of the caudal fin, in fractions of total length.
// Distance, dorsal height, belly depth, half beam. The last ring folds into a fork.
const profiles = [
  [ // Yellow tang, steep forehead and two tall sails
    [.06,.033,.04,.03],[.12,.086,.097,.052],[.17,.153,.146,.066],[.21,.202,.18,.077],
    [.25,.245,.213,.083],[.34,.304,.248,.092],[.46,.345,.268,.095],[.58,.315,.244,.078],
    [.68,.226,.177,.053],[.755,.066,.052,.029],[.82,.046,.042,.018],[1,.138,.128,.006],
  ],
  [ // Blue-green chromis, low shoulders and a very deep tail fork
    [.045,.042,.036,.03],[.085,.069,.067,.049],[.12,.095,.081,.059],[.16,.115,.107,.066],
    [.20,.13,.117,.072],[.31,.155,.144,.085],[.425,.171,.139,.082],[.53,.147,.112,.068],
    [.63,.109,.091,.045],[.726,.04,.033,.023],[.78,.028,.028,.017],[1,.186,.176,.005],
  ],
  [ // Butterflyfish, long narrow snout below the eye and a vaulted back
    [.095,.016,.025,.019],[.165,.064,.063,.03],[.21,.148,.094,.046],[.247,.215,.151,.056],
    [.284,.258,.186,.065],[.37,.315,.242,.073],[.49,.341,.267,.076],[.596,.34,.243,.065],
    [.72,.266,.17,.048],[.79,.12,.082,.028],[.84,.054,.049,.016],[1,.116,.108,.006],
  ],
]

const stations = [[0,2,3,4,5,6,8,10,11], [1,3,5,6,8,10,11], [2,6,10,11]]
const gold = new THREE.Color(0xffc414), lemon = new THREE.Color(0xfff63d)
const teal = new THREE.Color(0x087489), turquoise = new THREE.Color(0x4bf4d6)
const cream = new THREE.Color(0xfffcdb), ink = new THREE.Color(0x13253b)

export function reefFishGeometry(species: 0 | 1 | 2, level: 0 | 1 | 2) {
  const length = REEF_FISH_LENGTH[species], profile = profiles[species]
  const count = [12, 6, 5][level]
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = []
  const tint = new THREE.Color()
  const eyes: number[] = []
  const high = Math.max(...profile.map(p => p[1])), low = Math.max(...profile.map(p => p[2]))
  function vertex(u: number, y: number, z: number) {
    positions.push((.5 - u) * length, y * length, z * length)
    colors.push(tint.r, tint.g, tint.b)
    uv.push(u, THREE.MathUtils.clamp((y + low) / (high + low),0,1))
  }
  const snout = [-.03, 0, -.086][species]
  tint.copy(species === 0 ? gold : species === 1 ? teal : cream)
  vertex(0, snout, 0)

  // Replace one triangle behind each gill with a tapering fan. Its base
  // keeps the original three edges and its tip bends with the flank.
  function pectoral(upper: number, lower: number, side: number) {
    let base = [upper-count, upper, lower]
    const fin = species === 1 ? teal : gold
    for (const t of level === 0 ? [.52,1] : [1]) {
      const next = positions.length/3
      const u = .375 + .145*t
      const z = side*(profile[5][3] + .084*t)
      tint.lerpColors(species === 1 ? turquoise : cream,fin,.5)
      vertex(u,-.004-.055*t,z)
      tint.lerp(fin,.54)
      vertex(u+.087,-.019-.066*t,z+side*.008)
      vertex(u+.055,-.07-.057*t,z-side*.015)
      const tip = [next,next+1,next+2]
      for (let i=0;i<3;i++) {
        const n = (i+1)%3
        if (side>0) indices.push(base[i],base[n],tip[n], base[i],tip[n],tip[i])
        else indices.push(base[i],tip[n],base[n], base[i],tip[i],tip[n])
      }
      base = tip
    }
    if (side>0) indices.push(base[0],base[1],base[2])
    else indices.push(base[0],base[2],base[1])
  }

  let fins = 0
  for (const i of stations[level]) {
    const [u, up, down, width] = profile[i]
    const first = positions.length/3
    const cheek = level === 0 ? 3 : 1
    for (let k=0;k<count;k++) {
      const side = k <= count/2 ? 1 : -1
      const across = Math.min(k,count-k)
      const eye = i===3 && across===cheek
      // The middle ring keeps a high cheek for the eye and a lower
      // corner for the pectoral instead of spreading one over the other.
      let h = Math.cos(2*Math.PI*k/count)
      if (level===1 && across===1) h = i===11 ? 0 : .19
      if (level===2) h = [1,.08,-.94][across]
      if (eye) h = .19
      const span = Math.sqrt(Math.max(0,1-h*h))
      const fork = i===11 ? [.04,.172,.012][species]*(1-Math.abs(h)) : 0
      const cheekRidge = i===4 ? 1-h*h : 0
      const cover = i===5 ? 1-h*h : 0
      const y = h*(h>0 ? up : down) + (i<5 ? (1-Math.abs(h))*(i<=1 ? snout : .031) : 0)
      // A thin dorsal sail and anal fin above and below the round muscle.
      const edge = THREE.MathUtils.smoothstep(Math.abs(h),.6,.91)
      const z = side*span*(width*(1-.74*edge)+.009*cheekRidge-.006*cover)
      if (species===0) {
        tint.lerpColors(lemon,gold,.13+.81*Math.abs(h))
        if (i===10 && Math.abs(h)<.28) tint.copy(cream)
      } else if (species===1) {
        tint.lerpColors(turquoise,teal,Math.max(0,h))
        if (h<0) tint.lerp(cream,-.78*h)
      } else {
        tint.lerpColors(cream,gold,THREE.MathUtils.smoothstep(h,.34,.72))
        if (i===3 || (i===4 && h>.7)) tint.copy(ink)
      }
      tint.multiplyScalar(1+.06*cheekRidge-.22*cover)
      if (eye) eyes.push(first+k)
      vertex(u-fork+.028*cheekRidge,y,z)
      const a = first+k, b = first+(k+1)%count
      if (first===1) indices.push(0,a,b)
      else if (i===6 && level<2 && k===cheek) {
        fins = first
        indices.push(a-count,b,b-count)
      } else if (i===6 && level<2 && k===count-cheek-1) {
        indices.push(b-count,a-count,a)
      } else indices.push(a-count,a,b, a-count,b,b-count)
    }
  }
  const end = positions.length / 3
  vertex([.968,.841,.994][species], 0, 0)
  for (let k = 0; k < count; k++) indices.push(end, end-count+(k+1)%count, end-count+k)
  if (fins) {
    const k = level===0 ? 3 : 1
    pectoral(fins+k,fins+k+1,1)
    pectoral(fins+count-k,fins+count-k-1,-1)
  }
  for (const eye of eyes) schoolEye(positions,colors,uv,indices,eye,.033*length,level===0,true)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  mesh.setIndex(indices)
  mesh.userData.reefTurn = true
  mesh.computeVertexNormals()
  return mesh
}
