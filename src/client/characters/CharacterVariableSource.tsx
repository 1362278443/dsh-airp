import { useEffect, useState, useSyncExternalStore } from 'react';
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import type { CharacterVariablePreview } from '../../shared/core/protocol.js';
import { ResourceController } from '../resources/resource-controller.js';
import { WorldbookEditor } from '../resources/WorldbookEditor.js';
import { object } from '../resources/resource-edit.js';
import { EditorFooter, useDirtyGuard, type SaveStatus } from '../ui/EditorFooter.js';
import { NoticeBar } from '../ui/NoticeBar.js';
import { LoadingSkeleton } from '../ui/LoadingSkeleton.js';
import { formatUserError, type UserError } from '../ui/error-copy.js';

/** Edit the original source without closing or changing the character draft. */
export function CharacterVariableSource({
  source,
  close,
  saved,
}: {
  source: CharacterVariablePreview['sources'][number];
  close: () => void;
  saved: () => void;
}) {
  const [controller] = useState(() => new ResourceController());
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const key = state.catalogViews.worldbook.editingKey,
    draft = key ? state.drafts.get(key) : undefined,
    screen = key ? state.screens.get(key) : undefined;
  const [error, setError] = useState<UserError | null>(null);
  useEffect(() => {
    let active = true;
    void controller
      .open('worldbook', source.id)
      .then(openedKey => {
        if (!active) return;
        const data = controller.snapshot().drafts.get(openedKey)!.data.data,
          keys = Object.keys(object(data.entries));
        const first = source.entries.find(entry => keys.includes(entry.key));
        controller.setScreen(openedKey, {
          expanded: new Set(source.entries.map(entry => entry.key)),
          page: first ? Math.floor(keys.indexOf(first.key) / 25) : 0,
        });
      })
      .catch(reason => {
        if (active) setError(formatUserError(reason, '无法读取世界书，请重试。'));
      });
    return () => {
      active = false;
      controller.dispose();
    };
  }, [controller, source]);
  const { guard, dialog: confirmDialog } = useDirtyGuard(Boolean(draft?.dirty), Boolean(draft?.saving));
  const dismiss = () =>
    guard(close, {
      message: '放弃世界书中未保存的修改？角色草稿会保留。',
    });
  const save = async () => {
    if (!draft) return;
    try {
      await controller.save(draft.key);
      saved();
      close();
    } catch {
      /* ResourceController keeps the actual save error in the draft. */
    }
  };
  const saveStatus: SaveStatus = draft?.saving ? 'saving' : draft?.dirty ? 'dirty' : 'idle';
  const activeError = error ?? (draft?.error ? formatUserError(draft.error, '无法保存世界书，请重试。') : null);
  return (
    <>
      <Modal
        open
        title={`修改世界书：${source.name}`}
        closeLabel="返回角色变量"
        onClose={dismiss}
        className="airp-modal airp-modal-xl airp-variable-source-modal"
        contentClassName="airp-modal-content airp-variable-source-content"
        backdropBlur={false}
        footer={
          <EditorFooter
            status={saveStatus}
            canSave={Boolean(draft && draft.dirty && draft.name.trim())}
            saveLabel="保存世界书"
            onCancel={dismiss}
            onSave={() => void save()}
          />
        }
      >
        <div className="airp-variable-source-body">
          {activeError && (
            <NoticeBar
              tone="error"
              className="airp-editor-error"
              message={activeError.message}
              detail={activeError.detail}
              onDismiss={error ? () => setError(null) : undefined}
            />
          )}
          {draft && screen ? (
            <fieldset disabled={draft.saving} className="airp-resource-fieldset">
              <WorldbookEditor
                data={draft.data.data}
                change={data => controller.edit(draft.key, { data: { ...draft.data, data } })}
                screen={screen}
                updateScreen={patch => controller.setScreen(draft.key, patch)}
              />
            </fieldset>
          ) : (
            !error && <LoadingSkeleton variant="form" rows={4} label="读取世界书…" />
          )}
        </div>
      </Modal>
      {confirmDialog}
    </>
  );
}
