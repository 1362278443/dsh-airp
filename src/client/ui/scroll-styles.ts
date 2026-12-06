const scrollRegions = `
  .airp-page-body,
  .airp-resource-scroll,
  .airp-regex-manager-scroll,
  .airp-session-panel,
  .airp-session-resource-scroll,
  .airp-editor-panel .airp-editor-fields,
  .airp-workspace-tree-scroll,
  .airp-workspace-detail,
  .airp-variable-source-body,
  .airp-script-lab
`;

export const scrollStyles = `
/* Match DSH's scrollBody/listArea: stable gutter, 2px edge and track insets.
   Content padding includes the gutter instead of adding a second blank strip. */
:where(${scrollRegions}) {
  --airp-scroll-content-inset: 0px;
}
:is(${scrollRegions}) {
  scrollbar-gutter: stable;
  margin-right: 2px;
  padding-right: max(0px, calc(var(--airp-scroll-content-inset) - var(--dsh-scrollbar-width, 8px) - 2px));
}
:is(${scrollRegions})::-webkit-scrollbar-track {
  margin: 2px;
}
`;
