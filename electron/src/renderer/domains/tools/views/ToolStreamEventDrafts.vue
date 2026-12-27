<template>
  <div class="stream-events-heading">
    <strong>{{ t("tools.stream.eventsTitle") }}</strong>
    <div class="stream-event-heading-actions">
      <el-button
        size="small"
        text
        :loading="panel.consumingStreamDrafts"
        @click="panel.consumeStreamDrafts"
        >{{ t("tools.stream.generatePendingDrafts") }}</el-button
      >
      <el-button
        size="small"
        text
        :loading="panel.loadingStreamEvents"
        @click="panel.loadStreamEvents"
        >{{ t("tools.stream.refreshEvents") }}</el-button
      >
    </div>
  </div>
  <div v-if="panel.streamEvents.length" class="stream-event-list">
    <div
      v-for="event in panel.streamEvents"
      :key="
        event.eventId ||
        event.id ||
        `${event.kind}-${event.createdAt || event.receivedAt}`
      "
      class="stream-event-row"
    >
      <span>{{ panel.streamEventKindLabel(event.kind) }}</span>
      <strong>{{
        event.text || event.message || t("tools.stream.noText")
      }}</strong>
      <small
        >{{ event.author || event.source || t("tools.stream.localSource") }}
        路
        {{
          panel.formatStreamEventTime(
            event.createdAt ?? event.receivedAt ?? event.at,
          )
        }}
        路
        {{
          event.delivered
            ? t("tools.stream.delivered")
            : t("tools.stream.localQueueOnly")
        }}</small
      >
      <div class="stream-event-actions">
        <el-button
          size="small"
          text
          :loading="panel.generatingStreamDraft === panel.streamEventId(event)"
          :disabled="
            !panel.streamEventId(event) || Boolean(panel.generatingStreamDraft)
          "
          @click="panel.generateStreamDraft(event)"
          >{{ t("tools.stream.generateDraft") }}</el-button
        >
        <span
          v-if="panel.streamDraftByEventId.get(panel.streamEventId(event))"
          class="stream-draft-status"
        >
          {{
            panel.streamDraftByEventId.get(panel.streamEventId(event))
              ?.status === "generated"
              ? t("tools.stream.draftGenerated")
              : t("tools.stream.draftFailed")
          }}
        </span>
      </div>
    </div>
  </div>
  <el-empty
    v-else
    :description="t('tools.stream.emptyEvents')"
    :image-size="40"
  />
  <div class="stream-drafts-heading">
    <strong>{{ t("tools.stream.draftsTitle") }}</strong>
    <el-button
      size="small"
      text
      :loading="panel.loadingStreamDrafts"
      @click="panel.loadStreamDrafts"
      >{{ t("tools.stream.refreshDrafts") }}</el-button
    >
  </div>
  <div v-if="panel.streamDrafts.length" class="stream-draft-list">
    <div
      v-for="draft in panel.streamDrafts"
      :key="draft.draftId"
      class="stream-draft-row"
    >
      <div>
        <strong>{{ draft.author || t("tools.stream.viewer") }}</strong>
        <small>{{
          draft.eventText || t("tools.stream.noOriginalMessage")
        }}</small>
      </div>
      <p v-if="draft.reply">{{ draft.reply }}</p>
      <p v-else class="stream-draft-error">
        {{ draft.error || t("tools.stream.noReply") }}
      </p>
      <el-button
        v-if="
          draft.status === 'generated' &&
          draft.reply &&
          draft.sendStatus !== 'known_success' &&
          draft.sendStatus !== 'unknown_effect'
        "
        size="small"
        plain
        :loading="
          panel.previewingStreamCapability ===
          `stream.chat_send:${draft.draftId}`
        "
        :disabled="Boolean(panel.previewingStreamCapability)"
        @click="panel.previewDraftSend(draft)"
        >{{ t("tools.stream.previewSend") }}</el-button
      >
      <el-button
        v-if="draft.status === 'failed'"
        size="small"
        text
        :loading="panel.generatingStreamDraft === draft.eventId"
        :disabled="Boolean(panel.generatingStreamDraft)"
        @click="panel.retryStreamDraft(draft)"
        >{{ t("tools.stream.regenerate") }}</el-button
      >
      <small
        >{{ panel.streamDraftDeliveryLabel(draft) }} 路
        {{ panel.formatStreamEventTime(draft.createdAt) }}</small
      >
    </div>
  </div>
  <el-empty
    v-else
    :description="t('tools.stream.emptyDrafts')"
    :image-size="40"
  />
</template>

<script setup lang="ts">
import { ElEmpty } from "element-plus";
import { ElButton } from "element-plus";
import "element-plus/es/components/empty/style/css";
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
.stream-events-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.stream-events-heading {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--yui-border);
}

.stream-event-list {
  display: grid;
  gap: 6px;
  margin-top: 8px;
}

.stream-event-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 3px 10px;
  padding: 8px 10px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-control);
}

.stream-event-row > span {
  color: var(--yui-muted);
  font-size: 10px;
}

.stream-event-row small {
  color: var(--yui-muted);
  font-size: 10px;
}

.stream-event-row small {
  grid-column: 1 / -1;
}

.stream-event-actions {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 8px;
}

.stream-draft-status {
  color: var(--yui-muted);
  font-size: 10px;
}

.stream-drafts-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--yui-border);
}

.stream-draft-list {
  display: grid;
  gap: 8px;
  margin-top: 8px;
}

.stream-draft-row {
  display: grid;
  gap: 5px;
  padding: 10px 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-control);
}

.stream-draft-row > div {
  display: grid;
  gap: 3px;
}

.stream-draft-row small {
  color: var(--yui-muted);
  font-size: 10px;
}

.stream-draft-row p {
  margin: 0;
  white-space: pre-wrap;
}

.stream-draft-error {
  color: var(--el-color-danger);
}
</style>
