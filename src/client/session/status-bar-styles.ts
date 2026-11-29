export const statusBarStyles = `
.airp-status-sidebar {
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
}
.airp-status-sidebar-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px 10px;
  border-bottom: var(--airp-hairline, 0.5px) solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
}
.airp-status-sidebar-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.airp-status-sidebar-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-status-sidebar-role {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-status-sidebar-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  transition:
    background var(--airp-dur-fast, 120ms) var(--airp-ease-out, ease),
    color var(--airp-dur-fast, 120ms) var(--airp-ease-out, ease);
}
.airp-status-sidebar-action:disabled {
  cursor: default;
}
.airp-status-sidebar-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .airp-status-sidebar-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.airp-status-sidebar-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 12px 14px 20px;
  scrollbar-width: none;
  scrollbar-gutter: auto;
}
.airp-status-sidebar-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}
.airp-status-sidebar-runtime {
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.airp-status-sidebar-empty {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 24px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  text-align: center;
}
.airp-status-sidebar-empty p {
  margin: 0;
}
.airp-status-tab-icon {
  flex: none;
  margin-right: 4px;
}
`;
