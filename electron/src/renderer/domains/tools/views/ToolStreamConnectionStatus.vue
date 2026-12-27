<template>
  <el-alert
    v-if="panel.streamLoadError"
    class="panel-alert"
    type="warning"
    :closable="false"
    show-icon
  >
    <div class="alert-row">
      <span>{{ panel.streamLoadError }}</span>
    </div>
  </el-alert>
  <div v-if="panel.streamSnapshot" class="stream-status-line">
    <span>{{
      t("tools.stream.adapterLine", {
        name:
          panel.streamSnapshot.adapter?.name ||
          panel.streamSnapshot.adapter?.id ||
          t("tools.state.notConnected"),
      })
    }}</span>
    <span>{{
      panel.streamSnapshot.adapter?.configured
        ? t("tools.state.configured")
        : t("tools.state.notConfigured")
    }}</span>
    <span>{{
      t("tools.stream.eventsubLine", {
        state: panel.streamSnapshot.platforms?.twitch?.revoked
          ? t("tools.stream.eventsubRevoked")
          : panel.streamSnapshot.platforms?.twitch?.eventsubConfigured
            ? t("tools.stream.eventsubInbound")
            : t("tools.state.notConfigured"),
      })
    }}</span>
    <span>{{
      t("tools.stream.outboundLine", {
        state: panel.streamSnapshot.platforms?.twitch?.outboundActions
          ? t("tools.stream.outboundNeedsConfirm")
          : t("tools.state.notConfigured"),
      })
    }}</span>
    <span>{{
      t("tools.stream.ircLine", { state: panel.twitchIrcStatusLabel })
    }}</span>
    <el-button
      v-if="!panel.streamSnapshot.platforms?.twitch?.ircConnection?.desired"
      size="small"
      text
      :loading="panel.connectingTwitch"
      @click="panel.connectTwitch"
      >{{ t("tools.stream.connectIrc") }}</el-button
    >
    <el-button
      v-else
      size="small"
      text
      :loading="panel.disconnectingTwitch"
      @click="panel.disconnectTwitch"
      >{{ t("tools.stream.disconnectIrc") }}</el-button
    >
    <el-button
      v-if="panel.streamSnapshot.platforms?.twitch?.revoked"
      size="small"
      text
      :loading="panel.reconfiguringTwitch"
      @click="panel.reconfigureTwitch"
      >{{ t("tools.stream.markReconfigured") }}</el-button
    >
  </div>
</template>

<script setup lang="ts">
import { ElAlert, ElButton } from "element-plus";
import "element-plus/es/components/alert/style/css";
import "element-plus/es/components/button/style/css";
import { t } from "@/i18n";
import { toRef } from "vue";
import type { UnwrapNestedRefs } from "vue";
import type { useToolPanelStream } from "../composables/useToolPanelStream";
type Props = { panel: UnwrapNestedRefs<ReturnType<typeof useToolPanelStream>> };
const props = defineProps<Props>();
const panel = toRef(props, "panel");
</script>

<style scoped>
.stream-status-line {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin: 12px 0;
  color: var(--yui-muted);
  font-size: 12px;
}
</style>