import { Human } from '@vladmandic/human';
import { api } from '../services/api';

/**
 * MetricsEdu Real-Time Face Vision Utilities
 * Primary engine: @vladmandic/human (512D+ faceres embeddings, WebGL-accelerated)
 * Fallback engine: @vladmandic/face-api (128D TinyFaceDetector + SsdMobilenetv1)
 * Server engine: DeepFace Python REST API (Facenet512, offline-safe)
 */

// ─── Singleton state ──────────────────────────────────────────────────────────
let modelsLoadPromise = null;
let humanInstance = null;
let humanLoadPromise = null;
let faceapi = null;

// LRU descriptor caches — keyed by studentId:profileImageUrl:variantCount
const studentDescriptorCache = new Map();
const studentHumanDescriptorCache = new Map();
const MAX_CACHE = 120;

function setCache(map, key, value) {
  if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
  map.set(key, value);
}

// ─── Utility helpers ──────────────────────────────────────────────────────────

function hasValid128D(value) {
  if (!Array.isArray(value) && !(value instanceof Float32Array)) return false;
  if (value.length !== 128) return false;
  let total = 0;
  for (const v of value) {
    if (!Number.isFinite(v)) return false;
    total += Math.abs(v);
  }
  return total > 0.001;
}

function hasValid512D(value) {
  if (!Array.isArray(value) && !(value instanceof Float32Array)) return false;
  if (value.length < 512) return false;
  let total = 0;
  for (const v of value) {
    if (!Number.isFinite(v)) return false;
    total += Math.abs(v);
  }
  return total > 0.001;
}

// L2-normalize in place into a plain Array. Skips if already unit-length.
function l2Normalize(vec) {
  if (!vec || vec.length === 0) return [];
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm < 1e-9) return Array.from(vec);
  if (Math.abs(norm - 1.0) < 1e-4) return Array.isArray(vec) ? vec : Array.from(vec);
  const out = new Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

// Cosine similarity on raw (not pre-normalized) vectors — always normalizes here.
function cosineSim(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na  += a[i] * a[i];
    nb  += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return -1;
  return Math.max(-1, Math.min(1, dot / (Math.sqrt(na) * Math.sqrt(nb))));
}

export function calculateEuclideanDistance(d1, d2) {
  if (!d1 || !d2 || d1.length !== d2.length) return Infinity;
  let s = 0;
  for (let i = 0; i < d1.length; i++) { const d = d1[i] - d2[i]; s += d * d; }
  return Math.sqrt(s);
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

function getHumanFaces(result) {
  return Array.isArray(result?.face) ? result.face : [];
}

// ─── Model loading ────────────────────────────────────────────────────────────

export async function loadFaceModels() {
  if (modelsLoadPromise) return modelsLoadPromise;
  modelsLoadPromise = (async () => {
    if (!faceapi) faceapi = await import('@vladmandic/face-api');
    try {
      if (faceapi.tf) { await faceapi.tf.setBackend('cpu'); await faceapi.tf.ready(); }
    } catch {}
    const MODEL_URL = '/models';
    try {
      await Promise.race([
        Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]),
        new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 20000))
      ]);
    } catch {
      const CDN = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(CDN),
        faceapi.nets.faceLandmark68Net.loadFromUri(CDN),
        faceapi.nets.faceRecognitionNet.loadFromUri(CDN)
      ]);
    }
    try {
      await Promise.race([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
        new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 8000))
      ]);
    } catch {}
  })().catch(err => { modelsLoadPromise = null; throw err; });
  return modelsLoadPromise;
}

