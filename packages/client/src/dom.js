/** A tiny rendering helper. Text is always set as text, never parsed as HTML. */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

export function mount(...nodes) {
  const root = document.getElementById('app');
  root.replaceChildren(...nodes);
  const focus = /** @type {HTMLElement | null} */ (root.querySelector('h1, h2'));
  if (focus) { focus.setAttribute('tabindex', '-1'); focus.focus(); }
}
