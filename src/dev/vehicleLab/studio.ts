/**
 * The lab's photo studio: a generated softbox environment for reflections, a key light with
 * shadows, a day and a night mode, and two floors. Everything is generated at load time; no
 * textures are fetched.
 *
 * Floors:
 * - Gloss: a dark glossy floor that mirrors the vehicle, like the owner's studio renders. The
 *   mirror is a real reflection pass (three's reflector node), so it follows animation, detail
 *   levels and lamps. It costs one extra scene render at half resolution.
 * - Shadow: a plain matte floor that shows the contact shadow clearly and costs nothing extra.
 *
 * Either floor fades out as the camera comes down to it and is gone at floor level and below
 * (see fade()), so the camera can go under the floor and look up at a vehicle's underside.
 *
 * Underwater (setWater): for exhibits that show a vehicle submerged. The room becomes open
 * water: turquoise light from above, a seabed with a caustic net playing over it in place of
 * either floor, silt in the water and a backdrop that deepens with depth (underwater.ts).
 */
import * as THREE from 'three/webgpu'
import { positionWorld, reflector, uniform, vec3 } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { floorOpacity, stageShadow, STUDIO_FLOOR_RADIUS, type FloorName } from './logic'
import { caustic, WATER, WaterAmbience } from './underwater'

/**
 * A dark room lit by a few long softboxes, rendered once into a PMREM environment map. The long
 * thin panels are what put streaky studio highlights on clear coat and chrome, the "reflective
 * shine" of the tank studies. Positions and powers are the tank viewer's, which the owner liked.
 */
function softboxRoom(): THREE.Scene {
  const room = new THREE.Scene()
  room.add(new THREE.Mesh(new THREE.SphereGeometry(40, 32, 16), new THREE.MeshBasicMaterial({ color: 0x2b2d32, side: THREE.BackSide })))
  const box = (w: number, h: number, x: number, y: number, z: number, power: number, tint = 0xffffff) => {
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power), side: THREE.DoubleSide }))
    panel.position.set(x, y, z)
    panel.lookAt(0, 0, 0)
    room.add(panel)
  }
  // Two tall overhead strips, two side banks (one cool), and a long low panel at each end.
  box(4, 34, -6, 24, 1, 9); box(3, 34, 8, 24, 1, 6)
  box(8, 26, -24, 10, -6, 3.2); box(8, 26, 24, 10, 8, 2.4, 0xdfe8ff)
  box(26, 5, 0, 8, 28, 2.2); box(22, 4, 0, 6, -30, 2.6, 0xfff0dd)
  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 32), new THREE.MeshBasicMaterial({ color: 0x17181b }))
  floor.rotation.x = -Math.PI / 2; floor.position.y = -6
  room.add(floor)
  return room
}

/** Strength of the light from below once the floor has faded out (see Studio.fade). */
const UNDER_LIGHT = 2.2
const DAY = { background: 0x8d9096, key: 2.6, hemi: .5, environment: 1, reflection: .42 }
const SLATE = { background: 0x354454, key: 1.7, hemi: .44, environment: .65, reflection: .09 }
const NIGHT = { background: 0x06080c, key: .08, hemi: .07, environment: .14, reflection: .55 }
const SEA = { background: WATER.level, key: 1.9, hemi: 1.05, environment: .5, reflection: 0 }

export class Studio {
  readonly key = new THREE.DirectionalLight(0xfff3e4, DAY.key)
  readonly hemi = new THREE.HemisphereLight(0xdde6f5, 0x2a2b30, DAY.hemi)
  /** Lights undersides from below. Off above the floor; comes up as the floor fades out. */
  readonly under = new THREE.DirectionalLight(0xe6ecf5, 0)
  night = false
  /** True while the studio is showing its underwater look. */
  water = false
  floor: FloorName = 'Gloss'
  private readonly ambience = new WaterAmbience()
  private readonly caustics = uniform(0)
  private framed = 10
  private readonly background = new THREE.Color(DAY.background)
  private readonly fog = new THREE.Fog(DAY.background, 30, 85)
  private readonly environment: THREE.RenderTarget
  private readonly luminous: boolean
  private slate = false
  private readonly gloss: THREE.Mesh
  private readonly matte: THREE.Mesh
  private readonly reflection = uniform(DAY.reflection)
  private readonly reflector: ReturnType<typeof reflector>
  /** How solid the floor is drawn, 0 to 1 (see fade()). */
  private readonly opacity = uniform(1)

