/** Cosmetic animation must never hold up interaction or a completed response. */
export const STARTUP_SPLASH_MS = 600;
export function animateStartupSplash(reducedMotion: boolean, frame: () => void, settle: () => void): () => void {
  if (reducedMotion) { settle(); return () => {}; }
  const interval = setInterval(frame, 180);
  const timer = setTimeout(() => { clearInterval(interval); settle(); }, STARTUP_SPLASH_MS);
  return () => { clearInterval(interval); clearTimeout(timer); };
}
