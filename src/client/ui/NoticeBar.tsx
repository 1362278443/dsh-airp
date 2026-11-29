import { useId, useState } from 'react';
import { Button, DisclosureRow, IconChevronDownOutlineRegular, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { Collapsible } from './Collapsible.js';

export interface NoticeBarProps {
  tone: 'error' | 'warning' | 'info';
  message: string;
  detail?: string | readonly string[];
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
  className?: string;
}

/** Unified inline notice surface for errors, warnings, and transient guidance. */
export function NoticeBar({ tone, message, detail, action, onDismiss, className = '' }: NoticeBarProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const details = Array.isArray(detail) ? detail.filter(Boolean) : detail ? [detail] : [];

  return (
    <div
      className={`airp-notice-bar${className ? ` ${className}` : ''}`}
      data-tone={tone}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <div className="airp-notice-bar-main">
        <span className="airp-notice-bar-text">{message}</span>
        <div className="airp-notice-bar-actions">
          {action && (
            <Button size="sm" variant="outline" onClick={action.onClick}>
              {action.label}
            </Button>
          )}
          {onDismiss && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="关闭提示"
              icon={<IconCloseOutlineRegular size={14} />}
              onClick={onDismiss}
            />
          )}
        </div>
      </div>
      {details.length > 0 && (
        <div className="airp-notice-bar-detail" id={id}>
          <DisclosureRow
            icon={<IconChevronDownOutlineRegular size={14} />}
            title="查看详情"
            open={open}
            expandable
            expandOnRowClick
            onToggle={() => setOpen(v => !v)}
          />
          <Collapsible open={open}>
            <ul className="airp-notice-details">
              {details.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </Collapsible>
        </div>
      )}
    </div>
  );
}
