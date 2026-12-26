/**
 * Native macOS Apple Silicon Metal Hardware-Raytraced Mira Demo for ThreeRT (`threert-render play`).
 *
 * Uses 100% real procedural Mira geometry (Omega, Buggy, Cyber + Alpine Spiral Skydeck Space Base
 * with Buckminster glass dome & conifers + Volcanic Mire Spire Atrium & molten lava river) running
 * natively on Metal 3 hardware ray queries + MetalFX temporal reconstruction.
 *
 * Controls inside `threert-render play`:
 *   Left-drag / Right-drag / Wheel / WASD+QE : Orbit, pan, zoom, fly camera
 *   N : Next Mira vehicle (Omega -> Buggy -> Cyber)
 *   M : Switch Mira world (Alpine Space Base <-> Volcanic Fire Lava GI)
 *   T : Cycle Time of Day (Golden Hour -> High Noon -> Twilight -> Night + Headlights)
 *   L : Toggle twin SpotLight headlights
 *   C : Toggle Auto-Cruise driving around the courtyard
 *   R : Reset camera · P : Save PNG snapshot · Alt+M : Toggle MetalFX · Esc : Quit
 */
import {
  Color,
  DirectionalLight,
  GLTFModel,
  Group,
  PerspectiveCamera,
  PointLight,
  Scene,
  SkyAtmosphere,
  SpotLight,
  Vector3,
} from "@threert/scene";
import { defineGame, hud, type FrameContext } from "@threert/gameplay";

type WorldId = "alpine" | "volcanic";
type VehicleId = "omega" | "buggy" | "cyber";
type TimeId = "golden" | "noon" | "twilight" | "night";

interface DemoState {
  world: WorldId;
  vehicle: VehicleId;
  time: TimeId;
  headlights: boolean;
  cruise: boolean;
}

const WORLDS: WorldId[] = ["alpine", "volcanic"];
const VEHICLES: VehicleId[] = ["omega", "buggy", "cyber"];
const TIMES: TimeId[] = ["golden", "noon", "twilight", "night"];

let alpineWorld!: GLTFModel;
let volcanicWorld!: GLTFModel;
let vehicleModels!: Record<VehicleId, GLTFModel>;
let vehicleRig!: Group;
let sun!: DirectionalLight;
let sky!: SkyAtmosphere;
let headlights!: [SpotLight, SpotLight];
let lavaFill!: PointLight;
let cam!: PerspectiveCamera;
let cruisePhase = 0;
let lastAppliedKey = "";

function applyEnvironment(s: DemoState): void {
  const volcanic = s.world === "volcanic";
  alpineWorld.visible = !volcanic;
  volcanicWorld.visible = volcanic;
  for (const id of VEHICLES) {
    vehicleModels[id].visible = s.vehicle === id;
  }

  let elev = 14;
  let azim = 232;
  let lux = 58000;
  let sunCol = 0xffc688;
  let ev = 12.2;
  let glow = 0x3b6ea5;
  let glowIntensity = 0.08;

  if (s.time === "noon") {
    elev = 54;
    azim = 205;
    lux = 92000;
    sunCol = 0xfff8ee;
    ev = 13.9;
    glow = 0x628ec2;
    glowIntensity = 0.05;
  } else if (s.time === "twilight") {
    elev = 5.5;
    azim = 242;
    lux = 14000;
    sunCol = 0xff8a4c;
    ev = 9.8;
    glow = 0x5c3e5a;
    glowIntensity = 0.14;
  } else if (s.time === "night") {
    elev = -12;
    azim = 235;
    lux = 80;
    sunCol = 0x7da4e0;
    ev = 5.6;
    glow = 0x16294a;
    glowIntensity = 0.18;
  } else if (volcanic) {
    elev = 11;
    azim = 238;
    lux = 36000;
    sunCol = 0xffa060;
    ev = 11.4;
    glow = 0x8a3a18;
    glowIntensity = 0.22;
  }

  sun.color.set(sunCol);
  sun.intensity = lux;
  sun.setSunAngles(elev, azim);
  sky.glow = new Color(glow);
  sky.glowIntensity = glowIntensity;
  cam.setManualExposure(ev);

  const lampIntensity = s.headlights ? (s.time === "night" ? 95000 : 32000) : 0;
  headlights[0].intensity = lampIntensity;
  headlights[1].intensity = lampIntensity;
  lavaFill.intensity = volcanic ? 42000 : 0;

  hud.set({
    items: [
      { type: "text", anchor: "top-left", label: "Mira Native Metal HWRT", text: `${volcanic ? "Volcanic Fire" : "Alpine Space Base"} · ${s.vehicle.toUpperCase()}`, size: "large" },
      { type: "text", anchor: "top-right", label: "Lighting", text: `${s.time.toUpperCase()} · Lamps ${s.headlights ? "ON" : "OFF"} · ${s.cruise ? "CRUISE" : "PARKED"}`, tone: "accent", size: "small" },
      { type: "text", anchor: "bottom", text: "Drag: Orbit · Wheel: Zoom · WASD: Fly · N: Vehicle · M: World · T: Time · L: Lamps · C: Cruise · P: Snapshot · Alt+M: MetalFX", tone: "dim", size: "small" },
    ],
  });
}

function setCameraView(pos: [number, number, number], target: [number, number, number]): void {
  cam.position.set(pos[0], pos[1], pos[2]);
  cam.lookAt(new Vector3(target[0], target[1], target[2]));
}

