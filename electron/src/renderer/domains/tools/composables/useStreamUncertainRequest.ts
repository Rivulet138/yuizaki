import { ref, watch } from "vue";
import { useRoute } from "vue-router";

export function useStreamUncertainRequest() {
  const route = useRoute();
  const storageKey = `yuizaki.stream.unknown:${String(route.params.workspaceId || "default")}`;

  const readRequest = () => {
    try {
      return window.sessionStorage.getItem(storageKey) || "";
    } catch {
      return "";
    }
  };

  const request = ref(readRequest());

  watch(
    request,
    (requestId) => {
      try {
        if (requestId)
          window.sessionStorage.setItem(storageKey, requestId);
        else window.sessionStorage.removeItem(storageKey);
      } catch {
        // The in-memory lock and server audit remain available.
      }
    },
    { flush: "sync" },
  );

  return request;
}
