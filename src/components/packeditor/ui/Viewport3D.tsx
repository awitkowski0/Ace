/**
 * The 3D view of the pack editor: the suit's model (rest pose, textured) with a marker for every place something renders
 * from, and a move gizmo on the selected one. Scene space is the Studio's (model pixels, +X right, +Y up, -Z forward).
 */
import { useEffect, useRef, useState } from "react";
import type * as T from "three";
import { createScene, type SceneKit } from "../../../editor/viewers/scene3d";
import { RigView } from "../../animstudio/ui/viewport/rigView";
import type { RigModel } from "../../animstudio/ui/model";
import type { NumVec3 } from "../../animstudio/core";
import type { Pose } from "../../animstudio/core/sample";
import { focusScale } from "../core/crackle";
import { lumpFactor } from "../core/energyLoop";
import type { Cone, Quat } from "../core/flight";

/** Dark crackle dots: sizes are a dot's width in px; `count` is per bone, or per block (16 px) of a beam. */
export interface DotLook { colors: string[]; count: number; size: [number, number]; satellites: number; alpha: number }

export interface Marker {
  id: string;
  pos: NumVec3;
  /** where the render goes from here (unit vector), drawn as a short ray */
  dir?: NumVec3;
  color: string;
  label: string;
  /** a beam preview along `dir`: length in px and thickness in px */
  beam?: { length: number; width: number; end?: string;
    /** the core's colour (`end` is the glow's); with `glow` the beam is drawn as an opaque core inside a soft halo */
    core?: string;
    /** the halo's radius in px (the core's is `width`) */
    glow?: number;
    /** beams side by side, `spacing` px apart */
    count?: number;
    spacing?: number;
    /** the beam goes on past `length`: its last stretch fades out */
    fade?: boolean;
    opacity?: number;
    /** extra soft additive glow shells round the beam, out to twice the glow radius */
    bloom?: number;
    /** crackle dots along the beam, scattered up to `spread` px from its axis */
    crackle?: DotLook & { spread: number } };
  /** a flame cone along `dir` */
  flame?: { length: number; width: number; core: string; outer: string };
  /** cones along `dir` drawn the way JetFlameRenderer does (flame cones, nozzle glow, anti-grav pad); wins over `flame` */
  cones?: Cone[];
  /** crackle dots on the cubes of the named bones' faces, drawn in world space (a ghost marker carries them) */
  dots?: DotLook & { bones: string[]; faces: string[];
    /** px the dots hang off the faces */
    float?: number;
    /** dots swell near `at` (scene px): `grow` times at the point, easing to 1 at `reach` px away (focusScale) */
    focus?: { at: NumVec3; grow: number; reach: number } };
  /** glowing bones: the named bones' cubes drawn again over the rig, in world space (a ghost marker carries it) -- `emissive` in the rig's own texture at full brightness, darkened by `tint` (a #RRGGBB); any other blend as a tinted highlight */
  glow?: { bones: string[] | "all"; blend: string; tint: string; alpha: number };
  /** an energy loop: lumpy glowing tubes on cubic Bézier curves (four control points each, scene px), drawn in world space (a ghost marker carries it) */
  loop?: { curves: Array<[NumVec3, NumVec3, NumVec3, NumVec3]>; width: number; glow: number; bloom: number; glowAlpha: number; lit: boolean; lumps: number; lumpiness: number; core: string; color: string; alpha: number };
  /** drawn only (no ball, label or picking) */
  ghost?: boolean;
  movable?: boolean;
  /** the rotate gizmo can turn it; `quat` is its current scene-space orientation (x, y, z, w) */
  rotatable?: boolean;
  quat?: Quat;
  /** drawn dim: shown but not editable */
  dim?: boolean;
}

/** Where a marker is right now (a live frame moves markers without rebuilding them). */
export interface Placed { pos: NumVec3; dir?: NumVec3; quat?: Quat }
/** One animation frame from outside React: the rig's pose and the markers' new places by id. `dt` is seconds since the last frame (0 for a still draw). */
export interface LiveFrame { pose: Pose | null; place: Record<string, Placed> }