export default defineGame<DemoState>({
  state: {
    world: "alpine",
    vehicle: "omega",
    time: "golden",
    headlights: true,
    cruise: false,
  },
  keys: {
    N: "nextVehicle",
    M: "nextWorld",
    T: "nextTime",
    L: "toggleHeadlights",
    C: "toggleCruise",
  },
  setup() {
    const scene = new Scene();

    sun = new DirectionalLight(0xffc688, 58000);
    sun.setSunAngles(14, 232);
    scene.add(sun);

    sky = new SkyAtmosphere({
      sun,
      dynamic: true,
      aerialPerspective: 1,
      glow: 0x3b6ea5,
      glowIntensity: 0.08,
    });
    scene.environment = sky;

    alpineWorld = new GLTFModel("assets/mira-alpine-world.glb");
    alpineWorld.name = "mira-alpine-world";
    scene.add(alpineWorld);

    volcanicWorld = new GLTFModel("assets/mira-volcanic-world.glb");
    volcanicWorld.name = "mira-volcanic-world";
    volcanicWorld.visible = false;
    scene.add(volcanicWorld);

    vehicleRig = new Group();
    vehicleRig.name = "mira-vehicle-rig";
    scene.add(vehicleRig);

    vehicleModels = {
      omega: new GLTFModel("assets/mira-omega.glb"),
      buggy: new GLTFModel("assets/mira-buggy.glb"),
      cyber: new GLTFModel("assets/mira-cyber.glb"),
    };
    vehicleModels.omega.name = "mira-omega";
    vehicleModels.buggy.name = "mira-buggy";
    vehicleModels.cyber.name = "mira-cyber";
    vehicleModels.buggy.visible = false;
    vehicleModels.cyber.visible = false;
    vehicleRig.add(vehicleModels.omega, vehicleModels.buggy, vehicleModels.cyber);

    // Twin physical SpotLight headlights attached to the hero vehicle rig (vehicle local forward is -Z).
    const mkLamp = (side: number) => {
      const sl = new SpotLight(0xfff1d4, 32000, 65, 0.56, 0.45, 2);
      sl.radius = 0.14;
      sl.position.set(side * 0.72, 0.92, -2.05);
      sl.target.position.set(side * 0.55, 0.15, -18.0);
      vehicleRig.add(sl, sl.target);
      return sl;
    };
    headlights = [mkLamp(-1), mkLamp(1)];

    // Emissive lava bounce assist for Volcanic Fire scene.
    lavaFill = new PointLight(0xff5a14, 0, 26, 2);
    lavaFill.radius = 1.6;
    lavaFill.position.set(-5.2, 0.95, -1.5);
    scene.add(lavaFill);

    cam = new PerspectiveCamera(46, 16 / 9, 0.1, 450);
    cam.id = "camera";
    setCameraView([5.6, 2.3, 6.4], [-0.8, 1.15, -1.8]);
    scene.add(cam);

    lastAppliedKey = "";
    cruisePhase = 0;

    return {
      scene,
      camera: cam,
      options: { name: "mira-native-rt", preset: "cinematic" as const, width: 1280, height: 720 },
    };
  },

  handlers: {
    nextVehicle(tx) {
      const idx = VEHICLES.indexOf(tx.state.vehicle);
      tx.state.vehicle = VEHICLES[(idx + 1) % VEHICLES.length];
    },
    nextWorld(tx) {
      const idx = WORLDS.indexOf(tx.state.world);
      tx.state.world = WORLDS[(idx + 1) % WORLDS.length];
    },
    nextTime(tx) {
      const idx = TIMES.indexOf(tx.state.time);
      tx.state.time = TIMES[(idx + 1) % TIMES.length];
    },
    toggleHeadlights(tx) {
      tx.state.headlights = !tx.state.headlights;
    },
    toggleCruise(tx) {
      tx.state.cruise = !tx.state.cruise;
    },
    preset(tx, ev: { world?: WorldId; vehicle?: VehicleId; time?: TimeId; headlights?: boolean; cruise?: boolean }) {
      if (ev.world) tx.state.world = ev.world;
      if (ev.vehicle) tx.state.vehicle = ev.vehicle;
      if (ev.time) tx.state.time = ev.time;
      if (typeof ev.headlights === "boolean") tx.state.headlights = ev.headlights;
      if (typeof ev.cruise === "boolean") tx.state.cruise = ev.cruise;
    },
  },

  frame(f: FrameContext<DemoState>) {
    const s = f.state;
    const key = `${s.world}|${s.vehicle}|${s.time}|${s.headlights}|${s.cruise}`;
    if (key !== lastAppliedKey) {
      lastAppliedKey = key;
      applyEnvironment(s);
    }

    if (s.cruise && f.dt > 0) {
      cruisePhase += Math.min(f.dt, 0.05) * 0.55;
      const r = 4.2;
      const x = Math.sin(cruisePhase) * r;
      const z = Math.sin(cruisePhase * 2) * r * 0.44;
      const dx = Math.cos(cruisePhase) * r;
      const dz = Math.cos(cruisePhase * 2) * 2 * r * 0.44;
      vehicleRig.position.set(x, 0, z);
      vehicleRig.rotation.y = Math.atan2(-dx, -dz);
    } else if (!s.cruise) {
      vehicleRig.position.set(0, 0, 0);
      vehicleRig.rotation.y = Math.PI - 0.18;
    }
  },
});
