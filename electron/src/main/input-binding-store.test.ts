import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { InputBindingStore } from './input-binding-store'
import { DEFAULT_INPUT_BINDINGS, mergeInputBindingSettings } from '../shared/input-bindings'

describe('input binding persistence', () => {
  it('leaves memory and disk unchanged on update and reset failure', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bindings-'))
    try {
      const store = new InputBindingStore(dir)
      store.update({ keyboard: { lock: 'Control+Alt+L' } })
      const before = store.get()
      const disk = fs.readFileSync(path.join(dir, 'input-bindings.json'), 'utf8')
      vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('disk failure') })
      expect(() => store.update({ keyboard: { interact: 'Control+Alt+I' } })).toThrow('disk failure')
      expect(() => store.reset()).toThrow('disk failure')
      expect(store.get()).toEqual(before)
      expect(fs.readFileSync(path.join(dir, 'input-bindings.json'), 'utf8')).toBe(disk)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('main input binding operations', () => {
  function setup() {
    const source = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf8')
    const section = source.slice(source.indexOf('let pendingInputBindings:'), source.indexOf('\nfunction dockPetToBottomRight()'))
    const js = ts.transpileModule(section, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
    let settings = structuredClone(DEFAULT_INPUT_BINDINGS)
    const status = () => ({ mouseHookAvailable: false, pushToTalkActive: false, keyboard: { interact: true, lock: true, openPanel: true, toggleVision: true, emergencyStop: true }, errors: [] as string[] })
    const store = {
      get: () => structuredClone(settings),
      update: vi.fn((patch) => { settings = mergeInputBindingSettings(settings, patch) }),
      reset: vi.fn(() => { settings = structuredClone(DEFAULT_INPUT_BINDINGS) }),
    }
    const shortcuts = { register: vi.fn((_settings) => status()), waitForMouseHook: vi.fn(async () => status()) }
    const rebind = vi.fn(async (next) => shortcuts.register(next))
    const factory = new Function('inputBindingStore', 'petShortcuts', 'desktopActionBridge', 'rebindInputBindingsWithDesktopActionFence', 'fenceDesktopActionsWhenHotkeyUnavailable', 'refreshTrayVoiceBinding', 'mergeInputBindingSettings', 'DEFAULT_INPUT_BINDINGS', `let inputBindingStatus; ${js}; return { updateInputBindings, resetInputBindings, settleInputBindings, getStatus: () => inputBindingStatus }`)
    const operations = factory(store, shortcuts, {}, rebind, vi.fn(), vi.fn(), mergeInputBindingSettings, DEFAULT_INPUT_BINDINGS)
    return { ...operations, store, shortcuts, rebind, status }
  }

  it('serializes updates and merges against the latest committed settings', async () => {
    const ctx = setup()
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    ctx.shortcuts.waitForMouseHook.mockImplementationOnce(async () => { await pending; return ctx.status() })
    const first = ctx.updateInputBindings({ keyboard: { lock: 'Control+Alt+L' } })
    const second = ctx.updateInputBindings({ keyboard: { interact: 'Control+Alt+I' } })
    await vi.waitFor(() => expect(ctx.shortcuts.waitForMouseHook).toHaveBeenCalledTimes(1))
    expect(ctx.rebind).toHaveBeenCalledTimes(1)
    release()
    await Promise.all([first, second])
    expect(ctx.store.get().keyboard).toMatchObject({ lock: 'Control+Alt+L', interact: 'Control+Alt+I' })
    expect(ctx.rebind.mock.calls[1][0]).toEqual(ctx.store.get())
  })

  it('restores runtime bindings on persistence failure and resumes the queue', async () => {
    const ctx = setup()
    const previous = ctx.store.get()
    ctx.store.update.mockImplementationOnce(() => { throw new Error('disk failure') })
    await expect(ctx.updateInputBindings({ keyboard: { lock: 'Control+Alt+L' } })).rejects.toThrow('disk failure')
    expect(ctx.shortcuts.register).toHaveBeenLastCalledWith(previous)
    expect(ctx.store.get()).toEqual(previous)
    await expect(ctx.resetInputBindings()).resolves.toBeDefined()
  })

  it('retains registration and mouse hook errors together', async () => {
    const ctx = setup()
    ctx.shortcuts.waitForMouseHook.mockResolvedValueOnce({ ...ctx.status(), errors: ['mouse hook unavailable'] })
    await ctx.settleInputBindings(ctx.store.get(), { ...ctx.status(), errors: ['keyboard unavailable'] })
    expect(ctx.getStatus().errors).toEqual(['keyboard unavailable', 'mouse hook unavailable'])
  })
})
import { rebindInputBindingsWithDesktopActionFence } from './input-binding-rebind-coordinator'

describe('emergency stop during rebind', () => {
  it('preserves existing registration when emergency stop is unconfirmed', async () => {
    const register = vi.fn()
    const emergencyStop = vi.fn().mockResolvedValue({ ok: false })
    await expect(rebindInputBindingsWithDesktopActionFence(DEFAULT_INPUT_BINDINGS, { register }, { emergencyStop }))
      .rejects.toMatchObject({ code: 'DA_HOTKEY_REBIND_STOP_UNCONFIRMED' })
    expect(register).not.toHaveBeenCalled()
  })
})
