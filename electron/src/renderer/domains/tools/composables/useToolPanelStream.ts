import { computed, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { t } from "@/i18n";
import { useRoute } from "vue-router";
import { useUiCapabilities } from "@/app/composables/useUiCapabilities";
import { systemClient } from "@/api/client";
import { useTwitchConfig } from "../composables/useTwitchConfig";
import { useStreamControls } from "../composables/useStreamControls";
import { useObsPanelState } from "../composables/useObsPanelState";
import { useStreamExecution } from "../composables/useStreamExecution";
import { describeFailure } from "@/shared/errors/describe-error";
import type {
  StreamActionLookup,
  StreamActionRecord,
  StreamActionsSnapshot,
  StreamCapabilityDescriptor,
  StreamDraftConsumerSnapshot,
  StreamDraftsSnapshot,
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
  getStreamSubscriptionStatusLabel,
  indexStreamDrafts,
  isStreamPreviewExecutionReady,
} from "../streamProjections";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelStream(requests: ToolPanelRequests) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  const route = useRoute();
  const uiCapabilities = useUiCapabilities();
  const {
    streamActionLabel,
    streamDraftDeliveryLabel,
    formatStreamEventTime,
    formatStreamActionStatus,
    streamEventKindLabel,
    streamRiskLabel,
    streamEventId,
  } = createStreamPresentation(t);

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

  const loadingTwitchSubscriptions = ref(false);

  const loadingStreamModeration = ref(false);

  const streamDraftConsumer = ref<StreamDraftConsumerSnapshot | null>(null);

  const generatingStreamDraft = ref("");

  const reconfiguringTwitch = ref(false);

  const connectingTwitch = ref(false);

  const disconnectingTwitch = ref(false);

  const loadingStreamTakeover = ref(false);

  const loadingStreamExecute = ref(false);

  const streamTakeoverEnabled = ref(false);

  const streamModerationEnabled = ref(true);

  const streamModerationTermsInput = ref("");

  const streamModerationSlowModeSeconds = ref(0);

  const streamModerationMaxMessagesPerMinute = ref(30);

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

  const previewingStreamCapability = ref("");

  const streamLoadError = ref("");

  const streamCapabilities = computed<StreamCapabilityDescriptor[]>(
    () => streamSnapshot.value?.capabilities ?? [],
  );

  const streamDraftByEventId = computed(() => {
    return indexStreamDrafts(streamDrafts.value);
  });

  const streamStatusLabel = computed(() =>
    streamStateLabel(streamSnapshot.value?.state, t),
  );

  const streamStatusTag = computed<TagType>(() =>
    streamStatusTagType(streamSnapshot.value?.state),
  );

  const streamPreviewExecutionReady = computed(() => {
    return isStreamPreviewExecutionReady(
      streamSnapshot.value?.preview,
      streamCapabilities.value,
    );
  });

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
    translate: t,
    describeFailure,
    notify: {
      warning: (message) => ElMessage.warning(message),
      info: (message) => ElMessage.info(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
  });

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
    previewStream,
    translate: t,
    notify: {
      warning: (message) => ElMessage.warning(message),
      success: (message) => ElMessage.success(message),
      error: (message) => ElMessage.error(message),
    },
  });

  async function loadStreamEvents() {
    const isCurrent = beginListRead("events");
    loadingStreamEvents.value = true;
    try {
      const result = await systemClient.streamEvents(20);
      if (!isCurrent()) return;
      streamEvents.value = result.events ?? result.items ?? [];
      listSucceeded("events");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("events", error);
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.warning(t("tools.stream.eventsLoadFailed", { message }));
    } finally {
      if (isCurrent()) loadingStreamEvents.value = false;
    }
  }

  async function loadStreamDrafts() {
    const isCurrent = beginListRead("drafts");
    loadingStreamDrafts.value = true;
    try {
      const result: StreamDraftsSnapshot = await systemClient.streamDrafts(20);
      if (!isCurrent()) return;
      streamDrafts.value = result.drafts ?? [];
      listSucceeded("drafts");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("drafts", error);
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.warning(t("tools.stream.draftsLoadFailed", { message }));
    } finally {
      if (isCurrent()) loadingStreamDrafts.value = false;
    }
  }

  async function loadStreamDraftConsumer() {
    const isCurrent = beginListRead("consumer");
    try {
      const next = await systemClient.streamDraftConsumer();
      if (!isCurrent()) return;
      streamDraftConsumer.value = next;
      listSucceeded("consumer");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("consumer", error);
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.warning(t("tools.stream.draftConsumerLoadFailed", { message }));
    }
  }

  async function toggleStreamDraftConsumer() {
    if (loadingStreamDraftConsumer.value) return;
    loadingStreamDraftConsumer.value = true;
    try {
      streamDraftConsumer.value = await systemClient.setStreamDraftConsumer(
        !streamDraftConsumer.value?.enabled,
      );
      ElMessage.success(
        streamDraftConsumer.value.enabled
          ? t("tools.stream.draftConsumerEnabled")
          : t("tools.stream.draftConsumerDisabled"),
      );
      await Promise.all([loadStreamEvents(), loadStreamDrafts()]);
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.draftConsumerError", { message }));
    } finally {
      loadingStreamDraftConsumer.value = false;
    }
  }

  async function consumeStreamDrafts() {
    if (consumingStreamDrafts.value) return;
    consumingStreamDrafts.value = true;
    try {
      const result = await systemClient.consumeStreamDrafts({ limit: 3 });
      if (!result.ok && !(result.created ?? 0)) {
        ElMessage.warning(
          result.errors?.[0]?.error || t("tools.stream.noPendingEvents"),
        );
        return;
      }
      await Promise.all([loadStreamEvents(), loadStreamDrafts()]);
      ElMessage.success(
        t("tools.stream.draftsConsumed", {
          attempted: result.attempted ?? 0,
          created: result.created ?? 0,
        }),
      );
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.consumeDraftsError", { message }));
    } finally {
      consumingStreamDrafts.value = false;
    }
  }

  async function loadStreamActions() {
    streamActionsLoaded.value = false;
    const isCurrent = beginListRead("actions");
    loadingStreamActions.value = true;
    try {
      const result: StreamActionsSnapshot =
        await systemClient.streamActions(100);
      if (!isCurrent()) return;
      if (result.ok !== true || !Array.isArray(result.unresolvedRequestIds))
        throw new Error(result.error || t("tools.recovery.missingActions"));
      streamActions.value = result.actions ?? [];
      streamActionsLoaded.value = true;
      if (
        !uncertainStreamRequest.value &&
        result.unresolvedRequestIds?.length
      ) {
        uncertainStreamRequest.value = result.unresolvedRequestIds[0] || "";
      }
      listSucceeded("actions");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("actions", error);
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.warning(t("tools.stream.auditLoadFailed", { message }));
    } finally {
      if (isCurrent()) loadingStreamActions.value = false;
    }
  }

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

  async function generateStreamDraft(event: StreamLocalEvent) {
    if (generatingStreamDraft.value) return;
    const eventId = streamEventId(event);
    if (!eventId) {
      ElMessage.warning(t("tools.stream.eventMissingId"));
      return;
    }
    generatingStreamDraft.value = eventId;
    try {
      const result = await systemClient.generateStreamDraft({ eventId });
      if (!result.ok && !result.draft) {
        ElMessage.warning(
          result.error || t("tools.stream.draftGenerateFailed"),
        );
        return;
      }
      if (result.draft) {
        streamDrafts.value = [
          result.draft,
          ...streamDrafts.value.filter(
            (item) => item.requestId !== result.draft?.requestId,
          ),
        ].slice(0, 20);
      }
      ElMessage.success(
        result.draft?.status === "generated"
          ? t("tools.stream.draftGeneratedLocal")
          : t("tools.stream.draftGenerateFailedNoSend"),
      );
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.draftGenerateError", { message }));
    } finally {
      generatingStreamDraft.value = "";
    }
  }

  async function retryStreamDraft(draft: StreamReplyDraft) {
    if (generatingStreamDraft.value) return;
    const eventId = String(draft.eventId || "").trim();
    if (!eventId) {
      ElMessage.warning(t("tools.stream.draftMissingId"));
      return;
    }
    generatingStreamDraft.value = eventId;
    try {
      const result = await systemClient.generateStreamDraft({
        eventId,
        retry: true,
      });
      if (!result.ok && !result.draft) {
        ElMessage.warning(result.error || t("tools.stream.draftRetryFailed"));
        return;
      }
      if (result.draft) {
        streamDrafts.value = [
          result.draft,
          ...streamDrafts.value.filter(
            (item) => item.requestId !== result.draft?.requestId,
          ),
        ].slice(0, 20);
      }
      ElMessage.success(
        result.draft?.status === "generated"
          ? t("tools.stream.draftRegenerated")
          : t("tools.stream.draftRetryFailedNoSend"),
      );
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.draftRetryError", { message }));
    } finally {
      generatingStreamDraft.value = "";
    }
  }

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
    translate: t,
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
    streamDraftConsumer,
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
