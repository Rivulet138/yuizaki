import { computed, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { t } from "@/i18n";
import { useRoute } from "vue-router";
import { useUiCapabilities } from "@/app/composables/useUiCapabilities";
import { systemClient } from "@/api/client";
import { useToolStreamTwitch } from "./useToolStreamTwitch";
import { useStreamControls } from "../composables/useStreamControls";
import { useObsPanelState } from "../composables/useObsPanelState";
import { useStreamExecution } from "../composables/useStreamExecution";
import { useToolPanelStreamData } from "./useToolPanelStreamData";
import { describeFailure } from "@/shared/errors/describe-error";
import type {
  StreamActionLookup,
  StreamActionRecord,
  StreamCapabilityDescriptor,
  StreamDraftConsumerSnapshot,
  StreamExecuteResponse,
  StreamLocalEvent,
  StreamReplyDraft,
  StreamRuntimeSnapshot,
} from "../../../../shared/capability";
import {
  createStreamPresentation,
  streamStateLabel,
  streamStatusTagType,
} from "../streamPresentation";
import {
  indexStreamDrafts,
  isStreamPreviewExecutionReady,
} from "../streamProjections";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelStream(requests: ToolPanelRequests) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  const route = useRoute();
  const uiCapabilities = useUiCapabilities();
  const translateStream = (key: string, params?: Record<string, unknown>) =>
    t(key, params as Parameters<typeof t>[1]);
  const {
    streamActionLabel,
    streamDraftDeliveryLabel,
    formatStreamEventTime,
    formatStreamActionStatus,
    streamEventKindLabel,
    streamRiskLabel,
    streamEventId,
  } = createStreamPresentation(translateStream);

  const actionResult = ref("");

  const uncertainRequestKey = `yuizaki.stream.unknown:${String(route.params.workspaceId || "default")}`;

  const readUncertainRequest = () => {
    try {
      return window.sessionStorage.getItem(uncertainRequestKey) || "";
    } catch {
      return "";
    }
  };

  const uncertainStreamRequest = ref(readUncertainRequest());

  watch(
    uncertainStreamRequest,
    (requestId) => {
      try {
        if (requestId)
          window.sessionStorage.setItem(uncertainRequestKey, requestId);
        else window.sessionStorage.removeItem(uncertainRequestKey);
      } catch {
        /* The in-memory lock and server audit remain available. */
      }
    },
    { flush: "sync" },
  );

  const streamActionsLoaded = ref(false);

  const uncertainStreamAction = ref<StreamActionLookup | null>(null);

  const resolvingStreamAction = ref(false);

  const queryingStreamAction = ref(false);

  let streamDraftsInitialized = false;

  const streamSnapshot = ref<StreamRuntimeSnapshot | null>(null);

  const streamProbe = ref<Record<string, unknown> | null>(null);

  const {
    obsProfiles,
    obsCurrentProfile,
    obsEndpointDraft,
    obsPasswordDraft,
    obsAllowRemote,
    obsProfileDraft,
    configuringObs,
    loadingObsProfiles,
    initializeObsFromSnapshot,
  } = useObsPanelState(streamSnapshot);

  const streamEvents = ref<StreamLocalEvent[]>([]);

  const streamDrafts = ref<StreamReplyDraft[]>([]);

  const streamActions = ref<StreamActionRecord[]>([]);

  const streamExecution = ref<StreamExecuteResponse | null>(null);

  const streamPendingExecution = ref<{
    requestId: string;
    action: string;
    params: Record<string, unknown>;
  } | null>(null);

  const loadingStream = ref(false);

  const loadingStreamProbe = ref(false);

  const loadingStreamEvents = ref(false);

  const loadingStreamDrafts = ref(false);

  const loadingStreamActions = ref(false);

  const consumingStreamDrafts = ref(false);

  const loadingStreamDraftConsumer = ref(false);

  const loadingStreamModeration = ref(false);

  const streamDraftConsumer = ref<StreamDraftConsumerSnapshot | null>(null);

  const generatingStreamDraft = ref("");

  const loadingStreamTakeover = ref(false);

  const loadingStreamExecute = ref(false);

  const streamTakeoverEnabled = ref(false);

  const streamModerationEnabled = ref(true);

  const streamModerationTermsInput = ref("");

  const streamModerationSlowModeSeconds = ref(0);

  const streamModerationMaxMessagesPerMinute = ref(30);

  const {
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
  } = useToolStreamTwitch({ requests, streamSnapshot, actionResult, loadStream });

  const previewingStreamCapability = ref("");

  const streamLoadError = ref("");

  const streamCapabilities = computed<StreamCapabilityDescriptor[]>(
    () => streamSnapshot.value?.capabilities ?? [],
  );

  const streamDraftByEventId = computed(() => {
    return indexStreamDrafts(streamDrafts.value);
  });

  const streamStatusLabel = computed(() =>
    streamStateLabel(streamSnapshot.value?.state, translateStream),
  );

  const streamStatusTag = computed<ReturnType<typeof streamStatusTagType>>(() =>
    streamStatusTagType(streamSnapshot.value?.state),
  );

  const streamPreviewExecutionReady = computed(() => {
    return isStreamPreviewExecutionReady(
      streamSnapshot.value?.preview,
      streamCapabilities.value,
    );
  });

  async function loadStream() {
    const isCurrent = beginListRead("stream");
    loadingStream.value = true;
    streamLoadError.value = "";
    try {
      const next = await systemClient.stream();
      if (!isCurrent()) return;
      streamSnapshot.value = next;
      if (!loadingStreamTakeover.value && !resolvingStreamAction.value) {
        streamTakeoverEnabled.value = next.policy?.humanTakeover !== false;
      }
      if (streamDraftsInitialized) {
        listSucceeded("stream");
        return;
      }
      streamDraftsInitialized = true;
      initializeObsFromSnapshot();
      streamTakeoverEnabled.value =
        streamSnapshot.value.policy?.humanTakeover !== false;
      const moderation = streamSnapshot.value.policy?.moderation;
      streamModerationEnabled.value = moderation?.enabled !== false;
      streamModerationTermsInput.value = (moderation?.blockedTerms || []).join(
        ", ",
      );
      streamModerationSlowModeSeconds.value = Number(
        moderation?.slowModeSeconds || 0,
      );
      streamModerationMaxMessagesPerMinute.value = Number(
        moderation?.maxMessagesPerMinute || 30,
      );
      twitchSubscriptionDraft.value = [
        ...(streamSnapshot.value.platforms?.twitch?.subscriptionPlan?.desired ||
          []),
      ];
      listSucceeded("stream");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("stream", error);
      const message = describeFailure(error, t("tools.log.unknownError"));
      streamLoadError.value = t("tools.log.streamLoadFailed", { message });
    } finally {
      if (isCurrent()) loadingStream.value = false;
    }
  }

  const {
    moderationSummary: streamModerationSummary,
    configureObs,
    clearObsPassword,
    saveModeration: saveStreamModeration,
    loadObsProfiles,
    previewObsProfileSwitch,
  } = useStreamControls({
    state: {
      actionResult,
      obsEndpoint: obsEndpointDraft,
      obsPassword: obsPasswordDraft,
      obsAllowRemote,
      obsProfileDraft,
      configuringObs,
      obsProfiles,
      obsCurrentProfile,
      loadingObsProfiles,
      streamLoadError,
      moderationLoading: loadingStreamModeration,
      moderationEnabled: streamModerationEnabled,
      moderationTerms: streamModerationTermsInput,
      moderationSlowModeSeconds: streamModerationSlowModeSeconds,
      moderationMaxMessagesPerMinute: streamModerationMaxMessagesPerMinute,
    },
    beginListRead,
    listSucceeded,
    listFailed,
    loadStream,
    probeStream,
    previewStream: (kind, params) => previewStream(kind, params),
    translate: translateStream,
    notify: {
      warning: (message) => ElMessage.warning(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
  });

  const {
    loadStreamEvents,
    loadStreamDrafts,
    loadStreamDraftConsumer,
    toggleStreamDraftConsumer,
    consumeStreamDrafts,
    loadStreamActions,
    generateStreamDraft,
    retryStreamDraft,
  } = useToolPanelStreamData({
    requests,
    state: {
      streamEvents,
      streamDrafts,
      streamActions,
      streamActionsLoaded,
      uncertainStreamRequest,
      streamDraftConsumer,
      loadingStreamEvents,
      loadingStreamDrafts,
      loadingStreamActions,
      loadingStreamDraftConsumer,
      consumingStreamDrafts,
      generatingStreamDraft,
    },
    streamEventId,
  });

  async function toggleStreamTakeover() {
    loadingStreamTakeover.value = true;
    try {
      const result = await systemClient.setStreamTakeover(
        !streamTakeoverEnabled.value,
      );
      if (!result.ok) {
        ElMessage.warning(result.error || t("tools.stream.takeoverNotUpdated"));
        return;
      }
      streamTakeoverEnabled.value =
        result.enabled ?? !streamTakeoverEnabled.value;
      if (result.state && streamSnapshot.value)
        streamSnapshot.value = {
          ...streamSnapshot.value,
          state: result.state,
          policy: result.policy ?? streamSnapshot.value.policy,
        };
      ElMessage.success(
        streamTakeoverEnabled.value
          ? t("tools.stream.takeoverEnabledMessage")
          : t("tools.stream.takeoverDisabledMessage"),
      );
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.takeoverError", { message }));
    } finally {
      loadingStreamTakeover.value = false;
    }
  }

  async function probeStream() {
    loadingStreamProbe.value = true;
    streamLoadError.value = "";
    try {
      const result = await systemClient.probeStream();
      streamProbe.value = result.probe ?? null;
      if (result.state && streamSnapshot.value)
        streamSnapshot.value = { ...streamSnapshot.value, state: result.state };
      await loadStream();
      if (!result.ok)
        ElMessage.warning(result.error || t("tools.stream.probeNotPassed"));
      else ElMessage.success(t("tools.stream.probeDone"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.probeError", { message }));
    } finally {
      loadingStreamProbe.value = false;
    }
  }

  const {
    previewStream,
    previewDraftSend,
    reconcileStreamExecution,
    takeOverStreamRecovery,
    resolveUnknownStreamAction,
    confirmStreamExecution,
  } = useStreamExecution({
    state: {
      actionResult,
      snapshot: streamSnapshot,
      execution: streamExecution,
      pending: streamPendingExecution,
      uncertainRequest: uncertainStreamRequest,
      uncertainAction: uncertainStreamAction,
      resolving: resolvingStreamAction,
      querying: queryingStreamAction,
      loading: loadingStreamExecute,
      actionsLoaded: streamActionsLoaded,
      takeoverEnabled: streamTakeoverEnabled,
      previewing: previewingStreamCapability,
    },
    pageGeneration: requests.generation,
    pageIsActive: () => requests.active.value,
    canUseHostHttp: () => uiCapabilities.capability("hostHttp").available,
    listSucceeded,
    listFailed,
    loadStream,
    loadStreamActions,
    loadStreamDrafts,
    loadStreamEvents,
    loadStreamDraftConsumer,
    translate: translateStream,
    streamActionLabel,
    streamRiskLabel,
    confirm: async (message, title, confirmButtonText) => {
      await ElMessageBox.confirm(message, title, {
        type: "warning",
        confirmButtonText,
        cancelButtonText: t("tools.action.cancel"),
      });
    },
    notify: {
      warning: (message) => ElMessage.warning(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
  });

  async function refresh() {
    await Promise.all([
      loadStream(),
      loadTwitchConfigStatus(),
      loadStreamEvents(),
      loadStreamDrafts(),
      loadStreamActions(),
      loadStreamDraftConsumer(),
    ]);
  }

  function pause() {
    streamActionsLoaded.value = false;
    queryingStreamAction.value = false;
    loadingStream.value = false;
    loadingStreamEvents.value = false;
    loadingStreamDrafts.value = false;
    loadingStreamActions.value = false;
    loadingObsProfiles.value = false;
  }
  return {
    hostHttpAvailable: computed(
      () => uiCapabilities.capability("hostHttp").available,
    ),
    streamActionLabel,
    streamDraftDeliveryLabel,
    formatStreamEventTime,
    formatStreamActionStatus,
    streamEventKindLabel,
    streamRiskLabel,
    streamEventId,
    actionResult,
    uncertainStreamRequest,
    streamActionsLoaded,
    uncertainStreamAction,
    resolvingStreamAction,
    queryingStreamAction,
    streamSnapshot,
    streamProbe,
    streamDraftConsumer,
    twitchConfigStatusText,
    obsProfiles,
    obsCurrentProfile,
    obsEndpointDraft,
    obsPasswordDraft,
    obsAllowRemote,
    obsProfileDraft,
    configuringObs,
    loadingObsProfiles,
    streamEvents,
    streamDrafts,
    streamActions,
    streamExecution,
    streamPendingExecution,
    loadingStream,
    loadingStreamProbe,
    loadingStreamEvents,
    loadingStreamDrafts,
    loadingStreamActions,
    consumingStreamDrafts,
    loadingStreamDraftConsumer,
    loadingTwitchSubscriptions,
    loadingStreamModeration,
    generatingStreamDraft,
    reconfiguringTwitch,
    connectingTwitch,
    disconnectingTwitch,
    loadingStreamTakeover,
    loadingStreamExecute,
    streamTakeoverEnabled,
    streamModerationEnabled,
    streamModerationTermsInput,
    streamModerationSlowModeSeconds,
    streamModerationMaxMessagesPerMinute,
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
    previewingStreamCapability,
    streamLoadError,
    streamCapabilities,
    streamDraftByEventId,
    streamStatusLabel,
    streamStatusTag,
    streamPreviewExecutionReady,
    twitchSubscriptionOptions,
    streamSubscriptionStatusLabel,
    loadStream,
    probeTwitchConfig,
    saveTwitchConfig,
    clearTwitchConfig,
    streamModerationSummary,
    configureObs,
    clearObsPassword,
    saveStreamModeration,
    loadObsProfiles,
    previewObsProfileSwitch,
    loadStreamEvents,
    loadStreamDrafts,
    toggleStreamDraftConsumer,
    consumeStreamDrafts,
    loadStreamActions,
    reconfigureTwitch,
    saveTwitchSubscriptions,
    twitchIrcStatusLabel,
    connectTwitch,
    disconnectTwitch,
    generateStreamDraft,
    retryStreamDraft,
    toggleStreamTakeover,
    probeStream,
    previewStream,
    previewDraftSend,
    reconcileStreamExecution,
    takeOverStreamRecovery,
    resolveUnknownStreamAction,
    confirmStreamExecution,
    refresh,
    pause,
  };
}
