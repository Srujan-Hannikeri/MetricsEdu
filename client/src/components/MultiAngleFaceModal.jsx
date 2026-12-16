import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, LoaderCircle, Upload, X, AlertTriangle } from 'lucide-react';
import { api } from '../services/api';
import { compressProfilePhoto } from '../utils/imageUtils';

export const FACE_ANGLES = [
  { key: 'front', label: 'Front View', hint: 'Main profile pic (straight)' },
  { key: 'left', label: 'Left View', hint: 'Turn head to the left' },
  { key: 'right', label: 'Right View', hint: 'Turn head to the right' },
  { key: 'top', label: 'Top View', hint: 'Tilt head slightly up' },
  { key: 'bottom', label: 'Bottom View', hint: 'Tilt head slightly down' }
];

export default function MultiAngleFaceModal({ isOpen, onClose, user, onUserUpdated }) {
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpSkipped, setOtpSkipped] = useState(false);
  const [otpTarget, setOtpTarget] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpError, setOtpError] = useState('');
  const [requestingOtp, setRequestingOtp] = useState(false);

  const [selectedFiles, setSelectedFiles] = useState({});
  const [previews, setPreviews] = useState({});
  const [angleDescriptors, setAngleDescriptors] = useState({});
  const [angleStatus, setAngleStatus] = useState({});
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setSelectedFiles({});
    setPreviews({});
    setAngleDescriptors({});
    setAngleStatus({});
    setErrorMsg('');
    setOtpCode('');
    setOtpError('');
    setOtpVerified(false);
    setOtpSkipped(false);
    requestOtp();
    import('../utils/faceUtils').then(m => m.loadFaceModels()).catch(() => {});
  }, [isOpen]);

  useEffect(() => {
    return () => {
      Object.values(previews).forEach(url => {
        if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
      });
    };
  }, [previews]);

  const requestOtp = async () => {
    setRequestingOtp(true);
    setOtpError('');
    try {
      const res = await api.requestProfilePhotoOtp();
      setOtpRequested(true);
      setOtpTarget(res.sentTo || user?.email || 'your registered email');
      if (res.skipped) {
        setOtpSkipped(true);
        setOtpVerified(true);
      }
    } catch (err) {
      setOtpError(err.message || 'Could not send verification code.');
    } finally {
      setRequestingOtp(false);
    }
  };

  const verifyOtp = async (e) => {
    e.preventDefault();
    if (otpCode.trim().length !== 6) return;
    setRequestingOtp(true);
    setOtpError('');
    try {
      await api.verifyProfilePhotoOtp(otpCode.trim());
      setOtpVerified(true);
    } catch (err) {
      setOtpError(err.message || 'Could not verify the code.');
    } finally {
      setRequestingOtp(false);
    }
  };

  const handleFilePick = async (angleKey, file) => {
    if (!file) return;
    setErrorMsg('');
    setAngleStatus(prev => ({ ...prev, [angleKey]: { state: 'processing', text: 'Analyzing face...' } }));

    try {
      const compressed = await compressProfilePhoto(file);
      const previewUrl = URL.createObjectURL(compressed);
      setPreviews(prev => {
        if (prev[angleKey]?.startsWith('blob:')) URL.revokeObjectURL(prev[angleKey]);
        return { ...prev, [angleKey]: previewUrl };
      });
      setSelectedFiles(prev => ({ ...prev, [angleKey]: compressed }));

      const { extractAngleFaceDescriptors } = await import('../utils/faceUtils');
      const extracted = await extractAngleFaceDescriptors(previewUrl);
      if (extracted?.variants?.length) {
        setAngleDescriptors(prev => ({ ...prev, [angleKey]: extracted }));
        setAngleStatus(prev => ({ ...prev, [angleKey]: { state: 'ok', text: 'Face captured' } }));
      } else {
        setAngleDescriptors(prev => {
          const copy = { ...prev };
          delete copy[angleKey];
          return copy;
        });
        setAngleStatus(prev => ({
          ...prev,
          [angleKey]: { state: 'warn', text: 'Face unclear — try clearer lighting' }
        }));
      }
    } catch (err) {
      setAngleStatus(prev => ({
        ...prev,
        [angleKey]: { state: 'error', text: err.message || 'Invalid image' }
      }));
    }
  };

  const handleSubmit = async () => {
    const pickedKeys = Object.keys(selectedFiles);
    if (pickedKeys.length === 0) {
      setErrorMsg('Select at least one angle photo to upload.');
      return;
    }

    setSaving(true);
    setErrorMsg('');
    try {
      const formData = new FormData();
      const allVariants = [];
      let primaryDescriptor = null;

      for (const angle of pickedKeys) {
        formData.append(angle, selectedFiles[angle]);
        const ext = angleDescriptors[angle];
        if (ext?.variants?.length) {
          allVariants.push(...ext.variants);
          if (angle === 'front' && ext.descriptor) {
            primaryDescriptor = ext.descriptor;
          }
        }
      }

      if (!primaryDescriptor && allVariants.length > 0) {
        primaryDescriptor = allVariants[0];
      }
      if (primaryDescriptor) {
        formData.append('faceDescriptor', JSON.stringify(primaryDescriptor));
      }
      if (allVariants.length > 0) {
        formData.append('faceDescriptorVariants', JSON.stringify(allVariants));
      }

      const res = await api.registerStudentFaceAngles(formData);
      if (res.user) {
        onUserUpdated?.(res.user);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err.message || 'Could not save multi-angle face photos.');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const pickedCount = Object.keys(selectedFiles).length;

  return createPortal(
    <div
      className="fixed inset-0 z-[10001] flex items-center justify-center bg-[#040d1a]/85 p-3 sm:p-6 backdrop-blur-md overflow-y-auto"
      onClick={(e) => { if (e.target === e.currentTarget && !saving) onClose(); }}
    >
      <div className="w-full max-w-2xl rounded-2xl sm:rounded-3xl border border-[#133966] bg-[#071b34] p-4 sm:p-6 text-white shadow-2xl my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#133966]">
          <div>
            <h3 className="text-base sm:text-lg font-black flex items-center gap-2">
              <Camera className="w-5 h-5 text-[#00C49F]" />
              5-Angle Face Profile Setup
            </h3>
            <p className="text-xs text-slate-300 mt-1">
              Upload Front, Left, Right, Top, and Bottom views so attendance recognizes you accurately from any angle in group photos.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-[#0b2444]"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!otpVerified ? (
          <div className="py-5 space-y-4">
            <p className="text-xs text-slate-300">
              {otpRequested
                ? <>Enter the 6-digit verification code sent to <span className="text-cyan-300 font-semibold">{otpTarget}</span> to update your face photos.</>
                : 'Sending verification code to your registered email...'}
            </p>
            {otpError && (
              <div className="p-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-300">
                {otpError}
              </div>
            )}
            <form onSubmit={verifyOtp} className="space-y-3 max-w-sm">
              <input
                type="text"
                inputMode="numeric"
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter 6-digit OTP"
                maxLength={6}
                className="w-full rounded-xl border border-[#133966] bg-[#040d1a] px-3 py-2.5 font-mono text-sm text-white focus:border-[#00a896] focus:outline-none"
              />
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={requestingOtp || otpCode.length !== 6}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-xs font-black text-[#040d1a] disabled:opacity-50"
                >
                  {requestingOtp ? 'Verifying...' : 'Verify & Continue'}
                </button>
                <button
                  type="button"
                  onClick={requestOtp}
                  disabled={requestingOtp}
                  className="text-xs font-semibold text-cyan-300 hover:text-white disabled:opacity-50"
                >
                  Resend code
                </button>
              </div>
            </form>
          </div>
        ) : (
          <div className="py-4 space-y-4">
            {otpSkipped && (
              <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2">
                Testing mode is active — email OTP verification is skipped.
              </div>
            )}

            {errorMsg && (
              <div className="p-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-300">
                {errorMsg}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {FACE_ANGLES.map(({ key, label, hint }) => {
                const existingUrl = key === 'front'
                  ? (user?.profileAngles?.front || user?.profileImage || '')
                  : (user?.profileAngles?.[key] || '');
                const displayUrl = previews[key] || existingUrl;
                const status = angleStatus[key];

                return (
                  <label
                    key={key}
                    className="group cursor-pointer flex flex-col rounded-2xl border border-[#133966] hover:border-[#00C49F] bg-[#040d1a] p-2.5 transition-all"
                  >
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="sr-only"
                      disabled={saving}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) handleFilePick(key, f);
                      }}
                    />
                    <div className="relative aspect-square w-full rounded-xl overflow-hidden bg-[#071b34] border border-[#133966] flex items-center justify-center mb-2">
                      {displayUrl ? (
                        <img
                          src={displayUrl}
                          alt={label}
                          className="w-full h-full object-cover"
                          onError={(e) => { e.target.style.display = 'none'; }}
                        />
                      ) : (
                        <Upload className="w-6 h-6 text-slate-500 group-hover:text-[#00C49F] transition-colors" />
                      )}
                      {status?.state === 'processing' && (
                        <div className="absolute inset-0 bg-[#040d1a]/75 flex items-center justify-center">
                          <LoaderCircle className="w-5 h-5 text-[#00C49F] animate-spin" />
                        </div>
                      )}
                      {status?.state === 'ok' && (
                        <span className="absolute top-1.5 right-1.5 p-0.5 rounded-full bg-[#00C49F] text-[#040d1a]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        </span>
                      )}
                      {status?.state === 'warn' && (
                        <span className="absolute top-1.5 right-1.5 p-0.5 rounded-full bg-amber-400 text-[#040d1a]">
                          <AlertTriangle className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-bold text-white text-center">{label}</div>
                    <div className="text-[10px] text-slate-400 text-center leading-tight mt-0.5">
                      {status?.text || hint}
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="pt-3 border-t border-[#133966] flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-400">
                {pickedCount > 0
                  ? `${pickedCount} angle${pickedCount > 1 ? 's' : ''} ready to save`
                  : 'Click any angle card above to choose a photo'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="px-4 py-2 rounded-xl border border-[#133966] text-xs font-bold text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={saving || pickedCount === 0}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-[#00a896] to-[#00C49F] text-xs font-black text-[#040d1a] disabled:opacity-50 flex items-center gap-2"
                >
                  {saving && <LoaderCircle className="w-3.5 h-3.5 animate-spin" />}
                  {saving ? 'Saving...' : 'Save Face Angles'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
