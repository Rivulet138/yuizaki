<template>
  <section
    class="stream-summary panel-card"
    :inert="!panel.hostHttpAvailable"
    :aria-label="t('tools.stream.sectionAria')"
  >
    <div class="section-heading">
      <div>
        <h3>{{ t("tools.stream.title") }}</h3>
      </div>
      <div class="section-actions">
        <el-tag :type="panel.streamStatusTag" effect="light">{{
          panel.streamStatusLabel
        }}</el-tag>
        <el-button
          plain
          :loading="panel.loadingStreamProbe"
          @click="panel.probeStream"
          >{{ t("tools.stream.probeAdapter") }}</el-button
        >
        <el-button
          plain
          :icon="Refresh"
          :loading="panel.loadingStream"
          @click="panel.loadStream"
          >{{ t("tools.refresh") }}</el-button
        >
      </div>
    </div>

    <ToolStreamConnectionControls :panel="panel" />
    <ToolStreamOperationPanel :panel="panel" />
    <ToolStreamEventDrafts :panel="panel" />
  </section>
</template>

<script setup lang="ts">
import { ElButton, ElTag } from "element-plus";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/tag/style/css";
import { Refresh } from "@element-plus/icons-vue";
import { t } from "@/i18n";
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
import ToolStreamConnectionControls from "./ToolStreamConnectionControls.vue";
import ToolStreamOperationPanel from "./ToolStreamOperationPanel.vue";
import ToolStreamEventDrafts from "./ToolStreamEventDrafts.vue";
const { panel } = defineProps<{
  panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>>;
}>();
</script>

<style scoped>
.panel-card {
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-raised);
  box-shadow: var(--yui-shadow-card);
}

.stream-summary {
  padding: 16px;
}

.section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.section-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.section-heading.compact {
  margin-bottom: 10px;
}

.section-heading h3 {
  margin: 0;
  color: var(--yui-text);
  font-size: 16px;
  font-weight: 850;
}

.section-heading p {
  margin: 5px 0 0;
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.55;
}

.panel-alert {
  margin-bottom: 12px;
}

.alert-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

:deep(.el-input__wrapper) {
  border-radius: 10px;
}

:deep(.el-select__wrapper) {
  border-radius: 10px;
}

@media (max-width: 760px) {
  .section-heading {
    align-items: stretch;
    flex-direction: column;
  }
  .section-actions {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
