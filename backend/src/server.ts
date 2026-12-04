import dns from 'node:dns';

dns.setServers(['8.8.8.8', '1.1.1.1']);
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import rateLimit from 'express-rate-limit';

import { errorHandler, notFound } from './middleware/errorHandler';
import { protect } from './middleware/auth';
import { checkMissedCheckIns } from './routes/journeys';
import {
  getAnalyticsOverviewRoute,
  getDetectionHistoryRoute,
  getIncidentAnalyticsRoute,
  getJourneyAnalyticsRoute,
  getScoreTrendRoute,
} from './routes/analytics';
import { monitorActiveJourneys } from './services/safetyAnalytics';
import { processPendingVoiceCallCampaigns } from './services/voiceCallService';

// Route handlers
import { register, login, logout, getMe } from './routes/auth';
import { getProfile, updateProfile, changePassword, deleteAccount } from './routes/users';
import {
  getContacts,
  createContact,
  updateContact,
  deleteContact,
  requestVoiceCallConsent,
  confirmVoiceCallConsent,
  testVoiceCallContact,
} from './routes/contacts';
import { getJourneys, createJourney, getJourney, startJourney, checkIn, completeJourney, cancelJourney, updateJourney, updateJourneyLocation } from './routes/journeys';
import {
  createIncident, getIncidents, getIncident, updateIncidentStatus,
  updateIncidentLocation, getIncidentStatus, getSmsDraft, notifyIncident, resolveIncident,
} from './routes/incidents';
import {
  getTrackingDataByToken, getLiveLocationByToken, getLocationHistoryByToken, getLocationHistory,
} from './routes/tracking';
import { startEmergencyCalls, joinConference, replayAlert, exotelSmsCallback, twilioSmsCallback } from './routes/voiceCalls';
import { recoverUndispatchedIncidents, retryFailedSms } from './services/emergencyDispatchService';
import { getTrackingData, getLiveLocation, revokeTrackingTokens } from './routes/tracking';
import { getNearbyHelp } from './routes/nearbyHelp';
import { exotelVoiceCallCallback } from './routes/voiceCallCallbacks';
import { twilioConferenceTwiml, twilioVoiceStatusCallback } from './routes/twilioVoice';

const app = express();
// Behind Render's/any reverse proxy: needed for correct client IPs (rate limits) and HTTPS detection.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

// ─── Security middleware ──────────────────────────────────────────────────────
app.use(helmet({
  crossOriginEmbedderPolicy: false,
}));

const allowedOrigins = [
  process.env.FRONTEND_URL,
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
].filter(Boolean) as string[];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));

// ─── Rate limiting ────────────────────────────────────────────────────────────
// Strict limiter: only for login / register (brute-force protection)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  message: { success: false, message: 'Too many attempts. Please try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const sosLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5,
  message: { success: false, message: 'Too many SOS requests. Please wait a moment.' },
});

const consentRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  message: { success: false, message: 'Too many consent requests. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

const consentConfirmationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many consent attempts. Please try again shortly.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Tracking page: unauthenticated but rate-limited to prevent token brute-force.
// 30/min per IP is plenty for a contact refreshing every 30s and a bit of typo retries.
const trackingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { success: false, message: 'Too many tracking requests. Please slow down.' },
});

// Nearby-help proxies an external API; allow generous retries after Overpass failures
const nearbyHelpLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 30,
  message: { success: false, message: 'Too many nearby-help requests. Please wait a moment.' },
});

const exotelCallbackLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: { success: false, message: 'Too many voice-call callbacks.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// General limiter: raised to accommodate a typical authenticated session.
// A single page visit can generate 4-6 parallel requests (dashboard + auth/me + history).
// 500/15 min ≈ 33 req/min — still prevents scrapers while supporting normal use.
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
});

// ─── Body parsing ─────────────────────────────────────────────────────────────
// A selected journey route can include up to 1,000 coordinate pairs.
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use(cookieParser());

// ─── Logging ──────────────────────────────────────────────────────────────────
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else {
  // Production: don't log request bodies (may contain sensitive info)
  app.use(morgan('combined'));
}

app.use(generalLimiter);

// ─── Health check ─────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    success: true,
    status: 'ok',
    environment: process.env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// ─── Auth routes ──────────────────────────────────────────────────────────────
