import { apiRequest } from './client.js';

// Hardcover and DoesTheDogDie, through Kindred's server.
const BASE = '/api/v1/sources';
const csv = values => encodeURIComponent((values || []).join(','));

export const getSourcesStatus = () => apiRequest(`${BASE}/status`);
export const getCatalogue = () => apiRequest(`${BASE}/catalogue`);
export const syncHardcover = () => apiRequest(`${BASE}/hardcover/sync`, { method: 'POST' });
export const fillFromSources = ({ force = false, only = null } = {}) => apiRequest(`${BASE}/fill`, { method: 'POST', body: { force, only } });
export const discoverOnHardcover = ({ moods = [], genres = [], with: wanted = [], without = [], any = false, length = '', page = 1, about = '', subjects = [], subjectsAny = false, sort = 'for-you' }) =>
  apiRequest(`${BASE}/hardcover/discover?moods=${csv(moods)}&genres=${csv(genres)}&with=${csv(wanted)}&without=${csv(without)}&any=${any ? 1 : 0}&length=${length}&page=${page}&about=${encodeURIComponent(about)}&subjects=${csv(subjects)}&subjectsAny=${subjectsAny ? 1 : 0}&sort=${sort}`);
export const askHardcover = (text, sort = 'for-you') => apiRequest(`${BASE}/hardcover/ask?q=${encodeURIComponent(text)}&sort=${sort}`);
export const likeOnHardcover = (itemId, sort = 'for-you') => apiRequest(`${BASE}/hardcover/like/${encodeURIComponent(itemId)}?sort=${sort}`);
export const getHardcoverSubjects = () => apiRequest(`${BASE}/hardcover/subjects`);
export const matchOnHardcover = books => apiRequest(`${BASE}/hardcover/match`, { method: 'POST', body: { books: books.map(book => ({ title: book.title, authors: book.authors || [] })) } });
