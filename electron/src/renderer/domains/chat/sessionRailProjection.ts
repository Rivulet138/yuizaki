export interface SessionRailRecord {
  id: string
  workspace_id: string
  title: string
  summary?: string | null
  pinned: boolean
  archived?: boolean
  created_at?: string | null
  updated_at?: string | null
  message_count: number
}

export interface SessionRailSection {
  key: string
  title: string
  sessions: SessionRailRecord[]
}

type Translate = (key: string, params?: Record<string, string | number>) => string

type SessionRailProjectionOptions = {
  sessions: SessionRailRecord[]
  query: string
  showArchived: boolean
  activeWorkspaceId: string
  workspaceNames: Record<string, string>
  translate: Translate
}

export const normalizeWorkspaceId = (workspaceId?: string | null) => (workspaceId || 'default').trim() || 'default'

export const workspaceName = (
  workspaceId: string | null | undefined,
  names: Record<string, string>,
  translate: Translate,
) => {
  const id = normalizeWorkspaceId(workspaceId)
  if (id === 'default') return translate('chatPanel.rail.defaultWorkspace')
  return names[id] || id
}

const sessionTimestamp = (session: SessionRailRecord) => {
  const value = session.updated_at || session.created_at
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

const sortSessions = (sessions: SessionRailRecord[]) => [...sessions].sort((left, right) => {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  return sessionTimestamp(right) - sessionTimestamp(left)
})

const createSection = (key: string, title: string, sessions: SessionRailRecord[]): SessionRailSection => ({
  key,
  title,
  sessions: sortSessions(sessions),
})

export function projectSessionRail(options: SessionRailProjectionOptions) {
  const { sessions, translate } = options
  const activeWorkspaceId = normalizeWorkspaceId(options.activeWorkspaceId)
  const getWorkspaceName = (id?: string | null) => workspaceName(id, options.workspaceNames, translate)
  const query = options.query.toLowerCase().trim()
  const filteredSessions = sessions.filter((session) => Boolean(session.archived) === options.showArchived)
    .filter((session) => !query
      || session.title?.toLowerCase().includes(query)
      || session.summary?.toLowerCase().includes(query)
      || getWorkspaceName(session.workspace_id).toLowerCase().includes(query))

  const currentWorkspace = filteredSessions.filter((session) =>
    normalizeWorkspaceId(session.workspace_id) === activeWorkspaceId,
  )
  const general = filteredSessions.filter((session) =>
    normalizeWorkspaceId(session.workspace_id) === 'default' && activeWorkspaceId !== 'default',
  )
  const otherProjectGroups = new Map<string, SessionRailRecord[]>()
  filteredSessions.forEach((session) => {
    const workspaceId = normalizeWorkspaceId(session.workspace_id)
    if (workspaceId === 'default' || workspaceId === activeWorkspaceId) return
    const group = otherProjectGroups.get(workspaceId) || []
    group.push(session)
    otherProjectGroups.set(workspaceId, group)
  })
  const otherProjectSections = Array.from(otherProjectGroups.entries())
    .sort(([leftId, leftSessions], [rightId, rightSessions]) => {
      const latestDelta = Math.max(...rightSessions.map(sessionTimestamp)) - Math.max(...leftSessions.map(sessionTimestamp))
      if (latestDelta !== 0) return latestDelta
      return getWorkspaceName(leftId).localeCompare(getWorkspaceName(rightId), 'zh-CN')
    })
    .map(([workspaceId, projectSessions]) => createSection(
      `project:${workspaceId}`,
      translate('chatPanel.rail.projectSection', { name: getWorkspaceName(workspaceId) }),
      projectSessions,
    ))
  const sections = [
    createSection('current', activeWorkspaceId === 'default'
      ? translate('chatPanel.rail.defaultWorkspace')
      : translate('chatPanel.rail.projectSection', { name: getWorkspaceName(activeWorkspaceId) }), currentWorkspace),
    createSection('general', translate('chatPanel.rail.defaultWorkspace'), general),
    ...otherProjectSections,
  ].filter((section) => section.sessions.length > 0)

  return { filteredSessions, sections }
}
