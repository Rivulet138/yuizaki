import { ElMessage } from "element-plus";
import { t } from "@/i18n";
import { systemClient } from "@/api/client";
import { describeFailure } from "@/shared/errors/describe-error";
import type { Ref } from "vue";
import type {
  StreamActionRecord,
  StreamActionsSnapshot,
  StreamDraftConsumerSnapshot,
  StreamDraftsSnapshot,
  StreamLocalEvent,
  StreamReplyDraft,
} from "../../../../shared/capability";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export interface ToolPanelStreamDataState {
  streamEvents: Ref<StreamLocalEvent[]>;
  streamDrafts: Ref<StreamReplyDraft[]>;
  streamActions: Ref<StreamActionRecord[]>;
  streamActionsLoaded: Ref<boolean>;
  uncertainStreamRequest: Ref<string>;
  streamDraftConsumer: Ref<StreamDraftConsumerSnapshot | null>;
  loadingStreamEvents: Ref<boolean>;
  loadingStreamDrafts: Ref<boolean>;
  loadingStreamActions: Ref<boolean>;
  loadingStreamDraftConsumer: Ref<boolean>;
  consumingStreamDrafts: Ref<boolean>;
  generatingStreamDraft: Ref<string>;
}

interface ToolPanelStreamDataDependencies {
  requests: ToolPanelRequests;
  state: ToolPanelStreamDataState;
  streamEventId: (event: StreamLocalEvent) => string;
}

export function useToolPanelStreamData({
  requests,
  state,
  streamEventId,
}: ToolPanelStreamDataDependencies) {
  const {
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
  } = state;
  const { beginListRead, listSucceeded, listFailed } = requests;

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

  return {
    loadStreamEvents,
    loadStreamDrafts,
    loadStreamDraftConsumer,
    toggleStreamDraftConsumer,
    consumeStreamDrafts,
    loadStreamActions,
    generateStreamDraft,
    retryStreamDraft,
  };
}
