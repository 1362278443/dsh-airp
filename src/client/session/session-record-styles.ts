export const recordStyles = `
.airp-session-records {
  container: airp-records / inline-size;
  min-width: 0;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.airp-session-records [hidden] {
  display: none;
}
.airp-session-records h3 {
  margin: 0 0 8px;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
}
.airp-session-records h4 {
  margin: 0 0 8px;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}
.airp-session-records p {
  margin: 8px 0 12px;
  overflow-wrap: anywhere;
}
.airp-record-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.airp-record-title-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.airp-record-heading h3 {
  margin: 0;
}
.airp-record-disclosure-content {
  min-width: 0;
  flex: 1;
}
.airp-record-disclosure-title {
  white-space: normal;
  overflow-wrap: anywhere;
}
.airp-record-muted,
.airp-record-caption {
  color: var(--dsw-alias-label-secondary);
}
.airp-record-caption {
  font-size: 13px;
  line-height: 20px;
}
.airp-record-empty {
  padding: 20px 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 14px;
  line-height: 22px;
}
.airp-record-selector {
  padding-bottom: 12px;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-record-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}
.airp-record-toolbar > button {
  flex: none;
  margin-left: auto;
}
.airp-record-mode-switch {
  flex: none;
  min-width: 180px;
}
.airp-session-records .airp-record-latest {
  flex: 1 1 220px;
  min-width: 0;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.airp-record-notice {
  margin: 10px 0;
}
.airp-record-message-list,
.airp-record-world-list {
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
  min-width: 0;
}
.airp-record-pages {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-record-pages > span {
  text-align: center;
}
.airp-record-history {
  padding-top: 12px;
}
.airp-record-request-summary {
  margin-bottom: 12px;
}
.airp-record-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  margin: 8px 0;
  font-size: 13px;
  line-height: 20px;
}
.airp-record-facts > div {
  display: flex;
  gap: 8px;
  min-width: 0;
}
.airp-record-facts dt {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}
.airp-record-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.airp-record-messages {
  min-width: 0;
}
.airp-record-message-list > li {
  min-width: 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.airp-record-message .airp-record-message-row {
  height: auto;
  min-height: 44px;
  padding: 10px 0;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
}
.airp-record-message-content {
  flex: 1;
  min-width: 0;
}
.airp-record-message-heading {
  gap: 12px;
}
.airp-record-message .airp-record-role {
  flex: none;
  max-width: 35%;
  font-size: 14px;
  line-height: 22px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.airp-record-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-secondary);
}
.airp-record-message-detail {
  min-width: 0;
  padding: 4px 0 16px 22px;
}
.airp-record-part + .airp-record-part {
  margin-top: 16px;
}
.airp-session-records .airp-record-message-detail .airp-record-original {
  margin: 0;
}
.airp-record-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.airp-session-records .airp-record-original {
  margin: 12px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  tab-size: 4;
  max-width: 100%;
  user-select: text;
}
.airp-record-disclosure {
  min-width: 0;
  margin-top: 8px;
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
  overflow-wrap: anywhere;
}
.airp-record-disclosure .airp-record-disclosure-heading {
  min-height: 44px;
  height: auto;
  box-sizing: border-box;
  padding: 10px 0;
  font-size: 13px;
  line-height: 20px;
}
.airp-record-disclosure > div:not([data-disclosure-header]) {
  max-width: 100%;
  overflow-x: auto;
  overflow-y: visible;
  margin-bottom: 12px;
}

.airp-record-worldbook {
  min-width: 0;
}
.airp-record-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}
.airp-record-filters > [role="tablist"] {
  min-width: min(320px, 100%);
}
.airp-record-world-columns,
.airp-record-world-row {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) 72px 120px;
  align-items: center;
  gap: 12px;
}
.airp-record-world-columns {
  padding: 8px 10px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}
.airp-record-world-list {
  margin: 0;
}
.airp-record-world-list > li {
  border-bottom: var(--airp-hairline) solid var(--dsw-alias-border-l2);
}
.airp-record-world-row {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 10px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  transition: background var(--airp-dur-fast) var(--airp-ease-out);
}
@media (hover: hover) {
  .airp-record-world-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.airp-record-world-row > span {
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-record-world-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-record-world-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transform: rotate(-90deg);
  transition: transform var(--airp-dur-base) var(--airp-ease-out);
}
.airp-record-world-row[aria-expanded="true"] .airp-record-world-chevron {
  transform: rotate(0deg);
}
.airp-record-world-row[aria-expanded="true"] {
  background: var(--dsw-alias-bg-module-platform);
}
.airp-record-world-detail {
  padding: 12px 10px 16px 32px;
}
.airp-record-preview {
  padding-top: 16px;
}
.airp-record-preview-result {
  margin-top: 16px;
}
.airp-record-preview-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.airp-session-records button:focus-visible,
.airp-session-records [data-disclosure-row]:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}
@container airp-records (max-width:700px) {
  .airp-session-records button,
  .airp-record-disclosure [role="button"] {
    min-height: 44px;
  }
  .airp-session-records input {
    font-size: 16px;
    min-height: 44px;
    box-sizing: border-box;
  }
  .airp-record-heading {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .airp-session-records .airp-record-latest {
    flex-basis: 100%;
  }
  .airp-record-world-detail .airp-record-facts {
    display: block;
  }
  .airp-record-world-detail .airp-record-facts > div + div {
    margin-top: 6px;
  }
  .airp-record-world-columns {
    display: none;
  }
  .airp-record-world-row {
    grid-template-columns: minmax(0, 1fr) minmax(80px, 38%);
    gap: 4px 12px;
  }
  .airp-record-world-row > .airp-record-world-title {
    grid-column: 1;
    grid-row: 1;
  }
  .airp-record-world-row > span:nth-child(2) {
    grid-column: 1;
    grid-row: 2;
    padding-left: 22px;
    color: var(--dsw-alias-label-secondary);
  }
  .airp-record-world-row > span:nth-child(3) {
    grid-column: 1;
    grid-row: 3;
    padding-left: 22px;
  }
  .airp-record-world-row > span:last-child {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
  }
  .airp-record-world-detail {
    padding: 10px 10px 16px;
  }
  .airp-record-message-heading {
    gap: 8px;
  }
  .airp-record-pages {
    flex-wrap: wrap;
  }
}
@media (pointer: coarse) {
  .airp-session-records button,
  .airp-session-records [data-disclosure-row] {
    min-height: 44px;
  }

  .airp-session-records,
  .airp-session-records button,
  .airp-session-records input,
  .airp-session-records h4,
  .airp-session-records .airp-record-original,
  .airp-session-records .airp-record-latest,
  .airp-record-caption,
  .airp-record-empty,
  .airp-record-pages,
  .airp-record-facts,
  .airp-record-message .airp-record-role,
  .airp-record-summary,
  .airp-record-disclosure .airp-record-disclosure-heading,
  .airp-record-disclosure .airp-record-disclosure-title,
  .airp-record-world-row,
  .airp-record-copy {
    font-size: 16px;
    line-height: 24px;
  }
}
`;
