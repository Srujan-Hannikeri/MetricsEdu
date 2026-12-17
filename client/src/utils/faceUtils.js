import { api } from '../services/api';

/**
 * MetricsEdu Face Vision
 *
 * Enrollment  : @vladmandic/human  (faceres 1024D, single photo, runs once)
 * Classroom   : @vladmandic/face-api  SsdMobilenetv1 + TinyFaceDetector (128D, fast)
 *
 * Human is intentionally NOT used for classroom scanning — it loads 20 MB+ of
 * models on every cold start and hangs the browser. Face-api's 128D SSD pipeline
 * is loaded once and reused across all scans with sub-second inference.
 */

// Yield the main thread briefly so the browser can repaint / handle events.
// This prevents the UI from freezing during long synchronous TF.js operations.
const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));

// ── Singleton state ────────────────────────────────────────────────────────────
let faceApiLoadPromise  = null;
let humanLoadPromise    = null;
let humanInstance       = null;
let faceapi             = null;

const studentDescriptorCache      = new Map(); // 128D descriptors keyed by student
const studentHumanDescriptorCache = new Map(); // 1024D descriptors keyed by student
const MAX_CACHE = 200;

function setCache(map, key, val) {
  if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
  map.set(key, val);
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function hasValid128D(v) {
  if (!v || v.length !== 128) return false;
  let s = 0;
  for (const x of v) { if (!Number.isFinite(x)) return false; s += Math.abs(x); }
  return s > 0.001;
}

function hasValidHigh(v) {
  if (!v || v.length < 256) return false;
  let s = 0;
  for (const x of v) { if (!Number.isFinite(x)) return false; s += Math.abs(x); }
  return s > 0.001;
}

export function calculateEuclideanDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let s = 0;
  for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; }
  return Math.sqrt(s);
}

function cosineSim(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i]; }
  if (na === 0 || nb === 0) return -1;
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(na) * Math.sqrt(nb))));
}

function getDetectorBox(det) {
  const box = det?.detection?.box || det?.box || det?._box;
  if (!box) return null;
  return {
    x:      Number(box.x      ?? box.left  ?? box._x      ?? 0),
    y:      Number(box.y      ?? box.top   ?? box._y      ?? 0),
    width:  Number(box.width  ?? box._width  ?? 0),
    height: Number(box.height ?? box._height ?? 0)
  };
}

function getDetectorScore(det) {
  return Number(det?.detection?.score || det?.score || det?._score || 0);
}

function getHumanFaces(r) {
  return Array.isArray(r?.face) ? r.face : [];
}

// Load an image, with CORS fallback via blob URL
function loadImage(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const tryLoad = (src, isBlobUrl = false) => {
      const img = new Image();
      if (!isBlobUrl) img.crossOrigin = 'anonymous';
      img.src = src;
      const t = setTimeout(() => {
        if (isBlobUrl) URL.revokeObjectURL(src);
        reject(new Error('Image load timed out'));
      }, timeoutMs);
      img.onload = () => {
        clearTimeout(t);
        resolve(img);
      };
      img.onerror = () => {
        clearTimeout(t);
        if (isBlobUrl) {
          URL.revokeObjectURL(src);
          reject(new Error('Image decode failed'));
          return;
        }
        // CORS fallback
        fetch(url)
          .then(r => r.blob())
          .then(blob => tryLoad(URL.createObjectURL(blob), true))
          .catch(reject);
      };
    };
    tryLoad(url);
  });
}

// ── face-api model loading (used for BOTH enrollment fallback and classroom) ──

export async function loadFaceModels() {
  if (faceApiLoadPromise) return faceApiLoadPromise;
  faceApiLoadPromise = (async () => {
    if (!faceapi) faceapi = await import('@vladmandic/face-api');
    try {
      if (faceapi.tf) { await faceapi.tf.setBackend('webgl'); await faceapi.tf.ready(); }
    } catch {
      try { if (faceapi.tf) { await faceapi.tf.setBackend('cpu'); await faceapi.tf.ready(); } } catch {}
    }
    const MODEL_URL = '/models';
    try {
      await Promise.race([
        Promise.all([
          faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
          faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
        ]),
        new Promise((_, r) => setTimeout(() => r(new Error('model load timeout')), 25000))
      ]);
    } catch (err) {
      console.warn('[AI Vision] Local models failed, trying CDN:', err.message);
      const CDN = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(CDN),
        faceapi.nets.tinyFaceDetector.loadFromUri(CDN),
        faceapi.nets.faceLandmark68Net.loadFromUri(CDN),
        faceapi.nets.faceRecognitionNet.loadFromUri(CDN),
      ]);
    }
    console.info('[AI Vision] face-api models loaded (SSD + TinyFace + Landmarks + Recognition)');
  })().catch(err => { faceApiLoadPromise = null; throw err; });
  return faceApiLoadPromise;
}

// ── Human engine — ENROLLMENT ONLY ───────────────────────────────────────────
// Only loaded when a student registers their face. Never used for classroom scans.

export async function loadHumanFaceEngine() {
  if (humanInstance)    return humanInstance;
  if (humanLoadPromise) return humanLoadPromise;
  humanLoadPromise = (async () => {
    const { Human } = await import('@vladmandic/human');
    if (!Human) throw new Error('Human class not available');
    for (const backend of ['webgl', 'cpu']) {
      try {
        const inst = new Human({
          backend,
          modelBasePath: '/models/human',
          filter: { enabled: false },
          face: {
            enabled: true,
            // Only load the two models needed for face detection + embedding
            detector:    { modelPath: 'blazeface.json',  rotation: false, return: true, maxDetected: 1, minConfidence: 0.4 },
            description: { modelPath: 'faceres.json',    enabled: true },
            mesh:        { enabled: false },
            iris:        { enabled: false },
            emotion:     { enabled: false },
            antispoof:   { enabled: false },
            liveness:    { enabled: false }
          },
          body: { enabled: false }, hand: { enabled: false },
          object: { enabled: false }, gesture: { enabled: false }
        });
        await inst.init();
        // load() with explicit model list to avoid loading all 20 models
        await inst.load({ face: { detector: true, description: true } });
        console.info(`[AI Vision] Human (enrollment) ready — backend: ${backend}`);
        humanInstance = inst;
        return humanInstance;
      } catch (err) {
        console.warn(`[AI Vision] Human backend '${backend}' failed:`, err.message);
        humanInstance = null;
      }
    }
    throw new Error('Human engine unavailable');
  })().catch(err => { humanLoadPromise = null; humanInstance = null; throw err; });
  return humanLoadPromise;
}

