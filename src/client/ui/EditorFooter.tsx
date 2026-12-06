import { useCallback, type ReactNode } from 'react';
import { Button, IconCheckOutlineRegular, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives';
import { useConfirmDialog } from './ConfirmModal.js';

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved';

const STATUS_META: Record<SaveStatus, { dot: StateDotState; label: string }> = {
  idle: { dot: 'idle', label: '已保存' },
  saved: { dot: 'done', label: '已保存' },
  dirty: { dot: 'warning', label: '未保存' },
  saving: { dot: 'ongoing', label: '保存中…' },
};

export interface EditorFooterProps {
  status: SaveStatus;
  canSave?: boolean;
  onSave: () => void;
  onCancel?: () => void;
  cancelLabel?: string;
  saveLabel?: string;
  extra?: ReactNode;
  compact?: boolean;
}

/** Unified editor footer with three-state status dot and consistent action hierarchy. */
export function EditorFooter({
  status,
  canSave,
  onSave,
  onCancel,
  cancelLabel = '取消',
  saveLabel = '保存',
  extra,
  compact = false,
}: EditorFooterProps) {
  const meta = STATUS_META[status];
  const saving = status === 'saving';
  const enabled = canSave ?? status === 'dirty';
  if (compact && status === 'idle') return null;

  return (
    <div className="airp-editor-footer" data-status={status} data-compact={compact || undefined}>
      <span className="airp-editor-footer-status" role="status">
        {compact && status === 'saved' ? <IconCheckOutlineRegular size={14} /> : <StateDot state={meta.dot} size={status === 'saving' ? 14 : 8} />}
        <span>{meta.label}</span>
      </span>
      {(!compact || status !== 'saved') && <div className="airp-editor-footer-actions">
        {extra}
        {onCancel && (
          <Button size={compact ? 'sm' : undefined} variant="ghost" disabled={saving} onClick={onCancel}>
            {cancelLabel}
          </Button>
        )}
        <Button size={compact ? 'sm' : undefined} variant="primary" disabled={saving || !enabled} onClick={onSave}>
          {saving ? '保存中…' : saveLabel}
        </Button>
      </div>}
    </div>
  );
}

/** Shared dirty-leave guard backed by ConfirmModal. */
export function useDirtyGuard(dirty: boolean, busy: boolean) {
  const { confirm, dialog } = useConfirmDialog();
  const guard = useCallback(
    (proceed: () => void, options?: { title?: string; message?: string; confirmLabel?: string }) => {
      if (busy) return;
      if (!dirty) {
        proceed();
        return;
      }
      confirm({
        title: options?.title ?? '放弃未保存的修改',
        message: options?.message ?? '关闭后将丢失当前未保存的修改，确认放弃？',
        confirmLabel: options?.confirmLabel ?? '放弃修改',
        danger: true,
        onConfirm: proceed,
      });
    },
    [dirty, busy, confirm],
  );
  return { guard, dialog };
}
