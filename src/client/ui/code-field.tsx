import { useRef } from 'react';

/** Shared authoring controls: line gutter, synchronized scroll and two-space Tab. */
export function ScriptCodeField({
  source,
  change,
  label,
  disabled = false,
}: {
  source: string;
  change: (source: string) => void;
  label: string;
  disabled?: boolean;
}) {
  const gutter = useRef<HTMLPreElement>(null),
    code = useRef<HTMLTextAreaElement>(null);
  return (
    <div className="airp-code-field">
      <pre ref={gutter} aria-hidden="true">
        {source
          .split('\n')
          .map((_, i) => i + 1)
          .join('\n')}
      </pre>
      <textarea
        ref={code}
        aria-label={label}
        disabled={disabled}
        spellCheck={false}
        value={source}
        onChange={event => change(event.target.value)}
        onScroll={event => {
          if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
        }}
        onKeyDown={event => {
          if (event.key !== 'Tab') return;
          event.preventDefault();
          const start = event.currentTarget.selectionStart,
            end = event.currentTarget.selectionEnd;
          change(source.slice(0, start) + '  ' + source.slice(end));
          requestAnimationFrame(() => code.current?.setSelectionRange(start + 2, start + 2));
        }}
      />
    </div>
  );
}
