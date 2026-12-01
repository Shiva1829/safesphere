import mongoose, { Document, Schema } from 'mongoose';
import { isValidPhoneNumber } from '../utils/phoneNumber';

export interface ITrustedContact extends Document {
  owner: mongoose.Types.ObjectId;
  name: string;
  email?: string;
  phone?: string;
  relationship?: string;
  priority: number;
  isActive: boolean;
  /** Receive the emergency SMS (location + Google Maps + tracking link). Default on. */
  smsEnabled: boolean;
  voiceCallConsent: boolean;
  voiceCallConsentAt?: Date;
  voiceCallConsentRevokedAt?: Date;
  voiceCallConsentDeclinedAt?: Date;
  voiceCallConsentRequestedAt?: Date;
  voiceCallConsentTokenHash?: string;
  voiceCallConsentTokenExpiresAt?: Date;
  verificationStatus: 'unverified' | 'pending' | 'verified';
  createdAt: Date;
  updatedAt: Date;
}

const trustedContactSchema = new Schema<ITrustedContact>(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Contact name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    phone: {
      type: String,
      trim: true,
      validate: {
        validator: (value: string) => isValidPhoneNumber(value),
        message: 'Please provide a valid phone number',
      },
    },
    relationship: {
      type: String,
      trim: true,
      maxlength: [50, 'Relationship cannot exceed 50 characters'],
    },
    priority: {
      type: Number,
      required: true,
      default: 1,
      min: [1, 'Priority must be a positive integer'],
      validate: {
        validator: Number.isInteger,
        message: 'Priority must be a positive integer',
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    smsEnabled: {
      type: Boolean,
      default: true,
    },
    voiceCallConsent: {
      type: Boolean,
      default: false,
    },
    voiceCallConsentAt: {
      type: Date,
    },
    voiceCallConsentRevokedAt: {
      type: Date,
    },
    voiceCallConsentDeclinedAt: {
      type: Date,
    },
    voiceCallConsentRequestedAt: {
      type: Date,
    },
    voiceCallConsentTokenHash: {
      type: String,
      select: false,
      unique: true,
      sparse: true,
    },
    voiceCallConsentTokenExpiresAt: {
      type: Date,
      select: false,
    },
    verificationStatus: {
      type: String,
      enum: ['unverified', 'pending', 'verified'],
      default: 'unverified',
    },
  },
  { timestamps: true }
);

// Validate at least one contact method
trustedContactSchema.pre('save', function (next) {
  if (!this.email && !this.phone) {
    return next(new Error('At least one contact method (email or phone) is required'));
  }
  next();
});

export default mongoose.model<ITrustedContact>('TrustedContact', trustedContactSchema);
