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
import type {} from '@deepseek-ai/dsh-credentials';
import type {} from '@deepseek-ai/dsh-attachment';
import { ImageService } from './host/images/service.js';
import type { CompileResult } from './shared/core/compat.js';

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
  let images: ImageService;
  let native: HostNativeBridge;
  const generation = new Generation(storage, runner, models, sessions, (sessionId, messageId, candidateId) => images.onCandidateSettled(sessionId, messageId, candidateId), sessionId => images.foregroundDynamicMarkers(sessionId));
  const attachments = ctx.get('attachments');
  images = new ImageService(storage, {
    completeAuxiliary: input => models.completeAuxiliary(input),
    compilePrompt: (input, stamp, signal) => runner.run<CompileResult>('compile', input, stamp, signal),
    resolveBudget: async (selection, signal) => {
      const info = await models.validate(selection, signal);
      return { contextTokens: info.context?.contextWindow ?? 128_000, outputTokens: 0 };
    },
    listAvailableModels: () => models.listAvailableModels(),
    defaultSelection: () => models.defaultSelection(),
    credentials: ctx.get('credentials'),
    ...(attachments ? { saveAttachmentImage: input => attachments.saveImage(input) } : {}),
    onSessionMutated: sessionId => native.sync(sessionId),
  });
  native = new HostNativeBridge(ctx, storage, sessions, generation, images);
  const routes = new Routes(ctx, storage, assets, sessions, generation, native, previewRunner, images);
  try {
    await assets.ensureDefaults();
    await native.register();
    await images.initialize();
    routes.register();
  } catch (error) {
    await routes.close();
    await images.close();
    await previewRunner.close();
    await runner.close();
    storage.close();
    throw error;
  }
  ctx.effect(() => async () => {
    await routes.close();
    await images.close();
    await previewRunner.close();
    await runner.close();
    storage.close();
  });
}
