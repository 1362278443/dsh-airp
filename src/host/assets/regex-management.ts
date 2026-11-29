import { ContractError, validateRegexRule } from '../../shared/core/model.js';
import type { JsonObject } from '../../shared/core/model.js';
import type { RegexCatalog, RegexSaveInput } from '../../shared/resources/regex-management.js';
import { characterRegexes, regexRuleView, writeCharacterRegexes } from '../../shared/resources/regex-management.js';
import { presetRegexes, writePresetRegexes } from '../../shared/preset/preset-edit.js';
import type { Storage } from '../storage/storage.js';

function readCatalog(storage: Storage): RegexCatalog {
  const settings = storage.getSettings();
  return {
    settings,
    sources: [
      {
        kind: 'global',
        id: 'global',
        name: '全局',
        revision: settings.revision,
        contentHash: settings.contentHash,
        rules: settings.data.globalRegex as unknown as JsonObject[],
      },
      ...(['preset', 'character'] as const).flatMap(kind =>
        storage.listAssets(kind).map(summary => {
          const asset = storage.getAsset(summary.id, kind);
          return {
            kind,
            id: asset.id,
            name: asset.name,
            revision: asset.revision,
            contentHash: asset.contentHash,
            rules: kind === 'preset' ? presetRegexes(asset.data) : characterRegexes(asset.data),
          };
        }),
      ),
    ],
  };
}
export async function regexCatalog(storage: Storage): Promise<RegexCatalog> {
  return storage.withResourceEditLock(async () => readCatalog(storage));
}
/** Preflight every edit before committing each independently locked file. */
export async function saveRegexes(storage: Storage, input: RegexSaveInput): Promise<RegexCatalog> {
  return storage.withResourceEditLock(async () => {
    const seen = new Set<string>();
    if (input.settings)
      storage.settingsFile.assertCurrent(input.settings.expectedRevision, input.settings.expectedContentHash);
    for (const patch of input.sources) {
      if (seen.has(patch.id)) throw new ContractError('来源重复');
      seen.add(patch.id);
      storage.getAsset(patch.id, patch.kind);
      storage.resourceFiles.assertCurrent(patch.id, patch.expectedRevision, patch.expectedContentHash);
    }
    if (input.settings) {
      const settings = storage.getSettings(),
        patch = input.settings;
      await storage.saveSettings(patch.expectedRevision, patch.expectedContentHash, {
        ...settings.data,
        globalRegex: patch.globalRegex.map(rule => validateRegexRule(regexRuleView(rule))),
        allowCharacterRegex: patch.allowCharacterRegex,
        allowPresetRegex: patch.allowPresetRegex,
      });
    }
    for (const patch of input.sources) {
      const asset = storage.getAsset(patch.id, patch.kind);
      const data =
        patch.kind === 'preset'
          ? writePresetRegexes(asset.data, patch.rules)
          : writeCharacterRegexes(asset.data, patch.rules);
      await storage.saveAsset(asset.id, patch.expectedRevision, patch.expectedContentHash, asset.name, {
        data,
        bindings: asset.bindings,
      });
    }
    return readCatalog(storage);
  });
}
