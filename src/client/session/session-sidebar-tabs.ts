import type { Context } from '@deepseek-ai/cordis';
import type { ComponentType } from 'react';

type SidebarTabProps = { sessionId: string };
interface SidebarTab {
  id: string;
  kind: string;
  title: string;
  order: number;
  guideId?: string;
  description: string;
  keepMounted?: boolean;
  icon?: ComponentType<{ size?: number; className?: string }>;
  body: ComponentType<SidebarTabProps>;
  tabTitle?: ComponentType<SidebarTabProps>;
}

interface SidebarRightTabRegistry {
  register(definition: {
    id: string;
    kind: string;
    keepMounted?: boolean;
    priority: 'extension';
    title: (address: string) => string;
    guide: readonly {
      id: string;
      order: number;
      title: () => string;
      description: () => string;
      icon?: SidebarTab['icon'];
    }[];
  }): () => void;
}

export function installSessionSidebarTab(ctx: Context, tab: SidebarTab): () => void {
  const fiber = ctx.inject(['sidebarRightTabs' as never], scope => {
    const registry = scope.get('sidebarRightTabs' as never) as SidebarRightTabRegistry | undefined;
    if (!registry) return;
    scope.effect(() => registry.register({
      id: tab.id,
      kind: tab.kind,
      keepMounted: tab.keepMounted,
      priority: 'extension',
      title: () => tab.title,
      guide: [{ id: tab.guideId ?? tab.kind, order: tab.order, title: () => tab.title, description: () => tab.description, icon: tab.icon }],
    }), `dsh-airp: ${tab.kind} right-sidebar tab`);
    const slots = scope.slots as unknown as {
      inject(name: string, factory: () => () => void): () => void;
      register(options: { name: string; key: string }, component: ComponentType<SidebarTabProps>): () => void;
    };
    const register = (name: string, component: ComponentType<SidebarTabProps>) =>
      scope.effect(() => slots.inject(name, () => slots.register({ name, key: tab.id }, component)), `dsh-airp: ${tab.kind} ${name}`);
    register('sidebar.right.pane.tab', tab.body);
    if (tab.tabTitle) register('sidebar.right.pane.tab.title', tab.tabTitle);
  });
  return () => {
    fiber.dispose();
  };
}

export function sessionSidebar(ctx: Context): { openTab(id: string): void } | undefined {
  return ctx.get('sidebarRight' as never) as { openTab(id: string): void } | undefined;
}
