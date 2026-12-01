import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';

const registerSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Please enter a valid email address'),
  phone: z.string().optional(),
  password: z
    .string()
    .min(8, 'At least 8 characters')
    .regex(/[A-Z]/, 'Must contain an uppercase letter')
    .regex(/[0-9]/, 'Must contain a number'),
  confirmPassword: z.string(),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
});

type RegisterForm = z.infer<typeof registerSchema>;

const getPasswordStrength = (password: string): { label: string; color: string; width: string } => {
  if (!password) return { label: '', color: '', width: '0%' };
  let score = 0;
  if (password.length >= 8) score++;
  if (/[A-Z]/.test(password)) score++;
  if (/[0-9]/.test(password)) score++;
  if (/[^A-Za-z0-9]/.test(password)) score++;
  if (password.length >= 12) score++;
  if (score <= 1) return { label: 'Weak', color: 'var(--ss-accent-danger)', width: '25%' };
  if (score <= 2) return { label: 'Fair', color: 'var(--ss-accent-warning)', width: '50%' };
  if (score <= 3) return { label: 'Good', color: 'var(--ss-accent-teal)', width: '75%' };
  return { label: 'Strong', color: 'var(--ss-accent-success)', width: '100%' };
};

export default function RegisterPage() {
  const { register: authRegister } = useAuth();
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState('');

  const { register, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<RegisterForm>({
    resolver: zodResolver(registerSchema),
    mode: 'onBlur',
  });

  const passwordValue = watch('password', '');
  const strength = getPasswordStrength(passwordValue);

  const onSubmit = async (data: RegisterForm) => {
    setServerError('');
    try {
      await authRegister(data.name, data.email, data.password, data.phone || undefined);
      toast.success('Account created! Welcome to SafeSphere.');
      navigate('/dashboard');
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Registration failed. Please try again.';
      setServerError(msg);
    }
  };

  return (
    <div className="ss-auth-page">
      <div className="ss-auth-card ss-fade-in-up" style={{ maxWidth: 480 }}>
        {/* Logo */}
        <div className="text-center mb-4">
          <div className="ss-logo-lg mx-auto mb-3">
            <i className="bi bi-shield-plus"></i>
          </div>
          <h1 className="h4 fw-bold mb-1">Create your account</h1>
          <p style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}>Join SafeSphere — free, private, and secure</p>
        </div>

        {serverError && (
          <div className="ss-alert-danger p-3 mb-4 d-flex align-items-center gap-2">
            <i className="bi bi-exclamation-circle flex-shrink-0"></i>
            <span>{serverError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <div className="row g-3">
            {/* Full Name */}
            <div className="col-12">
              <label htmlFor="reg-name" className="form-label">Full name</label>
              <input id="reg-name" type="text" className={`form-control${errors.name ? ' is-invalid' : ''}`} placeholder="Anjali Singh" {...register('name')} />
              {errors.name && <div className="invalid-feedback">{errors.name.message}</div>}
            </div>

            {/* Email */}
            <div className="col-12">
              <label htmlFor="reg-email" className="form-label">Email address</label>
              <input id="reg-email" type="email" className={`form-control${errors.email ? ' is-invalid' : ''}`} placeholder="you@example.com" autoComplete="email" {...register('email')} />
              {errors.email && <div className="invalid-feedback">{errors.email.message}</div>}
            </div>

            {/* Phone (optional) */}
            <div className="col-12">
              <label htmlFor="reg-phone" className="form-label">Phone <span style={{ color: 'var(--ss-text-muted)', fontWeight: 400 }}>(optional)</span></label>
              <input id="reg-phone" type="tel" className="form-control" placeholder="+91 98765 43210" {...register('phone')} />
            </div>

            {/* Password */}
            <div className="col-12">
              <label htmlFor="reg-password" className="form-label">Password</label>
              <div className="position-relative">
                <input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  className={`form-control${errors.password ? ' is-invalid' : ''}`}
                  placeholder="Min. 8 characters"
                  autoComplete="new-password"
                  style={{ paddingRight: '2.8rem' }}
                  {...register('password')}
                />
                <button type="button" className="btn btn-sm position-absolute end-0 top-50 translate-middle-y me-1"
                  style={{ background: 'transparent', border: 'none', color: 'var(--ss-text-muted)', padding: '0.25rem 0.5rem' }}
                  onClick={() => setShowPassword(!showPassword)} aria-label={showPassword ? 'Hide password' : 'Show password'}>
                  <i className={`bi ${showPassword ? 'bi-eye-slash' : 'bi-eye'}`}></i>
                </button>
              </div>
              {errors.password && <div className="invalid-feedback d-block">{errors.password.message}</div>}
              {/* Strength indicator */}
              {passwordValue && (
                <div className="mt-2">
                  <div style={{ height: 4, background: 'var(--ss-border)', borderRadius: 2, overflow: 'hidden' }}>
                    <div style={{ height: '100%', width: strength.width, background: strength.color, borderRadius: 2, transition: 'all 0.3s ease' }} />
                  </div>
                  <div style={{ fontSize: '0.75rem', color: strength.color, marginTop: '0.25rem' }}>{strength.label}</div>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div className="col-12">
              <label htmlFor="reg-confirm" className="form-label">Confirm password</label>
              <input id="reg-confirm" type={showPassword ? 'text' : 'password'} className={`form-control${errors.confirmPassword ? ' is-invalid' : ''}`} placeholder="Repeat password" autoComplete="new-password" {...register('confirmPassword')} />
              {errors.confirmPassword && <div className="invalid-feedback">{errors.confirmPassword.message}</div>}
            </div>
          </div>

          <button id="register-submit" type="submit" className="btn btn-primary w-100 py-2 fw-semibold mt-4" disabled={isSubmitting}>
            {isSubmitting
              ? <><span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>Creating account...</>
              : <><i className="bi bi-shield-plus me-2"></i>Create Account</>}
          </button>

          <p className="text-center mt-3 mb-0" style={{ color: 'var(--ss-text-muted)', fontSize: '0.8rem' }}>
            By creating an account you agree to use this platform responsibly and lawfully.
          </p>
        </form>

        <hr style={{ borderColor: 'var(--ss-border)', margin: '1.5rem 0' }} />
        <p className="text-center mb-0" style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}>
          Already have an account?{' '}
          <Link to="/login" style={{ color: 'var(--ss-accent-blue)', fontWeight: 600 }}>Sign in</Link>
        </p>
      </div>
    </div>
  );
}
