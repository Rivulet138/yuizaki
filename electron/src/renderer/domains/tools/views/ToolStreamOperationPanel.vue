<template>
  <div v-if="panel.streamCapabilities.length" class="stream-capability-list">
    <div
      v-for="item in panel.streamCapabilities"
      :key="item.id"
      class="stream-capability-row"
    >
      <div>
        <strong>{{ item.name || item.id }}</strong>
        <small
          >{{
            item.available
              ? item.executionReady
                ? t("tools.stream.capabilityExecutable")
                : item.needsConfig
                  ? t("tools.stream.capabilityNeedsObs")
                  : t("tools.stream.capabilityLocalOnly")
              : t("tools.state.notConnected")
          }}
          · {{ panel.streamRiskLabel(item.riskLevel) }}</small
        >
      </div>
      <el-button
        size="small"
        plain
        :loading="panel.previewingStreamCapability === item.id"
        :disabled="!item.available || Boolean(panel.previewingStreamCapability)"
        @click="panel.previewStream(item.id)"
        >{{ t("tools.stream.preview") }}</el-button
      >
    </div>
  </div>
  <el-empty
    v-else
    :description="t('tools.stream.emptyCapabilities')"
    :image-size="48"
  />
  <div v-if="panel.streamSnapshot?.preview" class="stream-preview-note">
    <strong>{{
      t("tools.stream.previewLine", {
        summary:
          panel.streamSnapshot.preview.summary ||
          panel.streamActionLabel(
            panel.streamSnapshot.preview.action ||
              panel.streamSnapshot.preview.kind,
          ),
      })
    }}</strong>
    <span>{{
      t("tools.stream.riskLine", {
        risk: panel.streamRiskLabel(panel.streamSnapshot.preview.riskLevel),
      })
    }}</span>
    <el-button
      size="small"
      type="primary"
      plain
      :loading="panel.loadingStreamExecute"
      :disabled="
        !panel.streamActionsLoaded ||
        panel.loadingStreamExecute ||
        Boolean(panel.uncertainStreamRequest) ||
        !panel.streamPendingExecution ||
        !panel.streamSnapshot.preview.requestId ||
        Boolean(panel.streamExecution?.ok) ||
        !panel.streamPreviewExecutionReady
      "
      @click="panel.confirmStreamExecution"
      >{{
        panel.streamPreviewExecutionReady
          ? t("tools.stream.confirmExecute")
          : t("tools.stream.capabilityNeedsObs")
      }}</el-button
    >
  </div>
  <div
    v-if="panel.streamExecution"
    class="stream-execution-note"
    :class="{ failed: !panel.streamExecution.ok }"
  >
    <strong>{{
      panel.uncertainStreamRequest ||
      panel.streamExecution.outcome === "unknown_effect"
        ? t("tools.recovery.unknown")
        : panel.streamExecution.ok
          ? t("tools.stream.executionDone")
          : t("tools.stream.executionFailed")
    }}</strong>
  </div>
  <div class="stream-actions-heading">
    <strong>{{ t("tools.stream.auditTitle") }}</strong>
    <el-button
      size="small"
      text
      :loading="panel.loadingStreamActions"
      @click="panel.loadStreamActions"
      >{{ t("tools.stream.refreshAudit") }}</el-button
    >
  </div>
  <div v-if="panel.streamActions.length" class="stream-action-list">
    <div
      v-for="action in panel.streamActions"
      :key="`${action.requestId}:${action.at}:${action.status}`"
      class="stream-action-row"
    >
      <div>
        <strong>{{ action.action }}</strong>
        <small
          >{{ panel.formatStreamActionStatus(action.status) }} ·
          {{ panel.formatStreamEventTime(action.at) }}</small
        >
      </div>
      <small v-if="action.verificationStatus">{{ t('tools.stream.verificationLabel', { status: verificationStatusLabel(action.verificationStatus) }) }}</small>
      <details v-if="action.errorCode">
        <summary>{{ t('tools.diagnosticDetails') }}</summary>
        <code>{{ action.errorCode }}</code>
      </details>
    </div>
  </div>
  <el-empty
    v-else
    :description="t('tools.stream.emptyAudit')"
    :image-size="40"
  />
</template>

<script setup lang="ts">
import { ElEmpty } from "element-plus";
import { ElButton } from "element-plus";
import "element-plus/es/components/empty/style/css";
import "element-plus/es/components/button/style/css";
import { t } from "@/i18n";
import { toRef } from "vue";
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
type Props = { panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>> };
const props = defineProps<Props>();
const panel = toRef(props, "panel");
const verificationStatusLabel = (status?: string) => {
  if (status === 'verified') return t('tools.stream.verificationVerified')
  if (status === 'unverified') return t('tools.stream.verificationUnverified')
  if (status === 'failed') return t('tools.stream.verificationFailed')
  return t('tools.stream.verificationUnknown')
}
</script>

<style scoped>
.stream-actions-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--yui-border);
}

.stream-action-list {
  display: grid;
  gap: 6px;
  margin-top: 8px;
}

.stream-action-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 3px 10px;
  padding: 8px 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-control);
  background: var(--yui-surface-muted);
}

.stream-action-row > div {
  min-width: 0;
  display: grid;
  gap: 3px;
}

.stream-action-row small {
  color: var(--yui-muted);
  font-size: 10px;
  overflow-wrap: anywhere;
}

.stream-action-row > small {
  grid-column: 1 / -1;
}

.stream-capability-list {
  display: grid;
  gap: 8px;
}

.stream-capability-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-control);
  background: var(--yui-surface);
}

.stream-capability-row > div {
  min-width: 0;
  display: grid;
  gap: 3px;
}

.stream-capability-row small {
  color: var(--yui-muted);
  font-size: 11px;
}

.stream-preview-note span {
  color: var(--yui-muted);
  font-size: 11px;
}

.stream-preview-note {
  display: grid;
  gap: 4px;
  margin-top: 12px;
  padding: 10px 12px;
  border-left: 3px solid var(--el-color-primary);
  background: var(--yui-surface-sunken);
}

.stream-execution-note {
  display: grid;
  gap: 4px;
  margin-top: 10px;
  padding: 10px 12px;
  border-left: 3px solid var(--el-color-success);
  background: var(--yui-success-soft);
  color: var(--yui-text);
  font-size: 11px;
}

.stream-execution-note.failed {
  border-left-color: var(--el-color-danger);
  background: var(--yui-danger-soft);
}
</style>
