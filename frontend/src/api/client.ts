import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:10000',
  withCredentials: true, // Send cookies with every request
  timeout: 60000, // increased to match backend Overpass timeout
  headers: { 'Content-Type': 'application/json' },
});

// ─── Request interceptor — attach token if stored ─────────────────────────────
api.interceptors.request.use((config) => {
  const token = localStorage.getItem('ss_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ─── Response interceptor — handle expired sessions ───────────────────────────
// IMPORTANT: Do NOT use window.location.href here — that causes a full-page
// reload which re-mounts AuthContext and fires another /api/auth/me request,
// creating a 401 redirect loop. Instead, dispatch a custom event so the React
// tree can react via useNavigate() without a reload.
// Also skip this handler for /api/auth/me itself — AuthContext already clears
// state when /me returns 401, so no extra redirect is needed.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url: string = error.config?.url ?? '';
    const isAuthEndpoint = url.includes('/api/auth/');
    const isAuthPage =
      window.location.pathname.includes('/login') ||
      window.location.pathname.includes('/register');

    if (error.response?.status === 401 && !isAuthEndpoint && !isAuthPage) {
      localStorage.removeItem('ss_token');
      localStorage.removeItem('ss_user');
      // Fire a custom event — App.tsx listens and navigates without reloading.
      window.dispatchEvent(new CustomEvent('ss:session-expired'));
    }
    return Promise.reject(error);
  }
);

export default api;
