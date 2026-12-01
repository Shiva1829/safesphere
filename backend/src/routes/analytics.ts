import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import { ApiError } from '../middleware/errorHandler';
import {
  getAnalyticsOverview,
  getDetectionHistory,
  getIncidentAnalytics,
  getJourneyAnalytics,
  getScoreTrend,
} from '../services/safetyAnalytics';

const ownerId = (req: AuthRequest): mongoose.Types.ObjectId => {
  if (!req.user?._id) throw new ApiError('Unauthorized.', 401);
  return req.user._id;
};

export const getAnalyticsOverviewRoute = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    res.json({ success: true, analytics: await getAnalyticsOverview(ownerId(req)) });
  } catch (error) {
    next(error);
  }
};

export const getJourneyAnalyticsRoute = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const analytics = await getJourneyAnalytics(ownerId(req), req.params.id);
    if (!analytics) throw new ApiError('Journey not found.', 404);
    res.json({ success: true, ...analytics });
  } catch (error) {
    next(error);
  }
};

export const getScoreTrendRoute = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = z.coerce.number().int().min(1).max(90).safeParse(req.query.days ?? 30);
    if (!parsed.success) throw new ApiError('days must be between 1 and 90.', 400);
    const journeyId = z.string().regex(/^[a-f\d]{24}$/i).optional().safeParse(req.query.journeyId);
    if (!journeyId.success) throw new ApiError('journeyId must be a valid journey id.', 400);
    const trend = await getScoreTrend(ownerId(req), parsed.data, journeyId.data);
    if (!trend) throw new ApiError('Journey not found.', 404);
    res.json({ success: true, trend });
  } catch (error) {
    next(error);
  }
};

export const getDetectionHistoryRoute = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const limitResult = z.coerce.number().int().min(1).max(100).safeParse(req.query.limit ?? 50);
    if (!limitResult.success) throw new ApiError('limit must be between 1 and 100.', 400);
    const events = await getDetectionHistory(
      ownerId(req),
      typeof req.query.journeyId === 'string' ? req.query.journeyId : undefined,
      limitResult.data
    );
    if (!events) throw new ApiError('Journey not found.', 404);
    res.json({ success: true, events });
  } catch (error) {
    next(error);
  }
};

export const getIncidentAnalyticsRoute = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const analytics = await getIncidentAnalytics(ownerId(req));
    res.json({
      success: true,
      incidents: analytics.incidents.map((incident) => ({
        id: incident._id.toString(),
        journeyId: incident.journey?.toString(),
        incidentType: incident.incidentType,
        status: incident.status,
        createdAt: incident.createdAt,
        resolutionTime: incident.resolutionTime,
        notificationStatus: incident.notificationStatus,
      })),
      notifications: analytics.notifications,
    });
  } catch (error) {
    next(error);
  }
};
