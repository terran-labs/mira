// What draws the ground in front of a spring mouth (#819)? For each surveyed outlet, build the near
// volume and report the trench before the roof: its upward rock faces by the material they draw
// with (the terrain's above the split, cave rock below it).
//   npx tsx tools/spring-apron.mts ice:7 alpine:894493
const root = process.cwd()
const { applyPlanet } = await import(root + '/src/world/planets.ts')
const { generateTerrain } = await import(root + '/src/world/terrain/generate.ts')
const { sealSeam } = await import(root + '/src/world/terrain/sampler.ts')
const { currentTerrainSettings } = await import(root + '/src/world/terrain/settings.ts')
const { toLocal } = await import(root + '/src/world/terrain/caves/cavernShape.ts')
const { applyRealHoleOpenings } = await import(root + '/src/world/terrain/caves/realHoles.ts')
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
        else asRock += tri
      }
      console.log(`${type} ${seed} outlet at ${c.x.toFixed(0)},${c.z.toFixed(0)} trench floor: ${asHill.toFixed(0)} m2 in the terrain's material, ${asRock.toFixed(0)} m2 in cave rock`)
    }
  }
}
