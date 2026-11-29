import { SelectMenu } from '../ui/SelectMenu.js';
import type { WorldbookSort } from './resource-edit.js';

const worldbookSortOptions = [
  { value: 'original', label: '原有顺序' },
  { value: 'priority-desc', label: '优先级从高到低' },
  { value: 'priority-asc', label: '优先级从低到高' },
  { value: 'title', label: '按标题' },
  { value: 'enabled', label: '已启用优先' },
] as const satisfies readonly { value: WorldbookSort; label: string }[];

export function WorldbookSortMenu({ sort, onChange }: { sort: WorldbookSort; onChange: (sort: WorldbookSort) => void }) {
  return (
    <SelectMenu
      ariaLabel="世界书条目排序"
      size="sm"
      value={sort}
      options={worldbookSortOptions}
      onChange={value => {
        const option = worldbookSortOptions.find(option => option.value === value);
        if (option) onChange(option.value);
      }}
    />
  );
}
