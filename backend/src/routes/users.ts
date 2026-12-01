import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../middleware/auth';
import User from '../models/User';
import Journey from '../models/Journey';
import Incident from '../models/Incident';
import JourneyLocationSample from '../models/JourneyLocationSample';
import SafetyAssessment from '../models/SafetyAssessment';
import SafetyDetectionEvent from '../models/SafetyDetectionEvent';
import { ApiError } from '../middleware/errorHandler';
import bcrypt from 'bcryptjs';

const updateProfileSchema = z.object({
  name: z.string().min(2).max(100).trim().optional(),
  phone: z.string().optional(),
  profileSettings: z
    .object({
      defaultCheckInInterval: z.number().min(5).max(480).optional(),
      defaultGracePeriod: z.number().min(1).max(60).optional(),
      shareLocationOnSOS: z.boolean().optional(),
    })
    .optional(),
  notificationPreferences: z
    .object({
      emailAlerts: z.boolean().optional(),
      missedCheckInAlert: z.boolean().optional(),
      sosAlert: z.boolean().optional(),
    })
    .optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Must contain uppercase')
    .regex(/[0-9]/, 'Must contain a number'),
});

export const getProfile = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = await User.findById(req.user?._id);
    if (!user) throw new ApiError('User not found.', 404);

    res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        profileSettings: user.profileSettings,
        notificationPreferences: user.notificationPreferences,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
};

export const updateProfile = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.errors.map((e) => e.message).join('. '), 400);
    }

    const updates = parsed.data;
    const user = await User.findByIdAndUpdate(
      req.user?._id,
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!user) throw new ApiError('User not found.', 404);

    res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: { id: user._id, name: user.name, email: user.email, phone: user.phone, profileSettings: user.profileSettings },
    });
  } catch (err) {
    next(err);
  }
};

export const changePassword = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.errors.map((e) => e.message).join('. '), 400);
    }

    const { currentPassword, newPassword } = parsed.data;
    const user = await User.findById(req.user?._id).select('+password');
    if (!user) throw new ApiError('User not found.', 404);

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) throw new ApiError('Current password is incorrect.', 401);

    user.password = await bcrypt.hash(newPassword, 12);
    await user.save();

    res.json({ success: true, message: 'Password changed successfully.' });
  } catch (err) {
    next(err);
  }
};

export const deleteAccount = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.user?._id;
    if (!userId) throw new ApiError('Unauthorized.', 401);

    // Delete all user data
    await Promise.all([
      Journey.deleteMany({ owner: userId }),
      JourneyLocationSample.deleteMany({ owner: userId }),
      SafetyAssessment.deleteMany({ owner: userId }),
      SafetyDetectionEvent.deleteMany({ owner: userId }),
      Incident.deleteMany({ owner: userId }),
      User.findByIdAndDelete(userId),
    ]);

    res.cookie('token', '', { httpOnly: true, expires: new Date(0) });
    res.json({ success: true, message: 'Account and all associated data deleted.' });
  } catch (err) {
    next(err);
  }
};
