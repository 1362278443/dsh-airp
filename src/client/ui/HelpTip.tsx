import { useId, useState, type ReactNode } from 'react';
import { IconQuestionOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { Collapsible } from './Collapsible.js';

export interface HelpTipProps {
  label: string;
  children: ReactNode;
  className?: string;
}

/** DSH-native `?` help toggle that reveals concise contextual guidance on demand instead of permanent walls of text. */
export function HelpTip({ label, children, className = '' }: HelpTipProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <span className={`airp-help-tip${className ? ` ${className}` : ''}`}>
      <button
        type="button"
        className="airp-help-tip-trigger"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(prev => !prev)}
      >
        <IconQuestionOutlineRegular size={14} />
      </button>
      <Collapsible id={panelId} open={open} className="airp-help-tip-panel">
        <div className="airp-help-tip-body">{children}</div>
      </Collapsible>
    </span>
  );
}
