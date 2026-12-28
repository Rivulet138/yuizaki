import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { enabledNavigationModules } from './navigation/modules'

const routes: RouteRecordRaw[] = enabledNavigationModules().map((module) => ({
  path: `/w/:workspaceId/${module.id}/:sessionId?`,
  name: module.id,
  component: module.loader,
  meta: { title: module.title, desc: module.desc },
}))

routes.unshift({
  path: '/',
  redirect: '/w/default/chat'
})

routes.unshift({
  path: '/w/:workspaceId',
  redirect: (to) => `/w/${encodeURIComponent(String(to.params.workspaceId || 'default'))}/chat`
})

// Unknown paths use the normal entry point.
routes.push({
  path: '/:pathMatch(.*)*',
  redirect: '/w/default/chat'
})

export const router = createRouter({
  history: createWebHashHistory(),
  routes
})
