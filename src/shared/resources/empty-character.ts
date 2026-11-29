import type { Asset } from '../core/model.js';

/** Display-only context for a retained chat whose character was deleted. Never stored. */
export function emptyCharacter(): Asset {
  return {
    id: '00000000-0000-4000-8000-000000000000',
    kind: 'character',
    name: '未选择角色',
    revision: 1,
    image: null,
    contentHash: '',
    data: { data: { name: '', description: '', extensions: {} } },
    bindings: {
      primaryWorldbookId: null,
      auxiliaryWorldbookIds: [],
      personaWorldbookId: null,
      selectedOrder: null,
      unresolved: [],
    },
  };
}
