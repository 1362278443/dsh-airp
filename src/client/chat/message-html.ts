import createDOMPurify, { type WindowLike } from 'dompurify';
import { marked } from 'marked';
import { scopeMessageCss } from './message-css.js';

const purifiers = new WeakMap<object, ReturnType<typeof createDOMPurify>>();
/** The result is mounted only inside a message-owned ShadowRoot, including its CSS. */
export function renderMessageHtml(text: string, view: Window): string {
  let purifier = purifiers.get(view);
  if (!purifier) {
    purifier = createDOMPurify(view as unknown as WindowLike);
    purifiers.set(view, purifier);
  }
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  const sanitized = purifier.sanitize(html, {
    ADD_TAGS: ['style'],
    ADD_ATTR: ['target'],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base', 'meta', 'link'],
    // Keep a leading style element: sanitizing a body alone would discard it.
    FORCE_BODY: true,
  });
  return sanitized.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_whole, open, css, close) => `${open}${scopeMessageCss(css)}${close}`,
  );
}
export const messageBaseCss = `:host{display:block;contain:content;min-width:0;color:inherit;font:inherit;line-height:1.7}*,*::before,*::after{box-sizing:border-box}p{margin:0 0 1em}p:last-child{margin-bottom:0}img,video{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow:auto}pre,code{font-family:var(--ds-font-family-code,monospace)}table{border-collapse:collapse;max-width:100%}th,td{padding:6px 10px;border:1px solid var(--dsw-alias-border-l1,#8886)}a{color:var(--dsw-alias-link,LinkText)}details>summary{cursor:pointer}`;
