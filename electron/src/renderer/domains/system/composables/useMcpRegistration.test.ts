import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { useMcpRegistration } from './useMcpRegistration'

vi.mock('@/i18n', () => ({ t: (key: string) => key }))
vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}))

function setup() {
  const addMcpRequest = reactive({ loading: false, error: null as string | null })
  const addMcp = vi.fn().mockResolvedValue({ ok: true, server: null })
  const installMcpPreset = vi.fn().mockResolvedValue({ ok: true, server: null })
  const registration = useMcpRegistration({ addMcpRequest, addMcp, installMcpPreset })
  Object.assign(registration.mcpForm, { name: ' demo ', base_url: ' https://example.test/mcp ' })
  return { ...registration, addMcpRequest, addMcp, installMcpPreset }
}

beforeEach(() => vi.clearAllMocks())

describe('MCP registration', () => {
  it.each(['http', 'sse', 'streamable_http'])('validates %s endpoints and pending requests', async (transport) => {
    const state = setup()
    state.mcpForm.transport = transport
    expect(state.canSubmitMcp.value).toBe(true)
    state.mcpForm.base_url = 'http://localhost:3000/mcp'
    expect(state.canSubmitMcp.value).toBe(true)
    for (const url of ['', 'invalid', 'file:///tmp/server', 'ftp://example.test']) {
      state.mcpForm.base_url = url
      expect(state.canSubmitMcp.value).toBe(false)
      await state.submitMcp()
    }
    expect(state.addMcp).not.toHaveBeenCalled()
    expect(ElMessage.warning).toHaveBeenLastCalledWith('governance.toast.mcpUrlRequired')
    state.mcpForm.base_url = 'https://example.test'
    state.addMcpRequest.loading = true
    expect(state.canSubmitMcp.value).toBe(false)
    await state.submitMcp()
    expect(state.addMcp).not.toHaveBeenCalled()
  })

  it('requires a name and a command for stdio', async () => {
    const state = setup()
    state.mcpForm.name = ' '
    expect(state.canSubmitMcp.value).toBe(false)
    await state.submitMcp()
    expect(ElMessage.warning).toHaveBeenLastCalledWith('governance.toast.mcpNameRequired')
    state.mcpForm.name = 'demo'
    state.mcpForm.transport = 'stdio'
    state.mcpForm.base_url = ''
    state.mcpForm.command = ' '
    expect(state.canSubmitMcp.value).toBe(false)
    await state.submitMcp()
    expect(ElMessage.warning).toHaveBeenLastCalledWith('governance.toast.mcpCommandRequired')
    expect(state.addMcp).not.toHaveBeenCalled()
    state.mcpForm.command = ' node '
    expect(state.canSubmitMcp.value).toBe(true)
    await state.submitMcp()
    expect(state.addMcp).toHaveBeenCalledWith(expect.objectContaining({ command: 'node', transport: 'stdio', base_url: '' }))
  })

  it.each(['env_text', 'headers_text'] as const)('rejects invalid %s without submitting or clearing the draft', async (field) => {
    const state = setup()
    for (const value of ['{', '[]', 'null', 'true', '"text"']) {
      state.mcpForm[field] = value
      const draft = { ...state.mcpForm }
      await state.submitMcp()
      expect(state.mcpForm).toEqual(draft)
    }
    expect(ElMessage.error).toHaveBeenCalledTimes(5)
    expect(ElMessage.error).toHaveBeenNthCalledWith(1, 'governance.toast.invalidJson')
    expect(ElMessage.error).toHaveBeenLastCalledWith('governance.toast.invalidJsonObject')
    expect(state.addMcp).not.toHaveBeenCalled()
  })

  it.each(['{', '{}', '[1]', '["node", null]'])('rejects invalid args %s', async (args) => {
    const state = setup()
    state.mcpForm.args_text = args
    await state.submitMcp()
    expect(state.addMcp).not.toHaveBeenCalled()
    expect(state.mcpForm.args_text).toBe(args)
    expect(ElMessage.error).toHaveBeenCalledWith('governance.toast.argsMustBeStringArray')
  })

  it('normalizes the payload and clears text fields only on success', async () => {
    const state = setup()
    Object.assign(state.mcpForm, {
      transport: 'stdio', command: ' node ', args_text: '["server.js", "--verbose"]',
      env_text: '{"TOKEN":123," ":"ignored","FLAG":false}',
      headers_text: '{"Authorization":"Bearer token"}', enabled: false,
    })
    await state.submitMcp()
    expect(state.addMcp).toHaveBeenCalledExactlyOnceWith({
      name: 'demo', base_url: 'https://example.test/mcp', command: 'node',
      args: ['server.js', '--verbose'], env: { TOKEN: '123', FLAG: 'false' },
      headers: { Authorization: 'Bearer token' }, transport: 'stdio', enabled: false,
    })
    expect(state.mcpForm).toEqual({
      name: '', base_url: '', command: '', args_text: '', env_text: '', headers_text: '',
      transport: 'stdio', enabled: false,
    })
  })

  it('omits empty optional values', async () => {
    const state = setup()
    await state.submitMcp()
    expect(state.addMcp).toHaveBeenCalledWith({
      name: 'demo', base_url: 'https://example.test/mcp', command: undefined,
      args: undefined, env: undefined, headers: undefined, transport: 'http', enabled: true,
    })
  })

  it.each([{ ok: false, server: null }, null])('keeps the draft after an unsuccessful submission %#', async (result) => {
    const state = setup()
    state.addMcp.mockResolvedValue(result)
    const draft = { ...state.mcpForm }
    await state.submitMcp()
    expect(state.addMcp).toHaveBeenCalledOnce()
    expect(state.mcpForm).toEqual(draft)
  })

  it('keeps the draft and propagates an unexpected callback rejection', async () => {
    const state = setup()
    state.addMcp.mockRejectedValue(new Error('offline'))
    const draft = { ...state.mcpForm }
    await expect(state.submitMcp()).rejects.toThrow('offline')
    expect(state.mcpForm).toEqual(draft)
  })

  it('reports preset success only when the injected install succeeds and preserves the form', async () => {
    const state = setup()
    const draft = { ...state.mcpForm }
    await state.installPreset('demo-preset')
    expect(state.installMcpPreset).toHaveBeenCalledExactlyOnceWith('demo-preset')
    expect(ElMessage.success).toHaveBeenCalledExactlyOnceWith('governance.toast.mcpPresetInstalled')
    state.installMcpPreset.mockResolvedValue({ ok: false, server: null })
    await state.installPreset('demo-preset')
    state.installMcpPreset.mockResolvedValue(null)
    await state.installPreset('demo-preset')
    expect(ElMessage.success).toHaveBeenCalledOnce()
    expect(state.mcpForm).toEqual(draft)
  })
})
