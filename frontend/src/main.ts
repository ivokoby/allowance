import { createApp } from 'vue'
import App from './App.vue'
import { router } from './router'
import { reveal } from './lib/reveal'
import './styles.css'

createApp(App).use(router).directive('reveal', reveal).mount('#app')
