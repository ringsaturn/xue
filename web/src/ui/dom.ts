/** An element the page's markup must carry. A renamed or missing id throws
 * here, where the page starts, rather than as a `TypeError` at its first use
 * after part of the page has been wired. */
export function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

/** One element with its class and, optionally, its text: the cards and the
 * sounding section build their markup out of these. The class is always
 * set, so `""` writes an empty `class` attribute. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
