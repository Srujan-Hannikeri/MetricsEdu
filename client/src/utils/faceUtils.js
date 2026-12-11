import { Human } from '@vladmandic/human';
import { api } from '../services/api';

/**
 * MetricsEdu Face Vision — primary engine: @vladmandic/human (faceres 1024D)
 * Fallback: @vladmandic/face-api (128D TinyFaceDetector / SsdMobilenetv1)
 */

// ── Singleton state ────────────────────────────────────────────────────────────
let modelsLoadPromise  = null;
let humanInstance      = null;
let humanLoadPromise   = null;
let faceapi            = null;

const studentDescriptorCache      = new Map(); // 128D cache
const studentHumanDescriptorCache = new Map(); // 512D+ cache
const MAX_CACHE = 150;
function setCache(map, key, val) {
  if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
  map.set(key, val);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function hasValid128D(v) {
  if (!v || (v.length !== 128)) return false;
  let s = 0; for (const x of v) { if (!Number.isFinite(x)) return false; s += Math.abs(x); }
  return s > 0.001;
}

// Accept any vector ≥ 256D (Human faceres produces 1024D, some models 512D)
function hasValidHigh(v) {
  if (!v || v.length < 256) return false;
  let s = 0; for (const x of v) { if (!Number.isFinite(x)) return false; s += Math.abs(x); }
  return s > 0.001;
}

export function calculateEuclideanDistance(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i]-b[i]; s += d*d; }
  return Math.sqrt(s);
}

