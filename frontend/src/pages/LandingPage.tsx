import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

/* ─── Demo Map Component ────────────────────────────────────────── */
function DemoMap() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animRef = useRef<number>(0);
  const tickRef = useRef(0);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const resize = () => {
      canvas.width = canvas.offsetWidth * window.devicePixelRatio;
      canvas.height = canvas.offsetHeight * window.devicePixelRatio;
      ctx.scale(window.devicePixelRatio, window.devicePixelRatio);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const draw = () => {
      const W = canvas.offsetWidth;
      const H = canvas.offsetHeight;
      tickRef.current++;
      const t = tickRef.current;

      ctx.clearRect(0, 0, W, H);

      // Background
      const bg = ctx.createLinearGradient(0, 0, W, H);
      bg.addColorStop(0, '#0d1b35');
      bg.addColorStop(1, '#0a1628');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // Grid lines
      ctx.strokeStyle = 'rgba(76,145,255,0.08)';
      ctx.lineWidth = 1;
      const gridSize = 38;
      for (let x = 0; x < W; x += gridSize) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = 0; y < H; y += gridSize) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }

      // Roads
      ctx.strokeStyle = 'rgba(100,140,200,0.18)';
      ctx.lineWidth = 9;
      ctx.lineCap = 'round';
      // Horizontal road
      ctx.beginPath();
      ctx.moveTo(0, H * 0.42);
      ctx.bezierCurveTo(W * 0.3, H * 0.38, W * 0.7, H * 0.46, W, H * 0.42);
      ctx.stroke();
      // Diagonal road
      ctx.beginPath();
      ctx.moveTo(W * 0.15, 0);
      ctx.bezierCurveTo(W * 0.3, H * 0.3, W * 0.55, H * 0.6, W * 0.7, H);
      ctx.stroke();

      // Route path
      const routeProgress = (t % 300) / 300;
      const routePoints = [
        { x: W * 0.15, y: H * 0.78 },
        { x: W * 0.32, y: H * 0.6 },
        { x: W * 0.5, y: H * 0.42 },
        { x: W * 0.68, y: H * 0.28 },
        { x: W * 0.82, y: H * 0.18 },
      ];

      // Draw route background
      ctx.beginPath();
      ctx.moveTo(routePoints[0].x, routePoints[0].y);
      for (let i = 1; i < routePoints.length; i++) {
        ctx.lineTo(routePoints[i].x, routePoints[i].y);
      }
      ctx.strokeStyle = 'rgba(76,145,255,0.15)';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.setLineDash([]);
      ctx.stroke();

      // Animated dashed route
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(routePoints[0].x, routePoints[0].y);
      for (let i = 1; i < routePoints.length; i++) {
        ctx.lineTo(routePoints[i].x, routePoints[i].y);
      }
      ctx.strokeStyle = '#4c91ff';
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 8]);
      ctx.lineDashOffset = -t * 0.4;
      ctx.shadowColor = '#4c91ff';
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.restore();

      // Moving dot on route
      const totalPoints = routePoints.length - 1;
      const segIdx = Math.floor(routeProgress * totalPoints);
      const segT = (routeProgress * totalPoints) % 1;
      const safeIdx = Math.min(segIdx, totalPoints - 1);
      const dotX = routePoints[safeIdx].x + (routePoints[safeIdx + 1].x - routePoints[safeIdx].x) * segT;
      const dotY = routePoints[safeIdx].y + (routePoints[safeIdx + 1].y - routePoints[safeIdx].y) * segT;

      // Pulsing ring around moving dot
      const pulseScale = 1 + 0.5 * Math.sin(t * 0.15);
      ctx.beginPath();
      ctx.arc(dotX, dotY, 14 * pulseScale, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(76,145,255,0.12)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(dotX, dotY, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#4c91ff';
      ctx.shadowColor = '#4c91ff';
      ctx.shadowBlur = 16;
      ctx.fill();
      ctx.shadowBlur = 0;

      // Helper: draw a glowing marker
      const drawMarker = (
        mx: number, my: number,
        color: string, glowColor: string,
        icon: string, size = 20
      ) => {
        // glow halo
        ctx.beginPath();
        ctx.arc(mx, my - size * 0.3, size * 1.4, 0, Math.PI * 2);
        ctx.fillStyle = glowColor.replace('1)', '0.15)');
        ctx.fill();
        // pin body
        ctx.beginPath();
        ctx.arc(mx, my - size * 0.4, size * 0.7, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = 18;
        ctx.fill();
        ctx.shadowBlur = 0;
        // pin stem
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(mx - 5, my - size * 0.4);
        ctx.lineTo(mx + 5, my - size * 0.4);
        ctx.fillStyle = color;
        ctx.fill();

        ctx.fillStyle = '#fff';
        ctx.font = `bold ${size * 0.6}px Arial`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(icon, mx, my - size * 0.4);
      };

      // User location (start) - pulsing
      const pulse = 1 + 0.3 * Math.sin(t * 0.1);
      ctx.beginPath();
      ctx.arc(routePoints[0].x, routePoints[0].y, 22 * pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,230,118,0.1)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(routePoints[0].x, routePoints[0].y, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#00e676';
      ctx.shadowColor = '#00e676';
      ctx.shadowBlur = 20;
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 8px Arial';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('YOU', routePoints[0].x, routePoints[0].y);

      // Destination marker
      drawMarker(routePoints[4].x, routePoints[4].y, '#4c91ff', 'rgba(76,145,255,1)', '★', 22);

      // Police station
      drawMarker(W * 0.28, H * 0.22, '#7c4dff', 'rgba(124,77,255,1)', '🚔', 18);

      // Hospital
      drawMarker(W * 0.65, H * 0.64, '#ff1744', 'rgba(255,23,68,1)', '+', 18);

      // Safe help point
      drawMarker(W * 0.48, H * 0.72, '#00bcd4', 'rgba(0,188,212,1)', '✓', 16);

      // Labels
      ctx.font = '600 9px Inter, sans-serif';
      ctx.fillStyle = 'rgba(240,244,255,0.7)';
      ctx.textAlign = 'center';
      ctx.fillText('Police Station', W * 0.28, H * 0.12);
      ctx.fillText('Hospital', W * 0.65, H * 0.74);
      ctx.fillText('SafePoint', W * 0.48, H * 0.82);
      ctx.fillText('Destination', routePoints[4].x, routePoints[4].y + 16);

      // Demo tag
      ctx.font = '700 9px Inter, sans-serif';
      ctx.fillStyle = 'rgba(76,145,255,0.6)';
      ctx.textAlign = 'left';
      ctx.fillText('✦ ILLUSTRATIVE DEMO MAP', 10, H - 10);

      animRef.current = requestAnimationFrame(draw);
    };

    animRef.current = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(animRef.current);
      ro.disconnect();
    };
  }, []);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const W = rect.width;
    const H = rect.height;

    const markers = [
      { x: W * 0.28, y: H * 0.22, text: '🚔 Police Station (Demo)' },
      { x: W * 0.65, y: H * 0.64, text: '🏥 Hospital (Demo)' },
      { x: W * 0.48, y: H * 0.72, text: '✅ Verified Safe Point (Demo)' },
      { x: W * 0.82, y: H * 0.18, text: '📍 Destination (Demo)' },
      { x: W * 0.15, y: H * 0.78, text: '📍 Your Location (Demo)' },
    ];

    for (const m of markers) {
      if (Math.hypot(mx - m.x, my - m.y) < 24) {
        setTooltip({ x: mx, y: my, text: m.text });
        return;
      }
    }
    setTooltip(null);
  };

  return (
    <div className="lp-map-wrapper" style={{ position: 'relative' }}>
      <canvas
        ref={canvasRef}
        className="lp-demo-canvas"
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={() => setTooltip(null)}
        style={{ width: '100%', height: '100%', display: 'block', borderRadius: 'inherit', cursor: 'crosshair' }}
      />
      {tooltip && (
        <div
          className="lp-map-tooltip"
          style={{ left: tooltip.x + 12, top: tooltip.y - 10 }}
        >
          {tooltip.text}
        </div>
      )}
    </div>
  );
}

