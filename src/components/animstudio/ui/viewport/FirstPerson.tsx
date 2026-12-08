/** First-person inset of armor clips: the same clip at the same playhead as the wearer sees it, next to the third-person viewport. */
import { useEffect, useMemo, useRef, useState } from "react";
import { fpClipName, fpMode, samplePose, type Animation, type Pose } from "../../core";
import { setFirstPerson } from "../armor";
import { findHeldItem, followPairedClip, geoClips, type HeldItem } from "../firstPersonData";
import type { RigModel } from "../model";
import { useStudio, useStudioPick } from "../state";
import type { ViewportEngine } from "./engine";
import type { FpView } from "./fpView";

const MIN_W = 240;
const CAPTION_H = 74;

type Clip = { anim: Animation; from: "own" | "self" | "paired"; file?: string };

export function FirstPerson(props: { engine: ViewportEngine; host: string; rig: RigModel }) {
  const { firstPerson } = useStudioPick("firstPerson");
  return firstPerson.on ? <Inset {...props} /> : null;
}

function Inset({ engine, host, rig }: { engine: ViewportEngine; host: string; rig: RigModel }) {
  const api = useStudio();
  const s = useStudioPick("doc", "anim", "path", "texture", "rig", "firstPerson");
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<FpView | null>(null);
  const redraw = useRef<() => void>(() => {});
  const [room, setRoom] = useState({ w: 800, h: 450 });
  const [paired, setPaired] = useState<{ clip: string; anim: Animation; file: string } | null>(null);
  const [held, setHeld] = useState<HeldItem | null>(null);

  // ---- which clip the wearer sees
  const clips = useMemo(() => (s.doc?.kind === "animation" ? geoClips(s.doc) : []), [s.doc]);
  const inFile = !!s.anim && clips.some((a) => a.name === fpClipName(s.anim!));
  useEffect(() => {
    if (!s.anim || s.anim.endsWith("_fp") || inFile) { setPaired(null); return; }
    const clip = s.anim;
    return followPairedClip(host, s.path, clip, (r) => setPaired(r && { ...r, clip }));
  }, [host, s.path, s.anim, inFile]);
  const clip = useMemo<Clip | null>(() => {
    const own = clips.find((a) => a.name === s.anim);
    if (!own) return null;
    if (own.name.endsWith("_fp")) return { anim: own, from: "self" };
    const same = clips.find((a) => a.name === fpClipName(own.name));
    if (same) return { anim: same, from: "paired" };
    if (paired?.clip === own.name) return { anim: paired.anim, from: "paired", file: paired.file };
    return { anim: own, from: "own" };
  }, [clips, s.anim, paired]);

  // ---- what is in the hand
  useEffect(() => {
    let dead = false;
    setHeld(null);
    void findHeldItem(host, rig, s.rig?.path ?? s.path).then((h) => { if (!dead) setHeld(h); }, () => {});
    return () => { dead = true; };
  }, [host, rig, s.rig?.path, s.path]);

  // ---- canvas
  useEffect(() => {
    let dead = false;
    let v: FpView | null = null;
    void import("./fpView").then((m) => {
      if (dead || !stage.current) return;
      v = new m.FpView(() => redraw.current());
      v.canvas.style.cssText = "display:block;width:100%;height:100%";
      stage.current.appendChild(v.canvas);
      setView(v);
    });
    return () => { dead = true; setView(null); v?.dispose(); };
  }, []);
  useEffect(() => { view?.setModel(rig, host, s.texture, held); }, [view, rig, host, s.texture, held]);
  redraw.current = () => {
    const st = api.store.get();
    if (!view) return;
    if (!clip) { view.draw(null); return; }
    let pose: Pose = samplePose(clip.anim, st.time);
    // the open clip's unsaved pose and a running drag
    if (clip.from !== "paired") for (const over of [st.previewPose, engine.livePose()]) if (over) { pose = { ...pose }; for (const [b, p] of Object.entries(over)) pose[b] = { ...pose[b], ...p }; }
    view.draw({ anim: clip.anim, pose });
  };
  useEffect(() => { redraw.current(); }, [view, clip]);
  useEffect(() => engine.subscribeFrame(() => redraw.current()), [engine]);

  // ---- size: the remembered width, but never most of the viewport
  useEffect(() => {
    const p = box.current?.parentElement;
    if (!p) return;
    const ro = new ResizeObserver(() => setRoom({ w: p.clientWidth, h: p.clientHeight }));
    ro.observe(p);
    return () => ro.disconnect();
  }, []);
  const maxW = Math.max(MIN_W, Math.min(room.w * 0.6, ((room.h - 20 - CAPTION_H) * 16) / 9));
  const w = Math.round(Math.max(MIN_W, Math.min(maxW, s.firstPerson.width))), h = Math.round((w * 9) / 16);
  useEffect(() => { view?.resize(w, h); }, [view, w, h]);
  const resize = (e: React.PointerEvent) => {
    e.preventDefault(); e.stopPropagation();
    const x0 = e.clientX, w0 = w;
    const at = (ev: PointerEvent) => Math.round(Math.max(MIN_W, Math.min(maxW, w0 + x0 - ev.clientX)));
    const move = (ev: PointerEvent) => setFirstPerson(api, { width: at(ev) }, false);
    const up = (ev: PointerEvent) => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); setFirstPerson(api, { width: at(ev) }); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const text = clip ? describe(clip) : null;
  return (
    <div className="as-fp" ref={box} style={{ width: w }} data-testid="first-person" data-clip={clip?.anim.name} data-from={clip?.from} data-item={held?.kind ?? "none"} onPointerDown={(e) => e.stopPropagation()}>
      <div className="as-fp-grip" onPointerDown={resize} title="Drag to resize" data-testid="fp-grip" />
      <div className="as-fp-h"><b>First person</b><span className="clip">{clip?.anim.name ?? "no clip"}</span>
        <button tabIndex={-1} title="Hide the first-person view" data-testid="fp-close" onMouseDown={(e) => e.preventDefault()} onClick={() => setFirstPerson(api, { on: false })}>×</button></div>
      <div className="as-fp-stage" ref={stage} style={{ height: h }}><i className="cross" /></div>
      <div className="as-fp-cap">
        {text && <div>{text}</div>}
        {held?.kind === "exact" && <div>{held.id} is placed as in game. The game hides the arm holding it.</div>}
        {held?.kind === "approx" && <div className="warn">Item position is approximate: no item model found for {held.name}.</div>}
      </div>
    </div>
  );
}

function describe(c: Clip): string {
  if (c.from === "paired") return `Plays its own clip${c.file ? ` (${c.file.slice(c.file.lastIndexOf("/") + 1)})` : " (in this file)"}. Edit it there.`;
  if (c.from === "self") return "The first-person clip itself, live. The big view puts the same numbers on the body.";
  const m = fpMode(c.anim);
  if (m === "rest") return 'No separate clip. Marked "first_person": "rest", so the arm stays still.';
  if (m === "raw") return 'No separate clip. Marked "first_person": "raw", so the numbers are used as they are.';
  if (m === "body-driven") return "No separate clip: converted by the game, only partly because the body turns far.";
  return "No separate clip: converted from this one the way the game does it.";
}
