/**
 * Near-level triangles of each Glacial resident, by part (#1012).
 *   npx tsx tools/glacial-residents-triangles.ts [mobile] [0|1|2] [parts]
 * Built without a batch, so each part is a plain mesh of its near level.
 */
import * as THREE from 'three/webgpu'
import { Sculpt, materials, randomStream } from '../src/world/creatures/worldFauna/sculpt'
import { yeti } from '../src/world/creatures/glacialFauna/yeti'
import { polarBear } from '../src/world/creatures/glacialFauna/polarBear'
import { YETI_FAMILY } from '../src/world/creatures/glacialFauna/yetiSpecies'
import { BEAR_FAMILIES } from '../src/world/creatures/glacialFauna/bearFamily'

const mobile = process.argv[2] === 'mobile', detail = process.argv.includes('parts')
const detail_ = Number(process.argv.find(a => /^[012]$/.test(a)) ?? 0)
const coat = { mobile, palette: materials(mobile), random: randomStream(1012), detail: detail_ }
console.log(`detail ${detail_}, ${mobile ? 'mobile' : 'desktop'}`)
function count(name: string, root: THREE.Object3D) {
  let total = 0, parts = 0
  const rows: string[] = []
  root.traverse(o => {
    const g = (o as THREE.Mesh).geometry
    if (!g?.index) return
    parts++
    total += g.index.count / 3
    rows.push(`    ${String(g.index.count / 3).padStart(6)}  ${o.name}`)
  })
  console.log(`${name.padEnd(28)} ${String(total).padStart(6)} triangles, ${parts} parts, of them ${Sculpt.locks * (mobile ? 1 : 3)} in ${Sculpt.locks} locks of hair`)
  Sculpt.locks = 0
  if (detail) console.log(rows.join('\n'))
}
const seen = new Set<string>()
for (const info of YETI_FAMILY) {
  if (seen.has(info.age)) continue
  seen.add(info.age)
  const root = new THREE.Group(), legs = info.spec.species.legs
  yeti({ ...coat, longHair: true } as never, root, info.age, 0, legs as never, 1.05)
  count(`yeti ${info.age}`, root)
}
for (const info of BEAR_FAMILIES.flat()) {
  if (seen.has(info.kind)) continue
  seen.add(info.kind)
  const root = new THREE.Group()
  polarBear({ ...coat, detail: 0 } as never, root, info.kind, 0, (info.spec.species.legs) as never, .8)
  count(`bear ${info.kind}`, root)
}
