import type { Context } from '@deepseek-ai/cordis';
import type { ToolRunContext, ToolOutputDefinition, JsonSchemaNode } from '@deepseek-ai/dsh-tools';
import { ContractError, arrayOf, booleanValue, objectOf, optional, stringValue } from '../../shared/core/model.js';
import { validateVariableOperation } from '../../shared/variables/variables.js';
import type { Attempt } from '../../shared/core/model.js';
import type { GenerationWorkingState } from '../generation/generation-state.js';
import type { VariableService } from './service.js';

export { VARIABLE_TOOL_NAMES } from '../../shared/variables/variables.js';
export interface VariableToolRun {
  attempt: Attempt;
  signal: AbortSignal;
  working: GenerationWorkingState;
  variables: VariableService;
}
const empty = { type: 'object', properties: {}, additionalProperties: false } satisfies JsonSchemaNode;
const entrySchema = {
  type: 'object',
  properties: { path: { type: 'string' }, found: { type: 'boolean' }, value: {}, schema: { type: 'object' } },
  required: ['path', 'found'],
  additionalProperties: false,
} satisfies JsonSchemaNode;
const receiptSchema = {
  type: 'object',
  properties: { index: { type: 'integer' }, path: { type: 'string' }, value: {} },
  required: ['index', 'path'],
  additionalProperties: false,
} satisfies JsonSchemaNode;
const failureSchema = {
  type: 'object',
  properties: {
    index: { type: 'integer' },
    path: { type: 'string' },
    reason: { type: 'string' },
    code: { type: 'string', enum: ['path', 'operation', 'permission', 'rule', 'schema'] },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: { path: { type: 'string' }, message: { type: 'string' } },
        required: ['path', 'message'],
      },
    },
  },
  required: ['index', 'path', 'reason', 'code'],
  additionalProperties: false,
} satisfies JsonSchemaNode;
const output = (schema: ToolOutputDefinition['schema']): ToolOutputDefinition => ({
  schema,
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
});
const getInput = objectOf({ paths: optional(arrayOf(stringValue)), includeSchema: optional(booleanValue) });
const updateInput = objectOf({ operations: arrayOf(validateVariableOperation) });

/** Scoped tools bind the active request from the host; model arguments carry no identity. */
export function registerVariableTools(
  agentContext: Context,
  resolveRun: () => VariableToolRun | undefined,
): () => void {
  const active = async (exec: ToolRunContext): Promise<VariableToolRun> => {
    const run = resolveRun();
    if (!run || exec.agent?.id !== run.attempt.sessionId)
      throw new ContractError('工具没有绑定的 AIRP 生成请求', 'busy');
    await run.working.ready(exec.signal);
    run.signal.throwIfAborted();
    return run;
  };
  const disposers = [
    agentContext.tools.register({
      name: 'get_variables',
      description:
        'Read current story variables. Omit paths to read the full variable tree; set includeSchema=true only when you need field types or constraints.',
      parameters: {
        ...empty,
        properties: {
          paths: {
            type: 'array',
            description:
              'Optional dot/bracket variable paths to query (e.g. ["scene.time", "roles.Alice.hp", "items[0]"]). Omit to read the root object.',
            items: { type: 'string' },
          },
          includeSchema: {
            type: 'boolean',
            default: false,
            description: 'Include JSON Schema metadata for each returned entry. Leave false unless constraints are needed.',
          },
        },
      },
      output: output({
        type: 'object',
        properties: { entries: { type: 'array', items: entrySchema } },
        required: ['entries'],
        additionalProperties: false,
      }),
      execute: async (args, exec) => {
        const query = getInput(args),
          run = await active(exec);
        const read = await run.variables.read(
          { actor: 'model', sessionId: run.attempt.sessionId, requestId: run.attempt.id },
          { target: { type: 'session' }, ...(query.paths === undefined ? {} : { paths: query.paths }) },
        );
        const entries =
          read.kind === 'all'
            ? [{ path: '', found: true as const, value: read.values, ...(read.schema ? { schema: read.schema } : {}) }]
            : read.entries;
        return {
          entries: entries.map(({ schema, ...entry }) => ({
            ...entry,
            ...(query.includeSchema === true && schema ? { schema } : {}),
          })),
        };
      },
    }),
    agentContext.tools.register({
      name: 'update_variables',
      description:
        'Apply ordered story variable operations; each successful item is saved before the next item. Can be called in the same response after a story body tool and alongside finish_turn when no further steps are needed.',
      parameters: {
        ...empty,
        properties: {
          operations: {
            type: 'array',
            description: 'Ordered list of variable mutations to apply sequentially.',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  enum: ['replace', 'add', 'insert', 'remove', 'move'],
                  description:
                    'replace: overwrite an existing path with value; add: add numeric delta value to a number path; insert: add a new entry into an object (using key) or array (using optional index) at path; remove: delete path; move: relocate from -> path (with optional key/index).',
                },
                path: {
                  type: 'string',
                  description:
                    'Target variable path using dot/bracket notation (e.g. "场景.时间", "items[0]", or "" for root on insert/move). Keys containing dots or spaces use ["key"].',
                },
                value: {
                  description: 'JSON value for replace/insert, or finite number delta for add.',
                },
                from: {
                  type: 'string',
                  description: 'Source path (required for move).',
                },
                key: {
                  type: 'string',
                  description: 'New property name when inserting or moving into an object (mutually exclusive with index).',
                },
                index: {
                  type: 'integer',
                  description: '0-based insertion index when inserting or moving into an array; omit to append (mutually exclusive with key).',
                },
              },
              required: ['op', 'path'],
              additionalProperties: false,
            },
          },
        },
        required: ['operations'],
      },
      output: output({
        type: 'object',
        properties: {
          succeeded: { type: 'array', items: receiptSchema },
          failed: { type: 'array', items: failureSchema },
        },
        required: ['succeeded', 'failed'],
        additionalProperties: false,
      }),
      execute: async (args, exec) => {
        const request = updateInput(args),
          run = await active(exec);
        const context = { actor: 'model' as const, sessionId: run.attempt.sessionId, requestId: run.attempt.id },
          target = { type: 'session' as const };
        const read = await run.variables.read(context, { target });
        try {
          const result = await run.variables.update(
            context,
            { target, expectedRevision: read.revision, operations: request.operations },
            AbortSignal.any([exec.signal, run.signal]),
          );
          return {
            succeeded: result.succeeded,
            failed: result.failed.map(({ index, path, reason, code, issues }) => ({
              index,
              path,
              reason,
              code,
              ...(issues ? { issues } : {}),
            })),
          };
        } finally {
          run.working.reload();
        }
      },
    }),
    agentContext.tools.register({
      name: 'finish_turn',
      description:
        'End the current turn immediately after all preceding tool calls in this batch complete. Call finish_turn in the same response right after your story body tool and/or update_variables to avoid an extra round-trip (only defer it if you need to inspect tool results first).',
      parameters: empty,
      output: output(empty),
      execute: async (args, exec) => {
        objectOf({})(args);
        await active(exec);
        exec.concludeTurn();
        return {};
      },
    }),
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
