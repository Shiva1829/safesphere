import { Response, NextFunction } from 'express';
import { AuthRequest } from '../middleware/auth';
import Incident from '../models/Incident';
import Journey from '../models/Journey';
import TrackingToken from '../models/TrackingToken';
import { ApiError } from '../middleware/errorHandler';
import {
  cancelSupersededSafetyIncidents,
  cancelVoiceCallCampaign,
} from '../services/voiceCallService';
import {
  dispatchEmergency,
  buildPhoneSmsDraft,
  getEmergencyStatus,
  recordIncidentLocation,
  startEmergencyVoice,
} from '../services/emergencyDispatchService';
import mongoose from 'mongoose';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const parseFix = (raw: unknown): { lat: number; lng: number; accuracy?: number; capturedAt?: Date } | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const lat = Number(r.lat);
  const lng = Number(r.lng);
  if (r.lat == null || r.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const accuracy = r.accuracy != null && Number.isFinite(Number(r.accuracy)) && Number(r.accuracy) >= 0
    ? Number(r.accuracy) : undefined;
  const capturedAt = typeof r.capturedAt === 'string' || typeof r.capturedAt === 'number'
    ? new Date(r.capturedAt) : undefined;
  return { lat, lng, accuracy, capturedAt };
};

const validId = (id: string): void => {
  if (!mongoose.isValidObjectId(id)) throw new ApiError('Invalid incident id.', 400);
};

const TRIGGERS = ['web', 'android', 'voice', 'api'] as const;

// ─── createIncident (POST /api/incidents, /api/v1/incidents/sos) ──────────────

/**
 * Creates the emergency and returns immediately. SMS, e-mail and the Exotel voice/conference
 * run in the background, in parallel, so nothing waits on a slow provider.
 */
export const createIncident = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.user?._id;
    if (!userId) throw new ApiError('Unauthorized.', 401);

    const { location, incidentType, notes, triggerSource } = req.body ?? {};
    const fix = parseFix(location);

    // ── Prevent duplicate open SOS incidents (idempotency) ────────────────
    const existingOpen = await Incident.findOne({ owner: userId, status: 'open', incidentType: 'sos' });
    if (existingOpen) {
      if (fix) void recordIncidentLocation(existingOpen._id.toString(), userId.toString(), fix).catch(() => undefined);
      void startEmergencyVoice(existingOpen._id.toString()).catch((error) => {
        console.error('[VoiceCall] Existing manual SOS campaign failed to resume:', error);
      });
      res.status(200).json({
        success: true,
        message: 'An SOS alert is already active.',
        incident: existingOpen,
        alreadyActive: true,
      });
      return;
    }

    const isSosIncident = !incidentType || incidentType === 'sos';
    if (isSosIncident) await cancelSupersededSafetyIncidents(userId.toString());

    const activeJourney = await Journey.findOne({ owner: userId, status: 'active' });

    const capturedAt = new Date();
    const snapshot = fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, capturedAt } : undefined;

    const incident = await Incident.create({
      owner: userId,
      journey: activeJourney?._id,
      incidentType: incidentType || 'sos',
      voiceCallCampaignRequested: incidentType == null || incidentType === 'sos',
      triggerSource: TRIGGERS.includes(triggerSource) ? triggerSource : 'web',
      locationSnapshot: snapshot,
      latestLocation: snapshot ? { ...snapshot, source: triggerSource === 'android' ? 'android' : 'web' } : undefined,
      locationHistory: snapshot ? [{ ...snapshot, source: triggerSource === 'android' ? 'android' : 'web' }] : [],
      notes: typeof notes === 'string' ? notes.slice(0, 500) : undefined,
      status: 'open',
      notificationStatus: { attempted: false, contactsNotified: 0, contactsFailed: 0 },
    });

    // Fire-and-forget: SMS + e-mail + voice/conference, all independent.
    void dispatchEmergency(incident._id.toString(), { claim: true }).catch((error) => {
      console.error('[Emergency] Dispatch failed:', error instanceof Error ? error.message : error);
    });

    res.status(201).json({
      success: true,
      incident,
      message: 'SOS activated. SMS, e-mail and emergency calls to your trusted contacts are being sent now.',
    });
  } catch (err) {
    next(err);
  }
};

// ─── Live location from the user's device ─────────────────────────────────────

