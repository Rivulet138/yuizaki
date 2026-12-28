import { afterEach, describe, expect, it, vi } from 'vitest'
import { PetQuickMenuController } from './pet-quick-menu-controller'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))

class MenuElement extends EventTarget {
  children: MenuElement[] = []
  style = { display: '', left: '', top: '' }
  attributes = new Map<string, string>()
  textContent = ''
  focus = vi.fn()

  appendChild(child: MenuElement) {
    this.children.push(child)
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
}

function setup(initialClickThrough = false) {
  let clickThrough = initialClickThrough
  const body = new MenuElement()
  const pet = {
    openChatCenter: vi.fn(),
    openControlPanel: vi.fn(),
    setLocked: vi.fn(),
    setClickThrough: vi.fn((enabled: boolean) => { clickThrough = enabled }),
  }
  vi.stubGlobal('document', { body, createElement: () => new MenuElement() })
  vi.stubGlobal('window', { innerWidth: 800, innerHeight: 600, live2dApi: { pet } })
  const requestMousePassthrough = vi.fn()
  const syncMouseCaptureFromLastPoint = vi.fn()
  const controller = new PetQuickMenuController({
    isLocked: () => true,
    isClickThrough: () => clickThrough,
    requestMousePassthrough,
    syncMouseCaptureFromLastPoint,
  })
  controller.show(12, 16)
  const menu = body.children[0]!
  const click = (label: string) => {
    const button = menu.children.find((child) => child.textContent === label)
    expect(button).toBeDefined()
    button?.dispatchEvent(new Event('click'))
  }
  return { controller, menu, pet, click, requestMousePassthrough, syncMouseCaptureFromLastPoint }
}

describe('PetQuickMenuController', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('uses Pet Settings as the entry point for placement and model controls', async () => {
    const { controller, menu, pet, click } = setup()
    expect(menu.children.map((item) => item.textContent)).toEqual([
      'petRenderer.menu.openChat', 'petRenderer.menu.lockToggle',
      'petRenderer.menu.clickThrough', 'chat.petSettings', 'petRenderer.menu.close',
    ])
    click('chat.petSettings')
    expect(pet.openControlPanel).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(controller.isOpen).toBe(false))
  })

  it('opens chat and still toggles lock and enables click-through', async () => {
    const { controller, pet, click, syncMouseCaptureFromLastPoint } = setup()
    click('petRenderer.menu.openChat')
    expect(pet.openChatCenter).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(controller.isOpen).toBe(false))
    expect(syncMouseCaptureFromLastPoint).toHaveBeenCalledWith('quick-menu-close', true)

    controller.show(12, 16)
    click('petRenderer.menu.lockToggle')
    expect(pet.setLocked).toHaveBeenCalledWith(false)
    await vi.waitFor(() => expect(controller.isOpen).toBe(false))

    controller.show(12, 16)
    click('petRenderer.menu.clickThrough')
    expect(pet.setClickThrough).toHaveBeenCalledWith(true)
    await vi.waitFor(() => expect(controller.isOpen).toBe(false))
  })

  it('focuses the menu and restores click-through when Escape dismisses it', () => {
    const { controller, menu, pet, requestMousePassthrough } = setup(true)
    expect(menu.attributes.get('role')).toBe('menu')
    expect(menu.children.every((item) => item.attributes.get('role') === 'menuitem')).toBe(true)
    expect(menu.focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(pet.setClickThrough).toHaveBeenCalledWith(false)
    expect(requestMousePassthrough).toHaveBeenCalledWith(false, 'quick-menu', true)

    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    menu.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(controller.isOpen).toBe(false)
    expect(pet.setClickThrough).toHaveBeenLastCalledWith(true)
  })
})
