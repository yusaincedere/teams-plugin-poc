/** Puts text on the clipboard; false when the browser refuses. */
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return copyOldWay(text); }
}

/** Teams may not let a tab use the clipboard directly. */
function copyOldWay(text: string) {
  const box = document.createElement('textarea');
  box.value = text;
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  return done;
}
