/**
 * tracking.ts — Secure live journey tracking API
 *
 * Endpoints:
 *   GET  /api/track/:incidentId          — public, token required via ?token=
 *   GET  /api/track/:incidentId/location — live location polling, token required
 *   POST /api/track/:incidentId/revoke   — owner revokes all tracking tokens
 *
 * Security design:
 *   • Raw token arrives via query parameter; we hash it (SHA-256) and look up only the hash.
 *   • Raw token is NEVER logged or stored.
 *   • Route is unauthenticated (contacts may not have accounts) but token-gated.
 *   • Rate limiting applied in server.ts (trackingLimiter).
 *   • Coordinates returned only when token is valid, unexpired, and unrevoked.
 *   • Owner can revoke all tokens via POST /revoke (requires normal JWT auth).
 */

import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth';
import TrackingToken from '../models/TrackingToken';
import Incident from '../models/Incident';
import Journey from '../models/Journey';
import User from '../models/User';
import { ApiError } from '../middleware/errorHandler';
import { googleMapsUrl } from '../services/notificationService';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const hashToken = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');

const isValidRawToken = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^[a-f0-9]{80}$/.test(raw);

/** Return 401 without leaking whether the token exists or is expired/revoked */
const tokenDenied = (res: Response) => {
  res.status(401).json({
    success: false,
    message: 'Access denied. This tracking link is invalid, expired, or has been revoked.',
  });
};

// ─── GET /api/track/:incidentId — Tracking page data ─────────────────────────

export const getTrackingData = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const rawToken = req.query.token;

    if (!isValidRawToken(rawToken)) {
      tokenDenied(res);
      return;
    }

    const tokenDoc = await TrackingToken.findOne({ tokenHash: hashToken(rawToken) });
    if (!tokenDoc || tokenDoc.revoked || tokenDoc.expiresAt < new Date()) {
      tokenDenied(res);
      return;
    }

    // Verify the URL incidentId matches the token's incident
    if (tokenDoc.incident.toString() !== req.params.incidentId) {
      tokenDenied(res);
      return;
    }

    // ── Fetch incident ──────────────────────────────────────────────────
    const incident = await Incident.findById(tokenDoc.incident);
    if (!incident) {
      res.status(404).json({ success: false, message: 'Incident not found.' });
      return;
    }

    // ── Fetch journey if linked ─────────────────────────────────────────
    const journey = tokenDoc.journey ? await Journey.findById(tokenDoc.journey) : null;

    // ── Fetch owner name only (no sensitive profile data) ───────────────
    const user = await User.findById(tokenDoc.owner).select('name');

    // ── Build safe response (no raw coordinates in open API) ────────────
    const locationData = typeof incident.locationSnapshot?.lat === 'number'
      ? {
          lat: incident.locationSnapshot.lat,
          lng: incident.locationSnapshot.lng,
          accuracy: incident.locationSnapshot.accuracy,
          capturedAt: incident.locationSnapshot.capturedAt,
        }
      : null;

    const latestJourneyLocation = journey?.latestLocation
      ? {
          lat: journey.latestLocation.lat,
          lng: journey.latestLocation.lng,
          time: journey.latestLocationTime,
        }
      : null;

    const live = incident.latestLocation?.capturedAt
      ? {
          lat: incident.latestLocation.lat,
          lng: incident.latestLocation.lng,
          accuracy: incident.latestLocation.accuracy,
          capturedAt: incident.latestLocation.capturedAt,
        }
      : null;
    const bestForLink = live ?? locationData;

    const tokenExpiresAt = tokenDoc.expiresAt;
    const isExpiredSoon = (tokenExpiresAt.getTime() - Date.now()) < 60 * 60 * 1000; // < 1 hour

    res.json({
      success: true,
      tracking: {
        userName: user?.name ?? 'Unknown',
        incidentId: incident._id.toString(),
        incidentStatus: incident.status,
        incidentCreatedAt: incident.createdAt,
        sosLocation: locationData,
        latestLocation: live,
        googleMapsUrl: bestForLink ? googleMapsUrl(bestForLink.lat, bestForLink.lng) : null,
        journey: journey
          ? {
              journeyId: journey._id.toString(),
              originLabel: journey.origin.label,
              destinationLabel: journey.destination.label,
              status: journey.status,
              startTime: journey.startTime,
              expectedArrival: journey.expectedArrival,
              actualCompletion: journey.actualCompletion,
              latestLocation: latestJourneyLocation,
            }
          : null,
        tokenExpiresAt,
        tokenExpiresSoon: isExpiredSoon,
        accessGrantedTo: tokenDoc.contactName, // which contact this token belongs to
      },
    });
  } catch (err) {
    next(err);
  }
};

// ─── GET /api/track/:incidentId/location — Live location poll ─────────────────

