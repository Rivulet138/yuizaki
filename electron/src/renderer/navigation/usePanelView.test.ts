import { describe, expect, it } from 'vitest'
import { createRenderer, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { usePanelView } from './usePanelView'

describe('route-backed panel tabs', () => {
  it('keeps a direct link and selected tab in sync across Back and Forward', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [
      { name: 'tool', path: '/w/:workspaceId/tool', component: { render: () => null } },
    ] })
    await router.push('/w/desk/tool?view=stream&source=settings')
    const views = ref([{ id: 'capabilities' }, { id: 'stream' }, { id: 'skills' }] as const)
    const { createApp } = createRenderer<object, object>({
      createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
      setText() {}, setElementText() {}, patchProp() {}, insert() {}, remove() {},
      parentNode: () => null, nextSibling: () => null,
    })
    const app = createApp({ render: () => null })
    app.use(router)
    const { activeView, selectView } = app.runWithContext(() => usePanelView('tool', views, 'capabilities'))
    expect(activeView.value).toBe('stream')
    await selectView('skills')
    expect(router.currentRoute.value.fullPath).toBe('/w/desk/tool?view=skills&source=settings')
    expect(activeView.value).toBe('skills')

    const go = (direction: 'back' | 'forward') => new Promise<void>(resolve => {
      const stop = router.afterEach(() => { stop(); resolve() })
      router[direction]()
    })
    await go('back')
    expect(activeView.value).toBe('stream')
    await go('forward')
    expect(activeView.value).toBe('skills')
  })
})
