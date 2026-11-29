import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  Button,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  IconWarningOutlineRegular,
  Modal,
  Toast,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { Controller } from '../core/controller.js';
import { Collapsible } from './Collapsible.js';
import { formatUserError } from './error-copy.js';

export function NoticeDetails({ details, initialOpen = false }: { details: readonly string[]; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  if (!details.length) return null;
  return (
    <>
      <DisclosureRow
        icon={<IconChevronDownOutlineRegular size={16} />}
        title="提示详情"
        open={open}
        expandable
        expandOnRowClick
        onToggle={() => setOpen(!open)}
      />
      <Collapsible open={open}>
        <ul className="airp-notice-details">
          {details.map((detail, index) => (
            <li key={index}>{detail}</li>
          ))}
        </ul>
      </Collapsible>
    </>
  );
}
export function ConversationNoticeHost({
  controller,
  sessionId,
}: {
  controller: Controller;
  sessionId: string | null;
}) {
  const state = useSyncExternalStore(controller.notices.subscribe, controller.notices.snapshot);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => setDetailsOpen(false), [sessionId]);
  const notice = state.notice;
  return (
    <>
      {notice && (
        <Toast
          key={notice.id}
          text={notice.text}
          icon={<IconWarningOutlineRegular size={18} />}
          holdMs={6000}
          anchor={window.innerWidth < 900 ? null : document.querySelector<HTMLElement>('[data-composer-card]')}
          onDone={() => controller.dismissNotice(notice.id)}
          actions={[
            ...(state.details.length
              ? [
                  {
                    label: '查看原因',
                    onClick: () => {
                      controller.dismissNotice(notice.id);
                      setDetailsOpen(true);
                    },
                  },
                ]
              : []),
            ...(notice.reload && sessionId
              ? [
                  {
                    label: '重新加载',
                    prefix: '或',
                    onClick: () => {
                      controller.dismissNotice(notice.id);
                      void controller.select(sessionId);
                    },
                  },
                ]
              : []),
          ]}
        />
      )}
      <Modal
        open={detailsOpen}
        title="提示详情"
        closeLabel="关闭"
        onClose={() => setDetailsOpen(false)}
        className="airp-modal airp-modal-sm"
        contentClassName="airp-modal-content"
      >
        <NoticeDetails details={state.details} initialOpen />
      </Modal>
    </>
  );
}
export function FailureNotice({
  error,
  text,
  clear,
  reload,
}: {
  error: string;
  text: string;
  clear: () => void;
  reload?: () => void;
}) {
  const [detail, setDetail] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  const [history, setHistory] = useState<readonly string[]>([]);
  useEffect(() => {
    if (error) setHistory(previous => (previous.includes(error) ? previous : [...previous, error]));
  }, [error]);
  const latestClear = useRef(clear);
  latestClear.current = clear;
  const latestError = useRef(error);
  latestError.current = error;
  useEffect(() => () => latestClear.current(), []);
  return (
    <>
      {error && (
        <Toast
          key={error}
          text={text}
          icon={<IconWarningOutlineRegular size={18} />}
          holdMs={6000}
          anchor={window.innerWidth < 900 ? null : document.querySelector<HTMLElement>('[data-composer-card]')}
          onDone={() => {
            if (latestError.current === error) clear();
          }}
          actions={[
            {
              label: '查看原因',
              onClick: () => {
                setDetail(error);
                setDetailOpen(true);
                clear();
              },
            },
            ...(reload
              ? [
                  {
                    label: '重新加载',
                    prefix: '或',
                    onClick: () => {
                      clear();
                      reload();
                    },
                  },
                ]
              : []),
          ]}
        />
      )}
      <Modal
        open={detailOpen}
        title="提示详情"
        closeLabel="关闭"
        onClose={() => setDetailOpen(false)}
        className="airp-modal airp-modal-sm"
        contentClassName="airp-modal-content"
        footer={<Button onClick={() => setDetailOpen(false)}>关闭</Button>}
      >
        {detail && (() => {
          const formatted = formatUserError(detail);
          return (
            <>
              <p className="airp-confirm-note">{formatted.message}</p>
              {formatted.detail && <NoticeDetails details={[formatted.detail]} />}
            </>
          );
        })()}
      </Modal>
      <NoticeDetails details={history} />
    </>
  );
}