// authLimiter only on the credential-submission endpoints (brute-force prevention).
// /api/auth/me is called once per page mount for session restore — do not rate-limit it.
app.post('/api/auth/register', authLimiter, register);
app.post('/api/auth/login', authLimiter, login);
app.post('/api/auth/logout', protect, logout);
app.get('/api/auth/me', protect, getMe);

// ─── User profile routes ──────────────────────────────────────────────────────
app.get('/api/users/me', protect, getProfile);
app.patch('/api/users/me', protect, updateProfile);
app.post('/api/users/me/change-password', protect, changePassword);
app.delete('/api/users/me', protect, deleteAccount);

// ─── Trusted contacts routes ──────────────────────────────────────────────────
app.get('/api/contacts', protect, getContacts);
app.post('/api/contacts', protect, createContact);
app.post('/api/contacts/:id/voice-call-test', protect, testVoiceCallContact);
app.post('/api/contacts/:id/voice-consent-request', protect, consentRequestLimiter, requestVoiceCallConsent);
app.post('/api/contacts/voice-consent/confirmation', consentConfirmationLimiter, confirmVoiceCallConsent);
app.patch('/api/contacts/:id', protect, updateContact);
app.delete('/api/contacts/:id', protect, deleteContact);

// ─── Journey routes ───────────────────────────────────────────────────────────
app.get('/api/journeys', protect, getJourneys);
app.post('/api/journeys', protect, createJourney);
app.get('/api/journeys/:id', protect, getJourney);
app.patch('/api/journeys/:id', protect, updateJourney);
app.post('/api/journeys/:id/start', protect, startJourney);
app.post('/api/journeys/:id/check-ins', protect, checkIn);
app.post('/api/journeys/:id/complete', protect, completeJourney);
app.post('/api/journeys/:id/cancel', protect, cancelJourney);
// Live GPS update from user's device → persisted to journey.latestLocation
app.patch('/api/journeys/:id/location', protect, updateJourneyLocation);

// ─── Authenticated safety analytics ──────────────────────────────────────────
app.get('/api/analytics/overview', protect, getAnalyticsOverviewRoute);
app.get('/api/analytics/journeys/:id', protect, getJourneyAnalyticsRoute);
app.get('/api/analytics/trends', protect, getScoreTrendRoute);
app.get('/api/analytics/events', protect, getDetectionHistoryRoute);
app.get('/api/analytics/incidents', protect, getIncidentAnalyticsRoute);

// ─── Incident routes ──────────────────────────────────────────────────────────
app.get('/api/incidents', protect, getIncidents);
app.post('/api/incidents', protect, sosLimiter, createIncident);
app.get('/api/incidents/:id', protect, getIncident);
app.patch('/api/incidents/:id/status', protect, updateIncidentStatus);

// Live GPS pushed by the user's device (web page or Android service) while an SOS is active.
// Own limiter: a phone legitimately posts every ~10-15 s (≈ 6/min), so allow 30/min.
const locationPushLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: { success: false, message: 'Too many location updates.' },
});
app.post('/api/incidents/:id/location', protect, locationPushLimiter, updateIncidentLocation);
app.get('/api/incidents/:id/status', protect, getIncidentStatus);
app.get('/api/incidents/:id/sms-draft', protect, sosLimiter, getSmsDraft);
app.post('/api/incidents/:id/notify', protect, sosLimiter, notifyIncident);

// Exotel callbacks are authenticated using the signed CustomField on each call.
app.post('/api/callbacks/exotel/voice', exotelCallbackLimiter, exotelVoiceCallCallback);
app.post('/api/callbacks/exotel/sms', exotelCallbackLimiter, exotelSmsCallback);
app.post('/api/callbacks/twilio/sms', exotelCallbackLimiter, twilioSmsCallback);
app.post('/api/callbacks/twilio/voice', exotelCallbackLimiter, twilioVoiceStatusCallback);
app.post('/api/twilio/voice/conference', exotelCallbackLimiter, twilioConferenceTwiml);

