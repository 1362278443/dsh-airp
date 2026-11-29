import type { z } from 'zod';
import type { JsonObject } from '../../shared/core/model.js';

type ZodRuleTarget = 'tree' | 'stat_data';

/** Runs inside each isolated bundle; callers own output checks and commit semantics. */
export function executeScopedZodRule(
  schema: z.ZodType,
  values: JsonObject,
  target: ZodRuleTarget,
  options: { jitless: true; reportInput?: true },
  cloneInput?: (value: unknown) => unknown,
): unknown {
  const input = target === 'stat_data' ? values.stat_data : values;
  return schema.parse(cloneInput ? cloneInput(input) : input, options);
}
