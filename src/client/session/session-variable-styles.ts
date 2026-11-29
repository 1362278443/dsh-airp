export const variableStyles = `
.airp-session-variables {
  min-width: 0;
  max-width: 100%;
  font-size: 14px;
  line-height: 22px;
  container-type: inline-size;
}
.airp-variable-toolbar {
  display: flex;
  align-items: center;
  margin-bottom: 12px;
}
.airp-variable-toolbar > [role="tablist"] {
  width: min(480px, 100%);
}
.airp-session-variables .airp-variable-hint,
.airp-variable-hint {
  margin: 8px 0 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-variable-target {
  display: flex;
  align-items: end;
  gap: 12px;
  flex-wrap: wrap;
  margin: 16px 0;
}
.airp-variable-target > label,
.airp-variable-picker {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 6px;
  min-width: 160px;
  margin: 0;
}
.airp-variable-picker-label {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-variable-picker .airp-select-trigger,
.airp-variable-target select {
  width: 100%;
  height: 36px;
}
.airp-variable-notice {
  margin: 8px 0 12px;
}
.airp-variable-tree-manager {
  min-width: 0;
  max-width: 100%;
}
.airp-variable-tree.airp-ntree {
  display: flex;
  flex-direction: column;
  height: 440px;
  min-height: 260px;
  max-height: 60vh;
  min-width: 0;
  max-width: 100%;
  border: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}
.airp-ntree-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-ntree-search {
  flex: 1 1 140px;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.airp-ntree-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.airp-ntree-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 6px 0;
  font-family: var(--ds-font-family-code);
  font-size: 13px;
  line-height: 22px;
}
.airp-ntree-empty {
  margin: 24px 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  font-size: 13px;
}
.airp-ntree-node {
  outline: none;
}
.airp-ntree-node.airp-tree-invalid > .airp-ntree-row {
  box-shadow: inset 3px 0 var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent);
}
.airp-ntree-node.is-selected > .airp-ntree-row {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-ntree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 2px 10px 2px 8px;
  cursor: default;
}
.airp-ntree-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-ntree-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  flex: none;
}
.airp-ntree-spacer {
  display: inline-block;
  width: 20px;
  flex: none;
}
.airp-ntree-key {
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.airp-ntree-key.is-index {
  color: var(--dsw-alias-label-secondary);
}
.airp-ntree-sep {
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}
.airp-ntree-meta {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}
.airp-ntree-value {
  flex: 1;
  min-width: 0;
  padding: 1px 4px;
  border-radius: 4px;
  overflow-wrap: anywhere;
  cursor: text;
}
.airp-ntree-value.is-readonly {
  cursor: default;
  color: var(--dsw-alias-label-secondary);
}
.airp-ntree-val--number,
.airp-ntree-val--boolean {
  color: var(--dsw-alias-state-business-primary);
}
.airp-ntree-val--null {
  color: var(--dsw-alias-label-tertiary);
  font-style: italic;
}
.airp-ntree-edit,
.airp-ntree-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.airp-ntree-add-row {
  padding: 6px 10px;
  background: var(--dsw-alias-bg-layer-2);
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-ntree-input,
.airp-ntree-select {
  flex: 1;
  min-width: 60px;
  height: 26px;
  padding: 0 6px;
  border: var(--airp-hairline) solid var(--dsw-alias-state-business-primary);
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
}
.airp-ntree-add-key {
  flex: 0 1 140px;
}
.airp-ntree-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex: none;
  opacity: 0.7;
}
.airp-ntree-row:hover .airp-ntree-actions,
.airp-ntree-node.is-selected > .airp-ntree-row .airp-ntree-actions,
.airp-ntree-actions:focus-within {
  opacity: 1;
}
.airp-ntree-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
.airp-ntree-act:hover {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
.airp-ntree-act--danger:hover {
  color: var(--dsw-alias-state-error-primary);
}
.airp-variable-feedback {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-variable-failures {
  padding: 0;
  margin: 12px 0;
  list-style: none;
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-variable-failures > li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 12px 0;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-variable-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-variable-error-path {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--dsw-alias-state-error-primary);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.airp-variable-failures .airp-variable-hint {
  margin: 0;
}
.airp-session-variables :is(button, input, textarea, select, [contenteditable]):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
@container (max-width: 520px) {
  .airp-variable-toolbar [role="tab"] {
    font-size: 13px;
    min-width: 0;
    padding: 0 6px;
  }
  .airp-variable-target > label {
    flex-basis: 100%;
  }
  .airp-variable-target select {
    font-size: 16px;
  }
  .airp-variable-tree.airp-ntree {
    height: 380px;
  }
  .airp-variable-feedback {
    gap: 8px;
  }
}
.airp-ntree-chevron {
  transform: rotate(-90deg);
  transition: transform var(--airp-dur-base) var(--airp-ease-out);
}
.airp-ntree-toggle[aria-expanded="true"] .airp-ntree-chevron {
  transform: rotate(0deg);
}
.airp-ntree-value:not(.is-readonly) {
  cursor: text;
  border-radius: var(--dsw-radius-xs);
  padding: 1px 4px;
  margin: -1px -4px;
  transition: background var(--airp-dur-fast) var(--airp-ease-out);
}
@media (hover: hover) {
  .airp-ntree-value:not(.is-readonly):hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
@media (pointer: coarse) {
  .airp-session-variables :is(button, select),
  .airp-ntree-row {
    min-height: 44px;
  }
  .airp-ntree-search,
  .airp-ntree-input {
    min-height: 40px;
    font-size: 16px;
  }
  .airp-ntree-actions {
    opacity: 1;
  }
  .airp-ntree-act,
  .airp-ntree-toggle {
    min-width: 44px;
    height: 44px;
  }
}
`;
