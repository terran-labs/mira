import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import '../../shared/previewParams'
import { loadVignette, vignetteIds } from '../../src/dev/theLab/vignettes'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

/**
 * A home picture is made of the game's own models, called outside the game. When one of them asks for something new,
 * the card is left without its picture, as Tropic reef neighbours was on beta v26.12.2601 (#1246).
 */
describe('The pictures on the SolarForge home', () => {
  for (const mobile of [false, true]) it.each(vignetteIds)(`builds and moves %s ${mobile ? 'on a phone' : 'on a computer'}`, async id => {
    const set = await loadVignette(id)
    applyPlanet(set.planet, 7, { source: 'preset', fresh: true, nameSeed: 1, resetWorld: true })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(set.fov ?? 34, 16 / 9, .2, 22000), spent: (() => void)[] = []
    camera.position.set(...set.eye)
    camera.lookAt(...set.look)
    const animate = await set.furnish({
      scene, camera, mobile, night: 0, renderer: {} as THREE.WebGPURenderer, sky: new AlienSkyMesh(),
      ground: set.ground ?? (() => 0),
      add(object, dispose) { scene.add(object); if (dispose) spent.push(dispose) },
      free(dispose) { spent.push(dispose) },
    })
    animate?.(set.at ?? 0, .1)
    expect(scene.children.length).toBeGreaterThan(0)
    for (const undo of spent.reverse()) undo()
  })
})