interface Props {
  rig: RigModel | null;
  texture: HTMLImageElement | null;
  markers: Marker[];
  selected: string | null;
  onSelect(id: string | null): void;
  /** live drag of the selected marker: total scene-px delta since the drag started */
  onDrag?(id: string, delta: NumVec3, phase: "move" | "end"): void;
  /** which gizmo the selected marker gets */
  mode?: "translate" | "rotate";
  /** live turn of the selected marker: its new scene-space orientation */
  onRotate?(id: string, q: Quat, phase: "move" | "end"): void;
  /** a pose for the model's bones (file rotation convention), e.g. the flight pose */
  pose?: Pose | null;
  /** an animation driver, called every frame while `animate` is on; the scene objects are moved directly, React does not re-render */
  live?: { current: (dt: number) => LiveFrame | null } | null;
  animate?: boolean;
  testId?: string;
}

/** Draw now (not on the next animation frame: a hidden or throttled window may never give one). */
const drawNow = (k: Kit) => { if (k.sc.renderer.domElement.width) k.sc.renderer.render(k.sc.scene, k.sc.camera); };

interface Kit { sc: SceneKit; THREE: typeof T; rig: RigView; markers: T.Group; groups: Map<string, T.Group>; labels: HTMLDivElement; tc: import("three/examples/jsm/controls/TransformControls.js").TransformControls; handle: T.Object3D }

