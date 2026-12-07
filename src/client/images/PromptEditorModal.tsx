import { useId, useState } from 'react';
import {
  Button,
  IconPlusOutlineRegular,
  IconSparkleRegular,
  IconTrashOutlineRegular,
  Input,
  Modal,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { IllustrationSlot, ImageBackendKind } from '../../shared/images/index.js';
import type { ImageController, ImageSlotTarget } from './image-controller.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { NoticeBar } from '../ui/NoticeBar.js';

export interface PromptEditorModalProps {
  controller: ImageController;
  target: ImageSlotTarget;
  slot: IllustrationSlot;
  backend: ImageBackendKind;
  onClose: () => void;
  onApplied?: (slot: IllustrationSlot) => void;
}

export function PromptEditorModal({
  controller,
  target,
  slot,
  backend,
  onClose,
  onApplied,
}: PromptEditorModalProps) {
  const promptId = useId();
  const negativeId = useId();
  const rewriteId = useId();
  const [prompt, setPrompt] = useState(slot.prompt);
  const [negative, setNegative] = useState(slot.negative ?? '');
  const [characters, setCharacters] = useState(slot.characters ?? []);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { confirm, dialog } = useConfirmDialog();

  const apply = async (redraw: boolean, rewrite = false) => {
    setBusy(true);
    setError('');
    try {
      const saved = await controller.callRpc('image.updateSlotPrompt', {
        ...target,
        prompt,
        ...(backend === 'nai'
          ? { characters: characters.filter(character => character.name.trim() && character.prompt.trim()) }
          : { negative }),
      });
      onApplied?.(saved.slot);
      if (rewrite) {
        const rewritten = await controller.callRpc('image.rewriteSlotPrompt', {
          ...target,
          instruction: instruction.trim() || undefined,
        });
        setPrompt(rewritten.slot.prompt);
        setNegative(rewritten.slot.negative ?? '');
        setCharacters(rewritten.slot.characters ?? []);
        onApplied?.(rewritten.slot);
      } else {
        if (redraw) await controller.generateSlot(target);
        onClose();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const applyAndRedraw = () => {
    if (slot.status === 'uncertain') {
      confirm({
        title: '确认重新生成',
        message: '上一次请求连接中断，未能确认是否已经出图。继续生成可能会产生新的请求费用。',
        confirmLabel: '继续生成',
        onConfirm: () => {
          void apply(true);
        },
      });
    } else {
      void apply(true);
    }
  };

  return (
    <Modal
      open
      title="编辑提示词"
      description="可直接修改提示词，也可输入要求让 AI 帮你改写。"
      closeLabel="关闭"
      onClose={() => {
        if (!busy) onClose();
      }}
      className="airp-modal airp-modal-lg"
      contentClassName="airp-modal-content"
      footer={
        <div className="airp-editor-footer" data-airp-swipe-ignore="true">
          <span className="airp-editor-footer-status" role="status">
            {busy && (
              <>
                <StateDot state="ongoing" size={14} />
                <span>正在处理…</span>
              </>
            )}
          </span>
          <div className="airp-editor-footer-actions">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button variant="outline" disabled={busy || !prompt.trim()} onClick={() => void apply(false)}>
              仅保存提示词
            </Button>
            <Button variant="primary" disabled={busy || !prompt.trim()} onClick={applyAndRedraw}>
              保存并重画
            </Button>
          </div>
        </div>
      }
    >
      <div className="airp-studio-stack" data-airp-swipe-ignore="true">
        {error && <NoticeBar tone="error" message={error} onDismiss={() => setError('')} />}

        <div className="airp-studio-field">
          <label htmlFor={promptId} className="airp-studio-label">
            正面提示词（Positive Prompt）
          </label>
          <textarea
            id={promptId}
            rows={5}
            value={prompt}
            placeholder="描述场景、构图、人物动作与光影氛围…"
            onChange={event => setPrompt(event.target.value)}
            disabled={busy}
          />
        </div>

        {backend !== 'nai' && (
          <div className="airp-studio-field">
            <label htmlFor={negativeId} className="airp-studio-label">
              负面提示词（Negative Prompt，可选）
            </label>
            <textarea
              id={negativeId}
              rows={2}
              value={negative}
              placeholder="例如：模糊、多余手指、文字水印…"
              onChange={event => setNegative(event.target.value)}
              disabled={busy}
            />
          </div>
        )}

        {backend === 'nai' && (
          <div className="airp-studio-section-box">
            <div className="airp-studio-section-head">
              <div>
                <span className="airp-studio-label">出场角色外观（可选）</span>
                <span className="airp-field-hint">多人同框时分别为每个角色填写外观与动作，减少特征串色。</span>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                icon={<IconPlusOutlineRegular size={14} />}
                onClick={() => setCharacters([...characters, { name: '', prompt: '' }])}
              >
                添加角色
              </Button>
            </div>
            {characters.map((character, index) => (
              <div className="airp-studio-subcard" key={index}>
                <div className="airp-studio-subcard-head">
                  <Input
                    className="airp-studio-input"
                    aria-label={`角色 ${index + 1} 姓名`}
                    placeholder="角色姓名"
                    value={character.name}
                    disabled={busy}
                    onChange={event =>
                      setCharacters(
                        characters.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)),
                      )
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="移除角色"
                    title="移除角色"
                    disabled={busy}
                    icon={<IconTrashOutlineRegular size={14} />}
                    onClick={() => setCharacters(characters.filter((_, i) => i !== index))}
                  />
                </div>
                <textarea
                  aria-label="角色画面描述"
                  rows={2}
                  placeholder="该角色的外貌、服装与动作描述…"
                  value={character.prompt}
                  disabled={busy}
                  onChange={event =>
                    setCharacters(
                      characters.map((item, i) => (i === index ? { ...item, prompt: event.target.value } : item)),
                    )
                  }
                />
              </div>
            ))}
          </div>
        )}

        <div className="airp-studio-field">
          <label htmlFor={rewriteId} className="airp-studio-label">
            让 AI 按要求改写（可选）
          </label>
          <div className="airp-studio-inline-row">
            <Input
              id={rewriteId}
              className="airp-studio-input"
              value={instruction}
              placeholder="输入想调整的细节，例如：改成近景特写、换成暖色灯光…"
              onChange={event => setInstruction(event.target.value)}
              disabled={busy}
            />
            <Button
              variant="outline"
              disabled={busy || !prompt.trim()}
              icon={<IconSparkleRegular size={14} />}
              onClick={() => void apply(false, true)}
            >
              AI 改写
            </Button>
          </div>
        </div>

        {dialog}
      </div>
    </Modal>
  );
}
