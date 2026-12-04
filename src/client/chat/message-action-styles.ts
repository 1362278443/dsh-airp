export const messageActionStyles = `
.airp-flow-item {
  min-width: 0;
}
.airp-flow-item[data-chat-flow-kind="assistant-step"] {
  --dsh-chat-flow-gap: 12px;
}
.airp-message-interaction {
  min-width: 0;
  max-width: 100%;
  width: 100%;
}
.airp-message-content {
  min-width: 0;
  max-width: 100%;
}
.airp-native-message-tail {
  min-width: 0;
  max-width: 100%;
}
.airp-native-message-tail [data-clock] {
  height: auto;
  min-height: 28px;
  flex-wrap: wrap;
  row-gap: 4px;
}
.airp-native-message-tail[data-airp-last-assistant] [data-actions-reveal='hover'] [data-clock] {
  opacity: 1;
}
.airp-message-swipe {
  touch-action: pan-y pinch-zoom;
  transition: transform var(--airp-dur-fast, 120ms) var(--airp-ease-out, ease-out);
}
.airp-message-swipe[data-swiping] {
  transition: none;
  will-change: transform;
}
.airp-message-action-icon {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
  transition:
    background var(--airp-dur-fast, 120ms) var(--airp-ease-out, cubic-bezier(0.22, 1, 0.36, 1)),
    color var(--airp-dur-fast, 120ms) var(--airp-ease-out, cubic-bezier(0.22, 1, 0.36, 1));
}
.airp-message-action-icon:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.airp-message-action-icon:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.airp-message-action-icon:disabled {
  opacity: 0.4;
  cursor: default;
}
.airp-message-operation-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
}
.airp-message-candidate-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}
.airp-frame-viewport {
  position: relative;
}
.airp-frame-loading {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.airp-frame-document {
  visibility: hidden;
  opacity: 0;
}
.airp-frame-viewport[data-ready] > .airp-frame-document {
  visibility: visible;
  opacity: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .airp-frame-viewport[data-animate][data-ready] {
    overflow: clip;
    transition: height var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, ease-in-out);
  }
  .airp-frame-viewport[data-animate][data-ready] > .airp-frame-document {
    transition: opacity var(--ds-transition-duration, 180ms) var(--ds-ease-in-out, ease-in-out);
  }
}
.airp-message-render-error pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
}
.airp-message-candidate-index {
  min-width: 38px;
  text-align: center;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.airp-message-editor {
  width: 100%;
  min-width: 0;
}
.airp-message-editor > textarea {
  min-height: 120px;
  padding: 10px 12px;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 14px;
  line-height: 22px;
}
.airp-message-editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.airp-message-confirm {
  width: min(460px, calc(100vw - 24px));
}
.airp-message-confirm p {
  font-size: 14px;
  line-height: 22px;
}
@media (pointer: coarse) {
  .airp-message-action-icon {
    width: 44px;
    height: 44px;
    min-width: 44px;
    min-height: 44px;
  }
  .airp-message-editor > textarea {
    font-size: 16px;
  }
  .airp-message-editor-actions button {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .airp-message-swipe,
  .airp-message-action-icon {
    transform: none !important;
    transition: none;
  }
}
`;
