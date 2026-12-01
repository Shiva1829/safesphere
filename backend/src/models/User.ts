import mongoose, { Document, Schema } from 'mongoose';

export interface IUser extends Document {
  name: string;
  email: string;
  password: string;
  phone?: string;
  profileSettings: {
    defaultCheckInInterval: number; // minutes
    defaultGracePeriod: number; // minutes
    shareLocationOnSOS: boolean;
  };
  notificationPreferences: {
    emailAlerts: boolean;
    smsAlerts: boolean;
    missedCheckInAlert: boolean;
    sosAlert: boolean;
  };
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      maxlength: [100, 'Name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [8, 'Password must be at least 8 characters'],
      select: false, // Never return password by default
    },
    phone: {
      type: String,
      trim: true,
      match: [/^[\+]?[\d\s\-\(\)]{7,20}$/, 'Please provide a valid phone number'],
    },
    profileSettings: {
      defaultCheckInInterval: { type: Number, default: 30, min: 5, max: 480 },
      defaultGracePeriod: { type: Number, default: 10, min: 1, max: 60 },
      shareLocationOnSOS: { type: Boolean, default: true },
    },
    notificationPreferences: {
      emailAlerts: { type: Boolean, default: true },
      smsAlerts: { type: Boolean, default: false },
      missedCheckInAlert: { type: Boolean, default: true },
      sosAlert: { type: Boolean, default: true },
    },
  },
  { timestamps: true }
);

export default mongoose.model<IUser>('User', userSchema);
