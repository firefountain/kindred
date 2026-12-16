import { apiRequest } from './client.js';

const BASE = '/api/v1/storygraph';
const csv = values => encodeURIComponent((values || []).join(','));

export const getStoryGraphShelfStatus = () => apiRequest(`${BASE}/status`);
export const fillFromStoryGraph = (force = false) => apiRequest(`${BASE}/fill`, { method: 'POST', body: { force } });
export const syncStoryGraph = () => apiRequest(`${BASE}/sync`, { method: 'POST' });
export const getStoryGraphForItem = (libraryId, itemId) => apiRequest(`${BASE}/items/${encodeURIComponent(libraryId)}/${encodeURIComponent(itemId)}`, { method: 'POST' });
export const getStoryGraphForYou = () => apiRequest(`${BASE}/for-you`);
export const getStoryGraphMoods = () => apiRequest(`${BASE}/moods`);
export const discoverOnStoryGraph = ({ moods, paces, genres, page = 1 }) => apiRequest(`${BASE}/discover?moods=${csv(moods)}&paces=${csv(paces)}&genres=${csv(genres)}&page=${page}`);
export const peekStoryGraph = query => apiRequest(`${BASE}/peek?q=${encodeURIComponent(query)}`);
export const wantOnStoryGraph = id => apiRequest(`${BASE}/want/${encodeURIComponent(id)}`, { method: 'POST' });
