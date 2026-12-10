import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/Landing.vue') },
    { path: '/plans', name: 'plans', component: () => import('./views/Plans.vue') },
    { path: '/subscribe', redirect: '/plans' },
    { path: '/subscribe/:planId', name: 'checkout', component: () => import('./views/Checkout.vue') },
    { path: '/subscriptions', name: 'subscriptions', component: () => import('./views/Subscriptions.vue') },
    { path: '/merchant/new', name: 'merchant-new', component: () => import('./views/MerchantNew.vue') },
    { path: '/merchant/:merchantId?', name: 'merchant', component: () => import('./views/Merchant.vue') },
    { path: '/agent', name: 'agent', component: () => import('./views/Agent.vue') },
    { path: '/security', name: 'security', component: () => import('./views/Transparency.vue') },
    { path: '/transparency', redirect: '/security' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: (to) => (to.hash ? { el: to.hash, top: 56 } : { top: 0 }),
})
