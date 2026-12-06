export const characterEditorStyles = `
.airp-editor.airp-editor-panel {
  width: min(1060px, 100%);
  height: min(840px, 100%);
  max-height: 100%;
  min-height: 0;
  padding: 0;
  gap: 0;
  overflow: hidden;
  container-type: inline-size;
  border-radius: var(--dsw-radius-panel);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.airp-editor-panel .airp-character-editor-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.airp-editor-panel .airp-character-editor-content > div:first-child {
  flex: none;
}
.airp-editor-panel .airp-character-editor-content > div:first-child > h2 {
  min-width: 0;
  overflow-wrap: anywhere;
}
/* Native Modal owns the header and footer; only the fields and navigation scroll. */
.airp-editor-panel .airp-character-editor-content > div:last-child {
  flex: 1;
  min-width: 0;
  min-height: 0;
  margin-top: 0;
  padding: 0;
  overflow: hidden;
}
.airp-editor-panel .airp-editor-body {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  min-width: 0;
  min-height: 0;
  gap: 0;
}
.airp-editor-panel .airp-editor-nav {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  min-width: 0;
  min-height: 0;
  padding: 16px 10px 20px;
  border-right: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-editor-panel .airp-editor-navlist {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
}
.airp-editor-panel .airp-editor-navgroup {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.airp-editor-panel .airp-editor-navlabel {
  padding: 0 12px 5px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.airp-editor-panel .airp-editor-navitem {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 9px 12px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  font-weight: 400;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}
.airp-editor-panel .airp-editor-navitem:hover {
  background: var(--dsw-specific-sidebar-nav-item-hover, var(--dsw-alias-interactive-bg-hover));
}
.airp-editor-panel .airp-editor-navitem[aria-current="true"] {
  background: var(--dsw-specific-sidebar-nav-item-active);
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}
.airp-editor-panel .airp-editor-navitem:focus-visible {
  outline: var(--dsw-focus-ring-width) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.airp-editor-panel .airp-editor-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.airp-editor-panel .airp-editor-fields {
  flex: 1;
  min-width: 0;
  min-height: 0;
  padding: 24px 28px 28px;
  --airp-scroll-content-inset: 28px;
  box-sizing: border-box;
  container-type: inline-size;
  overflow-y: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}
.airp-editor-panel > .airp-character-editor-content + div {
  flex: none;
  padding: 16px 24px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-editor-panel .airp-editor-status {
  flex: 1;
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
}
.airp-editor-panel .airp-editor-heading {
  margin: 0 0 24px;
  color: var(--dsw-alias-label-primary);
  font-size: 18px;
  line-height: 26px;
  font-weight: 600;
}
.airp-editor-panel .airp-editor-summary {
  margin: 0 0 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  line-height: 22px;
}
.airp-editor-panel .airp-editor-error {
  margin: 0 0 16px;
  padding: 12px 16px;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 14px;
  line-height: 22px;
}
.airp-editor-panel .airp-editor-notice {
  margin: 8px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.airp-editor-panel :is(.airp-setting, .airp-setting-stacked) {
  min-width: 0;
  padding: 20px 0;
}
.airp-editor-panel .airp-setting {
  gap: 20px;
}
.airp-editor-panel .airp-setting-stacked {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.airp-editor-panel .airp-setting-text {
  min-width: 0;
  padding-right: 0;
}
.airp-editor-panel .airp-setting-title {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
}
.airp-editor-panel .airp-setting-desc {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-editor-panel .airp-setting-control {
  flex: none;
  min-width: 0;
  width: 240px;
  max-width: 45%;
}
.airp-editor-panel .airp-setting-control .airp-select-wrap,
.airp-editor-panel .airp-setting-control .airp-select-trigger {
  width: 100%;
}
.airp-editor-panel .airp-editor-section-fill {
  height: 100%;
  min-height: 0;
  min-width: 0;
}
.airp-tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.airp-tag-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.airp-tag-remove:hover {
  color: var(--dsw-alias-label-primary);
}
.airp-binding-pendingrow .airp-select-wrap,
.airp-binding-pendingrow .airp-select-trigger {
  flex: 1;
  width: 100%;
  min-width: 0;
}
.airp-binding-empty .airp-worldbook-quick-create {
  margin-top: 12px;
}
.airp-persona-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  min-width: 0;
}
.airp-persona-breadcrumb {
  display: block;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.airp-persona-header-title {
  display: block;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.airp-persona-injection {
  margin: 4px 0 8px;
}
.airp-persona-injection-body .airp-setting:last-child {
  border-bottom: 0;
}
.airp-persona-control {
  flex: none;
  width: 220px;
  max-width: 50%;
  min-width: 0;
}
.airp-persona-control .airp-select-wrap,
.airp-persona-control .airp-select-trigger {
  width: 100%;
}
.airp-editor-panel .airp-setting-stacked > textarea {
  box-sizing: border-box;
  min-width: 0;
  max-width: 100%;
  margin-top: 0;
}
.airp-editor-panel .airp-setting-stacked > textarea:not(.airp-code) {
  font-size: 14px;
  line-height: 22px;
}
.airp-editor-panel .airp-cover {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  min-width: 0;
}
.airp-editor-panel .airp-cover-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.airp-editor-panel label.airp-character-field:not(:has(input[type="checkbox"])) {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  font-size: 13px;
  line-height: 20px;
}
.airp-editor-panel .airp-character-fieldlabel {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.airp-editor-panel .airp-character-fieldlabel small {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}
.airp-editor-panel .airp-character-fieldgrid {
  display: grid;
  gap: 24px;
  min-width: 0;
}
.airp-editor-panel .airp-profile-fields {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.airp-editor-panel .airp-character-field-description {
  grid-column: 1/-1;
}
.airp-editor-panel .airp-character-field :is(input, textarea) {
  width: 100%;
  min-width: 0;
}
.airp-editor-panel .airp-character-field > span:has(input) {
  display: flex;
  width: 100%;
  box-sizing: border-box;
}
.airp-editor-panel .airp-character-field textarea {
  padding: 12px;
  min-height: 120px;
}
.airp-editor-panel .airp-profile-identity {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 24px;
  margin-bottom: 24px;
  min-width: 0;
}
.airp-editor-panel .airp-cover-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.airp-editor-panel .airp-cover-view {
  width: 80px;
  aspect-ratio: 3/4;
  border-color: var(--dsw-alias-border-l3);
}
.airp-editor-panel .airp-cover-actions {
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  align-self: stretch;
}

.airp-character-variables,
.airp-character-openings {
  min-width: 0;
  --airp-preset-line: var(--dsw-alias-border-l3);
  --airp-preset-muted: var(--dsw-alias-label-secondary);
}
.airp-character-variables .airp-variable-toolbar {
  margin: 0 0 24px;
}
.airp-character-variables .airp-variable-toolbar > [role="tablist"] {
  width: 100%;
}
.airp-editor-panel .airp-variable-section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
  margin-bottom: 12px;
}
.airp-editor-panel .airp-variable-section-heading h4 {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.airp-editor-panel .airp-variable-section-heading > span {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-editor-panel .airp-variable-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.airp-editor-panel .airp-variable-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 96px;
  padding: 16px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.airp-editor-panel .airp-character-variables {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
.airp-editor-panel .airp-editor-fields > div:has(> .airp-character-variables) {
  height: 100%;
  min-height: 0;
  min-width: 0;
}
.airp-character-variables > .airp-editor-heading,
.airp-character-variables > .airp-variable-toolbar {
  flex: none;
}
.airp-variable-panel {
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.airp-variable-workspace-panel {
  height: 100%;
  min-height: 0;
  min-width: 0;
  container-type: inline-size;
}
.airp-variable-workspace-panel[hidden],
.airp-variable-panel > [hidden] {
  display: none;
}
.airp-variable-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.airp-workspace-notices {
  grid-column: 1/-1;
  min-width: 0;
  margin-bottom: 8px;
}
.airp-workspace-notices:empty {
  display: none;
  margin: 0;
}
.airp-workspace-list,
.airp-workspace-detail {
  grid-row: 2;
}
.airp-workspace-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.airp-workspace-list-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-width: 0;
  padding-bottom: 10px;
}
.airp-workspace-list-tools > span {
  display: flex;
  flex: 1;
  min-width: 0;
  box-sizing: border-box;
}
.airp-workspace-list-tools input {
  width: 100%;
  min-width: 0;
}
.airp-workspace-list-tools button {
  flex: none;
}
.airp-definition-form :is(input:not([type="checkbox"]), select, textarea) {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  font-size: 13px;
}
.airp-editor-panel
  :is(.airp-definition-top-grid, .airp-definition-grid, .airp-definition-range-grid)
  label
  > span {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.airp-variable-workspace :is(input:not([type="checkbox"]), select, textarea) {
  font-size: 13px;
  line-height: 20px;
}
.airp-variable-workspace select {
  border: var(--airp-hairline) solid var(--dsw-alias-border-l3);
  padding: 0 10px;
}
.airp-variable-workspace select:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
}
.airp-variable-workspace textarea {
  border: var(--airp-hairline) solid var(--dsw-alias-border-l3);
}
.airp-workspace-detail .airp-variable-tree-manager {
  min-width: 0;
  max-width: 100%;
}
.airp-workspace-tree-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}
.airp-workspace-tree,
.airp-workspace-tree ul {
  list-style: none;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.airp-workspace-tree ul {
  margin-left: 11px;
  padding-left: 4px;
  border-left: 0.5px solid var(--dsw-alias-border-l3);
}
.airp-workspace-tree-row {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  min-height: 32px;
  border-radius: var(--dsw-radius-md);
  padding: 2px 4px 2px 0;
  margin-bottom: 1px;
}
.airp-workspace-tree-row:hover {
  background: var(--dsw-specific-sidebar-nav-item-hover, var(--dsw-alias-interactive-bg-hover));
}
.airp-workspace-tree-row[data-selected="true"] {
  background: var(--dsw-specific-sidebar-nav-item-active);
  color: var(--dsw-alias-state-business-primary);
}
.airp-workspace-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 26px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.airp-workspace-tree-row[data-selected="true"] .airp-workspace-toggle {
  color: inherit;
}
.airp-definition-chevron {
  width: 5px;
  height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-workspace-toggle[aria-expanded="true"] .airp-definition-chevron {
  transform: rotate(45deg);
}
.airp-workspace-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex: 1;
  min-width: 0;
  min-height: 28px;
  padding: 4px 6px 4px 2px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.airp-workspace-field strong {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-workspace-field small {
  flex: none;
  max-width: 46%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-tree-add {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  opacity: 0.75;
}
.airp-workspace-tree-add:hover:not(:disabled) {
  opacity: 1;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.airp-workspace-tree-add:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.airp-workspace-tree [hidden],
.airp-workspace-detail [hidden] {
  display: none;
}
.airp-workspace-detail {
  display: none;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}
.airp-variable-workspace[data-detail="true"] .airp-workspace-list {
  display: none;
}
.airp-variable-workspace[data-detail="true"] .airp-workspace-detail {
  display: block;
}
.airp-workspace-detail-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding-bottom: 14px;
  margin-bottom: 18px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  min-width: 0;
}
.airp-workspace-detail-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  min-width: 0;
  flex: 1;
}
.airp-workspace-detail-title h4 {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.airp-workspace-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-badge[data-origin="native"] {
  background: var(--dsw-specific-sidebar-nav-item-active);
  color: var(--dsw-alias-state-business-primary);
}
.airp-workspace-path {
  flex-basis: 100%;
  min-width: 0;
  font: 12px/18px var(--ds-font-family-code, monospace);
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.airp-workspace-detail-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.airp-workspace-delete-btn:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
}
.airp-workspace-section-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-bottom: 12px;
}
.airp-workspace-section-header h4 {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.airp-workspace-section-header span {
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-initial {
  padding: 0 0 18px;
  margin-bottom: 18px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  min-width: 0;
}
.airp-workspace-value-editor,
.airp-workspace-collection-value {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.airp-workspace-value-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.airp-workspace-value-control {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 180px;
  min-width: 0;
}
.airp-workspace-value-control > select,
.airp-workspace-value-control > form {
  flex: 1;
  min-width: 0;
}
.airp-workspace-value-editor form,
.airp-workspace-null {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.airp-workspace-value-editor form > span {
  min-width: 0;
  flex: 1;
}
.airp-workspace-value-editor :is(input, select, textarea) {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.airp-workspace-value-editor textarea {
  min-height: 120px;
  margin-top: 8px;
  resize: vertical;
  font: 12px/20px var(--ds-font-family-code, monospace);
}
.airp-workspace-value-editor button {
  flex: none;
  white-space: nowrap;
}
.airp-workspace-value-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  flex: none;
}
.airp-workspace-value-actions--block {
  margin-top: 8px;
}
.airp-workspace-value-actions button {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-value-actions button:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.airp-workspace-collection-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-json-disclosure {
  margin-top: 8px;
}
.airp-workspace-json-disclosure [data-disclosure-row] {
  cursor: pointer;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  user-select: none;
}
.airp-workspace-source-value {
  display: block;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  font: 13px/20px var(--ds-font-family-code, monospace);
  color: var(--dsw-alias-label-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 120px;
  overflow: auto;
}
.airp-workspace-unset {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-definition-attribute {
  display: contents;
}
.airp-workspace-readonly pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0;
}
.airp-workspace-templates,
.airp-workspace-readonly,
.airp-workspace-sources {
  padding: 0 0 16px;
  margin-bottom: 16px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  min-width: 0;
}
.airp-workspace-detail > .airp-editor-notice {
  margin: 0 0 16px;
}
.airp-workspace-detail > :last-child,
.airp-workspace-detail > :last-child > :last-child {
  border-bottom: 0;
  margin-bottom: 0;
  padding-bottom: 0;
}
.airp-workspace-template-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.airp-workspace-readonly dl {
  margin: 0 0 10px;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 6px 16px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 13px;
  line-height: 20px;
}
.airp-workspace-readonly dt {
  color: var(--dsw-alias-label-secondary);
}
.airp-workspace-readonly dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.airp-workspace-source-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  margin-top: 8px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.airp-workspace-source-info {
  min-width: 0;
  flex: 1;
}
.airp-workspace-source-info strong {
  display: block;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
}
.airp-workspace-source-info ul {
  margin: 4px 0 0;
  padding-left: 16px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.airp-definition-form {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
@container (min-width:760px) {
  .airp-variable-workspace {
    grid-template-columns: 232px minmax(0, 1fr);
    gap: 0;
  }
  .airp-variable-workspace[data-detail="true"] .airp-workspace-list {
    display: flex;
  }
  .airp-variable-workspace .airp-workspace-list {
    padding-right: 16px;
    border-right: 0.5px solid var(--dsw-alias-border-l2);
  }
  .airp-variable-workspace .airp-workspace-detail {
    display: block;
    padding: 0 4px 12px 24px;
  }
  .airp-variable-workspace .airp-workspace-back {
    display: none;
  }
}
.airp-definition-section {
  padding: 0 0 18px;
  margin-bottom: 18px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-definition-top-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 12px;
  align-items: start;
  margin-bottom: 12px;
}
.airp-definition-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.airp-definition-range-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin: 12px 0 0;
}
.airp-editor-panel
  :is(
    .airp-definition-top-grid,
    .airp-definition-grid,
    .airp-definition-range-grid,
    .airp-definition-section
  )
  label:not(:has(input[type="checkbox"])) {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.airp-editor-panel
  :is(.airp-definition-top-grid, .airp-definition-grid, .airp-definition-range-grid)
  label
  > :is(input, select, textarea, span) {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 400;
}
.airp-definition-bound {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.airp-definition-bound-label {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.airp-definition-bound-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
}
.airp-editor-panel .airp-definition-bound-row > select {
  flex: 0 0 auto;
  width: auto;
  min-width: 104px;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.airp-editor-panel .airp-definition-bound-row > :is(input, span) {
  flex: 1 1 0;
  min-width: 0;
  width: auto;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}
.airp-definition-ranges :is(.airp-editor-notice, .airp-editor-error) {
  margin: 10px 0 0;
}
.airp-definition-top-grid label > input,
.airp-definition-top-grid label > select,
.airp-definition-grid label > input,
.airp-definition-grid label > select {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.airp-definition-grid textarea {
  min-height: 64px;
}
.airp-definition-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 20px;
  margin-top: 14px;
}
.airp-definition-property select {
  width: 100%;
}
.airp-definition-ranges,
.airp-definition-enum {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  padding-bottom: 18px;
  margin-bottom: 18px;
}
.airp-definition-ranges summary,
.airp-definition-enum summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  list-style: none;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  user-select: none;
}
.airp-definition-ranges summary::-webkit-details-marker,
.airp-definition-enum summary::-webkit-details-marker {
  display: none;
}
.airp-definition-disclosure-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.airp-definition-ranges[open] > summary .airp-definition-chevron,
.airp-definition-enum[open] > summary .airp-definition-chevron {
  transform: rotate(45deg);
}
.airp-definition-disclosure-meta {
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  color: var(--dsw-alias-label-secondary);
}
.airp-definition-disclosure-meta.airp-definition-range-conflict {
  color: var(--dsw-alias-state-error-primary);
  font-weight: 500;
}
.airp-enum-editor {
  margin-top: 12px;
}
.airp-enum-editor > label {
  display: flex;
}
.airp-enum-list,
.airp-enum-card-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.airp-enum-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.airp-enum-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.airp-enum-row > span:not(.airp-enum-null-pill) {
  flex: 1 1 0;
  min-width: 0;
  width: auto;
}
.airp-enum-row > button {
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.airp-enum-row > button:hover:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
}
.airp-enum-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  min-width: 0;
}
.airp-enum-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.airp-enum-card-head > button {
  color: var(--dsw-alias-label-secondary);
}
.airp-enum-card-head > button:hover:not(:disabled) {
  color: var(--dsw-alias-state-error-primary);
}
.airp-enum-card textarea {
  min-height: 56px;
  font: 12px/18px var(--ds-font-family-code, monospace);
  background: var(--dsw-alias-bg-layer-1);
}
.airp-enum-null-pill,
.airp-enum-raw {
  display: inline-flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  font: 12px/18px var(--ds-font-family-code, monospace);
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-enum-card .airp-enum-null-pill {
  background: var(--dsw-alias-bg-layer-1);
}
.airp-enum-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.airp-enum-editor :is(.airp-editor-notice, .airp-editor-error) {
  margin: 8px 0 0;
}
.airp-definition-enum pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 10px 0 0;
}
.airp-character-rule-source {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
}
.airp-character-rule-source > .airp-variable-section-heading,
.airp-character-rule-source > .airp-script-code-caption {
  flex: none;
}
.airp-character-rules .airp-code-field {
  flex: 1;
  height: auto;
  min-height: 160px;
  border-color: var(--dsw-alias-border-l3);
}
.airp-character-rules .airp-code-field > textarea {
  width: 100%;
  height: 100%;
  min-height: 0;
  resize: none;
  border: 0;
  border-radius: 0;
  padding: 14px 12px;
  white-space: pre;
  overflow: auto;
  tab-size: 2;
  font: 13px/22px var(--ds-font-family-code, monospace);
  background: transparent;
}
.airp-character-rules .airp-code-field > textarea:focus-visible {
  outline: none;
}
.airp-opening-toolbar {
  display: flex;
  gap: 12px;
  align-items: flex-end;
  margin-bottom: 24px;
}
.airp-editor-panel .airp-opening-toolbar > label:not(:has(input[type="checkbox"])) {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  font-size: 13px;
}
.airp-opening-toolbar select {
  width: 100%;
}
.airp-opening-toolbar > button {
  flex: none;
}
.airp-opening-body {
  margin-bottom: 24px;
}
.airp-opening-body > textarea {
  min-height: 200px;
  padding: 12px;
}
.airp-opening-delete {
  margin-left: 4px;
  padding-left: 4px;
  border-left: 0.5px solid var(--dsw-alias-border-l3);
}
.airp-opening-initial,
.airp-opening-preview {
  padding: 20px 0 0;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  margin-top: 24px;
  min-width: 0;
}
.airp-opening-preview-status {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-character-openings .airp-variable-tree {
  height: 280px;
  min-height: 220px;
}
.airp-definition-enum .airp-variable-tree {
  height: 240px;
  min-height: 200px;
}
.airp-editor-panel :is(button, input, select, textarea, summary):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
@container (max-width: 600px) {
  .airp-editor-panel .airp-profile-fields {
    grid-template-columns: minmax(0, 1fr);
  }
  .airp-editor-panel .airp-variable-section-heading {
    flex-wrap: wrap;
    gap: 8px;
  }
  .airp-definition-options {
    gap: 12px;
  }
}
.airp-variable-source-modal {
  height: min(800px, 100%);
  max-height: 100%;
  min-height: 0;
  overflow: hidden;
}
.airp-variable-source-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.airp-variable-source-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
/* Status bar authoring: one title row, then a source editor that fills the panel. */
.airp-editor-panel .airp-status-editor {
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  min-height: 100%;
}
.airp-editor-panel .airp-status-editor-title {
  gap: 24px;
  padding: 20px 0 16px;
}
.airp-editor-panel .airp-status-editor-title .airp-setting-text {
  padding-right: 24px;
}
.airp-editor-panel .airp-status-editor-code {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 320px;
  margin: 20px 0 0;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
}
.airp-editor-panel .airp-status-editor-code:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
}
.airp-editor-panel .airp-status-editor-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  gap: 12px;
  flex: none;
  min-height: 38px;
  padding: 8px 14px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-editor-panel .airp-status-editor-panel-title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-editor-panel .airp-status-editor-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.airp-editor-panel .airp-status-editor-code > .airp-code-field {
  flex: 1;
  min-height: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.airp-editor-panel .airp-status-editor-code .airp-code-field > pre {
  padding-top: 14px;
  padding-bottom: 14px;
  border-right-color: var(--dsw-alias-border-l2);
}
.airp-editor-panel .airp-status-editor-code .airp-code-field > textarea {
  width: 100%;
  height: 100%;
  min-height: 0;
  resize: none;
  padding: 14px 14px 14px 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: 13px/22px var(--ds-font-family-code, monospace);
  white-space: pre;
  overflow: auto;
  tab-size: 2;
}
.airp-editor-panel .airp-status-editor-code .airp-code-field > textarea:focus-visible {
  outline: none;
}
.airp-editor-panel .airp-status-editor-caption {
  flex: none;
  padding: 8px 14px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-tertiary);
}
@container (max-width: 600px) {
  .airp-editor-panel .airp-editor-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }
  .airp-editor-panel .airp-editor-nav {
    padding: 8px 16px 12px;
    border-right: 0;
    border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  }
  .airp-editor-panel .airp-editor-navlist {
    flex-direction: row;
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    gap: 8px;
  }
  .airp-editor-panel .airp-editor-navgroup {
    flex: none;
    flex-direction: row;
    gap: 3px;
  }
  .airp-editor-panel .airp-editor-navgroup + .airp-editor-navgroup {
    padding-left: 8px;
    border-left: 0.5px solid var(--dsw-alias-border-l3);
  }
  .airp-editor-panel .airp-editor-navlabel {
    display: none;
  }
  .airp-editor-panel .airp-editor-navitem {
    flex: none;
    width: auto;
    white-space: nowrap;
  }
  .airp-editor-panel .airp-editor-fields {
    padding: 20px 16px 24px;
    --airp-scroll-content-inset: 16px;
  }
  .airp-editor-panel > .airp-character-editor-content + div {
    padding: 16px;
  }
  .airp-editor-panel .airp-setting {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .airp-editor-panel .airp-setting-control {
    width: 100%;
    max-width: 100%;
  }
  .airp-editor-panel .airp-cover {
    flex-direction: row;
  }
  .airp-editor-panel .airp-status-editor-title {
    gap: 10px;
    padding: 16px 0;
  }
  .airp-editor-panel .airp-status-editor-title .airp-setting-text {
    padding-right: 0;
  }
  .airp-editor-panel .airp-status-editor-code {
    min-height: 300px;
    margin-top: 16px;
  }
  .airp-editor-panel .airp-status-editor-caption {
    flex-wrap: wrap;
    gap: 2px 12px;
  }
  .airp-persona-dialog .airp-setting {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .airp-persona-dialog .airp-persona-control {
    width: 100%;
    max-width: 100%;
  }
}
.airp-opening-list-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}
.airp-opening-sortable {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.airp-opening-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 4px 4px;
  border: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  transition:
    border-color var(--airp-dur-fast) var(--airp-ease-out),
    background var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-opening-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-opening-item.is-selected {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-specific-sidebar-nav-item-active);
}
.airp-opening-select {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
  padding: 6px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.airp-opening-item-title {
  flex: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-opening-item-snippet {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

@media (pointer: coarse) {
  .airp-editor-panel .airp-editor-navitem {
    min-height: 44px;
    font-size: 16px;
  }
  .airp-editor-panel :is(input:not([type="checkbox"]), select, textarea),
  .airp-persona-dialog :is(input:not([type="checkbox"]), select, textarea) {
    font-size: 16px;
  }
  .airp-editor-panel :is(input:not([type="checkbox"]), select),
  .airp-persona-dialog :is(input:not([type="checkbox"]), select) {
    min-height: 44px;
  }
  .airp-editor-panel .airp-workspace-tree-row {
    min-height: 44px;
  }
  .airp-editor-panel .airp-workspace-toggle {
    width: 36px;
    height: 36px;
  }
  .airp-tag-remove {
    min-width: 28px;
    min-height: 28px;
  }
}
`;
