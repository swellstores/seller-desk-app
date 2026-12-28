// Keeps the keyboard's place. When what has the focus goes away (a row that's deleted, a button whose work is done, a whole
// screen), the browser puts the focus on nothing. This puts it on what's next to it in a list, or else on the title, which a
// screen reader then reads.
const PRESSED = 'a[href],button:not(:disabled)';
export const titleOf = (box: ParentNode) => box.querySelector<HTMLElement>('[data-title]');

export function keepPlace(box: HTMLElement): () => void {
  const root = box.getRootNode() as ShadowRoot;
  let last: HTMLElement | null = null;
  let trail: { parent: Element; at: number }[] = [];
  const came = (e: FocusEvent) => {
    last = e.target as HTMLElement;
    trail = [];
    for (let n: Element = last; n !== box && n.parentElement; n = n.parentElement) trail.push({ parent: n.parentElement, at: [...n.parentElement.children].indexOf(n) });
  };
  const check = () => {
    if (!last || last.isConnected || root.activeElement) return;
    last = null;
    // the person has gone on to something else on the page
    if (document.activeElement && document.activeElement !== document.body && document.activeElement !== root.host) return;
    const here = trail.find((t) => t.parent.isConnected);
    if (!here) return;
    const near = here.parent.matches('ul,ol,.btns,[data-list]') ? here.parent.children[Math.min(here.at, here.parent.children.length - 1)] : undefined;
    const next = near?.matches(PRESSED) ? (near as HTMLElement) : near?.querySelector<HTMLElement>(PRESSED);
    (next ?? titleOf(here.parent.closest('dialog') ?? box))?.focus({ preventScroll: !next });
  };
  // left for nothing: either a press on an empty spot, or the thing itself is going
  const left = (e: FocusEvent) => { if (!e.relatedTarget) setTimeout(() => { if (last === e.target && last?.isConnected && root.activeElement !== last) last = null; else check(); }); };
  const watch = new MutationObserver(check);
  watch.observe(box, { childList: true, subtree: true });
  box.addEventListener('focusin', came);
  box.addEventListener('focusout', left);
  return () => { watch.disconnect(); box.removeEventListener('focusin', came); box.removeEventListener('focusout', left); };
}