// ── Enrollment: detect one face, return descriptor ────────────────────────────

export async function detectStudentFace(imageOrVideoElement) {
  try {
    let el = imageOrVideoElement;
    if (typeof imageOrVideoElement === 'string') {
      el = await loadImage(imageOrVideoElement);
    }

    // Always extract face-api 128D descriptors (classroom scanner uses 128D)
    // and optionally attach Human 1024D descriptors if available.
    let humanPrimary = null;
    let humanVariants = [];
    try {
      const human  = await loadHumanFaceEngine();
      const result = await human.detect(el);
      const faces  = getHumanFaces(result);
      const face   = faces.find(f => hasValidHigh(f.embedding)) || faces[0];
      if (hasValidHigh(face?.embedding)) {
        humanPrimary  = Array.from(face.embedding);
        humanVariants = [humanPrimary];
      }
    } catch (err) {
      console.warn('[AI Vision] Human enrollment skipped:', err.message);
    }

    // face-api 128D — extract multiple augmented variants for better side-angle coverage
    await loadFaceModels();
    const w = el.naturalWidth || el.width || 224;
    const h = el.naturalHeight || el.height || 224;

    const allVariants = [];

    // Helper: run SSD (with TinyFace fallback for steep angles) and push descriptor if found
    const tryExtract = async (cvs) => {
      try {
        let d = await faceapi
          .detectSingleFace(cvs, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.15, maxResults: 1 }))
          .withFaceLandmarks()
          .withFaceDescriptor();
        if (!hasValid128D(d?.descriptor)) {
          d = await faceapi
            .detectSingleFace(cvs, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.15 }))
            .withFaceLandmarks()
            .withFaceDescriptor();
        }
        if (hasValid128D(d?.descriptor)) {
          const v = Array.from(d.descriptor);
          if (!allVariants.some(e => calculateEuclideanDistance(e, v) < 0.05))
            allVariants.push(v);
        }
      } catch {}
    };

    // 1. Original image
    await tryExtract(el);

    // 2. Horizontal flip (covers left/right-profile shots)
    const flipC = document.createElement('canvas');
    flipC.width = w; flipC.height = h;
    const flipCtx = flipC.getContext('2d', { willReadFrequently: true });
    flipCtx.translate(w, 0); flipCtx.scale(-1, 1); flipCtx.drawImage(el, 0, 0, w, h);
    await tryExtract(flipC);

    // 3. Brightness boost (covers dim photos)
    const brightC = document.createElement('canvas');
    brightC.width = w; brightC.height = h;
    const brightCtx = brightC.getContext('2d', { willReadFrequently: true });
    brightCtx.filter = 'brightness(1.2) contrast(1.1)';
    brightCtx.drawImage(el, 0, 0, w, h);
    brightCtx.filter = 'none';
    await tryExtract(brightC);

    // 4. Slight contrast/shadow normalization (handles over-exposed or side-lit photos)
    const softC = document.createElement('canvas');
    softC.width = w; softC.height = h;
    const softCtx = softC.getContext('2d', { willReadFrequently: true });
    softCtx.filter = 'brightness(0.92) contrast(1.12)';
    softCtx.drawImage(el, 0, 0, w, h);
    softCtx.filter = 'none';
    await tryExtract(softC);

    if (allVariants.length === 0) {
      if (humanPrimary) {
        return {
          success: true, engine: 'Human',
          descriptor: humanPrimary, descriptorVariants: [],
          humanDescriptor: humanPrimary, humanDescriptorVariants: humanVariants,
          box: { x: 0, y: 0, width: w, height: h }, score: 98
        };
      }
      return null;
    }

    // Primary descriptor = first (original) or average of variants
    const descriptor = allVariants[0];

    return {
      success: true, engine: 'face-api',
      descriptor, descriptorVariants: allVariants,
      humanDescriptor: humanPrimary, humanDescriptorVariants: humanVariants,
      box: { x: 0, y: 0, width: w, height: h },
      score: 95
    };
  } catch (err) {
    console.error('[AI Vision] detectStudentFace error:', err);
    return null;
  }
}

// Extract 128D face-api descriptors from a single angle image (front, left, right, top, bottom).
// Downscales to 320px for fast (~150-300ms) extraction while preserving full 128D accuracy.
export async function extractAngleFaceDescriptors(imageOrUrl) {
  try {
    let el = imageOrUrl;
    if (typeof imageOrUrl === 'string') {
      el = await loadImage(imageOrUrl, 10000);
    }
    await loadFaceModels();
    const rawW = el.naturalWidth || el.width || 224;
    const rawH = el.naturalHeight || el.height || 224;
    const scale = Math.min(1, 320 / Math.max(rawW, rawH));
    const w = Math.max(112, Math.round(rawW * scale));
    const h = Math.max(112, Math.round(rawH * scale));

    const baseC = document.createElement('canvas');
    baseC.width = w; baseC.height = h;
    baseC.getContext('2d', { willReadFrequently: true }).drawImage(el, 0, 0, w, h);

    const variants = [];
    const tryExtract = async (cvs) => {
      try {
        let d = await faceapi
          .detectSingleFace(cvs, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.15, maxResults: 1 }))
          .withFaceLandmarks()
          .withFaceDescriptor();
        if (!hasValid128D(d?.descriptor)) {
          d = await faceapi
            .detectSingleFace(cvs, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.15 }))
            .withFaceLandmarks()
            .withFaceDescriptor();
        }
        if (hasValid128D(d?.descriptor)) {
          const v = Array.from(d.descriptor);
          if (!variants.some(e => calculateEuclideanDistance(e, v) < 0.05))
            variants.push(v);
        }
      } catch {}
    };

    await tryExtract(baseC);

    const flipC = document.createElement('canvas');
    flipC.width = w; flipC.height = h;
    const flipCtx = flipC.getContext('2d', { willReadFrequently: true });
    flipCtx.translate(w, 0); flipCtx.scale(-1, 1); flipCtx.drawImage(baseC, 0, 0, w, h);
    await tryExtract(flipC);

    // Only run contrast-boosted fallback if neither original nor flipped detected a face
    if (variants.length === 0) {
      const contrastC = document.createElement('canvas');
      contrastC.width = w; contrastC.height = h;
      const cCtx = contrastC.getContext('2d', { willReadFrequently: true });
      cCtx.filter = 'brightness(1.18) contrast(1.15)';
      cCtx.drawImage(baseC, 0, 0, w, h);
      cCtx.filter = 'none';
      await tryExtract(contrastC);
    }

    // Center-crop direct computeFaceDescriptor fallback for steep side/top/bottom angles
    if (variants.length === 0 && typeof faceapi.computeFaceDescriptor === 'function') {
      try {
        const crop = document.createElement('canvas');
        crop.width = 150; crop.height = 150;
        const cctx = crop.getContext('2d', { willReadFrequently: true });
        cctx.drawImage(baseC, w * 0.15, h * 0.12, w * 0.70, h * 0.75, 0, 0, 150, 150);
        const rawDesc = await faceapi.computeFaceDescriptor(crop);
        if (hasValid128D(rawDesc)) variants.push(Array.from(rawDesc));

        const flipCrop = document.createElement('canvas');
        flipCrop.width = 150; flipCrop.height = 150;
        const fctx = flipCrop.getContext('2d', { willReadFrequently: true });
        fctx.translate(150, 0); fctx.scale(-1, 1);
        fctx.drawImage(crop, 0, 0);
        const rawFlipDesc = await faceapi.computeFaceDescriptor(flipCrop);
        if (hasValid128D(rawFlipDesc)) variants.push(Array.from(rawFlipDesc));
      } catch {}
    }

    if (variants.length === 0) return null;
    return { descriptor: variants[0], variants };
  } catch (err) {
    console.warn('[AI Vision] extractAngleFaceDescriptors failed:', err.message);
    return null;
  }
}

