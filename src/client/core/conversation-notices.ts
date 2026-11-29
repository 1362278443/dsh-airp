export interface ConversationNotice {
  id: number;
  text: string;
  reload: boolean;
}
export interface NoticeSnapshot {
  notice: ConversationNotice | null;
  details: readonly string[];
}
export class ConversationNotices {
  private state: NoticeSnapshot = { notice: null, details: [] };
  private sessionId: string | null = null;
  private sequence = 0;
  private warnings = new Map<string, Set<string>>();
  private details = new Map<string, readonly string[]>();
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = () => this.state;
  private publish(state: NoticeSnapshot): void {
    this.state = state;
    if (this.sessionId) this.details.set(this.sessionId, state.details);
    for (const listener of this.listeners) listener();
  }
  select(sessionId: string | null): void {
    if (sessionId === this.sessionId) return;
    this.sessionId = sessionId;
    this.publish({ notice: null, details: sessionId ? (this.details.get(sessionId) ?? []) : [] });
  }
  record(reason: string): void {
    if (reason && !this.state.details.includes(reason))
      this.publish({ ...this.state, details: [...this.state.details, reason] });
  }
  notify(text: string, reason?: unknown, reload = false): void {
    const detail = reason instanceof Error ? reason.message : reason === undefined ? '' : String(reason);
    const details =
      detail && !this.state.details.includes(detail) ? [...this.state.details, detail] : this.state.details;
    this.publish({ notice: { id: ++this.sequence, text, reload }, details });
  }
  dismiss(id: number): void {
    if (this.state.notice?.id === id) this.publish({ ...this.state, notice: null });
  }
  beginGeneration(): void {
    this.publish({ notice: null, details: [] });
  }
  generationTerminal(status: 'cancelled' | 'error', saved: boolean, reason?: string, nativeFailure = false): void {
    if (nativeFailure && reason) {
      this.record(reason);
      return;
    }
    this.notify(
      status === 'cancelled'
        ? saved
          ? '生成已取消，已保存完成的内容。'
          : '生成已取消。'
        : saved
          ? '生成已停止，已保存完成的内容，可查看原因。'
          : '这次没能生成，可以查看原因后再试。',
      reason,
      status === 'error',
    );
  }
  observeWarnings(warnings: readonly string[]): void {
    if (!this.sessionId) return;
    const seen = this.warnings.get(this.sessionId);
    const fresh = seen ? warnings.filter(warning => !seen.has(warning)) : [];
    this.warnings.set(this.sessionId, new Set([...(seen ?? []), ...warnings]));
    const details = [...new Set([...this.state.details, ...warnings])];
    if (details.length !== this.state.details.length) this.publish({ ...this.state, details });
    if (fresh.length)
      this.notify(
        fresh.some(warning => warning.includes('历史状态'))
          ? '文字已回退，但这段历史没有变量记录。'
          : '部分内容未能完整处理，可查看原因。',
      );
  }
}
