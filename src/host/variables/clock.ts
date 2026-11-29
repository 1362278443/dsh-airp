import { Script } from 'node:vm';
import type { EvaluationStamp } from '../../shared/core/model.js';
/** Shared deterministic realm clock and random source for rule and template execution. */
export function variableStampSource(stamp: EvaluationStamp): string {
  return `(() => {
      const stamp = JSON.parse(${JSON.stringify(JSON.stringify(stamp))}), NativeDate = Date;
      globalThis.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : [stamp.nowMs])); } static now() { return stamp.nowMs; } };
      let seed = 2166136261;
      for (const char of stamp.randomSeed) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619) >>> 0;
      Math.random = () => { seed = (seed + 0x6D2B79F5) >>> 0; let value = Math.imul(seed ^ (seed >>> 15), seed | 1); value ^= value + Math.imul(value ^ (value >>> 7), value | 61); return ((value ^ (value >>> 14)) >>> 0) / 4294967296; };
    })()`;
}
export function variableStampScript(stamp: EvaluationStamp): Script {
  return new Script(variableStampSource(stamp));
}
