export const messageActionStyles = `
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
.airp-opening-actions [data-clock] {
  height: auto;
  min-height: 28px;
  flex-wrap: wrap;
  row-gap: 4px;
}
.airp-message-swipe {
  touch-action: pan-y pinch-zoom;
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
`;