/** POST /api/incidents/:id/location — web page or Android service pushes a GPS fix. */
export const updateIncidentLocation = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    validId(req.params.id);
    const fix = parseFix(req.body);
    if (!fix) throw new ApiError('Valid lat/lng are required.', 400);
    const source = req.body?.source === 'android' ? 'android' : 'web';
    const updated = await recordIncidentLocation(req.params.id, req.user!._id.toString(), { ...fix, source });
    if (!updated) throw new ApiError('No active emergency found for this id.', 404);
    res.json({ success: true, status: updated.status, capturedAt: updated.latestLocation?.capturedAt });
  } catch (err) {
    next(err);
  }
};

/** GET /api/incidents/:id/status — everything the SOS dashboard shows. */
export const getIncidentStatus = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    validId(req.params.id);
    const status = await getEmergencyStatus(req.params.id, req.user!._id.toString());
    if (!status) throw new ApiError('Incident not found.', 404);
    res.json({ success: true, ...status });
  } catch (err) {
    next(err);
  }
};

/** GET /api/incidents/:id/sms-draft — message + recipients for sending the SOS SMS from the user's own phone. */
export const getSmsDraft = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    validId(req.params.id);
    const draft = await buildPhoneSmsDraft(req.params.id, req.user!._id.toString());
    if (!draft) throw new ApiError('No open emergency found for this id.', 404);
    res.json({ success: true, ...draft });
  } catch (err) {
    next(err);
  }
};

/** POST /api/incidents/:id/notify — re-send SMS/e-mail and (re)start the call workflow. */
export const notifyIncident = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    validId(req.params.id);
    const incident = await Incident.findOne({ _id: req.params.id, owner: req.user!._id, status: 'open' });
    if (!incident) throw new ApiError('No open emergency found for this id.', 404);
    void dispatchEmergency(incident._id.toString()).catch((error) => {
      console.error('[Emergency] Re-notify failed:', error instanceof Error ? error.message : error);
    });
    res.status(202).json({ success: true, message: 'Notifications are being re-sent.' });
  } catch (err) {
    next(err);
  }
};

// ─── getIncidents ─────────────────────────────────────────────────────────────

export const getIncidents = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
    const skip = (page - 1) * limit;
    const status = req.query.status as string;
    const filter: Record<string, unknown> = { owner: req.user?._id };
    if (status && ['open', 'acknowledged', 'resolved', 'cancelled'].includes(status)) {
      filter.status = status;
    }

    const [incidents, total] = await Promise.all([
      Incident.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Incident.countDocuments(filter),
    ]);

    res.json({
      success: true,
      incidents,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── getIncident ──────────────────────────────────────────────────────────────

export const getIncident = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const incident = await Incident.findOne({
      _id: req.params.id,
      owner: req.user?._id, // Ownership check
    }).select('-locationHistory').populate('journey', 'destination origin status');

    if (!incident) throw new ApiError('Incident not found.', 404);

    res.json({ success: true, incident });
  } catch (err) {
    next(err);
  }
};

// ─── updateIncidentStatus ─────────────────────────────────────────────────────

export const updateIncidentStatus = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { status } = req.body;
    const validStatuses = ['acknowledged', 'resolved', 'cancelled'];
    if (!validStatuses.includes(status)) {
      throw new ApiError(`Invalid status. Must be one of: ${validStatuses.join(', ')}.`, 400);
    }

    const incident = await Incident.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!incident) throw new ApiError('Incident not found.', 404);
    if (incident.status === 'resolved' || incident.status === 'cancelled') {
      throw new ApiError('Incident is already closed.', 400);
    }

    incident.status = status;
    if (status === 'resolved' || status === 'cancelled') {
      incident.resolutionTime = new Date();
    }
    await incident.save();
    if (status === 'resolved' || status === 'cancelled') {
      // Emergency over → stop sharing location: tracking links stop working immediately.
      await TrackingToken.updateMany({ incident: incident._id, revoked: false }, { $set: { revoked: true } });
    }
    if (status === 'resolved' || status === 'cancelled' || status === 'acknowledged') {
      await cancelVoiceCallCampaign(
        incident._id.toString(),
        `Incident was ${status}.`
      );
    }

    res.json({ success: true, incident });
  } catch (err) {
    next(err);
  }
};

/** POST /api/v1/incidents/:id/resolve */
export const resolveIncident = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  req.body = { status: 'resolved' };
  return updateIncidentStatus(req, res, next);
};