export function Viewport3D({ rig, texture, markers, selected, onSelect, onDrag, mode = "translate", onRotate, pose, live, animate, testId }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const kit = useRef<Kit | null>(null);
  const [ready, setReady] = useState(0);
  const cb = useRef({ onSelect, onDrag, onRotate, selected, markers, mode });
  cb.current = { onSelect, onDrag, onRotate, selected, markers, mode };
  const drag = useRef<{ id: string; start: T.Vector3 } | null>(null);

  useEffect(() => {
    let dead = false;
    let k: Kit | null = null;
    (async () => {
      const el = host.current;
      if (!el) return;
      const sc = await createScene(el);
      const { TransformControls } = await import("three/examples/jsm/controls/TransformControls.js");
      if (dead) { sc.dispose(); return; }
      const THREE = sc.THREE;
      sc.grid.scale.setScalar(3.2); // 32 px cells round a 2-block wearer
      sc.camera.position.set(34, 30, -48);
      sc.controls.target.set(0, 16, 0);
      sc.camera.near = 0.5; sc.camera.far = 5000; sc.camera.updateProjectionMatrix();
      sc.controls.update();
      const rv = new RigView(THREE, { wire: false, xray: false });
      sc.scene.add(rv.group);
      const group = new THREE.Group();
      sc.scene.add(group);
      const labels = document.createElement("div");
      labels.className = "pe-labels";
      el.appendChild(labels);
      const handle = new THREE.Object3D();
      sc.scene.add(handle);
      const tc = new TransformControls(sc.camera, sc.renderer.domElement);
      tc.setSize(0.6);
      tc.setMode("translate");
      tc.setSpace("world");
      sc.scene.add(tc.getHelper());
      tc.addEventListener("dragging-changed", (e) => {
        sc.controls.enabled = !(e as unknown as { value: boolean }).value;
        const d = drag.current;
        if ((e as unknown as { value: boolean }).value) {
          const id = cb.current.selected;
          if (id) drag.current = { id, start: handle.position.clone() };
        } else if (d) {
          const p = handle.position;
          drag.current = null;
          if (cb.current.mode === "rotate") cb.current.onRotate?.(d.id, [handle.quaternion.x, handle.quaternion.y, handle.quaternion.z, handle.quaternion.w], "end");
          else cb.current.onDrag?.(d.id, [p.x - d.start.x, p.y - d.start.y, p.z - d.start.z], "end");
        }
      });
      tc.addEventListener("objectChange", () => {
        const d = drag.current;
        if (!d) return;
        const p = handle.position;
        if (cb.current.mode === "rotate") cb.current.onRotate?.(d.id, [handle.quaternion.x, handle.quaternion.y, handle.quaternion.z, handle.quaternion.w], "move");
        else cb.current.onDrag?.(d.id, [p.x - d.start.x, p.y - d.start.y, p.z - d.start.z], "move");
        sc.render();
      });
      tc.addEventListener("change", () => sc.render());
      k = { sc, THREE, rig: rv, markers: group, groups: new Map(), labels, tc, handle };
      kit.current = k;

      // click a marker to select it (a press that does not move: orbit drags stay orbit drags)
      const ray = new THREE.Raycaster();
      let down: { x: number; y: number } | null = null;
      const dom = sc.renderer.domElement;
      dom.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
      dom.addEventListener("pointerup", (e) => {
        if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || drag.current) { down = null; return; }
        down = null;
        const r = dom.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), sc.camera);
        ray.params.Points = { threshold: 1 };
        const balls: T.Object3D[] = [];
        group.traverse((o) => { if (o.userData.pick) balls.push(o); });
        const hits = ray.intersectObjects(balls, false);
        const id = hits[0]?.object.userData.id as string | undefined;
        if (id) cb.current.onSelect(id);
        else if (!tc.dragging) cb.current.onSelect(null);
      });
      // labels follow the camera (no idle render loop: they move only when the view or the markers do)
      sc.controls.addEventListener("change", () => placeLabels(k!));
      new ResizeObserver(() => { placeLabels(k!); drawNow(k!); }).observe(el);
      setReady((n) => n + 1);
    })();
    return () => {
      dead = true;
      if (k) { k.tc.dispose(); k.rig.dispose(); k.labels.remove(); k.sc.dispose(); }
      kit.current = null;
    };
  }, []);

  // model + texture
  useEffect(() => {
    const k = kit.current;
    if (!k) return;
    if (rig) k.rig.setRig(rig);
    k.rig.group.visible = !!rig;
    if (texture) {
      const t = new k.THREE.Texture(texture);
      t.magFilter = k.THREE.NearestFilter; t.minFilter = k.THREE.NearestFilter; t.colorSpace = k.THREE.SRGBColorSpace; t.needsUpdate = true;
      k.rig.setTextures([t]);
    } else k.rig.setTextures([]);
    drawNow(k);
  }, [rig, texture, ready]);

  // pose (the flight pose preview)
  useEffect(() => {
    const k = kit.current;
    if (!k) return;
    k.rig.setPose(pose ?? null);
    drawNow(k);
  }, [pose, rig, ready]);

  // markers
  useEffect(() => {
    const k = kit.current;
    if (!k) return;
    const { THREE } = k;
    for (const c of [...k.markers.children]) {
      k.markers.remove(c);
      c.traverse((o) => { const m = o as T.Mesh; m.geometry?.dispose(); (m.material as T.Material | undefined)?.dispose?.(); });
    }
    k.labels.textContent = "";
    k.groups.clear();
    const Y = new THREE.Vector3(0, 1, 0);
    const beamInfo = new Map<string, string>();
    for (const m of markers) {
      const sel = m.id === selected;
      // everything of one marker hangs off a group at its place, turned so +Y runs along `dir`: a live frame only moves the group
      const g = new THREE.Group();
      g.position.set(...m.pos);
      if (m.dir) g.quaternion.setFromUnitVectors(Y, new THREE.Vector3(...m.dir).normalize());
      else if (m.ghost) g.quaternion.setFromUnitVectors(Y, new THREE.Vector3(0, -1, 0));
      k.markers.add(g);
      k.groups.set(m.id, g);
      if (m.ghost) {
        addCones(k, g, m.cones ?? []);
        if (m.loop) addLoop(k, m.loop);
        if (m.glow) addGlow(k, m.glow);
        if (m.dots) {
          addDots(k, k.markers, boneDots(k, m, m.dots), m.dots, rng(m.id + "s"));
          const f = m.dots.focus;
          if (f) {
            const ring = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.1, f.reach), 16, 10), new THREE.MeshBasicMaterial({ color: 0xebcb8b, wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }));
            ring.position.set(...f.at);
            k.markers.add(ring);
          }
        }
        continue;
      }
      const ball = new THREE.Mesh(new THREE.SphereGeometry(sel ? 1.1 : 0.8, 16, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(m.color), depthTest: false, transparent: true, opacity: sel ? 1 : 0.85 }));
      ball.renderOrder = 10;
      if (m.dim) (ball.material as T.MeshBasicMaterial).opacity = 0.45;
      ball.userData = { pick: true, id: m.id };
      g.add(ball);
      if (m.dir) {
        if (m.beam) {
          const b = m.beam;
          const n = Math.max(1, Math.min(8, Math.round(b.count ?? 1)));
          const len = b.length;
          const fadeLen = b.fade ? Math.min(len * 0.3, 48) : 0;
          // cylinders along +Y of the marker's group (which runs along `dir`), from the origin out; the last stretch fades
          const cyl = (r: number, y0: number, y1: number, col: string, op: number, x: number, add = false) => {
            const geo = new THREE.CylinderGeometry(r, r, y1 - y0, 12, 1, true);
            geo.translate(x, (y0 + y1) / 2, 0);
            g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending })));
          };
          const op = b.opacity ?? 1;
          for (let i = 0; i < n; i++) {
            const x = (i - (n - 1) / 2) * (b.spacing ?? 0);
            const parts: Array<[number, number, number]> = [[0, len - fadeLen, 1]];
            if (fadeLen) for (let k = 0; k < 3; k++) parts.push([len - fadeLen + (fadeLen * k) / 3, len - fadeLen + (fadeLen * (k + 1)) / 3, [0.6, 0.35, 0.15][k]]);
            for (const [y0, y1, f] of parts) {
              if (b.glow !== undefined) {
                cyl(b.glow, y0, y1, b.end ?? m.color, 0.3 * f * op, x);
                cyl(b.width, y0, y1, b.core ?? "#FFFFFF", 0.9 * f * op, x);
              } else cyl(b.width, y0, y1, b.end ?? m.color, 0.55 * f, x);
            }
            // bloom: shells from the glow's radius out to twice it, each fainter
            const shells = Math.min(8, Math.round(b.bloom ?? 0));
            for (let j = 1; j <= shells; j++) cyl((b.glow ?? b.width) * (1 + j / shells), 0, len - fadeLen, b.end ?? m.color, 0.2 * op * (1 - j / (shells + 1)), x, true);
          }
          if (b.crackle) {
            const c = b.crackle;
            const rnd = rng(m.id + "c");
            const dots: Dot[] = Array.from({ length: Math.min(300, Math.round(c.count * len / 16)) }, () => {
              const a = rnd() * Math.PI * 2, rad = Math.sqrt(rnd()) * c.spread;
              return { p: new THREE.Vector3(Math.cos(a) * rad, rnd() * len, Math.sin(a) * rad), ...dotLook(c, rnd) };
            });
            addDots(k, g, dots, c, rnd);
          }
          beamInfo.set(m.id, JSON.stringify({ n, r: b.width, glow: b.glow ?? b.width, len, fade: !!b.fade, ...(b.bloom ? { bloom: b.bloom } : {}) }));
        } else if (m.cones) {
          addCones(k, g, m.cones);
        } else if (m.flame) {
          const len = m.flame.length;
          const mk = (r: number, col: string, op: number, l: number) => {
            const geo = new THREE.ConeGeometry(r, l, 14, 1, true);
            geo.translate(0, -l / 2, 0); // apex away from the nozzle
            geo.rotateX(Math.PI);
            return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: new THREE.Color(col), transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide }));
          };
          g.add(mk(m.flame.width, m.flame.outer, 0.35, len));
          g.add(mk(m.flame.width * 0.45, m.flame.core, 0.8, len * 0.62)); // JetFlameRenderer.drawFlame: core is 0.62 long, 0.45 wide
        } else {
          g.add(new THREE.ArrowHelper(Y, new THREE.Vector3(), 6, new THREE.Color(m.color).getHex(), 1.6, 1));
        }
      }
      const lab = document.createElement("div");
      lab.className = "pe-lab" + (sel ? " sel" : "");
      lab.textContent = m.label;
      lab.dataset.id = m.id;
      lab.dataset.pos = m.pos.map((n) => Math.round(n * 100) / 100).join(","); // where the marker is, for tests and tooltips
      const bi = beamInfo.get(m.id);
      if (bi) lab.dataset.beam = bi; // what was built for its beam (px), for tests
      lab.onclick = () => cb.current.onSelect(m.id);
      k.labels.appendChild(lab);
    }
    const s = markers.find((m) => m.id === selected);
    const gizmo = mode === "rotate" ? !!(s?.rotatable && onRotate) : !!(s?.movable && onDrag);
    if (s && gizmo && !drag.current) {
      k.tc.setMode(mode);
      k.handle.position.set(...s.pos);
      if (mode === "rotate" && s.quat) k.handle.quaternion.set(...s.quat); else k.handle.quaternion.identity();
      k.tc.attach(k.handle);
      (k.tc.getHelper() as T.Object3D).visible = true;
    } else if (!drag.current) {
      k.tc.detach();
      (k.tc.getHelper() as T.Object3D).visible = false;
    }
    drawNow(k);
    placeLabels(k);
  }, [markers, selected, ready, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // animation: a frame moves the rig and the marker groups directly (no React render); a drag freezes it
  useEffect(() => {
    const k = kit.current;
    const src = live;
    if (!k || !src) return;
    const frame = (dt: number) => {
      const f = src.current(dt);
      if (!f) return;
      k.rig.setPose(f.pose);
      const Y = new k.THREE.Vector3(0, 1, 0);
      for (const [id, pl] of Object.entries(f.place)) {
        const g = k.groups.get(id);
        if (!g) continue;
        g.position.set(...pl.pos);
        if (pl.dir) g.quaternion.setFromUnitVectors(Y, new k.THREE.Vector3(...pl.dir).normalize());
        const lab = k.labels.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
        if (lab) lab.dataset.pos = pl.pos.map((n) => Math.round(n * 100) / 100).join(",");
        if (id === cb.current.selected && !drag.current && k.tc.object) {
          k.handle.position.set(...pl.pos);
          if (cb.current.mode === "rotate" && pl.quat) k.handle.quaternion.set(...pl.quat);
        }
      }
      placeLabels(k);
      drawNow(k);
    };
    frame(0);
    if (!animate) return;
    let raf = 0, last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!drag.current) frame(dt);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live, animate, ready, markers]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div className="pe-vp3" ref={host} data-testid={testId} />;

  function placeLabels(k: Kit) {
    const r = k.sc.renderer.domElement.getBoundingClientRect();
    if (!r.width) return;
    const v = new k.THREE.Vector3();
    for (const el of Array.from(k.labels.children) as HTMLElement[]) {
      const g = k.groups.get(el.dataset.id ?? "");
      if (!g) continue;
      v.copy(g.position).project(k.sc.camera);
      const hidden = v.z > 1;
      el.style.display = hidden ? "none" : "";
      el.style.transform = `translate(${((v.x + 1) / 2) * r.width + 8}px, ${((1 - v.y) / 2) * r.height - 8}px)`;
    }
  }
}

