import { useEffect, useRef, useState } from 'react';
import { Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetSummary } from '../../shared/core/model.js';
import type { RpcOperations } from '../../shared/core/protocol.js';
import { MessagePreview } from '../chat/MessageContent.js';
import { rpc } from '../core/api.js';
import type { Controller } from '../core/controller.js';
import { formatUserError } from '../ui/error-copy.js';
import { NoticeBar } from '../ui/NoticeBar.js';

export function OpeningPicker({ character, controller, close }: {
  character: AssetSummary;
  controller: Controller;
  close: () => void;
}) {
  const [preview, setPreview] = useState<RpcOperations['previewOpenings']['result'] | null>(null);
  const [index, setIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdSessionId, setCreatedSessionId] = useState<string | null>(null);
  const submitting = useRef(false);
  const openings = preview?.openings ?? [];
  const selected = openings[index];
  useEffect(() => {
    const pending = new AbortController();
    void rpc('previewOpenings', { characterId: character.id }, pending.signal).then(result => {
      if (!pending.signal.aborted) setPreview(result);
    }, reason => {
      if (!pending.signal.aborted) setError(formatUserError(reason, '未能加载开场，请重试。').message);
    });
    return () => pending.abort();
  }, [character.id, refresh]);

  function reload() {
    setError('');
    setPreview(null);
    setIndex(0);
    setRefresh(value => value + 1);
  }
  async function start() {
    if (!preview || submitting.current) return;
    submitting.current = true;
    setCreating(true);
    setError('');
    try {
      const id = createdSessionId ?? await controller.create({
        characterId: character.id,
        opening: { index: selected?.index ?? null, characterContentHash: preview.characterContentHash },
      });
      setCreatedSessionId(id);
      await controller.open(id);
      close();
    } catch (reason) {
      setError(formatUserError(reason, '未能打开聊天，请重试。').message);
    } finally {
      submitting.current = false;
      setCreating(false);
    }
  }

  return (
    <Modal
      open
      title={`${character.name} · 游戏准备`}
      closeLabel="关闭"
      onClose={() => { if (!submitting.current) close(); }}
      className="airp-modal airp-modal-md"
      contentClassName="airp-modal-content"
      footer={(
        <>
          <Button variant="ghost" disabled={creating} onClick={close}>返回角色库</Button>
          {error && !createdSessionId && <Button variant="outline" onClick={reload}>重新加载开场</Button>}
          <Button variant="primary" disabled={!preview || creating} onClick={() => void start()}>
            {creating ? '正在打开…' : createdSessionId ? '打开聊天' : '开始聊天'}
          </Button>
        </>
      )}
    >
      {error && <NoticeBar tone="error" message={error} />}
      {!preview && !error && (
        <p className="airp-editor-footer-status" role="status"><StateDot state="ongoing" size={14} /> 正在准备开场…</p>
      )}
      {openings.length > 1 && (
        <nav className="airp-opening-picker-navigation" aria-label="选择开场">
          <Button variant="outline" aria-label="上一条开场白" disabled={creating || !!createdSessionId}
            onClick={() => setIndex(value => (value + openings.length - 1) % openings.length)}>
            <IconChevronLeftOutlineRegular size={16} />
          </Button>
          <span aria-live="polite">开场白 {index + 1} / {openings.length}</span>
          <Button variant="outline" aria-label="下一条开场白" disabled={creating || !!createdSessionId}
            onClick={() => setIndex(value => (value + 1) % openings.length)}>
            <IconChevronRightOutlineRegular size={16} />
          </Button>
        </nav>
      )}
      {preview && (
        <section className="airp-opening-picker-preview" aria-label="开场白预览" key={index}>
          {selected?.text.trim() ? (
            <MessagePreview
              text={selected.text}
              textColors={controller.snapshot().bootstrap?.settings.data.textColors}
              labels={{ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }}
            />
          ) : (
            <p>从空白开场开始。</p>
          )}
        </section>
      )}
    </Modal>
  );
}
