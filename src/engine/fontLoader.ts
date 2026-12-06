/**
 * Dynamic local .TTF / .OTF font loader for Canvas2D live preview using FontFace API.
 * Loads fonts directly via ShutDaCut's sdc-media:// protocol (zero copies, cached per session).
 */

const loadedKeys = new Set<string>();
const pendingKeys = new Set<string>();

export function ensureCustomFontLoaded(family?: string, filePath?: string): void {
  if (!family || !filePath || typeof FontFace === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const key = `${family}|${filePath}`;
  if (loadedKeys.has(key) || pendingKeys.has(key)) return;

  pendingKeys.add(key);
  const mediaUrl = `sdc-media://local/?path=${encodeURIComponent(filePath)}`;
  try {
    const face = new FontFace(family, `url("${mediaUrl}")`);
    face
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        loadedKeys.add(key);
      })
      .catch(() => {
        // Ignore corrupt/missing font files gracefully
      })
      .finally(() => {
        pendingKeys.delete(key);
      });
  } catch {
    pendingKeys.delete(key);
  }
}
