<template>
  <p v-if="panel.actionResult" role="status" aria-live="polite">
    {{ panel.actionResult }}
  </p>
  <div v-if="panel.uncertainStreamRequest" role="alert">
    <p>
      {{
        t("tools.recovery.pendingEffects", {
          requestId: panel.uncertainStreamRequest,
        })
      }}
    </p>
    <el-button
      size="small"
      plain
      :loading="panel.queryingStreamAction"
      @click="panel.reconcileStreamExecution"
      >{{ t("tools.recovery.queryAuthority") }}</el-button
    >
    <template
      v-if="
        panel.uncertainStreamAction?.requestId ===
          panel.uncertainStreamRequest &&
        panel.uncertainStreamAction.recovery.canResolve
      "
    >
      <el-button
        v-if="!panel.uncertainStreamAction.recovery.humanTakeover"
        size="small"
        plain
        :loading="panel.resolvingStreamAction"
        @click="panel.takeOverStreamRecovery"
        >{{ t("tools.recovery.takeOver") }}</el-button
      >
      <template v-else>
        <el-button
          size="small"
          type="warning"
          plain
          :disabled="panel.resolvingStreamAction || panel.queryingStreamAction"
          @click="panel.resolveUnknownStreamAction('known_success')"
          >{{ t("tools.recovery.confirmSuccess") }}</el-button
        >
        <el-button
          size="small"
          type="danger"
          plain
          :disabled="panel.resolvingStreamAction || panel.queryingStreamAction"
          @click="panel.resolveUnknownStreamAction('failed')"
          >{{ t("tools.recovery.confirmFailure") }}</el-button
        >
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ElButton } from "element-plus";
import "element-plus/es/components/button/style/css";
import { t } from "@/i18n";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
import type { UnwrapNestedRefs } from "vue";

defineProps<{
  panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>>;
}>();
</script>
