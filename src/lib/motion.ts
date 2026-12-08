/**
 * Motion helpers. Everything here animates opacity/transform only (compositor work, no layout), stays short enough that
 * it never delays input, and is skipped when the OS asks for reduced motion. CSS-driven enter animations live in
 * styles/theme.css ("Motion"); this file is for the few transitions that need JS to know *when* to run.
 */
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Fade new content in after an in-place swap (editor switching files). Restarting mid-way is fine. */
export function softSwap(el: HTMLElement | null, ms = 120) {
  if (!el || reduced() || typeof el.animate !== "function") return;
  el.getAnimations().forEach((a) => a.cancel());
  el.animate([{ opacity: 0.55 }, { opacity: 1 }], { duration: ms, easing: "cubic-bezier(.2,.7,.3,1)" });
}
