import { useCallback, useState } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
}

export function ConfirmModal({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  if (!request) return null;
  return (
    <Modal
      open
      title={request.title}
      tone={request.danger ? 'warning' : undefined}
      closeLabel="关闭"
      className="airp-modal airp-modal-sm"
      contentClassName="airp-modal-content"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {request.cancelLabel ?? '取消'}
          </Button>
          <Button
            variant="primary"
            className={request.danger ? 'airp-danger-action' : undefined}
            onClick={() => {
              const action = request.onConfirm;
              onClose();
              action();
            }}
          >
            {request.confirmLabel ?? '确认'}
          </Button>
        </>
      }
    >
      <p className="airp-confirm-note">{request.message}</p>
    </Modal>
  );
}

export function useConfirmDialog() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const close = useCallback(() => setRequest(null), []);
  const confirm = useCallback((next: ConfirmRequest) => setRequest(next), []);
  const dialog = <ConfirmModal request={request} onClose={close} />;
  return { confirm, dialog };
}
