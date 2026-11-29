import type { ReactNode } from 'react';
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { HelpTip } from '../ui/HelpTip.js';
import { SelectMenu } from '../ui/SelectMenu.js';

const PAGE_SIZE_OPTIONS = [
  { value: '10', label: '10 条' },
  { value: '25', label: '25 条' },
  { value: '50', label: '50 条' },
] as const;

export function ResourceField({
  label,
  hint,
  help,
  wide = false,
  children,
}: {
  label: string;
  hint?: string;
  help?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`airp-resource-field${wide ? ' airp-resource-field-wide' : ''}`}>
      <span className="airp-resource-field-label">
        {label}
        {help && <HelpTip label={`${label}说明`}>{help}</HelpTip>}
      </span>
      {hint && <span className="airp-resource-hint">{hint}</span>}
      {children}
    </div>
  );
}

export function ResourcePagination({
  page,
  pages,
  pageSize,
  onPage,
  onPageSize,
}: {
  page: number;
  pages: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: 10 | 25 | 50) => void;
}) {
  return (
    <nav className="airp-resource-pagination" aria-label="分页">
      <div className="airp-page-size">
        <span>每页</span>
        <SelectMenu
          ariaLabel="每页数量"
          size="sm"
          value={String(pageSize)}
          options={PAGE_SIZE_OPTIONS}
          onChange={next => onPageSize(Number(next) as 10 | 25 | 50)}
        />
      </div>
      <div className="airp-page-buttons">
        <Button
          size="sm"
          aria-label="上一页"
          disabled={page === 0}
          icon={<IconChevronLeftOutlineRegular size={16} />}
          onClick={() => onPage(page - 1)}
        />
        <span>
          {page + 1} / {pages}
        </span>
        <Button
          size="sm"
          aria-label="下一页"
          disabled={page + 1 >= pages}
          icon={<IconChevronRightOutlineRegular size={16} />}
          onClick={() => onPage(page + 1)}
        />
      </div>
    </nav>
  );
}
