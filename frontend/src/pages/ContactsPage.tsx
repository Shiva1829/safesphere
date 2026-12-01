import { useEffect, useState, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import api from '../api/client';
import { TrustedContact } from '../types';
import toast from 'react-hot-toast';

const contactSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  email: z.string().email('Invalid email').optional().or(z.literal('')),
  phone: z.string().optional().refine((value) => {
    if (!value?.trim()) return true;
    const compact = value.trim().replace(/[\s().-]/g, '');
    return /^\+?\d{7,15}$/.test(compact);
  }, 'Please provide a valid phone number'),
  relationship: z.string().max(50).optional(),
  priority: z.number().int().min(1, 'Priority must be at least 1'),
  isActive: z.boolean(),
  smsEnabled: z.boolean(),
}).refine((d) => d.email || d.phone, { message: 'At least one contact method (email or phone) required', path: ['email'] });

type ContactForm = z.infer<typeof contactSchema>;

function ContactModal({ contact, nextPriority, onSave, onClose }: {
  contact: TrustedContact | null;
  nextPriority: number;
  onSave: () => void;
  onClose: () => void;
}) {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<ContactForm>({
    resolver: zodResolver(contactSchema),
    defaultValues: {
      name: contact?.name || '',
      email: contact?.email || '',
      phone: contact?.phone || '',
      relationship: contact?.relationship || '',
      priority: contact?.priority ?? nextPriority,
      isActive: contact?.isActive ?? true,
      smsEnabled: contact?.smsEnabled ?? true,
    },
  });

  const onSubmit = async (data: ContactForm) => {
    try {
      if (contact) {
        await api.patch(`/api/contacts/${contact._id}`, data);
        toast.success('Contact updated.');
      } else {
        await api.post('/api/contacts', data);
        toast.success('Contact added.');
      }
      onSave();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message || 'Failed to save contact.';
      toast.error(msg);
    }
  };

  return (
    <div className="modal show d-block" style={{ background: 'rgba(0,0,0,0.6)' }} role="dialog" aria-modal="true" aria-label={contact ? 'Edit contact' : 'Add contact'}>
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title"><i className="bi bi-person-plus me-2"></i>{contact ? 'Edit Contact' : 'Add Trusted Contact'}</h5>
            <button className="btn-close" onClick={onClose} aria-label="Close"></button>
          </div>
          <form onSubmit={handleSubmit(onSubmit)}>
            <div className="modal-body">
              <div className="mb-3">
                <label htmlFor="c-name" className="form-label">Full name <span style={{ color: 'var(--ss-accent-danger)' }}>*</span></label>
                <input id="c-name" className={`form-control${errors.name ? ' is-invalid' : ''}`} placeholder="Priya Sharma" {...register('name')} />
                {errors.name && <div className="invalid-feedback">{errors.name.message}</div>}
              </div>
              <div className="mb-3">
                <label htmlFor="c-email" className="form-label">Email address</label>
                <input id="c-email" type="email" className={`form-control${errors.email ? ' is-invalid' : ''}`} placeholder="priya@example.com" {...register('email')} />
                {errors.email && <div className="invalid-feedback">{errors.email.message}</div>}
              </div>
              <div className="mb-3">
                <label htmlFor="c-phone" className="form-label">Phone number</label>
                <input id="c-phone" type="tel" className={`form-control${errors.phone ? ' is-invalid' : ''}`} placeholder="+91 98765 43210" {...register('phone')} />
                {errors.phone && <div className="invalid-feedback">{errors.phone.message}</div>}
              </div>
              <div className="mb-3">
                <label htmlFor="c-relationship" className="form-label">Relationship <span style={{ color: 'var(--ss-text-muted)', fontWeight: 400 }}>(optional)</span></label>
                <input id="c-relationship" className="form-control" placeholder="Mother, Friend, Roommate..." {...register('relationship')} />
              </div>
              <div className="mb-3">
                <label htmlFor="c-priority" className="form-label">Emergency call priority</label>
                <input id="c-priority" type="number" min="1" step="1" className={`form-control${errors.priority ? ' is-invalid' : ''}`} {...register('priority', { valueAsNumber: true })} />
                {errors.priority && <div className="invalid-feedback">{errors.priority.message}</div>}
                <div className="form-text">Lower numbers are higher priority.</div>
              </div>
              <div className="form-check mb-3">
                <input id="c-active" type="checkbox" className="form-check-input" {...register('isActive')} />
                <label htmlFor="c-active" className="form-check-label">Contact is active</label>
              </div>
              <div className="form-check mb-3">
                <input id="c-sms" type="checkbox" className="form-check-input" {...register('smsEnabled')} />
                <label htmlFor="c-sms" className="form-check-label">Send emergency SMS (location + Google Maps + live tracking link)</label>
                <div className="form-text">Use the international format, e.g. +91 98765 43210, so SMS and calls reach this number.</div>
              </div>
              <div className="ss-alert-info p-2" style={{ fontSize: '0.8rem' }}>
                <i className="bi bi-info-circle me-1"></i>
                Add an email address so this contact can receive SOS and missed check-in alerts. Voice-call consent must be confirmed by the contact.
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline-light btn-sm" onClick={onClose}>Cancel</button>
              <button id="save-contact-btn" type="submit" className="btn btn-primary btn-sm" disabled={isSubmitting}>
                {isSubmitting ? <><span className="spinner-border spinner-border-sm me-1"></span>Saving...</> : <><i className="bi bi-check2 me-1"></i>Save Contact</>}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

export default function ContactsPage() {
  const [contacts, setContacts] = useState<TrustedContact[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editContact, setEditContact] = useState<TrustedContact | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [requestingConsent, setRequestingConsent] = useState<string | null>(null);
  const [error, setError] = useState('');

  const fetchContacts = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/api/contacts');
      setContacts(res.data.contacts || []);
    } catch {
      setError('Failed to load contacts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchContacts(); }, [fetchContacts]);

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`Remove ${name} from your trusted contacts?`)) return;
    setDeleting(id);
    try {
      await api.delete(`/api/contacts/${id}`);
      toast.success('Contact removed.');
      setContacts((prev) => prev.filter((c) => c._id !== id));
    } catch {
      toast.error('Failed to remove contact.');
    } finally {
      setDeleting(null);
    }
  };

  const handleRequestConsent = async (contact: TrustedContact) => {
    setRequestingConsent(contact._id);
    try {
      await api.post(`/api/contacts/${contact._id}/voice-consent-request`);
      toast.success(`Consent request sent to ${contact.email}.`);
      await fetchContacts();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string } } })?.response?.data?.message
        || 'Failed to send consent request.';
      toast.error(msg);
    } finally {
      setRequestingConsent(null);
    }
  };

  const handleModalClose = () => { setShowModal(false); setEditContact(null); };
  const handleModalSave = () => { handleModalClose(); fetchContacts(); };
  const openAdd = () => { setEditContact(null); setShowModal(true); };
  const openEdit = (c: TrustedContact) => { setEditContact(c); setShowModal(true); };
  const nextPriority = contacts.reduce((highest, contact) => Math.max(highest, contact.priority || 0), 0) + 1;

  return (
    <div className="ss-fade-in">
      {showModal && <ContactModal contact={editContact} nextPriority={nextPriority} onSave={handleModalSave} onClose={handleModalClose} />}

      <div className="d-flex justify-content-between align-items-center mb-4 flex-wrap gap-3">
        <div className="d-flex align-items-center gap-2">
          <div className="ss-logo" style={{ background: 'linear-gradient(135deg, #7c4dff, #2979ff)' }}><i className="bi bi-people"></i></div>
          <div>
            <h1 className="h4 fw-bold mb-0">Trusted Contacts</h1>
            <p style={{ color: 'var(--ss-text-muted)', margin: 0, fontSize: '0.875rem' }}>Contacts notified during emergencies</p>
          </div>
        </div>
        <button id="add-contact-btn" className="btn btn-primary btn-sm px-3" onClick={openAdd}>
          <i className="bi bi-person-plus me-2"></i>Add Contact
        </button>
      </div>

      <div className="ss-alert-info p-3 mb-4" style={{ fontSize: '0.875rem' }}>
        <i className="bi bi-info-circle me-2"></i>
        Trusted contacts with email addresses receive automatic alerts when you activate SOS or miss a check-in.
        <strong> Your contacts are private and visible only to you.</strong>
      </div>

      {error && <div className="ss-alert-danger p-3 mb-4">{error}</div>}

      {loading ? (
        <div className="d-flex justify-content-center py-5"><div className="ss-spinner"></div></div>
      ) : contacts.length === 0 ? (
        <div className="ss-card p-5 text-center">
          <div className="ss-empty-state">
            <i className="bi bi-people"></i>
            <h3 className="h5 fw-bold mb-2">No trusted contacts yet</h3>
            <p style={{ color: 'var(--ss-text-muted)', maxWidth: 400, margin: '0 auto 1.5rem' }}>
              Add people you trust — family, friends, or colleagues — who should be notified if you need help.
            </p>
            <button className="btn btn-primary" onClick={openAdd} id="add-contact-empty-btn">
              <i className="bi bi-person-plus me-2"></i>Add Your First Contact
            </button>
          </div>
        </div>
      ) : (
        <div className="row g-3">
          {contacts.map((contact) => (
            <div key={contact._id} className="col-md-6 col-xl-4">
              <div className="ss-card p-4">
                <div className="d-flex align-items-start justify-content-between mb-3">
                  <div className="d-flex align-items-center gap-3">
                    <div style={{
                      width: 44, height: 44, borderRadius: '50%', flexShrink: 0,
                      background: 'rgba(124,77,255,0.15)', display: 'flex', alignItems: 'center',
                      justifyContent: 'center', fontWeight: 700, fontSize: '1.1rem', color: 'var(--ss-accent-violet)',
                    }}>
                      {contact.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div style={{ fontWeight: 700 }}>{contact.name}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--ss-text-muted)' }}>
                        Priority {contact.priority || 1} · {contact.isActive === false ? 'Inactive' : 'Active'}
                      </div>
                      {contact.relationship && (
                        <div style={{ fontSize: '0.78rem', color: 'var(--ss-text-muted)' }}>{contact.relationship}</div>
                      )}
                    </div>
                  </div>
                  <div className="d-flex gap-1">
                    <button className="btn btn-sm" style={{ background: 'transparent', border: '1px solid var(--ss-border)', color: 'var(--ss-text-muted)', padding: '0.25rem 0.5rem' }}
                      onClick={() => openEdit(contact)} aria-label={`Edit ${contact.name}`}>
                      <i className="bi bi-pencil"></i>
                    </button>
                    <button className="btn btn-sm" style={{ background: 'transparent', border: '1px solid rgba(255,23,68,0.3)', color: 'var(--ss-accent-danger)', padding: '0.25rem 0.5rem' }}
                      onClick={() => handleDelete(contact._id, contact.name)} disabled={deleting === contact._id} aria-label={`Remove ${contact.name}`}>
                      {deleting === contact._id ? <span className="spinner-border spinner-border-sm" style={{ width: 12, height: 12 }}></span> : <i className="bi bi-trash"></i>}
                    </button>
                  </div>
                </div>
                <div className="d-flex flex-column gap-1">
                  {contact.email
                    ? <div style={{ fontSize: '0.85rem', color: 'var(--ss-text-secondary)' }}><i className="bi bi-envelope me-2" style={{ color: 'var(--ss-accent-teal)' }}></i>{contact.email}</div>
                    : <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-muted)' }}><i className="bi bi-envelope me-2"></i>No email — alerts won't be sent</div>}
                  {contact.phone && (
                    <div style={{ fontSize: '0.85rem', color: 'var(--ss-text-secondary)' }}><i className="bi bi-telephone me-2" style={{ color: 'var(--ss-accent-blue)' }}></i>{contact.phone}</div>
                  )}
                  <div style={{ fontSize: '0.8rem', color: 'var(--ss-text-muted)' }}>
                    Voice-call consent: {contact.voiceCallConsent ? 'Confirmed' : 'Not confirmed'}
                    {contact.voiceCallConsent && contact.voiceCallConsentAt
                      ? ` (${new Date(contact.voiceCallConsentAt).toLocaleDateString()})`
                      : ''}
                    {!contact.voiceCallConsent
                      && contact.voiceCallConsentRequestedAt
                      && (!contact.voiceCallConsentDeclinedAt
                        || new Date(contact.voiceCallConsentRequestedAt) > new Date(contact.voiceCallConsentDeclinedAt))
                      ? ` · Request sent ${new Date(contact.voiceCallConsentRequestedAt).toLocaleDateString()}`
                      : ''}
                    {!contact.voiceCallConsent && contact.voiceCallConsentDeclinedAt
                      && (!contact.voiceCallConsentRequestedAt
                        || new Date(contact.voiceCallConsentDeclinedAt) >= new Date(contact.voiceCallConsentRequestedAt))
                      ? ` · Declined ${new Date(contact.voiceCallConsentDeclinedAt).toLocaleDateString()}`
                      : ''}
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline-light btn-sm align-self-start mt-2"
                    onClick={() => handleRequestConsent(contact)}
                    disabled={!contact.email || requestingConsent === contact._id}
                    title={!contact.email ? 'Add an email address to request consent' : undefined}
                  >
                    {requestingConsent === contact._id
                      ? <><span className="spinner-border spinner-border-sm me-1"></span>Sending...</>
                      : contact.voiceCallConsent ? 'Send consent management link' : 'Request voice-call consent'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
