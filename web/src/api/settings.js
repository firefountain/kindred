import { apiRequest } from './client.js';

export const getSettings = () => apiRequest('/api/v1/settings');
export const saveSettings = patch => apiRequest('/api/v1/settings', { method: 'PATCH', body: patch });
export const checkSources = () => apiRequest('/api/v1/settings/check', { method: 'POST' });
export const getStoreStatus = () => apiRequest('/api/v1/store/status');
export const saveStoreKey = key => apiRequest('/api/v1/store/key', { method: 'PUT', body: { key } });
export const forgetStoreKey = () => apiRequest('/api/v1/store/key', { method: 'DELETE' });
export const getUsenetStatus = () => apiRequest('/api/v1/store/usenet/status');
export const saveUsenetKey = key => apiRequest('/api/v1/store/usenet/key', { method: 'PUT', body: { key } });
export const forgetUsenetKey = () => apiRequest('/api/v1/store/usenet/key', { method: 'DELETE' });
export const getStoryGraphStatus = ({ check = false } = {}) => apiRequest(`/api/v1/store/storygraph/status${check ? '?check=1' : ''}`);
export const openStoryGraphSignIn = () => apiRequest('/api/v1/store/storygraph/open-sign-in', { method: 'POST' });
export const importStoryGraphCookies = () => apiRequest('/api/v1/store/storygraph/import', { method: 'POST' });
export const saveStoryGraphCookies = cookies => apiRequest('/api/v1/store/storygraph/cookies', { method: 'PUT', body: { cookies } });
export const forgetStoryGraphCookies = () => apiRequest('/api/v1/store/storygraph/cookies', { method: 'DELETE' });
export const moveBooksFolder = path => apiRequest('/api/v1/settings/books-folder', { method: 'POST', body: { path } });
export const hideSuggestion = ({ title, authors }, hidden) => apiRequest('/api/v1/settings/hidden', { method: 'POST', body: { title, authors, hidden } });
export const clearCache = () => apiRequest('/api/v1/settings/cache', { method: 'DELETE' });
