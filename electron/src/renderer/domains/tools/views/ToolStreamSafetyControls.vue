<template>
  <div class="stream-safety-controls stream-subscription-controls">
    <div>
      <strong>{{ t("tools.stream.subscriptionTitle") }}</strong>
      <small>{{ panel.streamSubscriptionStatusLabel }}</small>
    </div>
    <el-checkbox-group
      v-model="panel.twitchSubscriptionDraft"
      class="stream-subscription-options"
      :disabled="panel.loadingTwitchSubscriptions"
    >
      <el-checkbox
        v-for="option in panel.twitchSubscriptionOptions"
        :key="option.value"
        :value="option.value"
        >{{ option.label }}</el-checkbox
      >
    </el-checkbox-group>
    <el-button
      size="small"
      plain
      :loading="panel.loadingTwitchSubscriptions"
      @click="panel.saveTwitchSubscriptions"
      >{{ t("tools.stream.savePlan") }}</el-button
    >
  </div>
  <div class="stream-safety-controls">
    <div>
      <strong>{{ t("tools.stream.takeoverTitle") }}</strong>
      <small>{{
        panel.streamTakeoverEnabled
          ? t("tools.stream.takeoverEnabled")
          : t("tools.state.disabled")
      }}</small>
    </div>
    <el-button
      size="small"
      plain
      :type="panel.streamTakeoverEnabled ? 'warning' : 'default'"
      :loading="panel.loadingStreamTakeover"
      @click="panel.toggleStreamTakeover"
      >{{
        panel.streamTakeoverEnabled
          ? t("tools.stream.takeoverDisable")
          : t("tools.stream.takeoverEnable")
      }}</el-button
    >
  </div>
  <div class="stream-safety-controls stream-moderation-controls">
    <div>
      <strong>{{ t("tools.stream.moderationTitle") }}</strong>
      <small>{{ panel.streamModerationSummary }}</small>
    </div>
    <el-switch
      v-model="panel.streamModerationEnabled"
      :disabled="panel.loadingStreamModeration"
    />
    <el-button
      size="small"
      plain
      :loading="panel.loadingStreamModeration"
      @click="panel.saveStreamModeration"
      >{{ t("tools.stream.saveModeration") }}</el-button
    >
    <div class="stream-moderation-fields">
      <el-input
        v-model="panel.streamModerationTermsInput"
        size="small"
        clearable
        :placeholder="t('tools.stream.moderationTermsPlaceholder')"
      />
      <el-input-number
        v-model="panel.streamModerationSlowModeSeconds"
        size="small"
        :min="0"
        :max="3600"
        :step="1"
        controls-position="right"
        :aria-label="t('tools.stream.slowModeSecondsAria')"
      />
      <el-input-number
        v-model="panel.streamModerationMaxMessagesPerMinute"
        size="small"
        :min="1"
        :max="600"
        :step="1"
        controls-position="right"
        :aria-label="t('tools.stream.maxMessagesPerMinuteAria')"
      />
    </div>
  </div>
  <div class="stream-safety-controls">
    <div>
      <strong>{{ t("tools.stream.draftConsumerTitle") }}</strong>
      <small>{{
        panel.streamDraftConsumer?.running
          ? t("tools.stream.draftConsumerRunning")
          : panel.streamDraftConsumer?.enabled
            ? t("tools.state.enabled")
            : t("tools.state.closed")
      }}</small>
    </div>
    <el-button
      size="small"
      plain
      :type="panel.streamDraftConsumer?.enabled ? 'warning' : 'default'"
      :loading="panel.loadingStreamDraftConsumer"
      @click="panel.toggleStreamDraftConsumer"
      >{{
        panel.streamDraftConsumer?.enabled
          ? t("tools.stream.draftConsumerDisable")
          : t("tools.stream.draftConsumerEnable")
      }}</el-button
    >
  </div>
</template>

<script setup lang="ts">
import { ElButton, ElCheckbox, ElCheckboxGroup, ElInput, ElInputNumber, ElSwitch } from "element-plus";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/checkbox/style/css";
import "element-plus/es/components/checkbox-group/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/input-number/style/css";
import "element-plus/es/components/switch/style/css";
import { t } from "@/i18n";
import { toRef } from "vue";
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
type Props = { panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>> };
const props = defineProps<Props>();
const panel = toRef(props, "panel");
</script>

<style scoped>
.stream-safety-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.stream-safety-controls > div {
  display: grid;
  gap: 3px;
}

.stream-safety-controls small {
  color: var(--yui-muted);
  font-size: 11px;
}
.stream-subscription-controls {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-subscription-options {
  display: flex;
  flex: 1 1 320px;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.stream-moderation-controls {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-moderation-fields {
  display: grid !important;
  grid-template-columns: minmax(180px, 1fr) 120px 130px;
  flex: 1 1 100%;
  gap: 8px;
  width: 100%;
}

@media (max-width: 980px) {
  .stream-moderation-fields {
    grid-template-columns: minmax(180px, 1fr) repeat(2, minmax(110px, 1fr));
  }
}

@media (max-width: 760px) {
  .stream-moderation-fields {
    grid-template-columns: 1fr;
  }
}
</style>
