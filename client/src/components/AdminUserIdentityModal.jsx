import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';

export default function AdminUserIdentityModal({ user, onClose, onSaved, testingMode = false }) {
  const [field, setField] = useState('name');
  const [value, setValue] = useState(user.name || '');
  const [challengeId, setChallengeId] = useState('');
  const [currentOtp, setCurrentOtp] = useState('');
  const [newOtp, setNewOtp] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const changeField = next => {
    setField(next);
    setValue(user[next] || '');
    setChallengeId('');
    setCurrentOtp('');
    setNewOtp('');
    setMessage('');
    setError('');
  };
  const submit = async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (!challengeId) {
        const result = await api.requestUserIdentityOtp(user._id, field, value);
        if (result.verificationSkipped) {
          onSaved(result.message);
          return;
        }
        setChallengeId(result.challengeId);
        setMessage(result.message);
      } else {
        const result = await api.confirmUserIdentity(user._id, challengeId, currentOtp, newOtp);
        onSaved(result.message);
      }
    } catch (err) {
      setError(err.message || 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };
  const inputClass = 'w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#00a896]';
  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 p-4"
      onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Edit user details"
        className="w-full max-w-md rounded-2xl border border-[#133966] bg-[#071b34] p-5 shadow-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div><h3 className="flex items-center gap-2 text-base font-black text-white"><ShieldCheck className="h-5 w-5 text-[#00C49F]" /> Edit user details</h3>
            <p className="mt-1 text-xs text-slate-400">{user.name} · {user.role}</p></div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="text-slate-400 hover:text-white"><X className="h-5 w-5" /></button>
        </div>
        <div className="mb-4 flex gap-2">
          {['name', 'email'].map(item => <button key={item} type="button" disabled={busy} onClick={() => changeField(item)}
            className={field === item ? 'rounded-lg bg-[#00a896] px-3 py-1.5 text-xs font-bold text-[#040d1a]' : 'rounded-lg border border-[#133966] px-3 py-1.5 text-xs font-bold text-slate-300'}>
            {item === 'name' ? 'Name' : 'Email'}
          </button>)}
        </div>
        <form onSubmit={submit} className="space-y-3">
          {testingMode && <p className="rounded-lg bg-amber-500/10 p-2 text-xs text-amber-300">Testing mode is on. Email verification will be skipped.</p>}
          <label className="block text-xs font-bold text-slate-300">New {field}
            <input className={inputClass + ' mt-1'} type={field === 'email' ? 'email' : 'text'} value={value}
              required disabled={Boolean(challengeId) || busy} onChange={event => setValue(event.target.value)} />
          </label>
          {challengeId && <>
            <p className="text-xs text-emerald-300">{message}</p>
            <label className="block text-xs font-bold text-slate-300">Code sent to {user.email}
              <input className={inputClass + ' mt-1'} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6}
                value={currentOtp} onChange={event => setCurrentOtp(event.target.value.replace(/\D/g, ''))} required />
            </label>
            {field === 'email' && <label className="block text-xs font-bold text-slate-300">Code sent to {value}
              <input className={inputClass + ' mt-1'} inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                value={newOtp} onChange={event => setNewOtp(event.target.value.replace(/\D/g, ''))} required />
            </label>}
          </>}
          {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            {challengeId && <button type="button" disabled={busy} onClick={() => {
              setChallengeId(''); setCurrentOtp(''); setNewOtp(''); setMessage(''); setError('');
            }} className="rounded-xl border border-[#133966] px-3 py-2 text-xs font-bold text-slate-300">Start over</button>}
            <button type="submit" disabled={busy} className="rounded-xl bg-[#00a896] px-4 py-2 text-xs font-black text-[#040d1a] disabled:opacity-50">
              {busy ? 'Please wait...' : challengeId ? 'Verify and save' : testingMode ? 'Save changes' : 'Send verification code'}
            </button>
          </div>
        </form>
      </div>
    </div>, document.body
  );
}
