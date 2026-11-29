import { useId, type ReactNode } from 'react';
import {
  IconSearchOutlineRegular,
  Input,
  SegmentedTabs,
  type SegmentedTab,
} from '@deepseek-ai/dsh-client-ui-primitives';

/** Shared content column for the panels registered in the DSH sidebar. */
export function PageShell({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <main data-airp className={`airp-page ${className}`}>
      <div className="airp-page-column">{children}</div>
    </main>
  );
}

export function PageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <header className="airp-page-header">
      <div className="airp-page-heading">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
    </header>
  );
}

export function PageSearch({
  label,
  placeholder,
  value,
  onChange,
  disabled,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="airp-page-search">
      <Input
        type="search"
        icon={<IconSearchOutlineRegular size={16} />}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
}

export function PageToolbar({
  search,
  actions,
  status,
}: {
  search: ReactNode;
  actions: ReactNode;
  status?: ReactNode;
}) {
  return (
    <>
      <div className="airp-page-toolbar">
        {search}
        <div className="airp-page-toolbar-actions">{actions}</div>
      </div>
      {status && (
        <div className="airp-catalog-caption" role="status">
          {status}
        </div>
      )}
    </>
  );
}

export function PageEmpty({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="airp-page-empty">
      <h2>{title}</h2>
      <p>{description}</p>
      {actions && <div className="airp-page-toolbar-actions">{actions}</div>}
    </div>
  );
}

/** Native tabs own keyboard selection; each caller owns the active content. */
export function PageTabs<Value extends string>({
  items,
  value,
  onChange,
  label,
  children,
  className = '',
}: {
  items: readonly [{ value: Value; label: ReactNode }, ...{ value: Value; label: ReactNode }[]];
  value: Value;
  onChange: (value: Value) => void;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const tabs = items.map(item => ({
    ...item,
    id: `${id}-${item.value}-tab`,
    panelId: `${id}-${item.value}-panel`,
  })) as [SegmentedTab<Value>, ...SegmentedTab<Value>[]];
  return (
    <div className={`airp-page-sections ${className}`}>
      <SegmentedTabs items={tabs} value={value} onChange={onChange} label={label} className="airp-page-tabs" />
      {tabs.map(tab => (
        <div
          key={tab.value}
          id={tab.panelId}
          role="tabpanel"
          aria-labelledby={tab.id}
          hidden={tab.value !== value}
          className="airp-page-tabpanel"
        >
          {tab.value === value ? children : null}
        </div>
      ))}
    </div>
  );
}
