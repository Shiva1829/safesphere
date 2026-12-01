import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import Journey from '../models/Journey';
import CheckIn from '../models/CheckIn';
import TrustedContact from '../models/TrustedContact';
import JourneyLocationSample from '../models/JourneyLocationSample';
import { ApiError } from '../middleware/errorHandler';
import { persistFinalJourneyAssessment } from '../services/safetyAnalytics';
import {
  notifyTrustedContacts,
  buildMissedCheckInTemplate,
} from '../services/notificationService';

const createJourneySchema = z.object({
  origin: z.object({
    coordinates: z.object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    }),
    label: z.string().min(1).max(200),
  }),
  destination: z.object({
    coordinates: z.object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    }),
    label: z.string().min(1).max(200),
  }),
  selectedRoute: z.object({
    id: z.string().min(1).max(80),
    routeIndex: z.number().int().min(0).max(25),
    distanceMeters: z.number().finite().positive().max(10_000_000),
    durationSeconds: z.number().finite().positive().max(1_000_000),
    geometry: z.array(z.object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    })).min(2).max(1000),
  }).optional(),
  expectedArrival: z.string().datetime().optional(),
  checkInConfig: z
    .object({
      intervalMinutes: z.number().min(5).max(480).optional(),
      gracePeriodMinutes: z.number().min(1).max(60).optional(),
    })
    .optional(),
  notes: z.string().max(500).optional(),
});

export const getJourneys = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 50);
    const status = req.query.status as string;
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = { owner: req.user?._id };
    if (status && ['planned', 'active', 'completed', 'cancelled'].includes(status)) {
      filter.status = status;
    }

    const [journeys, total] = await Promise.all([
      Journey.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Journey.countDocuments(filter),
    ]);

    res.json({
      success: true,
      journeys,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

export const createJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const parsed = createJourneySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.errors.map((e) => e.message).join('. '), 400);
    }

    const journey = await Journey.create({
      ...parsed.data,
      owner: req.user?._id,
    });

    res.status(201).json({ success: true, journey });
  } catch (err) {
    next(err);
  }
};

export const getJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);

    const checkIns = await CheckIn.find({ journey: journey._id }).sort({ checkInTime: -1 }).limit(20);
    res.json({ success: true, journey, checkIns });
  } catch (err) {
    next(err);
  }
};

export const startJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status !== 'planned') throw new ApiError(`Cannot start a journey with status: ${journey.status}.`, 400);

    journey.status = 'active';
    journey.startTime = new Date();
    await journey.save();
    await persistFinalJourneyAssessment(journey);

    res.json({ success: true, journey });
  } catch (err) {
    next(err);
  }
};

export const checkIn = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status !== 'active') throw new ApiError('Can only check in on an active journey.', 400);

    const { notes, location } = req.body;

    const record = await CheckIn.create({
      owner: req.user?._id,
      journey: journey._id,
      checkInTime: new Date(),
      status: 'on_time',
      notes,
      location,
    });

    // Reset missed alert flag if previously set
    if (journey.missedCheckInAlertSent) {
      journey.missedCheckInAlertSent = false;
      await journey.save();
    }

    res.status(201).json({ success: true, checkIn: record });
  } catch (err) {
    next(err);
  }
};

export const completeJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status !== 'active') throw new ApiError('Journey is not active.', 400);

    journey.status = 'completed';
    journey.actualCompletion = new Date();
    await journey.save();
    await persistFinalJourneyAssessment(journey);

    res.json({ success: true, journey });
  } catch (err) {
    next(err);
  }
};

export const cancelJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status === 'completed') throw new ApiError('Cannot cancel a completed journey.', 400);

    journey.status = 'cancelled';
    await journey.save();
    await persistFinalJourneyAssessment(journey);

    res.json({ success: true, journey });
  } catch (err) {
    next(err);
  }
};

/**
 * PATCH /api/journeys/:id/location
 * Called periodically by the user's device to push the latest GPS position.
 * Validates coordinates before saving — never stores dummy or implausible values.
 */
