const fs = require('fs');
const path = require('path');
const User = require('../models/User');

/**
 * MetricsEdu DeepFace Service (https://github.com/serengil/deepface)
 * Calls the DeepFace Python REST API when DEEPFACE_API_URL is reachable.
 * Never fabricates synthetic faces or fake matches when offline.
 */

const DEEPFACE_API_URL = process.env.DEEPFACE_API_URL || 'http://127.0.0.1:5005';
const DEFAULT_MODEL = process.env.DEEPFACE_MODEL || 'Facenet512';
const DEFAULT_DETECTOR = process.env.DEEPFACE_DETECTOR || 'retinaface';

function cosineDistance(vec1, vec2) {
  if (!vec1 || !vec2 || vec1.length === 0 || vec2.length === 0) return 1.0;
  const len = Math.min(vec1.length, vec2.length);
  let dot = 0;
  let norm1 = 0;
  let norm2 = 0;
  for (let i = 0; i < len; i++) {
    dot += vec1[i] * vec2[i];
    norm1 += vec1[i] * vec1[i];
    norm2 += vec2[i] * vec2[i];
  }
  if (norm1 === 0 || norm2 === 0) return 1.0;
  return 1.0 - dot / (Math.sqrt(norm1) * Math.sqrt(norm2));
}

const profileEmbeddingCache = new Map();
const MAX_PROFILE_EMBEDDING_CACHE_ENTRIES = 500;

async function getProfileEmbeddings(student) {
  const urls = Array.from(new Set([
    student?.profileImage,
    student?.profileAngles?.front,
    student?.profileAngles?.left,
    student?.profileAngles?.right,
    student?.profileAngles?.top,
    student?.profileAngles?.bottom
  ].filter(u => u && !u.includes('logo.jpg'))));
  if (urls.length === 0) return [];

  const cacheKey = `${student._id || ''}:${urls.join('|')}`;
  if (profileEmbeddingCache.has(cacheKey)) {
    return profileEmbeddingCache.get(cacheKey);
  }

  const results = await Promise.all(urls.map(async (url) => {
    const embeddings = await represent(url, {
      model_name: DEFAULT_MODEL,
      detector_backend: 'ssd'
    });
    if (!Array.isArray(embeddings) || embeddings.length === 0) return null;
    return embeddings.find(item =>
      Array.isArray(item.embedding) && item.embedding.length > 128
    )?.embedding || embeddings[0]?.embedding || null;
  }));

  const valid = results.filter(Boolean);
  if (profileEmbeddingCache.size >= MAX_PROFILE_EMBEDDING_CACHE_ENTRIES) {
    const oldestKey = profileEmbeddingCache.keys().next().value;
    if (oldestKey) profileEmbeddingCache.delete(oldestKey);
  }
  profileEmbeddingCache.set(cacheKey, valid);
  return valid;
}

async function toBase64Image(imageInput) {
  if (!imageInput) return null;
  if (Buffer.isBuffer(imageInput)) {
    return `data:image/jpeg;base64,${imageInput.toString('base64')}`;
  }

  if (typeof imageInput === 'string') {
    if (imageInput.startsWith('data:image/')) return imageInput;
    if (imageInput.startsWith('http://') || imageInput.startsWith('https://')) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 8000);
        const res = await fetch(imageInput, { signal: ctrl.signal });
        clearTimeout(t);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          return `data:image/jpeg;base64,${buf.toString('base64')}`;
        }
      } catch {}
      return imageInput;
    }
    const clean = imageInput.replace(/^\//, '');
    const serverRoot = path.join(__dirname, '..');
    const candidates = [
      imageInput,
      path.join(serverRoot, clean),
      path.join(process.cwd(), 'server', clean),
      path.join(process.cwd(), clean),
      path.join(serverRoot, 'uploads', clean),
      path.join(__dirname, '..', '..', 'client', 'public', clean)
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return `data:image/jpeg;base64,${fs.readFileSync(p).toString('base64')}`;
      }
    }
  }
  return null;
}

