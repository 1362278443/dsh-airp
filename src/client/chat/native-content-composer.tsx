import { Children, cloneElement, createElement, isValidElement } from 'react';
import type { ComponentType, ReactElement, ReactNode } from 'react';
/** DSH's content factory owns an independent text factory; compose at its public boundary. */
export function composeNativeUserFactory(original: Function, text: ReactNode) {
  return (name: string, input: any, ...rest: unknown[]): ReactNode => {
    if (name !== 'conversation.chat.user.content') return original(name, input, ...rest);
    const content = input.content;
    const attachments = content.attachments?.length
      ? original(name, { ...input, content: { ...content, text: '', extraBlocks: [], referenceLabels: [] } }, ...rest)
      : null;
    const extras =
      content.extraBlocks?.length || content.referenceLabels?.length
        ? original(name, { ...input, content: { ...content, text: '', attachments: [] } }, ...rest)
        : null;
    return createElement(
      'div',
      { 'data-airp-user-content': true, style: { display: 'grid', gap: 8, minWidth: 0 } },
      attachments,
      text,
      extras,
    );
  };
}
function renderComponent(renderer: unknown, props: unknown): ReactNode {
  const candidate = renderer as { type?: unknown };
  const render = candidate?.type ?? renderer;
  if (typeof render !== 'function') throw new Error('DSH 正文组件接口已变化，无法组合 AIRP 渲染');
  return render(props);
}
function rewrite(node: ReactNode, replace: (node: ReactElement) => ReactNode): ReactNode {
  if (Array.isArray(node)) return Children.map(node, child => rewrite(child, replace));
  if (!isValidElement<{ children?: ReactNode }>(node)) return node;
  const replacement = replace(node);
  if (replacement !== node) return replacement;
  return node.props.children === undefined ? node : cloneElement(node, {}, rewrite(node.props.children, replace));
}
function NativeBody({
  renderer,
  props,
  replace,
}: {
  renderer: unknown;
  props: unknown;
  replace: (node: ReactElement) => ReactNode;
}) {
  return rewrite(renderComponent(renderer, props), replace);
}
/** DSH 0.2.2 exposes its body as the assistant renderer's returned element. */
export function composeNativeContent<P>(
  renderer: ComponentType<P>,
  props: P,
  replace: (node: ReactElement) => ReactNode,
): ReactNode {
  const body = renderComponent(renderer, props);
  if (!isValidElement(body)) return body;
  return createElement(NativeBody, { renderer: body.type, props: body.props, replace });
}
