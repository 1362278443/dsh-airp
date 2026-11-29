import { toMvuPacket } from '../../../shared/mvu/mvu-packet.js';

// Tavern Helper message variables live on the latest assistant's extra.variables.
function withoutInternal(value) {
  if (Array.isArray(value)) return value.map(withoutInternal);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('$')).map(([key, child]) => [key, withoutInternal(child)]));
}

export function registerMessageVariableMacros(registry, context) {
  registry.registerMacro('get_message_variable', {
    category: 'variables',
    unnamedArgs: [{ name: 'path', type: 'string' }],
    handler: ({ unnamedArgs: [path] }) => {
      const message = context.messages.findLast(message => message.role === 'assistant');
      let value = message?.variables && message.mvu ? toMvuPacket({ values: message.variables, mvu: message.mvu }) : message?.variables ?? message?.legacyExtra?.variables;
      const parts = String(path ?? '').match(/[^.[\]]+/g) ?? [];
      if (!parts.length) return 'null';
      for (let part of parts) {
        part = part.replace(/^['"]|['"]$/g, '');
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return 'null';
        value = value[part];
      }
      value = withoutInternal(value);
      return typeof value === 'string' ? value : JSON.stringify(value ?? null);
    },
  });
}