// ── Student descriptor loaders (cached) ───────────────────────────────────────

async function getStudentDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const anglesSig = [
    student.profileAngles?.front,
    student.profileAngles?.left,
    student.profileAngles?.right,
    student.profileAngles?.top,
    student.profileAngles?.bottom
  ].filter(Boolean).join('|');
  const key = `${sid}:${student.profileImage || ''}:${anglesSig}:${(student.faceDescriptorVariants || []).length}`;
  if (studentDescriptorCache.has(key)) return studentDescriptorCache.get(key);
  if (student.faceRegistered === false) { setCache(studentDescriptorCache, key, null); return null; }

  const descs = [];
  if (hasValid128D(student.faceDescriptor)) descs.push(Array.from(student.faceDescriptor));
  for (const v of (student.faceDescriptorVariants || []))
    if (hasValid128D(v) && !descs.some(e => calculateEuclideanDistance(e, v) < 0.05))
      descs.push(Array.from(v));

  // Extract additional variants from profileImage + any uploaded profileAngles
  // when stored 128D descriptors are missing or sparse.
  const imageUrls = Array.from(new Set([
    student.profileImage,
    student.profileAngles?.front,
    student.profileAngles?.left,
    student.profileAngles?.right,
    student.profileAngles?.top,
    student.profileAngles?.bottom
  ].filter(u => u && !u.includes('logo.jpg'))));

  if (imageUrls.length > 0 && descs.length < imageUrls.length * 2) {
    try {
      await loadFaceModels();
      await Promise.all(imageUrls.map(async (imgUrl) => {
        try {
          const img = await loadImage(imgUrl, 6000);
          const rawW = img.naturalWidth  || img.width  || 224;
          const rawH = img.naturalHeight || img.height || 224;
          const sc = Math.min(1, 320 / Math.max(rawW, rawH));
          const iw = Math.max(112, Math.round(rawW * sc));
          const ih = Math.max(112, Math.round(rawH * sc));

          const baseC = document.createElement('canvas'); baseC.width = iw; baseC.height = ih;
          baseC.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, iw, ih);

          const tryAdd = async (cvs) => {
            try {
              let d = await faceapi
                .detectSingleFace(cvs, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.15, maxResults: 1 }))
                .withFaceLandmarks()
                .withFaceDescriptor();
              if (!hasValid128D(d?.descriptor)) {
                d = await faceapi
                  .detectSingleFace(cvs, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.15 }))
                  .withFaceLandmarks()
                  .withFaceDescriptor();
              }
              if (hasValid128D(d?.descriptor)) {
                const v = Array.from(d.descriptor);
                if (!descs.some(e => calculateEuclideanDistance(e, v) < 0.05)) descs.push(v);
              }
            } catch {}
          };

          await tryAdd(baseC);

          // Horizontal flip
          const fc = document.createElement('canvas'); fc.width = iw; fc.height = ih;
          const fctx = fc.getContext('2d', { willReadFrequently: true });
          fctx.translate(iw, 0); fctx.scale(-1, 1); fctx.drawImage(baseC, 0, 0, iw, ih);
          await tryAdd(fc);
        } catch {}
      }));
    } catch {}
  }

  const result = descs.length > 0 ? descs : null;
  setCache(studentDescriptorCache, key, result);
  return result;
}

async function getStudentHumanDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const key = `${sid}:${student.profileImage || ''}:${(student.humanFaceDescriptorVariants || []).length}`;
  if (studentHumanDescriptorCache.has(key)) return studentHumanDescriptorCache.get(key);

  const descs = [];
  if (hasValidHigh(student.humanFaceDescriptor)) descs.push(Array.from(student.humanFaceDescriptor));
  for (const v of (student.humanFaceDescriptorVariants || []))
    if (hasValidHigh(v) && !descs.some(e => calculateEuclideanDistance(e, v) < 0.001))
      descs.push(Array.from(v));

  const result = descs.length > 0 ? descs : null;
  setCache(studentHumanDescriptorCache, key, result);
  return result;
  // Note: we do NOT re-run Human on profile images at scan time —
  // Human is too slow for batch classroom processing.
}

// ── Matching helpers ───────────────────────────────────────────────────────────

function bestEuclideanDist(detected, variants) {
  let best = Infinity;
  for (const ref of variants) {
    const d = calculateEuclideanDistance(detected, ref);
    if (d < best) best = d;
  }
  return best;
}

function bestCosineDist(detected, variants) {
  let best = Infinity;
  for (const ref of variants) {
    if (ref.length !== detected.length) continue;
    const d = 1 - cosineSim(detected, ref);
    if (d < best) best = d;
  }
  return best;
}

// Estimate horizontal head-turn (yaw) from 68-point facial landmarks.
// Returns { yawScore: 0..1, isSideAngle: boolean }
function estimateFaceYaw(landmarks) {
  const pts = landmarks?.positions;
  if (!Array.isArray(pts) || pts.length < 48) {
    return { yawScore: 0, isSideAngle: false };
  }
  const jawLeft = pts[0].x;
  const jawRight = pts[16].x;
  const noseX = pts[30].x;

  let lx = 0, rx = 0;
  for (let i = 36; i <= 41; i++) lx += pts[i].x;
  for (let i = 42; i <= 47; i++) rx += pts[i].x;
  const leftEyeX = lx / 6;
  const rightEyeX = rx / 6;

  const jawWidth = Math.max(1, jawRight - jawLeft);
  const noseRatio = (noseX - jawLeft) / jawWidth;
  const jawYaw = Math.min(1, Math.abs(noseRatio - 0.5) * 2.5);

  const dLeft = Math.abs(noseX - leftEyeX);
  const dRight = Math.abs(rightEyeX - noseX);
  const eyeYaw = Math.abs(dLeft - dRight) / Math.max(1, dLeft + dRight);

  const yawScore = Math.max(jawYaw, eyeYaw);
  return { yawScore, isSideAngle: yawScore >= 0.28 };
}

