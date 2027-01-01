import * as THREE from 'three/webgpu'
import { FIRST, cornersOf, holdsFrom, towards } from './aim'
import { manifestSpecimen } from './manifestation'
import { freeRetired, retire, type RetireRenderer } from '../../core/retire'
import { cameraInWater, liquidDaylight } from '../../world/water/daylight'
import { visibleBounds } from '../vehicleLab/logic'
import { LAMPS, backdrop, behind, haze, studioFloor, studioNight, studioUnlit } from './studio'
import { Anatomy } from './anatomy'
import type { Exhibit, Model, View } from './types'

/** How much of its body is left to see over its bones, and how wide they are drawn, the light line and the dark one round it, in pixels of the page. */
const CLEAR = .42, LINE = 2.4, ROUND = 5, JOINT = 3.4

interface Tile {
  model: Model
  /** What an NPC is made of. */
  anatomy?: Anatomy
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  canvas: HTMLCanvasElement
  surface: CanvasRenderingContext2D
  centre: THREE.Vector3
  radius: number
  floor?: THREE.Mesh<THREE.CircleGeometry, THREE.MeshLambertNodeMaterial>
  last: number
  underwater(): boolean
  /** Set the lamps and the backdrop for the time of day the model is showing, and for where it is seen from. */
  light(yaw: number): void
  /** Have the lamp's shadow reach over a model of this size, metres from its middle. */
  shade(radius: number): void
}

