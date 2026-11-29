export interface UserError {
  message: string;
  detail?: string;
}

const TECHNICAL_PATTERN =
  /\b(?:Error|SyntaxError|TypeError|RangeError|ReferenceError|AbortError|NetworkError|Failed to fetch|Load failed|unsupported|Unexpected token|Invalid regular expression|JSON)\b/i;

const RULES: readonly [RegExp, string][] = [
  [/Failed to fetch|NetworkError|Load failed|fetch failed|连接已中断|AbortError/i, '连接暂时中断，请稍后重试。'],
  [/Invalid regular expression|Nothing to repeat|Unterminated group|Invalid escape/i, '正则表达式格式有误，请检查括号与转义符。'],
  [/Unexpected token|JSON|Expected property name|Unterminated string/i, '数据格式不是有效的 JSON，请检查标点与引号。'],
  [/unsupported schema keyword/i, '包含暂不支持的规则写法，请检查对应配置。'],
  [/conflict|revision|stale|版本已更新|已被修改/i, '内容已被其他操作更新，请刷新后再试。'],
  [/timeout|timed out|超时/i, '处理超时，请稍后重试。'],
];

/** Translate raw runtime/parser errors into concise Chinese while keeping raw text as optional detail. */
export function formatUserError(reason: unknown, fallback = '操作未能完成，请重试。'): UserError {
  const raw = (reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : String(reason ?? '')).trim();
  if (!raw) return { message: fallback };
  for (const [pattern, message] of RULES) {
    if (pattern.test(raw)) return { message, detail: raw };
  }
  const hasCjk = /[\u4e00-\u9fff]/.test(raw);
  if (hasCjk && !TECHNICAL_PATTERN.test(raw) && raw.length <= 120) {
    return { message: raw };
  }
  return { message: fallback, detail: raw };
}