// Fast 256-entry LUT gamma correction to lift low-light / dark shadow faces without blowing out highlights.
function createGammaEnhancedCanvas(srcCanvas, gamma = 0.55) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0, w, h);
  try {
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      lut[i] = Math.min(255, Math.round(Math.pow(i / 255, gamma) * 255));
    }
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]];
      d[i + 1] = lut[d[i + 1]];
      d[i + 2] = lut[d[i + 2]];
    }
    ctx.putImageData(imgData, 0, 0);
  } catch {}
  return out;
}

// Fast 3x3 unsharp kernel for 224x224 blurry/low-res face crops.
function createSharpenedCanvas(srcCanvas) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0, w, h);
  try {
    const src = ctx.getImageData(0, 0, w, h);
    const dst = ctx.createImageData(w, h);
    const s = src.data;
    const d = dst.data;
    // 5 * center - (top + bottom + left + right)
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const val = 5 * s[idx + c]
            - s[((y - 1) * w + x) * 4 + c]
            - s[((y + 1) * w + x) * 4 + c]
            - s[(y * w + (x - 1)) * 4 + c]
            - s[(y * w + (x + 1)) * 4 + c];
          d[idx + c] = val < 0 ? 0 : val > 255 ? 255 : val;
        }
        d[idx + 3] = s[idx + 3];
      }
    }
    ctx.putImageData(dst, 0, 0);
  } catch {}
  return out;
}

// Estimate average luminance (0..255) by sampling a grid of pixels.
function getAverageLuminance(srcCanvas) {
  try {
    const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    let sum = 0;
    let count = 0;
    const step = Math.max(4, Math.floor(data.length / 4000) * 4);
    for (let i = 0; i < data.length; i += step) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? sum / count : 128;
  } catch {
    return 128;
  }
}

// Extract padded 224x224 probe descriptors (flipped, and for side-angle/small faces
// also upscaled forward + contrast-enhanced) to improve side-angle recognition.
async function extractProbeVariants(canvas, box, scale, isSideAngle, fSize) {
  const variants = [];
  try {
    const pad = 0.25;
    const bx = box.x * scale;
    const by = box.y * scale;
    const bw = box.width * scale;
    const bh = box.height * scale;

    const sx = Math.max(0, Math.floor(bx - bw * pad));
    const sy = Math.max(0, Math.floor(by - bh * pad));
    const sw = Math.min(canvas.width - sx, Math.ceil(bw * (1 + 2 * pad)));
    const sh = Math.min(canvas.height - sy, Math.ceil(bh * (1 + 2 * pad)));
    if (sw < 8 || sh < 8) return variants;

    const extractFromCrop = async (cropCanvas) => {
      try {
        const d = await faceapi
          .detectSingleFace(cropCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.12, maxResults: 1 }))
          .withFaceLandmarks()
          .withFaceDescriptor();
        if (hasValid128D(d?.descriptor)) return Array.from(d.descriptor);
        const d2 = await faceapi
          .detectSingleFace(cropCanvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.12 }))
          .withFaceLandmarks()
          .withFaceDescriptor();
        return hasValid128D(d2?.descriptor) ? Array.from(d2.descriptor) : null;
      } catch {
        return null;
      }
    };

    const makePaddedCanvas = (flip = false, filter = '') => {
      const uc = document.createElement('canvas');
      uc.width = 224;
      uc.height = 224;
      const ctx = uc.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (filter) ctx.filter = filter;
      if (flip) {
        ctx.translate(224, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 224, 224);
      ctx.filter = 'none';
      return uc;
    };

    // Always extract horizontally flipped padded 224x224 crop (covers mirrored side-angle pose)
    const flipped = await extractFromCrop(makePaddedCanvas(true));
    if (flipped) variants.push(flipped);

    // Always extract standardized 224x224 forward crop (improves accuracy for both front-row and distant faces)
    const forwardCanvas = makePaddedCanvas(false);
    const forwardUp = await extractFromCrop(forwardCanvas);
    if (forwardUp) variants.push(forwardUp);

    // For distant/small faces (< 75px) or when landmark detection struggled, extract sharpened + gamma crops
    if (fSize < 75 || !forwardUp || !flipped) {
      const gammaCanvas = createGammaEnhancedCanvas(forwardCanvas, 0.58);
      const sharpUp = await extractFromCrop(createSharpenedCanvas(gammaCanvas));
      if (sharpUp) variants.push(sharpUp);
    }
  } catch {}
  return variants;
}

// ── Classroom recognition ──────────────────────────────────────────────────────

