import { configureMessageRuntime } from './chat/message-runtime-controller.js';
import { Context } from '@deepseek-ai/cordis';
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-chat/client';
import type {} from '@deepseek-ai/dsh-client-ui-session/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-settings/client';
import {
  IconUsersOutlineRegular,
  IconGlobeOutlineRegular,
  IconAgentPresetOutlineRegular,
  IconCodeOutlineRegular,
  IconSlidersTwoOutlineRegular,
  IconSparkleRegular,
  IconUserOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import { AIRP_VIEW_ACTIONS_ID, NativeSessionActions, NativeSessionMenuEntries, NativeStoryDock } from './chat/NativeControls.js';
import { installNativeProjection } from './chat/NativeProjection.js';
import { installNativePromptRecovery } from './chat/native-prompt-recovery.js';
import { Controller } from './core/controller.js';
import { rpc } from './core/api.js';
import { styles } from './styles.js';
import { AirpLanding, landingId } from './characters/CharacterLibrary.js';
import { AirpSettings } from './core/AirpSettings.js';
import { ResourceController } from './resources/resource-controller.js';
import { ResourceLibrary, worldbooksId, presetsId } from './resources/ResourceLibrary.js';
import { RegexManager, regexManagerId } from './regex/RegexManager.js';
import { RegexManagerController } from './regex/regex-manager-controller.js';
import { installStatusBarSidebarTab } from './session/StatusBar.js';
import { installSessionResourceTabs } from './session/SessionResourceTab.js';
import { useEffect, useSyncExternalStore, type ComponentType } from 'react';
import { MessageActionIcons } from './chat/MessageActions.js';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client';
import type { MessageImagesProps } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots';
import { imageAttachmentTarget } from './images/image-projection.js';
import { ImageController, imageRpc, useImageState, type ImageStudioTab } from './images/image-controller.js';
import { NativeMessageImages } from './images/NativeMessageImages.js';
import { ImageStudioPage, imageStudioId } from './images/ImageStudioPage.js';
import { AppearancePanel } from './images/AppearancePanel.js';
import { installSessionSidebarTab } from './session/session-sidebar-tabs.js';
import { IMAGE_MARKER_GROUP } from '../shared/images/index.js';

function PresetLibraryPanel({
  resources,
  controller,
  imageController,
}: {
  resources: ResourceController;
  controller: Controller;
  imageController: ImageController;
}) {
  const imageState = useImageState(imageController);
  return (
    <ResourceLibrary
      kind="preset"
      controller={resources}
      sessionController={controller}
      extraMarkerGroups={imageState.settings?.enabled ? [IMAGE_MARKER_GROUP] : undefined}
    />
  );
}

function ImageStudioPanel({
  resources,
  imageController,
  ctx,
}: {
  resources: ResourceController;
  imageController: ImageController;
  ctx: Context;
}) {
  const state = useSyncExternalStore(resources.subscribe, resources.snapshot);
  const presetList = state.catalogs.preset;
  const worldbookList = state.catalogs.worldbook;
  useEffect(() => {
    const current = resources.snapshot();
    if (!current.catalogs.preset && !current.loading.has('preset')) void resources.load('preset');
    if (!current.catalogs.worldbook && !current.loading.has('worldbook')) void resources.load('worldbook');
  }, [resources]);
  return (
    <ImageStudioPage
      controller={imageController}
      presets={presetList}
      worldbooks={worldbookList}
      onOpenPresets={() => ctx.layout.selectPanel(presetsId)}
    />
  );
}

function NativeMessageIcons({
  controller,
  imageController,
  ctx,
  sessionId,
  messageId,
  useSession,
}: PropsRuntime<'conversation.chat.assistant-actions'> & {
  controller: Controller; imageController: ImageController; ctx: Context;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const nativeRunning = useSession(
    (session: SessionSnapshot) => session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0,
  );
  const current = state.current?.session.id === sessionId ? state.current : null;
  const message = current?.messages.find(item => item.id === messageId);
  if (!message || !controller.owns(sessionId)) return null;
  return (
    <MessageActionIcons
      controller={controller}
      imageController={imageController}
      sessionId={sessionId}
      message={message}
      nativeRunning={nativeRunning}
      ctx={ctx}
    />
  );
}


function installImageAttachments(ctx: Context, controller: Controller, imageController: ImageController): void {
  const name = 'conversation.chat.message.images';
  ctx.slots.inject(name, () => {
    let installed: { entry: StoredEntry; original: unknown; component: unknown } | null = null;
    const refresh = (owner = ctx) => {
      if (!owner.get('slots') || !owner.slots.spec(name)) return;
      const priority = Math.max(0, ...owner.slots.entries(name).map(entry => entry.options.priority ?? 0)) + 1;
      owner.slots.register({ name, priority }, () => null)();
    };
    const reconcile = () => {
      const entry = ctx.slots.entriesOfSlot(name)[0];
      if (installed?.entry === entry) return;
      if (installed && installed.entry.component === installed.component) installed.entry.component = installed.original;
      installed = null;
      if (!entry) return;
      const Original = entry.component as ComponentType<MessageImagesProps>;
      const Component = (props: MessageImagesProps) =>
        props.images.some(image => 'attachment' in image && imageAttachmentTarget(image.attachment))
          ? <NativeMessageImages {...props} Original={Original} controller={controller} imageController={imageController} />
          : <Original {...props} />;
      entry.component = Component;
      installed = { entry, original: Original, component: Component };
      refresh();
    };
    const unsubscribe = ctx.slots.subscribe(name, reconcile);
    reconcile();
    return () => {
      unsubscribe();
      if (installed && installed.entry.component === installed.component) {
        installed.entry.component = installed.original;
        refresh(ctx[Context.root]);
      }
      installed = null;
    };
  });
}

export const inject = ['slots', 'connection', 'sessions', 'uiWorkspace', 'uiConversation', 'conversation', 'layout'];

export function apply(ctx: Context): void {
  const regexController = new RegexManagerController();
  const controller = new Controller(
    async (id, shouldOpen) => {
      const { sessionId } = await rpc('nativeOpen', { sessionId: id });
      await ctx.sessions.refresh();
      if (!shouldOpen || shouldOpen()) ctx.uiWorkspace.openSession(sessionId as SessionId);
      return sessionId;
    },
    async id => {
      const session = ctx.sessions.binding(id as SessionId)?.session;
      if (!session) throw new Error('聊天尚未连接，无法停止');
      const result = await session.cancel();
      if (!result.ok) throw new Error(result.error.message);
    },
    id => {
      const session = ctx.sessions.binding(id as SessionId)?.session.getSnapshot();
      return !!session && (session.running || session.awaitingFirstTurn || session.pendingSubmissions.length > 0);
    },
  );
  const imageController = new ImageController(imageRpc);
  ctx.effect(() => installNativePromptRecovery(ctx.get('connection') as ConnectionHandle, id => controller.owns(id)));
  const runtimeDisposer = configureMessageRuntime(controller, {
    getInput: id => {
      const binding = ctx.sessions.binding(id as SessionId);
      if (!binding) throw new Error('聊天尚未连接');
      return ctx.conversation.input.for(binding.ctx).state.getSnapshot().draft;
    },
    setInput: (id, text) => {
      const binding = ctx.sessions.binding(id as SessionId);
      if (!binding) throw new Error('聊天尚未连接');
      ctx.conversation.input.for(binding.ctx).setDraft(text);
    },
    submit: id => {
      const binding = ctx.sessions.binding(id as SessionId);
      if (!binding) throw new Error('聊天尚未连接');
      ctx.conversation.input.for(binding.ctx).submit();
    },
    generate: async (id, config) => {
      const current = controller.snapshot().current;
      if (!current || current.session.id !== id) throw new Error('聊天已切换');
      const text =
        typeof config.user_input === 'string'
          ? config.user_input
          : typeof config.prompt === 'string'
            ? config.prompt
            : undefined;
      if (text === undefined) throw new Error('generate 需要 user_input；使用 /trigger 可发送输入框中的内容');
      return controller.generateInput(id, text, {
        isMobile: window.innerWidth < 900,
        firstDisplayedMessageId: current.messages[0]?.id ?? null,
        inputText: text,
      });
    },
  });
  const resources = new ResourceController({ rpc, onDelete: () => controller.load() });
  const sessionPanelRequests = new EventTarget();
  const openImageStudio = (tab?: ImageStudioTab) => {
    if (tab) imageController.setStudioTab(tab);
    ctx.layout.selectPanel(imageStudioId);
  };
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register({ name: 'settings.section', id: 'dsh-airp:settings', label: 'AIRP', order: 50 }, props => (
      <AirpSettings
        {...props}
        controller={controller}
        imageController={imageController}
        onOpenImageStudio={() => openImageStudio('settings')}
      />
    )),
  );
  ctx.slots.inject('settings.section.icon', () =>
    ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-airp:settings' }, ({ size }) => (
      <IconSlidersTwoOutlineRegular size={size} />
    )),
  );
  const openWorldbook = async (id?: string) => {
    await resources.open('worldbook', id);
    ctx.layout.selectPanel(worldbooksId);
  };
  const openPreset = async (id: string) => {
    await resources.open('preset', id);
    ctx.layout.selectPanel(presetsId);
  };
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: worldbooksId }, () => (
      <ResourceLibrary kind="worldbook" controller={resources} sessionController={controller} />
    )),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: worldbooksId, label: '世界书', order: 31 }, () => (
      <IconGlobeOutlineRegular size={16} />
    )),
  );
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: presetsId }, () => (
      <PresetLibraryPanel resources={resources} controller={controller} imageController={imageController} />
    )),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: presetsId, label: '预设', order: 32 }, () => (
      <IconAgentPresetOutlineRegular size={16} />
    )),
  );
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: regexManagerId }, () => (
      <RegexManager controller={regexController} sessionController={controller} />
    )),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: regexManagerId, label: '正则管理', order: 33 }, () => (
      <IconCodeOutlineRegular size={16} />
    )),
  );
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: landingId }, () => (
      <AirpLanding controller={controller} resources={resources} />
    )),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: landingId, label: '角色库', order: 30 }, () => (
      <IconUsersOutlineRegular size={16} />
    )),
  );
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: imageStudioId }, () => (
      <ImageStudioPanel resources={resources} imageController={imageController} ctx={ctx} />
    )),
  );
  installImageAttachments(ctx, controller, imageController);
  ctx.effect(() => {
    let disposeEnabledSurfaces: (() => void) | undefined;
    const syncImageModule = () => {
      const enabled = Boolean(imageController.snapshot().settings?.enabled);
      if (enabled && !disposeEnabledSurfaces) {
        const disposeSidebar = ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: imageStudioId, label: '剧情配图', order: 34 }, () => (
            <IconSparkleRegular size={16} />
          )),
        );
        const disposeAppearanceTab = installSessionSidebarTab(ctx, {
          id: 'dsh-airp/appearance',
          kind: 'dsh-airp-appearance',
          title: '配图形象',
          order: 28,
          icon: IconUserOutlineRegular,
          description: '查看并调整当前对话中用于生图的角色形象与换装变化',
          body: ({ sessionId }) => (
            <AppearancePanel
              controller={imageController}
              sessionController={controller}
              sessionId={sessionId}
              onOpenGlobalStudio={() => openImageStudio('appearances')}
            />
          ),
        });
        disposeEnabledSurfaces = () => {
          disposeSidebar();
          disposeAppearanceTab();
        };
      } else if (!enabled && disposeEnabledSurfaces) {
        disposeEnabledSurfaces();
        disposeEnabledSurfaces = undefined;
        if (ctx.layout.panelInfo.getSnapshot().activePanelId === imageStudioId) {
          ctx.layout.selectPanel(null);
        }
      }
    };
    const unsubscribe = imageController.subscribe(syncImageModule);
    syncImageModule();
    return () => {
      unsubscribe();
      disposeEnabledSurfaces?.();
    };
  });
  installNativeProjection(ctx, controller, imageController);
  installStatusBarSidebarTab(ctx, controller);
  installSessionResourceTabs(ctx, controller, resources, { preset: openPreset, worldbook: openWorldbook });
  ctx.on('connection/reset', () => {
    void controller.reconnect();
    void imageController.loadSettings().catch(() => {});
    void imageController.refreshRuntime();
  });
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.plugin = 'dsh-airp';
    style.dataset.pluginCss = 'dsh-airp/native';
    style.textContent = styles;
    document.head.append(style);
    void controller.load();
    void imageController.loadSettings().catch(() => {});
    void imageController.refreshRuntime();
    return () => {
      runtimeDisposer();
      regexController.dispose();
      resources.dispose();
      controller.dispose();
      imageController.dispose();
      style.remove();
      if (
        [landingId, worldbooksId, presetsId, regexManagerId, imageStudioId].includes(
          ctx.layout.panelInfo.getSnapshot().activePanelId!,
        )
      )
        ctx.layout.selectPanel(null);
    };
  });
  ctx.slots.inject('conversation.session.header.utilities', () =>
    ctx.slots.register({ name: 'conversation.session.header.utilities', id: 'dsh-airp:session', order: 20 }, props => (
      <NativeSessionActions {...props} controller={controller} ctx={ctx} sessionPanelRequests={sessionPanelRequests} />
    )),
  );
  ctx.slots.inject('conversation.session.header.views.actions', () =>
    ctx.slots.register({ name: 'conversation.session.header.views.actions', id: AIRP_VIEW_ACTIONS_ID, order: 20 }, props => (
      <NativeSessionMenuEntries {...props} controller={controller} ctx={ctx} sessionPanelRequests={sessionPanelRequests} />
    )),
  );
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register({ name: 'conversation.input.dock', id: 'dsh-airp:story', order: 20 }, props => (
      <NativeStoryDock {...props} controller={controller} ctx={ctx} openWorldbook={openWorldbook} />
    )),
  );
  ctx.slots.inject('conversation.chat.assistant-actions', () =>
    ctx.slots.register({ name: 'conversation.chat.assistant-actions', id: 'dsh-airp:message', order: 20 }, props => (
      <NativeMessageIcons {...props} controller={controller} imageController={imageController} ctx={ctx} />
    )),
  );
}
