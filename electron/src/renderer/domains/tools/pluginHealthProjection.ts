export type PluginHealthTagType = 'success' | 'warning' | 'info' | 'danger'
type Translate = (key: string, values?: Record<string, number>) => string

export const buildPluginHealthPresentation = (
  failures: unknown[],
  states: Array<{ status: string }>,
  translate: Translate,
): { label: string; tagType: PluginHealthTagType } => {
  const blocked = states.filter(item => item.status === 'blocked' || item.status === 'error').length
  const degraded = states.filter(item => item.status === 'degraded').length
  const label = failures.length
    ? translate('tools.history.pluginLoadFailures', { count: failures.length })
    : blocked
      ? translate('tools.history.pluginBlocked', { count: blocked })
      : degraded
        ? translate('tools.history.pluginDegraded', { count: degraded })
        : states.length
          ? translate('tools.history.pluginLoaded', { count: states.length })
          : translate('tools.history.pluginEmpty')
  const tagType = failures.length || blocked
    ? 'danger'
    : degraded
      ? 'warning'
      : states.length
        ? 'success'
        : 'info'
  return { label, tagType }
}
