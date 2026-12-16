import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PresetLabInput, PresetLabResult } from '../../../shared/preset/preset-lab.js';
import type { JsonObject } from '../../../shared/core/model.js';
import { rpc } from '../../core/api.js';
import { ScriptCodeField } from '../../ui/code-field.js';
import { SelectMenu } from '../../ui/SelectMenu.js';
import { NoticeBar } from '../../ui/NoticeBar.js';
import { formatUserError } from '../../ui/error-copy.js';
const INPUT_MODE_OPTIONS = [
  { value: 'full', label: '完整文本' },
  { value: 'sized', label: '自动分块' },
  { value: 'manual', label: '手动分块 JSON' },
] as const;
export interface PresetScriptEditorProps {
  kind: PresetLabInput['kind'];
  title: string;
  source: string;
  enabled: boolean;
  onApply: (source: string, enabled: boolean, result: PresetLabResult) => void;
  close: () => void;
}
const samples = {
  request:
    '{\n  "request": {\n    "messages": [{"role": "user", "content": "你好"}],\n    "tools": [],\n    "model": "",\n    "stream": true\n  }\n}',
  output: '第一段正文\n第二段正文',
  formatter:
    '{\n  "calls": [{\n    "id": "reply_1",\n    "name": "reply",\n    "arguments": {"text": "故事正文"}\n  }]\n}',
  tool: '',
};
export function PresetScriptEditor({
  kind,
  title,
  source: initialSource,
  enabled: initialEnabled,
  onApply,
  close,
}: PresetScriptEditorProps) {
  const [source, setSource] = useState(initialSource),
    [sample, setSample] = useState(samples[kind]),
    [inputMode, setInputMode] = useState<'full' | 'sized' | 'manual'>('full'),
    [chunkSize, setChunkSize] = useState(32),
    [validation, setValidation] = useState<{ source: string; result: PresetLabResult }>(),
    [preview, setPreview] = useState<PresetLabResult>(),
    [busy, setBusy] = useState(false),
    [closing, setClosing] = useState(false);
  const abort = useRef<AbortController | undefined>(undefined),
    sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
      abort.current?.abort();
    },
    [],
  );
  const enabled = initialEnabled;
  const dirty = source !== initialSource;
  const editSource = (next: string) => {
    sequence.current++;
    abort.current?.abort();
    setBusy(false);
    setSource(next);
    setValidation(undefined);
    setPreview(undefined);
  };
  const previewInput = (): JsonObject => {
    if (kind === 'tool') return {};
    if (kind !== 'output') {
      const parsed = JSON.parse(sample);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('样例必须是 JSON 对象');
      return parsed;
    }
    if (inputMode === 'manual') {
      const chunks = JSON.parse(sample);
      if (!Array.isArray(chunks) || chunks.some(s => typeof s !== 'string'))
        throw Error('手动分块必须是字符串 JSON 数组');
      return { chunks };
    }
    const chunks: string[] = [];
    if (inputMode === 'full') chunks.push(sample);
    else
      for (let i = 0; i < sample.length; i += Math.max(1, chunkSize))
        chunks.push(sample.slice(i, i + Math.max(1, chunkSize)));
    return { chunks };
  };
  const run = async (isPreview: boolean): Promise<PresetLabResult | undefined> => {
    abort.current?.abort();
    const token = ++sequence.current,
      controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    try {
      const result = await rpc(
        'presetLab',
        { kind, source, preview: isPreview, input: isPreview ? previewInput() : {} },
        controller.signal,
      );
      if (token !== sequence.current) return;
      if (isPreview) setPreview(result);
      else setValidation({ source, result });
      return result;
    } catch (error) {
      if (token !== sequence.current) return;
      const result = { valid: false, error: error instanceof Error ? error.message : String(error) };
      if (isPreview) setPreview(result);
      else setValidation({ source, result });
      return result;
    } finally {
      if (token === sequence.current) setBusy(false);
    }
  };
  const apply = async () => {
    const result = enabled
      ? validation?.source === source && validation.result.valid
        ? validation.result
        : await run(false)
      : { valid: false };
    if (!result || (enabled && !result.valid)) return;
    onApply(source, enabled, result);
    close();
  };
  const requestClose = () => {
    if (dirty) setClosing(true);
    else close();
  };
  const result = kind === 'tool' ? validation?.result : preview;
  const executionHint = {
    request: '在发送请求前处理消息与工具。',
    output: '逐块处理模型输出，可保留跨块状态。',
    formatter: '将工具调用参数格式化为正文。',
    tool: '定义模型可调用的工具名称与参数。',
  }[kind];
  const validationCurrent = validation?.source === source ? validation.result : undefined;
  return (
    <Modal
      open
      title={title}
      closeLabel="关闭"
      className="airp-modal airp-modal-xl airp-preset-script-modal"
      contentClassName="airp-modal-content"
      onClose={requestClose}
      footer={
        <div className="airp-script-footer">
          {closing ? (
            <>
              <span className="airp-script-exit-note">有未应用的修改</span>
              <Button onClick={() => setClosing(false)}>返回编辑</Button>
              <Button onClick={close}>放弃并关闭</Button>
              <Button variant="primary" disabled={busy} onClick={() => void apply()}>
                应用并关闭
              </Button>
            </>
          ) : (
            <>
              <span className="airp-script-footer-note">应用到草稿后，再保存预设</span>
              <Button onClick={requestClose}>取消</Button>
              <Button variant="primary" disabled={busy} onClick={() => void apply()}>
                {busy ? '处理中…' : '应用修改'}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className="airp-script-workspace">
        <p className="airp-script-context">{executionHint}</p>
        <div className="airp-script-layout">
          <section className="airp-script-source" aria-label="脚本代码">
            <div className="airp-script-toolbar">
              <div className="airp-script-panel-title">
                <h3>脚本代码</h3>
                <span className="airp-script-language">JavaScript</span>
              </div>
              <Button size="sm" variant="outline" disabled={busy || !source.trim()} onClick={() => void run(false)}>
                {kind === 'tool' ? '校验工具定义' : '校验语法'}
              </Button>
            </div>
            <ScriptCodeField source={source} change={editSource} label={`${title}代码`} />
            <div className="airp-script-code-caption">
              <span>{source.split('\n').length} 行</span>
              <span role="status" data-valid={validationCurrent?.valid}>
                {validationCurrent
                  ? validationCurrent.valid
                    ? '校验通过'
                    : '校验未通过'
                  : source === initialSource
                    ? '尚未校验'
                    : '修改后需重新校验'}
              </span>
            </div>
            {kind !== 'tool' && validationCurrent?.error && (() => {
              const formatted = formatUserError(validationCurrent.error);
              return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
            })()}
          </section>
          <section className="airp-script-lab" aria-label={kind === 'tool' ? '工具定义预览' : '样例预览'}>
            <div className="airp-script-lab-heading">
              <h3>{kind === 'tool' ? '工具定义预览' : '样例预览'}</h3>
              {kind !== 'tool' && (
                <div className="airp-script-lab-actions">
                  <Button size="sm" variant="outline" disabled={busy || !source.trim()} onClick={() => void run(true)}>
                    {busy ? '运行中…' : '运行样例'}
                  </Button>
                  {busy && (
                    <Button
                      size="sm"
                      onClick={() => {
                        sequence.current++;
                        abort.current?.abort();
                        setBusy(false);
                      }}
                    >
                      停止
                    </Button>
                  )}
                </div>
              )}
            </div>
            <p className="airp-script-lab-description">
              {kind === 'tool' ? '校验后查看名称和参数，不执行工具 action。' : '使用样例数据测试，不修改真实聊天。'}
            </p>
            {kind !== 'tool' && (
              <>
                {kind === 'output' && (
                  <div className="airp-script-preview-options">
                    <SelectMenu
                      ariaLabel="输出预览输入模式"
                      size="sm"
                      value={inputMode}
                      options={INPUT_MODE_OPTIONS}
                      onChange={next => {
                        const mode = next as typeof inputMode;
                        setInputMode(mode);
                        if (mode === 'manual') setSample(JSON.stringify([sample], null, 2));
                        else if (inputMode === 'manual') setSample(samples.output);
                        setPreview(undefined);
                      }}
                    />
                    {inputMode === 'sized' && (
                      <label>
                        每块字符数
                        <input
                          type="number"
                          min={1}
                          max={65536}
                          value={chunkSize}
                          onChange={e => setChunkSize(Math.max(1, Number(e.target.value) || 1))}
                        />
                      </label>
                    )}
                  </div>
                )}
                <label className="airp-script-sample-label">
                  {kind === 'request'
                    ? '请求 JSON'
                    : kind === 'formatter'
                      ? '工具调用 JSON'
                      : inputMode === 'manual'
                        ? 'chunks JSON'
                        : '输入文本'}
                  <textarea
                    aria-label="脚本预览输入"
                    rows={7}
                    spellCheck={false}
                    value={sample}
                    onChange={e => {
                      setSample(e.target.value);
                      setPreview(undefined);
                    }}
                  />
                </label>
              </>
            )}
            <div className="airp-script-result" data-valid={result?.valid}>
              <div className="airp-script-result-heading">
                <span>{kind === 'tool' ? '工具定义' : '预览结果'}</span>
                <span role="status">
                  {result
                    ? result.valid
                      ? kind === 'tool'
                        ? '校验通过'
                        : '运行成功'
                      : kind === 'tool'
                        ? '校验未通过'
                        : '运行失败'
                    : kind === 'tool'
                      ? '等待校验'
                      : '等待运行'}
                </span>
              </div>
              {result ? (
                <div className="airp-script-result-body">
                  {result.error && (() => {
                    const formatted = formatUserError(result.error);
                    return <NoticeBar tone="error" message={formatted.message} detail={formatted.detail} />;
                  })()}
                  {result.value !== undefined && (
                    <pre aria-label="脚本预览结果">
                      {typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="airp-script-lab-empty">
                  {kind === 'tool'
                    ? '点击「校验工具定义」查看名称、说明和参数。'
                    : '填写上方输入，点击「运行样例」查看处理结果。'}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
}
