import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Button,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  Input,
  Modal,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { JsonValue } from '../../shared/core/model.js';
import type { ResourceController } from '../resources/resource-controller.js';
import { ResourceCatalog } from '../resources/ResourceCatalog.js';
import { ResourceField } from '../resources/ResourceControls.js';
import { setPersonaBook } from '../resources/resource-edit.js';
import { SelectMenu, type SelectOption } from '../ui/SelectMenu.js';
import { Collapsible } from '../ui/Collapsible.js';
import { HelpTip } from '../ui/HelpTip.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { EditorFooter, useDirtyGuard, type SaveStatus } from '../ui/EditorFooter.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';

const POSITION_OPTIONS: readonly SelectOption[] = [
  { value: '0', label: '角色描述前' },
  { value: '1', label: '角色描述后' },
  { value: '2', label: '作者注前' },
  { value: '3', label: '作者注后' },
  { value: '4', label: '按消息深度插入' },
];

const ROLE_OPTIONS: readonly SelectOption[] = [
  { value: '0', label: '系统' },
  { value: '1', label: '用户' },
  { value: '2', label: '角色' },
];

export function PersonaManager({ controller, close }: { controller: ResourceController; close: () => void }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot),
    [error, setError] = useState<UserError | null>(null),
    [injectionOpen, setInjectionOpen] = useState(false),
    [savedKey, setSavedKey] = useState<string | null>(null);
  const key = state.catalogViews.persona.editingKey,
    draft = key ? state.drafts.get(key) : undefined;
  useEffect(() => {
    void controller.load('worldbook');
  }, [controller]);
  useEffect(() => {
    setInjectionOpen(false);
    setSavedKey(null);
  }, [key]);
  const books = state.catalogs.worldbook ?? [];
  const { guard, dialog: confirmDialog } = useDirtyGuard(Boolean(draft?.dirty), Boolean(draft?.saving));
  const dismiss = (returnToList = false) =>
    guard(
      () => {
        if (draft) controller.discard(draft.key);
        if (!returnToList) close();
      },
      { message: '放弃未保存的人设修改？' },
    );
  const update = (field: string, value: JsonValue) => {
    if (draft) controller.edit(draft.key, { data: { ...draft.data, data: { ...draft.data.data, [field]: value } } });
  };
  const bookOptions: SelectOption[] = books.map(book => ({ value: book.id, label: book.name }));
  const personaBookOptions: SelectOption[] = [{ value: '', label: '不绑定' }, ...bookOptions];
  const position = Number(draft?.data.data.position ?? 0);
  const depth = Number(draft?.data.data.depth ?? 2);
  const role = Number(draft?.data.data.role ?? 0);
  const saveStatus: SaveStatus = draft?.saving
    ? 'saving'
    : draft?.dirty
      ? 'dirty'
      : savedKey && savedKey === draft?.key
        ? 'saved'
        : 'idle';
  const draftError = draft?.error ? formatUserError(draft.error, '无法保存人设，请重试。') : null;
  return (
    <>
      <Modal
        open
        title={draft ? '编辑人设' : '管理人设'}
        closeLabel="关闭"
        className="airp-modal airp-resource-dialog airp-persona-dialog"
        contentClassName="airp-modal-content"
        onClose={() => dismiss()}
        footer={
          draft ? (
            <EditorFooter
              status={saveStatus}
              canSave={Boolean(draft.dirty && draft.name.trim())}
              onCancel={() => dismiss(true)}
              onSave={() =>
                void controller
                  .save(draft.key)
                  .then(() => setSavedKey(draft.key))
                  .catch(() => {})
              }
            />
          ) : undefined
        }
      >
        {error && (
          <NoticeBar tone="error" message={error.message} detail={error.detail} onDismiss={() => setError(null)} />
        )}
        {draft ? (
          <fieldset className="airp-resource-fieldset airp-persona-form" disabled={draft.saving}>
            <div className="airp-persona-header">
              <Button
                className="airp-resource-back"
                variant="ghost"
                aria-label="返回列表"
                icon={<IconChevronLeftOutlineRegular size={20} />}
                disabled={draft.saving}
                onClick={() => dismiss(true)}
              />
              <div className="airp-resource-heading-text">
                <span className="airp-persona-breadcrumb">人设</span>
                <span className="airp-persona-header-title">{draft.name.trim() || '新建人设'}</span>
              </div>
            </div>
            {draftError && <NoticeBar tone="error" message={draftError.message} detail={draftError.detail} />}
            <div className="airp-resource-fields">
              <ResourceField label="名称">
                <Input
                  aria-label="人设名称"
                  value={draft.name}
                  onChange={event =>
                    controller.edit(draft.key, {
                      name: event.target.value,
                      data: { ...draft.data, data: { ...draft.data.data, name: event.target.value } },
                    })
                  }
                />
              </ResourceField>
              <ResourceField label="称号">
                <Input
                  value={String(draft.data.data.title ?? '')}
                  onChange={event => update('title', event.target.value)}
                />
              </ResourceField>
            </div>
            <ResourceField label="描述" hint="对话中「我」的身份、性格与背景。">
              <textarea
                aria-label="人设描述"
                rows={8}
                value={String(draft.data.data.description ?? '')}
                onChange={event => update('description', event.target.value)}
              />
            </ResourceField>
            <div className="airp-persona-injection">
              <DisclosureRow
                icon={<IconChevronDownOutlineRegular size={16} />}
                title="注入参数"
                open={injectionOpen}
                expandable
                expandOnRowClick
                onToggle={() => setInjectionOpen(open => !open)}
                rowClassName="airp-settings-advanced-row"
              />
              <Collapsible open={injectionOpen}>
                <div className="airp-persona-injection-body">
                  <div className="airp-setting">
                    <div className="airp-setting-text">
                      <span className="airp-setting-title">注入位置</span>
                    </div>
                    <div className="airp-persona-control">
                      <SelectMenu
                        ariaLabel="注入位置"
                        value={String(position)}
                        options={POSITION_OPTIONS}
                        disabled={draft.saving}
                        align="end"
                        onChange={next => update('position', Number(next))}
                      />
                    </div>
                  </div>
                  {position === 4 && (
                    <>
                      <div className="airp-setting">
                        <div className="airp-setting-text">
                          <div className="airp-setting-title-row">
                            <span className="airp-setting-title">深度</span>
                            <HelpTip label="深度说明">0 表示紧贴最新一条消息，数字越大插得越靠前。</HelpTip>
                          </div>
                        </div>
                        <div className="airp-setting-number-field">
                          <Input
                            className="airp-setting-number-input"
                            type="number"
                            min={0}
                            aria-label="深度"
                            value={depth}
                            onChange={event => update('depth', Number(event.target.value))}
                          />
                        </div>
                      </div>
                      <div className="airp-setting">
                        <div className="airp-setting-text">
                          <span className="airp-setting-title">身份</span>
                        </div>
                        <div className="airp-persona-control">
                          <SelectMenu
                            ariaLabel="身份"
                            value={String(role)}
                            options={ROLE_OPTIONS}
                            disabled={draft.saving}
                            align="end"
                            onChange={next => update('role', Number(next))}
                          />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </Collapsible>
            </div>
            <section className="airp-persona-binding">
              <div className="airp-setting">
                <div className="airp-setting-text">
                  <span className="airp-setting-title">关联世界书</span>
                  <span className="airp-setting-desc">使用此人设的会话会同时纳入关联世界书。</span>
                </div>
                <div className="airp-persona-control">
                  <SelectMenu
                    ariaLabel="人设世界书"
                    value={draft.data.bindings.personaWorldbookId ?? ''}
                    options={personaBookOptions}
                    searchable
                    searchPlaceholder="搜索世界书名称"
                    emptyLabel="没有匹配的世界书"
                    disabled={draft.saving}
                    align="end"
                    onChange={next =>
                      controller.edit(draft.key, {
                        data: setPersonaBook(draft.data, books.find(book => book.id === next) ?? null),
                      })
                    }
                  />
                </div>
              </div>
            </section>
            {draft.data.bindings.unresolved
              .filter(binding => binding.field === 'lorebook')
              .map((binding, index) => (
                <div className="airp-binding-pending" key={`${binding.name}:${index}`}>
                  <span className="airp-setting-title">「{binding.name}」尚未关联世界书</span>
                  <span className="airp-setting-desc">人设中引用了这本世界书，请选择重新绑定或忽略。</span>
                  <div className="airp-binding-pendingrow">
                    <SelectMenu
                      ariaLabel={`为${binding.name}选择世界书`}
                      value=""
                      placeholder="选择要绑定的世界书…"
                      options={bookOptions}
                      searchable
                      searchPlaceholder="搜索世界书名称"
                      emptyLabel="没有匹配的世界书"
                      disabled={draft.saving || bookOptions.length === 0}
                      onChange={next =>
                        controller.edit(draft.key, {
                          data: setPersonaBook(draft.data, books.find(book => book.id === next) ?? null),
                        })
                      }
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={draft.saving}
                      onClick={() => controller.edit(draft.key, { data: setPersonaBook(draft.data, null) })}
                    >
                      忽略
                    </Button>
                  </div>
                </div>
              ))}
          </fieldset>
        ) : (
          <div data-airp className="airp-persona-catalog">
            <ResourceCatalog
              kind="persona"
              controller={controller}
              onOpen={id => void controller.open('persona', id).catch(reason => setError(formatUserError(reason)))}
            />
          </div>
        )}
      </Modal>
      {confirmDialog}
    </>
  );
}
