import { useCallback, useRef } from 'react';
import type { JsonObject } from '../../shared/core/model.js';
import type { VariableOperation } from '../../shared/variables/variables.js';
import type { SessionEditState } from '../session/session-form-state.js';
import { VariableTree } from './variable-tree.js';
import { applyVariableDraft } from './variable-definition-edit.js';

/** Local tree actions complete into the resource draft; only the character Save writes a file. */
export function DraftTree({
  values,
  change,
  schema,
  targetKey,
  disabled = false,
  onEditState,
}: {
  values: JsonObject;
  change: (values: JsonObject) => void;
  schema?: JsonObject;
  targetKey: string;
  disabled?: boolean;
  onEditState?: (state: SessionEditState) => void;
}) {
  const revision = useRef(0),
    baseline = useRef(values),
    latest = useRef({ values, change });
  latest.current = { values, change };
  if (baseline.current !== values) {
    baseline.current = values;
    revision.current++;
  }
  const apply = useCallback(async (operations: VariableOperation[], expected: { type: string; revision?: number }) => {
    if (expected.type !== 'global' || expected.revision !== revision.current) throw Error('草稿已变更，请重新编辑');
    const result = applyVariableDraft(latest.current.values, operations, revision.current);
    if (result.revision.type === 'global') revision.current = result.revision.revision;
    if (result.succeeded.length) {
      baseline.current = result.values;
      latest.current.values = result.values;
      latest.current.change(result.values);
    }
    return result;
  }, []);
  return (
    <VariableTree
      value={values}
      schema={schema}
      targetKey={targetKey}
      revision={{ type: 'global', revision: revision.current }}
      readOnly={disabled}
      persistence="draft"
      onEditState={onEditState}
      onOperations={apply}
    />
  );
}
