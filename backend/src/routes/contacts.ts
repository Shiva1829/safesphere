import { Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import crypto from 'crypto';
import { AuthRequest } from '../middleware/auth';
import TrustedContact from '../models/TrustedContact';
import { ApiError } from '../middleware/errorHandler';
import { sendVoiceCallConsentEmail } from '../services/notificationService';
import { isValidPhoneNumber, normalizePhoneNumber } from '../utils/phoneNumber';
import { buildVoiceConsentUrl } from '../utils/voiceConsentUrl';
import { runMockVoiceCallTest } from '../services/voiceCallService';

const baseContactSchema = z.object({
  name: z.string().min(1).max(100).trim(),
  email: z.string().email().optional().or(z.literal('')),
  phone: z.string().optional().refine((value) => !value?.trim() || isValidPhoneNumber(value), {
    message: 'Please provide a valid phone number',
  }),
  relationship: z.string().max(50).optional(),
  priority: z.number().int().min(1).optional(),
  isActive: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
});

const contactSchema = baseContactSchema.refine((data) => data.email || data.phone, {
  message: 'At least one contact method (email or phone) is required',
  path: ['email'],
}).refine((data) => data.email?.trim() || data.phone?.trim(), {
  message: 'At least one contact method (email or phone) is required',
  path: ['email'],
});

export const getContacts = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const contacts = await TrustedContact.find({ owner: req.user?._id }).sort({ priority: 1, createdAt: -1 });
    res.json({ success: true, contacts });
  } catch (err) {
    next(err);
  }
};

export const testVoiceCallContact = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const ownerId = req.user?._id.toString();
    if (!ownerId) throw new ApiError('Unauthorized.', 401);
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw new ApiError('A valid trusted contact ID is required.', 400);
    }

    const result = await runMockVoiceCallTest(ownerId, req.params.id);
    res.json({
      success: true,
      campaignId: result.campaignId,
      status: result.status,
      attempt: result.attempt,
      duplicate: result.duplicate,
      message: 'Mock call simulated only; no phone call was placed.',
    });
  } catch (err) {
    next(err);
  }
};

export const createContact = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.errors.map((e: z.ZodIssue) => e.message).join('. '), 400);
    }

    const lastContact = await TrustedContact.findOne({ owner: req.user?._id }).sort({ priority: -1 }).select('priority');
    const contact = await TrustedContact.create({
      ...parsed.data,
      phone: parsed.data.phone?.trim() || undefined,
      priority: parsed.data.priority ?? (lastContact?.priority ?? 0) + 1,
      owner: req.user?._id,
    });

    res.status(201).json({ success: true, contact });
  } catch (err) {
    next(err);
  }
};

export const updateContact = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const contact = await TrustedContact.findOne({
      _id: req.params.id,
      owner: req.user?._id, // Ownership check
    });

    if (!contact) throw new ApiError('Contact not found.', 404);

    const parsed = baseContactSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(parsed.error.errors.map((e: z.ZodIssue) => e.message).join('. '), 400);
    }

    const updates = {
      ...parsed.data,
      ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone.trim() || undefined } : {}),
      ...(parsed.data.email !== undefined ? { email: parsed.data.email.trim().toLowerCase() || undefined } : {}),
    };
    const phoneChanged = parsed.data.phone !== undefined
      && normalizePhoneNumber(updates.phone) !== normalizePhoneNumber(contact.phone);
    const emailChanged = updates.email !== undefined
      && updates.email?.toLowerCase() !== contact.email?.toLowerCase();

    Object.assign(contact, updates);
    if (phoneChanged || emailChanged) {
      if (contact.voiceCallConsent) contact.voiceCallConsentRevokedAt = new Date();
      contact.voiceCallConsent = false;
      contact.voiceCallConsentTokenHash = undefined;
      contact.voiceCallConsentTokenExpiresAt = undefined;
      contact.voiceCallConsentRequestedAt = undefined;
    }
    await contact.save();

    res.json({ success: true, contact });
  } catch (err) {
    next(err);
  }
};

export const requestVoiceCallConsent = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const contact = await TrustedContact.findOne({
      _id: req.params.id,
      owner: req.user?._id,
    });

    if (!contact) throw new ApiError('Contact not found.', 404);
    if (!contact.email) throw new ApiError('An email address is required to request consent.', 400);

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const frontendUrl = process.env.FRONTEND_URL
      || (process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : undefined);

    if (!frontendUrl) {
      throw new ApiError('FRONTEND_URL must be configured before requesting contact consent.', 503);
    }

    const confirmationUrl = buildVoiceConsentUrl(frontendUrl, rawToken);

    contact.voiceCallConsentTokenHash = tokenHash;
    contact.voiceCallConsentTokenExpiresAt = expiresAt;
    contact.voiceCallConsentRequestedAt = new Date();
    await contact.save();
    console.info('[Voice consent diagnostic]', {
      tokenClearedAfterIssuance: !contact.voiceCallConsentTokenHash
        || !contact.voiceCallConsentTokenExpiresAt,
    });

    try {
      await sendVoiceCallConsentEmail({
        to: contact.email,
        contactName: contact.name,
        confirmationUrl,
      });
    } catch (err) {
      contact.voiceCallConsentTokenHash = undefined;
      contact.voiceCallConsentTokenExpiresAt = undefined;
      contact.voiceCallConsentRequestedAt = undefined;
      await contact.save();
      throw new ApiError('Unable to deliver the consent email. Check email configuration and try again.', 503);
    }

    res.json({ success: true, message: 'Consent confirmation email sent.' });
  } catch (err) {
    next(err);
  }
};

const voiceConsentConfirmationSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/i),
  decision: z.enum(['confirm', 'decline']),
});

export const confirmVoiceCallConsent = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = voiceConsentConfirmationSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError('A valid consent link and decision are required.', 400);

    const tokenHash = crypto.createHash('sha256').update(parsed.data.token).digest('hex');
    let tokenHashMatched = false;
    let expiryValid = false;
    let diagnosticLookupSucceeded = false;
    try {
      const hashMatchedContact = await TrustedContact.findOne({
        voiceCallConsentTokenHash: tokenHash,
      }).select('+voiceCallConsentTokenHash +voiceCallConsentTokenExpiresAt');
      diagnosticLookupSucceeded = true;
      tokenHashMatched = Boolean(hashMatchedContact);
      expiryValid = Boolean(
        hashMatchedContact?.voiceCallConsentTokenExpiresAt
        && hashMatchedContact.voiceCallConsentTokenExpiresAt > new Date()
      );
    } catch {
      // Diagnostic reads must not change the consent confirmation outcome.
    }

    let contact = await TrustedContact.findOne({
      voiceCallConsentTokenHash: tokenHash,
      voiceCallConsentTokenExpiresAt: { $gt: new Date() },
    }).select('+voiceCallConsentTokenHash +voiceCallConsentTokenExpiresAt');
    console.info('[Voice consent diagnostic]', {
      tokenFormatValid: /^[a-f0-9]{64}$/i.test(parsed.data.token),
      tokenHashMatched,
      expiryValid,
      matchingContactFound: Boolean(contact),
      diagnosticLookupSucceeded,
    });

    if (!contact) throw new ApiError('This consent link is invalid or has expired.', 400);

    if (parsed.data.decision === 'confirm') {
      contact = await TrustedContact.findOneAndUpdate(
        {
          voiceCallConsentTokenHash: tokenHash,
          voiceCallConsentTokenExpiresAt: { $gt: new Date() },
        },
        {
          $set: { voiceCallConsent: true, voiceCallConsentAt: new Date() },
          $unset: {
            voiceCallConsentRevokedAt: 1,
            voiceCallConsentDeclinedAt: 1,
            voiceCallConsentRequestedAt: 1,
            voiceCallConsentTokenHash: 1,
            voiceCallConsentTokenExpiresAt: 1,
          },
        },
        { new: true, runValidators: true }
      );
    } else {
      const now = new Date();
      const tokenQuery = {
        voiceCallConsentTokenHash: tokenHash,
        voiceCallConsentTokenExpiresAt: { $gt: now },
      };
      const consumeToken = {
        $set: { voiceCallConsent: false, voiceCallConsentDeclinedAt: now },
        $unset: {
          voiceCallConsentRequestedAt: 1,
          voiceCallConsentTokenHash: 1,
          voiceCallConsentTokenExpiresAt: 1,
        },
      };

      contact = await TrustedContact.findOneAndUpdate(
        { ...tokenQuery, voiceCallConsent: true },
        {
          ...consumeToken,
          $set: { ...consumeToken.$set, voiceCallConsentRevokedAt: now },
        },
        { new: true, runValidators: true }
      );
      if (!contact) {
        contact = await TrustedContact.findOneAndUpdate(
          { ...tokenQuery, voiceCallConsent: { $ne: true } },
          consumeToken,
          { new: true, runValidators: true }
        );
      }
    }
    if (!contact) throw new ApiError('This consent link is invalid or has expired.', 400);

    res.json({
      success: true,
      voiceCallConsent: contact.voiceCallConsent,
      message: contact.voiceCallConsent
        ? 'Voice-call consent confirmed.'
        : 'Voice-call consent declined or withdrawn.',
    });
  } catch (err) {
    next(err);
  }
};

export const deleteContact = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const contact = await TrustedContact.findOneAndDelete({
      _id: req.params.id,
      owner: req.user?._id, // Ownership check
    });

    if (!contact) throw new ApiError('Contact not found.', 404);

    res.json({ success: true, message: 'Contact removed.' });
  } catch (err) {
    next(err);
  }
};
