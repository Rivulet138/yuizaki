import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Live2DWindow } from './live2d-window'
import type { PetControlState } from '../shared/pet-control'
import { PetTray } from './tray'

interface TrayItem {
  label?: string
  checked?: boolean
  click?: () => void
  submenu?: TrayItem[]
}

const { buildFromTemplate, on, quit } = vi.hoisted(() => ({
  buildFromTemplate: vi.fn((items: TrayItem[]) => items),
  on: vi.fn<(event: string, listener: () => void) => void>(),
  quit: vi.fn(),
}))

vi.mock('electron', () => ({
  app: { quit },
  Menu: { buildFromTemplate },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false }),
    createEmpty: () => ({}),
  },
  shell: { openExternal: vi.fn() },
  Tray: class {
    on = on
    setContextMenu = vi.fn()
    setToolTip = vi.fn()
  },
}))

function setup() {
  let visible = true
  const state = { clickThrough: true, interactMode: false, locked: false }
  const live2dWindow = { window: { isVisible: () => visible } } as Live2DWindow
  const openPanel = vi.fn()
  const dock = vi.fn()
  const reload = vi.fn()
  const voice = vi.fn()
  const tray = new PetTray()
  tray.create(
    live2dWindow,
    openPanel,
    dock,
    () => { state.interactMode = !state.interactMode },
    () => { state.locked = !state.locked },
    () => { state.clickThrough = !state.clickThrough },
    (nextVisible) => { visible = nextVisible },
    () => state as PetControlState,
    reload,
    voice,
  )

  const items = () => buildFromTemplate.mock.lastCall![0]
  const item = (label: string) => {
    const entry = items().flatMap((entry) => [entry, ...(entry.submenu ?? [])])
      .find((entry) => entry.label === label)
    expect(entry).toBeDefined()
    return entry!
  }
  return { tray, live2dWindow, openPanel, dock, reload, voice, items, item }
}

describe('PetTray', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens chat and settings directly, opens pet controls, shows and hides the pet, and quits', () => {
    const { openPanel, item } = setup()
    on.mock.lastCall?.[1]()
    item('打开控制面板').click?.()
    item('打开对话中心').click?.()
    item('系统设置').click?.()
    expect(openPanel.mock.calls).toEqual([['pet'], ['pet'], ['chat'], ['settings']])

    item('隐藏桌宠').click?.()
    item('显示桌宠').click?.()
    expect(item('隐藏桌宠')).toBeDefined()

    item('退出').click?.()
    expect(quit).toHaveBeenCalledOnce()
  })

  it('keeps click-through rescue directly reachable and preserves the other controls', () => {
    const { tray, live2dWindow, dock, reload, voice, items, item } = setup()
    expect(items().map((entry) => entry.label).filter(Boolean)).toEqual([
      '打开对话中心', '隐藏桌宠', '鼠标穿透', '桌宠控制',
      '语音对话（按住鼠标侧键 2 说话，不可用）', '系统设置', '退出',
    ])
    expect(item('桌宠控制').submenu?.map((entry) => entry.label)).toEqual([
      '打开控制面板', '切换拖动模式', '锁定位置', '贴到右下角', '重新加载 Live2D',
    ])
    const clickThrough = items().find((entry) => entry.label === '鼠标穿透')
    expect(clickThrough?.checked).toBe(true)
    clickThrough?.click?.()
    expect(item('鼠标穿透').checked).toBe(false)
    for (const label of ['切换拖动模式', '锁定位置']) {
      expect(item(label).checked).toBe(false)
      item(label).click?.()
      expect(item(label).checked).toBe(true)
    }
    item('贴到右下角').click?.()
    item('重新加载 Live2D').click?.()
    expect(dock).toHaveBeenCalledOnce()
    expect(reload).toHaveBeenCalledOnce()

    tray.setVoiceBindingStatus('测试绑定', true, live2dWindow)
    item('语音对话（测试绑定）').click?.()
    expect(voice).toHaveBeenCalledOnce()
  })
})
