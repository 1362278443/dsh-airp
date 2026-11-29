import { useMemo, useSyncExternalStore } from 'react';
import type { RpcOperations } from '../../shared/core/protocol.js';

export type EditDraft = { text: string; expectedRevision: number };
export type Confirmation = { kind: 'rollback'; input: RpcOperations['rollbackTo']['request'] };
export interface MessageInteractionState {
  draft: EditDraft | null;
  confirmation: Confirmation | null;
  pending: boolean;
}
type Patch = Partial<MessageInteractionState>;
type Entry = { state: MessageInteractionState; references: number; listeners: Set<() => void> };
const empty: MessageInteractionState = { draft: null, confirmation: null, pending: false };
const entries = new Map<string, Entry>();

function publish(entry: Entry, patch: Patch) {
  entry.state = { ...entry.state, ...patch };
  for (const listener of entry.listeners) listener();
}

export function useMessageInteractionState(sessionId: string, messageId: string) {
  const binding = useMemo(() => {
    const key = JSON.stringify([sessionId, messageId]);
    const active = (entry: Entry) => entry.references > 0 && entries.get(key) === entry;
    const snapshot = () => entries.get(key)?.state ?? empty;
    const subscribe = (listener: () => void) => {
      let entry = entries.get(key);
      if (!entry) {
        entry = { state: empty, references: 0, listeners: new Set() };
        entries.set(key, entry);
      }
      const retained = entry;
      retained.references++;
      retained.listeners.add(listener);
      return () => {
        retained.listeners.delete(listener);
        retained.references--;
        if (retained.references === 0)
          queueMicrotask(() => {
            // A native content/actions handoff or StrictMode remount may retain it again in this commit.
            if (retained.references !== 0 || entries.get(key) !== retained) return;
            entries.delete(key);
            retained.state = empty;
            retained.listeners.clear();
          });
      };
    };
    const update = (patch: Patch) => {
      const entry = entries.get(key);
      if (entry && active(entry)) publish(entry, patch);
    };
    const beginRequest = () => {
      const entry = entries.get(key);
      if (!entry || !active(entry) || entry.state.pending) return null;
      publish(entry, { pending: true });
      // The captured entry cannot write into a new interaction after this message unmounts.
      return (patch: Patch) => {
        if (active(entry)) publish(entry, patch);
      };
    };
    return { snapshot, subscribe, update, beginRequest };
  }, [sessionId, messageId]);
  const state = useSyncExternalStore(binding.subscribe, binding.snapshot);
  return { ...binding, state };
}