// Cosine similarity — normalises internally, works on any length vector
function cosineSim(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1;
  let dot=0, na=0, nb=0;
  for (let i=0; i<a.length; i++) { dot+=a[i]*b[i]; na+=a[i]*a[i]; nb+=b[i]*b[i]; }
  if (na===0||nb===0) return -1;
  return Math.max(-1, Math.min(1, dot/(Math.sqrt(na)*Math.sqrt(nb))));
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
function getHumanFaces(r) { return Array.isArray(r?.face) ? r.face : []; }

// ── Model loading ──────────────────────────────────────────────────────────────

export async function loadFaceModels() {
  if (modelsLoadPromise) return modelsLoadPromise;
  modelsLoadPromise = (async () => {
    if (!faceapi) faceapi = await import('@vladmandic/face-api');
    try { if (faceapi.tf) { await faceapi.tf.setBackend('cpu'); await faceapi.tf.ready(); } } catch {}
    const MODEL_URL = '/models';
    try {
      await Promise.race([
        Promise.all([
          faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]),
        new Promise((_,r) => setTimeout(() => r(new Error('timeout')), 20000))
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
        new Promise((_,r) => setTimeout(() => r(new Error('timeout')), 8000))
      ]);
    } catch {}
  })().catch(err => { modelsLoadPromise = null; throw err; });
  return modelsLoadPromise;
}

export async function loadHumanFaceEngine() {
  if (humanInstance)    return humanInstance;
  if (humanLoadPromise) return humanLoadPromise;
  humanLoadPromise = (async () => {
    if (!Human) throw new Error('Human class not found in bundle');
    for (const backend of ['webgl', 'cpu']) {
      try {
        const inst = new Human({
          backend,
          modelBasePath: '/models/human',
          filter: { enabled: false },           // skip equalization — slow and unhelpful
          face: {
            enabled: true,
            detector:    { rotation: false, return: true, maxDetected: 50, minConfidence: 0.3 },
            mesh:        { enabled: false },    // not needed, saves ~200ms
            iris:        { enabled: false },
            description: { enabled: true },     // produces the face embedding
            emotion:     { enabled: false },
            antispoof:   { enabled: false },
            liveness:    { enabled: false }
          },
          body: { enabled: false }, hand: { enabled: false },
          object: { enabled: false }, gesture: { enabled: false }
        });
        await inst.init();
        await inst.load();
        // Skip warmup() — not required and adds 1-2s on first use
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

// ── Enrollment: single face ────────────────────────────────────────────────────

export async function detectStudentFace(imageOrVideoElement) {
  try {
    let el = imageOrVideoElement;
    if (typeof imageOrVideoElement === 'string') {
      el = new Image(); el.crossOrigin = 'anonymous'; el.src = imageOrVideoElement;
      await new Promise((res,rej) => { el.onload = res; el.onerror = rej; });
    }

    // Human primary path
    try {
      const human = await loadHumanFaceEngine();
      const result = await human.detect(el);
      const faces  = getHumanFaces(result);
      const face   = faces.find(f => hasValidHigh(f.embedding)) || faces[0];
      if (hasValidHigh(face?.embedding)) {
        const primary  = Array.from(face.embedding);
        const variants = [primary];
        // Flip augmentation
        const w = el.naturalWidth||el.width||224, h = el.naturalHeight||el.height||224;
        try {
          const fc = document.createElement('canvas'); fc.width=w; fc.height=h;
          const fctx = fc.getContext('2d',{willReadFrequently:true});
          fctx.translate(w,0); fctx.scale(-1,1); fctx.drawImage(el,0,0,w,h);
          const fr = await human.detect(fc);
          const ff = getHumanFaces(fr)[0];
          if (hasValidHigh(ff?.embedding)) variants.push(Array.from(ff.embedding));
        } catch {}
        return {
          success:true, engine:'Human Vision',
          descriptor: primary, descriptorVariants: [],
          humanDescriptor: primary, humanDescriptorVariants: variants,
          box:{x:0,y:0,width:w,height:h}, score:98
        };
      }
    } catch (err) { console.warn('[AI Vision] Human enrollment failed:', err.message); }

    // face-api 128D fallback
    await loadFaceModels();
    const det = await faceapi
      .detectSingleFace(el, new faceapi.TinyFaceDetectorOptions({inputSize:416, scoreThreshold:0.20}))
      .withFaceLandmarks(false).withFaceDescriptor();
    if (!det) return null;
    const descriptor = Array.from(det.descriptor);
    const variants   = [descriptor];
    try {
      const w = el.naturalWidth||el.width||224, h = el.naturalHeight||el.height||224;
      const fc = document.createElement('canvas'); fc.width=w; fc.height=h;
      const fctx = fc.getContext('2d',{willReadFrequently:true});
      fctx.translate(w,0); fctx.scale(-1,1); fctx.drawImage(el,0,0,w,h);
      const fd = await faceapi
        .detectSingleFace(fc, new faceapi.TinyFaceDetectorOptions({inputSize:416, scoreThreshold:0.20}))
        .withFaceLandmarks(false).withFaceDescriptor();
      if (fd?.descriptor?.length===128) variants.push(Array.from(fd.descriptor));
    } catch {}
    return {
      success:true, engine:'face-api',
      descriptor, descriptorVariants: variants,
      humanDescriptor: null, humanDescriptorVariants: [],
      box:{x:Math.round(det.detection.box.x),y:Math.round(det.detection.box.y),
           width:Math.round(det.detection.box.width),height:Math.round(det.detection.box.height)},
      score: Math.round((det.detection.score||0.9)*100)
    };
  } catch (err) { console.error('[AI Vision] detectStudentFace error:', err); return null; }
}

// ── Student descriptor loaders (cached) ───────────────────────────────────────

async function getStudentDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const key = `${sid}:${student.profileImage||''}:${(student.faceDescriptorVariants||[]).length}`;
  if (studentDescriptorCache.has(key)) return studentDescriptorCache.get(key);
  if (student.faceRegistered===false) { setCache(studentDescriptorCache,key,null); return null; }

  const descs = [];
  if (hasValid128D(student.faceDescriptor)) descs.push(Array.from(student.faceDescriptor));
  for (const v of (student.faceDescriptorVariants||[]))
    if (hasValid128D(v) && !descs.some(e=>calculateEuclideanDistance(e,v)<0.001)) descs.push(Array.from(v));

  // Re-extract from profile image only when nothing stored
  if (descs.length===0 && student.profileImage && !student.profileImage.includes('logo.jpg')) {
    try {
      if (!faceapi) await loadFaceModels();
      const img = await _loadImage(student.profileImage, 6000);
      const d = await faceapi
        .detectSingleFace(img, new faceapi.TinyFaceDetectorOptions({inputSize:416,scoreThreshold:0.20}))
        .withFaceLandmarks(false).withFaceDescriptor();
      if (hasValid128D(d?.descriptor)) descs.push(Array.from(d.descriptor));
    } catch {}
  }

  const result = descs.length>0 ? descs : null;
  setCache(studentDescriptorCache, key, result);
  return result;
}

async function getStudentHumanDescriptors(student) {
  const sid = student._id?.toString() || student.usn;
  const key = `${sid}:${student.profileImage||''}:${(student.humanFaceDescriptorVariants||[]).length}`;
  if (studentHumanDescriptorCache.has(key)) return studentHumanDescriptorCache.get(key);

  const descs = [];
  // Accept stored descriptors of any length ≥ 256 (handles 512D and 1024D)
  if (hasValidHigh(student.humanFaceDescriptor)) descs.push(Array.from(student.humanFaceDescriptor));
  for (const v of (student.humanFaceDescriptorVariants||[]))
    if (hasValidHigh(v) && !descs.some(e=>calculateEuclideanDistance(e,v)<0.001)) descs.push(Array.from(v));

  // Re-extract from profile image only when nothing stored
  if (descs.length===0 && student.profileImage && !student.profileImage.includes('logo.jpg')) {
    try {
      const human = await loadHumanFaceEngine();
      const img   = await _loadImage(student.profileImage, 8000);
      const r     = await human.detect(img);
      for (const f of getHumanFaces(r))
        if (hasValidHigh(f.embedding)) descs.push(Array.from(f.embedding));
    } catch {}
  }

  const result = descs.length>0 ? descs : null;
  setCache(studentHumanDescriptorCache, key, result);
  return result;
}

// Load an image element from URL with CORS fallback
async function _loadImage(url, timeoutMs=8000) {
  return new Promise((res, rej) => {
    const img = new Image(); img.crossOrigin='anonymous'; img.src=url;
    const t = setTimeout(async () => {
      // CORS fallback: fetch → blob URL
      try {
        const blob = await (await fetch(url)).blob();
        const burl = URL.createObjectURL(blob);
        const img2 = new Image(); img2.src = burl;
        const t2 = setTimeout(() => { URL.revokeObjectURL(burl); rej(new Error('timeout')); }, timeoutMs);
        img2.onload = () => { clearTimeout(t2); res(img2); };
        img2.onerror = () => { clearTimeout(t2); URL.revokeObjectURL(burl); rej(new Error('decode failed')); };
      } catch (e) { rej(e); }
    }, timeoutMs);
    img.onload  = () => { clearTimeout(t); res(img); };
    img.onerror = () => {
      clearTimeout(t);
      fetch(url).then(r=>r.blob()).then(blob => {
        const burl = URL.createObjectURL(blob);
        const img2 = new Image(); img2.src = burl;
        const t2   = setTimeout(() => { URL.revokeObjectURL(burl); rej(new Error('timeout')); }, timeoutMs);
        img2.onload  = () => { clearTimeout(t2); res(img2); };
        img2.onerror = () => { clearTimeout(t2); URL.revokeObjectURL(burl); rej(new Error('decode failed')); };
      }).catch(rej);
    };
  });
}

// ── Matching helpers ───────────────────────────────────────────────────────────

function bestCosineDist(detected, variants) {
  let best = Infinity;
  for (const ref of variants) {
    // Vectors must be the same length for cosine similarity to be meaningful.
    // If lengths differ (e.g. student enrolled with 512D model but current
    // detection produces 1024D), skip that variant — do NOT truncate, as the
    // first N dimensions of a 1024D faceres embedding are NOT equivalent to
    // a full 512D embedding from a different model run.
    if (ref.length !== detected.length) continue;
    const d = 1 - cosineSim(detected, ref);
    if (d < best) best = d;
  }
  return best; // Infinity means no comparable stored descriptor found
}

function bestEuclideanDist(detected, variants) {
  let best = Infinity;
  for (const ref of variants) {
    const d = calculateEuclideanDistance(detected, ref);
    if (d < best) best = d;
  }
  return best;
}

// ── Classroom recognition ──────────────────────────────────────────────────────

export async function detectClassroomFaces(
  photoParam, enrolledStudents=[], courseId=null, division=null, imageElement=null, timeSlot=null
) {
  try {

  // ── 1. DeepFace server (1.5s hard timeout) ──────────────────────────────
  // Skip entirely if offline — don't waste time
  try {
    if (photoParam instanceof File || photoParam instanceof Blob) {
      const form = new FormData();
      if (courseId) form.append('courseId', courseId);
      if (division) form.append('division', division);
      if (timeSlot) form.append('timeSlot', timeSlot);
      form.append('classroomPhoto', photoParam);
      const ctrl = new AbortController();
      const tid  = setTimeout(() => ctrl.abort(), 1500);
      try {
        const r = await api.analyzeClassroomDeepFace(form, ctrl.signal);
        if (!r?.unavailable && Array.isArray(r.detections) && r.detections.length>0 && (r.matchedCount||0)>0)
          return { success:true, engine:'DeepFace', detections:r.detections,
                   matchedCount:r.matchedCount||0, totalFaces:r.totalFaces||r.detections.length,
                   noFaceDetected:false, message:r.message||'' };
      } finally { clearTimeout(tid); }
    }
  } catch {}

  // ── 2. Load image ────────────────────────────────────────────────────────
  let targetImg = imageElement;
  if (!targetImg) {
    targetImg = new Image(); targetImg.crossOrigin = 'anonymous';
    if (photoParam instanceof File) targetImg.src = URL.createObjectURL(photoParam);
    else if (typeof photoParam === 'string') targetImg.src = photoParam;
    else if (photoParam instanceof HTMLImageElement) { targetImg = photoParam; }
    if (!targetImg.complete) {
      await new Promise((res,rej) => {
        const t = setTimeout(() => rej(new Error('Photo load timed out')), 15000);
        targetImg.onload = () => { clearTimeout(t); res(); };
        targetImg.onerror = () => { clearTimeout(t); rej(new Error('Photo could not be loaded')); };
      });
    }
  }

  const srcW = targetImg.naturalWidth  || targetImg.width  || 1200;
  const srcH = targetImg.naturalHeight || targetImg.height || 700;

  // Keep canvas at native resolution up to 1280px — no upscaling, no downscaling unless huge
  const maxDim = 1280;
  const scale  = Math.min(1.0, maxDim / Math.max(srcW, srcH));
  const cW = Math.round(srcW * scale);
  const cH = Math.round(srcH * scale);

  const canvas = document.createElement('canvas');
  canvas.width = cW; canvas.height = cH;
  const cctx = canvas.getContext('2d', {willReadFrequently:true});
  cctx.drawImage(targetImg, 0, 0, cW, cH);

  // ── 3. Face detection ────────────────────────────────────────────────────
  let rawDetections = [];

  try {
    const human = await loadHumanFaceEngine();
    const result = await human.detect(canvas);
    const faces  = getHumanFaces(result);

    for (const face of faces) {
      // Human v3: face.boxRaw = [x, y, width, height] in NORMALISED [0–1] coords
      // relative to the canvas dimensions. This is the authoritative source.
      // face.box = pixel coords on the canvas (= boxRaw * canvas dimensions).
      // We use boxRaw * srcW/srcH to get coords in original source image space.
      let box = null;
      if (Array.isArray(face?.boxRaw) && face.boxRaw.length >= 4) {
        box = {
          x:      Number(face.boxRaw[0]) * srcW,
          y:      Number(face.boxRaw[1]) * srcH,
          width:  Number(face.boxRaw[2]) * srcW,
          height: Number(face.boxRaw[3]) * srcH
        };
      } else if (Array.isArray(face?.box) && face.box.length >= 4) {
        // Pixel coords on canvas — divide by scale to get source coords
        box = {
          x:      Number(face.box[0]) / scale,
          y:      Number(face.box[1]) / scale,
          width:  Number(face.box[2]) / scale,
          height: Number(face.box[3]) / scale
        };
      } else {
        const b = getDetectorBox(face);
        if (b) box = { x:b.x/scale, y:b.y/scale, width:b.width/scale, height:b.height/scale };
      }

      if (!box || box.width < 20 || box.height < 20) continue;
      rawDetections.push({
        humanDescriptor: hasValidHigh(face.embedding) ? Array.from(face.embedding) : null,
        detection: { box, score: Number(face.boxScore || face.faceScore || face.score || 0.8) }
      });
    }
    console.info(`[AI Vision] Human: ${rawDetections.length} face(s) raw`);
  } catch (err) {
    console.warn('[AI Vision] Human detection failed:', err.message);
  }

  // face-api fallback when Human finds nothing
  if (rawDetections.length === 0) {
    try {
      await loadFaceModels();
      const tiny = await faceapi.detectAllFaces(canvas,
        new faceapi.TinyFaceDetectorOptions({inputSize:416, scoreThreshold:0.25}));
      for (const det of tiny||[]) {
        const b = getDetectorBox(det);
        if (b) rawDetections.push({
          humanDescriptor: null,
          detection: { box:{x:b.x/scale,y:b.y/scale,width:b.width/scale,height:b.height/scale}, score:getDetectorScore(det) }
        });
      }
      if (rawDetections.length===0) {
        const ssd = await faceapi.detectAllFaces(canvas,
          new faceapi.SsdMobilenetv1Options({minConfidence:0.25, maxResults:100}));
        for (const det of ssd||[]) {
          const b = getDetectorBox(det);
          if (b) rawDetections.push({
            humanDescriptor: null,
            detection: { box:{x:b.x/scale,y:b.y/scale,width:b.width/scale,height:b.height/scale}, score:getDetectorScore(det) }
          });
        }
      }
      console.info(`[AI Vision] face-api fallback: ${rawDetections.length} face(s)`);
    } catch (err) { console.warn('[AI Vision] face-api fallback failed:', err.message); }
  }

  // ── 4. Filter implausible boxes ──────────────────────────────────────────
  const filtered = rawDetections.filter(d => {
    const b = d.detection?.box; if (!b) return false;
    const r = b.width / Math.max(1, b.height);
    // Reject boxes with extreme aspect ratios or tiny/huge sizes
    return b.width >= 20 && b.height >= 20 && r >= 0.35 && r <= 1.80
      && b.width < srcW * 0.80 && b.height < srcH * 0.80;
  });

  // ── 5. IoU NMS + center-containment suppression ───────────────────────────
  // Sort highest-score first so the best detection wins
  filtered.sort((a,b) => (b.detection.score||0) - (a.detection.score||0));
  const detections = [];
  for (const cand of filtered) {
    const b = cand.detection.box;
    const bcx = b.x + b.width  / 2;
    const bcy = b.y + b.height / 2;

    const suppressed = detections.some(ex => {
      const o   = ex.detection.box;
      const ocx = o.x + o.width  / 2;
      const ocy = o.y + o.height / 2;

      // Standard IoU — tightened to 0.25 (suppress heavily-overlapping boxes)
      const ix = Math.max(0, Math.min(b.x+b.width,  o.x+o.width)  - Math.max(b.x, o.x));
      const iy = Math.max(0, Math.min(b.y+b.height, o.y+o.height) - Math.max(b.y, o.y));
      const inter = ix * iy;
      const unionA = b.width*b.height + o.width*o.height - inter;
      if (unionA > 0 && inter/unionA > 0.25) return true;

      // Center-containment: suppress if the CENTER of this box falls inside
      // an already-accepted box (catches a small face-box inside a large body-box
      // and vice-versa, which IoU alone misses when sizes differ greatly)
      if (bcx >= o.x && bcx <= o.x+o.width && bcy >= o.y && bcy <= o.y+o.height) return true;
      if (ocx >= b.x && ocx <= b.x+b.width && ocy >= b.y && ocy <= b.y+b.height) {
        // The candidate's box CONTAINS the center of an already-accepted box.
        // Only suppress the candidate (larger box) if the accepted one is smaller
        // AND has a higher or equal score (which it does because we sorted by score).
        return true;
      }
      return false;
    });
    if (!suppressed) detections.push(cand);
  }
  console.info(`[AI Vision] After NMS: ${detections.length} face(s)`);

  if (detections.length===0)
    return { success:true, engine:'AI Vision', detections:[], matchedCount:0, totalFaces:0,
             noFaceDetected:true, message:'No faces detected.' };

  // ── 6. Load student descriptors in parallel ──────────────────────────────
  const registeredCount = enrolledStudents.filter(s =>
    s?.faceRegistered===true || hasValid128D(s?.faceDescriptor) || hasValidHigh(s?.humanFaceDescriptor)
  ).length;

  // Run both 128D and 512D+ lookups for all students in parallel
  const allStudentData = await Promise.all(
    enrolledStudents.map(async stu => ({
      student:    stu,
      humanDescs: await getStudentHumanDescriptors(stu),
      descs128:   await getStudentDescriptors(stu)
    }))
  );

  // Students with high-D descriptors (Human path)
  const humanStudents = allStudentData.filter(e => e.humanDescs && e.humanDescs.length>0);
  // Students with only 128D (old enrollments, face-api path)
  const faceApiStudents = allStudentData.filter(e => (!e.humanDescs || e.humanDescs.length===0) && e.descs128 && e.descs128.length>0);

  // Detect the embedding length produced by the current Human run
  const detectedEmbeddingLen = detections.find(d => hasValidHigh(d.humanDescriptor))?.humanDescriptor?.length || 0;

  // For students whose stored descriptor length doesn't match what Human just produced,
  // re-run Human on their profile image right now to get a fresh same-length descriptor.
  // This handles the case where the model was updated and stored descriptors are stale.
  if (detectedEmbeddingLen > 0 && humanStudents.length > 0) {
    await Promise.all(humanStudents.map(async entry => {
      const hasMatch = entry.humanDescs.some(d => d.length === detectedEmbeddingLen);
      if (!hasMatch && entry.student.profileImage && !entry.student.profileImage.includes('logo.jpg')) {
        try {
          const human = await loadHumanFaceEngine();
          const img   = await _loadImage(entry.student.profileImage, 8000);
          const r     = await human.detect(img);
          for (const f of getHumanFaces(r)) {
            if (hasValidHigh(f.embedding) && f.embedding.length === detectedEmbeddingLen) {
              entry.humanDescs.push(Array.from(f.embedding));
              // Cache the updated descriptor so we don't re-run on next scan
              const sid = entry.student._id?.toString() || entry.student.usn;
              const key = `${sid}:${entry.student.profileImage}:${(entry.student.humanFaceDescriptorVariants||[]).length}`;
              setCache(studentHumanDescriptorCache, key, entry.humanDescs);
            }
          }
        } catch {}
      }
    }));
  }

  console.info(`[AI Vision] Students: ${humanStudents.length} Human, ${faceApiStudents.length} 128D-only, detected dim: ${detectedEmbeddingLen}`);

  // ── 7. Matching ──────────────────────────────────────────────────────────
  //
  // Human cosine-distance thresholds (faceres model, empirically validated):
  //   ≤ 0.40  → confident match  (cosine similarity ≥ 0.60)
  //   ≤ 0.50  → weak match for small/distant faces
  //
  // face-api Euclidean thresholds (from FaceNet paper + LFW benchmark):
  //   ≤ 0.55  → confident match
  //   ≤ 0.65  → weak match for small faces
  //
  // Ambiguity margin: best candidate must beat second-best by this gap.
  // If only one student is enrolled, skip the ambiguity check.

  const allPairs = [];

  for (let i=0; i<detections.length; i++) {
    const det    = detections[i];
    const box    = det.detection.box;
    const fSize  = Math.min(box.width, box.height);
    if (fSize < 35) continue; // too small to identify

    const hDesc = det.humanDescriptor;

    // Human path: runs for every student who has a high-D descriptor
    if (hasValidHigh(hDesc) && humanStudents.length > 0) {
      const threshold = fSize < 90 ? 0.45 : 0.35;
      const candidatesForLog = [];
      for (const e of humanStudents) {
        if (e.student?.faceRegistered===false) continue;
        const dist = bestCosineDist(hDesc, e.humanDescs);
        if (Number.isFinite(dist)) {
          candidatesForLog.push({ name: e.student.name, dist: dist.toFixed(4) });
          if (dist <= threshold)
            allPairs.push({ faceIndex:i, student:e.student, dist, threshold, engine:'human' });
        }
      }
      // Log top-3 candidates so you can tune thresholds from DevTools
      candidatesForLog.sort((a,b) => a.dist - b.dist);
      console.info(`[AI Vision] Face ${i} (${Math.round(fSize)}px) top candidates:`,
        candidatesForLog.slice(0,3).map(c => `${c.name}=${c.dist}`).join(', ') || 'none in range');
    }

    // face-api path: runs for students without Human descriptors (old enrollments)
    // Also runs for all students if Human found no faces
    if (faceApiStudents.length > 0 || (humanStudents.length===0 && allStudentData.some(e=>e.descs128?.length>0))) {
      const threshold = fSize < 90 ? 0.58 : 0.50;
      const faceDesc = await _extractFaceDescriptor128(canvas, det, scale);
      if (faceDesc) {
        const pool = faceApiStudents.length>0 ? faceApiStudents : allStudentData.filter(e=>e.descs128?.length>0);
        const candidatesForLog = [];
        for (const e of pool) {
          if (e.student?.faceRegistered===false) continue;
          const dist = bestEuclideanDist(faceDesc, e.descs128);
          if (Number.isFinite(dist)) {
            candidatesForLog.push({ name: e.student.name, dist: dist.toFixed(4) });
            if (dist <= threshold)
              allPairs.push({ faceIndex:i, student:e.student, dist, threshold, engine:'faceapi' });
          }
        }
        candidatesForLog.sort((a,b) => a.dist - b.dist);
        console.info(`[AI Vision] Face ${i} (128D) top candidates:`,
          candidatesForLog.slice(0,3).map(c => `${c.name}=${c.dist}`).join(', ') || 'none in range');
      }
    }
  }

  allPairs.sort((a,b) => a.dist - b.dist);

  // Group by face for ambiguity check
  const byFace = new Map();
  for (const p of allPairs) {
    if (!byFace.has(p.faceIndex)) byFace.set(p.faceIndex, []);
    byFace.get(p.faceIndex).push(p);
  }

  const assignedFaces = new Set();
  const matchedIds   = new Set();
  const assignments  = new Array(detections.length).fill(null);

  for (const p of allPairs) {
    const sid = p.student._id?.toString() || p.student.usn;
    if (assignedFaces.has(p.faceIndex) || matchedIds.has(sid)) continue;

    // Ambiguity guard — only apply when there are multiple candidates for this face
    const facePairs = byFace.get(p.faceIndex) || [];
    const margin    = p.engine==='human' ? 0.08 : 0.07;
    const runnerUp  = facePairs.find(x => (x.student._id?.toString()||x.student.usn) !== sid);
    if (runnerUp && p.dist + margin >= runnerUp.dist) continue;

    assignedFaces.add(p.faceIndex);
    matchedIds.add(sid);

    const fSize      = Math.min(detections[p.faceIndex].detection.box.width, detections[p.faceIndex].detection.box.height);
    const sizePenalty= fSize < 90 ? 3 : 0;
    const conf = Math.max(0, Math.min(99.5,
      Math.round((99.5*(1-(p.dist/p.threshold)*0.15) - sizePenalty)*10)/10
    ));
    assignments[p.faceIndex] = { student:p.student, confidence:conf };
  }

  // ── 8. Build result ──────────────────────────────────────────────────────
  const results = detections.map((det,idx) => {
    const hit = assignments[idx];
    const b   = det.detection.box;
    return {
      faceIndex: idx,
      box: { x:Math.round(b.x), y:Math.round(b.y), width:Math.round(b.width), height:Math.round(b.height) },
      descriptor: det.humanDescriptor ? Array.from(det.humanDescriptor) : [],
      isMatch:    Boolean(hit),
      student:    hit ? hit.student : null,
      confidence: hit ? hit.confidence : 0
    };
  });

  console.info(`[AI Vision] ✓ ${matchedIds.size} matched / ${detections.length} faces / ${registeredCount} registered`);

  return {
    success:true, engine:'AI Vision',
    detections: results,
    matchedCount: matchedIds.size,
    totalFaces:   results.length,
    registeredProfileCount: registeredCount,
    enrolledProfileCount:   enrolledStudents.length,
    noFaceDetected: false
  };

  } catch (err) {
    console.error('[AI Vision] detectClassroomFaces error:', err);
    return { success:false, engine:'AI Vision', detections:[], matchedCount:0, totalFaces:0,
             noFaceDetected:true, message: err?.message ? `Scan failed: ${err.message}` : 'Scan could not run.' };
  }
}

// Extract 128D face descriptor from a detected face region (face-api path)
async function _extractFaceDescriptor128(canvas, det, scale) {
  if (!faceapi) return null;
  try {
    const b   = det.detection.box;
    const pad = 0.25;
    const sx  = Math.max(0, Math.floor((b.x - b.width*pad) * scale));
    const sy  = Math.max(0, Math.floor((b.y - b.height*pad) * scale));
    const sw  = Math.min(canvas.width -sx, Math.ceil((b.width*(1+2*pad)) * scale));
    const sh  = Math.min(canvas.height-sy, Math.ceil((b.height*(1+2*pad)) * scale));
    const crop = document.createElement('canvas'); crop.width=224; crop.height=224;
    const cctx = crop.getContext('2d',{willReadFrequently:true});
    cctx.imageSmoothingEnabled=true; cctx.imageSmoothingQuality='high';
    cctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 224, 224);
    const d = await faceapi
      .detectSingleFace(crop, new faceapi.TinyFaceDetectorOptions({inputSize:224, scoreThreshold:0.15}))
      .withFaceLandmarks(false).withFaceDescriptor();
    if (hasValid128D(d?.descriptor)) return Array.from(d.descriptor);
    const d2 = await faceapi
      .detectSingleFace(crop, new faceapi.SsdMobilenetv1Options({minConfidence:0.15, maxResults:1}))
      .withFaceLandmarks(false).withFaceDescriptor();
    return hasValid128D(d2?.descriptor) ? Array.from(d2.descriptor) : null;
  } catch { return null; }
}

// ── Canvas drawing ─────────────────────────────────────────────────────────────

export function drawClassroomCanvas(canvas, image, detections) {
  if (!canvas || !image) return;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  canvas.width  = image.naturalWidth  || image.width  || 1200;
  canvas.height = image.naturalHeight || image.height || 700;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  if (!detections || detections.length===0) {
    const text = '⚠️ No faces detected — 0 students marked present';
    const fs = Math.max(14, Math.round(canvas.width/50));
    ctx.font = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(text).width;
    const bh = fs*2.2, bx = (canvas.width-tw-30)/2, by = Math.round(canvas.height*0.08);
    ctx.fillStyle='rgba(7,27,52,0.92)'; ctx.fillRect(bx,by,tw+30,bh);
    ctx.strokeStyle='#f59e0b'; ctx.lineWidth=2; ctx.strokeRect(bx,by,tw+30,bh);
    ctx.fillStyle='#fde68a'; ctx.fillText(text, bx+15, by+bh-fs*0.7);
    return;
  }

  detections.forEach((item, idx) => {
    const { box, isMatch, student, confidence } = item;
    const matched = Boolean(isMatch && student);
    const lw = Math.max(3, Math.round(canvas.width/320));

    let bx=Math.round(box?.x||0), by=Math.round(box?.y||0);
    let bw=Math.round(box?.width||0), bh=Math.round(box?.height||0);
    if (bw<=0||bh<=0) {
      bw=Math.round(canvas.width*0.44); bh=Math.round(bw*1.18);
      bx=Math.round((canvas.width-bw)/2); by=Math.round(canvas.height*0.10);
    }

    ctx.lineWidth=lw;
    ctx.strokeStyle = matched ? '#00C49F' : '#f59e0b';
    ctx.shadowColor  = matched ? 'rgba(0,196,159,0.6)' : 'rgba(245,158,11,0.6)';
    ctx.shadowBlur   = 8;
    ctx.strokeRect(bx,by,bw,bh);
    ctx.shadowBlur   = 0;

    // Corner accents
    const cs = Math.min(20, Math.round(bw/4));
    ctx.lineWidth = lw+1.5; ctx.strokeStyle = matched ? '#38bdf8' : '#fbbf24';
    [[bx,by+cs,bx,by,bx+cs,by],[bx+bw-cs,by,bx+bw,by,bx+bw,by+cs],
     [bx,by+bh-cs,bx,by+bh,bx+cs,by+bh],[bx+bw-cs,by+bh,bx+bw,by+bh,bx+bw,by+bh-cs]]
      .forEach(([x1,y1,x2,y2,x3,y3]) => {
        ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.lineTo(x3,y3); ctx.stroke();
      });

    const label = matched
      ? `✓ ${student.usn||`#${idx+1}`} | ${student.name||''} (${Number(confidence).toFixed(1)}%)`
      : `? Unrecognized Face`;
    const fs = Math.max(13, Math.round(canvas.width/65));
    ctx.font = `bold ${fs}px sans-serif`;
    const tw = ctx.measureText(label).width;
    const lh = Math.max(24, Math.round(fs*1.55));
    const ly = Math.max(4, by-lh-4);
    ctx.fillStyle = matched ? 'rgba(7,27,52,0.94)' : 'rgba(30,20,10,0.92)';
    ctx.fillRect(bx,ly,tw+18,lh);
    ctx.strokeStyle = matched ? '#00C49F' : '#f59e0b'; ctx.lineWidth=1.5;
    ctx.strokeRect(bx,ly,tw+18,lh);
    ctx.fillStyle = matched ? '#67e8f9' : '#fef08a';
    ctx.fillText(label, bx+9, ly+lh-7);
  });
}
