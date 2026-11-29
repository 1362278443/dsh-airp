export const presetEditorStyles = `
.airp-preset-editor {
  --airp-preset-accent: var(--dsw-alias-state-business-primary);
  --airp-preset-line: var(--dsw-alias-border-l3);
  --airp-preset-muted: var(--dsw-alias-label-secondary);
  min-width: 0;
  padding-bottom: 20px;
}
.airp-preset-controls {
  margin: 0 0 18px;
}
.airp-preset-list-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  min-width: 0;
  margin-bottom: 16px;
}
.airp-preset-views {
  display: flex;
  align-items: center;
  gap: 22px;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}
.airp-preset-views button {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 38px;
  padding: 8px 0;
  border: 0;
  color: var(--airp-preset-muted);
  background: transparent;
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
}
.airp-preset-views button[aria-pressed="true"] {
  color: var(--airp-preset-accent);
  font-weight: 500;
}
.airp-preset-views button[aria-pressed="true"]::after {
  content: "";
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: currentColor;
  border-radius: 2px;
}
.airp-preset-views span {
  font-size: 11px;
  line-height: 18px;
  min-width: 20px;
  padding: 0 4px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--airp-preset-muted);
  font-variant-numeric: tabular-nums;
  box-sizing: border-box;
}
.airp-preset-views button[aria-pressed="true"] span {
  color: inherit;
  background: var(--dsw-alias-button-ghost-active-fill);
}
.airp-preset-scheme {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  font-size: 12px;
  color: var(--airp-preset-muted);
  white-space: nowrap;
}
.airp-preset-controls select {
  height: 36px;
  min-width: 0;
  padding: 6px 10px;
  border-radius: var(--dsw-radius-md);
  font-size: 13px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  box-sizing: border-box;
}
.airp-preset-scheme select {
  width: 154px;
}
.airp-preset-filter-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
}
.airp-preset-filter-actions select {
  width: 116px;
}
.airp-preset-filter-actions label {
  display: flex;
  align-items: center;
  min-height: 36px;
  margin: 0;
  font-size: 12px;
  white-space: nowrap;
}
.airp-preset-filter-actions .airp-preset-batch-control {
  min-height: 36px;
  padding: 6px 12px;
  font-size: 12px;
  border-radius: var(--dsw-radius-md);
}
.airp-preset-editor .airp-preset-entry {
  border-radius: var(--dsw-radius-lg);
  margin-bottom: 6px;
  background: var(--dsw-alias-settings-card-fill);
  border-color: var(--dsw-alias-settings-card-stroke);
}
.airp-preset-entry .airp-entry-head {
  min-height: 52px;
  padding: 8px 12px;
  gap: 8px;
}
.airp-preset-entry[data-expanded="true"] {
  border-color: var(--dsw-alias-border-l4);
}
.airp-preset-entry .airp-entry-open {
  min-height: 32px;
}
.airp-preset-entry .airp-entry-title {
  font-size: 14px;
  line-height: 22px;
}
.airp-preset-entry .airp-entry-subtitle {
  font-family: var(--ds-font-family-code, monospace);
  font-size: 10px;
  max-width: 100%;
}
.airp-preset-entry .airp-entry-form {
  padding: 20px;
  background: var(--dsw-alias-settings-card-fill);
}
.airp-prompt-properties {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(130px, 0.45fr);
  gap: 16px;
  margin-bottom: 16px;
}
.airp-prompt-properties label,
.airp-copy-fields label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--airp-preset-muted);
}
.airp-prompt-properties label > span,
.airp-copy-fields label > span {
  width: 100%;
}
.airp-prompt-options {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--airp-preset-muted);
  margin: 12px 0 18px;
}
.airp-prompt-options > span {
  font-size: 11px;
}
.airp-preset-history {
  display: flex;
  gap: 2px;
  padding-right: 10px;
  border-right: var(--airp-hairline) solid var(--dsw-alias-border-l3);
}
.airp-preset-feedback {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  margin-bottom: 12px;
  border-radius: var(--dsw-radius-md);
  font-size: 12px;
  background: var(--dsw-alias-bg-module-platform);
}
.airp-preset-feedback button {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 18px;
  cursor: pointer;
}
.airp-preset-add {
  margin-top: 12px;
  border-top: 0.5px solid var(--airp-preset-line);
}
.airp-preset-copy-modal {
  width: min(560px, calc(100vw - 24px));
}
.airp-copy-fields {
  font-size: 13px;
  line-height: 21px;
}
.airp-copy-fields label {
  margin: 18px 0;
}
.airp-preset-extension-layout {
  display: grid;
  grid-template-columns: 204px minmax(0, 1fr);
  gap: 28px;
  align-items: start;
  padding: 4px 0 24px;
}
.airp-preset-extension-nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 0;
}
.airp-preset-extension-nav button {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  padding: 10px 14px;
  background: transparent;
  font: inherit;
  font-size: 13px;
  color: var(--airp-preset-muted);
  text-align: left;
  cursor: pointer;
}
.airp-extension-nav-label {
  min-width: 0;
}
.airp-extension-nav-state {
  flex: none;
  white-space: nowrap;
  font-size: 10px;
  line-height: 20px;
  color: var(--airp-preset-muted);
  opacity: 0.8;
}
.airp-preset-extension-nav button[aria-current="page"] {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-specific-sidebar-nav-item-active);
  font-weight: 500;
}
.airp-preset-extension-main {
  min-width: 0;
}
.airp-extension-heading {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 18px;
  margin-bottom: 24px;
}
.airp-extension-heading h2 {
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  margin: 0 0 8px;
}
.airp-extension-heading p {
  font-size: 13px;
  line-height: 21px;
  color: var(--airp-preset-muted);
  margin: 0;
  max-width: 42em;
}
.airp-extension-heading > label {
  flex: none;
  margin-top: 4px;
}
.airp-output-tools {
  margin-top: 24px;
  padding-top: 8px;
  border-top: 0.5px solid var(--airp-preset-line);
}
.airp-output-tools .airp-extension-setting {
  border-bottom: 0;
  margin-bottom: 16px;
  padding-bottom: 0;
}
.airp-extension-subheading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
.airp-extension-subheading h3 {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  margin: 0 0 4px;
}
.airp-extension-subheading p {
  font-size: 12px;
  line-height: 20px;
  color: var(--airp-preset-muted);
  margin: 0;
}
.airp-extension-subheading > label {
  flex: none;
  margin-top: 2px;
}
.airp-extension-code-preview {
  border: 0.5px solid var(--airp-preset-line);
  border-radius: var(--dsw-radius-lg);
  overflow: hidden;
  background: var(--dsw-alias-settings-card-fill);
}
.airp-extension-code-preview > div {
  display: flex;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 0.5px solid var(--airp-preset-line);
  color: var(--airp-preset-muted);
  font-size: 11px;
}
.airp-extension-code-preview pre {
  padding: 18px 16px;
  margin: 0;
  max-height: 230px;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12px/21px var(--ds-font-family-code, monospace);
}
.airp-extension-code-preview > button {
  margin: 0 16px 16px;
}
.airp-extension-note {
  font-size: 12px;
  line-height: 20px;
  color: var(--airp-preset-muted);
  margin-top: 14px;
}
.airp-extension-setting {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 0;
  margin-bottom: 20px;
  border-bottom: 0.5px solid var(--airp-preset-line);
}
.airp-extension-setting strong {
  font-size: 13px;
  font-weight: 500;
}
.airp-extension-setting p {
  font-size: 12px;
  color: var(--airp-preset-muted);
  line-height: 20px;
  margin: 4px 0 0;
}
.airp-extension-select {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  max-width: 400px;
}
.airp-body-tool-selector {
  min-width: 0;
  margin: 0 0 24px;
}
.airp-body-tool-selector > .airp-extension-note {
  margin: 8px 0 0;
}
.airp-tool-binding {
  margin-top: 20px;
  padding-top: 18px;
  border-top: 0.5px solid var(--airp-preset-line);
}
.airp-tool-binding-head {
  display: flex;
  align-items: center;
  gap: 12px;
}
.airp-tool-binding-head > div {
  flex: 1;
  min-width: 0;
}
.airp-tool-binding-head strong {
  font-size: 13px;
  font-weight: 500;
}
.airp-tool-binding-head p {
  margin: 5px 0;
  font-size: 12px;
  overflow-wrap: anywhere;
  color: var(--airp-preset-muted);
}
.airp-tool-binding > .airp-danger-action {
  margin-top: 10px;
}
.airp-preset-regex .airp-rule {
  padding: 20px;
  border: 0.5px solid var(--airp-preset-line);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  margin: 20px 0;
}
.airp-preset-regex .airp-editor-heading {
  font-size: 18px;
  font-weight: 600;
  margin-top: 0;
  margin-bottom: 8px;
}
.airp-preset-regex .airp-editor-summary {
  font-size: 13px;
  line-height: 21px;
}
.airp-preset-regex .airp-rule-head {
  padding: 0 0 16px;
  border-bottom: 0.5px solid var(--airp-preset-line);
  margin-bottom: 16px;
}
.airp-preset-script-modal {
  width: min(1280px, 100%);
  max-width: 100%;
  height: min(860px, calc(100dvh - 48px));
  max-height: 100%;
  gap: 0;
  padding-bottom: 0;
  --airp-preset-muted: var(--dsw-alias-label-secondary);
  --airp-preset-line: var(--dsw-alias-border-l3);
}
.airp-preset-script-modal .airp-modal-content > div:last-child {
  display: flex;
  min-height: 0;
  margin-top: 6px;
  overflow: hidden;
  padding-bottom: 20px;
}
.airp-preset-script-modal > .airp-modal-content + div {
  padding: 14px 24px;
  border-top: 0.5px solid var(--airp-preset-line);
}
.airp-script-workspace {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.airp-script-context {
  flex: none;
  margin: 0 0 20px;
  font-size: 12px;
  line-height: 20px;
  color: var(--airp-preset-muted);
}
.airp-script-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 24px;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.airp-script-source {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.airp-script-toolbar,
.airp-script-lab-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  min-height: 34px;
  margin: 0 0 12px;
}
.airp-script-panel-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.airp-script-panel-title h3,
.airp-script-lab-heading h3 {
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
  margin: 0;
}
.airp-script-language {
  font-size: 11px;
  line-height: 18px;
  color: var(--airp-preset-muted);
}
.airp-script-toolbar > button {
  flex: none;
  margin-left: 0;
}
.airp-script-lab-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.airp-code-field {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  border: 0.5px solid var(--airp-preset-line);
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
}
.airp-preset-script-modal .airp-code-field > textarea {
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
.airp-code-field > pre {
  height: 100%;
  overflow: hidden;
  padding: 14px 10px 14px 0;
  margin: 0;
  text-align: right;
  white-space: pre;
  user-select: none;
  color: var(--dsw-alias-label-tertiary);
  font: 11px/22px var(--ds-font-family-code, monospace);
  border-right: 0.5px solid var(--airp-preset-line);
  box-sizing: border-box;
}
.airp-code-field:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
}
.airp-preset-script-modal .airp-code-field > textarea:focus-visible {
  outline: none;
}
.airp-script-code-caption {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  font-size: 11px;
  line-height: 18px;
  color: var(--airp-preset-muted);
  padding: 8px 0 0;
}
.airp-script-code-caption [data-valid="true"] {
  color: var(--dsw-alias-label-primary);
}
.airp-script-code-caption [data-valid="false"],
.airp-script-validation-error {
  color: var(--dsw-alias-state-error-primary);
}
.airp-script-validation-error {
  flex: none;
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 20px;
  max-height: 100px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.airp-script-lab {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  padding-left: 24px;
  border-left: 0.5px solid var(--airp-preset-line);
  overflow: auto;
}
.airp-script-lab-description {
  flex: none;
  font-size: 12px;
  line-height: 20px;
  margin: 0 0 16px;
  color: var(--airp-preset-muted);
}
.airp-script-preview-options {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  flex-wrap: wrap;
  margin: 0 0 12px;
}
.airp-script-preview-options > label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 11px;
}
.airp-script-preview-options input {
  width: 60px;
  height: 30px;
  border: 0.5px solid var(--airp-preset-line);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-settings-card-fill);
  color: inherit;
  padding: 4px 6px;
}
.airp-script-sample-label {
  display: flex;
  flex-direction: column;
  flex: none;
  gap: 8px;
  font-size: 12px;
  line-height: 20px;
  margin: 0;
  color: var(--airp-preset-muted);
}
.airp-preset-script-modal .airp-script-sample-label textarea {
  height: clamp(150px, 23vh, 210px);
  min-height: 100px;
  border: 0.5px solid var(--airp-preset-line);
  padding: 12px;
  font: 12px/21px var(--ds-font-family-code, monospace);
  tab-size: 2;
  resize: vertical;
}
.airp-script-result {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 150px;
  margin-top: 18px;
  border: 0.5px solid var(--airp-preset-line);
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
}
.airp-script-result-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex: none;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 20px;
  border-bottom: 0.5px solid var(--airp-preset-line);
}
.airp-script-result-heading > span:last-child {
  font-size: 11px;
  color: var(--airp-preset-muted);
}
.airp-script-result[data-valid="false"] .airp-script-result-heading > span:last-child {
  color: var(--dsw-alias-state-error-primary);
}
.airp-script-result-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.airp-script-result-body p {
  margin: 12px;
  padding: 0;
  font-size: 12px;
  line-height: 20px;
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
.airp-script-result-body pre {
  padding: 12px;
  margin: 0;
  font: 12px/21px var(--ds-font-family-code, monospace);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.airp-script-lab-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1;
  padding: 24px 20px;
  font-size: 12px;
  line-height: 20px;
  text-align: center;
  color: var(--airp-preset-muted);
}
.airp-script-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.airp-script-footer-note,
.airp-script-exit-note {
  font-size: 12px;
  line-height: 20px;
  color: var(--airp-preset-muted);
  margin-right: auto;
}
@container (max-width: 860px) {
  .airp-script-layout {
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
    gap: 18px;
  }
  .airp-script-lab {
    padding-left: 18px;
  }
  .airp-script-panel-title {
    gap: 6px;
  }
  .airp-script-language {
    display: none;
  }
}
@container (max-width: 600px) {
  .airp-preset-extension-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
  }
  .airp-preset-extension-nav {
    flex-direction: row;
    overflow: auto;
    gap: 4px;
    padding: 0 0 4px;
  }
  .airp-preset-extension-nav button {
    white-space: nowrap;
    padding: 8px 12px;
    flex: none;
  }
}
@container (max-width: 760px) {
  .airp-script-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
    flex: none;
  }
  .airp-script-workspace {
    flex: none;
  }
  .airp-script-source {
    min-height: 0;
  }
  .airp-script-lab {
    padding: 20px 0 0;
    border-left: 0;
    border-top: 0.5px solid var(--airp-preset-line);
    overflow: visible;
  }
  .airp-code-field {
    flex: none;
    height: 360px;
    min-height: 180px;
    max-height: 50dvh;
  }
  .airp-preset-script-modal {
    width: 100%;
    height: calc(100dvh - 48px);
    max-height: 100%;
  }
  .airp-preset-script-modal .airp-modal-content > div:last-child {
    overflow: auto;
    padding: 0 16px 16px;
  }
  .airp-preset-script-modal > .airp-modal-content + div {
    padding: 12px 16px;
  }
  .airp-script-context {
    margin-bottom: 16px;
  }
  .airp-script-result {
    flex: none;
    min-height: 180px;
    max-height: 350px;
  }
  .airp-script-result-body {
    flex: auto;
  }
  .airp-script-footer {
    flex-wrap: wrap;
  }
  .airp-script-footer-note {
    display: none;
  }
  .airp-script-exit-note {
    flex-basis: 100%;
    margin-bottom: 4px;
  }
  .airp-tool-binding-head {
    flex-wrap: wrap;
  }
  .airp-tool-binding-head > div {
    min-width: 140px;
  }
}
@container (max-width: 600px) {
  .airp-preset-list-heading {
    flex-wrap: wrap;
    gap: 10px;
  }
  .airp-preset-views {
    flex: 1;
    gap: 18px;
  }
  .airp-preset-scheme {
    gap: 8px;
  }
  .airp-preset-scheme select {
    width: 130px;
  }
  .airp-preset-filter-actions {
    flex-wrap: wrap;
    gap: 14px;
  }
}
@container (max-width:460px) {
  .airp-preset-list-heading {
    gap: 12px;
  }
  .airp-preset-scheme {
    order: -1;
    width: 100%;
    justify-content: space-between;
  }
  .airp-preset-views {
    width: 100%;
    gap: 0;
    justify-content: space-between;
  }
  .airp-preset-views button {
    font-size: 12px;
    gap: 5px;
  }
  .airp-preset-filter-actions {
    gap: 10px;
  }
  .airp-preset-filter-actions select {
    width: 104px;
  }
  .airp-preset-filter-actions .airp-preset-batch-control {
    padding: 6px 9px;
  }
}
@container (max-width: 600px) {
  .airp-prompt-properties {
    grid-template-columns: minmax(0, 1fr);
  }
  .airp-preset-entry .airp-entry-form {
    padding: 16px;
  }
  .airp-preset-entry .airp-entry-head {
    gap: 6px;
    padding: 8px 10px;
  }
  .airp-preset-history {
    padding-right: 6px;
  }
}
`;
