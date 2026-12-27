import { computed, ref, type Ref } from "vue";
import { ElMessage } from "element-plus";
import { t } from "@/i18n";
import { systemClient } from "@/api/client";
import { describeFailure } from "@/shared/errors/describe-error";
import type { StreamRuntimeSnapshot } from "../../../../shared/capability";
import { getStreamSubscriptionStatusLabel } from "../streamProjections";
import { useTwitchConfig } from "./useTwitchConfig";
import type { ToolPanelRequests } from "./useToolPanelRequests";

interface ToolStreamTwitchDependencies {
  requests: ToolPanelRequests;
  streamSnapshot: Ref<StreamRuntimeSnapshot | null>;
  actionResult: Ref<string>;
  loadStream: () => Promise<void>;
}

export function useToolStreamTwitch({
  requests,
  streamSnapshot,
  actionResult,
  loadStream,
}: ToolStreamTwitchDependencies) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  const translateTwitch = (key: string, params?: Record<string, unknown>) =>
    t(key, params as Parameters<typeof t>[1]);

  const loadingTwitchSubscriptions = ref(false);

  const reconfiguringTwitch = ref(false);

  const connectingTwitch = ref(false);

  const disconnectingTwitch = ref(false);

  const savingTwitchConfig = ref(false);

  const probingTwitchConfig = ref(false);

  const twitchConfigStatus = ref<Awaited<
    ReturnType<typeof systemClient.twitchConfig>
  > | null>(null);

  const twitchClientIdDraft = ref("");

  const twitchEventsubSecretDraft = ref("");

  const twitchEventsubTokenDraft = ref("");

  const twitchChatTokenDraft = ref("");

  const twitchBroadcasterIdDraft = ref("");

  const twitchSenderIdDraft = ref("");

  const twitchModeratorIdDraft = ref("");

  const twitchChannelDraft = ref("");

  const twitchUsernameDraft = ref("");

  const twitchEventsubCallbackUrlDraft = ref("");

  const twitchSubscriptionProviderDraft = ref("none");

  const twitchSubscriptionDraft = ref<string[]>([]);

  const twitchSubscriptionOptions = computed(() => [
    {
      value: "channel.chat.message",
      label: t("tools.stream.subscriptionChatMessage"),
    },
    { value: "channel.follow", label: t("tools.stream.subscriptionFollow") },
    {
      value: "channel.subscribe",
      label: t("tools.stream.subscriptionSubscribe"),
    },
  ]);

  const streamSubscriptionStatusLabel = computed(() =>
    getStreamSubscriptionStatusLabel(
      streamSnapshot.value?.platforms?.twitch?.subscriptionPlan,
      t,
    ),
  );

  const twitchDraftFields = {
    clientId: twitchClientIdDraft,
    eventsubSecret: twitchEventsubSecretDraft,
    eventsubToken: twitchEventsubTokenDraft,
    chatToken: twitchChatTokenDraft,
    broadcasterId: twitchBroadcasterIdDraft,
    senderId: twitchSenderIdDraft,
    moderatorId: twitchModeratorIdDraft,
    channel: twitchChannelDraft,
    username: twitchUsernameDraft,
    eventsubCallbackUrl: twitchEventsubCallbackUrlDraft,
  };

  const {
    statusText: twitchConfigStatusText,
    loadConfigStatus: loadTwitchConfigStatus,
    probeConfig: probeTwitchConfig,
    saveConfig: saveTwitchConfig,
    clearConfig: clearTwitchConfig,
  } = useTwitchConfig({
    state: {
      status: twitchConfigStatus,
      provider: twitchSubscriptionProviderDraft,
      probing: probingTwitchConfig,
      saving: savingTwitchConfig,
      drafts: twitchDraftFields,
      actionResult,
    },
    beginListRead,
    listSucceeded,
    listFailed,
    loadStream,
    translate: translateTwitch,
    describeFailure,
    notify: {
      warning: (message) => ElMessage.warning(message),
      info: (message) => ElMessage.info(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
  });

  async function reconfigureTwitch() {
    if (reconfiguringTwitch.value) return;
    reconfiguringTwitch.value = true;
    try {
      const result = await systemClient.reconfigureTwitch();
      if (result.ok !== true) {
        ElMessage.warning(
          String(result.error || t("tools.stream.twitchReconfigureNotApplied")),
        );
        return;
      }
      await loadStream();
      ElMessage.success(t("tools.stream.twitchReconfigured"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.twitchReconfigureError", { message }));
    } finally {
      reconfiguringTwitch.value = false;
    }
  }

  async function saveTwitchSubscriptions() {
    if (loadingTwitchSubscriptions.value) return;
    loadingTwitchSubscriptions.value = true;
    try {
      const result = await systemClient.configureTwitchSubscriptions(
        twitchSubscriptionDraft.value,
      );
      if (result.ok !== true) {
        ElMessage.warning(
          String(result.error || t("tools.stream.subscriptionNotSaved")),
        );
        return;
      }
      await loadStream();
      ElMessage.success(t("tools.stream.subscriptionSavedMessage"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.subscriptionSaveError", { message }));
    } finally {
      loadingTwitchSubscriptions.value = false;
    }
  }

  const twitchIrcStatusLabel = computed(() => {
    const connection = streamSnapshot.value?.platforms?.twitch?.ircConnection;
    if (!connection) return t("tools.state.disabled");
    if (connection.status === "connected")
      return t("tools.stream.ircConnected");
    if (connection.status === "connecting")
      return t("tools.stream.ircConnecting");
    if (connection.status === "backoff") {
      const seconds = connection.nextRetryInSeconds;
      return seconds == null
        ? t("tools.stream.ircWaitingReconnect")
        : t("tools.stream.ircWaitingReconnectSeconds", {
            seconds: Math.ceil(seconds),
          });
    }
    if (connection.status === "unconfigured")
      return t("tools.state.notConfigured");
    if (connection.status === "revoked") return t("tools.stream.ircRevoked");
    return t("tools.stream.ircDisconnected");
  });

  async function connectTwitch() {
    if (connectingTwitch.value) return;
    connectingTwitch.value = true;
    try {
      const result = await systemClient.connectTwitch();
      await loadStream();
      if (result.ok) ElMessage.success(t("tools.stream.ircConnectRequested"));
      else ElMessage.warning(t("tools.stream.ircNotConnected"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.ircConnectError", { message }));
    } finally {
      connectingTwitch.value = false;
    }
  }

  async function disconnectTwitch() {
    if (disconnectingTwitch.value) return;
    disconnectingTwitch.value = true;
    try {
      await systemClient.disconnectTwitch();
      await loadStream();
      ElMessage.success(t("tools.stream.ircDisconnectedMessage"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.ircDisconnectError", { message }));
    } finally {
      disconnectingTwitch.value = false;
    }
  }

  return {
    loadingTwitchSubscriptions,
    reconfiguringTwitch,
    connectingTwitch,
    disconnectingTwitch,
    savingTwitchConfig,
    probingTwitchConfig,
    twitchClientIdDraft,
    twitchEventsubSecretDraft,
    twitchEventsubTokenDraft,
    twitchChatTokenDraft,
    twitchBroadcasterIdDraft,
    twitchSenderIdDraft,
    twitchModeratorIdDraft,
    twitchChannelDraft,
    twitchUsernameDraft,
    twitchEventsubCallbackUrlDraft,
    twitchSubscriptionProviderDraft,
    twitchSubscriptionDraft,
    twitchSubscriptionOptions,
    streamSubscriptionStatusLabel,
    twitchConfigStatusText,
    loadTwitchConfigStatus,
    probeTwitchConfig,
    saveTwitchConfig,
    clearTwitchConfig,
    reconfigureTwitch,
    saveTwitchSubscriptions,
    twitchIrcStatusLabel,
    connectTwitch,
    disconnectTwitch,
  };
}