async function isDeepFaceApiAvailable() {
  if (!DEEPFACE_API_URL) return false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${DEEPFACE_API_URL}/`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    return Boolean(data.deepface_installed);
  } catch {
    return false;
  }
}

async function represent(imageInput, options = {}) {
  const available = await isDeepFaceApiAvailable();
  if (!available) return null;

  const base64Img = await toBase64Image(imageInput);
  if (!base64Img) return null;

  const configuredBackend = options.detector_backend || DEFAULT_DETECTOR;
  const backends = [...new Set([configuredBackend, 'retinaface', 'scrfd', 'mtcnn', 'ssd', 'opencv'])];

  for (const backend of backends) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(`${DEEPFACE_API_URL}/represent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          img: base64Img,
          model_name: options.model_name || DEFAULT_MODEL,
          detector_backend: backend,
          enforce_detection: false
        })
      });
      clearTimeout(timer);
      if (!response.ok) continue;
      const data = await response.json();
      const results = Array.isArray(data) ? data : (data.results || []);
      if (results.length === 0) continue;
      return results.map(item => ({
        embedding: item.embedding || [],
        facial_area: {
          x: item.facial_area?.x ?? item.facial_area?.left ?? 0,
          y: item.facial_area?.y ?? item.facial_area?.top ?? 0,
          w: item.facial_area?.w ?? item.facial_area?.width ?? 60,
          h: item.facial_area?.h ?? item.facial_area?.height ?? 60
        },
        face_confidence: item.face_confidence ?? 0.98
      }));
    } catch {
      clearTimeout(timer);
    }
  }

  return [];
}

