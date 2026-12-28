import { computed, ref } from "vue";
import { systemClient } from "@/api/client";
import type { CapabilityDescriptor } from "../../../../shared/capability";
import { useToolPanelOverviewPresentation } from "./useToolPanelOverviewPresentation";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelOverview(requests: ToolPanelRequests) {
  const capabilities = ref<CapabilityDescriptor[]>([]);
  const selectedCapabilityId = ref("");
  const loadingCapabilities = ref(false);
  const capabilityLoadError = computed(() => requests.listStatus.value.capabilities?.error ?? "");
  const presentation = useToolPanelOverviewPresentation({ capabilities, selectedCapabilityId });

  async function loadCapabilities() {
    const isCurrent = requests.beginListRead("capabilities");
    loadingCapabilities.value = true;
    try {
      const snapshot = await systemClient.capabilities();
      if (!isCurrent()) return;
      capabilities.value = snapshot.capabilities ?? [];
      if (!capabilities.value.some((item) => item.id === selectedCapabilityId.value)) {
        selectedCapabilityId.value = capabilities.value[0]?.id ?? "";
      }
      requests.listSucceeded("capabilities");
    } catch (error) {
      if (!isCurrent()) return;
      capabilities.value = [];
      requests.listFailed("capabilities", error);
    } finally {
      if (isCurrent()) loadingCapabilities.value = false;
    }
  }

  return {
    ...presentation,
    selectedCapabilityId,
    loadingCapabilities,
    capabilityLoadError,
    loadCapabilities,
    pause: () => { loadingCapabilities.value = false; },
  };
}
