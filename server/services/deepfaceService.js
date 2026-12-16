const fs = require('fs');
const path = require('path');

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

async function getProfileEmbedding(student) {
  if (!student?.profileImage) return null;
  const cacheKey = `${student._id || ''}:${student.profileImage}`;
  if (profileEmbeddingCache.has(cacheKey)) {
    return profileEmbeddingCache.get(cacheKey);
  }

  const embeddings = await represent(student.profileImage, {
    model_name: DEFAULT_MODEL,
    detector_backend: 'retinaface'
  });
  if (!Array.isArray(embeddings) || embeddings.length === 0) {
    profileEmbeddingCache.set(cacheKey, null);
    return null;
  }

  const embedding = embeddings.find(item =>
    Array.isArray(item.embedding) && item.embedding.length > 128
  )?.embedding || embeddings[0]?.embedding || null;

  if (profileEmbeddingCache.size >= MAX_PROFILE_EMBEDDING_CACHE_ENTRIES) {
    const oldestKey = profileEmbeddingCache.keys().next().value;
    if (oldestKey) profileEmbeddingCache.delete(oldestKey);
  }
  profileEmbeddingCache.set(cacheKey, embedding);
  return embedding;
}

function toBase64Image(imageInput) {
  if (!imageInput) return null;
  if (Buffer.isBuffer(imageInput)) {
    return `data:image/jpeg;base64,${imageInput.toString('base64')}`;
  }

  if (typeof imageInput === 'string') {
    if (imageInput.startsWith('data:image/')) return imageInput;
    if (imageInput.startsWith('http://') || imageInput.startsWith('https://')) return imageInput;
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

  const base64Img = toBase64Image(imageInput);
  if (!base64Img) return null;

  const configuredBackend = options.detector_backend || DEFAULT_DETECTOR;
  const backends = [...new Set([configuredBackend, 'retinaface', 'scrfd', 'mtcnn', 'ssd', 'opencv'])];

  for (const backend of backends) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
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

  // Facenet512 published EER threshold is 0.30 cosine distance.
  // Use 0.28 to support 3/4 & side-angle poses while still enforcing a 0.08 ambiguity margin.
  const threshold = options.threshold || 0.28;
  const allPairs = [];

  for (let i = 0; i < detectedFaces.length; i++) {
    const face = detectedFaces[i];
    if (!Array.isArray(face.embedding) || face.embedding.length === 0) continue;

    const faceVec = face.embedding;
    let faceNorm = 0;
    for (let k = 0; k < faceVec.length; k++) faceNorm += faceVec[k] * faceVec[k];
    faceNorm = Math.sqrt(faceNorm);

    for (const student of enrolledStudents) {
      let studentEmbedding = null;
      if (Array.isArray(student.faceDescriptor) &&
          student.faceDescriptor.length === face.embedding.length) {
        studentEmbedding = student.faceDescriptor;
      } else {
        studentEmbedding = await getProfileEmbedding(student);
      }
      if (!studentEmbedding || studentEmbedding.length !== face.embedding.length) continue;
      const dist = cosineDistance(face.embedding, studentEmbedding);
      if (dist <= threshold) {
        allPairs.push({ faceIndex: i, student, dist });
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

  for (const pair of allPairs) {
    const sid = pair.student._id.toString();
    if (assignedFaces.has(pair.faceIndex) || matchedStudentIds.has(sid)) continue;

    // Ambiguity check: best must beat 2nd-best by at least 0.08 cosine distance
    const facePairs = pairsByFace.get(pair.faceIndex) || [];
    const secondBest = facePairs.find(p => p.student._id.toString() !== sid);
    if (secondBest && pair.dist + 0.08 >= secondBest.dist) continue;

    assignedFaces.add(pair.faceIndex);
    matchedStudentIds.add(sid);
    assignments[pair.faceIndex] = {
      student: pair.student,
      // Scale: dist=0 → 99.5%, dist=threshold → 85%, clamped to [85, 99.5]
      confidence: Math.min(99.5, Math.max(85, Math.round(99.5 - (pair.dist / threshold) * 14.5)))
    };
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
