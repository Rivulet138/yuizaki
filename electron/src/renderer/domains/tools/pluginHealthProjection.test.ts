import { describe, expect, it } from 'vitest'
import { buildPluginHealthPresentation } from './pluginHealthProjection'

const translate = (key: string, values?: Record<string, number>) => `${key}:${values?.count ?? ''}`

describe('plugin health presentation', () => {
  it('prioritizes load failures, blocked states, and degraded states', () => {
    expect(buildPluginHealthPresentation([{}], [{ status: 'ready' }], translate)).toEqual({ label: 'tools.history.pluginLoadFailures:1', tagType: 'danger' })
    expect(buildPluginHealthPresentation([], [{ status: 'error' }, { status: 'degraded' }], translate)).toEqual({ label: 'tools.history.pluginBlocked:1', tagType: 'danger' })
    expect(buildPluginHealthPresentation([], [{ status: 'degraded' }], translate)).toEqual({ label: 'tools.history.pluginDegraded:1', tagType: 'warning' })
  })

  it('reports loaded and empty states', () => {
    expect(buildPluginHealthPresentation([], [{ status: 'ready' }], translate)).toEqual({ label: 'tools.history.pluginLoaded:1', tagType: 'success' })
    expect(buildPluginHealthPresentation([], [], translate)).toEqual({ label: 'tools.history.pluginEmpty:', tagType: 'info' })
  })
})
