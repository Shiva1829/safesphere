import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';

const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

type LoginForm = z.infer<typeof loginSchema>;

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [serverError, setServerError] = useState('');

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
  });

  const onSubmit = async (data: LoginForm) => {
    setServerError('');
    try {
      await login(data.email, data.password);
      toast.success('Welcome back!');
      navigate('/dashboard');
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Login failed. Please check your credentials.';
      setServerError(msg);
    }
  };

  return (
    <div className="ss-auth-page">
      <div className="ss-auth-card ss-fade-in-up">
        {/* Logo */}
        <div className="text-center mb-4">
          <div className="ss-logo-lg mx-auto mb-3">
            <i className="bi bi-shield-shaded"></i>
          </div>
          <h1 className="h4 fw-bold mb-1">Welcome back</h1>
          <p style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}>Sign in to your SafeSphere account</p>
        </div>

        {/* Server Error */}
        {serverError && (
          <div className="ss-alert-danger p-3 mb-4 d-flex align-items-center gap-2">
            <i className="bi bi-exclamation-circle flex-shrink-0"></i>
            <span>{serverError}</span>
          </div>
        )}

        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          {/* Email */}
          <div className="mb-3">
            <label htmlFor="login-email" className="form-label">Email address</label>
            <input
              id="login-email"
              type="email"
              className={`form-control${errors.email ? ' is-invalid' : ''}`}
              placeholder="you@example.com"
              autoComplete="email"
              {...register('email')}
            />
            {errors.email && <div className="invalid-feedback">{errors.email.message}</div>}
          </div>

          {/* Password */}
          <div className="mb-4">
            <label htmlFor="login-password" className="form-label">Password</label>
            <div className="position-relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                className={`form-control${errors.password ? ' is-invalid' : ''}`}
                placeholder="Your password"
                autoComplete="current-password"
                style={{ paddingRight: '2.8rem' }}
                {...register('password')}
              />
              <button
                type="button"
                className="btn btn-sm position-absolute end-0 top-50 translate-middle-y me-1"
                style={{ background: 'transparent', border: 'none', color: 'var(--ss-text-muted)', padding: '0.25rem 0.5rem' }}
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                <i className={`bi ${showPassword ? 'bi-eye-slash' : 'bi-eye'}`}></i>
              </button>
            </div>
            {errors.password && <div className="invalid-feedback d-block">{errors.password.message}</div>}
          </div>

          <button
            id="login-submit"
            type="submit"
            className="btn btn-primary w-100 py-2 fw-semibold"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <><span className="spinner-border spinner-border-sm me-2" role="status" aria-hidden="true"></span>Signing in...</>
            ) : (
              <><i className="bi bi-box-arrow-in-right me-2"></i>Sign In</>
            )}
          </button>
        </form>

        <hr style={{ borderColor: 'var(--ss-border)', margin: '1.5rem 0' }} />

        <p className="text-center mb-0" style={{ color: 'var(--ss-text-muted)', fontSize: '0.9rem' }}>
          Don't have an account?{' '}
          <Link to="/register" style={{ color: 'var(--ss-accent-blue)', fontWeight: 600 }}>Create one</Link>
        </p>
      </div>
    </div>
  );
}
