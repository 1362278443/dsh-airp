import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-agent-default-model';
import { Storage } from './host/storage/storage.js';
import { AssetService } from './host/assets/assets.js';
import { CompatRunner } from './host/runtime/compat-runner.js';
import { Sessions } from './host/runtime/sessions.js';
import { Generation } from './host/generation/generation.js';
import { ModelBridge } from './host/generation/model-bridge.js';
import { Routes } from './host/bridge/routes.js';
import { HostNativeBridge } from './host/bridge/native-bridge.js';

export const inject = [
  'connection',
  'llm',
  'agentDefaultModel',
  'agents',
  'sessions',
  'sessionController',
  'sessionQuery',
  'agentPresets',
  'workspaceRegistry',
  'tools',
];

export async function apply(ctx: Context): Promise<void> {
  const runner = new CompatRunner();
  const previewRunner = new CompatRunner();
  let storage: Storage;
  try {
    storage = await Storage.open(undefined, runner);
  } catch (error) {
    await previewRunner.close();
    await runner.close();
    throw error;
  }
  const assets = new AssetService(storage, previewRunner);
  const models = new ModelBridge(ctx);
  const sessions = new Sessions(storage, assets, runner, models);
  const generation = new Generation(storage, runner, models, sessions);
  const native = new HostNativeBridge(ctx, storage, sessions, generation);
  const routes = new Routes(ctx, storage, assets, sessions, generation, native, previewRunner);
  try {
    await assets.ensureDefaults();
    await native.register();
    routes.register();
  } catch (error) {
    await routes.close();
    await previewRunner.close();
    await runner.close();
    storage.close();
    throw error;
  }
  ctx.effect(() => async () => {
    await routes.close();
    await previewRunner.close();
    await runner.close();
    storage.close();
  });
}
