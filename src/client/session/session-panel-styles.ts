export const sessionPanelStyles = `
[data-window-drag]:has([data-conversation-tabs]) .airp-session-menu-trigger {
  display: none;
}
.airp-session-modal {
  width: min(1040px, 100%);
  height: min(800px, 100%);
  max-height: 100%;
  padding-bottom: 0;
  gap: 0;
}
.airp-session-modal-content {
  flex: 1;
  min-height: 0;
}
.airp-session-modal-content > div:last-child {
  flex: 1;
  min-height: 0;
  min-width: 0;
  margin-top: 4px;
  padding: 0 24px 24px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.airp-session-panel {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 2px 4px 4px 0;
  font-size: 14px;
  line-height: 22px;
}
.airp-session-variables .airp-variable-toolbar {
  flex-wrap: wrap;
  gap: 8px;
}
.airp-session-variables .airp-variable-picker {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.airp-session-variables .airp-variable-picker-label {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.airp-session-variables .airp-variable-picker .airp-select-wrap,
.airp-session-variables .airp-variable-picker .airp-select-trigger {
  width: 100%;
}
.airp-session-variables .airp-variable-notice {
  margin: 0 0 12px;
}
.airp-session-panel :is(h3, h4) {
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  margin: 0;
}
.airp-session-panel p {
  margin: 0;
}
.airp-session-panel label:not(:has(input[type="checkbox"])) {
  margin: 0;
}
.airp-session-panel :is(input, textarea, select) {
  font-size: 14px;
  line-height: 22px;
}
.airp-session-panel textarea {
  min-height: 112px;
  resize: vertical;
}
.airp-session-panel pre {
  font-family: var(--ds-font-family-code);
  font-size: 13px;
  line-height: 21px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0;
}
.airp-session-panel :is(button, select, textarea, input):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
@media (max-width: 600px) {
  [role="presentation"]:has(> .airp-session-modal) {
    padding: max(8px, env(safe-area-inset-top), var(--dsh-frame-overlay-top, 0px))
      max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom))
      max(8px, env(safe-area-inset-left));
  }
  .airp-session-modal-content > div:last-child {
    padding: 0 14px 16px;
  }
  .airp-session-panel :is(input, textarea, select) {
    font-size: 16px;
  }
  .airp-session-modal {
    height: 100%;
  }
}
@media (pointer: coarse) {
  .airp-session-modal button,
  .airp-session-panel :is(input, select, [role="tab"]) {
    min-height: 44px;
  }
  .airp-session-panel :is(input, textarea, select) {
    font-size: 16px;
  }
}
`;
