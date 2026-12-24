/**
 * Where every animal's skin is, vertex by vertex, at several moments of its day (#1065): the proof that a
 * change to how skins are bound moved nobody who was not meant to move. No browser. Run `write` on the tree
 * before the change and on the tree after it, then `compare` the two folders.
 *
 *   node tools/creature-vertices.mjs write <folder> [planet,planet,...]
 *   node tools/creature-vertices.mjs compare <before> <after>
 *
 * Every family mounts by itself in its own world, on a clock the tool sets, so that no family's animals react to a
 * camera on its way to another's. Each moment is reached with the camera beside each animal in turn, so all of them
 * are awake and posed. A vertex is placed as the vertex
 * shader places it: its bones, its weights and its bind pose, all three levels of detail. Places are kept in
 * metres from the animal's root.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as THREE from 'three/webgpu'
import type { Game } from '../src/core/Game'
import { faunaRange } from '../shared/faunaParams'
import { CAST, createCast } from '../src/world/creatures/cast'
import { applyPlanet } from '../src/world/planets'
import { setDayClock } from '../src/world/sky/dayCycle'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const SEED = 894493, EPOCH = 1_800_000_000
const WORLDS = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'swamp', 'ares']
/** Seconds into the room's day: standing, walking, grazing and resting all turn up among them. */
const MOMENTS = [0, 41.3, 137.9, 263.2, 611.7]
/** Closer than this is the same place: a hundredth of a millimetre. */
const SAME = 1e-5

interface Row { key: string; at: number; count: number }

function write(folder: string, worlds: readonly string[]): void {
  mkdirSync(folder, { recursive: true })
  for (const world of worlds) {
    let clock = EPOCH
    setDayClock(() => clock)
    applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
    // Every animal awake, however far off it lives.
    ;(faunaRange as { value: number }).value = 40
    const data = generateTerrain(SEED, currentTerrainSettings()), sampler = new HeightSampler(data)
    const water = (x: number, z: number) => sampler.heightAt(x, z) < 0 ? 0 : NaN
    const families = CAST.filter(family => family.matches(data)), rows: Row[] = [], chunks: Float32Array[] = [], named = new Map<string, number>()
    let total = 0, animals = 0
    for (const family of families) {
      clock = EPOCH
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      const cast = createCast({
        data, sampler, game: { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game, liquidHeightAt: () => 0,
        grove: { waterAt: water, grottos: [] },
      }, [family])
      // The game goes on without a family that fails to mount. Here a missing animal would pass for one that did not move.
      if (!cast) throw Error(`${world} should have ${family.id}, and has nobody`)
      const meshes = (scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).filter(m => m.name !== 'Wildlife warm-up')
      const rootOf = (mesh: THREE.SkinnedMesh) => {
        let root: THREE.Object3D = mesh.skeleton.bones[0]
        while (root.parent !== mesh.parent) root = root.parent!
        return root
      }
      const roots = [...new Set(meshes.map(rootOf))]
      const at = new THREE.Vector3(), v = new THREE.Vector3(), sum = new THREE.Vector3()
      let seconds = 0
      animals += roots.length
      for (const moment of MOMENTS) {
        clock = EPOCH + moment
        const tick = () => { cast.update(seconds += .05); clock += .05 }
        tick()
        // Every band of goats is drawn with the same bodies, which are nowhere until somebody comes to its home.
        const home = cast.goats()?.homes[0]
        if (home) {
          camera.position.set(home.x + 3, sampler.heightAt(home.x, home.z) + 2, home.z + 3)
          camera.updateMatrixWorld()
          tick()
        }
        for (const root of roots) {
          root.getWorldPosition(at)
          camera.position.set(at.x + 3, at.y + 2, at.z + 3)
          camera.updateMatrixWorld()
          tick()
        }
        for (const root of roots) root.visible = true
        scene.updateMatrixWorld(true)
        for (const mesh of meshes) {
          const { position, skinIndex, skinWeight } = mesh.geometry.attributes, { bones, boneInverses } = mesh.skeleton
          const matrices = bones.map((bone, i) => bone.matrixWorld.clone().multiply(boneInverses[i]))
          rootOf(mesh).getWorldPosition(at)
          const out = new Float32Array(position.count * 3)
          for (let i = 0; i < position.count; i++) {
            sum.set(0, 0, 0)
            for (let k = 0; k < 4; k++) {
              const weight = skinWeight.getComponent(i, k)
              if (weight) sum.addScaledVector(v.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(matrices[skinIndex.getComponent(i, k)]), weight)
            }
            sum.sub(at).toArray(out, i * 3)
          }
          const name = `${mesh.name} | ${moment}`, nth = named.get(name) ?? 0
          named.set(name, nth + 1)
          rows.push({ key: `${world} | ${mesh.name} | ${nth} | ${moment} s`, at: total, count: position.count })
          chunks.push(out)
          total += out.length
        }
      }
      cast.dispose()
    }
    const all = new Float32Array(total)
    let offset = 0
    for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length }
    writeFileSync(join(folder, `${world}.bin`), all)
    writeFileSync(join(folder, `${world}.json`), JSON.stringify(rows))
    console.log(`${world}: ${families.map(family => family.id).join(', ')}; ${animals} animals, ${rows.length / MOMENTS.length} meshes, ${total / 3} places at ${MOMENTS.length} moments`)
  }
}

