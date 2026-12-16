import { Context } from '@deepseek-ai/cordis';
import { AgentRegistry, type Agent } from '@deepseek-ai/dsh-agent';
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop';
import { SessionId } from '@deepseek-ai/dsh-session';
import { SessionStore } from '@deepseek-ai/dsh-session-store';
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection';
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt';
import { ToolsService } from '@deepseek-ai/dsh-tools';
import { NativeToolRegistry } from '@deepseek-ai/dsh-tool-registry-native';
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit';
import { dshHomePath } from '@deepseek-ai/dsh-home-paths';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Storage } from '../../src/host/storage/storage.js';
import { AssetService } from '../../src/host/assets/assets.js';
import { CompatRunner } from '../../src/host/runtime/compat-runner.js';
import { Sessions } from '../../src/host/runtime/sessions.js';
import { ModelBridge } from '../../src/host/generation/model-bridge.js';
import { Generation } from '../../src/host/generation/generation.js';
import { HostNativeBridge } from '../../src/host/bridge/native-bridge.js';
import type { SessionView } from '../../src/shared/core/protocol.js';

export interface NativeGenerationFixture {
  ctx: Context;
  agent: Agent;
  bridge: HostNativeBridge;
  generation: Generation;
  storage: Storage;
  sessions: Sessions;
  runner: CompatRunner;
  requests: GenerateOptions[];
  view: SessionView;
  close(): Promise<void>;
}

export async function nativeGeneration(provider: (options: GenerateOptions, index: number) => AsyncIterable<StreamChunk>, runner = new CompatRunner(), { registerBridge = true } = {}): Promise<NativeGenerationFixture> {
  const root = await mkdtemp(join(tmpdir(), 'airp-native-tools-'));
  const priorDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  const storage = await Storage.open(root), assets = new AssetService(storage), ctx = new Context();
  const requests: GenerateOptions[] = [];
  const selection = { provider: 'fixture', model: 'native-model' };
  const stream = (options: GenerateOptions): AsyncIterable<StreamChunk> => ctx.waterfall('llm/stream', options, () => {
    requests.push(options);
    return provider(options, requests.length);
  });
  ctx.provide('llm', {
    stream,
    prepareCall: async (config: object) => ({ config: { ...config, maxTokens: 700 }, context: { contextWindow: 8192 }, adapterDefaults: {}, stream }),
    resolveModelInfo: async () => ({ context: { contextWindow: 8192 } }),
  });
  ctx.provide('agentDefaultModel', { currentSelection: () => selection });
  new MemorySessionDataService(ctx);
  for (const [plugin, config] of [[SessionStore], [SessionProjectionRegistry], [AgentRegistry], [SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false }], [ToolsService], [AgentLoop, { maxParallelToolCalls: 10 }]] as const) await ctx.plugin(plugin as never, config).await();
  ctx.tools.setRoot(new NativeToolRegistry());
  // This unrelated host tool must never become callable in an AIRP turn.
  ctx.tools.register({ name: 'host_shell', description: 'Host programming', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object', properties: {} }, render: () => [] }, execute: async () => { throw Error('host programming tool executed'); } });
  const models = new ModelBridge(ctx), sessions = new Sessions(storage, assets, runner, models), generation = new Generation(storage, runner, models, sessions);
  await assets.ensureDefaults();
  const imported = await assets.importAsset('character', new TextEncoder().encode(JSON.stringify({ name: 'Mira', first_mes: '', extensions: { dsh_airp: { state: { formatVersion: 1, schema: { type: 'object', properties: { affinity: { type: 'number' }, nullable: { type: ['string', 'null'] } }, required: ['affinity', 'nullable'], additionalProperties: false }, initialValues: { affinity: 20, nullable: null } } } } })), 'json');
  const view = await sessions.createSession({ characterId: imported.assets[0].id });
  const handle = await ctx.agents.create({ sessionId: SessionId(view.session.id), meta: { agentPreset: 'dsh-airp', cwd: join(dshHomePath('airp'), 'characters', imported.assets[0].id) }, agentOptions: { ...selection, maxTokens: 700 } });
  const agent = handle.agent;
  ctx.provide('sessionQuery', { observeSession: async () => ({ projections: { values: { modelSelection: { next: selection } } }, [Symbol.dispose]() {} }), readSession: async () => ({ events: agent.session.snapshotEvents() }), readTitle: async () => 'Mira' });
  ctx.provide('sessionController', { rename: async () => {}, create: async () => {}, resolveAgent: async () => ({ agent }) });
  ctx.provide('agentPresets', { register: async () => () => {} });
  ctx.provide('workspaceRegistry', { list: () => [], create: async () => ({ title: 'Mira', setTitle: async () => {} }) });
  // The test log is the persistence boundary; all tools and steps remain native.
  ctx.on('session/flush', () => {});
  const bridge = new HostNativeBridge(ctx, storage, sessions, generation);
  if (registerBridge) await bridge.register();
  return { ctx, agent, bridge, generation, storage, sessions, runner, requests, view, close: async () => { await bridge.close(); await handle.dispose(); await ctx.fiber.dispose(); await runner.close(); storage.close(); if (priorDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = priorDshHome; await rm(root, { recursive: true, force: true }); } };
}
