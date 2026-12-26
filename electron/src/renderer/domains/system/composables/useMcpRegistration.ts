import { computed, reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { t } from '@/i18n'
import type { MCPMutationResponse } from '@/../shared/agent'

export interface McpRegistrationPayload {
  name: string
  base_url: string
  transport: string
  enabled: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

export interface McpRegistrationRequest {
  readonly loading: boolean
  readonly error: string | null
}

export interface McpRegistrationActions {
  addMcpRequest: McpRegistrationRequest
  addMcp: (payload: McpRegistrationPayload) => Promise<MCPMutationResponse | null>
  installMcpPreset: (presetId: string) => Promise<MCPMutationResponse | null>
}

export function useMcpRegistration({ addMcpRequest, addMcp, installMcpPreset }: McpRegistrationActions) {
  const mcpForm = reactive({
    name: '',
    base_url: '',
    command: '',
    args_text: '',
    env_text: '',
    headers_text: '',
    transport: 'http',
    enabled: true,
  })
  const isHttpMcpUrl = (value: string) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      return false
    }
  }

  const canSubmitMcp = computed(() => {
    if (!mcpForm.name.trim() || addMcpRequest.loading) return false
    if (mcpForm.transport === 'stdio') return Boolean(mcpForm.command.trim())
    return isHttpMcpUrl(mcpForm.base_url.trim())
  })

  const parseRecordJson = (value: string, label: string): Record<string, string> | undefined => {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      ElMessage.error(t('governance.toast.invalidJson', { label }))
      return undefined
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      ElMessage.error(t('governance.toast.invalidJsonObject', { label }))
      return undefined
    }
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .filter(([key]) => key.trim())
        .map(([key, raw]) => [key, String(raw)]),
    )
  }

  const submitMcp = async () => {
    if (!mcpForm.name.trim()) {
      ElMessage.warning(t('governance.toast.mcpNameRequired'))
      return
    }
    if (!canSubmitMcp.value) {
      ElMessage.warning(mcpForm.transport === 'stdio' ? t('governance.toast.mcpCommandRequired') : t('governance.toast.mcpUrlRequired'))
      return
    }
    const env = parseRecordJson(mcpForm.env_text, t('governance.field.envKeys'))
    if (mcpForm.env_text.trim() && !env) return
    const headers = parseRecordJson(mcpForm.headers_text, t('governance.field.headers'))
    if (mcpForm.headers_text.trim() && !headers) return
    let args: string[] | undefined
    if (mcpForm.args_text.trim()) {
      try {
        const parsed = JSON.parse(mcpForm.args_text)
        if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
          throw new Error('invalid_args')
        }
        args = parsed
      } catch {
        ElMessage.error(t('governance.toast.argsMustBeStringArray'))
        return
      }
    }
    const result = await addMcp({
      name: mcpForm.name.trim(),
      base_url: mcpForm.base_url.trim(),
      command: mcpForm.command.trim() || undefined,
      args,
      transport: mcpForm.transport,
      enabled: mcpForm.enabled,
      env,
      headers,
    })
    if (result?.ok) {
      mcpForm.name = ''
      mcpForm.base_url = ''
      mcpForm.command = ''
      mcpForm.args_text = ''
      mcpForm.env_text = ''
      mcpForm.headers_text = ''
    }
  }

  const installPreset = async (presetId: string) => {
    const result = await installMcpPreset(presetId)
    if (result?.ok) ElMessage.success(t('governance.toast.mcpPresetInstalled'))
  }

  return { mcpForm, canSubmitMcp, submitMcp, installPreset }
}