function read(folder: string, file: string): { rows: Row[]; all: Float32Array } {
  const bytes = readFileSync(join(folder, `${file}.bin`))
  return { rows: JSON.parse(readFileSync(join(folder, `${file}.json`), 'utf8')), all: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4) }
}

/** Prints one line for every animal that moved, and one for all that did not. */
function compare(before: string, after: string): number {
  let animals = 0, places = 0, stirred = 0
  const moved = new Map<string, { most: number; vertices: number; note?: string }>()
  for (const file of readdirSync(before).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))) {
    const a = read(before, file), b = read(after, file), rows = new Map(b.rows.map(row => [row.key, row]))
    const seen = new Set<string>(), first = new Map<string, Row>()
    for (const row of a.rows) {
      const [world, name, nth] = row.key.split(' | '), who = `${world}: ${name.split(',')[0]}`, body = `${world} | ${name} | ${nth}`
      if (!seen.has(`${who} ${nth}`)) { seen.add(`${who} ${nth}`); animals++ }
      // How many bodies really were in another pose at another moment, so a still scene cannot pass for proof.
      const start = first.get(body)
      if (!start) first.set(body, row)
      else {
        let far = 0
        for (let i = 0; i < row.count * 3; i++) far = Math.max(far, Math.abs(a.all[row.at + i] - a.all[start.at + i]))
        if (far > .01) stirred++
      }
      const now = rows.get(row.key), record = moved.get(who) ?? { most: 0, vertices: 0 }
      rows.delete(row.key)
      if (!now || now.count !== row.count) { record.note = now ? `${row.count} vertices became ${now.count}` : 'gone'; moved.set(who, record); continue }
      places += row.count
      for (let i = 0; i < row.count; i++) {
        const p = row.at + 3 * i, q = now.at + 3 * i
        const far = Math.hypot(a.all[p] - b.all[q], a.all[p + 1] - b.all[q + 1], a.all[p + 2] - b.all[q + 2])
        if (!(far <= SAME)) { record.vertices++; record.most = Math.max(record.most, far) }
      }
      if (record.vertices) moved.set(who, record)
    }
    for (const key of rows.keys()) moved.set(`new: ${key}`, { most: 0, vertices: 0, note: 'not there before' })
  }
  for (const [who, { most, vertices, note }] of moved) console.log(`MOVED ${who}: ${vertices} vertices, at most ${(most * 1000).toFixed(3)} mm${note ? `; ${note}` : ''}`)
  console.log(`VERTICES ${places} places on ${animals} animals compared, ${stirred} mesh poses unlike the first moment's, ${moved.size} kinds of animal moved by more than ${SAME * 1000} mm`)
  return moved.size
}

const [mode, a, b] = process.argv.slice(2)
if (mode === 'write' && a) write(a, b ? b.split(',') : WORLDS)
else if (mode === 'compare' && a && b) compare(a, b)
else { console.log('creature-vertices.ts write <folder> [planets] | compare <before> <after>'); process.exit(2) }
process.exit(0)
