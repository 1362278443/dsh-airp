import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonObject, VariableRuntimeState } from '../../shared/core/model.js';
import type { BootstrapResult, CharacterVariablePreview, RpcOperations } from '../../shared/core/protocol.js';
import type { VariableDefinitionView } from '../../shared/variables/variable-definition-view.js';
import { rpc } from '../core/api.js';

export interface CharacterVariablePreviewState {
  result?: CharacterVariablePreview;
  loading: boolean;
  error: string;
  refresh(): void;
  commit(data: JsonObject, state: VariableRuntimeState, definition: VariableDefinitionView): void;
}

type PreviewRequest = RpcOperations['variables.previewCharacter']['request'];
interface PreviewSnapshot {
  key: string;
  dependencies?: string;
  result?: CharacterVariablePreview;
  loading: boolean;
  error: string;
}
interface PreviewFlight {
  key: string;
  dependencies: string;
  abort: AbortController;
}
interface DependencyFlight {
  abort: AbortController;
  force: boolean;
}

const draftIdentities = new WeakMap<object, number>();
let nextDraftIdentity = 0;
function inputKey(request: PreviewRequest): string {
  const identities = [request.data.data, request.data.bindings].map(value => {
    let identity = draftIdentities.get(value);
    if (identity === undefined) {
      identity = ++nextDraftIdentity;
      draftIdentities.set(value, identity);
    }
    return identity;
  });
  return JSON.stringify([request.id ?? null, request.name, ...identities]);
}
function dependencyKey(bootstrap: BootstrapResult): string {
  const assets = bootstrap.assets
    .filter(asset => asset.kind !== 'character')
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(asset => [asset.id, asset.kind, asset.name, asset.revision]);
  return JSON.stringify([
    assets,
    bootstrap.settings.revision,
    bootstrap.settings.contentHash,
    bootstrap.settings.data,
    bootstrap.globalsRevision,
  ]);
}

/** Source snapshots belong to one editor, not to a visible section or a checked rule test. */
export function useCharacterVariablePreview(request: PreviewRequest, active: boolean): CharacterVariablePreviewState {
  const key = useMemo(() => inputKey(request), [request.id, request.name, request.data]);
  const latest = useRef({ request, key, active });
  latest.current = { request, key, active: latest.current.active || active };
  const activated = latest.current.active;
  const [snapshot, setSnapshot] = useState<PreviewSnapshot>({ key: '', loading: false, error: '' });
  const cache = useRef(snapshot);
  const dependencies = useRef<string | undefined>(undefined);
  const previewFlight = useRef<PreviewFlight | undefined>(undefined);
  const dependencyFlight = useRef<DependencyFlight | undefined>(undefined);
  const mounted = useRef(true);
  const publish = useCallback((next: PreviewSnapshot) => {
    cache.current = next;
    setSnapshot(next);
  }, []);

  const load = useCallback(
    (force = false) => {
      const current = latest.current,
        sourceKey = dependencies.current;
      if (!mounted.current || !current.active || sourceKey === undefined) return;
      const pending = previewFlight.current;
      if (pending?.key === current.key && pending.dependencies === sourceKey) return;
      const previous = cache.current;
      if (!force && previous.key === current.key && previous.dependencies === sourceKey && !previous.loading) return;
      pending?.abort.abort();
      const flight: PreviewFlight = { key: current.key, dependencies: sourceKey, abort: new AbortController() };
      previewFlight.current = flight;
      publish({
        key: current.key,
        dependencies: sourceKey,
        result: previous.key === current.key ? previous.result : undefined,
        loading: true,
        error: '',
      });
      const isCurrent = () =>
        mounted.current &&
        previewFlight.current === flight &&
        latest.current.key === flight.key &&
        dependencies.current === flight.dependencies &&
        !flight.abort.signal.aborted;
      void rpc('variables.previewCharacter', current.request, flight.abort.signal).then(
        result => {
          if (!isCurrent()) return;
          previewFlight.current = undefined;
          publish({ key: flight.key, dependencies: flight.dependencies, result, loading: false, error: '' });
        },
        reason => {
          if (!isCurrent()) return;
          previewFlight.current = undefined;
          publish({
            key: flight.key,
            dependencies: flight.dependencies,
            result: cache.current.result,
            loading: false,
            error: reason instanceof Error ? reason.message : String(reason),
          });
        },
      );
    },
    [publish],
  );

  const checkDependencies = useCallback(
    (force = false) => {
      if (!mounted.current || !latest.current.active) return;
      const pending = dependencyFlight.current;
      if (pending) {
        pending.force ||= force;
        return;
      }
      const flight: DependencyFlight = { abort: new AbortController(), force };
      dependencyFlight.current = flight;
      const previous = cache.current;
      if (dependencies.current === undefined || previous.key !== latest.current.key)
        publish({
          key: latest.current.key,
          dependencies: dependencies.current,
          result: previous.key === latest.current.key ? previous.result : undefined,
          loading: true,
          error: '',
        });
      void rpc('bootstrap', {}, flight.abort.signal).then(
        bootstrap => {
          if (!mounted.current || dependencyFlight.current !== flight || flight.abort.signal.aborted) return;
          dependencyFlight.current = undefined;
          dependencies.current = dependencyKey(bootstrap);
          load(flight.force);
        },
        reason => {
          if (!mounted.current || dependencyFlight.current !== flight || flight.abort.signal.aborted) return;
          dependencyFlight.current = undefined;
          const current = cache.current;
          publish({
            key: latest.current.key,
            dependencies: dependencies.current,
            result: current.key === latest.current.key ? current.result : undefined,
            loading: previewFlight.current !== undefined,
            error: reason instanceof Error ? reason.message : String(reason),
          });
        },
      );
    },
    [load, publish],
  );

  const refresh = useCallback(() => checkDependencies(true), [checkDependencies]);
  const commit = useCallback(
    (data: JsonObject, state: VariableRuntimeState, definition: VariableDefinitionView) => {
      const current = latest.current;
      const next: PreviewRequest = { ...current.request, data: { ...current.request.data, data } };
      const nextKey = inputKey(next);
      latest.current = { ...current, request: next, key: nextKey };
      previewFlight.current?.abort.abort();
      previewFlight.current = undefined;
      dependencyFlight.current?.abort.abort();
      dependencyFlight.current = undefined;
      publish({
        key: nextKey,
        dependencies: dependencies.current,
        result: { state, definition, sources: cache.current.result?.sources ?? [] },
        loading: false,
        error: '',
      });
    },
    [publish],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      previewFlight.current?.abort.abort();
      previewFlight.current = undefined;
      dependencyFlight.current?.abort.abort();
      dependencyFlight.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (!activated) return;
    if (dependencies.current === undefined) checkDependencies();
    else load();
  }, [activated, key, checkDependencies, load]);
  useEffect(() => {
    const focus = () => checkDependencies();
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [checkDependencies]);

  const current = snapshot.key === key && snapshot.dependencies === dependencies.current;
  return {
    result: current ? snapshot.result : undefined,
    loading: activated && (!current || snapshot.loading),
    error: current ? snapshot.error : '',
    refresh,
    commit,
  };
}
