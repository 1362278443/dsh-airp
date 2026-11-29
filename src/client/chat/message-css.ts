import parse from 'css-tree/parser';
import generate from 'css-tree/generator';
import walk from 'css-tree/walker';
/** Shadow DOM already scopes styles; document root selectors must target its host. */
export function scopeMessageCss(source: string): string {
  let ast;
  try {
    ast = parse(source, { context: 'stylesheet' });
  } catch {
    return source;
  }
  walk(ast, node => {
    if (node.type === 'TypeSelector' && ['html', 'body'].includes(node.name.toLowerCase()))
      Object.assign(node, { type: 'PseudoClassSelector', name: 'host', children: null });
    else if (node.type === 'PseudoClassSelector' && node.name === 'root') node.name = 'host';
  });
  return generate(ast).replace(/:host(?:\s+|\s*>\s*):host/g, ':host');
}
