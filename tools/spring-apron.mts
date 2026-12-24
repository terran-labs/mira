// What draws the ground in front of a spring mouth (#819)? For each surveyed outlet, build the near
// volume and report the trench before the roof: its upward rock faces by the material they draw
// with (the terrain's above the split, cave rock below it).
//   npx tsx tools/spring-apron.mts ice:7 alpine:894493
const root = process.cwd()
const { applyPlanet } = await import(root + '/src/world/planets.ts')
const { generateTerrain } = await import(root + '/src/world/terrain/generate.ts')
const { sealSeam } = await import(root + '/src/world/terrain/sampler.ts')
const { currentTerrainSettings } = await import(root + '/src/world/terrain/settings.ts')
const { toLocal, floorAt, centreline } = await import(root + '/src/world/terrain/caves/cavernShape.ts')
const { smoothstep } = await import(root + '/src/world/terrain/noise.ts')
const { applyRealHoleOpenings, surfaceField, terrainSurfaceAt } = await import(root + '/src/world/terrain/caves/realHoles.ts')
const { buildCavernVolume } = await import(root + '/src/world/terrain/caves/cavernVolume.ts')
const { OUTER_ROCK_ISO } = await import(root + '/src/world/terrain/caves/rockMaterial.ts')

for (const arg of process.argv.slice(2)) {
  const [type, seeds] = arg.split(':')
  for (const seed of seeds.split(',').map(Number)) {
    applyPlanet(type, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data); applyRealHoleOpenings(data)
    for (const c of data.caverns ?? []) {
      if (!c.springSurvey) continue
      const r = buildCavernVolume(data, c, 1).rock, p = r.positions, local = { s: 0, t: 0 }
      let asHill = 0, asRock = 0
      // Why a face is still cave rock: by the stream, on a slope, under rock or ground, or none of these.
      const why: Record<string, number> = { damp: 0, slope: 0, covered: 0, proud: 0, open: 0 }
      const samples: string[] = []
      for (let i = 0; i < r.indices.length; i += 3) {
        const ia = r.indices[i], ib = r.indices[i + 1], ic = r.indices[i + 2]
        if ((r.normals[ia * 3 + 1] + r.normals[ib * 3 + 1] + r.normals[ic * 3 + 1]) / 3 < 0.38) continue
        toLocal(c, p[ia * 3] + c.centreX, p[ia * 3 + 2] + c.centreZ, local)
        if (local.s > c.portal + 2) continue
        const a = ia * 3, b = ib * 3, d = ic * 3
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
        const vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]
        const tri = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
        if ((r.skin[ia] + r.skin[ib] + r.skin[ic]) / 3 >= OUTER_ROCK_ISO) asHill += tri
        else {
          asRock += tri
          const x = (p[a] + p[b] + p[d]) / 3 + c.centreX, y = (p[a + 1] + p[b + 1] + p[d + 1]) / 3, z = (p[a + 2] + p[b + 2] + p[d + 2]) / 3 + c.centreZ
          toLocal(c, x, z, local)
          const ny = (r.normals[a + 1] + r.normals[b + 1] + r.normals[d + 1]) / 3
          const ground = terrainSurfaceAt(data, x, z), field = surfaceField(data, c, x, z)
          const height = y - floorAt(c, local.s), bank = Math.abs(local.t - centreline(c, local.s))
          const damp = smoothstep(3.1, 0.5, height) * smoothstep(3.4, 1.6, bank)
          const kind = damp > 0.5 ? 'damp' : y > ground + 0.05 ? 'proud' : field >= 0.05 && ground - y >= 1.4 ? 'covered' : ny < 0.72 ? 'slope' : 'open'
          why[kind] += tri
          if ((kind === 'open' || kind === 'proud') && samples.length < 6) samples.push(`${kind} s=${local.s.toFixed(1)} t=${local.t.toFixed(1)} h=${height.toFixed(1)} below=${(ground - y).toFixed(2)} ny=${ny.toFixed(2)} field=${field.toFixed(2)} skin=${[ia, ib, ic].map(i => r.skin[i].toFixed(2)).join('/')} tri=${tri.toFixed(1)}`)
        }
      }
      console.log('  cave rock by cause (m2):', Object.entries(why).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', '))
      for (const line of samples) console.log('   ', line)
      console.log(`${type} ${seed} outlet at ${c.x.toFixed(0)},${c.z.toFixed(0)} trench floor: ${asHill.toFixed(0)} m2 in the terrain's material, ${asRock.toFixed(0)} m2 in cave rock`)
    }
  }
}