  constructor(private readonly scene: THREE.Scene, renderer: THREE.WebGPURenderer, o: { reflectionScale?: number; luminous?: boolean } = {}) {
    this.luminous = o.luminous ?? false
    scene.background = this.background
    scene.fog = this.fog
    const pmrem = new THREE.PMREMGenerator(renderer)
    const room = softboxRoom()
    this.environment = pmrem.fromScene(room, .03)
    room.traverse(x => { if (x instanceof THREE.Mesh) { x.geometry.dispose(); (x.material as THREE.Material).dispose() } })
    pmrem.dispose()
    scene.environment = this.environment.texture

    this.key.castShadow = true
    this.key.shadow.mapSize.set(2048, 2048)
    this.key.shadow.normalBias = .03
    this.key.shadow.bias = -.0003
    this.under.position.set(3, -12, -4)
    scene.add(this.key, this.key.target, this.hemi, this.under, this.under.target)

    // Gloss floor: dark base colour, plus the mirror image added as emission so the key light
    // does not double light the reflection.
    this.reflector = reflector({ resolutionScale: o.reflectionScale ?? .5 })
    const glossMaterial = new THREE.MeshStandardNodeMaterial({ metalness: .2, roughness: .28, transparent: true })
    glossMaterial.opacityNode = this.opacity
    glossMaterial.emissiveNode = this.reflector.rgb.mul(this.reflection)
    this.gloss = new THREE.Mesh(new THREE.CircleGeometry(STUDIO_FLOOR_RADIUS, 64), glossMaterial)
    this.gloss.rotation.x = -Math.PI / 2
    this.gloss.receiveShadow = true
    this.gloss.name = 'Gloss floor'
    // The reflector's target defines the mirror plane: its local +Z is the plane normal.
    this.gloss.add(this.reflector.target)

    // The matte floor is also the seabed: under water it takes the caustic net as light of its own.
    const matteMaterial = new THREE.MeshStandardNodeMaterial({ color: 0x6f737a, roughness: .92, metalness: 0, transparent: true })
    matteMaterial.emissiveNode = vec3(.42, .95, .88).mul(caustic(positionWorld.xz)).mul(this.caustics)
    this.matte = new THREE.Mesh(new THREE.CircleGeometry(STUDIO_FLOOR_RADIUS, 64), matteMaterial)
    this.matte.rotation.x = -Math.PI / 2
    this.matte.receiveShadow = true
    this.matte.name = 'Shadow floor'
    // Drawn before a vehicle's own see-through parts (canopies, force field wings), which
    // stand on it.
    this.gloss.renderOrder = this.matte.renderOrder = -10
    scene.add(this.gloss, this.matte, this.ambience.group)
    this.fitShadow(8)
    this.setFloor('Gloss')
    this.apply()
  }

  /** Sizes the key light's shadow box to cover a stage of this half width, in metres. */
  fitShadow(halfWidth: number, raisedRadius = 0): void {
    const s = this.key.shadow.camera
    const { key, radius: r, far, floorScale } = stageShadow(halfWidth, raisedRadius)
    this.key.position.copy(key)
    this.gloss.scale.set(floorScale, floorScale, 1)
    this.matte.scale.copy(this.gloss.scale)
    Object.assign(s, { left: -r, right: r, top: r, bottom: -r, near: 1, far })
    s.updateProjectionMatrix()
  }

  /** Preserve the pearl hull's pale edges against the daytime floor. */
  setSlate(on: boolean): void {
    if (on === this.slate) return
    this.slate = on
    this.apply()
  }

  /** Fog starts beyond what is framed, so wide shots (stress grids, line ups) stay clear. */
  fitFog(distance: number): void {
    this.framed = distance
    // Water hides distance much sooner than air: the vehicle is tinted a little and the seabed is lost.
    this.fog.near = this.water ? distance * .5 : distance + 15
    this.fog.far = this.water ? distance * 1.7 + 14 : distance * 2 + 70
  }

  setFloor(name: FloorName): void {
    this.floor = name
    this.showFloor()
  }

  /**
   * Call each frame with the camera's height above the floor. The floor fades as the camera
   * nears it and is not drawn at all from floor level down, which also skips the gloss floor's
   * reflection pass there.
   */
  fade(cameraHeight: number): void {
    const o = floorOpacity(cameraHeight)
    if (o === this.opacity.value) return
    this.opacity.value = o
    this.under.intensity = (1 - o) * UNDER_LIGHT
    ;(this.matte.material as THREE.MeshStandardMaterial).opacity = o
    this.showFloor()
  }

  private showFloor(): void {
    const shown = this.opacity.value > 0
    this.gloss.visible = shown && this.floor === 'Gloss' && !this.water
    this.matte.visible = shown && (this.floor === 'Shadow' || this.water)
  }

  setNight(on: boolean): void {
    this.night = on
    this.apply()
  }

  /** Switches between the studio and its underwater look. Night under water is the same sea, darker. */
  setWater(on: boolean): void {
    if (on === this.water) return
    this.water = on
    this.apply()
    this.fitFog(this.framed)
    this.showFloor()
  }

  private apply(): void {
    const night = this.night, water = this.water, dim = water && night ? .3 : 1
    const p = water ? SEA : night ? NIGHT : this.slate ? SLATE : DAY
    const cream = this.luminous && p === DAY
    this.background.setHex(cream ? 0xf3e8d2 : p.background).multiplyScalar(dim)
    this.fog.color.copy(this.background)
    this.key.intensity = p.key * dim
    this.key.color.setHex(water ? 0xa6f0ff : night ? 0xa8c0ff : 0xfff3e4)
    this.hemi.intensity = p.hemi * dim
    this.hemi.color.setHex(water ? 0x5fd6e4 : 0xdde6f5)
    this.hemi.groundColor.setHex(water ? 0x06343f : 0x2a2b30)
    this.scene.environmentIntensity = p.environment * dim
    this.reflection.value = cream ? .19 : p.reflection
    ;(this.gloss.material as THREE.MeshStandardNodeMaterial).color.setHex(this.slate ? 0x334355 : this.luminous ? 0xdaceb6 : 0x1b1c20)
    ;(this.matte.material as THREE.MeshStandardNodeMaterial).color.setHex(water ? 0x1f5560 : night ? 0x2a2c30 : this.slate ? 0x405265 : this.luminous ? 0xd9cdb6 : 0x6f737a)
    this.caustics.value = water ? .5 * dim : 0
    this.ambience.group.visible = water
  }

  dispose(): void {
    deferTextureDispose(this.environment)
    this.ambience.dispose()
    for (const m of [this.gloss, this.matte]) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); m.removeFromParent() }
    this.reflector.dispose()
    this.key.dispose(); this.hemi.dispose(); this.under.dispose(); this.under.removeFromParent()
  }
}
