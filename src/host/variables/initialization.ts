import { readMvuCardConfiguration, mvuNativeSchema, mvuVariableSchema } from '../../shared/mvu/mvu-card.js';
import { createMvuState } from './mvu-initialization.js';
import { randomUUID } from 'node:crypto';
import { ContractError, jsonObject, validateEvaluationStamp } from '../../shared/core/model.js';
import type {
  Asset,
  EvaluationStamp,
  FrozenVariableConfig,
  JsonObject,
  VariableDefinition,
  VariableRuntimeState,
} from '../../shared/core/model.js';
import {
  initializationState,
  mergeInitializationValues,
  validateFrozenVariableConfig,
  validateInitialization,
} from '../../shared/core/message.js';
import { validateVariableDefinition } from '../../shared/variables/variables.js';
import type { VariableDiagnostic, VariableWorkerResult } from '../../shared/variables/variables.js';
import type { MvuEvaluationResult } from '../../shared/mvu/mvu.js';
import { CompatRunner } from '../runtime/compat-runner.js';
import { readInitialVariableSources } from '../storage/worldbook-sources.js';
import type { InitialVariablesResult } from '../../shared/core/compat.js';
export type { FrozenVariableConfig } from '../../shared/core/model.js';

export class VariableInitializationError extends ContractError {
  constructor(readonly diagnostic: VariableDiagnostic) {
    super(`初始变量 ${diagnostic.stage}${diagnostic.line ? `:${diagnostic.line}` : ''}：${diagnostic.reason}`);
  }
}
const object = (value: unknown): JsonObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? jsonObject(value) : {};
function openingTexts(data: JsonObject): string[] {
  const fields = object(data.data ?? data);
  const texts = [
    fields.first_mes ?? '',
    ...(Array.isArray(fields.alternate_greetings) ? fields.alternate_greetings : []),
  ];
  if (!texts.every(text => typeof text === 'string')) throw new ContractError('开场正文必须是字符串');
  return texts as string[];
}
export function characterOpenings(character: Asset): string[] {
  return openingTexts(character.data);
}
/** Establish resource IDs once on import/save; supplied associations are never guessed or repaired. */
export function normalizeCharacterOpenings(data: JsonObject): JsonObject {
  const fields = object(data.data ?? data),
    extensions = object(fields.extensions);
  const airp = extensions.dsh_airp === undefined ? {} : jsonObject(extensions.dsh_airp),
    texts = openingTexts(data);
  const openings = Object.hasOwn(airp, 'openings') ? airp.openings : texts.map(() => ({ id: randomUUID() }));
  if (!Array.isArray(openings) || openings.length !== texts.length)
    throw new ContractError('开场正文与变量关联数量不一致');
  const checked = validateInitialization({
    sharedSource: 'empty',
    sharedState: { values: {} },
    openings,
    openingId: null,
    stamp: { nowMs: 0, randomSeed: '' },
  }).openings;
  const card: JsonObject = {
    ...fields,
    extensions: {
      ...extensions,
      dsh_airp: {
        ...airp,
        openings: checked.map(({ id, initialOverrides }) => ({
          id,
          ...(initialOverrides === undefined ? {} : { initialOverrides }),
        })),
      },
    },
  };
  return Object.hasOwn(data, 'data') ? { ...data, data: card } : card;
}
export function characterVariableDefinition(character: Asset): VariableDefinition {
  const fields = object(character.data.data ?? character.data),
    extensions = object(fields.extensions),
    airp = object(extensions.dsh_airp);
  const native = Object.hasOwn(airp, 'state')
    ? validateVariableDefinition(airp.state)
    : {
        formatVersion: 1 as const,
        schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      };
  const mvu = readMvuCardConfiguration(character.data);
  return mvu
    ? {
        ...native,
        schema: Object.hasOwn(airp, 'state') ? mvuNativeSchema(native.schema) : structuredClone(mvuVariableSchema),
        mvu,
      }
    : native;
}
export function freezeVariableConfiguration(
  character: Asset,
  selectedWorldbooks: Asset[],
  stamp: EvaluationStamp,
  resolvedSource?: InitialVariablesResult,
): FrozenVariableConfig {
  const fields = object(character.data.data ?? character.data),
    extensions = object(fields.extensions),
    airp = object(extensions.dsh_airp),
    variableDefinition = characterVariableDefinition(character);
  const fallback =
    variableDefinition.mvu && resolvedSource
      ? resolvedSource
      : Object.hasOwn(variableDefinition, 'initialValues')
        ? undefined
        : (resolvedSource ?? readInitialVariableSources(selectedWorldbooks));
  const texts = characterOpenings(character),
    supplied = Object.hasOwn(airp, 'openings') ? airp.openings : texts.map(() => ({ id: randomUUID() }));
  if (!Array.isArray(supplied) || supplied.length !== texts.length)
    throw new ContractError('开场正文与变量关联数量不一致');
  const openings = structuredClone(supplied);
  if (variableDefinition.mvu && resolvedSource?.openings) {
    if (resolvedSource.openings.length !== texts.length) throw new ContractError('MVU 开场初值与正文数量不一致');
    for (const [index, item] of openings.entries())
      Object.defineProperty(item, 'mvuState', {
        value: resolvedSource.openings[index],
        enumerable: true,
        writable: true,
        configurable: true,
      });
  }
  const first = texts.findIndex(text => !!text.trim());
  const source: VariableRuntimeState =
    fallback && 'state' in fallback
      ? fallback.state
      : { values: fallback?.values ?? variableDefinition.initialValues ?? {} };
  const sharedState =
    source.mvu || !variableDefinition.mvu
      ? source
      : createMvuState(jsonObject(source.values.stat_data ?? {}, 'stat_data'));
  if (sharedState !== source) sharedState.values = mergeInitializationValues(sharedState.values, source.values);
  const initialization = validateInitialization({
    sharedSource: fallback ? (fallback.found ? 'worldbook' : 'empty') : 'character',
    sharedState,
    openings,
    openingId: first < 0 ? null : object(openings[first]).id,
    stamp: validateEvaluationStamp(stamp),
  });
  return validateFrozenVariableConfig({ variableDefinition, initialization });
}

/** Authored initialization always uses the existing worker and isolated VM, including rebuilds. */
export async function initializeOpening(
  config: FrozenVariableConfig,
  openingId: string | null,
  runner?: CompatRunner,
  signal?: AbortSignal,
): Promise<VariableRuntimeState> {
  const worker = runner ?? new CompatRunner();
  try {
    const definition = config.variableDefinition,
      state = initializationState(config, openingId);
    const result = definition.mvu
      ? await worker.run<MvuEvaluationResult>(
          'mvu',
          {
            action: 'initialize',
            compatibility: definition.mvu,
            state,
            swipeId:
              openingId === null ? 0 : config.initialization.openings.findIndex(opening => opening.id === openingId),
            nativeSchema: definition.schema,
            ...(definition.rulesSource ? { nativeRulesSource: definition.rulesSource } : {}),
          },
          config.initialization.stamp,
          signal,
        )
      : await worker.run<VariableWorkerResult>(
          'variables',
          { action: 'initialize', definition, state },
          config.initialization.stamp,
          signal,
        );
    if (!result.ok) throw new VariableInitializationError(result.error);
    return result.state;
  } finally {
    if (!runner) await worker.close();
  }
}
