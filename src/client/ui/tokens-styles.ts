export const tokensStyles = `
:where([data-airp], .airp-modal) {
  --airp-accent: var(--dsw-alias-state-business-primary);
  --airp-muted: var(--dsw-alias-label-secondary);
  --airp-line: var(--dsw-alias-border-l3);
  --airp-hairline: var(--dsh-hairline-width, 0.5px);
  --airp-ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --airp-dur-fast: 120ms;
  --airp-dur-base: 180ms;
  --airp-modal-sm: 440px;
  --airp-modal-md: 640px;
  --airp-modal-lg: 880px;
  --airp-modal-xl: 1040px;
  --airp-scrim-bg: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 82%, transparent);
  --airp-scrim-hover: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, transparent);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif);
  font-size: 14px;
  line-height: 22px;
  min-width: 0;
}
:where([data-airp], .airp-modal) :is(button, input, select, textarea) {
  font-family: inherit;
}
:where([data-airp], .airp-modal) :is(button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])):focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.airp-modal-sm {
  width: min(var(--airp-modal-sm), calc(100vw - 24px));
}
.airp-modal-md {
  width: min(var(--airp-modal-md), calc(100vw - 24px));
}
.airp-modal-lg {
  width: min(var(--airp-modal-lg), calc(100vw - 24px));
}
.airp-modal-xl {
  width: min(var(--airp-modal-xl), calc(100vw - 24px));
}
.airp-modal-content {
  container-type: inline-size;
}
.airp-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
/* Collapsible smooth height/opacity container */
.airp-collapsible {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--airp-dur-base) var(--airp-ease-out),
    opacity var(--airp-dur-fast) ease;
}
.airp-collapsible[data-open="true"] {
  grid-template-rows: 1fr;
  opacity: 1;
}
.airp-collapsible-inner {
  overflow: hidden;
  min-height: 0;
}

.airp-catalog-open:active:not(:disabled),
.airp-choice-option:active:not(:disabled),
.airp-editor-navitem:active {
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover));
}

/* HelpTip on-demand help trigger & disclosure */
.airp-help-tip {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  vertical-align: middle;
}
.airp-help-tip-trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    color var(--airp-dur-fast) var(--airp-ease-out);
}
@media (hover: hover) {
  .airp-help-tip-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.airp-help-tip-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-state-business-primary);
}
.airp-help-tip-panel {
  flex-basis: 100%;
  width: 100%;
}
.airp-help-tip-body {
  margin-top: 6px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  overflow-wrap: anywhere;
}

/* SelectMenu (DSH PreferenceRow selector pill + searchable MenuSurface) */
.airp-select-wrap {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
.airp-select-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  height: 36px;
  padding: 0 12px 0 14px;
  border: var(--airp-hairline) solid transparent;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  text-align: left;
  cursor: pointer;
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    border-color var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-select-trigger[data-size="sm"] {
  height: 28px;
  padding: 0 8px 0 10px;
  gap: 6px;
  border-radius: var(--dsw-radius-sm);
  font-size: 12px;
  line-height: 18px;
}
.airp-select-trigger.is-placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.airp-select-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (hover: hover) {
  .airp-select-trigger:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.airp-select-trigger[aria-expanded="true"] {
  border-color: var(--dsw-alias-state-business-primary);
}
.airp-select-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-select-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transition: transform var(--airp-dur-base) var(--airp-ease-out);
}
.airp-select-trigger[aria-expanded="true"] .airp-select-chevron {
  transform: rotate(180deg);
}
.airp-select-surface {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 6px;
  border: var(--airp-hairline) solid var(--dsw-alias-border-l3);
  box-shadow: var(--dsw-elevation-prominent);
}
.airp-select-search {
  flex: none;
  padding: 2px 2px 6px;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  margin-bottom: 4px;
}
.airp-select-search .airp-page-search {
  width: 100%;
}
.airp-select-options {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.airp-select-empty {
  padding: 16px 12px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.airp-select-option-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.airp-select-option-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.airp-select-option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-select-option-desc {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-select-option-check {
  flex: none;
  color: var(--dsw-alias-state-business-primary);
}

/* NoticeBar unified inline alert/status container */
.airp-notice-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-notice-bar[data-tone="error"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
}
.airp-notice-bar[data-tone="warning"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary);
}
.airp-notice-bar[data-tone="info"] {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.airp-notice-bar-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.airp-notice-bar-text {
  flex: 1;
  min-width: 0;
}
.airp-notice-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

/* EditorFooter unified 3-state save bar */
.airp-editor-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
}
.airp-editor-footer-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.airp-editor-footer-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
.airp-editor-footer[data-compact="true"][data-status="saved"] {
  justify-content: flex-end;
}
.airp-editor-footer[data-compact="true"][data-status="saved"] .airp-editor-footer-status {
  color: var(--dsw-alias-label-secondary);
}
.airp-modal button.airp-danger-action,
[data-airp] button.airp-danger-action {
  color: var(--dsw-alias-state-error-primary);
}
.airp-modal button[class*="primary"].airp-danger-action,
[data-airp] button[class*="primary"].airp-danger-action {
  background: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1));
}

/* LoadingSkeleton placeholders */
.airp-skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}
.airp-skeleton--cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
  gap: 16px;
}
.airp-skeleton-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 12px;
  border: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
}
.airp-skeleton-block {
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-skeleton, var(--dsw-alias-bg-module-platform));
}
.airp-skeleton-media {
  width: 100%;
  aspect-ratio: 1;
  border-radius: 0;
}
.airp-skeleton-card .airp-skeleton-line,
.airp-skeleton-card .airp-skeleton-line-short {
  margin: 0 12px;
}
.airp-skeleton-line {
  height: 14px;
  width: 68%;
}
.airp-skeleton-line-short {
  height: 12px;
  width: 42%;
}
.airp-skeleton-form-row,
.airp-skeleton-list-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 0;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-skeleton-form-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.airp-skeleton-control {
  width: 140px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  flex: none;
}
.airp-skeleton-avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  flex: none;
}
@media (pointer: coarse) {
  .airp-select-trigger {
    min-height: 44px;
    font-size: 16px;
  }
  .airp-select-trigger[data-size="sm"] {
    min-height: 36px;
    font-size: 14px;
  }
  .airp-help-tip-trigger {
    width: 36px;
    height: 36px;
  }
}

/* SortableList / DragHandle tactile pointer drag */
.airp-sortable-host {
  position: relative;
  min-width: 0;
}
.airp-sortable-list {
  position: relative;
  min-width: 0;
}
.airp-drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  touch-action: none;
  cursor: grab;
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    color var(--airp-dur-fast) var(--airp-ease-out);
}
@media (hover: hover) {
  .airp-drag-handle:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.airp-drag-handle:active:not(:disabled),
html.airp-dragging-active,
html.airp-dragging-active * {
  cursor: grabbing;
}
.airp-drag-handle:disabled {
  opacity: 0.3;
  cursor: default;
}
[data-dragging="true"] {
  opacity: 0.42;
  outline: 1px dashed var(--dsw-alias-state-business-primary);
  outline-offset: -1px;
}
.airp-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 10001;
  pointer-events: none;
  overflow: hidden;
  border-radius: var(--dsw-radius-lg);
  border: var(--airp-hairline) solid var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-elevation-prominent);
  opacity: 0.96;
  will-change: transform;
  transition: none;
}
.airp-drop-line {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 10000;
  height: 2px;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary);
  pointer-events: none;
  transform: translate3d(0, 0, 0);
}
.airp-drop-line::before {
  content: "";
  position: absolute;
  left: -3px;
  top: -2px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-state-business-primary);
}
@media (pointer: coarse) {
  .airp-drag-handle {
    width: 44px;
    height: 44px;
  }
}

/* Entry expand chevron rotation & choice/resource layout helpers */
.airp-entry-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transform: rotate(-90deg);
  transition: transform var(--airp-dur-base) var(--airp-ease-out);
}
.airp-entry-open[aria-expanded="true"] .airp-entry-chevron {
  transform: rotate(0deg);
}
.airp-entry-head {
  transition: background var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-resource-field-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.airp-choice-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 10px 0 12px;
}
.airp-choice-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.airp-regex-field .airp-select-trigger,
.airp-resource-field .airp-select-trigger {
  width: 100%;
}


@media (prefers-reduced-motion: reduce) {
  :where([data-airp], .airp-modal) *,
  :where([data-airp], .airp-modal) *::before,
  :where([data-airp], .airp-modal) *::after {
    animation-duration: 0.01ms;
    animation-iteration-count: 1;
    transition-duration: 0.01ms;
  }
}
`;
