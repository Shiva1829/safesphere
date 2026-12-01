import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import api from '../api/client';
import { createConsentRequestBody, extractConsentToken } from '../utils/consentToken.mjs';

type ConsentDecision = 'confirm' | 'decline';

export default function ContactConsentPage() {
  const { token: pathToken } = useParams();
  const { search } = useLocation();
  const navigate = useNavigate();
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const token = extractConsentToken(pathToken, search);

  const decide = async (decision: ConsentDecision) => {
    setSubmitting(true);
    setError('');
    try {
      const response = await api.post(
        '/api/contacts/voice-consent/confirmation',
        createConsentRequestBody(token, decision)
      );
      setResult(response.data.message);
      navigate('/contact-consent', { replace: true });
    } catch (err: unknown) {
      const message = (err as { response?: { data?: { message?: string } } })?.response?.data?.message
        || 'Unable to process this consent request.';
      setError(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="container py-5 ss-fade-in" style={{ maxWidth: 620 }}>
      <div className="ss-card p-4 p-md-5">
        <div className="ss-logo mb-3" style={{ background: 'linear-gradient(135deg, #7c4dff, #2979ff)' }}>
          <i className="bi bi-telephone"></i>
        </div>
        <h1 className="h4 fw-bold">Emergency voice-call consent</h1>
        <p style={{ color: 'var(--ss-text-secondary)' }}>
          A SafeSphere user has asked for permission to call you by voice during an emergency.
          Confirming is voluntary. No emergency voice calls will be made to you without your confirmation.
        </p>
        {result ? (
          <div className="ss-alert-info p-3" role="status">{result}</div>
        ) : !token ? (
          <div className="ss-alert-danger p-3" role="alert">This consent link is missing or invalid.</div>
        ) : (
          <>
            <p style={{ color: 'var(--ss-text-muted)' }}>
              This link is single-use and expires after 48 hours. You can decline if you do not want emergency voice calls.
            </p>
            {error && <div className="ss-alert-danger p-3 mb-3" role="alert">{error}</div>}
            <div className="d-flex flex-wrap gap-2">
              <button className="btn btn-primary" onClick={() => decide('confirm')} disabled={submitting}>
                {submitting ? 'Submitting...' : 'I consent to emergency voice calls'}
              </button>
              <button className="btn btn-outline-light" onClick={() => decide('decline')} disabled={submitting}>
                I do not consent
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
