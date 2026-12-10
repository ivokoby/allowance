import { createRouter, createWebHistory } from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'home', component: () => import('./views/Landing.vue') },
    { path: '/plans', name: 'plans', component: () => import('./views/Plans.vue') },
    { path: '/subscribe', redirect: '/plans' },
    { path: '/subscribe/:planId', name: 'checkout', component: () => import('./views/Checkout.vue') },
    { path: '/wallet', name: 'wallet', component: () => import('./views/Wallet.vue') },
    { path: '/subscriptions', redirect: '/wallet' },
    { path: '/merchant/new', name: 'merchant-new', component: () => import('./views/MerchantNew.vue') },
    { path: '/merchant/:merchantId?', name: 'merchant', component: () => import('./views/Merchant.vue') },
    { path: '/agent', name: 'agent', component: () => import('./views/Agent.vue') },
    { path: '/security', name: 'security', component: () => import('./views/Transparency.vue') },
    { path: '/transparency', redirect: '/security' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: (to, _from, saved) => saved ?? (to.hash ? { el: to.hash, top: 72 } : { top: 0 }),
})
