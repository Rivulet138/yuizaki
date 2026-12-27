<template>
  <div class="stream-safety-controls stream-twitch-config">
    <div>
      <strong>{{ t("tools.stream.twitchCredentials") }}</strong>
      <small>{{ panel.twitchConfigStatusText }}</small>
    </div>
    <div class="stream-twitch-fields">
      <el-input
        v-model="panel.twitchClientIdDraft"
        size="small"
        clearable
        placeholder="Client ID"
      />
      <el-input
        v-model="panel.twitchEventsubSecretDraft"
        size="small"
        type="password"
        show-password
        clearable
        placeholder="EventSub Secret"
      />
      <el-input
        v-model="panel.twitchEventsubTokenDraft"
        size="small"
        type="password"
        show-password
        clearable
        :placeholder="t('tools.stream.eventsubTokenPlaceholder')"
      />
      <el-input
        v-model="panel.twitchChatTokenDraft"
        size="small"
        type="password"
        show-password
        clearable
        placeholder="Chat Token"
      />
      <el-input
        v-model="panel.twitchBroadcasterIdDraft"
        size="small"
        clearable
        placeholder="Broadcaster ID"
      />
      <el-input
        v-model="panel.twitchSenderIdDraft"
        size="small"
        clearable
        placeholder="Sender ID"
      />
      <el-input
        v-model="panel.twitchModeratorIdDraft"
        size="small"
        clearable
        :placeholder="t('tools.stream.moderatorIdPlaceholder')"
      />
      <el-input
        v-model="panel.twitchChannelDraft"
        size="small"
        clearable
        :placeholder="t('tools.stream.channelPlaceholder')"
      />
      <el-input
        v-model="panel.twitchUsernameDraft"
        size="small"
        clearable
        :placeholder="t('tools.stream.ircUsernamePlaceholder')"
      />
      <el-input
        v-model="panel.twitchEventsubCallbackUrlDraft"
        size="small"
        clearable
        :placeholder="t('tools.stream.callbackUrlPlaceholder')"
      />
      <el-select
        v-model="panel.twitchSubscriptionProviderDraft"
        size="small"
        clearable
        :placeholder="t('tools.stream.subscriptionProviderPlaceholder')"
      >
        <el-option :label="t('tools.stream.providerLocalOnly')" value="none" />
        <el-option
          :label="t('tools.stream.providerLocalStaging')"
          value="in-memory-staging"
        />
        <el-option :label="t('tools.stream.providerHelix')" value="helix" />
      </el-select>
      <div class="stream-twitch-actions">
        <el-button
          size="small"
          plain
          :loading="panel.savingTwitchConfig"
          @click="panel.saveTwitchConfig"
          >{{ t("tools.stream.saveTwitch") }}</el-button
        >
        <el-button
          size="small"
          plain
          :loading="panel.probingTwitchConfig"
          @click="panel.probeTwitchConfig"
          >{{ t("tools.stream.readOnlyCheck") }}</el-button
        >
        <el-button
          size="small"
          text
          type="danger"
          :loading="panel.savingTwitchConfig"
          @click="panel.clearTwitchConfig"
          >{{ t("tools.stream.clearCredentials") }}</el-button
        >
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElButton, ElInput, ElOption, ElSelect } from "element-plus";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/option/style/css";
import "element-plus/es/components/select/style/css";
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
.stream-twitch-config {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-twitch-fields {
  display: grid !important;
  grid-template-columns: repeat(3, minmax(150px, 1fr));
  align-items: center;
  flex: 1 1 620px;
  gap: 8px;
  min-width: 0;
}

.stream-twitch-actions {
  display: flex !important;
  align-items: center;
  gap: 8px;
}

@media (max-width: 980px) {
  .stream-twitch-fields {
    grid-template-columns: repeat(2, minmax(150px, 1fr));
  }
}

@media (max-width: 760px) {
  .stream-twitch-fields {
    grid-template-columns: 1fr;
  }
}
</style>
