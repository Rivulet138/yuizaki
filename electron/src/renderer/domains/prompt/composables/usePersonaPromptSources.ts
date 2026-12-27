import { ElMessage } from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import { useCompanionRuntimeBridge } from "@/app/composables/useCompanionRuntimeBridge";
import { t } from "@/i18n";
import { describeFailure } from "@/shared/errors/describe-error";
import { useCompanionStore } from "@/stores/companionStore";
import type { useWorkspaceStore } from "@/stores/workspaceStore";

interface PromptDraft {
  text: string;
  base: string;
}

interface RuntimeApplication {
  prompt: string;
  status: "pending" | "applied" | "failed";
  error?: string;
}

export function usePersonaPromptSources(
  workspaceStore: ReturnType<typeof useWorkspaceStore>,
) {
  const companionStore = useCompanionStore();
  const { applyActiveCompanionRuntime } = useCompanionRuntimeBridge();

  const activeWorkspace = computed(() => workspaceStore.activeWorkspace);
  const activeCompanion = computed(() => companionStore.activeCompanion);
  const companionLoading = computed(() => companionStore.loading);
  const workspaceDrafts = reactive<Record<string, PromptDraft>>({});
  const companionDrafts = reactive<Record<string, PromptDraft>>({});
  let disposed = false;
  onBeforeUnmount(() => {
    disposed = true;
  });
  const workspaceSaves = reactive<Record<string, boolean>>({});
  const companionSaves = reactive<Record<string, boolean>>({});
  const runtimePending = reactive<Record<string, boolean>>({});
  const runtimeApplications = reactive<Record<string, RuntimeApplication>>({});
  const runtimeKey = (workspaceId: string, companionId: string) =>
    JSON.stringify([workspaceId, companionId]);

  const savingWorkspacePrompt = computed(() =>
    Boolean(workspaceSaves[activeWorkspace.value.id]),
  );
  const savingCompanionPrompt = computed(() =>
    Boolean(companionSaves[activeCompanion.value?.id || ""]),
  );
  const applyingCompanionRuntime = computed(() =>
    Boolean(
      runtimePending[
        runtimeKey(activeWorkspace.value.id, activeCompanion.value?.id || "")
      ],
    ),
  );

  const syncDraft = (
    drafts: Record<string, PromptDraft>,
    id: string | undefined,
    serverText: string,
  ) => {
    if (!id) return;
    const draft = drafts[id];
    if (!draft) drafts[id] = { text: serverText, base: serverText };
    else if (draft.text === draft.base) draft.text = draft.base = serverText;
  };
  watch(
    () =>
      [activeWorkspace.value.id, activeWorkspace.value.system_prompt] as const,
    ([id, text]) => syncDraft(workspaceDrafts, id, text || ""),
    { immediate: true, flush: "sync" },
  );
  watch(
    () =>
      [activeCompanion.value?.id, activeCompanion.value?.persona_prompt] as const,
    ([id, text]) => syncDraft(companionDrafts, id, text || ""),
    { immediate: true, flush: "sync" },
  );
  const workspaceDraft = computed(
    () => workspaceDrafts[activeWorkspace.value.id],
  );
  const companionDraft = computed(() =>
    activeCompanion.value ? companionDrafts[activeCompanion.value.id] : undefined,
  );
  const workspaceSystemPrompt = computed({
    get: () => workspaceDraft.value?.text || "",
    set: (text: string) => {
      if (workspaceDraft.value) workspaceDraft.value.text = text;
    },
  });
  const companionPersonaPrompt = computed({
    get: () => companionDraft.value?.text || "",
    set: (text: string) => {
      if (companionDraft.value) companionDraft.value.text = text;
    },
  });
  const workspacePromptDirty = computed(
    () => workspaceDraft.value?.text !== workspaceDraft.value?.base,
  );
  const companionPromptDirty = computed(
    () => companionDraft.value?.text !== companionDraft.value?.base,
  );
  const workspaceConflict = computed(
    () =>
      workspacePromptDirty.value &&
      workspaceDraft.value?.base !== (activeWorkspace.value.system_prompt || ""),
  );
  const activeRuntimeApplication = computed(() => {
    const companion = activeCompanion.value;
    const application = companion
      ? runtimeApplications[runtimeKey(activeWorkspace.value.id, companion.id)]
      : undefined;
    return application?.prompt === (companion?.persona_prompt || "")
      ? application
      : undefined;
  });
  const resetWorkspaceDraft = () => {
    if (workspaceDraft.value)
      workspaceDraft.value.text = workspaceDraft.value.base =
        activeWorkspace.value.system_prompt || "";
  };
  const resetCompanionDraft = () => {
    if (companionDraft.value)
      companionDraft.value.text = companionDraft.value.base =
        activeCompanion.value?.persona_prompt || "";
  };
  const companionConflict = computed(
    () =>
      companionPromptDirty.value &&
      companionDraft.value?.base !==
        (activeCompanion.value?.persona_prompt || ""),
  );

  const loadCompanions = async () => {
    try {
      await companionStore.loadCompanions();
    } catch {
      ElMessage.warning(t("promptPanel.companion.loadFailed"));
    }
  };
  const commitSavedDraft = (
    draft: PromptDraft,
    submitted: string,
    saved: string,
  ) => {
    if (draft.text === submitted) draft.text = saved;
    draft.base = saved;
  };
  const saveWorkspaceSystemPrompt = async () => {
    if (savingWorkspacePrompt.value || !workspaceDraft.value) return;
    const id = activeWorkspace.value.id;
    const draft = workspaceDraft.value;
    const submitted = draft.text;
    workspaceSaves[id] = true;
    try {
      const saved = await workspaceStore.updateWorkspaceRemote(id, {
        system_prompt: submitted.trim() || null,
      });
      commitSavedDraft(draft, submitted, saved.system_prompt || "");
      ElMessage.success(t("promptPanel.workspace.saved"));
    } catch {
      ElMessage.error(t("promptPanel.workspace.saveFailed"));
    } finally {
      workspaceSaves[id] = false;
    }
  };
  const applySavedCompanionPrompt = async () => {
    const companion = activeCompanion.value;
    if (!companion || applyingCompanionRuntime.value || disposed)
      return;
    const workspaceId = activeWorkspace.value.id;
    const key = runtimeKey(workspaceId, companion.id);
    const application = runtimeApplications[key];
    if (!application || application.prompt !== (companion.persona_prompt || "")) {
      ElMessage.warning(t("promptPanel.persona.savedChanged"));
      return;
    }
    runtimePending[key] = true;
    try {
      await applyActiveCompanionRuntime();
      if (
        companion.id !== activeCompanion.value?.id ||
        workspaceId !== activeWorkspace.value.id ||
        application.prompt !== (activeCompanion.value.persona_prompt || "")
      ) {
        application.status = "pending";
        application.error = t("promptPanel.persona.selectionChanged");
        return;
      }
      application.status = "applied";
      application.error = undefined;
      ElMessage.success(t("promptPanel.persona.personaApplied"));
    } catch (error) {
      application.status = "failed";
      application.error = describeFailure(
        error,
        t("promptPanel.persona.runtimeFailed"),
      );
      if (
        companion.id === activeCompanion.value?.id &&
        workspaceId === activeWorkspace.value.id
      )
        ElMessage.warning(
          t("promptPanel.persona.personaSavedPrefix") + application.error,
        );
    } finally {
      runtimePending[key] = false;
    }
  };

  const saveCompanionPersonaPrompt = async () => {
    if (
      savingCompanionPrompt.value ||
      applyingCompanionRuntime.value ||
      !activeCompanion.value ||
      !companionDraft.value
    )
      return;
    const id = activeCompanion.value.id;
    const workspaceId = activeWorkspace.value.id;
    const draft = companionDraft.value;
    const submitted = draft.text;
    companionSaves[id] = true;
    try {
      const saved = await companionStore.updateCompanion(id, {
        persona_prompt: submitted.trim() || null,
      });
      commitSavedDraft(draft, submitted, saved.persona_prompt || "");
      runtimeApplications[runtimeKey(workspaceId, id)] = {
        prompt: saved.persona_prompt || "",
        status: "pending",
      };
    } catch {
      ElMessage.error(t("promptPanel.companion.saveFailed"));
      companionSaves[id] = false;
      return;
    }
    try {
      if (disposed) return;
      if (
        id === activeCompanion.value?.id &&
        workspaceId === activeWorkspace.value.id
      )
        await applySavedCompanionPrompt();
      else ElMessage.info(t("promptPanel.persona.personaSavedChanged"));
    } finally {
      companionSaves[id] = false;
    }
  };

  onMounted(() => {
    if (!companionStore.companions.length) {
      void loadCompanions();
    }
  });

  return {
    activeWorkspace,
    activeCompanion,
    companionLoading,
    workspaceSystemPrompt,
    workspacePromptDirty,
    workspaceConflict,
    savingWorkspacePrompt,
    saveWorkspaceSystemPrompt,
    resetWorkspaceDraft,
    companionPersonaPrompt,
    companionPromptDirty,
    companionConflict,
    savingCompanionPrompt,
    saveCompanionPersonaPrompt,
    resetCompanionDraft,
    loadCompanions,
    applyingCompanionRuntime,
    activeRuntimeApplication,
    applySavedCompanionPrompt,
  };
}
