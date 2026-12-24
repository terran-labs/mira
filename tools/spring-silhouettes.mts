// Offline silhouettes of spring cave mouths (#819). Run from a worktree root:
//   npx tsx tools/spring-silhouettes.mts alpine:894493,4,7 ice:1,7 archipelago:8526,7
// Prints an ASCII cross section just inside each mouth and shape numbers for comparing siblings.
const root = process.cwd()
const { applyPlanet } = await import(root + '/src/world/planets.ts')
const { generateTerrain } = await import(root + '/src/world/terrain/generate.ts')
const { sealSeam } = await import(root + '/src/world/terrain/sampler.ts')
const { currentTerrainSettings } = await import(root + '/src/world/terrain/settings.ts')
const shape = await import(root + '/src/world/terrain/caves/cavernShape.ts')
const { applyRealHoleOpenings, terrainSurfaceAt } = await import(root + '/src/world/terrain/caves/realHoles.ts')
const { isSpringOutlet, rockField, toWorld, centreline, floorAt } = shape

const STEP = 0.5, HALF = 16, TOP = 18
export function profile(data: any, c: any, s: number) {
  const w = { x: 0, z: 0 }, sample = { value: 0, skin: 0 }
  const floor = floorAt(c, s), centre = centreline(c, s)
  const rows: string[] = []
  let area = 0, mt = 0, top = 0, apexT = 0, tMin = 99, tMax = -99
  const widthAt: number[] = []
  for (let h = TOP; h >= -1; h -= STEP * 2) {
    let row = '', n = 0
    for (let t = -HALF; t <= HALF; t += STEP) {
      toWorld(c, s, centre + t, w)
      const ground = terrainSurfaceAt(data, w.x, w.z)
      const y = floor + h
      const air = y < ground && rockField(c, s, centre + t, y, ground, sample).value < 0
      row += air ? '#' : y >= ground ? ' ' : '.'
      if (air) {
        n++; area += STEP * STEP * 2; mt += t * STEP * STEP * 2
        if (h > top) { top = h; apexT = t }
        tMin = Math.min(tMin, t); tMax = Math.max(tMax, t)
      }
    }
    widthAt.push(n * STEP)
    rows.push(row)
  }
  const width = Math.max(0, tMax - tMin)
  return {
    rows, area: +area.toFixed(1), width: +width.toFixed(1), top: +top.toFixed(1),
    aspect: +(width / Math.max(0.1, top)).toFixed(2), apex: +apexT.toFixed(1),
    centroid: +(area ? mt / area : 0).toFixed(2),
  }
}

if (process.argv[1]?.endsWith('spring-silhouettes.mts')) {
  for (const arg of process.argv.slice(2)) {
    const [type, list] = arg.split(':')
    for (const seed of list.split(',').map(Number)) {
      applyPlanet(type, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
      const data = generateTerrain(seed, currentTerrainSettings())
      sealSeam(data); applyRealHoleOpenings(data)
      const springs = (data.caverns ?? []).filter(isSpringOutlet)
      console.log(`\n=== ${type} ${seed}: ${springs.length} spring cuts, ${springs.filter((c: any) => c.realHole).length} roofed`)
      springs.forEach((c: any, i: number) => {
        if (!c.realHole) { console.log(`  [${i}] open channel at ${c.x.toFixed(0)}, ${c.z.toFixed(0)}`); return }
        const r = c.springSurvey
        if (r) console.log(`  [${i}] survey jointing ${r.jointing.toFixed(2)} slot L${r.slotLeft.toFixed(1)} R${r.slotRight.toFixed(1)} h${r.slotHeight.toFixed(1)} dip ${r.slotDip.toFixed(2)} joint at ${r.jointAt.toFixed(1)} half ${r.jointHalf.toFixed(1)} top ${r.jointTop.toFixed(1)} lean ${r.jointLean.toFixed(2)} twin ${r.twinTop.toFixed(1)}`)
        if (process.env.SURVEY_ONLY) return
        for (const ds of [-5, 2, 8]) {
          const p = profile(data, c, c.portal + ds)
          console.log(`  [${i}] at ${c.x.toFixed(0)}, ${c.z.toFixed(0)} s=portal+${ds} portal=${c.portal.toFixed(1)} half=${c.tunnelHalf.toFixed(1)} h=${c.tunnelHeight.toFixed(1)} len=${c.length.toFixed(0)}`
            + ` | width ${p.width} top ${p.top} aspect ${p.aspect} apex ${p.apex} centroid ${p.centroid} area ${p.area}`)
          if (ds !== 8) console.log(p.rows.filter(r => r.includes('#')).map(r => '      ' + r).join('\n'))
        }
      })
    }
  }
}
