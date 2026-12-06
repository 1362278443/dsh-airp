import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Button,
  DisclosureRow,
  IconChevronDownOutlineRegular,
  Modal,
  StateDot,
  Switch,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { Controller } from '../core/controller.js';
import type { RegexManagerController } from './regex-manager-controller.js';
import { downloadRegex, RegexRuleList } from './RegexRuleList.js';
import { PageEmpty, PageHeader, PageSearch, PageShell, PageToolbar } from '../ui/PageLayout.js';
import { useConfirmDialog } from '../ui/ConfirmModal.js';
import { Collapsible } from '../ui/Collapsible.js';
import { SelectMenu } from '../ui/SelectMenu.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { formatUserError } from '../ui/error-copy.js';

export const regexManagerId = 'dsh-airp:regex' as MainPanelId;

type SourceKind = 'global' | 'preset' | 'character';

export function RegexManager({
  controller,
  sessionController,
}: {
  controller: RegexManagerController;
  sessionController: Controller;
}) {
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot),
    sessions = useSyncExternalStore(sessionController.subscribe, sessionController.snapshot);
  const [query, setQuery] = useState(''),
    [characterId, setCharacterId] = useState(() => sessions.current?.session.characterId ?? ''),
    [openGroups, setOpenGroups] = useState<Record<SourceKind, boolean>>({ global: true, preset: true, character: true });
  const [moving, setMoving] = useState<{ from: string; index: number; to: string } | null>(null),
    [refreshError, setRefreshError] = useState('');

  useEffect(() => {
    void controller.load();
  }, [controller]);

  const catalog = state.catalog,
    sources = catalog?.sources ?? [];
  const chatContext = sessions.current
    ? {
        sessionId: sessions.current.session.id,
        characterId: sessions.current.session.characterId,
        title: sessions.current.session.metadata.title,
      }
    : sessions.recentContext;
  const settings =
    sessions.bootstrap && sessions.bootstrap.settings.revision > (catalog?.settings.revision ?? -1)
      ? sessions.bootstrap.settings
      : catalog?.settings;
  const presetId = settings?.data.defaultPresetId ?? '';
  const selectedCharacterId = chatContext?.characterId ?? characterId;
  const selected = sources.filter(
    source =>
      source.kind === 'global' ||
      (source.kind === 'preset' && source.id === presetId) ||
      (source.kind === 'character' && source.id === selectedCharacterId),
  );

  const save = async () => {
    setRefreshError('');
    if (await controller.save()) {
      try {
        await sessionController.load();
      } catch (error) {
        setRefreshError(formatUserError(error, '规则已保存，但刷新聊天失败，请手动刷新。').message);
      }
    }
  };

  const characterOptions = sources
    .filter(item => item.kind === 'character')
    .map(item => ({ value: item.id, label: item.name }));

  const moveOptions = moving
    ? (['global', 'preset', 'character'] as const).flatMap(kind => {
        const prefix = kind === 'global' ? '全局' : kind === 'preset' ? '预设' : '角色卡';
        return sources
          .filter(source => source.kind === kind && source.id !== moving.from)
          .map(source => ({ value: source.id, label: `${prefix} · ${source.name}` }));
      })
    : [];

  const activeError = state.error || refreshError;
  const formattedError = activeError ? formatUserError(activeError) : null;

  return (
    <PageShell className="airp-regex-manager">
      <PageHeader title="正则管理" description="按全局、预设、角色的顺序自动处理文本。" />
      <PageToolbar
        search={<PageSearch label="搜索正则" placeholder="搜索名称或表达式" value={query} onChange={setQuery} />}
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={!selected.some(source => source.rules.length)}
              onClick={() =>
                downloadRegex(
                  {
                    format: 'airp-regex-v1',
                    sources: selected.map(({ kind, name, rules }) => ({ kind, name, rules })),
                  },
                  '正则来源包.json',
                )
              }
            >
              导出
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={state.saving || state.loading}
              onClick={() => {
                const reload = () => {
                  controller.reset();
                  void controller.load();
                };
                if (state.dirty) {
                  confirm({
                    title: '放弃未保存的修改',
                    message: '重新加载将丢弃未保存的正则修改，确认继续？',
                    confirmLabel: '放弃并重载',
                    danger: true,
                    onConfirm: reload,
                  });
                  return;
                }
                reload();
              }}
            >
              刷新
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!state.dirty || state.saving}
              onClick={() =>
                confirm({
                  title: '撤销未保存的修改',
                  message: '将恢复为上次保存的规则内容，确认撤销？',
                  confirmLabel: '撤销修改',
                  danger: true,
                  onConfirm: () => controller.reset(),
                })
              }
            >
              撤销
            </Button>
            <span className="airp-editor-footer-status" role="status">
              <StateDot
                state={state.saving ? 'ongoing' : state.dirty ? 'warning' : 'done'}
                size={state.saving ? 14 : 8}
              />
              <span>{state.saving ? '保存中…' : state.dirty ? '未保存' : '已保存'}</span>
            </span>
            <Button variant="primary" disabled={!state.dirty || state.saving} onClick={() => void save()}>
              {state.saving ? '保存中…' : '保存'}
            </Button>
          </>
        }
      />
      {formattedError && (
        <NoticeBar tone="error" message={formattedError.message} detail={formattedError.detail} />
      )}
      {state.loading && !catalog ? (
        <div className="airp-regex-manager-scroll">
          <LoadingSkeleton variant="list" rows={4} label="正在加载正则来源" />
        </div>
      ) : (
        <div className="airp-regex-manager-scroll">
        <fieldset
          className="airp-resource-fieldset"
          disabled={state.saving || state.loading || !catalog}
        >
          {(['global', 'preset', 'character'] as const).map(kind => {
            const label = kind === 'global' ? '全局' : kind === 'preset' ? '预设' : '角色卡';
            const id = kind === 'global' ? 'global' : kind === 'preset' ? presetId : selectedCharacterId;
            const source = sources.find(item => item.kind === kind && item.id === id);
            const permission =
              kind === 'global' ||
              Boolean(catalog?.settings.data[kind === 'preset' ? 'allowPresetRegex' : 'allowCharacterRegex']);
            const isOpen = openGroups[kind];
            return (
              <section key={kind} className="airp-regex-source-group">
                <DisclosureRow
                  className="airp-regex-source-disclosure"
                  rowClassName="airp-regex-source-head"
                  icon={<IconChevronDownOutlineRegular size={16} />}
                  title={`${label}正则`}
                  open={isOpen}
                  expandable
                  expandOnRowClick
                  onToggle={() => setOpenGroups(prev => ({ ...prev, [kind]: !prev[kind] }))}
                  headerAccessory={
                    <div className="airp-regex-source-badges" onClick={event => event.stopPropagation()}>
                      {!permission && <Tag tone="warning">已停用</Tag>}
                      <Tag tone="neutral">{source ? `${source.rules.length} 条` : '未选择'}</Tag>
                    </div>
                  }
                />
                <Collapsible open={isOpen}>
                  <div className="airp-regex-source-body">
                      {kind !== 'global' && (
                        <div className="airp-regex-source-picker">
                          {kind === 'preset' || chatContext ? (
                            <div className="airp-regex-current-source">
                              <strong>{source?.name ?? (kind === 'preset' ? '未设置默认预设' : '未选择角色卡')}</strong>
                              <span>
                                {kind === 'preset'
                                  ? '当前全局预设'
                                  : chatContext
                                    ? `当前聊天：${chatContext.title || '未命名聊天'}`
                                    : ''}
                              </span>
                            </div>
                          ) : (
                            <div className="airp-regex-char-select">
                              <SelectMenu
                                ariaLabel="选择角色卡正则来源"
                                searchable
                                placeholder="选择角色卡"
                                value={id}
                                options={characterOptions}
                                onChange={setCharacterId}
                              />
                            </div>
                          )}
                          <div className="airp-regex-permission">
                            <Switch
                              label={`允许${label}正则生效`}
                              checked={permission}
                              onChange={enabled => controller.setPermission(kind, enabled)}
                            />
                            <span>允许生效</span>
                          </div>
                        </div>
                      )}
                      {source ? (
                        <RegexRuleList
                          key={source.id}
                          rules={source.rules}
                          source={kind === 'global' ? '全局' : `${label}「${source.name}」`}
                          query={query}
                          change={rules => controller.setRules(source.id, rules)}
                          move={index => setMoving({ from: source.id, index, to: '' })}
                        />
                      ) : (
                        <PageEmpty
                          title={kind === 'preset' ? '未选择预设' : '未选择角色卡'}
                          description={
                            kind === 'preset'
                              ? '先在 AIRP 设置中指定默认预设。'
                              : '在上方选择角色卡即可管理它的正则规则。'
                          }
                        />
                      )}
                    </div>
                </Collapsible>
              </section>
            );
          })}
        </fieldset>
        </div>
      )}
      {moving && (
        <Modal
          open
          closeLabel="关闭"
          title="移动正则"
          className="airp-modal airp-modal-sm"
          contentClassName="airp-modal-content"
          onClose={() => setMoving(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setMoving(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={!moving.to}
                onClick={() => {
                  controller.move(moving.from, moving.index, moving.to);
                  setMoving(null);
                }}
              >
                移动规则
              </Button>
            </>
          }
        >
          <p className="airp-confirm-note">将从原来源移除，并追加到目标来源末尾。</p>
          <SelectMenu
            ariaLabel="移动目标来源"
            searchable
            placeholder="选择目标来源"
            value={moving.to}
            options={moveOptions}
            onChange={to => setMoving({ ...moving, to })}
          />
        </Modal>
      )}
      {confirmDialog}
    </PageShell>
  );
}