export async function loadHumanFaceEngine() {
  if (humanInstance) return humanInstance;
  if (humanLoadPromise) return humanLoadPromise;
  humanLoadPromise = (async () => {
    if (!Human) throw new Error('Human class not found');
    // Try WebGL first (GPU-accelerated), fall back to CPU
    for (const backend of ['webgl', 'cpu']) {
      try {
        const cfg = {
          backend,
          modelBasePath: '/models/human',
          // Disable filter equalization — it's expensive and can hurt embedding quality
          filter: { enabled: false },
          face: {
            enabled: true,
            detector:    { rotation: false, return: true, maxDetected: 50, minConfidence: 0.3 },
            mesh:        { enabled: false },   // mesh adds ~200ms and we don't use it
            iris:        { enabled: false },
            description: { enabled: true },    // this produces the face embedding
            emotion:     { enabled: false },
            antispoof:   { enabled: false },
            liveness:    { enabled: false }
          },
          body: { enabled: false }, hand: { enabled: false },
          object: { enabled: false }, gesture: { enabled: false }
        };
        const inst = new Human(cfg);
        await inst.init();
        await inst.load();
        // Skip warmup — it adds 1–2s and isn't required for correctness
        console.info(`[AI Vision] Human ready — backend: ${backend}`);
        humanInstance = inst;
        return humanInstance;
      } catch (err) {
        console.warn(`[AI Vision] Human backend '${backend}' failed:`, err.message);
      }
    }
    throw new Error('Human engine could not start on any backend');
  })().catch(err => { humanLoadPromise = null; humanInstance = null; throw err; });
  return humanLoadPromise;
}

// ─── Enrollment: single-face detection ───────────────────────────────────────

export async function detectStudentFace(imageOrVideoElement) {
  try {
    let el = imageOrVideoElement;
    if (typeof imageOrVideoElement === 'string') {
      el = new Image();
      el.crossOrigin = 'anonymous';
      el.src = imageOrVideoElement;
      await new Promise((res, rej) => { el.onload = res; el.onerror = rej; });
    }

    // ── Human engine (primary) ────────────────────────────────────────────
    try {
      const human = await loadHumanFaceEngine();
      const result = await human.detect(el);
      const faces = getHumanFaces(result);
      const face = faces.find(f => hasValid512D(f.embedding)) || faces[0];
      if (hasValid512D(face?.embedding)) {
        const primary = Array.from(face.embedding);
        const variants = [primary];

        // Flip augmentation — capture slight pose variation
        const w = el.naturalWidth || el.width || 224;
        const h = el.naturalHeight || el.height || 224;
        try {
          const fc = document.createElement('canvas');
          fc.width = w; fc.height = h;
          const fctx = fc.getContext('2d', { willReadFrequently: true });
          fctx.translate(w, 0); fctx.scale(-1, 1); fctx.drawImage(el, 0, 0, w, h);
          const fr = await human.detect(fc);
          const ff = getHumanFaces(fr)[0];
          if (hasValid512D(ff?.embedding)) variants.push(Array.from(ff.embedding));
        } catch {}

        return {
          success: true, engine: 'Human Vision',
          descriptor: primary, descriptorVariants: [],
          humanDescriptor: primary, humanDescriptorVariants: variants,
          box: { x: 0, y: 0, width: w, height: h }, score: 98
        };
      }
    } catch (humanErr) {
      console.warn('[AI Vision] Human enrollment failed:', humanErr.message);
    }

    // ── face-api fallback (128D) ───────────────────────────────────────────
    await loadFaceModels();
    const det = await faceapi
      .detectSingleFace(el, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.20 }))
      .withFaceLandmarks(false)
      .withFaceDescriptor();
    if (!det) return null;

    const descriptor = Array.from(det.descriptor);
    const variants = [descriptor];
    // Flip variant
    try {
      const w = el.naturalWidth || el.width || 224;
      const h = el.naturalHeight || el.height || 224;
      const fc = document.createElement('canvas');
      fc.width = w; fc.height = h;
      const fctx = fc.getContext('2d', { willReadFrequently: true });
      fctx.translate(w, 0); fctx.scale(-1, 1); fctx.drawImage(el, 0, 0, w, h);
      const fd = await faceapi
        .detectSingleFace(fc, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.20 }))
        .withFaceLandmarks(false).withFaceDescriptor();
      if (fd?.descriptor?.length === 128) variants.push(Array.from(fd.descriptor));
    } catch {}

    return {
      success: true, engine: 'face-api',
      descriptor, descriptorVariants: variants,
      humanDescriptor: null, humanDescriptorVariants: [],
      box: {
        x: Math.round(det.detection.box.x), y: Math.round(det.detection.box.y),
        width: Math.round(det.detection.box.width), height: Math.round(det.detection.box.height)
      },
      score: Math.round((det.detection.score || 0.9) * 100)
    };
  } catch (err) {
    console.error('[AI Vision] detectStudentFace error:', err);
    return null;
  }
}

// ─── Student descriptor loaders (cached) ─────────────────────────────────────