// ---------------------------------------------------------------- crackle dots

/** A small deterministic random stream per marker, so a still frame of dots does not change on every redraw. */
function rng(seed: string): () => number {
  let a = 1779033703;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 3432918353);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Dot { p: T.Vector3; r: number; c: string }
/** A dot's radius (half a width picked from `size`, never below a visible 0.3 px) and colour. */
const dotLook = (look: DotLook, rnd: () => number) => ({ r: Math.max(0.3, (look.size[0] + rnd() * (look.size[1] - look.size[0])) / 2), c: look.colors[Math.floor(rnd() * look.colors.length)] });

/** Dots, each with `satellites` small ones round it, as one instanced sphere mesh in `parent`. */
function addDots(k: Kit, parent: T.Object3D, dots: Dot[], look: DotLook, rnd: () => number) {
  const { THREE } = k;
  const all: Dot[] = [];
  for (const d of dots) {
    all.push(d);
    for (let i = 0; i < look.satellites; i++) {
      const off = new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize().multiplyScalar(d.r * (1.5 + rnd()));
      all.push({ p: d.p.clone().add(off), r: d.r * 0.4, c: d.c });
    }
  }
  if (!all.length) return;
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial({ transparent: true, opacity: look.alpha, depthWrite: false }), all.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), col = new THREE.Color();
  all.forEach((d, i) => {
    mesh.setMatrixAt(i, m.compose(d.p, q, new THREE.Vector3(d.r, d.r, d.r)));
    mesh.setColorAt(i, col.set(d.c));
  });
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  parent.add(mesh);
}

