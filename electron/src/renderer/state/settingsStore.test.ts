import { beforeEach, describe, expect, it, vi } from 'vitest'

const load = vi.fn()

vi.mock('@/api/client', () => ({
  settingsClient: { load },
}))

describe('settingsStore startup request coordination', () => {
  beforeEach(() => {
    load.mockReset()
  })

  it('shares concurrent settings loads between the shell and a panel', async () => {
    let resolveLoad: ((value: Record<string, unknown>) => void) | undefined
    load.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLoad = resolve
    }))

    const { fetchSettings } = await import('./settingsStore')
    const first = fetchSettings()
    const second = fetchSettings()

    expect(load).toHaveBeenCalledTimes(1)
    resolveLoad?.({ system: { language: 'zh' } })
    await Promise.all([first, second])

    expect(load).toHaveBeenCalledTimes(1)
  })
})
