export const pageLayoutStyles = `
.airp-page {
  display: flex;
  justify-content: center;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  box-sizing: border-box;
  padding: 0 32px;
  overflow: hidden;
  font-size: 14px;
  line-height: 22px;
  container-type: inline-size;
}
.airp-page-column {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 960px;
  min-width: 0;
  min-height: 0;
}
.airp-page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex: none;
  padding: 32px 0 24px;
}
.airp-page-heading {
  min-width: 0;
  flex: 1;
}
.airp-page-header h1 {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.airp-page-header p {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.airp-page-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  flex: none;
  min-width: 0;
  padding-bottom: 20px;
}
.airp-page-search {
  width: 320px;
  max-width: 100%;
  min-width: 0;
  flex: none;
}
.airp-page-search > span {
  display: flex;
  width: 100%;
  height: 32px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
}
.airp-page-search input {
  font-size: 14px;
  line-height: 22px;
}
.airp-page-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
  margin-left: auto;
}
.airp-page-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 16px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
}
.airp-page-empty h2 {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.airp-page-empty p {
  margin: 0;
  max-width: 36em;
  font-size: 13px;
  line-height: 20px;
}
.airp-page-empty .airp-page-toolbar-actions {
  margin: 8px 0 0;
  justify-content: center;
}
.airp-page-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  overflow-wrap: anywhere;
  padding-bottom: 24px;
}
.airp-page-sections,
.airp-page-tabpanel {
  min-width: 0;
}
.airp-page-tabs {
  margin-bottom: 24px;
  width: fit-content;
  max-width: 100%;
}
.airp-page-tabs [role="tab"] {
  white-space: normal;
  height: auto;
  min-height: 34px;
  text-align: center;
  overflow-wrap: anywhere;
}
@container (max-width:640px) {
  .airp-page-header {
    flex-wrap: wrap;
    gap: 12px;
    padding: 24px 0 20px;
  }
  .airp-page-heading {
    flex-basis: 100%;
  }
  .airp-page-search {
    width: 100%;
    flex-basis: 100%;
  }
  .airp-page-toolbar-actions {
    margin-left: 0;
  }
  .airp-page-tabs {
    width: 100%;
  }
  .airp-page-tabs [role="tab"] {
    padding: 6px 8px;
    font-size: 13px;
  }
}
@media (pointer: coarse) {
  .airp-page-search > span {
    height: 44px;
  }
  .airp-page-search input {
    font-size: 16px;
  }
  .airp-page-toolbar-actions > button {
    min-height: 44px;
  }
}
@media (max-width: 700px) {
  .airp-page {
    padding: 0 16px;
  }
}
`;
