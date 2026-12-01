import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '../context/AuthContext';
import api from '../api/client';
import toast from 'react-hot-toast';

const profileSchema = z.object({
  name: z.string().min(2).max(100).trim(),
  phone: z.string().optional(),
  profileSettings: z.object({
    defaultCheckInInterval: z.number().min(5).max(480),
    defaultGracePeriod: z.number().min(1).max(60),
    shareLocationOnSOS: z.boolean(),
  }),
  notificationPreferences: z.object({
    emailAlerts: z.boolean(),
    missedCheckInAlert: z.boolean(),
    sosAlert: z.boolean(),
  }),
});

const passwordSchema = z.object({
  currentPassword: z.string().min(1, 'Required'),
  newPassword: z.string().min(8, 'At least 8 characters').regex(/[A-Z]/).regex(/[0-9]/),
  confirmNewPassword: z.string(),
}).refine((d) => d.newPassword === d.confirmNewPassword, { message: 'Passwords do not match', path: ['confirmNewPassword'] });

type ProfileForm = z.infer<typeof profileSchema>;
type PasswordForm = z.infer<typeof passwordSchema>;

export default function SettingsPage() {
  const { user, logout, refreshUser } = useAuth();
  const navigate = useNavigate();
  const [section, setSection] = useState<'profile' | 'password' | 'delete'>('profile');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  const { register: regProfile, handleSubmit: submitProfile, formState: { isSubmitting: profileSubmitting, errors: profileErrors } } = useForm<ProfileForm>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      name: user?.name || '',
      phone: user?.phone || '',
      profileSettings: {
        defaultCheckInInterval: user?.profileSettings?.defaultCheckInInterval || 30,
        defaultGracePeriod: user?.profileSettings?.defaultGracePeriod || 10,
        shareLocationOnSOS: user?.profileSettings?.shareLocationOnSOS ?? true,
      },
      notificationPreferences: {
        emailAlerts: user?.notificationPreferences?.emailAlerts ?? true,
        missedCheckInAlert: user?.notificationPreferences?.missedCheckInAlert ?? true,
        sosAlert: user?.notificationPreferences?.sosAlert ?? true,
      },
    },
  });

  const { register: regPassword, handleSubmit: submitPassword, formState: { isSubmitting: passwordSubmitting, errors: passwordErrors }, reset: resetPassword } = useForm<PasswordForm>({
    resolver: zodResolver(passwordSchema),
  });

  const onSaveProfile = async (data: ProfileForm) => {
    try {
      await api.patch('/api/users/me', data);
      await refreshUser();
      toast.success('Profile saved.');
    } catch {
      toast.error('Failed to save profile.');
    }
  };

  const onChangePassword = async (data: PasswordForm) => {
    try {
      await api.post('/api/users/me/change-password', { currentPassword: data.currentPassword, newPassword: data.newPassword });
      toast.success('Password changed successfully.');
      resetPassword();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Failed to change password.';
      toast.error(msg);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirm !== 'DELETE') { toast.error('Please type DELETE to confirm.'); return; }
    setDeleting(true);
    try {
      await api.delete('/api/users/me');
      await logout();
      toast.success('Account deleted. We hope to serve you again.');
      navigate('/');
    } catch {
      toast.error('Failed to delete account. Please try again.');
      setDeleting(false);
    }
  };

  interface SettingsSection {
    key: 'profile' | 'password' | 'delete';
    label: string;
    icon: string;
    danger?: boolean;
  }

  const sections: SettingsSection[] = [
    { key: 'profile', label: 'Profile & Preferences', icon: 'bi-person' },
    { key: 'password', label: 'Change Password', icon: 'bi-lock' },
    { key: 'delete', label: 'Delete Account', icon: 'bi-trash', danger: true },
  ];

  return (
    <div className="ss-fade-in">
      <div className="d-flex align-items-center gap-2 mb-4">
        <div className="ss-logo"><i className="bi bi-gear"></i></div>
        <div>
          <h1 className="h4 fw-bold mb-0">Settings</h1>
          <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>Manage your profile and preferences</p>
        </div>
      </div>

      <div className="row g-4">
        {/* Section nav */}
        <div className="col-lg-3">
          <div className="ss-card p-2">
            {sections.map((s) => (
              <button
                key={s.key}
                className="btn w-100 text-start d-flex align-items-center gap-2 mb-1"
                style={{
                  background: section === s.key ? 'rgba(41,121,255,0.1)' : 'transparent',
                  color: section === s.key ? 'var(--ss-accent-blue)' : s.danger ? 'var(--ss-accent-danger)' : 'var(--ss-text-secondary)',
                  border: 'none', borderRadius: '8px', padding: '0.625rem 0.875rem', fontWeight: 500,
                }}
                onClick={() => setSection(s.key)}
                id={`settings-nav-${s.key}`}
              >
                <i className={`bi ${s.icon}`}></i>
                {s.label}
              </button>
            ))}
          </div>
        </div>

        {/* Section content */}
        <div className="col-lg-9">

          {/* Profile & Preferences */}
          {section === 'profile' && (
            <div className="ss-card p-4">
              <h2 className="h5 fw-bold mb-4">Profile & Preferences</h2>
              <form onSubmit={submitProfile(onSaveProfile)}>
                <div className="row g-3 mb-4">
                  <div className="col-sm-6">
                    <label htmlFor="s-name" className="form-label">Full name</label>
                    <input id="s-name" className={`form-control${profileErrors.name ? ' is-invalid' : ''}`} {...regProfile('name')} />
                    {profileErrors.name && <div className="invalid-feedback">{profileErrors.name.message}</div>}
                  </div>
                  <div className="col-sm-6">
                    <label htmlFor="s-phone" className="form-label">Phone <span style={{ color: 'var(--ss-text-muted)', fontWeight: 400 }}>(optional)</span></label>
                    <input id="s-phone" type="tel" className="form-control" {...regProfile('phone')} />
                  </div>
                </div>

                <h3 className="h6 fw-bold mb-3" style={{ color: 'var(--ss-text-secondary)' }}>Check-in Defaults</h3>
                <div className="row g-3 mb-4">
                  <div className="col-sm-6">
                    <label htmlFor="s-interval" className="form-label">Check-in interval (minutes)</label>
                    <input id="s-interval" type="number" min={5} max={480} className="form-control" {...regProfile('profileSettings.defaultCheckInInterval', { valueAsNumber: true })} />
                  </div>
                  <div className="col-sm-6">
                    <label htmlFor="s-grace" className="form-label">Grace period (minutes)</label>
                    <input id="s-grace" type="number" min={1} max={60} className="form-control" {...regProfile('profileSettings.defaultGracePeriod', { valueAsNumber: true })} />
                  </div>
                </div>

                <h3 className="h6 fw-bold mb-3" style={{ color: 'var(--ss-text-secondary)' }}>Notification Preferences</h3>
                <div className="d-flex flex-column gap-2 mb-4">
                  {[
                    { field: 'notificationPreferences.emailAlerts' as const, label: 'Email alerts for emergencies' },
                    { field: 'notificationPreferences.missedCheckInAlert' as const, label: 'Alert contacts on missed check-in' },
                    { field: 'notificationPreferences.sosAlert' as const, label: 'Alert contacts on SOS' },
                    { field: 'profileSettings.shareLocationOnSOS' as const, label: 'Include location in SOS alerts' },
                  ].map(({ field, label }) => (
                    <div key={field} className="form-check form-switch">
                      <input className="form-check-input" type="checkbox" role="switch" id={`s-${field}`} {...regProfile(field)} />
                      <label className="form-check-label" htmlFor={`s-${field}`} style={{ color: 'var(--ss-text-secondary)' }}>{label}</label>
                    </div>
                  ))}
                </div>

                <button id="save-profile-btn" type="submit" className="btn btn-primary px-4" disabled={profileSubmitting}>
                  {profileSubmitting ? <><span className="spinner-border spinner-border-sm me-2"></span>Saving...</> : <><i className="bi bi-check2 me-2"></i>Save Changes</>}
                </button>
              </form>
            </div>
          )}

          {/* Change Password */}
          {section === 'password' && (
            <div className="ss-card p-4">
              <h2 className="h5 fw-bold mb-4">Change Password</h2>
              <form onSubmit={submitPassword(onChangePassword)} style={{ maxWidth: 420 }}>
                <div className="mb-3">
                  <label htmlFor="cp-current" className="form-label">Current password</label>
                  <input id="cp-current" type="password" className={`form-control${passwordErrors.currentPassword ? ' is-invalid' : ''}`} autoComplete="current-password" {...regPassword('currentPassword')} />
                  {passwordErrors.currentPassword && <div className="invalid-feedback">{passwordErrors.currentPassword.message}</div>}
                </div>
                <div className="mb-3">
                  <label htmlFor="cp-new" className="form-label">New password</label>
                  <input id="cp-new" type="password" className={`form-control${passwordErrors.newPassword ? ' is-invalid' : ''}`} autoComplete="new-password" {...regPassword('newPassword')} />
                  {passwordErrors.newPassword && <div className="invalid-feedback">{passwordErrors.newPassword.message}</div>}
                </div>
                <div className="mb-4">
                  <label htmlFor="cp-confirm" className="form-label">Confirm new password</label>
                  <input id="cp-confirm" type="password" className={`form-control${passwordErrors.confirmNewPassword ? ' is-invalid' : ''}`} autoComplete="new-password" {...regPassword('confirmNewPassword')} />
                  {passwordErrors.confirmNewPassword && <div className="invalid-feedback">{passwordErrors.confirmNewPassword.message}</div>}
                </div>
                <button id="change-password-btn" type="submit" className="btn btn-primary px-4" disabled={passwordSubmitting}>
                  {passwordSubmitting ? <><span className="spinner-border spinner-border-sm me-2"></span>Changing...</> : <><i className="bi bi-lock me-2"></i>Change Password</>}
                </button>
              </form>
            </div>
          )}

          {/* Delete Account */}
          {section === 'delete' && (
            <div className="ss-card p-4" style={{ borderColor: 'rgba(255,23,68,0.3)' }}>
              <h2 className="h5 fw-bold mb-2" style={{ color: 'var(--ss-accent-danger)' }}>Delete Account</h2>
              <div className="ss-alert-danger p-3 mb-4">
                <i className="bi bi-exclamation-triangle-fill me-2"></i>
                <strong>This action is permanent.</strong> All your journeys, check-ins, incidents, and contacts will be deleted and cannot be recovered.
              </div>
              <p style={{ color: 'var(--ss-text-secondary)', fontSize: '0.9rem', marginBottom: '1.5rem' }}>
                Type <strong style={{ color: 'var(--ss-text-primary)' }}>DELETE</strong> in the box below to confirm account deletion.
              </p>
              <input
                id="delete-confirm-input"
                type="text"
                className="form-control mb-3"
                placeholder="Type DELETE to confirm"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                style={{ maxWidth: 300 }}
              />
              <button
                id="delete-account-btn"
                className="btn btn-danger"
                onClick={handleDeleteAccount}
                disabled={deleting || deleteConfirm !== 'DELETE'}
              >
                {deleting ? <><span className="spinner-border spinner-border-sm me-2"></span>Deleting...</> : <><i className="bi bi-trash me-2"></i>Permanently Delete My Account</>}
              </button>
            </div>
          )}

        </div>
      </div>
    </div>
  );
}
