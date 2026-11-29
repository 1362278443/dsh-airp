export const regexManagerStyles = `
.airp-regex-manager-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding-bottom: 24px;
  overflow-wrap: anywhere;
}
.airp-regex-source-group {
  border: var(--airp-hairline) solid var(--dsw-alias-settings-card-stroke);
  border-radius: var(--dsw-radius-lg);
  margin-bottom: 14px;
  min-width: 0;
  background: var(--dsw-alias-settings-card-fill);
  overflow: hidden;
}
.airp-regex-source-head {
  padding: 12px 16px;
}
.airp-regex-source-badges {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.airp-regex-source-body {
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  padding: 14px 16px 16px;
}
.airp-regex-source-picker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.airp-regex-char-select {
  min-width: 200px;
  max-width: 320px;
  flex: 1;
}
.airp-regex-char-select .airp-select-trigger {
  width: 100%;
}
.airp-regex-current-source {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.airp-regex-current-source > strong {
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.airp-regex-current-source > span {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-regex-permission {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.airp-regex-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.airp-regex-list-toolbar > span {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.airp-regex-list-toolbar > div {
  display: flex;
  gap: 4px;
  align-items: center;
}
.airp-regex-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 4px;
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  min-width: 0;
  transition: background var(--airp-dur-fast) var(--airp-ease-out);
}
.airp-regex-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.airp-regex-order {
  width: 18px;
  flex: none;
  font-size: 12px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.airp-regex-row-content {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.airp-regex-row-content > strong {
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-regex-row-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.airp-regex-row.is-disabled .airp-regex-row-content {
  opacity: 0.52;
}
.airp-regex-row-actions {
  display: flex;
  gap: 6px;
  align-items: center;
  flex: none;
}
.airp-regex-dialog {
  max-height: 100%;
}
.airp-regex-edit-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.airp-regex-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.airp-regex-field-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-regex-edit-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(220px, 1fr);
  gap: 24px;
}
.airp-regex-expressions {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.airp-regex-dialog textarea.airp-code {
  font-size: 13px;
  line-height: 20px;
  min-height: 110px;
}
.airp-regex-options {
  border-left: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  padding-left: 24px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.airp-regex-options section + section {
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  padding-top: 14px;
}
.airp-regex-option-head {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.airp-regex-option-head h3 {
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  margin: 0;
}
.airp-regex-checks {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.airp-regex-depth {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.airp-regex-advanced {
  border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  padding-top: 8px;
}
.airp-preset-regex .airp-regex-rule-list {
  margin-top: 12px;
}
@container (max-width: 600px) {
  .airp-regex-source-head {
    padding: 10px 12px;
  }
  .airp-regex-source-body {
    padding: 12px;
  }
  .airp-regex-char-select {
    max-width: 100%;
    flex-basis: 100%;
  }
  .airp-regex-edit-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
  .airp-regex-options {
    border-left: 0;
    border-top: var(--airp-hairline) solid var(--dsw-alias-border-l2);
    padding-left: 0;
    padding-top: 14px;
  }
  .airp-regex-row {
    flex-wrap: wrap;
    gap: 8px;
  }
  .airp-regex-row-actions {
    margin-left: auto;
  }
}
`;