// Returns stored 128D descriptors for a student (face-api path)
async function getStudentDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const key = `${sid}:${student.profileImage || ''}:${(student.faceDescriptorVariants || []).length}`;
  if (studentDescriptorCache.has(key)) return studentDescriptorCache.get(key);

  if (student.faceRegistered === false) { setCache(studentDescriptorCache, key, null); return null; }

  const descs = [];
  if (hasValid128D(student.faceDescriptor)) descs.push(Array.from(student.faceDescriptor));
  for (const v of (student.faceDescriptorVariants || [])) {
    if (hasValid128D(v) && !descs.some(e => calculateEuclideanDistance(e, v) < 0.001))
      descs.push(Array.from(v));
  }

  // Only attempt re-extraction from profile image if no stored descriptors exist
  // (avoids running face-api on every student's photo at recognition time)
  if (descs.length === 0 && student.profileImage && !student.profileImage.includes('logo.jpg')) {
    try {
      if (!faceapi) await loadFaceModels();
      let img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = student.profileImage;
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('timeout')), 6000);
        img.onload = () => { clearTimeout(t); res(); };
        img.onerror = async () => {
          clearTimeout(t);
          try {
            const blob = await (await fetch(student.profileImage)).blob();
            const url = URL.createObjectURL(blob);
            img = new Image(); img.src = url;
            await new Promise((r2, j2) => {
              const t2 = setTimeout(() => j2(new Error('timeout')), 6000);
              img.onload = () => { clearTimeout(t2); r2(); };
              img.onerror = () => { clearTimeout(t2); j2(new Error('decode failed')); };
            });
            URL.revokeObjectURL(url);
            res();
          } catch (e) { rej(e); }
        };
      });
      const d = await faceapi
        .detectSingleFace(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.20 }))
        .withFaceLandmarks(false).withFaceDescriptor();
      if (hasValid128D(d?.descriptor)) descs.push(Array.from(d.descriptor));
    } catch {}
  }

  const result = descs.length > 0 ? descs : null;
  setCache(studentDescriptorCache, key, result);
  return result;
}

// Returns stored 512D+ Human descriptors for a student
async function getStudentHumanDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const key = `${sid}:${student.profileImage || ''}:${(student.humanFaceDescriptorVariants || []).length}`;
  if (studentHumanDescriptorCache.has(key)) return studentHumanDescriptorCache.get(key);

  const descs = [];
  if (hasValid512D(student.humanFaceDescriptor))
    descs.push(Array.from(student.humanFaceDescriptor));
  for (const v of (student.humanFaceDescriptorVariants || [])) {
    if (hasValid512D(v) && !descs.some(e => calculateEuclideanDistance(e, v) < 0.001))
      descs.push(Array.from(v));
  }

  // Only run Human on the profile image if no stored Human descriptor exists at all
  if (descs.length === 0 && student.profileImage && !student.profileImage.includes('logo.jpg')) {
    try {
      const human = await loadHumanFaceEngine();
      let img = new Image(); img.crossOrigin = 'anonymous'; img.src = student.profileImage;
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('timeout')), 8000);
        img.onload = () => { clearTimeout(t); res(); };
        img.onerror = () => { clearTimeout(t); rej(new Error('load failed')); };
      });
      const r = await human.detect(img);
      for (const f of getHumanFaces(r))
        if (hasValid512D(f.embedding)) descs.push(Array.from(f.embedding));
    } catch {}
  }

  const result = descs.length > 0 ? descs : null;
  setCache(studentHumanDescriptorCache, key, result);
  return result;
}

// ─── Matching helpers ─────────────────────────────────────────────────────────

/**
 * Best cosine distance between a detected embedding and all stored variants for one student.
 * Lower = more similar. Uses raw vectors — cosineSim() normalizes internally.
 */
function bestCosineDist(detected, storedVariants) {
  let best = Infinity;
  for (const ref of storedVariants) {
    const dist = 1 - cosineSim(detected, ref);
    if (dist < best) best = dist;
  }
  return best;
}

function bestEuclideanDist(detected, storedVariants) {
  let best = Infinity;
  for (const ref of storedVariants) {
    const d = calculateEuclideanDistance(detected, ref);
    if (d < best) best = d;
  }
  return best;
}

// ─── Classroom recognition ────────────────────────────────────────────────────

