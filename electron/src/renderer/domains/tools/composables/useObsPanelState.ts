import { ref, type Ref } from 'vue'
import type { StreamObsProfile, StreamRuntimeSnapshot } from '../../../../shared/capability'

export function useObsPanelState(streamSnapshot: Ref<StreamRuntimeSnapshot | null>) {
  const obsProfiles = ref<StreamObsProfile[]>([])
  const obsCurrentProfile = ref('')
  const obsEndpointDraft = ref('')
  const obsPasswordDraft = ref('')
  const obsAllowRemote = ref(false)
  const obsProfileDraft = ref('')
  const configuringObs = ref(false)
  const loadingObsProfiles = ref(false)

  function initializeObsFromSnapshot() {
    obsEndpointDraft.value = streamSnapshot.value?.adapter?.endpoint || ''
    obsAllowRemote.value = streamSnapshot.value?.adapter?.remoteAllowed === true
  }

  return {
    obsProfiles,
    obsCurrentProfile,
    obsEndpointDraft,
    obsPasswordDraft,
    obsAllowRemote,
    obsProfileDraft,
    configuringObs,
    loadingObsProfiles,
    initializeObsFromSnapshot,
  }
}