export async function detectClassroomFaces(
  photoParam, enrolledStudents = [], courseId = null, division = null, imageElement = null, timeSlot = null
) {
  try {

  // ── 1. DeepFace server (check availability & run Facenet512 + RetinaFace) ──
  try {
    if (photoParam instanceof File || photoParam instanceof Blob || typeof photoParam === 'string') {
      const form = new FormData();
      if (courseId) form.append('courseId', courseId);
      if (division) form.append('division', division);
      if (timeSlot) form.append('timeSlot', timeSlot);
      if (photoParam instanceof File || photoParam instanceof Blob) {
        form.append('classroomPhoto', photoParam);
      } else {
        form.append('samplePhotoUrl', photoParam);
      }
      const ctrl = new AbortController();
      const tid  = setTimeout(() => ctrl.abort(), 45000);
      try {
        const r = await api.analyzeClassroomDeepFace(form, ctrl.signal);
        if (!r?.unavailable && Array.isArray(r.detections) && r.detections.length > 0 && (r.matchedCount || 0) > 0)
          return { success: true, engine: 'DeepFace', detections: r.detections,
                   matchedCount: r.matchedCount || 0, totalFaces: r.totalFaces || r.detections.length,
                   noFaceDetected: false, message: r.message || '' };
      } finally { clearTimeout(tid); }
    }
  } catch {}

  // ── 2. Load face-api models ────────────────────────────────────────────────
  await loadFaceModels();
  await yieldToUI(); // let browser repaint the "Analyzing…" state

  // ── 3. Load source image ───────────────────────────────────────────────────
  let targetImg = imageElement;
  if (!targetImg) {
    if (photoParam instanceof File) targetImg = await loadImage(URL.createObjectURL(photoParam));
    else if (typeof photoParam === 'string') targetImg = await loadImage(photoParam);
    else if (photoParam instanceof HTMLImageElement) targetImg = photoParam;
  }
  if (!targetImg) throw new Error('Could not load classroom photo');

  const srcW = targetImg.naturalWidth  || targetImg.width  || 1200;
  const srcH = targetImg.naturalHeight || targetImg.height || 700;

  // Analysis canvas — cap at 1440px for fast inference while keeping group faces sharp
  const scale = Math.min(1.0, 1440 / Math.max(srcW, srcH));
  const cW = Math.round(srcW * scale);
  const cH = Math.round(srcH * scale);
  const canvas = document.createElement('canvas');
  canvas.width = cW; canvas.height = cH;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(targetImg, 0, 0, cW, cH);

  // ── 4. Fast Multi-pass Detection (SSD + TinyFace + Flipped + Optional Halves) ──
  const maxAllowedFaceDim = Math.round(Math.min(cW, cH) * 0.42);
  const minAllowedFaceDim = Math.max(16, Math.round(Math.min(cW, cH) * 0.013));

  const collectCandidatesFrom = async (
    srcCanvas, offsetX = 0, offsetY = 0, mirrorW = 0, minSsd = 0.28, minTiny = 0.48, useSsd = true, useTiny = true
  ) => {
    const out = [];
    const pushDet = (det, sourceMinScore) => {
      const b = getDetectorBox(det);
      if (!b) return;
      const score = getDetectorScore(det);
      if (score < sourceMinScore) return;
      const r = b.width / Math.max(1, b.height);
      if (
        b.width < minAllowedFaceDim ||
        b.height < minAllowedFaceDim ||
        b.width > maxAllowedFaceDim ||
        b.height > maxAllowedFaceDim ||
        r < 0.50 ||
        r > 1.75
      ) return;
      const rawX = mirrorW > 0 ? (mirrorW - (b.x + b.width)) : b.x;
      const yaw = estimateFaceYaw(det.landmarks);
      out.push({
        descriptor: Array.from(det.descriptor),
        isSideAngle: yaw.isSideAngle,
        yawScore: yaw.yawScore,
        detection: {
          box: {
            x: (rawX + offsetX) / scale,
            y: (b.y + offsetY) / scale,
            width: b.width / scale,
            height: b.height / scale
          },
          score
        }
      });
    };

    if (useSsd) {
      try {
        const ssd = await faceapi
          .detectAllFaces(srcCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: minSsd, maxResults: 60 }))
          .withFaceLandmarks()
          .withFaceDescriptors();
        ssd.forEach(d => pushDet(d, minSsd));
      } catch {}
    }

    if (useTiny) {
      try {
        const tiny = await faceapi
          .detectAllFaces(srcCanvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 512, scoreThreshold: minTiny }))
          .withFaceLandmarks()
          .withFaceDescriptors();
        tiny.forEach(d => pushDet(d, minTiny));
      } catch {}
    }

    return out;
  };

  // Fast full-frame SSD pass first; only run TinyFace if SSD found < 4 faces
  let candidates = await collectCandidatesFrom(canvas, 0, 0, 0, 0.28, 0.48, true, false);
  if (candidates.length < 4) {
    const tinyFull = await collectCandidatesFrom(canvas, 0, 0, 0, 0.28, 0.48, false, true);
    candidates.push(...tinyFull);
  }
  console.info(`[AI Vision] Full-frame pass: ${candidates.length} candidate(s)`);
  await yieldToUI();

  // Horizontally flipped SSD pass: catches opposite-direction side profiles without TinyFace desk false-positives
  try {
    const flipFull = document.createElement('canvas');
    flipFull.width = cW; flipFull.height = cH;
    const fctx = flipFull.getContext('2d', { willReadFrequently: true });
    fctx.translate(cW, 0); fctx.scale(-1, 1);
    fctx.drawImage(canvas, 0, 0, cW, cH);
    const flipCands = await collectCandidatesFrom(flipFull, 0, 0, cW, 0.30, 0.50, true, false);
    candidates.push(...flipCands);
    console.info(`[AI Vision] Flipped pass: +${flipCands.length} candidate(s)`);
  } catch {}
  await yieldToUI();

  // Low-light gamma-enhanced pass only when image is dim or nothing found yet
  const fullAvgLum = getAverageLuminance(canvas);
  if (fullAvgLum < 105 || candidates.length === 0) {
    const gammaFull = createGammaEnhancedCanvas(canvas, 0.55);
    const lowLightCands = await collectCandidatesFrom(gammaFull, 0, 0, 0, 0.28, 0.46, true, true);
    candidates.push(...lowLightCands);
    console.info(`[AI Vision] Low-light enhanced pass (lum=${Math.round(fullAvgLum)}): +${lowLightCands.length} candidate(s)`);
    await yieldToUI();
  }

  // Left/Right overlapping halves (SSD) for wide group photos to boost small/back-row & side-angle recall
  if (cW >= 800) {
    const overlapX = Math.round(cW * 0.14);
    const halfW = Math.round(cW / 2);
    const halves = [
      { x: 0, y: 0, w: halfW + overlapX, h: cH },
      { x: Math.max(0, halfW - overlapX), y: 0, w: cW - Math.max(0, halfW - overlapX), h: cH }
    ];
    for (const t of halves) {
      const tc = document.createElement('canvas');
      tc.width = t.w; tc.height = t.h;
      tc.getContext('2d', { willReadFrequently: true }).drawImage(canvas, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
      const tileCands = await collectCandidatesFrom(tc, t.x, t.y, 0, 0.25, 0.48, true, false);
      candidates.push(...tileCands);
      await yieldToUI();
    }
  }

  // Final low-threshold fallback on gamma-enhanced canvas if still nothing detected
  if (candidates.length === 0) {
    const gammaFallback = createGammaEnhancedCanvas(canvas, 0.55);
    const retryCands = await collectCandidatesFrom(gammaFallback, 0, 0, 0, 0.18, 0.20);
    candidates.push(...retryCands);
    console.info(`[AI Vision] Low-threshold retry: +${retryCands.length} candidate(s)`);
  }

  if (candidates.length === 0) {
    return { success: true, engine: 'AI Vision', detections: [], matchedCount: 0, totalFaces: 0,
             noFaceDetected: true, message: 'No faces detected in the photo.' };
  }

  candidates.sort((a, b) => (b.detection.score || 0) - (a.detection.score || 0));
  const rawNms = [];
  for (const cand of candidates) {
    const b   = cand.detection.box;
    const areaB = b.width * b.height;
    const bcx = b.x + b.width  / 2;
    const bcy = b.y + b.height / 2;
    const dup = rawNms.some(ex => {
      const o = ex.detection.box;
      const areaO = o.width * o.height;
      const ocx = o.x + o.width / 2;
      const ocy = o.y + o.height / 2;
      const ix    = Math.max(0, Math.min(b.x+b.width, o.x+o.width)   - Math.max(b.x, o.x));
      const iy    = Math.max(0, Math.min(b.y+b.height, o.y+o.height) - Math.max(b.y, o.y));
      const inter = ix * iy;
      const unionA = areaB + areaO - inter;
      if (unionA > 0 && inter / unionA > 0.3) return true;
      // Intersection over smaller box (eliminates shifted tile boxes & giant enclosing boxes)
      const minArea = Math.min(areaB, areaO);
      if (minArea > 0 && inter / minArea > 0.45) return true;
      // Suppress if either center falls inside the other box
      if (bcx >= o.x && bcx <= o.x+o.width && bcy >= o.y && bcy <= o.y+o.height) return true;
      if (ocx >= b.x && ocx <= b.x+b.width && ocy >= b.y && ocy <= b.y+b.height) return true;
      return false;
    });
    if (!dup) rawNms.push(cand);
  }

  // Outlier filter: drop giant false-positive boxes (> 4x median face area when >= 3 faces exist)
  let detections = rawNms;
  if (rawNms.length >= 3) {
    const areas = rawNms.map(d => d.detection.box.width * d.detection.box.height).sort((a, b) => a - b);
    const medianArea = areas[Math.floor(areas.length / 2)];
    detections = rawNms.filter(d => {
      const a = d.detection.box.width * d.detection.box.height;
      return a <= medianArea * 4.5;
    });
  }

  console.info(`[AI Vision] After NMS: ${detections.length} face(s)`);
  await yieldToUI(); // repaint before the heavy descriptor loading phase

  // ── 6. Load student descriptors (parallel) ────────────────────────────────
  const registeredCount = enrolledStudents.filter(s =>
    s?.faceRegistered === true || hasValid128D(s?.faceDescriptor) || hasValidHigh(s?.humanFaceDescriptor)
  ).length;

  const allStudentData = await Promise.all(
    enrolledStudents.map(async stu => ({
      student:    stu,
      descs128:   await getStudentDescriptors(stu),
      humanDescs: await getStudentHumanDescriptors(stu)
    }))
  );

  // Students who have usable 128D descriptors
  const matchable = allStudentData.filter(e => e.descs128 && e.descs128.length > 0);
  console.info(`[AI Vision] Matchable students: ${matchable.length} / ${enrolledStudents.length}`);
  await yieldToUI(); // repaint before matching phase

  if (matchable.length === 0) {
    // No stored descriptors at all — return faces as unrecognized
    const results = detections.map((det, idx) => ({
      faceIndex: idx,
      box: roundBox(det.detection.box),
      descriptor: det.descriptor,
      isMatch: false, student: null, confidence: 0
    }));
    return { success: true, engine: 'AI Vision', detections: results,
             matchedCount: 0, totalFaces: results.length,
             registeredProfileCount: registeredCount,
             enrolledProfileCount: enrolledStudents.length, noFaceDetected: false };
  }

  // ── 7. Match faces to students ────────────────────────────────────────────
  //
  // Thresholds (Euclidean distance on 128D face-api embeddings):
  //   ≤ 0.50 → confident match (face-api EER is ~0.46 on LFW)
  //   ≤ 0.58 → weak match for small or partially-occluded faces
  //
  // Students who enrolled with Human (1024D) but have no 128D descriptor
  // are matched via their stored humanDescriptor re-projected through the
  // 128D student path — if getStudentDescriptors re-extracted from profileImage
  // that covers them. If not, they appear as "unrecognized" until they re-enroll.

  const allPairs = [];

  // Stage 1 (fast, 0 extra TF calls): score primary descriptors first so clear frontal faces
  // don't waste time running flipped/upscaled crop inference.
  const confidentStage1Faces = new Set();
  for (let i = 0; i < detections.length; i++) {
    const det = detections[i];
    if ((det.detection.score || 0) < 0.25) continue;
    const fSize = Math.min(det.detection.box.width, det.detection.box.height);
    if (fSize < 16 || det.isSideAngle) continue;

    let bestD = Infinity;
    let secondD = Infinity;
    for (const e of matchable) {
      if (e.student?.faceRegistered === false) continue;
      const d = bestEuclideanDist(det.descriptor, e.descs128);
      if (d < bestD) { secondD = bestD; bestD = d; }
      else if (d < secondD) { secondD = d; }
    }
    if (bestD <= 0.44 && bestD + 0.045 < secondD) {
      confidentStage1Faces.add(i);
    }
  }

  // Stage 2: Extract padded/flipped/upscaled probe descriptors ONLY for faces that need it
  // (side-angle, small/distant, or not yet confidently matched in Stage 1).
  const probeVariantsList = await Promise.all(detections.map(async (det, idx) => {
    if (confidentStage1Faces.has(idx)) return [];
    if (idx > 0) await yieldToUI();
    const box = det.detection.box;
    const fSize = Math.min(box.width, box.height);
    if (fSize < 16) return [];
    return extractProbeVariants(canvas, box, scale, det.isSideAngle, fSize);
  }));

  for (let i = 0; i < detections.length; i++) {
    const det    = detections[i];
    if ((det.detection.score || 0) < 0.25) continue;
    const probes = [det.descriptor, ...probeVariantsList[i]];
    const box    = det.detection.box;
    const fSize  = Math.min(box.width, box.height);
    if (fSize < 16) continue;

    // Precision-first thresholds: never force wrong-person matches on steep side profiles;
    // uncertain faces stay "? Unrecognized Face" so teacher can click-to-tag & learn them once.
    const baseThreshold = fSize < 45 ? 0.47 : 0.51;
    const isClearFace = (det.detection.score || 0) >= 0.45 && fSize >= 40;
    const threshold = det.isSideAngle && isClearFace
      ? Math.min(0.53, baseThreshold + 0.02)
      : baseThreshold;
    const logCands  = [];

    for (const e of matchable) {
      if (e.student?.faceRegistered === false) continue;
      // Best distance across all probe variants (forward, flipped, padded/upscaled) vs all 5-angle student variants
      let dist = Infinity;
      let closeHits = 0;
      for (const probe of probes) {
        for (const ref of e.descs128) {
          const d = calculateEuclideanDistance(probe, ref);
          if (d < dist) dist = d;
          if (d <= threshold) closeHits++;
        }
      }
      if (Number.isFinite(dist)) {
        // Multi-variant consensus bonus: when multiple angle/probe variants agree,
        // give a small tie-breaker boost (up to -0.025) so multi-angle matches win cleanly.
        const consensusDist = Math.max(0, dist - 0.008 * Math.min(3, Math.max(0, closeHits - 1)));
        logCands.push({ name: e.student.name, dist, consensusDist });
        if (dist <= threshold)
          allPairs.push({ faceIndex: i, student: e.student, dist: consensusDist, rawDist: dist, threshold });
      }
    }

    logCands.sort((a, b) => a.consensusDist - b.consensusDist);
    console.info(
      `[AI Vision] Face ${i} (${Math.round(fSize)}px${det.isSideAngle ? ', side-angle' : ''}) threshold=${threshold}:`,
      logCands.slice(0, 3).map(c => `${c.name}=${c.dist.toFixed(3)}`).join(', ') || 'no candidates'
    );
  }

  allPairs.sort((a, b) => a.dist - b.dist);

  // Group by face for ambiguity check
  const byFace = new Map();
  for (const p of allPairs) {
    if (!byFace.has(p.faceIndex)) byFace.set(p.faceIndex, []);
    byFace.get(p.faceIndex).push(p);
  }

  const assignedFaces = new Set();
  const matchedIds    = new Set();
  const assignments   = new Array(detections.length).fill(null);

  const assignMatch = (p) => {
    const sid = p.student._id?.toString() || p.student.usn;
    assignedFaces.add(p.faceIndex);
    matchedIds.add(sid);
    const fSize = Math.min(detections[p.faceIndex].detection.box.width, detections[p.faceIndex].detection.box.height);
    const rawD = p.rawDist ?? p.dist;
    const conf = Math.max(0, Math.min(99.5,
      Math.round((99.5 * (1 - (rawD / p.threshold) * 0.14) - (fSize < 75 ? 2 : 0)) * 10) / 10
    ));
    assignments[p.faceIndex] = { student: p.student, confidence: conf };
  };

  // Pass 1: Strict 1:1 assignment with ambiguity guard across all candidates
  for (const p of allPairs) {
    const sid = p.student._id?.toString() || p.student.usn;
    if (assignedFaces.has(p.faceIndex) || matchedIds.has(sid)) continue;

    const facePairs = byFace.get(p.faceIndex) || [];
    const runnerUp  = facePairs.find(x => (x.student._id?.toString() || x.student.usn) !== sid);
    const fBox      = detections[p.faceIndex]?.detection?.box;
    const fMinDim   = fBox ? Math.min(fBox.width, fBox.height) : 60;
    const margin    = fMinDim < 45 ? 0.06 : (p.dist <= 0.43 ? 0.035 : 0.05);
    if (runnerUp && p.dist + margin >= runnerUp.dist) continue;

    assignMatch(p);
  }

  // Pass 2: Re-evaluate remaining unmatched faces against ONLY remaining unmatched students
  // only for very confident matches (dist <= 0.46) so borderline guesses are not forced.
  for (const p of allPairs) {
    if ((p.rawDist ?? p.dist) > 0.46) continue;
    const sid = p.student._id?.toString() || p.student.usn;
    if (assignedFaces.has(p.faceIndex) || matchedIds.has(sid)) continue;

    const facePairs = (byFace.get(p.faceIndex) || []).filter(x => {
      const xSid = x.student._id?.toString() || x.student.usn;
      return !matchedIds.has(xSid);
    });
    const bestRemaining = facePairs[0];
    if (!bestRemaining || (bestRemaining.student._id?.toString() || bestRemaining.student.usn) !== sid) continue;

    const runnerUp = facePairs.find(x => (x.student._id?.toString() || x.student.usn) !== sid);
    const margin   = 0.04;
    if (runnerUp && p.dist + margin >= runnerUp.dist) continue;

    assignMatch(p);
  }

  // ── 8. Build result ───────────────────────────────────────────────────────
  const results = detections.map((det, idx) => {
    const hit = assignments[idx];
    return {
      faceIndex: idx,
      box: roundBox(det.detection.box),
      descriptor: det.descriptor,
      isMatch:    Boolean(hit),
      student:    hit ? hit.student : null,
      confidence: hit ? hit.confidence : 0
    };
  });

  console.info(`[AI Vision] ✓ ${matchedIds.size} matched / ${detections.length} faces / ${registeredCount} enrolled`);

  return {
    success: true, engine: 'AI Vision',
    detections:            results,
    matchedCount:          matchedIds.size,
    totalFaces:            results.length,
    registeredProfileCount: registeredCount,
    enrolledProfileCount:   enrolledStudents.length,
    noFaceDetected:         false
  };

  } catch (err) {
    console.error('[AI Vision] detectClassroomFaces error:', err);
    return { success: false, engine: 'AI Vision', detections: [], matchedCount: 0, totalFaces: 0,
             noFaceDetected: true, message: err?.message || 'Face scan could not run.' };
  }
}