/* ─── Demo Modal ────────────────────────────────────────────────── */
function DemoModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="lp-modal-backdrop" onClick={onClose}>
      <div className="lp-modal-box" onClick={e => e.stopPropagation()}>
        <button className="lp-modal-close" onClick={onClose} aria-label="Close" id="demo-modal-close">
          <i className="bi bi-x-lg" />
        </button>
        <div className="lp-modal-header">
          <div className="lp-modal-icon"><i className="bi bi-shield-fill-check" /></div>
          <h2 className="lp-modal-title">SafeSphere — Product Demo</h2>
          <p className="lp-modal-sub">See how SafeSphere keeps you safe every step of the journey.</p>
        </div>
        <div className="lp-demo-steps">
          {[
            { icon: 'bi-person-plus', color: '#4c91ff', title: 'Create Your Account', desc: 'Register with your email and build your trusted circle of contacts.' },
            { icon: 'bi-map-fill', color: '#7c4dff', title: 'Plan with SafeRoute', desc: 'Enter your destination and get a real-road route on an interactive map.' },
            { icon: 'bi-shield-check-fill', color: '#00bcd4', title: 'Monitor with SafeHer', desc: 'Set check-in intervals. Missed check-ins automatically alert your circle.' },
            { icon: 'bi-exclamation-octagon-fill', color: '#ff1744', title: 'SilentSOS in One Tap', desc: 'Discreet emergency activation. Your contacts receive an instant alert with your location.' },
          ].map((s, i) => (
            <div className="lp-demo-step" key={i}>
              <div className="lp-demo-step-num">{String(i + 1).padStart(2, '0')}</div>
              <div className="lp-demo-step-icon" style={{ background: `${s.color}22`, color: s.color }}>
                <i className={`bi ${s.icon}`} />
              </div>
              <div>
                <div className="lp-demo-step-title">{s.title}</div>
                <div className="lp-demo-step-desc">{s.desc}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="lp-modal-actions">
          <Link to="/register" className="lp-btn-primary" id="demo-modal-get-started" onClick={onClose}>
            <i className="bi bi-shield-plus" /> Get Started Free
          </Link>
          <button className="lp-btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/* ─── Main Landing Page ─────────────────────────────────────────── */
const navLinks = [
  { href: '#home', label: 'Home' },
  { href: '#features', label: 'Features' },
  { href: '#how-it-works', label: 'How It Works' },
  { href: '#about', label: 'About' },
  { href: '#faq', label: 'FAQ' },
];

const valueCards = [
  { icon: 'bi-cpu-fill', color: '#7c4dff', title: 'Intelligent Monitoring', desc: 'Detects risks before you even notice. Automated check-ins keep your circle informed.' },
  { icon: 'bi-bell-fill', color: '#4c91ff', title: 'Real-Time Alerts', desc: 'Email alerts to your trusted contacts the moment something seems off.' },
  { icon: 'bi-geo-alt-fill', color: '#00bcd4', title: 'Verified Help Network', desc: 'Police, hospitals and safe locations shown nearby when you need local support.' },
  { icon: 'bi-lock-fill', color: '#00e676', title: 'Privacy First', desc: 'Your data. Your control. Location captured only with your explicit permission.' },
];

const faqs = [
  { q: 'Does SafeSphere replace emergency services?', a: 'No. SafeSphere notifies your trusted contacts. Always contact official emergency services (Police: 100, Ambulance: 108, Women Helpline: 1091, Unified: 112) in a real emergency.' },
  { q: 'How is my location used?', a: 'Your location is captured only when you explicitly grant permission — at the moment of an SOS alert or check-in. It is never continuously tracked without your consent.' },
  { q: 'What happens if I miss a check-in?', a: 'After your configured grace period, SafeSphere sends an email alert to your trusted contacts. You can check in again anytime to reset the timer.' },
  { q: 'Who can see my journeys and incidents?', a: 'Only you. Your data is tied to your account and is never shared with other users or third parties.' },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const [demoOpen, setDemoOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const observer = new IntersectionObserver(
      entries => entries.forEach(e => e.isIntersecting && e.target.classList.add('lp-visible')),
      { threshold: 0.12, rootMargin: '0px 0px -30px 0px' }
    );
    document.querySelectorAll('.lp-reveal').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const scrollTo = (id: string) => {
    setMenuOpen(false);
    const el = document.querySelector(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="lp-root">
      {/* ── Navbar ────────────────────────────────── */}
      <header className={`lp-nav${scrolled ? ' lp-nav-scrolled' : ''}`} id="home">
        <div className="lp-nav-inner">
          {/* Brand */}
          <Link to="/" className="lp-brand" id="nav-brand">
            <div className="lp-brand-shield"><i className="bi bi-shield-fill-check" /></div>
            <div>
              <div className="lp-brand-name">SafeSphere</div>
              <div className="lp-brand-tag">Your Safety, All Around.</div>
            </div>
          </Link>

          {/* Center nav */}
          <nav className="lp-nav-links" aria-label="Main navigation">
            {navLinks.map(l => (
              <button
                key={l.href}
                className="lp-nav-link"
                onClick={() => l.href === '#home' ? window.scrollTo({ top: 0, behavior: 'smooth' }) : scrollTo(l.href)}
                id={`nav-${l.label.toLowerCase().replace(/\s+/g, '-')}`}
              >
                {l.label}
              </button>
            ))}
          </nav>

          {/* Right actions */}
          <div className="lp-nav-actions">
            <Link to="/login" className="lp-btn-outline" id="nav-login">Login</Link>
            <Link to="/register" className="lp-btn-primary lp-btn-sm" id="nav-get-started">Get Started</Link>
            <button
              className="lp-hamburger"
              onClick={() => setMenuOpen(o => !o)}
              aria-label="Toggle menu"
              id="nav-hamburger"
            >
              <i className={`bi ${menuOpen ? 'bi-x-lg' : 'bi-list'}`} />
            </button>
          </div>
        </div>

        {/* Mobile menu */}
        {menuOpen && (
          <div className="lp-mobile-menu">
            {navLinks.map(l => (
              <button
                key={l.href}
                className="lp-mobile-link"
                onClick={() => l.href === '#home' ? (setMenuOpen(false), window.scrollTo({ top: 0, behavior: 'smooth' })) : scrollTo(l.href)}
              >
                {l.label}
              </button>
            ))}
            <div className="lp-mobile-actions">
              <Link to="/login" className="lp-btn-outline lp-btn-full" onClick={() => setMenuOpen(false)} id="mobile-login">Login</Link>
              <Link to="/register" className="lp-btn-primary lp-btn-full" onClick={() => setMenuOpen(false)} id="mobile-get-started">Get Started</Link>
            </div>
          </div>
        )}
      </header>

      {/* ── Hero Section ──────────────────────────── */}
      <section className="lp-hero" aria-label="SafeSphere hero">
        {/* Animated background orbs */}
        <div className="lp-orb lp-orb-1" />
        <div className="lp-orb lp-orb-2" />
        <div className="lp-orb lp-orb-3" />
        <div className="lp-grid-bg" aria-hidden="true" />

        <div className="lp-hero-inner">
          {/* Left column */}
          <div className="lp-hero-left">
            <div className="lp-badge">
              <span className="lp-badge-dot" />
              Intelligent Women's Safety &amp; Emergency Response Platform
            </div>
            <h1 className="lp-hero-heading">
              Your Safety<br />
              <span className="lp-gradient-text">All Around.</span>
            </h1>
            <p className="lp-hero-desc">
              Plan safer routes, monitor your journey, stay connected with your trusted circle, and get help when you need it.
            </p>

            {/* Feature highlights */}
            <div className="lp-feature-highlights">
              {[
                { icon: 'bi-map-fill', color: '#4c91ff', label: 'SafeRoute', sub: 'Safer route planning & comparison' },
                { icon: 'bi-shield-check-fill', color: '#7c4dff', label: 'SafeHer', sub: 'Journey monitoring & check-ins' },
                { icon: 'bi-exclamation-octagon-fill', color: '#ff1744', label: 'SilentSOS', sub: 'Discreet emergency activation' },
              ].map(f => (
                <div className="lp-highlight-row" key={f.label}>
                  <div className="lp-highlight-icon" style={{ background: `${f.color}1a`, color: f.color }}>
                    <i className={`bi ${f.icon}`} />
                  </div>
                  <div>
                    <div className="lp-highlight-label">{f.label}</div>
                    <div className="lp-highlight-sub">{f.sub}</div>
                  </div>
                </div>
              ))}
            </div>

            {/* CTAs */}
            <div className="lp-hero-ctas">
              <Link to="/register" className="lp-btn-primary lp-btn-lg" id="hero-cta-main">
                <i className="bi bi-shield-plus" />
                Start Your Safe Journey
              </Link>
              <button
                className="lp-btn-ghost lp-btn-lg"
                onClick={() => setDemoOpen(true)}
                id="hero-cta-demo"
              >
                <i className="bi bi-play-circle-fill" />
                Watch Demo
              </button>
            </div>
          </div>

          {/* Center — Demo Map */}
          <div className="lp-hero-map">
            <div className="lp-map-frame">
              <div className="lp-map-topbar">
                <div className="lp-map-badge">
                  <span className="lp-map-live-dot" />
                  Demo Map
                </div>
                <div className="lp-map-route-label">
                  <i className="bi bi-arrow-right" style={{ fontSize: '0.65rem' }} />
                  Your Location → Destination
                </div>
              </div>
              <DemoMap />
            </div>
          </div>

          {/* Right — Safety panels */}
          <div className="lp-hero-right">
            {/* Safety Status */}
            <div className="lp-panel lp-panel-status lp-reveal">
              <div className="lp-panel-header">
                <div className="lp-status-dot" />
                <span className="lp-panel-title">You're Safe</span>
                <span className="lp-panel-badge-demo">DEMO</span>
              </div>
              <div className="lp-status-subtitle">Journey monitoring is active</div>
              <div className="lp-status-stats">
                <div className="lp-stat-item">
                  <div className="lp-stat-value">3.2 km</div>
                  <div className="lp-stat-label">Distance</div>
                </div>
                <div className="lp-stat-divider" />
                <div className="lp-stat-item">
                  <div className="lp-stat-value">~12 min</div>
                  <div className="lp-stat-label">ETA</div>
                </div>
                <div className="lp-stat-divider" />
                <div className="lp-stat-item">
                  <div className="lp-stat-value">5 min</div>
                  <div className="lp-stat-label">Check-in</div>
                </div>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="lp-panel lp-reveal" style={{ transitionDelay: '100ms' }}>
              <div className="lp-panel-title" style={{ marginBottom: '0.85rem' }}>Quick Actions</div>
              <div className="lp-actions-grid">
                <button
                  className="lp-action-btn lp-action-blue"
                  onClick={() => navigate('/login')}
                  title="Start Journey (login required)"
                  id="quick-start-journey"
                >
                  <i className="bi bi-play-fill" />
                  <span>Start Journey</span>
                </button>
                <button
                  className="lp-action-btn lp-action-purple"
                  onClick={() => navigate('/login')}
                  title="Check In (login required)"
                  id="quick-check-in"
                >
                  <i className="bi bi-check-circle-fill" />
                  <span>Check In</span>
                </button>
                <button
                  className="lp-action-btn lp-action-red"
                  onClick={() => navigate('/login')}
                  title="SOS (login required — not a real SOS from here)"
                  id="quick-sos"
                >
                  <i className="bi bi-exclamation-octagon-fill" />
                  <span>SOS</span>
                </button>
                <button
                  className="lp-action-btn lp-action-teal"
                  onClick={() => navigate('/login')}
                  title="Nearby Help (login required)"
                  id="quick-nearby"
                >
                  <i className="bi bi-geo-alt-fill" />
                  <span>Nearby Help</span>
                </button>
              </div>
              <div className="lp-action-note">
                <i className="bi bi-info-circle" /> Login required to activate
              </div>
            </div>

            {/* Trusted Circle */}
            <div className="lp-panel lp-reveal" style={{ transitionDelay: '200ms' }}>
              <div className="lp-panel-title">Trusted Circle</div>
              <div className="lp-circle-row">
                {['A', 'P', 'R', 'S'].map((initial, i) => (
                  <div
                    className="lp-avatar"
                    key={i}
                    style={{
                      background: [
                        'linear-gradient(135deg,#4c91ff,#7c4dff)',
                        'linear-gradient(135deg,#7c4dff,#00bcd4)',
                        'linear-gradient(135deg,#00bcd4,#00e676)',
                        'linear-gradient(135deg,#ff1744,#ff9100)',
                      ][i],
                    }}
                    title={`Contact ${initial} (Demo)`}
                  >
                    {initial}
                  </div>
                ))}
                <div className="lp-avatar lp-avatar-add" title="Add contact (login required)">+</div>
              </div>
              <div className="lp-circle-note">
                <span className="lp-circle-count">4 contacts</span>
                <span className="lp-circle-ready">
                  <span className="lp-status-dot lp-dot-sm" /> Ready to help <span className="lp-demo-tag">(Demo)</span>
                </span>
              </div>
              <Link to="/login" className="lp-circle-link" id="panel-manage-circle">
                Manage your circle <i className="bi bi-arrow-right" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── Value Proposition Section ───────────────── */}
      <section id="features" className="lp-value-section">
        <div className="lp-orb lp-orb-4" />
        <div className="lp-container">
          <div className="lp-section-header lp-reveal">
            <div className="lp-section-kicker"><i className="bi bi-stars" /> WHY SAFESPHERE</div>
            <h2 className="lp-section-title">
              Why SafeSphere?<br />
              <span className="lp-gradient-text">More than an app — your safety partner.</span>
            </h2>
          </div>

          <div className="lp-value-grid">
            {valueCards.map((card, i) => (
              <div
                className="lp-value-card lp-reveal"
                key={card.title}
                style={{ transitionDelay: `${i * 90}ms` }}
              >
                <div className="lp-value-icon" style={{ background: `${card.color}1a`, color: card.color }}>
                  <i className={`bi ${card.icon}`} />
                </div>
                <h3 className="lp-value-title">{card.title}</h3>
                <p className="lp-value-desc">{card.desc}</p>
              </div>
            ))}
          </div>

          <div className="lp-because-msg lp-reveal">
            <i className="bi bi-heart-fill" style={{ color: '#ff1744' }} />
            {' '}Because you matter.
          </div>
        </div>
      </section>

      {/* ── How It Works ─────────────────────────── */}
      <section id="how-it-works" className="lp-how-section">
        <div className="lp-container">
          <div className="lp-section-header lp-reveal">
            <div className="lp-section-kicker"><i className="bi bi-signpost-split" /> HOW IT WORKS</div>
            <h2 className="lp-section-title">Simple. <span className="lp-gradient-text">Powerful. Reliable.</span></h2>
          </div>
          <div className="lp-steps-grid">
            {[
              { num: '01', icon: 'bi-person-plus', color: '#4c91ff', title: 'Create Your Account', desc: 'Register with your email and add trusted contacts who will be notified in emergencies.' },
              { num: '02', icon: 'bi-map-fill', color: '#7c4dff', title: 'Plan Your Journey', desc: 'Enter your destination. SafeRoute shows your current location and a real route on an interactive map.' },
              { num: '03', icon: 'bi-shield-check-fill', color: '#00bcd4', title: 'Monitor with SafeHer', desc: 'Set check-in intervals. Miss one, and your trusted contacts are automatically alerted.' },
              { num: '04', icon: 'bi-exclamation-octagon-fill', color: '#ff1744', title: 'SOS in One Tap', desc: 'Activate SilentSOS anytime. Your contacts receive an immediate alert with your available location.' },
            ].map((s, i) => (
              <div
                className="lp-step-card lp-reveal"
                key={s.num}
                style={{ transitionDelay: `${i * 90}ms` }}
              >
                <div className="lp-step-num">{s.num}</div>
                <div className="lp-step-icon" style={{ background: `${s.color}1a`, color: s.color }}>
                  <i className={`bi ${s.icon}`} />
                </div>
                <h3 className="lp-step-title">{s.title}</h3>
                <p className="lp-step-desc">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── About / Privacy ──────────────────────── */}
      <section id="about" className="lp-about-section">
        <div className="lp-container">
          <div className="lp-about-grid">
            <div className="lp-reveal">
              <div className="lp-section-kicker"><i className="bi bi-shield-lock" /> ABOUT SAFESPHERE</div>
              <h2 className="lp-section-title">Built for trust,<br /><span className="lp-gradient-text">designed for you.</span></h2>
              {[
                { icon: 'bi-geo-alt', color: '#4c91ff', title: 'Location by permission only', desc: 'GPS is requested explicitly. Your location is captured only when you grant it.' },
                { icon: 'bi-lock', color: '#7c4dff', title: 'Your data is yours', desc: 'Journeys and incidents are private to your account only. Never shared.' },
                { icon: 'bi-shield-check', color: '#00bcd4', title: 'Honest notifications', desc: 'We tell you exactly how many contacts we reached — and how many we couldn\'t.' },
                { icon: 'bi-person-x', color: '#ff9100', title: 'Delete at any time', desc: 'Delete your account and all associated data from Settings at any time.' },
              ].map(item => (
                <div className="lp-about-row" key={item.title}>
                  <div className="lp-about-icon" style={{ background: `${item.color}1a`, color: item.color }}>
                    <i className={`bi ${item.icon}`} />
                  </div>
                  <div>
                    <div className="lp-about-item-title">{item.title}</div>
                    <div className="lp-about-item-desc">{item.desc}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="lp-reveal" style={{ transitionDelay: '120ms' }}>
              <div className="lp-emergency-card">
                <div className="lp-emergency-header">
                  <i className="bi bi-exclamation-triangle-fill" style={{ color: '#ff9100' }} />
                  <strong>SafeSphere does not replace emergency services.</strong>
                </div>
                <p className="lp-emergency-desc">In any genuine emergency, contact official emergency services immediately:</p>
                <div className="lp-emergency-numbers">
                  {[
                    { label: 'Police', num: '100' },
                    { label: 'Ambulance', num: '108' },
                    { label: 'Women Helpline', num: '1091' },
                    { label: 'Emergency (Unified)', num: '112' },
                  ].map(n => (
                    <div className="lp-emergency-num-row" key={n.num}>
                      <span className="lp-en-label">{n.label}</span>
                      <span className="lp-en-number">{n.num}</span>
                    </div>
                  ))}
                </div>
                <p className="lp-emergency-note">
                  SafeSphere notifies your trusted network and creates a record. It does not dispatch police or ambulances.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── FAQ ──────────────────────────────────── */}
      <section id="faq" className="lp-faq-section">
        <div className="lp-container lp-container-narrow">
          <div className="lp-section-header lp-reveal">
            <div className="lp-section-kicker"><i className="bi bi-chat-square-heart" /> FAQ</div>
            <h2 className="lp-section-title">Questions, <span className="lp-gradient-text">answered.</span></h2>
          </div>
          <div className="lp-faq-list">
            {faqs.map((faq, i) => (
              <div
                className={`lp-faq-card lp-reveal${faqOpen === i ? ' lp-faq-open' : ''}`}
                key={i}
                style={{ transitionDelay: `${i * 60}ms` }}
              >
                <button
                  className="lp-faq-q"
                  onClick={() => setFaqOpen(faqOpen === i ? null : i)}
                  aria-expanded={faqOpen === i}
                  id={`faq-item-${i}`}
                >
                  <span>{faq.q}</span>
                  <i className={`bi bi-chevron-${faqOpen === i ? 'up' : 'down'}`} />
                </button>
                {faqOpen === i && <div className="lp-faq-a">{faq.a}</div>}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── CTA Section ──────────────────────────── */}
      <section className="lp-cta-section">
        <div className="lp-orb lp-orb-5" />
        <div className="lp-container lp-text-center">
          <div className="lp-reveal">
            <div className="lp-section-kicker" style={{ justifyContent: 'center' }}><i className="bi bi-shield-check" /> YOUR NEXT STEP</div>
            <h2 className="lp-section-title">Ready to feel safer<br /><span className="lp-gradient-text">everywhere you go?</span></h2>
            <p className="lp-cta-desc">Start with your trusted circle and explore the tools at your own pace. Free to use.</p>
            <div className="lp-cta-actions">
              <Link to="/register" className="lp-btn-primary lp-btn-xl" id="cta-section-register">
                <i className="bi bi-shield-plus" />
                Create Your Account
              </Link>
              <Link to="/login" className="lp-btn-outline lp-btn-xl" id="cta-section-login">
                Login
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── Footer ───────────────────────────────── */}
      <footer className="lp-footer">
        <div className="lp-footer-inner">
          <div className="lp-footer-brand">
            <div className="lp-brand-shield lp-brand-shield-sm"><i className="bi bi-shield-fill-check" /></div>
            <span className="lp-footer-name">SafeSphere</span>
            <span className="lp-footer-tagline">— Personal Safety Platform</span>
          </div>
          <div className="lp-footer-copy">
            &copy; {new Date().getFullYear()} SafeSphere. Built for safety, designed for trust.
          </div>
        </div>
      </footer>

      {/* ── Demo Modal ───────────────────────────── */}
      {demoOpen && <DemoModal onClose={() => setDemoOpen(false)} />}
    </div>
  );
}
