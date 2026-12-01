import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider, useAuth } from './context/AuthContext';

// Pages
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import DashboardPage from './pages/DashboardPage';
import SafeRoutePage from './pages/SafeRoutePage';
import SafeHerPage from './pages/SafeHerPage';
import SilentSOSPage from './pages/SilentSOSPage';
import ContactsPage from './pages/ContactsPage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import NearbyHelpPage from './pages/NearbyHelpPage';
import TrackingPage from './pages/TrackingPage';
import ContactConsentPage from './pages/ContactConsentPage';

// Layout
import AppLayout from './components/AppLayout';

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="d-flex justify-content-center align-items-center" style={{ minHeight: '100vh' }}>
        <div className="ss-spinner"></div>
      </div>
    );
  }

  return isAuthenticated ? <>{children}</> : <Navigate to="/login" replace />;
};

const PublicRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return null;
  return isAuthenticated ? <Navigate to="/dashboard" replace /> : <>{children}</>;
};

function AppRoutes() {
  const navigate = useNavigate();

  // Listen for session-expiry events dispatched by the axios interceptor.
  // Using a custom event + useNavigate avoids a full-page reload, which
  // would remount AuthContext and fire another /api/auth/me request.
  useEffect(() => {
    const handler = () => navigate('/login', { replace: true });
    window.addEventListener('ss:session-expired', handler);
    return () => window.removeEventListener('ss:session-expired', handler);
  }, [navigate]);

  return (
    <Routes>
      {/* Public */}
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
      <Route path="/register" element={<PublicRoute><RegisterPage /></PublicRoute>} />
      {/* Tracking page: public (token-gated on the API side, no JWT required) */}
      <Route path="/track/:incidentId" element={<TrackingPage />} />
      {/* Support path tokens for new links and query tokens from previously issued links. */}
      <Route path="/contact-consent/:token" element={<ContactConsentPage />} />
      <Route path="/contact-consent" element={<ContactConsentPage />} />

      {/* Protected — inside AppLayout sidebar */}
      <Route path="/dashboard" element={<ProtectedRoute><AppLayout><DashboardPage /></AppLayout></ProtectedRoute>} />
      <Route path="/safe-route" element={<ProtectedRoute><AppLayout><SafeRoutePage /></AppLayout></ProtectedRoute>} />
      <Route path="/safe-her" element={<ProtectedRoute><AppLayout><SafeHerPage /></AppLayout></ProtectedRoute>} />
      <Route path="/sos" element={<ProtectedRoute><AppLayout><SilentSOSPage /></AppLayout></ProtectedRoute>} />
      <Route path="/contacts" element={<ProtectedRoute><AppLayout><ContactsPage /></AppLayout></ProtectedRoute>} />
      <Route path="/history" element={<ProtectedRoute><AppLayout><HistoryPage /></AppLayout></ProtectedRoute>} />
      <Route path="/settings" element={<ProtectedRoute><AppLayout><SettingsPage /></AppLayout></ProtectedRoute>} />
      <Route path="/nearby-help" element={<ProtectedRoute><AppLayout><NearbyHelpPage /></AppLayout></ProtectedRoute>} />

      {/* Fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppRoutes />
        <Toaster
          position="top-right"
          toastOptions={{
            style: {
              background: '#0d1b2a',
              color: '#f0f4ff',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: '12px',
            },
            success: { iconTheme: { primary: '#00e676', secondary: '#0d1b2a' } },
            error: { iconTheme: { primary: '#ff1744', secondary: '#0d1b2a' } },
          }}
        />
      </BrowserRouter>
    </AuthProvider>
  );
}
