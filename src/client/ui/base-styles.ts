export const baseStyles = `
[data-airp],
.airp-modal {
  color: var(--dsw-alias-label-primary);
  font: inherit;
  min-width: 0;
}
[data-airp] textarea,
.airp-modal textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 80px;
  resize: vertical;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
[data-airp] textarea.airp-code,
.airp-modal textarea.airp-code {
  font-family: var(--ds-font-family-code, monospace);
}
[data-airp] textarea:focus-visible,
.airp-modal textarea:focus-visible,
[data-airp] select:focus-visible,
.airp-modal select:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
[data-airp] select,
.airp-modal select {
  box-sizing: border-box;
  max-width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
@media (pointer: coarse) {
  [data-airp] select,
  .airp-modal select {
    height: 44px;
    font-size: 16px;
  }
}
/* Field labels stack; a label that owns a checkbox is a control and keeps the
   primitives' own inline-flex layout (gap, alignment), so it is excluded. */
:where(.airp-modal) label:not(:has(input[type="checkbox"])) {
  display: block;
  margin: 16px 0;
}
.airp-modal pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
}
.airp-modal {
  width: min(760px, calc(100vw - 24px));
  max-height: min(90vh, 100%);
}
.airp-notice-details {
  margin: 8px 0;
  padding: 0 0 0 18px;
  font-size: 13px;
  line-height: 22px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.airp-notice-details li + li {
  margin-top: 6px;
}
.airp-notice-modal {
  width: min(520px, calc(100vw - 24px));
}
.airp-modal .airp-confirm-note,
.airp-confirm-note {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-character-item {
  position: relative;
  min-width: 0;
}
.airp-character-picker {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
  align-items: start;
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.airp-character-picker > li {
  min-width: 0;
}
.airp-character-card {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: 100%;
  padding: 0;
  border: 0.5px solid var(--airp-line);
  border-radius: var(--dsw-radius-lg);
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--airp-dur-fast) var(--airp-ease-out),
    background var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-character-card:disabled {
  cursor: wait;
  opacity: 0.5;
}
.airp-character-card[data-opening]:disabled {
  opacity: 1;
  border-color: var(--dsw-alias-state-business-primary);
}
.airp-character-card:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-character-card[data-selected] {
  border-color: var(--dsw-alias-button-ghost-active-border);
  background: var(--dsw-alias-button-ghost-active-fill);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-button-ghost-active-border);
}
.airp-card-check {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--airp-scrim-bg);
  backdrop-filter: blur(8px);
  box-shadow: inset 0 0 0 var(--airp-hairline) var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    color var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-character-card[data-selected] .airp-card-check {
  background: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1));
  box-shadow: none;
}
.airp-character-cover {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  aspect-ratio: 1;
  overflow: hidden;
  background: var(--dsw-alias-bg-module-platform);
}
.airp-character-cover > img {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 25%;
  opacity: 0;
}
.airp-character-cover > img[data-loaded] {
  opacity: 1;
}
.airp-character-cover > img + .airp-character-monogram {
  pointer-events: none;
}
.airp-character-cover > img[data-loaded] + .airp-character-monogram {
  visibility: hidden;
}
.airp-character-monogram {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56%;
  aspect-ratio: 1;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: 999px;
  corner-shape: round;
  font-size: clamp(32px, 3.4vw, 44px);
  font-weight: 400;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}
.airp-character-caption {
  display: flex;
  flex-direction: column;
  gap: 2px;
  box-sizing: border-box;
  width: 100%;
  padding: 12px 14px 14px;
}
.airp-character-caption > strong {
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-character-action {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--airp-muted);
  font-size: 12px;
  line-height: 18px;
}
.airp-character-card:is(:hover, :focus-visible) .airp-character-action {
  color: var(--airp-accent);
}
.airp-character-more {
  position: absolute;
  top: 8px;
  right: 8px;
}
.airp-character-more button {
  display: inline-flex;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--airp-scrim-bg);
  backdrop-filter: blur(8px);
  border: var(--airp-hairline) solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  box-shadow: none;
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    opacity var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-character-item:hover .airp-character-more button,
.airp-character-item:focus-within .airp-character-more button,
.airp-character-more button[aria-expanded="true"] {
  background: var(--airp-scrim-hover);
}
.airp-landing-report {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  padding: 10px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-batch {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-module-platform);
}
.airp-batch-count {
  font-size: 13px;
  line-height: 20px;
  color: var(--airp-muted);
}
.airp-batch-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}
/* The native Modal keeps its header and footer outside the scrolling body. */
.airp-modal-content {
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.airp-opening-picker-navigation {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-bottom: 12px;
}
.airp-opening-picker-preview {
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-opening-picker-preview > p:first-child {
  margin-top: 0;
}
.airp-modal-content > div:last-child {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: auto;
}
.airp-editor-heading {
  margin: 20px 0 4px;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-editor-fields > .airp-editor-heading:first-child {
  margin-top: 0;
}
.airp-editor-summary {
  margin: 0 0 4px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 14px;
  line-height: 22px;
}
.airp-editor-error {
  margin: 0 0 12px;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 20px;
}
.airp-editor-notice {
  margin: 6px 0 0;
  color: var(--airp-muted);
  font-size: 12px;
  line-height: 18px;
}
.airp-editor-status {
  flex: 1;
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
}
.airp-setting,
.airp-setting-stacked {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  padding: 16px 0;
}
.airp-setting {
  display: flex;
  align-items: center;
  gap: 8px;
}
.airp-setting-stacked {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.airp-setting-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 4px;
  min-width: 0;
  padding-right: 16px;
}
.airp-setting-title {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
}
.airp-setting-desc {
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
}
.airp-setting-control {
  flex: none;
  width: 240px;
  max-width: 45%;
}
.airp-setting-stacked > textarea {
  margin-top: 4px;
}
.airp-setting-toggle {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 24px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  padding: 16px 0;
}
.airp-setting-toggle > .airp-setting-text {
  padding-right: 0;
}
/* A control that carries its own visible label elsewhere keeps the text for
   assistive technology only. */
.airp-visually-hidden-label > span {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.airp-check-list {
  display: flex;
  flex-direction: column;
}
.airp-check-list > label {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm);
}
.airp-check-list > label:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-field-hint {
  display: block;
  margin-top: 6px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.airp-cover {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}
.airp-rule {
  margin: 0 0 16px;
  padding: 0 16px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
}
.airp-rule-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-rule-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.airp-rule-add {
  align-self: flex-start;
  margin-top: 8px;
}
.airp-details {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-details > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 14px 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  cursor: pointer;
  list-style: none;
}
.airp-details > summary::-webkit-details-marker {
  display: none;
}
.airp-details > summary::before {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform 0.15s ease;
}
.airp-details[open] > summary::before {
  transform: rotate(45deg);
}
.airp-details > summary:hover {
  color: var(--dsw-alias-label-primary);
}
.airp-details > :not(summary) {
  margin-top: 0;
}
.airp-details > :last-child {
  border-bottom: 0;
}
.airp-code {
  font-size: 12px;
  line-height: 1.6;
}
@media (prefers-reduced-motion: reduce) {
  .airp-details > summary::before {
    transition: none;
  }
}
.airp-cover-view {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 96px;
  aspect-ratio: 1;
  overflow: hidden;
  border: 0.5px solid var(--airp-line);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
}
.airp-cover-view > img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 25%;
}
.airp-cover-blank {
  font-size: 32px;
  line-height: 1;
  color: var(--dsw-alias-label-tertiary);
}
.airp-cover-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.airp-greetings {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-greetings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
}
.airp-greetings-empty {
  margin: 8px 0 0;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}
.airp-greeting {
  margin-top: 12px;
  padding: 12px;
  border: 0.5px solid var(--airp-line);
  border-radius: var(--dsw-radius-md);
}
.airp-greeting-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 28px;
  margin-bottom: 6px;
  color: var(--airp-muted);
  font-size: 12px;
  line-height: 18px;
}
.airp-greeting textarea {
  min-height: 0;
}
.airp-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.airp-tags > span:last-child {
  flex: 1;
  min-width: 180px;
}
.airp-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 4px 1px 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: 999px;
  corner-shape: round;
  font-size: 11px;
  line-height: 17px;
  font-weight: 500;
}
.airp-tag button {
  padding: 0 3px;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.airp-tag button:hover {
  color: var(--dsw-alias-label-primary);
}
.airp-editor-depth {
  padding: 12px 0;
}

.airp-binding {
  display: flex;
  flex-direction: column;
}
.airp-binding-empty {
  padding: 16px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
}
.airp-binding-empty > p {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
}
.airp-binding-empty > p + p {
  margin-top: 4px;
}
.airp-binding-pending {
  margin: 12px 0 0;
  padding: 12px;
  border-radius: var(--dsw-radius-md);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
}
.airp-binding-pendingrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.airp-binding-pendingrow select {
  flex: 1;
  min-width: 0;
}
.airp-binding-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 4px;
  border: 0.5px solid var(--airp-line);
  border-radius: var(--dsw-radius-md);
}
.airp-binding-list > label {
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm);
}
.airp-binding-list > label:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
@media (prefers-reduced-motion: reduce) {
  .airp-character-card {
    transition: none;
  }
}

@container (max-width:640px) {
  .airp-character-picker {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
}
@media (max-width: 600px) {
  .airp-modal {
    width: calc(100vw - 20px);
  }
}
[data-airp] :is(button, a, input, select, textarea, summary):focus-visible {
  outline: var(--dsw-focus-ring-width) solid
    var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.airp-native-dock {
  padding: 0 4px 6px;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.airp-story-toolbar {
  display: flex;
  justify-content: center;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  padding: 6px 0;
}
.airp-session-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.airp-resource-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.airp-resource-heading-text {
  min-width: 0;
  flex: 1;
}
.airp-resource-breadcrumb {
  display: block;
  padding-left: 10px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.airp-resource-name-input {
  width: 100%;
  max-width: 520px;
}
.airp-resource-name-input input {
  font-size: 18px;
  font-weight: 500;
}
.airp-resource-save {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: none;
}
.airp-resource-save > span {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.airp-resource-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.airp-resource-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overflow-wrap: anywhere;
  padding-bottom: 12px;
}
.airp-resource-editor-scroll {
  padding-right: 4px;
}
.airp-catalog-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 2px 12px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.airp-catalog-list {
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill);
  overflow: hidden;
}
.airp-catalog-list:empty {
  display: none;
}
.airp-catalog-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 14px 0 0;
  min-width: 0;
}
.airp-catalog-row + .airp-catalog-row {
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-catalog-row:has(.airp-catalog-open[aria-pressed="true"]) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-catalog-select {
  margin-left: 12px;
  flex: none;
}
.airp-catalog-pagination {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
  flex: none;
}
.airp-batch .airp-resource-error {
  display: block;
  width: 100%;
  margin: 0;
}
.airp-batch .airp-resource-error p {
  margin: 4px 0;
}
.airp-batch-report {
  display: block;
  flex: none;
  max-height: 160px;
  overflow: auto;
  margin-bottom: 12px;
}
.airp-batch-report p {
  margin: 4px 0;
}
.airp-catalog-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-catalog-open {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
  flex: 1;
  padding: 16px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.airp-resource-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
}
.airp-catalog-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-weight: 500;
}
.airp-catalog-open > svg {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}
.airp-resource-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 56px 16px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.airp-resource-empty h2 {
  margin: 8px 0 0;
  font-size: 15px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-resource-empty p {
  margin: 0;
  font-size: 13px;
}
.airp-resource-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  margin: 0 0 16px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.airp-draft-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  margin: 0 0 12px;
  background: var(--dsw-alias-bg-module-platform);
  border-radius: var(--dsw-radius-lg);
  font-size: 13px;
}
.airp-draft-notice > span {
  flex: 1;
  min-width: 0;
}
.airp-draft-notice strong {
  font-weight: 500;
}
.airp-draft-notice small {
  display: block;
  color: var(--dsw-alias-label-secondary);
}
.airp-resource-pagination {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex: none;
  padding: 16px 0 20px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.airp-page-buttons,
.airp-page-size {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
}
.airp-page-size select {
  height: 28px;
  font-size: 12px;
}
.airp-page-buttons > span {
  min-width: 44px;
  text-align: center;
}
.airp-resource-fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.airp-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: -4px 0 16px;
}
.airp-filter-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.airp-selection-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 8px 12px;
  margin-bottom: 14px;
  background: var(--dsw-alias-bg-module-platform);
  border-radius: var(--dsw-radius-md);
  font-size: 12px;
}
.airp-selection-bar > *,
.airp-batch > * {
  min-width: 0;
}
.airp-entry {
  border: 0.5px solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-settings-card-fill);
  margin-bottom: 8px;
  overflow: hidden;
}
.airp-entry-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  min-height: 44px;
  box-sizing: border-box;
}
.airp-entry-head:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-entry-open {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.airp-entry-open > svg {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.airp-entry-identity {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.airp-entry-title {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.airp-entry-subtitle {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 480px;
}
.airp-entry-mode {
  font-size: 11px;
  line-height: 16px;
  padding: 2px 6px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
  flex: none;
}
.airp-entry-form {
  padding: 20px 24px 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-settings-card-fill);
}
.airp-resource-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
  margin-bottom: 18px;
}
.airp-resource-field,
.airp-entry-form > label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-resource-field-wide {
  grid-column: 1/-1;
}
.airp-resource-field > span:has(input) {
  width: 100%;
  box-sizing: border-box;
}
.airp-resource-field-label {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.airp-resource-hint {
  font-size: 12px;
  line-height: 18px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
  margin: 0;
}
.airp-entry-form > label {
  margin-bottom: 16px;
}
.airp-entry-form textarea,
.airp-resource-dialog textarea {
  font-size: 14px;
  line-height: 22px;
  padding: 12px;
  min-height: 0;
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l4);
}
.airp-entry-form select,
.airp-resource-dialog select,
.airp-resource-library select {
  height: 36px;
  font-size: 13px;
  border-color: var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
}
.airp-body-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  margin: 2px 0 6px;
}
.airp-resource-group {
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  margin-top: 18px;
}
.airp-resource-group > summary {
  padding: 14px 0;
  cursor: pointer;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.airp-resource-group > .airp-resource-fields {
  padding: 4px 0 10px;
}
.airp-entry-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
.airp-danger-action {
  color: var(--dsw-alias-state-error-primary);
}
.airp-preset-order {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  align-items: center;
  padding-bottom: 24px;
}
.airp-preset-order h2 {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  margin: 0 0 4px;
}
.airp-prompt-number {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  min-width: 20px;
  text-align: right;
}
.airp-resource-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 16px 0;
}
.airp-preset-editor > .airp-entry .airp-details {
  margin-top: 16px;
}
.airp-resource-dialog {
  width: min(640px, 100%);
  max-height: 100%;
  font-size: 14px;
  line-height: 22px;
  container-type: inline-size;
}
.airp-persona-dialog {
  width: min(720px, 100%);
}
.airp-settings-dialog {
  max-height: 100%;
  height: min(720px, 100%);
  font-size: 14px;
  line-height: 22px;
  container-type: inline-size;
}
.airp-settings-dialog:not(.airp-modal-md) {
  width: min(760px, 100%);
}
.airp-resource-description {
  font-size: 14px;
  line-height: 22px;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
}
.airp-persona-form > .airp-resource-field {
  margin-bottom: 20px;
}
.airp-persona-binding {
  padding-top: 18px;
}
.airp-persona-binding h3 {
  font-size: 14px;
  font-weight: 500;
  margin: 0 0 4px;
}
.airp-persona-binding > .airp-resource-fields {
  margin-top: 16px;
}
.airp-persona-catalog {
  display: flex;
  flex-direction: column;
  min-height: 300px;
  height: 55vh;
  max-height: 100%;
}
.airp-global-settings-notice {
  margin-bottom: 12px;
}
.airp-global-settings .airp-setting-text {
  padding-right: 20px;
}
.airp-global-settings .airp-check-list {
  max-height: 220px;
  overflow: auto;
  margin-top: 12px;
}
.airp-global-settings .airp-setting-control {
  width: 190px;
}
.airp-global-settings-control {
  flex: none;
  width: 200px;
  max-width: 45%;
  min-width: 0;
}
.airp-global-settings-control .airp-select-wrap,
.airp-global-settings-control .airp-select-trigger {
  width: 100%;
}
.airp-setting-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 4px;
  row-gap: 0;
}
.airp-setting-title-row > .airp-help-tip {
  display: contents;
}
.airp-setting-number-field {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex: none;
}
.airp-setting-number-input {
  width: 96px;
}
.airp-setting-unit {
  min-width: 16px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-settings-advanced {
  margin-top: 8px;
}
.airp-settings-advanced-row {
  min-height: 44px;
  padding: 8px 0;
  font-size: 14px;
  line-height: 22px;
}
.airp-settings-advanced-body .airp-setting:last-child,
.airp-settings-advanced-body .airp-setting-toggle:last-child {
  border-bottom: 0;
}
.airp-worldbook-empty-create {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 0 4px;
}
.airp-worldbook-quick-create {
  display: flex;
  align-items: center;
  gap: 8px;
}
.airp-worldbook-quick-create > *:first-child {
  flex: 1;
  min-width: 0;
}
.airp-global-settings .airp-editor-heading {
  margin-top: 0;
}
.airp-settings-page {
  box-sizing: border-box;
  min-width: 0;
  width: 100%;
  font-size: 14px;
  line-height: 22px;
  container-type: inline-size;
}
.airp-settings-page .airp-global-settings .airp-setting:first-child {
  padding-top: 4px;
}
.airp-settings-page .airp-global-settings .airp-setting:last-child {
  border-bottom: 0;
}
.airp-settings-page-footer {
  position: sticky;
  bottom: -1px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 0 0;
  margin-top: 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
}
.airp-settings-page textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  resize: vertical;
}
.airp-settings-page textarea.airp-code {
  font-size: 12px;
}
@container (max-width:400px) {
  .airp-settings-page-footer {
    flex-wrap: wrap;
  }
  .airp-settings-page-footer .airp-editor-status {
    flex-basis: 100%;
  }
}
.airp-choice-dialog {
  width: min(480px, 100%);
  max-height: 100%;
  font-size: 14px;
  line-height: 22px;
}
.airp-choice-dialog .airp-modal-content > div:last-child {
  margin-top: 4px;
}
.airp-choice-search {
  display: flex;
  flex: none;
  margin-bottom: 14px;
}
.airp-choice-filters {
  display: flex;
  gap: 4px;
  padding-bottom: 12px;
}
.airp-choice-filters button {
  border: 0;
  border-radius: var(--dsw-radius-sm);
  padding: 5px 10px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.airp-choice-filters button[aria-pressed="true"] {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}
.airp-choice-list {
  max-height: 45vh;
  min-height: 100px;
  overflow: auto;
  margin: 0 -8px;
  padding: 0 8px;
}
.airp-choice-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 12px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.airp-choice-option > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-choice-option > svg {
  flex: none;
}
.airp-choice-option:hover,
.airp-choice-option[aria-pressed="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-choice-book {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-choice-book-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}
.airp-choice-book-text strong {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}
.airp-choice-book-text span,
.airp-choice-book-text small {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}
.airp-choice-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}
.airp-choice-footer > button:last-child {
  margin-left: auto;
}
.airp-choice-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  margin: 0;
}
.airp-switch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 180px;
  min-height: 28px;
  padding: 0 8px;
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  border-radius: var(--dsw-radius-sm);
}
.airp-switch > svg {
  flex: none;
}
.airp-switch-full {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.airp-switch-short {
  display: none;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.airp-resource-library :is(button, select, textarea):focus-visible,
.airp-resource-dialog :is(button, select, textarea):focus-visible,
.airp-choice-option:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
@container (max-width:600px) {
  .airp-resource-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
  }
  .airp-resource-header {
    gap: 12px;
  }
  .airp-resource-save > span {
    display: none;
  }
  .airp-resource-header > button {
    padding: 0 10px;
  }
  .airp-filter-bar,
  .airp-preset-order {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
  .airp-entry-form {
    padding: 16px;
  }
  .airp-entry-head {
    gap: 6px;
    padding: 8px 10px;
  }
  .airp-entry-mode {
    display: none;
  }
  .airp-entry-subtitle {
    max-width: 180px;
  }
  .airp-global-settings .airp-setting {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
  .airp-global-settings .airp-setting-control {
    max-width: 100%;
    width: 100%;
  }
  .airp-resource-pagination {
    padding: 12px 0;
  }
  .airp-catalog-open {
    padding: 12px;
    gap: 10px;
  }
}
@container (max-width:600px) {
  .airp-selection-bar .airp-batch-actions,
  .airp-batch .airp-batch-actions {
    margin-left: 0;
    flex-basis: 100%;
  }
}
@container (max-width:600px) {
  .airp-filter-controls {
    flex-wrap: wrap;
    max-width: 100%;
    width: 100%;
  }
}
@container (max-width:560px) {
  .airp-switch-full {
    display: none;
  }
  .airp-switch-short {
    display: inline;
  }
  .airp-switch {
    max-width: 96px;
  }
}
@media (pointer: coarse) {
  .airp-modal button:not([role="switch"]),
  .airp-resource-library button:not([role="switch"]),
  .airp-choice-dialog button,
  .airp-switch {
    min-height: 44px;
    min-width: 44px;
  }
  .airp-resource-library input,
  .airp-resource-library textarea,
  .airp-resource-library select,
  .airp-resource-dialog input,
  .airp-resource-dialog textarea,
  .airp-resource-dialog select,
  .airp-choice-dialog input {
    font-size: 16px;
  }
  .airp-resource-library label:has(input[type="checkbox"]),
  .airp-resource-dialog label:has(input[type="checkbox"]) {
    min-height: 44px;
    min-width: 44px;
    box-sizing: border-box;
    display: flex;
    align-items: center;
  }
  .airp-entry-head {
    min-height: 56px;
  }
}
.airp-resource-heading-text {
  overflow: hidden;
}
.airp-resource-name-input {
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.airp-resource-name-input input {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
}
/* Character library organization: filter chips, sort, star button, tags, modals */
.airp-character-org-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex: none;
  padding-bottom: 16px;
}
.airp-character-filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
  flex: 1;
}
.airp-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: var(--airp-hairline) solid var(--airp-line);
  border-radius: 999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  transition:
    border-color var(--airp-dur-fast) var(--airp-ease-out),
    background var(--airp-dur-fast) var(--airp-ease-out),
    color var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-filter-chip:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.airp-filter-chip[aria-pressed="true"] {
  border-color: var(--dsw-alias-button-ghost-active-border, var(--airp-accent));
  background: var(--dsw-alias-button-ghost-active-fill);
  color: var(--airp-accent);
  font-weight: 500;
}
.airp-filter-chip-manage {
  border-style: dashed;
}
.airp-filter-chip-count {
  font-size: 11px;
  opacity: 0.78;
}
.airp-character-sort {
  flex: none;
  min-width: 148px;
}
.airp-character-star {
  position: absolute;
  top: 8px;
  left: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 999px;
  corner-shape: round;
  background: var(--airp-scrim-bg);
  backdrop-filter: blur(8px);
  border: var(--airp-hairline) solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  opacity: 0;
  transition:
    background var(--airp-dur-fast) var(--airp-ease-out),
    color var(--airp-dur-fast) var(--airp-ease-out),
    opacity var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-character-item:hover .airp-character-star,
.airp-character-item:focus-within .airp-character-star,
.airp-character-star[data-starred="true"] {
  opacity: 1;
}
.airp-character-star:hover:not(:disabled) {
  background: var(--airp-scrim-hover);
  color: var(--dsw-alias-label-primary);
}
.airp-character-star[data-starred="true"] {
  color: #d97706;
}
@media (pointer: coarse) {
  .airp-character-star {
    opacity: 0.9;
  }
}
.airp-character-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 4px 0 2px;
}
.airp-character-tag {
  display: inline-block;
  max-width: 100%;
  padding: 1px 7px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-tag-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.airp-tag-create-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.airp-tag-create-row > :first-child {
  flex: 1;
  min-width: 0;
}
.airp-tag-checklist,
.airp-tag-manager-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 300px;
  overflow-y: auto;
}
.airp-tag-check-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.airp-tag-check-row:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-tag-check-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l4);
  font-size: 12px;
  line-height: 1;
}
.airp-tag-check-box[data-state="true"],
.airp-tag-check-box[data-state="mixed"] {
  border-color: var(--airp-accent);
  background: var(--airp-accent);
  color: var(--dsw-alias-button-primary-text, #fff);
}
.airp-tag-check-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-tag-check-hint {
  font-size: 12px;
  color: var(--airp-muted);
}
.airp-tag-manager-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.airp-tag-manager-label {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-tag-manager-usage {
  font-size: 12px;
  color: var(--airp-muted);
  flex: none;
}
.airp-tag-manager-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
/* Quote color settings & markdown host wrapper */
.airp-colored-markdown {
  min-width: 0;
}
.airp-quote-color-setting {
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
  border: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-quote-color-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.airp-quote-color-swatches {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.airp-quote-swatch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: var(--airp-hairline) solid var(--airp-line);
  border-radius: 999px;
  corner-shape: round;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.airp-quote-swatch[data-active="true"] {
  border-color: var(--dsw-alias-button-ghost-active-border, var(--airp-accent));
  background: var(--dsw-alias-button-ghost-active-fill);
  color: var(--airp-accent);
  font-weight: 500;
}
.airp-quote-swatch-dot {
  width: 12px;
  height: 12px;
  border-radius: 999px;
  corner-shape: round;
  flex: none;
  border: var(--airp-hairline) solid rgb(0 0 0 / 0.14);
}
.airp-quote-swatch-custom input[type="color"] {
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}
.airp-quote-color-preview {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
`;
