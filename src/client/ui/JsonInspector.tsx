import { JsonTree } from '@deepseek-ai/dsh-client-ui-primitives';
const labels = {
  copyValue: '复制值',
  copyJson: '复制JSON',
  copyPath: '复制路径',
  copyPrettyJson: '复制格式化JSON',
  copyCompactJson: '复制紧凑JSON',
  copied: '已复制',
  copyFailed: '复制失败',
  collapseNode: '折叠节点',
  expandNode: '展开节点',
  copyButtonTitle: (action: string) => action,
};
export function JsonInspector({ data, label, copyable = true }: { data: object; label: string; copyable?: boolean }) {
  return <JsonTree data={data} label={label} labels={labels} expandTopLevel copyable={copyable} />;
}
