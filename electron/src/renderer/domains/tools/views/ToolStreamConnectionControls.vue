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
  <div class="stream-safety-controls stream-obs-config">
    <div>
      <strong>OBS WebSocket</strong>
      <small
        >{{
          panel.streamSnapshot?.adapter?.passwordConfigured
            ? t("tools.stream.obsPasswordConfigured")
            : t("tools.stream.obsPasswordNotConfigured")
        }}
        路 {{ t("tools.stream.obsPasswordTemporary") }}</small
      >
    </div>
    <div class="stream-obs-fields">
      <el-input
        v-model="panel.obsEndpointDraft"
        size="small"
        placeholder="ws://127.0.0.1:4455"
        clearable
      />
      <el-input
        v-model="panel.obsPasswordDraft"
        size="small"
        type="password"
        show-password
        clearable
        :placeholder="t('tools.stream.obsPasswordPlaceholder')"
      />
      <el-checkbox v-model="panel.obsAllowRemote" size="small">{{
        t("tools.stream.panel.obsAllowRemote")
      }}</el-checkbox>
      <el-button
        size="small"
        plain
        :loading="panel.configuringObs"
        @click="panel.configureObs"
        >{{ t("tools.stream.obsSaveAndProbe") }}</el-button
      >
      <el-button
        v-if="panel.streamSnapshot?.adapter?.passwordConfigured"
        size="small"
        text
        type="danger"
        :loading="panel.configuringObs"
        @click="panel.clearObsPassword"
        >{{ t("tools.stream.obsClearPassword") }}</el-button
      >
    </div>
  </div>
  <div class="stream-safety-controls stream-profile-controls">
    <div>
      <strong>{{ t("tools.stream.obsProfileTitle") }}</strong>
      <small>{{
        panel.obsProfiles.length
          ? `${panel.obsCurrentProfile || t("tools.state.notSelected")} 路 ${t("tools.stream.obsProfileCount", { count: panel.obsProfiles.length })}`
          : t("tools.state.notLoaded")
      }}</small>
    </div>
    <div class="stream-profile-fields">
      <el-select
        v-model="panel.obsProfileDraft"
        size="small"
        filterable
        allow-create
        clearable
        :placeholder="t('tools.stream.obsProfileNamePlaceholder')"
      >
        <el-option
          v-for="profile in panel.obsProfiles"
          :key="profile.profileName"
          :label="profile.profileName"
          :value="profile.profileName"
        />
      </el-select>
      <el-button
        size="small"
        plain
        :loading="panel.loadingObsProfiles"
        @click="panel.loadObsProfiles"
        >{{ t("tools.stream.obsReadProfiles") }}</el-button
      >
      <el-button
        size="small"
        type="warning"
        plain
        :loading="panel.previewingStreamCapability === 'stream.profile_switch'"
        :disabled="
          !panel.obsProfileDraft.trim() ||
          Boolean(panel.previewingStreamCapability)
        "
        @click="panel.previewObsProfileSwitch"
        >{{ t("tools.stream.obsPreviewSwitch") }}</el-button
      >
    </div>
  </div>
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
import { ElAlert } from "element-plus";
import { ElButton } from "element-plus";
import { ElCheckbox } from "element-plus";
import { ElCheckboxGroup } from "element-plus";
import { ElSwitch } from "element-plus";
import { ElInput } from "element-plus";
import { ElOption } from "element-plus";
import { ElSelect } from "element-plus";
import { ElInputNumber } from "element-plus";
import "element-plus/es/components/alert/style/css";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/checkbox/style/css";
import "element-plus/es/components/checkbox-group/style/css";
import "element-plus/es/components/switch/style/css";
import "element-plus/es/components/input/style/css";
import "element-plus/es/components/option/style/css";
import "element-plus/es/components/select/style/css";
import "element-plus/es/components/input-number/style/css";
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

.stream-obs-config {
  align-items: flex-start;
  flex-wrap: wrap;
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

.stream-obs-fields {
  display: grid;
  grid-template-columns: minmax(190px, 1fr) minmax(190px, 1fr) auto auto;
  align-items: center;
  flex: 1 1 520px;
  gap: 8px;
  min-width: 0;
}

.stream-profile-controls {
  align-items: flex-start;
  flex-wrap: wrap;
}

.stream-profile-fields {
  display: grid !important;
  grid-template-columns: minmax(180px, 1fr) auto auto;
  align-items: center;
  flex: 1 1 520px;
  gap: 8px;
  min-width: 0;
}

@media (max-width: 980px) {
  .stream-moderation-fields {
    grid-template-columns: minmax(180px, 1fr) repeat(2, minmax(110px, 1fr));
  }

  .stream-twitch-fields {
    grid-template-columns: repeat(2, minmax(150px, 1fr));
  }
}

@media (max-width: 760px) {
  .stream-moderation-fields {
    grid-template-columns: 1fr;
  }
  .stream-obs-fields {
    grid-template-columns: 1fr;
  }
  .stream-profile-fields {
    grid-template-columns: 1fr;
  }
  .stream-twitch-fields {
    grid-template-columns: 1fr;
  }
}

.stream-probe-note {
  margin-top: 10px;
  color: var(--yui-muted);
  font-size: 11px;
}
</style>
