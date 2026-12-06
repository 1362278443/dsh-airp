export const sessionResourceStyles = `
.airp-session-resource {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
}
.airp-session-resource-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px;
  --airp-scroll-content-inset: 12px;
}
.airp-session-resource-hint {
  margin: 0 0 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.airp-session-resource-options,
.airp-session-resource-attachment,
.airp-session-resource-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.airp-session-resource-options,
.airp-session-resource-attachment {
  margin-bottom: 12px;
}
.airp-session-resource-options > .airp-select-wrap {
  flex: 1 1 140px;
  min-width: 0;
}
.airp-session-resource-options .airp-select-trigger {
  width: 100%;
}
.airp-session-resource-options > :has(input) {
  flex: 1 1 150px;
  min-width: 0;
}
.airp-session-resource-attachment > small {
  flex-basis: 100%;
  color: var(--dsw-alias-label-secondary);
}
.airp-session-resource-row {
  display: flex;
  align-items: center;
  min-height: 44px;
  min-width: 0;
  padding: 4px 8px;
  gap: 6px;
}
.airp-session-resource-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.airp-session-resource-footer {
  justify-content: space-between;
  flex: none;
  padding: 8px 12px;
  border-top: var(--airp-hairline, 0.5px) solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
@media (pointer: coarse) {
  .airp-session-resource :is(button, input) {
    min-height: 44px;
  }
}
`;
