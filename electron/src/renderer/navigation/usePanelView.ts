import { computed, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { resolveSidebarView } from './sidebarNavigation'

/** The visible tab follows the URL, including direct links and Back/Forward. */
export function usePanelView<T extends string>(
  panel: string,
  views: Readonly<Ref<readonly { id: T }[]>>,
  defaultView: T,
) {
  const route = useRoute()
  const router = useRouter()
  const activeView = computed(() => resolveSidebarView(route.query.view, views.value, defaultView))
  const isCurrentPanel = () => route.name === panel
  const selectView = (view: T) => {
    if (!isCurrentPanel() || activeView.value === view) return
    return router.push({ name: panel, params: route.params, query: { ...route.query, view } })
  }
  return { activeView, selectView, isCurrentPanel }
}