function roundBox(b) {
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
}

// Extract multiple augmented 128D descriptors from a face region in an image.
// Returns an array of descriptors (up to 3 variants) for richer learning.
// Called after a teacher manually corrects attendance.
export async function extractDescriptorFromRegion(imageElement, box) {
  try {
    await loadFaceModels();
    const iw  = imageElement.naturalWidth  || imageElement.width  || 800;
    const ih  = imageElement.naturalHeight || imageElement.height || 600;

    // Crop with 25% padding and upscale to 224×224
    const pad = 0.25;
    const sx  = Math.max(0, Math.floor(box.x - box.width  * pad));
    const sy  = Math.max(0, Math.floor(box.y - box.height * pad));
    const sw  = Math.min(iw - sx, Math.ceil(box.width  * (1 + 2 * pad)));
    const sh  = Math.min(ih - sy, Math.ceil(box.height * (1 + 2 * pad)));

    const makeCrop = (filter = '') => {
      const c = document.createElement('canvas');
      c.width = 224; c.height = 224;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      if (filter) { ctx.filter = filter; }
      ctx.drawImage(imageElement, sx, sy, sw, sh, 0, 0, 224, 224);
      ctx.filter = 'none';
      return c;
    };

    const tryDescriptor = async (canvas) => {
      const d = await faceapi
        .detectSingleFace(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.1, maxResults: 1 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      if (hasValid128D(d?.descriptor)) return Array.from(d.descriptor);
      const d2 = await faceapi
        .detectSingleFace(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.1 }))
        .withFaceLandmarks()
        .withFaceDescriptor();
      return hasValid128D(d2?.descriptor) ? Array.from(d2.descriptor) : null;
    };

    const results = [];

    // 1. Original crop
    const orig = await tryDescriptor(makeCrop());
    if (orig) results.push(orig);

    // 2. Horizontal flip (covers side-angle poses)
    try {
      const fc = document.createElement('canvas'); fc.width = 224; fc.height = 224;
      const fctx = fc.getContext('2d', { willReadFrequently: true });
      fctx.translate(224, 0); fctx.scale(-1, 1);
      fctx.drawImage(imageElement, sx, sy, sw, sh, 0, 0, 224, 224);
      const flipped = await tryDescriptor(fc);
      if (flipped && (!orig || bestEuclid(flipped, results) > 0.05)) results.push(flipped);
      // Slight contrast/shadow normalization (covers side-lit faces)
      const cc = document.createElement('canvas'); cc.width = iw; cc.height = ih;
      const cctx = cc.getContext('2d', { willReadFrequently: true });
      cctx.filter = 'brightness(0.92) contrast(1.15)'; cctx.drawImage(img, 0, 0, iw, ih);
      cctx.filter = 'none';
      await tryAdd(cc);

    } catch {}

    // 3. Brightness boost (covers dim classroom lighting)
    try {
      const bright = await tryDescriptor(makeCrop('brightness(1.2) contrast(1.1)'));
      if (bright && bestEuclid(bright, results) > 0.05) results.push(bright);
      // Slight contrast/shadow normalization (covers side-lit faces)
      const cc = document.createElement('canvas'); cc.width = iw; cc.height = ih;
      const cctx = cc.getContext('2d', { willReadFrequently: true });
      cctx.filter = 'brightness(0.92) contrast(1.15)'; cctx.drawImage(img, 0, 0, iw, ih);
      cctx.filter = 'none';
      await tryAdd(cc);

    } catch {}

    return results.length > 0 ? results : null;
  } catch (err) {
    console.warn('[AI Vision] extractDescriptorFromRegion failed:', err.message);
    return null;
  }
}