export class Stage {
  private readonly renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: new URLSearchParams(location.search).has('webgl') })
  private tiles: Tile[] = []
  private version = 0
  private next = 0
  private yaw = FIRST.yaw
  private pitch = FIRST.pitch
  /** The view the model asked for last. */
  private view: View | undefined
  private zoom = 1
  private corners: THREE.Vector3[] = []
  /** The box a model asked to be held in the picture. */
  private framed: THREE.Box3 | undefined
  private readonly direction = new THREE.Vector3()
  /** Show the bones, over a half clear body. */
  skeleton = false
  private readonly ready: Promise<unknown>

  private disposed = false

  constructor(private grid: HTMLElement, signal: AbortSignal) {
    this.renderer.shadowMap.enabled = true
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.ready = this.renderer.init()
    let drag: { x: number; y: number; id: number } | undefined
    grid.addEventListener('pointerdown', event => {
      if (!(event.target instanceof HTMLCanvasElement)) return
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId }
      event.target.setPointerCapture(event.pointerId)
    }, { signal })
    grid.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return
      this.yaw -= (event.clientX - drag.x) * .013
      this.pitch = THREE.MathUtils.clamp(this.pitch + (event.clientY - drag.y) * .008, .06, 1.45)
      drag = { x: event.clientX, y: event.clientY, id: event.pointerId }
    }, { signal })
    grid.addEventListener('lostpointercapture', () => { drag = undefined }, { signal })
    grid.addEventListener('wheel', event => {
      if (this.tiles.length !== 1 || !(event.target instanceof HTMLCanvasElement)) return
      if (!Number.isFinite(event.deltaY)) return
      event.preventDefault()
      this.zoom = THREE.MathUtils.clamp(this.zoom * Math.exp(event.deltaY * .001), .45, 3)
    }, { passive: false, signal })
    void this.ready.then(() => {
      if (!this.disposed) void this.renderer.setAnimationLoop(() => this.draw())
    }, () => {})
  }

  private clear() {
    const dropped: THREE.Object3D[] = []
    for (const tile of this.tiles) {
      tile.model.object.traverse(o => { dropped.push(o) })
      tile.model.object.removeFromParent()
      tile.model.dispose?.()
      if (tile.floor) {
        tile.floor.removeFromParent()
        dropped.push(tile.floor)
        tile.floor.geometry.dispose()
        tile.floor.material.dispose()
      }
      tile.scene.traverse(obj => { if (obj instanceof THREE.DirectionalLight) obj.dispose() })
      tile.scene.clear()
    }
    if (dropped.length) retire(...dropped)
    // Each scene has hung it up on a sphere of its own, which goes with it.
    backdrop.dispose()
    this.tiles = []
    this.corners = []
    this.framed = undefined
    this.grid.replaceChildren()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    ++this.version
    this.clear()
    void this.renderer.setAnimationLoop(null)
    return this.renderer.dispose()
  }

  /** Show an exhibit in each of these looks. Answers with its models once they stand, or nothing if another was asked for meanwhile. */
  async show(exhibit: Exhibit, looks: readonly { look: number; label: string }[]): Promise<readonly Model[] | undefined> {
    const version = ++this.version
    this.clear()
    this.grid.classList.toggle('single', looks.length === 1)
    this.zoom = 1
    await this.ready
    const framing = new THREE.Box3()
    for (const { look, label } of looks) {
      if (version !== this.version) return
      const camera = new THREE.PerspectiveCamera(FIRST.lens, 1, .02, 3000)
      const model = await exhibit.build(look, { renderer: this.renderer, camera })
      if (version !== this.version) {
        const dropped: THREE.Object3D[] = []
        model.object.traverse(o => { dropped.push(o) })
        model.dispose?.()
        retire(...dropped)
        return
      }
      const scene = new THREE.Scene()
      const nightGlade = exhibit.id === 'fireflies'
      const underwater = () => (exhibit.category === 'NPCs' && !nightGlade && !model.dry) || /kelp|seagrass|seaweed|lantern-plume/.test(exhibit.id)
      scene.backgroundNode = backdrop
      const dark = () => nightGlade || ((underwater() || Boolean(model.dry)) && model.daylight !== undefined && model.daylight < .1)
      const fog = scene.fog = new THREE.FogExp2(0, .001)
      const sky = new THREE.HemisphereLight(0xfff9ea, 0x899697), key = new THREE.DirectionalLight(), rim = new THREE.DirectionalLight(0xcfe0ff)
      scene.add(model.object, sky, rim)
      const light = (yaw: number) => {
        const night = studioNight.value = dark()
        haze(night, fog.color)
        // The game says here how far its lamps are up: what glows or breathes with them follows the light chosen for the stand.
        if (model.dry) scene.userData.headlightLevel = Number(night)
        // Dry animals have only the studio's lamps to be seen by; at night those go down to moonlight.
        const out = studioUnlit.value = Boolean(model.unlit), lamps = out ? LAMPS.out : night && model.dry ? LAMPS.night : LAMPS.day
        sky.intensity = lamps.sky; key.intensity = lamps.key; rim.intensity = lamps.rim
        key.color.set(lamps.colour)
        behind(yaw, key.position, rim.position)
      }
      key.position.set(-4, 7, 3)
      scene.add(key)
      const box = exhibit.category === 'Vegetation' ? new THREE.Box3().setFromObject(model.object) : visibleBounds(model.object)
      const centre = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3())
      if (exhibit.category === 'Structures') {
        box.min.y = 0 // The buried foundations sit below the studio floor.
        box.getCenter(centre)
      }
      if (model.radius && exhibit.category !== 'Vehicles') centre.set(0, 0, 0)
      let radius = model.radius ?? box.getBoundingSphere(new THREE.Sphere()).radius
      if (!(radius > 0 && Number.isFinite(radius))) radius = 3
      if (model.radius && exhibit.category !== 'Vehicles') {
        // Shader-displaced particle and fauna instances supply their own framing extent.
        box.setFromCenterAndSize(centre, new THREE.Vector3(1.4, 1.4, 1.4).multiplyScalar(radius))
      }
      if (model.frame) {
        box.copy(model.frame).getCenter(centre)
        radius = box.getSize(new THREE.Vector3()).length() / 2
      }
      const shade = (radius: number) => {
        key.position.set(-4, 7, 3).multiplyScalar(radius)
        if (!key.castShadow) return
        Object.assign(key.shadow.camera, { left: -radius, right: radius, top: radius, bottom: -radius, far: radius * 14 }).updateProjectionMatrix()
        key.shadow.normalBias = radius * .001
      }
      if (exhibit.category === 'Structures' || exhibit.category === 'Vehicles' || model.dry) {
        key.castShadow = true
        // Soft at its edge.
        key.shadow.mapSize.set(1024, 1024)
        key.shadow.radius = 2.5
      }
      shade(radius)
      const figure = document.createElement('figure')
      const canvas = document.createElement('canvas')
      canvas.setAttribute('aria-label', exhibit.label + ' in ' + label)
      const caption = document.createElement('figcaption')
      caption.textContent = model.caption ?? label
      figure.append(canvas, caption)
      this.grid.append(figure)
      const surface = canvas.getContext('2d', { alpha: false })!
      const tile: Tile = { model, anatomy: exhibit.category === 'NPCs' ? new Anatomy(model) : undefined, scene, camera, canvas, surface, centre, radius, underwater, light, shade, last: 0 }
      if (exhibit.category === 'Structures' || exhibit.category === 'Vehicles') {
        const floor = new THREE.Mesh(new THREE.CircleGeometry(radius * 3.4, 96).rotateX(-Math.PI / 2), studioFloor(radius * 3.4))
        floor.receiveShadow = true
        floor.position.y = exhibit.category === 'Structures' ? -.025 : box.min.y - .01
        scene.add(floor)
        tile.floor = floor
      }
      this.tiles.push(tile)
      framing.union(box)
    }
    this.hold(framing)
    return this.tiles.map(tile => tile.model)
  }

  /** Use one camera target and one metre scale for every biome, including different landmarks. */
  private hold(framing: THREE.Box3) {
    this.corners = cornersOf(framing)
    for (const tile of this.tiles) framing.getCenter(tile.centre)
  }

  private draw() {
    if (!this.tiles.length) return
    const tile = this.tiles[this.next++ % this.tiles.length]
    const { canvas, camera } = tile
    const scale = Math.min(devicePixelRatio || 1, 1.5)
    const w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale)
    if (!(w > 0 && h > 0)) return
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    const backing = this.renderer.domElement
    if (backing.width !== w || backing.height !== h) this.renderer.setSize(w, h, false)
    this.aim(tile, w / h)
    const { frame } = tile.model
    const now = performance.now()
    const rawDt = tile.last ? (now - tile.last) / 1000 : 0
    tile.model.update?.(Number.isFinite(rawDt) ? Math.max(0, Math.min(.25, rawDt)) : 0)
    tile.last = now
    // On to the next thing it does, which has a picture of its own: not one frame of it in the last one's.
    if (tile.model.frame !== frame) this.aim(tile, w / h)
    tile.light(this.yaw)
    cameraInWater.value = Number(tile.underwater())
    liquidDaylight.value = tile.underwater() ? (tile.model.daylight ?? .15) : 1
    if (this.skeleton && tile.anatomy) this.bare(tile, tile.anatomy, scale)
    else {
      this.renderer.render(tile.scene, camera)
      tile.surface.drawImage(backing, 0, 0)
    }
    if (!canvas.dataset.drawn) {
      canvas.dataset.drawn = 'true'
      if (this.tiles.length === 1) manifestSpecimen(canvas.parentElement!)
    }
    freeRetired(this.renderer as unknown as RetireRenderer)
  }

  /** How the animal on the stand moves, in a sentence. */
  get says(): string { return this.tiles[0]?.anatomy?.says ?? '' }

  /**
   * An animal half clear with its bones over it. It is drawn twice, without the animal and then with it, and the second
   * picture is laid half clear over the first: so nothing about any coat has to know of this, and none looks wrong.
   */
  private bare({ scene, camera, surface }: Tile, anatomy: Anatomy, scale: number): void {
    const backing = this.renderer.domElement, { width, height } = backing, drawn = anatomy.drawn()
    for (const mesh of drawn) mesh.visible = false
    this.renderer.render(scene, camera)
    surface.drawImage(backing, 0, 0)
    for (const mesh of drawn) mesh.visible = true
    this.renderer.render(scene, camera)
    surface.globalAlpha = CLEAR
    surface.drawImage(backing, 0, 0)
    surface.globalAlpha = 1

    const lines = new Path2D(), joints = new Path2D(), at = this.direction
    const onto = (path: Path2D, start: boolean) => {
      const x = (at.x + 1) * width / 2, y = (1 - at.y) * height / 2
      if (start) path.moveTo(x, y); else path.lineTo(x, y)
      joints.moveTo(x + JOINT * scale, y)
      joints.arc(x, y, JOINT * scale, 0, 2 * Math.PI)
    }
    anatomy.bones((from, to) => {
      if (at.copy(from).project(camera).z > 1) return
      onto(lines, true)
      at.copy(to).project(camera)
      onto(lines, false)
    })
    surface.lineCap = surface.lineJoin = 'round'
    surface.strokeStyle = '#1d1b18'
    surface.lineWidth = ROUND * scale
    surface.stroke(lines)
    surface.lineWidth = (ROUND - LINE) * scale
    surface.stroke(joints)
    surface.strokeStyle = surface.fillStyle = '#ffd98a'
    surface.lineWidth = LINE * scale
    surface.stroke(lines)
    surface.fill(joints)
  }

  /** Put the camera where what the model asks for is in its picture. */
  private aim(tile: Tile, aspect: number) {
    const { camera, radius, centre } = tile, { view, frame } = tile.model
    if (frame && frame !== this.framed) {
      this.hold(this.framed = frame)
      tile.shade(frame.getSize(this.direction).length() / 2)
    }
    if (view !== this.view) {
      this.view = view;
      ({ yaw: this.yaw, pitch: this.pitch } = view ?? FIRST)
      this.zoom = 1
    }
    camera.aspect = aspect
    camera.fov = (view ?? FIRST).lens
    towards(this.yaw, this.pitch, this.direction)
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    let distance = this.corners.length ? holdsFrom(this.corners, this.direction, camera) : 3.5 * radius
    if (view?.at) distance = view.away ?? .57 * (view.across ?? radius) / (tan * Math.min(1, camera.aspect))
    const target = view?.at ?? centre
    // A long lens stands far off: depth is measured from nearer the model, and the haze is what it was.
    camera.near = view ? .01 * distance : .02
    camera.far = Math.max(3000, 4 * distance)
    ;(tile.scene.fog as THREE.FogExp2).density = .001 * tan / Math.tan(THREE.MathUtils.degToRad(FIRST.lens / 2))
    camera.updateProjectionMatrix()
    camera.position.copy(this.direction).multiplyScalar(distance * this.zoom).add(target)
    camera.lookAt(target)
  }
}