// ─── /api/v1 aliases (names used in the SRS) ─────────────────────────────────
app.post('/api/v1/incidents/sos', protect, sosLimiter, createIncident);
app.post('/api/v1/incidents/:id/notify', protect, sosLimiter, notifyIncident);
app.post('/api/v1/incidents/:id/location', protect, locationPushLimiter, updateIncidentLocation);
app.get('/api/v1/incidents/:id/status', protect, getIncidentStatus);
app.post('/api/v1/incidents/:id/resolve', protect, resolveIncident);
app.post('/api/v1/voice-calls/emergency', protect, sosLimiter, startEmergencyCalls);
app.post('/api/v1/voice-calls/conference', protect, sosLimiter, joinConference);
app.post('/api/v1/voice-calls/replay-alert', protect, sosLimiter, replayAlert);
app.post('/api/v1/voice-calls/callback', exotelCallbackLimiter, exotelVoiceCallCallback);
// Token-only tracking (contacts open these from the SMS link; the token IS the credential)
app.get('/api/v1/tracking/:token', trackingLimiter, getTrackingDataByToken);
app.get('/api/v1/tracking/:token/location', trackingLimiter, getLiveLocationByToken);
app.get('/api/v1/tracking/:token/history', trackingLimiter, getLocationHistoryByToken);

// ─── Secure tracking routes (unauthenticated — token-gated) ──────────────────
// Token is a 320-bit random value; only the SHA-256 hash is stored in MongoDB.
// Rate-limited to prevent brute-force enumeration.
app.get('/api/track/:incidentId', trackingLimiter, getTrackingData);
app.get('/api/track/:incidentId/location', trackingLimiter, getLiveLocation);
app.get('/api/track/:incidentId/history', trackingLimiter, getLocationHistory);
// Revocation requires owner JWT authentication
app.post('/api/track/:incidentId/revoke', protect, revokeTrackingTokens);

// ─── Nearby Help proxy routes ─────────────────────────────────────────────────
// Proxies Overpass API calls — data © OpenStreetMap contributors, ODbL 1.0
// Data is NOT stored permanently; each response is ephemeral per request.
app.get('/api/nearby-help', protect, nearbyHelpLimiter, getNearbyHelp);

// ─── 404 & error handling ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Database connection ──────────────────────────────────────────────────────
const connectDB = async () => {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    console.error('MONGODB_URI not set in environment variables.');
    process.exit(1);
  }
  try {
    await mongoose.connect(uri);
    console.info('[DB] Connected to MongoDB Atlas');
  } catch (err) {
    console.error('[DB] Connection failed:', err);
    process.exit(1);
  }
};

// ─── Server startup ───────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT || '10000');

const validateTrackingFrontendUrl = (): void => {
  if (process.env.NODE_ENV !== 'production') return;

  const frontendUrl = process.env.FRONTEND_URL;
  if (!frontendUrl) {
    throw new Error('FRONTEND_URL must be set to the public frontend URL in production.');
  }

  let url: URL;
  try {
    url = new URL(frontendUrl);
  } catch {
    throw new Error('FRONTEND_URL must be a valid public HTTPS URL in production.');
  }

  const hostname = url.hostname.toLowerCase();
  const isLocalHostname = hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname === '0.0.0.0'
    || hostname.startsWith('127.')
    || hostname === '[::1]';

  if (url.protocol !== 'https:' || isLocalHostname) {
    throw new Error('FRONTEND_URL must be a public HTTPS URL, not a localhost address, in production.');
  }
};

const start = async () => {
  validateTrackingFrontendUrl();
  await connectDB();

  const server = app.listen(PORT, () => {
    console.info(`[Server] SafeSphere API running on port ${PORT} (${process.env.NODE_ENV})`);
    console.info(`[Server] Frontend URL: ${process.env.FRONTEND_URL}`);

    setInterval(async () => {
      await checkMissedCheckIns();
      try {
        await monitorActiveJourneys();
      } catch (error) {
        console.error('[Scheduler] Safety analytics monitor failed:', error);
      }
      try {
        await recoverUndispatchedIncidents();
        await retryFailedSms();
      } catch (error) {
        console.error('[Scheduler] Emergency SMS recovery failed:', error);
      }
      try {
        await processPendingVoiceCallCampaigns();
      } catch (error) {
        console.error('[Scheduler] Voice-call campaign recovery failed:', error);
      }
    }, 2 * 60 * 1000);

    void processPendingVoiceCallCampaigns().catch((error) => {
      console.error('[Scheduler] Initial voice-call campaign recovery failed:', error);
    });

    console.info('[Scheduler] Missed check-in, safety analytics, and voice-call monitors started (every 2 minutes)');
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code === 'EADDRINUSE') {
      console.error(
        `[Server] Port ${PORT} is already in use. Another backend instance may already be running. ` +
        'Stop it with Ctrl+C in its terminal, or set a different PORT in backend/.env.'
      );
      return;
    }

    console.error('[Server] Failed to start:', error);
  });
};

start();

export default app;