export async function detectClassroomFaces(
  photoParam,
  enrolledStudents = [],
  courseId = null,
  division = null,
  imageElement = null,
  timeSlot = null
) {
  try {

  // ── 1. Try DeepFace server (3s timeout — it's usually offline) ────────────
  try {
    if (photoParam instanceof File || photoParam instanceof Blob) {
      const form = new FormData();
      if (courseId)  form.append('courseId',  courseId);
      if (division)  form.append('division',  division);
      if (timeSlot)  form.append('timeSlot',  timeSlot);
      form.append('classroomPhoto', photoParam);
      const ctrl = new AbortController();
      const tid  = setTimeout(() => ctrl.abort(), 3000);
      try {
        const r = await api.analyzeClassroomDeepFace(form, ctrl.signal);
        if (!r?.unavailable && Array.isArray(r.detections) &&
            r.detections.length > 0 && (r.matchedCount || 0) > 0) {
          return {
            success: true, engine: 'DeepFace',
            detections: r.detections,
            matchedCount: r.matchedCount || 0,
            totalFaces: r.totalFaces || r.detections.length,
            noFaceDetected: false, message: r.message || ''
          };
        }
      } finally { clearTimeout(tid); }
    }
  } catch {}

  // ── 2. Load image ─────────────────────────────────────────────────────────
  let targetImg = imageElement;
  if (!targetImg) {
    targetImg = new Image();
    targetImg.crossOrigin = 'anonymous';
    if (photoParam instanceof File) targetImg.src = URL.createObjectURL(photoParam);
    else if (typeof photoParam === 'string') targetImg.src = photoParam;
    else if (photoParam instanceof HTMLImageElement) { targetImg = photoParam; }
    if (!targetImg.complete) {
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('Photo load timed out')), 15000);
        targetImg.onload = () => { clearTimeout(t); res(); };
        targetImg.onerror = () => { clearTimeout(t); rej(new Error('Photo could not be loaded')); };
      });
    }
  }

  const srcW = targetImg.naturalWidth  || targetImg.width  || 1200;
  const srcH = targetImg.naturalHeight || targetImg.height || 700;

  // Cap analysis canvas at 1200px wide to keep Human fast.
  // Human works well at native resolution — upscaling hurts more than it helps.
  const maxDim = 1200;
  const scale  = Math.min(1, maxDim / Math.max(srcW, srcH));
  const canvasW = Math.round(srcW * scale);
  const canvasH = Math.round(srcH * scale);

  const canvas = document.createElement('canvas');
  canvas.width = canvasW; canvas.height = canvasH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(targetImg, 0, 0, canvasW, canvasH);

  // ── 3. Face detection ─────────────────────────────────────────────────────
  let rawDetections = [];

  // Human — primary, produces 512D embedding per face in one pass
  try {
    const human = await loadHumanFaceEngine();
    const result = await human.detect(canvas);
    for (const face of getHumanFaces(result)) {
      // face.box is [x,y,width,height] array in Human v3
      let box;
      if (Array.isArray(face?.box) && face.box.length >= 4) {
        box = { x: Number(face.box[0]), y: Number(face.box[1]), width: Number(face.box[2]), height: Number(face.box[3]) };
      } else {
        box = getDetectorBox(face);
      }
      if (!box || box.width < 24 || box.height < 24) continue;
      // Scale box back to source image coordinates
      rawDetections.push({
        humanDescriptor: hasValid512D(face.embedding) ? Array.from(face.embedding) : null,
        detection: {
          box: {
            x: box.x / scale, y: box.y / scale,
            width: box.width / scale, height: box.height / scale
          },
          score: Number(face.boxScore || face.faceScore || face.score || 0.8)
        }
      });
    }
    if (rawDetections.length > 0)
      console.info(`[AI Vision] Human: ${rawDetections.length} face(s) detected`);
  } catch (err) {
    console.warn('[AI Vision] Human classroom detection failed:', err.message);
  }

  // face-api fallback — only runs when Human finds nothing
  if (rawDetections.length === 0) {
    try {
      await loadFaceModels();
      // Single TinyFace pass at 416 — fast and accurate enough for most photos
      const tiny = await faceapi
        .detectAllFaces(canvas, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 }));
      for (const det of tiny || []) {
        const box = getDetectorBox(det);
        if (box) rawDetections.push({
          humanDescriptor: null,
          detection: { box: { x: box.x/scale, y: box.y/scale, width: box.width/scale, height: box.height/scale }, score: getDetectorScore(det) }
        });
      }
      // SSD fallback if TinyFace missed everyone
      if (rawDetections.length === 0) {
        const ssd = await faceapi
          .detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3, maxResults: 100 }));
        for (const det of ssd || []) {
          const box = getDetectorBox(det);
          if (box) rawDetections.push({
            humanDescriptor: null,
            detection: { box: { x: box.x/scale, y: box.y/scale, width: box.width/scale, height: box.height/scale }, score: getDetectorScore(det) }
          });
        }
      }
      console.info(`[AI Vision] face-api fallback: ${rawDetections.length} face(s)`);
    } catch (err) {
      console.warn('[AI Vision] face-api fallback failed:', err.message);
    }
  }

  // ── 4. Filter: remove implausible boxes ──────────────────────────────────
  const filtered = rawDetections.filter(d => {
    const b = d.detection?.box;
    if (!b) return false;
    const ratio = b.width / Math.max(1, b.height);
    return b.width >= 18 && b.height >= 18 && ratio >= 0.35 && ratio <= 1.80
      && b.width < srcW * 0.80 && b.height < srcH * 0.80;
  });

  // ── 5. IoU NMS (threshold 0.35) ───────────────────────────────────────────
  filtered.sort((a, b) => (b.detection.score || 0) - (a.detection.score || 0));
  const detections = [];
  for (const cand of filtered) {
    const b = cand.detection.box;
    const dup = detections.some(ex => {
      const o = ex.detection.box;
      const ix = Math.max(0, Math.min(b.x+b.width, o.x+o.width) - Math.max(b.x, o.x));
      const iy = Math.max(0, Math.min(b.y+b.height, o.y+o.height) - Math.max(b.y, o.y));
      const inter = ix * iy;
      const union = b.width*b.height + o.width*o.height - inter;
      return union > 0 && inter/union > 0.35;
    });
    if (!dup) detections.push(cand);
  }

  if (detections.length === 0) {
    return { success: true, engine: 'AI Vision', detections: [], matchedCount: 0, totalFaces: 0, noFaceDetected: true, message: 'No faces detected.' };
  }

  // ── 6. Load all student descriptors in parallel ───────────────────────────
  const registeredCount = enrolledStudents.filter(s =>
    s?.faceRegistered === true || hasValid128D(s?.faceDescriptor) || hasValid512D(s?.humanFaceDescriptor)
  ).length;

  // Determine which path to use: Human if ANY face has a 512D embedding,
  // otherwise fall back to face-api 128D.
  const hasHumanFaces = detections.some(d => hasValid512D(d.humanDescriptor));

  let studentEntries = [];
  if (hasHumanFaces) {
    // Load 512D descriptors for all students in parallel
    studentEntries = await Promise.all(
      enrolledStudents.map(async stu => ({
        student: stu,
        humanDescs: await getStudentHumanDescriptors(stu)
      }))
    );
    studentEntries = studentEntries.filter(e => e.humanDescs && e.humanDescs.length > 0);
    console.info(`[AI Vision] Human path: ${studentEntries.length} students with 512D descriptors`);
  } else {
    // Load 128D descriptors for all students in parallel
    studentEntries = await Promise.all(
      enrolledStudents.map(async stu => ({
        student: stu,
        descs128: await getStudentDescriptors(stu)
      }))
    );
    studentEntries = studentEntries.filter(e => e.descs128 && e.descs128.length > 0);
    console.info(`[AI Vision] face-api path: ${studentEntries.length} students with 128D descriptors`);
  }

  // ── 7. Biometric matching ─────────────────────────────────────────────────
  //
  // Human faceres cosine-distance thresholds (empirically verified on faceres model):
  //   dist < 0.40  → strong match  (similarity > 0.60)
  //   dist < 0.50  → weak match    (similarity > 0.50) — used for small/distant faces
  //
  // face-api 128D Euclidean thresholds (from original FaceNet paper, LFW benchmark):
  //   dist < 0.55  → strong match
  //   dist < 0.62  → weak match for small faces
  //
  // Ambiguity margin: best candidate must beat second-best by this gap,
  // otherwise the face is too ambiguous to assign to anyone.

  const allPairs = [];
  for (let i = 0; i < detections.length; i++) {
    const det = detections[i];
    const box = det.detection.box;
    const faceSize = Math.min(box.width, box.height);
    if (faceSize < 40) continue; // too small to identify

    if (hasHumanFaces && hasValid512D(det.humanDescriptor)) {
      // Human cosine-distance path
      const threshold = faceSize < 100 ? 0.50 : 0.40;
      for (const entry of studentEntries) {
        if (entry.student?.faceRegistered === false) continue;
        const dist = bestCosineDist(det.humanDescriptor, entry.humanDescs);
        if (dist <= threshold) allPairs.push({ faceIndex: i, student: entry.student, dist, threshold, engine: 'human' });
      }
    } else if (!hasHumanFaces) {
      // face-api Euclidean path — need to get descriptor for this face
      // (face-api detections don't carry a descriptor from detectAllFaces without descriptor extraction)
      // We use the stored student descriptors and compare against a freshly extracted descriptor
      const threshold = faceSize < 100 ? 0.62 : 0.55;
      // Extract descriptor for this face region via getRefinedFaceDescriptor
      const faceDesc = await _extractFaceDescriptor(canvas, det, scale);
      if (!faceDesc) continue;
      for (const entry of studentEntries) {
        if (entry.student?.faceRegistered === false) continue;
        const dist = bestEuclideanDist(faceDesc, entry.descs128);
        if (dist <= threshold) allPairs.push({ faceIndex: i, student: entry.student, dist, threshold, engine: 'faceapi' });
      }
    }
  }

  // Sort all candidate pairs by distance (best match first)
  allPairs.sort((a, b) => a.dist - b.dist);

  // One-to-one assignment with ambiguity guard
  const assignedFaces = new Set();
  const matchedIds   = new Set();
  const assignments  = new Array(detections.length).fill(null);

  // Group pairs by face to check ambiguity per face
  const pairsByFace = new Map();
  for (const p of allPairs) {
    if (!pairsByFace.has(p.faceIndex)) pairsByFace.set(p.faceIndex, []);
    pairsByFace.get(p.faceIndex).push(p);
  }

  for (const p of allPairs) {
    const sid = p.student._id?.toString() || p.student.usn;
    if (assignedFaces.has(p.faceIndex) || matchedIds.has(sid)) continue;

    // Ambiguity check: best must beat runner-up by a meaningful margin
    // For Human (cosine dist 0–2): require 0.08 gap
    // For face-api (Euclidean 0–∞): require 0.06 gap
    const margin = p.engine === 'human' ? 0.08 : 0.06;
    const facePairs = pairsByFace.get(p.faceIndex) || [];
    const runnerUp  = facePairs.find(x => x.student._id?.toString() !== sid);
    if (runnerUp && p.dist + margin >= runnerUp.dist) continue;

    assignedFaces.add(p.faceIndex);
    matchedIds.add(sid);

    // Confidence: 99.5% at dist=0, ~85% at dist=threshold
    const faceSize = Math.min(detections[p.faceIndex].detection.box.width, detections[p.faceIndex].detection.box.height);
    const sizePenalty = faceSize < 100 ? 3 : 0;
    const conf = Math.max(0, Math.min(99.5, Math.round((99.5 * (1 - (p.dist / p.threshold) * 0.15) - sizePenalty) * 10) / 10));
    assignments[p.faceIndex] = { student: p.student, confidence: conf };
  }

  // ── 8. Build result ───────────────────────────────────────────────────────
  const results = detections.map((det, idx) => {
    const hit = assignments[idx];
    const b   = det.detection.box;
    return {
      faceIndex: idx,
      box: { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) },
      descriptor: det.humanDescriptor ? Array.from(det.humanDescriptor) : [],
      isMatch: Boolean(hit),
      student: hit ? hit.student : null,
      confidence: hit ? hit.confidence : 0
    };
  });

  console.info(`[AI Vision] Result: ${matchedIds.size} matched / ${detections.length} faces / ${registeredCount} enrolled with photos`);

  return {
    success: true, engine: 'AI Vision',
    detections: results,
    matchedCount: matchedIds.size,
    totalFaces: results.length,
    registeredProfileCount: registeredCount,
    enrolledProfileCount: enrolledStudents.length,
    noFaceDetected: false
  };

  } catch (error) {
    console.error('[AI Vision] detectClassroomFaces error:', error);
    return {
      success: false, engine: 'AI Vision',
      detections: [], matchedCount: 0, totalFaces: 0, noFaceDetected: true,
      message: error?.message ? `Face scan failed: ${error.message}` : 'Face scan could not run.'
    };
  }
}

