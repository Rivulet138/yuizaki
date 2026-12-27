import { computed, ref } from "vue";
import { t } from "@/i18n";
import { describeFailure } from "@/shared/errors/describe-error";

export function useToolPanelRequests() {
  const listStatus = ref<Record<string, { error: string; updatedAt: string }>>(
    {},
  );

  const listLabels = computed<Record<string, string>>(() => ({
    plugins: t("tools.recovery.list.plugins"),
    capabilities: t("tools.recovery.list.capabilities"),
    history: t("tools.recovery.list.history"),
    stream: t("tools.recovery.list.stream"),
    events: t("tools.recovery.list.events"),
    drafts: t("tools.recovery.list.drafts"),
    actions: t("tools.recovery.list.actions"),
    consumer: t("tools.recovery.list.consumer"),
    obs: t("tools.recovery.list.obs"),
    twitch: t("tools.recovery.list.twitch"),
    skills: t("tools.recovery.list.skills"),
    mcp: "MCP",
  }));

  let pageGeneration = 0;

  const listSequences = new Map<string, number>();

  const beginListRead = (key: string) => {
    const sequence = (listSequences.get(key) || 0) + 1;
    listSequences.set(key, sequence);
    const generation = pageGeneration;
    listStatus.value[key] = {
      error: "",
      updatedAt: listStatus.value[key]?.updatedAt || "",
    };
    return () =>
      generation === pageGeneration && listSequences.get(key) === sequence;
  };

  const listSucceeded = (key: string) => {
    listStatus.value[key] = {
      error: "",
      updatedAt: new Date().toLocaleString(),
    };
  };

  const listFailed = (key: string, error: unknown) => {
    listStatus.value[key] = {
      error: describeFailure(error, t("tools.recovery.refreshFailed")),
      updatedAt: listStatus.value[key]?.updatedAt || "",
    };
  };

  const active = ref(true);
  function invalidate() {
    active.value = false;
    pageGeneration += 1;
  }
  return {
    listStatus,
    listLabels,
    beginListRead,
    listSucceeded,
    listFailed,
    active,
    invalidate,
    generation: () => pageGeneration,
  };
}

export type ToolPanelRequests = ReturnType<typeof useToolPanelRequests>;
