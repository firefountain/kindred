import { createApp } from 'vue';
import App from './App.vue';
import '@kindred/ui/styles.css';
import './assets/main.css';
import { applyTheme } from './library/theme.js';

applyTheme();
createApp(App).mount('#app');