// Extract a 128D descriptor for a detected face region (face-api path only)
async function _extractFaceDescriptor(canvas, det, scale) {
  try {
    const b = det.detection.box;
    // Crop with padding and upscale to 224x224
    const pad = 0.3;
    const sx = Math.max(0, Math.floor((b.x - b.width * pad) * scale));
    const sy = Math.max(0, Math.floor((b.y - b.height * pad) * scale));
    const sw = Math.min(canvas.width  - sx, Math.ceil((b.width  * (1 + 2*pad)) * scale));
    const sh = Math.min(canvas.height - sy, Math.ceil((b.height * (1 + 2*pad)) * scale));
    const crop = document.createElement('canvas');
    crop.width = 224; crop.height = 224;
    const cctx = crop.getContext('2d', { willReadFrequently: true });
    cctx.imageSmoothingEnabled = true; cctx.imageSmoothingQuality = 'high';
    cctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 224, 224);
    const d = await faceapi
      .detectSingleFace(crop, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.15 }))
      .withFaceLandmarks(false).withFaceDescriptor();
    if (hasValid128D(d?.descriptor)) return Array.from(d.descriptor);
    // Fallback: re-run SSD on crop
    const d2 = await faceapi
      .detectSingleFace(crop, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.15, maxResults: 1 }))
      .withFaceLandmarks(false).withFaceDescriptor();
    return hasValid128D(d2?.descriptor) ? Array.from(d2.descriptor) : null;
  } catch { return null; }
}

