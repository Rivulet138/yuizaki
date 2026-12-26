export const isSkillSelected = (selectedIds: ReadonlySet<string>, skillId: string): boolean => selectedIds.has(skillId)

export const toggleSkillSelection = (
  selectedIds: ReadonlySet<string>,
  availableIds: ReadonlySet<string>,
  skillId: string,
  selected: boolean,
): Set<string> => {
  if (!availableIds.has(skillId)) return new Set(selectedIds)
  const next = new Set(selectedIds)
  if (selected) next.add(skillId)
  else next.delete(skillId)
  return next
}

export const toggleSkillIds = (
  selectedIds: ReadonlySet<string>,
  skillIds: readonly string[],
  selected: boolean,
): Set<string> => {
  const next = new Set(selectedIds)
  for (const skillId of skillIds) {
    if (selected) next.add(skillId)
    else next.delete(skillId)
  }
  return next
}

export const pruneSelectedSkillIds = (
  selectedIds: ReadonlySet<string>,
  validIds: ReadonlySet<string>,
): Set<string> => new Set([...selectedIds].filter(skillId => validIds.has(skillId)))