async function matchClassroomPhoto(photoInput, enrolledStudents = [], options = {}) {
  const detectedFaces = await represent(photoInput, options);
  if (detectedFaces === null) {
    return {
      success: false,
      unavailable: true,
      engine: 'DeepFace',
      detections: [],
      matchedStudentIds: [],
      matchedCount: 0,
      totalFaces: 0,
      message: 'DeepFace Python API server is not reachable; using browser neural vision.'
    };
  }

  if (detectedFaces.length === 0) {
    return {
      success: true,
      engine: 'DeepFace',
      detections: [],
      matchedStudentIds: [],
      matchedCount: 0,
      totalFaces: 0,
      message: 'No human faces detected in the photo.'
    };
  }

  // Strict Facenet512 threshold (0.24 cosine distance) prevents wrong-person matches in large rosters.
  const threshold = options.threshold || 0.24;
  const expectedDim = detectedFaces.find(f => Array.isArray(f.embedding) && f.embedding.length > 0)?.embedding?.length || 512;

  // Preload all student 5-angle embeddings once in parallel batches (concurrency 10),
  // skipping HTTP extraction when 512D embeddings are already persisted in MongoDB.
  const studentEmbeddingsMap = new Map();
  const CONCURRENCY = 10;
  const preloadDeadline = Date.now() + 10000;
  const studentsNeedingWarmup = [];
  for (let start = 0; start < enrolledStudents.length; start += CONCURRENCY) {
    const batch = enrolledStudents.slice(start, start + CONCURRENCY);
    if (Date.now() > preloadDeadline) {
      studentsNeedingWarmup.push(...enrolledStudents.slice(start));
      break;
    }
    await Promise.all(batch.map(async (student) => {
      const sid = student._id.toString();
      const embs = [];
      if (Array.isArray(student.faceDescriptor) && student.faceDescriptor.length === expectedDim) {
        embs.push(student.faceDescriptor);
      }
      for (const lv of (student.learnedDeepFaceVariants || [])) {
        if (Array.isArray(lv) && lv.length === expectedDim) embs.push(lv);
      }
      if (embs.length === 0) {
        const profileEmbs = await getProfileEmbeddings(student);
        const validNew = [];
        for (const pe of profileEmbs) {
          if (Array.isArray(pe) && pe.length === expectedDim) {
            embs.push(pe);
            validNew.push(pe);
          }
        }
        if (validNew.length > 0) {
          // Persist to MongoDB in background so future scans need 0 HTTP profile calls
          User.updateOne(
            { _id: student._id },
            { $set: { learnedDeepFaceVariants: validNew.slice(0, 12) } }
          ).catch(() => {});
        }
      }
      if (embs.length > 0) studentEmbeddingsMap.set(sid, embs);
    }));
  }

  // Warm up any remaining uncached students in the background for the next scan
  if (studentsNeedingWarmup.length > 0) {
    Promise.all(studentsNeedingWarmup.slice(0, 25).map(async (student) => {
      const profileEmbs = await getProfileEmbeddings(student);
      const validNew = profileEmbs.filter(pe => Array.isArray(pe) && pe.length === expectedDim);
      if (validNew.length > 0) {
        await User.updateOne(
          { _id: student._id },
          { $set: { learnedDeepFaceVariants: validNew.slice(0, 12) } }
        ).catch(() => {});
      }
    })).catch(() => {});
  }

  const allPairs = [];

  for (let i = 0; i < detectedFaces.length; i++) {
    const face = detectedFaces[i];
    if (!Array.isArray(face.embedding) || face.embedding.length === 0) continue;

    for (const student of enrolledStudents) {
      const sid = student._id.toString();
      const studentEmbeddings = studentEmbeddingsMap.get(sid);
      if (!studentEmbeddings || studentEmbeddings.length === 0) continue;
      let bestDist = Infinity;
      for (const emb of studentEmbeddings) {
        if (!emb || emb.length !== face.embedding.length) continue;
        const d = cosineDistance(face.embedding, emb);
        if (d < bestDist) bestDist = d;
      }
      if (bestDist <= threshold) {
        allPairs.push({ faceIndex: i, student, dist: bestDist });
      }
    }
  }

  // Group pairs by face index to enforce ambiguity check
  const pairsByFace = new Map();
  for (const pair of allPairs) {
    if (!pairsByFace.has(pair.faceIndex)) pairsByFace.set(pair.faceIndex, []);
    pairsByFace.get(pair.faceIndex).push(pair);
  }
  for (const [, facePairs] of pairsByFace) {
    facePairs.sort((a, b) => a.dist - b.dist);
  }

  allPairs.sort((a, b) => a.dist - b.dist);
  const assignedFaces = new Set();
  const matchedStudentIds = new Set();
  const assignments = new Array(detectedFaces.length).fill(null);

  const assignPair = (pair) => {
    const sid = pair.student._id.toString();
    assignedFaces.add(pair.faceIndex);
    matchedStudentIds.add(sid);
    assignments[pair.faceIndex] = {
      student: pair.student,
      confidence: Math.min(99.5, Math.max(85, Math.round((99.5 - (pair.dist / threshold) * 14.5) * 10) / 10))
    };
  };

  // Pass 1: Strict ambiguity check across all candidates
  for (const pair of allPairs) {
    const sid = pair.student._id.toString();
    if (assignedFaces.has(pair.faceIndex) || matchedStudentIds.has(sid)) continue;

    const facePairs = pairsByFace.get(pair.faceIndex) || [];
    const secondBest = facePairs.find(p => p.student._id.toString() !== sid);
    if (secondBest && pair.dist + 0.06 >= secondBest.dist) continue;

    assignPair(pair);
  }

  // Pass 2: Re-evaluate remaining unmatched faces against remaining unmatched students (only confident matches)
  for (const pair of allPairs) {
    if (pair.dist > 0.21) continue;
    const sid = pair.student._id.toString();
    if (assignedFaces.has(pair.faceIndex) || matchedStudentIds.has(sid)) continue;

    const remainingPairs = (pairsByFace.get(pair.faceIndex) || []).filter(
      p => !matchedStudentIds.has(p.student._id.toString())
    );
    const bestRemaining = remainingPairs[0];
    if (!bestRemaining || bestRemaining.student._id.toString() !== sid) continue;

    const secondBest = remainingPairs.find(p => p.student._id.toString() !== sid);
    if (secondBest && pair.dist + 0.05 >= secondBest.dist) continue;

    assignPair(pair);
  }

  const detections = detectedFaces.map((face, i) => {
    const hit = assignments[i];
    const isMatch = Boolean(hit);
    return {
      faceIndex: i,
      box: {
        x: face.facial_area.x,
        y: face.facial_area.y,
        width: face.facial_area.w,
        height: face.facial_area.h
      },
      descriptor: [],
      isMatch,
      student: isMatch ? {
        _id: hit.student._id,
        name: hit.student.name,
        usn: hit.student.usn,
        division: hit.student.division || hit.student.section || 'A'
      } : null,
      confidence: isMatch ? hit.confidence : 0
    };
  });

  return {
    success: true,
    engine: 'DeepFace',
    detections,
    matchedStudentIds: Array.from(matchedStudentIds),
    matchedCount: matchedStudentIds.size,
    totalFaces: detections.length
  };
}

module.exports = {
  DEEPFACE_API_URL,
  isDeepFaceApiAvailable,
  represent,
  matchClassroomPhoto
};
