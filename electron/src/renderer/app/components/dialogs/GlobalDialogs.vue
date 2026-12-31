<template>
  <!-- Permission Dialog -->
  <el-dialog
    v-model="dialogStore.permissionDialogVisible"
    data-testid="permission-dialog"
    width="480px"
    role="alertdialog"
    aria-labelledby="permission-dialog-title"
    aria-describedby="permission-dialog-description"
    :before-close="dismissPermissionRequest"
    @open-auto-focus="focusPermissionDeny"
  >
    <template #header>
      <span id="permission-dialog-title">{{ t('dialogs.permission.title') }}</span>
    </template>
    <div v-if="dialogStore.permissionRequest" id="permission-dialog-description">
      <p><strong>{{ t('dialogs.permission.tool') }}：</strong>{{ dialogStore.permissionRequest.tool_name }}</p>
      <p v-if="dialogStore.permissionRequest.capability_kind"><strong>{{ t('dialogs.permission.category') }}：</strong>{{ dialogStore.permissionRequest.capability_type }} / {{ dialogStore.permissionRequest.capability_kind }}</p>
      <p><strong>{{ t('dialogs.permission.risk') }}：</strong>{{ dialogStore.permissionRequest.risk_level }}</p>
      <p><strong>{{ t('dialogs.permission.reason') }}：</strong>{{ dialogStore.permissionRequest.reason }}</p>
      <pre class="permission-args" :aria-label="t('dialogs.permission.arguments')">{{ JSON.stringify(dialogStore.permissionRequest.args || {}, null, 2) }}</pre>
      <el-checkbox v-model="rememberPermissionDecision">{{ t('dialogs.permission.remember') }}</el-checkbox>
      <p v-if="permissionResponseError" class="permission-response-error" role="alert">{{ permissionResponseError }}</p>
    </div>
    <template #footer>
      <el-button ref="permissionDenyButton" data-testid="permission-deny" :loading="respondingPermission" :disabled="respondingPermission" @click="respondPermission(false)">{{ t('dialogs.permission.deny') }}</el-button>
      <el-button data-testid="permission-allow" type="primary" :loading="respondingPermission" :disabled="respondingPermission" @click="respondPermission(true)">{{ t('dialogs.permission.allow') }}</el-button>
    </template>
  </el-dialog>

  <!-- Workspace Drawer -->
  <WorkspaceDrawer
    v-if="workspaceReady && workspaceDrawerOpened"
    :visible="dialogStore.workspaceDrawerVisible"
    :workspace="workspaceStore.activeWorkspace"
    :companions="companionStore.companions"
    :active-companion="companionStore.activeCompanion"
    @update:visible="dialogStore.workspaceDrawerVisible = $event"
    @update-field="handleWorkspaceFieldUpdate"
  />
</template>

<script setup lang="ts">
import { ElButton, ElCheckbox, ElDialog, ElMessage } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/dialog/style/css'
import { defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { useDialogStore } from '@/stores/dialogStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useCompanionStore } from '@/stores/companionStore'
import { getSocketClient } from '@/net/socketClient'
import { publishCompanionRuntimeEvent } from '../../runtime/companionRuntime'
import { useI18n } from '@/i18n'
import { describeFailure } from '@/shared/errors/describe-error'

const props = defineProps<{ workspaceReady: boolean }>()
const dialogStore = useDialogStore()
const workspaceStore = useWorkspaceStore()
const companionStore = useCompanionStore()
const { t } = useI18n()
const WorkspaceDrawer = defineAsyncComponent(() => import('../../WorkspaceDrawer.vue'))
const workspaceDrawerOpened = ref(false)

const rememberPermissionDecision = ref(false)
const permissionResponseError = ref('')
const respondingPermission = ref(false)
const permissionDenyButton = ref<HTMLElement | { $el?: HTMLElement } | null>(null)

const errorMessage = (error: unknown) => describeFailure(error, t('common.error.unknown'))

watch(() => props.workspaceReady, (ready) => {
  if (!ready) dialogStore.workspaceDrawerVisible = false
}, { flush: 'sync' })

watch(() => props.workspaceReady && dialogStore.workspaceDrawerVisible, (visible) => {
  if (visible) workspaceDrawerOpened.value = true
}, { immediate: true, flush: 'sync' })

watch(
  () => dialogStore.permissionRequest?.request_id,
  () => {
    rememberPermissionDecision.value = false
    permissionResponseError.value = ''
  },
  { immediate: true },
)

const focusPermissionDeny = () => {
  void nextTick(() => {
    const target = permissionDenyButton.value
    const element = target instanceof HTMLElement ? target : target?.$el
    element?.focus()
  })
}

const respondPermission = async (allow: boolean): Promise<boolean> => {
  const req = dialogStore.permissionRequest
  if (!req || respondingPermission.value) return false
  respondingPermission.value = true
  permissionResponseError.value = ''
  try {
    await getSocketClient().sendPermissionResponse(req.request_id, allow, rememberPermissionDecision.value)
    ElMessage.success(allow ? t('dialogs.permission.allowed') : t('dialogs.permission.denied'))
    dialogStore.completePermissionRequest(req.request_id)
    void publishCompanionRuntimeEvent({ source: 'permission', permission: 'none', requestId: req.request_id })
    return true
  } catch (error) {
    const message = t('dialogs.permission.responseFailed', { message: errorMessage(error) })
    permissionResponseError.value = message
    ElMessage.error(message)
    return false
  } finally {
    respondingPermission.value = false
  }
}

const dismissPermissionRequest = (done: () => void) => {
  if (respondingPermission.value) return
  void respondPermission(false).then((success) => {
    if (!success) return
    done()
    void nextTick(() => {
      if (dialogStore.permissionRequest) dialogStore.permissionDialogVisible = true
    })
  })
}

const handleWorkspaceFieldUpdate = async (field: string, value: string | string[] | null) => {
  if (!props.workspaceReady) return
  const workspaceId = workspaceStore.activeWorkspaceId
  const patch = { [field]: value }
  try {
    await workspaceStore.updateWorkspaceRemote(workspaceId, patch)
    ElMessage.success(t('dialogs.workspace.saved'))
  } catch {
    ElMessage.error(t('dialogs.workspace.saveFailed'))
  }
}

</script>
