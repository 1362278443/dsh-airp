import { useEffect, useState } from 'react';
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { AssetBindings, AssetSummary } from '../../shared/core/model.js';
import { rpc } from '../core/api.js';
import { createResourceData } from '../resources/resource-edit.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';

/** Unresolved card worldbooks stay listed until explicitly bound or dismissed. */
export function BindingEditor({
  bindings,
  change,
}: {
  bindings: AssetBindings;
  change: (bindings: AssetBindings) => void;
}) {
  const [books, setBooks] = useState<AssetSummary[] | null>(null);
  const [error, setError] = useState<UserError | null>(null);
  const [newBookName, setNewBookName] = useState('');
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    void rpc('listAssets', { kind: 'worldbook' })
      .then(setBooks)
      .catch(reason => {
        setBooks([]);
        setError(formatUserError(reason, '无法读取世界书列表，请重试。'));
      });
  }, []);
  const toggleAuxiliary = (id: string, on: boolean) =>
    change({
      ...bindings,
      auxiliaryWorldbookIds: on
        ? bindings.auxiliaryWorldbookIds.includes(id)
          ? bindings.auxiliaryWorldbookIds
          : [...bindings.auxiliaryWorldbookIds, id]
        : bindings.auxiliaryWorldbookIds.filter(book => book !== id),
    });
  const resolve = (index: number, id: string | null) => {
    const binding = bindings.unresolved[index];
    const unresolved = bindings.unresolved.filter((_, position) => position !== index);
    if (id === null) {
      change({ ...bindings, unresolved });
      return;
    }
    change(
      binding.field.includes('extra') || binding.field.includes('aux')
        ? {
            ...bindings,
            unresolved,
            auxiliaryWorldbookIds: bindings.auxiliaryWorldbookIds.includes(id)
              ? bindings.auxiliaryWorldbookIds
              : [...bindings.auxiliaryWorldbookIds, id],
          }
        : { ...bindings, unresolved, primaryWorldbookId: id },
    );
  };
  async function createWorldbook() {
    const trimmed = newBookName.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await rpc('saveAsset', {
        kind: 'worldbook',
        name: trimmed,
        data: createResourceData('worldbook'),
      });
      const refreshed = await rpc('listAssets', { kind: 'worldbook' });
      setBooks(refreshed);
      setNewBookName('');
      change({
        ...bindings,
        primaryWorldbookId: created.id,
        auxiliaryWorldbookIds: bindings.auxiliaryWorldbookIds.filter(id => id !== created.id),
      });
    } catch (reason) {
      setError(formatUserError(reason, '无法新建世界书，请重试。'));
    } finally {
      setCreating(false);
    }
  }
  if (!books) return <LoadingSkeleton variant="form" rows={2} label="正在读取世界书" />;
  if (books.length === 0)
    return (
      <div className="airp-binding-empty">
        {error && (
          <NoticeBar tone="error" message={error.message} detail={error.detail} onDismiss={() => setError(null)} />
        )}
        <p>角色库里还没有世界书。</p>
        <p className="airp-setting-desc">
          世界书存放按关键词触发的背景设定。可以直接在这里新建并绑定为主世界书，不会丢失当前角色草稿。
        </p>
        <div className="airp-worldbook-quick-create">
          <Input
            aria-label="新世界书名称"
            placeholder="输入世界书名称"
            value={newBookName}
            disabled={creating}
            onChange={event => setNewBookName(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && newBookName.trim() && !creating) {
                event.preventDefault();
                void createWorldbook();
              }
            }}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={creating || !newBookName.trim()}
            onClick={() => void createWorldbook()}
          >
            {creating ? '创建中…' : '新建世界书'}
          </Button>
        </div>
      </div>
    );
  const bookOptions: SelectOption[] = books.map(book => ({ value: book.id, label: book.name }));
  const primaryOptions: SelectOption[] = [{ value: '', label: '不绑定' }, ...bookOptions];
  return (
    <div className="airp-binding">
      {error && (
        <NoticeBar tone="error" message={error.message} detail={error.detail} onDismiss={() => setError(null)} />
      )}
      {bindings.unresolved.map((binding, index) => (
        <div className="airp-binding-pending" key={`${binding.field}:${index}`}>
          <span className="airp-setting-title">「{binding.name}」尚未关联世界书</span>
          <span className="airp-setting-desc">
            角色卡里引用了这本世界书，但角色库里没有同名条目。请选择绑定，或忽略并保留原名称。
          </span>
          <div className="airp-binding-pendingrow">
            <SelectMenu
              ariaLabel={`为${binding.name}选择世界书`}
              value=""
              placeholder="选择要绑定的世界书…"
              searchable
              searchPlaceholder="搜索世界书"
              emptyLabel="没有匹配的世界书"
              options={bookOptions}
              onChange={id => resolve(index, id)}
            />
            <Button size="sm" variant="ghost" onClick={() => resolve(index, null)}>
              忽略
            </Button>
          </div>
        </div>
      ))}
      <div className="airp-setting">
        <div className="airp-setting-text">
          <span className="airp-setting-title">主世界书</span>
          <span className="airp-setting-desc">这个角色的主要世界书。导出角色卡时会一并写进卡里。</span>
        </div>
        <div className="airp-setting-control">
          <SelectMenu
            ariaLabel="主世界书"
            value={bindings.primaryWorldbookId ?? ''}
            options={primaryOptions}
            searchable
            searchPlaceholder="搜索世界书"
            emptyLabel="没有匹配的世界书"
            align="end"
            onChange={next => change({ ...bindings, primaryWorldbookId: next || null })}
          />
        </div>
      </div>
      <div className="airp-setting-stacked">
        <span className="airp-setting-title">附加世界书</span>
        <span className="airp-setting-desc">
          聊天时和主世界书一起激活的其他世界书，例如世界观或共用事件簿。留空表示只用主世界书。
        </span>
        <div className="airp-binding-list">
          {books.map(book => (
            <Checkbox
              key={book.id}
              label={book.name}
              checked={bindings.auxiliaryWorldbookIds.includes(book.id)}
              disabled={book.id === bindings.primaryWorldbookId}
              title={book.id === bindings.primaryWorldbookId ? '已经是主世界书' : undefined}
              onChange={next => toggleAuxiliary(book.id, next)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
