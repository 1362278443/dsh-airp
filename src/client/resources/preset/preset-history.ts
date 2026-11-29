import type { AssetData } from '../../../shared/core/model.js';
export interface PresetSnapshot {
  name: string;
  data: AssetData;
}
const serialized = (snapshot: PresetSnapshot) => JSON.stringify({ name: snapshot.name, data: snapshot.data });
/** Immutable snapshots share unchanged prompt/script objects. Only this draft owns the timeline. */
export class PresetHistory {
  private entries: PresetSnapshot[];
  private position = 0;
  private group: string | undefined;
  private baseline: string;
  constructor(initial: PresetSnapshot) {
    this.entries = [initial];
    this.baseline = serialized(initial);
  }
  get canUndo() {
    return this.position > 0;
  }
  get canRedo() {
    return this.position < this.entries.length - 1;
  }
  record(snapshot: PresetSnapshot, group?: string) {
    if (serialized(snapshot) === serialized(this.entries[this.position])) return;
    this.entries.splice(this.position + 1);
    if (group && group === this.group && this.position > 0) this.entries[this.position] = snapshot;
    else {
      this.entries.push(snapshot);
      this.position++;
      if (this.entries.length > 101) {
        this.entries.shift();
        this.position--;
      }
    }
    this.group = group;
  }
  breakGroup() {
    this.group = undefined;
  }
  undo(): PresetSnapshot | undefined {
    this.breakGroup();
    return this.canUndo ? this.entries[--this.position] : undefined;
  }
  redo(): PresetSnapshot | undefined {
    this.breakGroup();
    return this.canRedo ? this.entries[++this.position] : undefined;
  }
  saved(snapshot: PresetSnapshot) {
    this.baseline = serialized(snapshot);
    this.entries[this.position] = snapshot;
    this.breakGroup();
  }
  dirty(snapshot: PresetSnapshot) {
    return serialized(snapshot) !== this.baseline;
  }
}