// ─── Canvas rendering ─────────────────────────────────────────────────────────

export function drawClassroomCanvas(canvas, image, detections) {
  if (!canvas || !image) return;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  canvas.width  = image.naturalWidth  || image.width  || 1200;
  canvas.height = image.naturalHeight || image.height || 700;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  if (!detections || detections.length === 0) {
    const text = '⚠️ No faces detected — 0 students marked present';
    const fs = Math.max(14, Math.round(canvas.width / 50));
    ctx.font = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(text).width;
    const bh = fs * 2.2;
    const bx = (canvas.width - tw - 30) / 2;
    const by = Math.round(canvas.height * 0.08);
    ctx.fillStyle = 'rgba(7,27,52,0.92)'; ctx.fillRect(bx, by, tw+30, bh);
    ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.strokeRect(bx, by, tw+30, bh);
    ctx.fillStyle = '#fde68a'; ctx.fillText(text, bx+15, by+bh-fs*0.7);
    return;
  }

  detections.forEach((item, index) => {
    const { box, isMatch, student, confidence } = item;
    const matched = Boolean(isMatch && student);
    const sw = Math.max(3, Math.round(canvas.width / 320));

    let bx = Math.round(box?.x || 0), by = Math.round(box?.y || 0);
    let bw = Math.round(box?.width || 0), bh = Math.round(box?.height || 0);
    if (bw <= 0 || bh <= 0) {
      bw = Math.round(canvas.width * 0.44); bh = Math.round(bw * 1.18);
      bx = Math.round((canvas.width - bw) / 2); by = Math.round(canvas.height * 0.10);
    }

    ctx.lineWidth = sw;
    ctx.strokeStyle = matched ? '#00C49F' : '#f59e0b';
    ctx.shadowColor  = matched ? 'rgba(0,196,159,0.6)' : 'rgba(245,158,11,0.6)';
    ctx.shadowBlur   = 8;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.shadowBlur = 0;

    // Corner accents
    const cs = Math.min(20, Math.round(bw / 4));
    ctx.lineWidth = sw + 1.5;
    ctx.strokeStyle = matched ? '#38bdf8' : '#fbbf24';
    [[bx,by+cs,bx,by,bx+cs,by],[bx+bw-cs,by,bx+bw,by,bx+bw,by+cs],
     [bx,by+bh-cs,bx,by+bh,bx+cs,by+bh],[bx+bw-cs,by+bh,bx+bw,by+bh,bx+bw,by+bh-cs]]
      .forEach(([x1,y1,x2,y2,x3,y3]) => {
        ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.lineTo(x3,y3); ctx.stroke();
      });

    const label = matched
      ? `✓ ${student.usn || `#${index+1}`} | ${student.name || ''} (${Number(confidence).toFixed(1)}%)`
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