export const updateJourneyLocation = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { lat, lng, accuracy, capturedAt } = req.body;

    // Validate coordinate ranges
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      throw new ApiError('lat and lng must be numbers.', 400);
    }
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new ApiError('Coordinates out of valid range.', 400);
    }
    // Reject exactly-zero (common dummy value) unless legitimately on the equator/prime meridian
    if (lat === 0 && lng === 0) {
      throw new ApiError('Coordinates appear to be placeholder values (0, 0). Refusing to store.', 400);
    }
    if (accuracy !== undefined && (
      typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100_000
    )) {
      throw new ApiError('accuracy must be a non-negative number.', 400);
    }

    const locationTime = capturedAt === undefined ? new Date() : new Date(capturedAt);
    if (!Number.isFinite(locationTime.getTime())) {
      throw new ApiError('capturedAt must be a valid timestamp.', 400);
    }
    const ageMs = Date.now() - locationTime.getTime();
    if (ageMs > 5 * 60_000 || ageMs < -30_000) {
      throw new ApiError('Location timestamp is stale or in the future.', 400);
    }

    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status !== 'active') throw new ApiError('Journey is not active.', 400);

    if (accuracy !== undefined) {
      try {
        await JourneyLocationSample.updateOne(
          { journey: journey._id, capturedAt: locationTime },
          {
            $setOnInsert: {
              owner: journey.owner,
              journey: journey._id,
              lat,
              lng,
              accuracy,
              capturedAt: locationTime,
              receivedAt: new Date(),
              expiresAt: new Date(locationTime.getTime() + 30 * 24 * 60 * 60 * 1000),
            },
          },
          { upsert: true }
        );
      } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 11000)) {
          throw error;
        }
      }
    }

    if (!journey.latestLocationTime || locationTime > journey.latestLocationTime) {
      journey.latestLocation = { lat, lng };
      journey.set('latestLocationAccuracy', accuracy);
      journey.latestLocationTime = locationTime;
      await journey.save();
    }

    res.json({
      success: true,
      location: {
        lat: journey.latestLocation?.lat ?? lat,
        lng: journey.latestLocation?.lng ?? lng,
        accuracy: journey.latestLocationAccuracy,
        time: journey.latestLocationTime,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const updateJourney = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const journey = await Journey.findOne({ _id: req.params.id, owner: req.user?._id });
    if (!journey) throw new ApiError('Journey not found.', 404);
    if (journey.status === 'completed' || journey.status === 'cancelled') {
      throw new ApiError('Cannot update a completed or cancelled journey.', 400);
    }

    const allowedUpdates = ['expectedArrival', 'checkInConfig', 'notes'] as const;
    for (const key of allowedUpdates) {
      if (req.body[key] !== undefined) {
        journey.set(key, req.body[key]);
      }
    }

    await journey.save();
    res.json({ success: true, journey });
  } catch (err) {
    next(err);
  }
};

/**
 * Server-side missed check-in detection (called periodically by the scheduler).
 * This is intentionally not in req/res — it's a service function.
 */
export const checkMissedCheckIns = async (): Promise<void> => {
  try {
    const now = new Date();
    const activeJourneys = await Journey.find({
      status: 'active',
      missedCheckInAlertSent: false,
    });

    for (const journey of activeJourneys) {
      // Check if deadline-based alert applies
      if (journey.expectedArrival && now > journey.expectedArrival) {
        const gracePeriodMs = (journey.checkInConfig.gracePeriodMinutes || 10) * 60 * 1000;
        const deadlinePlusGrace = new Date(journey.expectedArrival.getTime() + gracePeriodMs);

        if (now > deadlinePlusGrace) {
          await sendMissedCheckInAlert(journey);
        }
        continue;
      }

      // Check interval-based: find last check-in if any
      const lastCheckIn = await CheckIn.findOne({ journey: journey._id }).sort({ checkInTime: -1 });
      const referenceTime = lastCheckIn?.checkInTime || journey.startTime || journey.createdAt;
      const intervalMs = (journey.checkInConfig.intervalMinutes || 30) * 60 * 1000;
      const gracePeriodMs = (journey.checkInConfig.gracePeriodMinutes || 10) * 60 * 1000;
      const deadline = new Date(referenceTime.getTime() + intervalMs + gracePeriodMs);

      if (now > deadline) {
        await sendMissedCheckInAlert(journey);
      }
    }
  } catch (err) {
    console.error('[Scheduler] Missed check-in detection error:', err);
  }
};

const sendMissedCheckInAlert = async (journey: InstanceType<typeof Journey>): Promise<void> => {
  // Idempotency: mark before sending to prevent duplicate alerts
  journey.missedCheckInAlertSent = true;
  await journey.save();

  const contacts = await TrustedContact.find({ owner: journey.owner });
  if (contacts.length === 0) return;

  const user = await (await import('../models/User')).default.findById(journey.owner);
  if (!user) return;

  const { html, text } = buildMissedCheckInTemplate(
    user.name,
    journey.destination.label,
    journey.expectedArrival?.toLocaleString() || 'Not specified',
    journey._id.toString()
  );

  await notifyTrustedContacts({
    ownerId: journey.owner.toString(),
    contacts: contacts.map((c) => ({ name: c.name, email: c.email, phone: c.phone })),
    subject: `[SafeSphere] Missed Check-In — ${user.name}`,
    htmlBody: html,
    textBody: text,
    notificationType: 'missed_checkin',
    relatedJourneyId: journey._id.toString(),
  });

  console.info(`[Alert] Missed check-in alert sent for journey ${journey._id}`);
};