/** Random points on the allowed faces of the cubes of the named bones (matched ignoring case), in world space, as the rig is posed now. */
function boneDots(k: Kit, m: Marker, look: NonNullable<Marker["dots"]>): Dot[] {
  const { THREE } = k;
  const rnd = rng(m.id);
  k.rig.group.updateMatrixWorld(true);
  const byLower = new Map([...k.rig.bones.keys()].map((n) => [n.toLowerCase(), n]));
  const out: Dot[] = [];
  const p = new THREE.Vector3(), n = new THREE.Vector3(), at = new THREE.Vector3();
  for (const want of look.bones) {
    const meshes = [...(k.rig.bones.get(byLower.get(want.toLowerCase()) ?? want)?.cubes.values() ?? [])].map((c) => c.mesh);
    if (!meshes.length) continue;
    for (let i = 0; i < look.count; i++) {
      const mesh = meshes[Math.floor(rnd() * meshes.length)];
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox!;
      const x = min.x + rnd() * (max.x - min.x), y = min.y + rnd() * (max.y - min.y), z = min.z + rnd() * (max.z - min.z);
      // the faces as the rig draws them (rigView `corners`): north is the cube's min z, east its max x
      switch (look.faces[Math.floor(rnd() * look.faces.length)]) {
        case "north": p.set(x, y, min.z); n.set(0, 0, -1); break;
        case "south": p.set(x, y, max.z); n.set(0, 0, 1); break;
        case "east": p.set(max.x, y, z); n.set(1, 0, 0); break;
        case "west": p.set(min.x, y, z); n.set(-1, 0, 0); break;
        case "up": p.set(x, max.y, z); n.set(0, 1, 0); break;
        default: p.set(x, min.y, z); n.set(0, -1, 0);
      }
      mesh.localToWorld(p);
      n.transformDirection(mesh.matrixWorld);
      const dot = dotLook(look, rnd);
      const f = look.focus;
      const swell = f ? focusScale(f, p.distanceTo(at.set(...f.at))) : 1;
      out.push({ p: p.clone().addScaledVector(n, 0.1 + (look.float ?? 0)), ...dot, r: dot.r * swell });
    }
  }
  return out;
}

