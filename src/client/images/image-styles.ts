export const imageStyles: string = `
/* ============================================================================
 * 1. Chat In-Flow Illustration (Pure Image Focus, Minimal Chrome)
 * ============================================================================ */
.airp-img-figure {
  position: relative;
  margin: 14px 0;
  width: 100%;
  min-width: 0;
}

.airp-img-size-small { max-width: min(360px, 100%); }
.airp-img-size-medium { max-width: min(540px, 100%); }
.airp-img-size-large { max-width: min(760px, 100%); }
.airp-img-size-full { max-width: 100%; }

.airp-img-frame {
  display: block;
  width: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: var(--dsw-radius-lg, 12px);
  background: transparent;
  cursor: zoom-in;
  overflow: hidden;
}

.airp-img-frame img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-module-platform);
}

.airp-img-hover-bar {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(15, 18, 24, 0.72);
  border: 0.5px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(8px);
  color: #fff;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--airp-dur-fast, 120ms) var(--airp-ease-out, ease);
}

@media (hover: hover) {
  .airp-img-figure:hover .airp-img-hover-bar,
  .airp-img-figure:focus-within .airp-img-hover-bar {
    opacity: 1;
    pointer-events: auto;
  }
}

@media (hover: none) {
  .airp-img-hover-bar {
    display: none;
  }
}

.airp-img-hover-pager {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding-right: 4px;
  margin-right: 2px;
  border-right: 0.5px solid rgba(255, 255, 255, 0.2);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.airp-img-hover-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.92);
  cursor: pointer;
  transition: background var(--airp-dur-fast, 120ms) ease;
}

.airp-img-hover-icon:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
}

.airp-img-hover-icon:disabled {
  opacity: 0.4;
  cursor: default;
}

.airp-img-live-pill {
  position: absolute;
  left: 10px;
  bottom: 10px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(15, 18, 24, 0.76);
  backdrop-filter: blur(8px);
  color: #fff;
  font-size: 12px;
  line-height: 18px;
}

.airp-img-pill-cancel {
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: rgba(255, 255, 255, 0.8);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.airp-img-pill-cancel:hover:not(:disabled) {
  color: #fff;
  text-decoration: underline;
}

.airp-img-inline-error {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}

.airp-img-collapsed {
  margin: 10px 0;
}

.airp-img-status-strip {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin: 12px 0;
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-module-platform);
  font-size: 13px;
  line-height: 20px;
  overflow: hidden;
}

.airp-img-status-strip[data-tone="error"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-module-platform));
}

.airp-img-status-strip[data-tone="warning"] {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, var(--dsw-alias-bg-module-platform));
}

.airp-img-status-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 200px;
  color: var(--dsw-alias-label-secondary);
}

.airp-img-status-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  margin-left: auto;
}

.airp-img-status-track {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
}

.airp-img-status-fill {
  height: 100%;
  background: var(--dsw-alias-state-business-primary);
  transition: width 220ms ease;
}

.airp-img-status-fill-indeterminate {
  width: 32%;
  opacity: 0.65;
  animation: airp-img-plan-progress 1.8s ease-in-out infinite;
}

@keyframes airp-img-plan-progress {
  from { transform: translateX(-100%); }
  to { transform: translateX(320%); }
}

.airp-img-plan-card {
  min-width: 0;
  margin: 12px 0;
  overflow: hidden;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-module-platform);
}

.airp-img-plan-strip {
  margin: 0;
  border-radius: 0;
}

.airp-img-plan-meta {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.airp-img-plan-meta span {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-sm, 4px);
  background: var(--dsw-alias-bg-page);
}

.airp-img-plan-drawer {
  display: grid;
  gap: 12px;
  padding: 12px;
  border-top: 1px solid var(--dsw-alias-border-primary);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.airp-img-plan-info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 8px 12px;
  margin: 0;
}

.airp-img-plan-info dt { color: var(--dsw-alias-label-tertiary); }
.airp-img-plan-info dd { margin: 2px 0 0; overflow-wrap: anywhere; }

.airp-img-plan-events {
  display: grid;
  gap: 6px;
  max-height: 180px;
  overflow: auto;
  padding: 0;
  margin: 0;
  list-style: none;
}

.airp-img-plan-event {
  display: grid;
  grid-template-columns: 48px 34px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px;
  overflow-wrap: anywhere;
}

.airp-img-plan-event time {
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.airp-img-plan-event-kind {
  text-align: center;
  border-radius: var(--dsw-radius-sm, 4px);
  background: var(--dsw-alias-bg-page);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}

.airp-img-plan-stream-block { min-width: 0; }
.airp-img-plan-stream-block h4 { margin: 0 0 6px; font-size: 12px; font-weight: 500; }

.airp-img-plan-stream {
  box-sizing: border-box;
  max-height: 220px;
  overflow: auto;
  margin: 0;
  padding: 10px;
  border-radius: var(--dsw-radius-sm, 4px);
  background: var(--dsw-alias-bg-page);
  font: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.airp-img-plan-card > .airp-img-inline-error { margin: 0; padding: 8px 12px; }

@media (prefers-reduced-motion: reduce) {
  .airp-img-status-fill-indeterminate { animation: none; }
}

/* ============================================================================
 * 2. Full-Screen Dark-Stage Image Viewer (Lightbox)
 * ============================================================================ */
.airp-img-viewer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  box-sizing: border-box;
  width: 100vw;
  max-width: 100vw;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  padding: max(12px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right))
    max(14px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
  color: #f4f6fb;
}

.airp-img-viewer-mask {
  position: absolute;
  inset: 0;
  background: rgba(10, 12, 16, 0.88);
  backdrop-filter: blur(12px);
}

.airp-img-viewer-close {
  position: absolute;
  top: max(14px, env(safe-area-inset-top));
  right: max(14px, env(safe-area-inset-right));
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0.5px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: rgba(24, 28, 36, 0.78);
  color: #fff;
  cursor: pointer;
}

.airp-img-viewer-close:hover {
  background: rgba(42, 48, 60, 0.92);
}

.airp-img-viewer-layout {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  align-items: stretch;
  gap: 16px;
}

.airp-img-viewer-stage {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  place-items: center;
  overflow: auto;
}

.airp-img-viewer-img {
  display: block;
  max-width: 100%;
  max-height: calc(100dvh - 108px);
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--dsw-radius-md, 8px);
  touch-action: auto;
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
}

.airp-img-viewer-empty {
  padding: 24px;
  text-align: center;
  color: rgba(255, 255, 255, 0.72);
}

.airp-img-viewer-drawer {
  width: 340px;
  max-width: 100%;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  margin-top: 42px;
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  border: 0.5px solid var(--dsw-alias-border-l3);
  overflow-y: auto;
  box-shadow: var(--dsw-elevation-prominent);
}

.airp-img-viewer-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.airp-img-viewer-drawer-head h3 {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}

.airp-img-viewer-meta {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.airp-img-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  margin: 0;
}

.airp-img-meta-grid dt {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.airp-img-meta-grid dd {
  margin: 2px 0 0;
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.airp-img-meta-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.airp-img-meta-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.airp-img-meta-code {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 180px;
  overflow-y: auto;
}

.airp-img-viewer-error {
  position: relative;
  z-index: 2;
  align-self: center;
  margin-bottom: 8px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(180, 35, 24, 0.85);
  color: #fff;
  font-size: 13px;
  line-height: 20px;
}

.airp-img-viewer-bar {
  position: relative;
  z-index: 2;
  align-self: center;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 10px;
  padding: 5px 8px;
  max-width: 100%;
  border-radius: 14px;
  background: rgba(24, 28, 36, 0.84);
  border: 0.5px solid rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(10px);
}

.airp-img-viewer-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.airp-img-viewer-counter {
  padding: 0 6px;
  font-size: 13px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  color: rgba(255, 255, 255, 0.85);
}

.airp-img-viewer-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: rgba(255, 255, 255, 0.92);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--airp-dur-fast, 120ms) ease;
}

.airp-img-viewer-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
}

.airp-img-viewer-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.airp-img-viewer-btn.is-danger:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.22);
  color: #fecaca;
}

/* ============================================================================
 * 3. Image Studio Management Center & Unified Form Controls
 * ============================================================================ */
.airp-setting-inline-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.airp-image-studio .airp-studio-tabs-shell {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.airp-image-studio .airp-page-tabpanel:not([hidden]) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.airp-studio-page-body {
  box-sizing: border-box;
  padding: 4px 0 24px;
}

.airp-studio-banner {
  margin-bottom: 16px;
}

.airp-studio-footer,
.airp-studio-sticky-footer {
  flex: none;
  padding: 12px 0 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  background: transparent;
}

.airp-studio-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.airp-studio-sections {
  gap: 28px;
}

.airp-studio-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.airp-studio-card {
  padding: 0 18px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1));
  min-width: 0;
}

.airp-studio-backend-card {
  padding-bottom: 18px;
}

.airp-studio-backend-body {
  padding-top: 16px;
}

.airp-image-studio .airp-global-settings > :is(.airp-setting, .airp-setting-toggle, .airp-setting-stacked):last-child {
  border-bottom: 0;
}
.airp-image-studio .airp-global-settings-control {
  width: 240px;
  max-width: 40%;
}
.airp-image-studio .airp-global-settings-control > *,
.airp-image-studio .airp-studio-service-picker > * {
  width: 100%;
  min-width: 0;
}
@container (max-width: 600px) {
  .airp-image-studio .airp-global-settings-control {
    width: 100%;
    max-width: 100%;
  }
  .airp-image-studio .airp-studio-service-picker {
    width: 100%;
  }
}

.airp-studio-group-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 0 2px;
}

.airp-studio-group-head h3 {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.airp-studio-group-head p {
  margin: 2px 0 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.airp-studio-subsection {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.airp-studio-subsection + .airp-studio-subsection {
  padding-top: 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.airp-studio-subsection h4 {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.airp-studio-subsection .airp-field-hint {
  margin-top: 2px;
}

.airp-studio-entry-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.airp-studio-entry-list > .airp-entry {
  margin-bottom: 0;
}

.airp-studio-card .airp-studio-entry,
.airp-studio-card .airp-studio-section-box {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l3);
}

.airp-studio-card .airp-studio-entry .airp-entry-form {
  background: var(--dsw-alias-bg-layer-1);
}

.airp-studio-entry .airp-resource-fields,
.airp-studio-section-box .airp-resource-fields {
  margin-bottom: 0;
}

.airp-studio-section-box {
  padding: 14px 16px;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1));
}
.airp-studio-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.airp-studio-toolbar-btns {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.airp-studio-ml-auto {
  margin-left: auto;
}

.airp-studio-service-picker {
  width: 240px;
  max-width: 100%;
}

.airp-studio-service-picker .airp-select-wrap,
.airp-studio-service-picker .airp-select-trigger {
  width: 100%;
}

.airp-studio-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.airp-studio-bar-select {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1 1 240px;
  max-width: 360px;
  min-width: 0;
}

.airp-studio-bar-select .airp-select-wrap,
.airp-studio-bar-select .airp-select-trigger {
  width: 100%;
}

/* Unified Field & Input Sizing — Guaranteed Zero Text Clipping */
.airp-studio-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.airp-studio-label {
  display: block;
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.airp-studio-input {
  display: flex;
  width: 100%;
  height: 36px;
  min-height: 36px;
  padding: 0 12px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md, 8px);
}

.airp-studio-input input {
  height: 100%;
  padding: 0;
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
}

.airp-code-input input {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
  font-size: 13px;
}

.airp-studio-field .airp-select-wrap,
.airp-studio-field .airp-select-trigger {
  width: 100%;
}

.airp-studio-field textarea {
  min-height: 76px;
  padding: 8px 12px;
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
}

.airp-studio-inline-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  min-width: 0;
}

.airp-studio-inline-row > .airp-studio-field,
.airp-studio-inline-row > .airp-studio-input,
.airp-studio-flex-1 {
  flex: 1;
  min-width: 0;
}

.airp-studio-flex-1 .airp-select-wrap,
.airp-studio-flex-1 .airp-select-trigger {
  width: 100%;
}

.airp-studio-size-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.airp-studio-check-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 20px;
  padding-top: 4px;
}

.airp-studio-secret {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.airp-studio-adv-body {
  padding-top: 10px;
}

.airp-studio-adv-body > .airp-collapsible-inner {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.airp-studio-chevron-open {
  transform: rotate(90deg);
}

.airp-studio-entry .airp-entry-open > svg {
  transition: transform var(--airp-dur-fast, 120ms) ease;
}

.airp-studio-subcard {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
  padding: 12px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-module-platform);
}

.airp-studio-subcard-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.airp-img-artist-preview {
  display: block;
  width: min(100%, 220px);
  max-height: 280px;
  object-fit: contain;
  border-radius: var(--dsw-radius-md, 8px);
}

/* ============================================================================
 * 4. Character Profiles, Reference Library & Artwork Gallery
 * ============================================================================ */
.airp-studio-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.airp-studio-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.airp-studio-toggle-text .airp-field-hint {
  margin-top: 0;
}

.airp-studio-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.airp-studio-filter-chip {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.airp-studio-filter-chip:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.airp-studio-filter-chip[aria-pressed="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}

.airp-studio-profile-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.airp-studio-profile-card[data-disabled="true"] {
  background: var(--dsw-alias-bg-module-platform);
  border-color: var(--dsw-alias-border-l2);
}

.airp-studio-profile-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.airp-studio-profile-identity {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 180px;
}

.airp-studio-profile-avatar {
  width: 32px;
  height: 32px;
  border-radius: var(--dsw-radius-sm, 6px);
  object-fit: cover;
  flex: none;
  border: 0.5px solid var(--dsw-alias-border-l3);
}

.airp-studio-profile-avatar-sm {
  width: 24px;
  height: 24px;
}

.airp-studio-profile-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.airp-studio-profile-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.airp-studio-profile-title strong {
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.airp-studio-profile-aliases {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}

.airp-studio-profile-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
}

.airp-studio-profile-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.airp-studio-profile-card[data-disabled="true"] .airp-studio-profile-identity,
.airp-studio-profile-card[data-disabled="true"] .airp-studio-profile-body {
  opacity: 0.55;
}

.airp-studio-global-row {
  margin-bottom: 0;
  transition: background 0.14s ease, border-color 0.14s ease;
}

.airp-studio-global-row[data-disabled="true"] {
  background: var(--dsw-alias-bg-module-platform);
  border-color: var(--dsw-alias-border-l2);
}

.airp-studio-global-row-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
}

.airp-studio-global-row-head:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.airp-studio-global-row-head .airp-entry-open {
  gap: 8px;
  padding: 2px 0;
}

.airp-studio-global-row-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.airp-studio-global-row-title strong {
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.airp-studio-global-row[data-disabled="true"] .airp-entry-open {
  opacity: 0.58;
}

.airp-studio-global-row-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.airp-studio-global-row-body .airp-field-hint {
  margin-top: 0;
}
.airp-studio-trait-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
  gap: 8px 16px;
  margin: 0;
}

.airp-studio-trait-grid dt {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.airp-studio-trait-grid dd {
  margin: 2px 0 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.airp-studio-linked-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 4px;
}

.airp-studio-linked-ref {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px 3px 3px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-module-platform);
  font-size: 12px;
  line-height: 18px;
}

.airp-studio-linked-ref img {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  object-fit: cover;
}

.airp-studio-ref-picker {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
  gap: 10px;
}

.airp-studio-ref-option {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-1);
}

.airp-studio-ref-option[data-checked="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1));
}

.airp-studio-ref-option img {
  width: 100%;
  aspect-ratio: 3 / 4;
  object-fit: cover;
  border-radius: var(--dsw-radius-sm, 6px);
}

.airp-studio-collapsible-group {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
  padding-bottom: 8px;
}

.airp-studio-group-pad {
  padding-top: 8px;
}

.airp-studio-delta-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
}

.airp-studio-media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
}

.airp-studio-media-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  border-radius: var(--dsw-radius-lg, 12px);
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1));
  overflow: hidden;
  transition: border-color var(--airp-dur-fast, 120ms) ease;
}

.airp-studio-media-card[data-selected="true"] {
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 1.5px var(--dsw-alias-state-business-primary);
}

.airp-studio-media-thumb {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: var(--dsw-alias-bg-module-platform);
  cursor: pointer;
  overflow: hidden;
}

.airp-studio-media-thumb img {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  object-fit: cover;
  transition: transform 200ms var(--airp-ease-out, ease);
}

@media (hover: hover) {
  .airp-studio-media-thumb:hover img {
    transform: scale(1.02);
  }
}

.airp-studio-media-missing {
  display: grid;
  place-items: center;
  aspect-ratio: 3 / 4;
  padding: 16px;
  text-align: center;
  font-size: 13px;
  color: var(--dsw-alias-label-tertiary);
  background: var(--dsw-alias-bg-module-platform);
}

.airp-studio-media-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
  min-width: 0;
}

.airp-studio-media-title {
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.airp-studio-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.airp-studio-media-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 2px;
}

.airp-studio-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 140px;
  padding: 20px;
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-lg, 12px);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-family: inherit;
  cursor: pointer;
  transition: border-color var(--airp-dur-fast, 120ms) ease;
}

.airp-studio-dropzone:hover:not(:disabled) {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-label-primary);
}

.airp-studio-dropzone strong {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.airp-studio-dropzone span {
  font-size: 12px;
  line-height: 18px;
}

.airp-studio-dropzone-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.airp-studio-dropzone-preview img {
  max-height: 160px;
  max-width: 100%;
  border-radius: var(--dsw-radius-md, 8px);
  object-fit: contain;
}

.airp-studio-gallery-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.airp-studio-gallery-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.airp-studio-gallery-head h3 {
  margin: 0;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}

.airp-studio-gallery-check {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 4px 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  background: rgba(15, 18, 24, 0.72);
  backdrop-filter: blur(6px);
  color: #fff;
}
.airp-studio-gallery-check label {
  color: #fff;
}

.airp-studio-gallery-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.airp-studio-gallery-meta span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .airp-img-viewer-layout {
    flex-direction: column;
  }
  .airp-img-viewer-drawer {
    width: 100%;
    margin-top: 0;
    max-height: 44dvh;
    box-sizing: border-box;
  }
  .airp-studio-media-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .airp-studio-inline-row {
    flex-wrap: wrap;
  }
}

@media (pointer: coarse) {
  .airp-studio-input {
    height: 44px;
    min-height: 44px;
  }
  .airp-studio-input input,
  .airp-studio-field textarea {
    font-size: 16px;
  }
}
`;
