// The seller area's block (swell.json storefront.embeds, seller_area): the whole of /seller on the storefront.
// Built by scripts/build-embed.mjs into frontend/public/embed.js.
import { render } from 'preact';
import { Root } from './app';
import { keepPlace } from './ui/place';
import css from './styles.css';
import type { Context } from './types';

declare global { interface Window { SwellAppBlocks?: { push: (...r: unknown[]) => unknown } } }

// Light or dark, from the storefront's own page color: what the greens and reds are chosen by
function isDark(el: Element): boolean {
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
  const color = getComputedStyle(el).backgroundColor;
  if (!pen) return false;
  pen.fillStyle = color;
  pen.fillRect(0, 0, 1, 1);
  const [r = 255, g = 255, b = 255, a = 0] = pen.getImageData(0, 0, 1, 1).data;
  return a > 0 && 0.299 * r + 0.587 * g + 0.114 * b < 110;
}

let sheet: CSSStyleSheet | null = null;
let unmount = () => {};
function mount(element: HTMLElement, context: Context) {
  const root = element.shadowRoot ?? element.attachShadow({ mode: 'open', delegatesFocus: false });
  if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(css); }
  root.adoptedStyleSheets = [sheet];
  // one at a time: two would both answer to the page's address
  unmount();
  const box = document.createElement('div');
  box.className = 'sd';
  root.replaceChildren(box);
  box.toggleAttribute('data-dark', isDark(box));
  // its own width decides the layout, not the window's: a theme may give it a column
  const fit = () => { const w = box.clientWidth; box.dataset.w = w < 640 ? 's' : w < 980 ? 'm' : 'l'; };
  fit();
  const watch = new ResizeObserver(fit);
  watch.observe(box);
  render(<Root context={context} />, box);
  const leave = keepPlace(box);
  let on = true;
  return (unmount = () => { if (!on) return; on = false; leave(); watch.disconnect(); render(null, box); });
}
(window.SwellAppBlocks ||= [] as unknown as { push: (...r: unknown[]) => unknown }).push({ app: 'seller_desk', blocks: { seller_area: { mount } } });
