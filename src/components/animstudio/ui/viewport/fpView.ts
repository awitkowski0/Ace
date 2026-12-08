/** Three.js side of the first-person inset: the two suit arms and the held item under the game's hand transforms (core/firstperson.ts). */
import * as THREE from "three";
import { armStack, armsOf, chain4, firstPersonArm, FP_FOV, fpMode, heldItemMatrix, HELD_ITEM_BONE, scale4, type Animation, type Mat4, type NumVec3, type Pose } from "../../core";
import type { HeldItem } from "../firstPersonData";
import type { RigModel } from "../model";
import { loadImage } from "../resolve";
import { RigView } from "./rigView";

const PX: Mat4 = scale4(1 / 16, 1 / 16, 1 / 16);
const D2R = Math.PI / 180;

/** `root` and everything below it, cut loose from its parents (the game draws the arm bone alone). `only` keeps the cubes under that bone. */
export function subRig(rig: RigModel, root: string, only?: string): RigModel {
  const under = (b: string, top: string): boolean => { for (let n = 0, p: string | undefined = b; p && n < 1000; n++, p = rig.bones.find((x) => x.name === p)?.parent) if (p === top) return true; return false; };
  return {
    ...rig,
    bones: rig.bones.filter((b) => under(b.name, root)).map((b) => ({
      ...b, parent: b.name === root ? undefined : b.parent, cubes: only ? (under(b.name, only) ? b.cubes : []) : under(b.name, HELD_ITEM_BONE) ? [] : b.cubes,
    })),
  };
}

export interface FpFrame { anim: Animation; pose: Pose }

export class FpView {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FP_FOV, 16 / 9, 0.05, 50);
  private arms: Record<"right" | "left", { view: RigView; mount: THREE.Group; bone: string | null; pivot: NumVec3; rest: NumVec3 }>;
  private item: { view: RigView; mount: THREE.Group };
  private held: HeldItem | null = null;
  private suitTex: THREE.Texture | null = null;
  private itemTex: THREE.Texture | null = null;
  private last = "";
  private dead = false;
  private loads = 0;

  constructor(private changed: () => void) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0, 0);
    // the game multiplies light into the texture's own (gamma) colours
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.canvas = this.renderer.domElement;
    // vanilla's two level lights over 0.4 ambient (Lighting.setupLevel)
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.4 * Math.PI));
    for (const p of [[0.2, 1, -0.7], [-0.2, 1, 0.7]]) { const l = new THREE.DirectionalLight(0xffffff, 0.6 * Math.PI); l.position.set(p[0], p[1], p[2]); this.scene.add(l); }
    const mk = () => {
      const view = new RigView(THREE, { wire: false, xray: false }), mount = new THREE.Group();
      mount.matrixAutoUpdate = false;
      mount.add(view.group);
      this.scene.add(mount);
      return { view, mount };
    };
    this.arms = { right: { ...mk(), bone: null, pivot: [-5, 22, 0], rest: [0, 0, 0] }, left: { ...mk(), bone: null, pivot: [5, 22, 0], rest: [0, 0, 0] } };
    this.item = mk();
  }

  setModel(rig: RigModel, host: string, texture: string | null, held: HeldItem | null) {
    this.held = held;
    for (const side of ["right", "left"] as const) {
      const a = this.arms[side], name = side === "right" ? "RightArm" : "LeftArm";
      const bone = rig.bones.find((b) => b.name === "armor" + name) ?? rig.bones.find((b) => b.name === "biped" + name);
      a.bone = bone?.name ?? null;
      a.pivot = bone?.pivot ?? a.pivot;
      a.rest = bone?.rotation ?? [0, 0, 0];
      a.view.setRig(bone ? subRig(rig, bone.name, side === "right" && held?.kind === "approx" ? HELD_ITEM_BONE : undefined) : { ...rig, bones: [] });
    }
    this.item.view.setRig(held?.kind === "exact" ? held.rig : { ...rig, bones: [] });
    const id = ++this.loads;
    const tex = async (p: string | null) => {
      const img = p ? await loadImage(host, p) : null;
      if (!img) return null;
      const t = new THREE.Texture(img);
      t.magFilter = t.minFilter = THREE.NearestFilter;
      t.needsUpdate = true;
      return t;
    };
    void Promise.all([tex(texture), tex(held?.kind === "exact" ? held.texture : null)]).then(([s, i]) => {
      if (this.dead || id !== this.loads) { s?.dispose(); i?.dispose(); return; }
      this.suitTex?.dispose(); this.itemTex?.dispose();
      this.suitTex = s; this.itemTex = i;
      this.arms.right.view.setTextures([s]);
      this.arms.left.view.setTextures([s]);
      this.item.view.setTextures([i]);
      this.invalidate();
    });
    this.invalidate();
  }
  resize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }
  private invalidate() { this.last = ""; this.changed(); }

  /** draws only when something the wearer sees changed */
  draw(f: FpFrame | null) {
    if (this.dead) return;
    const armPose = (side: "right" | "left") => f?.pose[`armor${side === "right" ? "Right" : "Left"}Arm`] ?? f?.pose[`biped${side === "right" ? "Right" : "Left"}Arm`];
    const turn = f?.pose[HELD_ITEM_BONE]?.rotation;
    const key = f ? JSON.stringify([f.anim.name, armPose("right"), armPose("left"), turn]) : "none";
    if (key === this.last) return;
    this.last = key;
    const moves = f ? armsOf(f.anim) : { left: false, right: false };
    const mode = f ? fpMode(f.anim) : "convert";
    for (const side of ["right", "left"] as const) {
      const a = this.arms[side], right = side === "right";
      // vanilla hides the main arm behind an item; the other arm shows only while a clip moves it
      a.mount.visible = !!a.bone && (right ? this.held?.kind !== "exact" : moves.left);
      if (!a.bone || !a.mount.visible) continue;
      const p = firstPersonArm(right, armPose(side), mode, a.rest);
      const n = a.view.boneRest(a.bone)!;
      n.group.position.set(n.restPos.x - p.pos[0], n.restPos.y + p.pos[1], n.restPos.z + p.pos[2]);
      n.group.rotation.set(p.rot[0], p.rot[1], p.rot[2], "ZYX");
      n.group.scale.set(p.scale[0], p.scale[1], p.scale[2]);
      const h = right ? a.view.boneRest(HELD_ITEM_BONE) : undefined;
      if (h) h.group.rotation.set(h.restRot.x - (turn?.[0] ?? 0) * D2R, h.restRot.y - (turn?.[1] ?? 0) * D2R, h.restRot.z + (turn?.[2] ?? 0) * D2R, "ZYX");
      a.mount.matrix.fromArray(chain4(armStack(right), PX));
      a.mount.matrixWorldNeedsUpdate = true;
    }
    this.item.mount.visible = this.held?.kind === "exact";
    if (this.held?.kind === "exact") {
      const a = this.arms.right;
      this.item.mount.matrix.fromArray(chain4(heldItemMatrix({
        arm: moves.right ? firstPersonArm(true, armPose("right"), mode, a.rest) : undefined, pivot: a.pivot, turn, display: this.held.display,
      }), PX));
      this.item.mount.matrixWorldNeedsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.dead = true;
    this.arms.right.view.dispose(); this.arms.left.view.dispose(); this.item.view.dispose();
    this.suitTex?.dispose(); this.itemTex?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
