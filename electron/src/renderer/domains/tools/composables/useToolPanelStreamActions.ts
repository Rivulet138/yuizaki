import { ElMessage } from "element-plus";
import { t } from "@/i18n";
import { systemClient } from "@/api/client";
import { describeFailure } from "@/shared/errors/describe-error";
import type { Ref } from "vue";
import type { StreamRuntimeSnapshot } from "../../../../shared/capability";

interface StreamActionState {
  streamTakeoverEnabled: Ref<boolean>;
  loadingStreamTakeover: Ref<boolean>;
  loadingStreamProbe: Ref<boolean>;
  streamProbe: Ref<Record<string, unknown> | null>;
  streamLoadError: Ref<string>;
  streamSnapshot: Ref<StreamRuntimeSnapshot | null>;
}

interface StreamActionDependencies {
  state: StreamActionState;
  loadStream: () => Promise<void>;
}

export function useToolPanelStreamActions({
  state,
  loadStream,
}: StreamActionDependencies) {
  const toggleStreamTakeover = async () => {
    state.loadingStreamTakeover.value = true;
    try {
      const result = await systemClient.setStreamTakeover(
        !state.streamTakeoverEnabled.value,
      );
      if (!result.ok) {
        ElMessage.warning(result.error || t("tools.stream.takeoverNotUpdated"));
        return;
      }
      state.streamTakeoverEnabled.value =
        result.enabled ?? !state.streamTakeoverEnabled.value;
      if (result.state && state.streamSnapshot.value) {
        state.streamSnapshot.value = {
          ...state.streamSnapshot.value,
          state: result.state,
          policy: result.policy ?? state.streamSnapshot.value.policy,
        };
      }
      ElMessage.success(
        state.streamTakeoverEnabled.value
          ? t("tools.stream.takeoverEnabledMessage")
          : t("tools.stream.takeoverDisabledMessage"),
      );
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.takeoverError", { message }));
    } finally {
      state.loadingStreamTakeover.value = false;
    }
  };

  const probeStream = async () => {
    state.loadingStreamProbe.value = true;
    state.streamLoadError.value = "";
    try {
      const result = await systemClient.probeStream();
      state.streamProbe.value = result.probe ?? null;
      if (result.state && state.streamSnapshot.value) {
        state.streamSnapshot.value = {
          ...state.streamSnapshot.value,
          state: result.state,
        };
      }
      await loadStream();
      if (!result.ok)
        ElMessage.warning(result.error || t("tools.stream.probeNotPassed"));
      else ElMessage.success(t("tools.stream.probeDone"));
    } catch (error) {
      const message = describeFailure(error, t("tools.log.unknownError"));
      ElMessage.error(t("tools.stream.probeError", { message }));
    } finally {
      state.loadingStreamProbe.value = false;
    }
  };

  return { toggleStreamTakeover, probeStream };
}