// Helper: smallest Euclidean distance from vec to any in list
function bestEuclid(vec, list) {
  let best = Infinity;
  for (const v of list) { const d = calculateEuclideanDistance(vec, v); if (d < best) best = d; }
  return best;
}

// Invalidate cached descriptors for a specific student so the next scan
// re-fetches their updated variants from the server.
export function invalidateStudentCache(studentId) {
  for (const key of studentDescriptorCache.keys()) {
    if (key.startsWith(studentId + ':')) studentDescriptorCache.delete(key);
  }
  for (const key of studentHumanDescriptorCache.keys()) {
    if (key.startsWith(studentId + ':')) studentHumanDescriptorCache.delete(key);
  }
}

// ── Canvas drawing ─────────────────────────────────────────────────────────────

export function drawClassroomCanvas(canvas, image, detections) {
  if (!canvas || !image) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  canvas.width  = image.naturalWidth  || image.width  || 1200;
  canvas.height = image.naturalHeight || image.height || 700;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  if (!detections || detections.length === 0) {
    const text = '⚠️ No faces detected — 0 students marked present';
    const fs   = Math.max(14, Math.round(canvas.width / 50));
    ctx.font   = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(text).width;
    const bh = fs * 2.2, bx = (canvas.width - tw - 30) / 2, by = Math.round(canvas.height * 0.08);
    ctx.fillStyle = 'rgba(7,27,52,0.92)'; ctx.fillRect(bx, by, tw+30, bh);
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.strokeRect(bx, by, tw+30, bh);
    ctx.fillStyle = '#fde68a'; ctx.fillText(text, bx+15, by+bh-fs*0.7);
    return;
  }

  detections.forEach((item, idx) => {
    const { box, isMatch, student, confidence } = item;
    const matched = Boolean(isMatch && student);
    const lw = Math.max(3, Math.round(canvas.width / 320));

    let bx = Math.round(box?.x || 0), by = Math.round(box?.y || 0);
    let bw = Math.round(box?.width || 0), bh = Math.round(box?.height || 0);
    if (bw <= 0 || bh <= 0) {
      bw = Math.round(canvas.width * 0.44); bh = Math.round(bw * 1.18);
      bx = Math.round((canvas.width - bw) / 2); by = Math.round(canvas.height * 0.10);
    }

    ctx.lineWidth   = lw;
    ctx.strokeStyle = matched ? '#00C49F' : '#f59e0b';
    ctx.shadowColor = matched ? 'rgba(0,196,159,0.6)' : 'rgba(245,158,11,0.6)';
    ctx.shadowBlur  = 8;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.shadowBlur  = 0;

    // Corner accents
    const cs = Math.min(20, Math.round(bw / 4));
    ctx.lineWidth   = lw + 1.5;
    ctx.strokeStyle = matched ? '#38bdf8' : '#fbbf24';
    [[bx,by+cs,bx,by,bx+cs,by],[bx+bw-cs,by,bx+bw,by,bx+bw,by+cs],
     [bx,by+bh-cs,bx,by+bh,bx+cs,by+bh],[bx+bw-cs,by+bh,bx+bw,by+bh,bx+bw,by+bh-cs]]
      .forEach(([x1,y1,x2,y2,x3,y3]) => {
        ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.lineTo(x3,y3); ctx.stroke();
      });

    const label = matched
      ? `✓ ${student.usn || `#${idx+1}`} | ${student.name || ''} (${Number(confidence).toFixed(1)}%)`
      : `? Unrecognized Face`;
    const fs = Math.max(13, Math.round(canvas.width / 65));
    ctx.font = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(label).width;
    const lh = Math.max(24, Math.round(fs * 1.55));
    const ly = Math.max(4, by - lh - 4);
    ctx.fillStyle = matched ? 'rgba(7,27,52,0.94)' : 'rgba(30,20,10,0.92)';
    ctx.fillRect(bx, ly, tw+18, lh);
    ctx.strokeStyle = matched ? '#00C49F' : '#f59e0b';
    ctx.lineWidth = 1.5; ctx.strokeRect(bx, ly, tw+18, lh);
    ctx.fillStyle = matched ? '#67e8f9' : '#fef08a';
    ctx.fillText(label, bx+9, ly+lh-7);
  });
}