// ---------------------------------------------------------------- glowing bones

/** The named bones' cubes (matched ignoring case), drawn again just in front of the rig as it is posed now. */
function addGlow(k: Kit, g: NonNullable<Marker["glow"]>) {
  const { THREE } = k;
  k.rig.group.updateMatrixWorld(true);
  const byLower = new Map([...k.rig.bones.keys()].map((n) => [n.toLowerCase(), n]));
  const names = g.bones === "all" ? [...k.rig.bones.keys()] : g.bones.map((b) => byLower.get(b.toLowerCase()) ?? b);
  const common = { transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  for (const name of names) {
    for (const { mesh } of k.rig.bones.get(name)?.cubes.values() ?? []) {
      const base = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as T.MeshLambertMaterial;
      const mat = g.blend === "emissive"
        ? new THREE.MeshBasicMaterial({ ...common, map: base.map, color: new THREE.Color(g.tint), opacity: g.alpha, alphaTest: 0.05 })
        : new THREE.MeshBasicMaterial({ ...common, color: new THREE.Color(g.tint), opacity: 0.45 * g.alpha, blending: THREE.AdditiveBlending });
      const o = new THREE.Mesh(mesh.geometry.clone(), mat);
      o.matrixAutoUpdate = false;
      o.matrix.copy(mesh.matrixWorld);
      o.renderOrder = 4;
      k.markers.add(o);
    }
  }
}

// ---------------------------------------------------------------- energy loop

/** The loop's tubes: a lumpy core, the glow round it, and `bloom` fainter shells out to twice the glow, each swept along its curve. Also the curve's control polygon. */
function addLoop(k: Kit, l: NonNullable<Marker["loop"]>) {
  const { THREE } = k;
  const N = 64, SEG = 8;
  for (const c of l.curves) {
    const curve = new THREE.CubicBezierCurve3(...c.map((p) => new THREE.Vector3(...p)) as [T.Vector3, T.Vector3, T.Vector3, T.Vector3]);
    const centers = curve.getSpacedPoints(N);
    const fr = curve.computeFrenetFrames(N, false);
    const tube = (scale: number, col: string, op: number, mode: "add" | "flat" | "lit") => {
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= N; i++) {
        const r = (l.width / 2) * scale * lumpFactor(l, i / N);
        for (let j = 0; j < SEG; j++) {
          const a = (j / SEG) * Math.PI * 2;
          const v = centers[i].clone().addScaledVector(fr.normals[i], Math.cos(a) * r).addScaledVector(fr.binormals[i], Math.sin(a) * r);
          pos.push(v.x, v.y, v.z);
          if (i < N) { const b = i * SEG, n = (i + 1) * SEG, j2 = (j + 1) % SEG; idx.push(b + j, n + j, n + j2, b + j, n + j2, b + j2); }
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      const opts = { color: new THREE.Color(col), transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide };
      if (mode === "lit") geo.computeVertexNormals();
      // lit: the core is an ordinary shaded material, not full-bright
      const mesh = new THREE.Mesh(geo, mode === "lit" ? new THREE.MeshLambertMaterial(opts) : new THREE.MeshBasicMaterial({ ...opts, blending: mode === "add" ? THREE.AdditiveBlending : THREE.NormalBlending }));
      mesh.renderOrder = 5;
      k.markers.add(mesh);
    };
    const shells = Math.min(8, l.bloom);
    for (let j = 1; j <= shells; j++) tube(l.glow * (1 + j / shells), l.color, 0.25 * l.glowAlpha * l.alpha * (1 - j / (shells + 1)), "add");
    tube(l.glow, l.color, 0.45 * l.glowAlpha * l.alpha, "add");
    tube(1, l.core, 0.95 * l.alpha, l.lit ? "lit" : "flat");
    const poly = new THREE.Line(new THREE.BufferGeometry().setFromPoints(c.map((p) => new THREE.Vector3(...p))), new THREE.LineBasicMaterial({ color: 0xebcb8b, transparent: true, opacity: 0.4, depthTest: false }));
    poly.renderOrder = 9;
    k.markers.add(poly);
  }
}

const FLAME_MID = 0.3, FLAME_MID_RADIUS = 0.8; // JetFlameRenderer.MID / MID_RADIUS (l.42-43)

/**
 * JetFlameRenderer.cone (l.298-339) as a mesh: `radius` wide at the nozzle, 0.8 of it at 0.3 of the length, then to a point,
 * fading as it goes (alpha 1 -> 0.75 -> 0), added to the scene like the game's additive flame buffer.
 */
function addCones(k: Kit, parent: T.Group, cones: Cone[]) {
  const { THREE } = k;
  for (const c of cones) {
    if (c.length <= 0 || c.radius <= 0) continue;
    const pts = [new THREE.Vector2(c.radius, 0), new THREE.Vector2(c.radius * FLAME_MID_RADIUS, c.length * FLAME_MID), new THREE.Vector2(0, c.length)];
    const geo = new THREE.LatheGeometry(pts, 16);
    const fade = [1, 0.75, 0];
    const rgb = new THREE.Color(c.color);
    const col: number[] = [];
    const pos = geo.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const f = y <= 1e-6 ? fade[0] : y >= c.length - 1e-6 ? fade[2] : fade[1];
      col.push(rgb.r * f, rgb.g * f, rgb.b * f);
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: c.alpha, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    parent.add(mesh); // the parent group is turned along the jet
  }
}

/** The handle follows the marker while not dragging (an edit elsewhere moved it). */
export const sameVec = (a: NumVec3, b: NumVec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
