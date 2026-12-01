import { useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';

const navItems = [
  { to: '/dashboard', icon: 'bi-grid-1x2', label: 'Dashboard' },
  { to: '/safe-route', icon: 'bi-map', label: 'SafeRoute' },
  { to: '/safe-her', icon: 'bi-shield-check', label: 'SafeHer' },
  { to: '/sos', icon: 'bi-exclamation-octagon', label: 'SilentSOS', danger: true },
  { to: '/contacts', icon: 'bi-people', label: 'Trusted Contacts' },
  { to: '/nearby-help', icon: 'bi-geo-alt-fill', label: 'Nearby Help' },
  { to: '/history', icon: 'bi-clock-history', label: 'History' },
  { to: '/settings', icon: 'bi-gear', label: 'Settings' },
];

interface AppLayoutProps {
  children: React.ReactNode;
}

export default function AppLayout({ children }: AppLayoutProps) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const activePage = navItems.find((item) => item.to === location.pathname)?.label ?? 'SafeSphere';
  const initials = user?.name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'SS';

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      toast.success('Logged out successfully.');
      navigate('/');
    } catch {
      toast.error('Logout failed. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="ss-workspace-shell">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <button
          type="button"
          className="ss-sidebar-overlay"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close navigation"
        />
      )}

      {/* Sidebar */}
      <nav className={`ss-sidebar d-flex flex-column${sidebarOpen ? ' open' : ''}`} aria-label="Main navigation">
        {/* Brand */}
        <div className="ss-sidebar-brand">
          <div className="ss-logo"><i className="bi bi-shield-shaded" /></div>
          <span className="ss-sidebar-brand-copy">
            <span>Safe<span className="ss-gradient-text">Sphere</span></span>
            <small>Your Safety, All Around.</small>
          </span>
        </div>

        {/* Nav Links */}
        <div className="ss-sidebar-nav flex-grow-1 overflow-auto">
          <div className="ss-sidebar-caption">YOUR SPACE</div>
          <nav className="ss-nav-list">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}${item.danger ? ' ss-nav-danger' : ''}`}
                onClick={() => setSidebarOpen(false)}
              >
                <i className={`bi ${item.icon}`} />
                {item.label}
                {item.to === '/sos' && <span className="ss-nav-emergency-dot" aria-label="Emergency tool" />}
              </NavLink>
            ))}
          </nav>
          <div className="ss-sidebar-note">
            <span className="ss-sidebar-note-icon"><i className="bi bi-shield-lock" /></span>
            <strong>Your safety, your choice</strong>
            <span>You decide when to share your location and with whom.</span>
          </div>
        </div>

        {/* User & Logout */}
        <div className="ss-sidebar-account">
          <div className="ss-account-summary">
            <div className="ss-account-avatar">{initials}</div>
            <div className="ss-account-copy">
              <strong>{user?.name}</strong>
              <span>{user?.email}</span>
            </div>
          </div>
          <button
            className="ss-logout-button"
            onClick={handleLogout}
            disabled={loggingOut}
            aria-label="Log out"
          >
            <i className="bi bi-box-arrow-right" />
            {loggingOut ? 'Logging out...' : 'Log Out'}
          </button>
        </div>
      </nav>

      {/* Main */}
      <main className="ss-main-content">
        {/* Mobile topbar */}
        <div className="ss-mobile-topbar">
          <button
            className="ss-mobile-menu-button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label="Toggle sidebar"
            aria-expanded={sidebarOpen}
          >
            <i className="bi bi-list" />
          </button>
          <div className="ss-logo"><i className="bi bi-shield-shaded" /></div>
          <span className="ss-mobile-brand">Safe<span className="ss-gradient-text">Sphere</span></span>
          <span className="ss-mobile-user-avatar">{initials}</span>
        </div>

        <header className="ss-workspace-topbar">
          <div>
            <span className="ss-workspace-breadcrumb">SAFESPHERE <i className="bi bi-chevron-right" /> {activePage.toUpperCase()}</span>
            <div className="ss-workspace-heading">{activePage}</div>
          </div>
          <div className="ss-workspace-topbar-right">
            <span className="ss-workspace-secure"><i className="bi bi-shield-lock" /> Private workspace</span>
            <div className="ss-workspace-avatar" title={user?.name}>{initials}</div>
          </div>
        </header>

        <div className="ss-workspace-content">
          <div key={location.pathname} className="ss-route-transition">
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}