export const getLiveLocation = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const rawToken = req.query.token;

    if (!isValidRawToken(rawToken)) {
      tokenDenied(res);
      return;
    }

    const tokenDoc = await TrackingToken.findOne({ tokenHash: hashToken(rawToken) });
    if (!tokenDoc || tokenDoc.revoked || tokenDoc.expiresAt < new Date()) {
      tokenDenied(res);
      return;
    }

    if (tokenDoc.incident.toString() !== req.params.incidentId) {
      tokenDenied(res);
      return;
    }

    const journey = tokenDoc.journey ? await Journey.findById(tokenDoc.journey) : null;
    const incident = await Incident.findById(tokenDoc.incident).select('-locationHistory');

    // ── Newest fix wins: device push to the incident, journey GPS, or the SOS snapshot ──
    type Fix = { lat: number; lng: number; accuracy?: number; time: Date; source: string };
    const candidates: Fix[] = [];
    if (incident?.latestLocation?.capturedAt) {
      candidates.push({
        lat: incident.latestLocation.lat, lng: incident.latestLocation.lng,
        accuracy: incident.latestLocation.accuracy, time: incident.latestLocation.capturedAt,
        source: `live_${incident.latestLocation.source ?? 'device'}`,
      });
    }
    if (journey?.latestLocation && journey.latestLocationTime) {
      candidates.push({
        lat: journey.latestLocation.lat, lng: journey.latestLocation.lng,
        time: journey.latestLocationTime, source: 'live_journey',
      });
    }
    if (incident?.locationSnapshot?.capturedAt) {
      candidates.push({
        lat: incident.locationSnapshot.lat, lng: incident.locationSnapshot.lng,
        accuracy: incident.locationSnapshot.accuracy, time: incident.locationSnapshot.capturedAt,
        source: 'sos_snapshot',
      });
    }
    candidates.sort((x, y) => new Date(y.time).getTime() - new Date(x.time).getTime());
    const bestLocation = candidates[0] ?? null;

    const trackingActive = incident?.status === 'open' || incident?.status === 'acknowledged';

    res.json({
      success: true,
      location: bestLocation,
      googleMapsUrl: bestLocation ? googleMapsUrl(bestLocation.lat, bestLocation.lng) : null,
      lastUpdated: bestLocation?.time ?? null,
      journeyStatus: journey?.status ?? null,
      incidentStatus: incident?.status ?? null,
      trackingActive,
      serverTime: new Date(),
    });
  } catch (err) {
    next(err);
  }
};

// ─── POST /api/track/:incidentId/revoke — Owner revokes all tokens ────────────

export const revokeTrackingTokens = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = req.user?._id;
    if (!userId) throw new ApiError('Unauthorized.', 401);

    const incident = await Incident.findOne({ _id: req.params.incidentId, owner: userId });
    if (!incident) throw new ApiError('Incident not found.', 404);

    // Revoke all tokens for this incident owned by this user
    const result = await TrackingToken.updateMany(
      { incident: incident._id, owner: userId, revoked: false },
      { revoked: true }
    );

    console.info(
      `[Tracking] ${result.modifiedCount} token(s) revoked for incident ${incident._id} by owner ${userId}`
    );

    res.json({
      success: true,
      message: `Location sharing stopped. ${result.modifiedCount} tracking link(s) revoked.`,
      revokedCount: result.modifiedCount,
    });
  } catch (err) {
    next(err);
  }
};

// ─── GET /api/track/:incidentId/history — location trail (token required) ─────

export const getLocationHistory = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const rawToken = req.query.token;
    if (!isValidRawToken(rawToken)) { tokenDenied(res); return; }
    const tokenDoc = await TrackingToken.findOne({ tokenHash: hashToken(rawToken) });
    if (!tokenDoc || tokenDoc.revoked || tokenDoc.expiresAt < new Date()
      || tokenDoc.incident.toString() !== req.params.incidentId) {
      tokenDenied(res);
      return;
    }
    const incident = await Incident.findById(tokenDoc.incident).select('locationHistory status');
    const limit = Math.min(parseInt(req.query.limit as string) || 200, 500);
    const history = (incident?.locationHistory ?? []).slice(-limit).map((p) => ({
      lat: p.lat, lng: p.lng, accuracy: p.accuracy, capturedAt: p.capturedAt,
    }));
    res.json({ success: true, incidentStatus: incident?.status ?? null, count: history.length, history });
  } catch (err) {
    next(err);
  }
};

// ─── Token-only variants used by /api/v1/tracking/:token ─────────────────────
// Same security model: the token alone identifies the incident; invalid → generic 401.

const withTokenPath = (
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>
) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const raw = req.params.token;
  if (!isValidRawToken(raw)) { tokenDenied(res); return; }
  const doc = await TrackingToken.findOne({ tokenHash: hashToken(raw) }).select('incident');
  if (!doc) { tokenDenied(res); return; }
  req.query.token = raw;
  req.params.incidentId = doc.incident.toString();
  return handler(req, res, next);
};

export const getTrackingDataByToken = withTokenPath(getTrackingData);
export const getLiveLocationByToken = withTokenPath(getLiveLocation);
export const getLocationHistoryByToken = withTokenPath(getLocationHistory);
