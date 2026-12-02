const fs = require('fs');
const path = require('path');
const User = require('../models/User');

/**
 * MetricsEdu Face++ (Megvii) Vision AI Service
 * Real-Time Face Detection, Group Photo Analysis & Student Recognition
 *
 * Official Face++ v3 REST API:
 * - POST /facepp/v3/detect          -> Detect all human faces in group or portrait photo
 * - POST /facepp/v3/compare         -> 1:1 facial biometric verification
 * - POST /facepp/v3/faceset/create  -> Create course FaceSet for 1:N search
 * - POST /facepp/v3/faceset/addface -> Add student face_tokens to FaceSet
 * - POST /facepp/v3/face/setuserid  -> Bind student._id to face_token
 * - POST /facepp/v3/search          -> Match each face in group photo against FaceSet
 */

const FACEPP_API_KEY = process.env.FACEPP_API_KEY || '';
const FACEPP_API_SECRET = process.env.FACEPP_API_SECRET || '';
const FACEPP_API_SERVER = process.env.FACEPP_API_SERVER || 'https://api-us.faceplusplus.com';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const photoTokenCache = new Map(); // Cache student profileImage -> { token, ts } for 24h
const TOKEN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function getCachedProfileToken(imgPath) {
  const cached = photoTokenCache.get(imgPath);
  if (cached && Date.now() - cached.ts < TOKEN_CACHE_TTL_MS) {
    return cached.token;
  }
  const faces = await detect(imgPath);
  if (faces && faces.length > 0 && faces[0].face_token) {
    photoTokenCache.set(imgPath, { token: faces[0].face_token, ts: Date.now() });
    return faces[0].face_token;
  }
  return null;
}

function hasApiCredentials() {
  return Boolean(FACEPP_API_KEY && FACEPP_API_SECRET);
}

/**
 * Prepare image payload for Face++ API (returns { type: 'image_base64' | 'image_url', value: string } or null)
 */
function prepareImagePayload(imageInput) {
  if (!imageInput) return null;

  if (typeof imageInput === 'string') {
    if (imageInput.startsWith('http://') || imageInput.startsWith('https://')) {
      return { type: 'image_url', value: imageInput };
    }
    if (imageInput.startsWith('data:image/')) {
      const parts = imageInput.split(',');
      return { type: 'image_base64', value: parts.length > 1 ? parts[1] : parts[0] };
    }

    let resolvedPath = imageInput;
    if (imageInput.startsWith('/uploads') || imageInput.startsWith('uploads')) {
      const clean = imageInput.replace(/^\//, '');
      const candidate1 = path.join(__dirname, '..', clean);
      const candidate2 = path.join(process.cwd(), 'server', clean);
      const candidate3 = path.join(__dirname, '..', '..', 'client', 'public', clean);
      resolvedPath = [candidate1, candidate2, candidate3].find(p => fs.existsSync(p)) || candidate1;
    } else if (imageInput.startsWith('/')) {
      const clean = imageInput.replace(/^\//, '');
      const candidatePublic = path.join(__dirname, '..', '..', 'client', 'public', clean);
      if (fs.existsSync(candidatePublic)) {
        resolvedPath = candidatePublic;
      }
    }
    if (fs.existsSync(resolvedPath)) {
      try {
        const fileBuf = fs.readFileSync(resolvedPath);
        return { type: 'image_base64', value: fileBuf.toString('base64') };
      } catch (err) {
        console.warn('[Face++] Could not read image path:', resolvedPath);
      }
    }

    if (imageInput.startsWith('/') && process.env.VERCEL_URL) {
      return { type: 'image_url', value: `https://${process.env.VERCEL_URL}${imageInput}` };
    }

    if (imageInput.length > 200 && !imageInput.includes(' ') && !imageInput.includes('/')) {
      return { type: 'image_base64', value: imageInput };
    }
  }

  if (Buffer.isBuffer(imageInput)) {
    return { type: 'image_base64', value: imageInput.toString('base64') };
  }

  return null;
}

/**
 * Helper to POST form-urlencoded requests to Face++ v3 API with retry on CONCURRENCY_LIMIT_EXCEEDED
 */
async function callFacePP(endpoint, paramsObj = {}, retries = 3) {
  if (!hasApiCredentials()) {
    throw new Error('Face++ API credentials (FACEPP_API_KEY, FACEPP_API_SECRET) are not configured.');
  }

  const body = new URLSearchParams();
  body.append('api_key', FACEPP_API_KEY);
  body.append('api_secret', FACEPP_API_SECRET);
  for (const [k, v] of Object.entries(paramsObj)) {
    if (v !== undefined && v !== null && v !== '') {
      body.append(k, String(v));
    }
  }

  const response = await fetch(`${FACEPP_API_SERVER}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  const data = await response.json();

  if (!response.ok || data.error_message) {
    if (data.error_message === 'CONCURRENCY_LIMIT_EXCEEDED' && retries > 0) {
      await sleep(500);
      return callFacePP(endpoint, paramsObj, retries - 1);
    }
    throw new Error(data.error_message || `Face++ HTTP ${response.status}`);
  }

  return data;
}

/**
 * Detect all faces in an image using Face++ REST API /detect
 */
async function detect(imageInput) {
  if (!hasApiCredentials()) {
    return [];
  }

  const payload = prepareImagePayload(imageInput);
  if (!payload) return [];

  try {
    const data = await callFacePP('/facepp/v3/detect', {
      [payload.type]: payload.value,
      return_attributes: 'gender,age'
    });

    const faces = data.faces || [];
    return faces.map(f => ({
      face_token: f.face_token,
      box: {
        x: f.face_rectangle?.left || 0,
        y: f.face_rectangle?.top || 0,
        width: f.face_rectangle?.width || 80,
        height: f.face_rectangle?.height || 80
      },
      attributes: f.attributes || {}
    }));
  } catch (apiErr) {
    console.warn('[Face++] Detect API call failed:', apiErr.message);
    throw apiErr;
  }
}

/**
 * Compare two faces using Face++ REST API /compare
 */
async function compare(imageOrToken1, imageOrToken2) {
  if (!hasApiCredentials()) {
    return { verified: false, confidence: 0, threshold: 70 };
  }

  const params = {};
  if (typeof imageOrToken1 === 'string' && imageOrToken1.length < 100 && !imageOrToken1.includes('/') && !imageOrToken1.includes('.')) {
    params.face_token1 = imageOrToken1;
  } else {
    const p1 = prepareImagePayload(imageOrToken1);
    if (!p1) return { verified: false, confidence: 0, threshold: 70 };
    params[p1.type === 'image_url' ? 'image_url1' : 'image_base64_1'] = p1.value;
  }

  if (typeof imageOrToken2 === 'string' && imageOrToken2.length < 100 && !imageOrToken2.includes('/') && !imageOrToken2.includes('.')) {
    params.face_token2 = imageOrToken2;
  } else {
    const p2 = prepareImagePayload(imageOrToken2);
    if (!p2) return { verified: false, confidence: 0, threshold: 70 };
    params[p2.type === 'image_url' ? 'image_url2' : 'image_base64_2'] = p2.value;
  }

  try {
    const data = await callFacePP('/facepp/v3/compare', params);
    const confidence = parseFloat(data.confidence) || 0;
    const threshold = Math.max(75.0, data.thresholds ? parseFloat(data.thresholds['1e-5']) || 76.5 : 76.5);
    return {
      verified: confidence >= threshold,
      confidence,
      threshold
    };
  } catch (apiErr) {
    console.warn('[Face++] Compare API call failed:', apiErr.message);
    return { verified: false, confidence: 0, threshold: 70 };
  }
}

/**
 * Ensure a FaceSet exists for the course and enrolled students with profile photos are indexed in it
 */
async function syncCourseFaceSet(outerId, enrolledStudents) {
  const startTime = Date.now();
  const MAX_SYNC_MS = 5500; // Stay well under Vercel's 10s serverless timeout

  // Create FaceSet if not existing (ignore FACESET_EXIST)
  try {
    await callFacePP('/facepp/v3/faceset/create', {
      outer_id: outerId,
      display_name: outerId
    });
  } catch (err) {
    if (!err.message.includes('FACESET_EXIST')) {
      console.warn('[Face++] faceset/create note:', err.message);
    }
  }

  const tokensToAdd = [];
  const detectedImageCache = new Map();

  for (const student of enrolledStudents) {
    if (Date.now() - startTime > MAX_SYNC_MS) {
      console.warn('[Face++] syncCourseFaceSet time budget reached, proceeding with indexed faces.');
      break;
    }

    // Skip students without a real profile photo
    if (!student.profileImage || student.profileImage.includes('logo.jpg')) {
      continue;
    }

    let token = student.faceppToken;
    if (!token) {
      // Avoid calling /detect multiple times for identical seeded profile images
      if (detectedImageCache.has(student.profileImage)) {
        continue;
      }

      try {
        const faces = await detect(student.profileImage);
        if (faces && faces.length > 0) {
          token = faces[0].face_token;
          detectedImageCache.set(student.profileImage, token);

          // Bind student._id as user_id on the face_token
          await callFacePP('/facepp/v3/face/setuserid', {
            face_token: token,
            user_id: student._id.toString()
          }).catch(uidErr => console.warn('[Face++] setuserid error:', uidErr.message));

          // Persist faceppToken on User record so we don't re-detect next time
          await User.findByIdAndUpdate(student._id, {
            $set: { faceppToken: token, faceRegistered: true }
          }).catch(() => {});
          student.faceppToken = token;
          tokensToAdd.push(token);
          await sleep(300); // Respect free-tier 3 QPS rate limit
        } else {
          detectedImageCache.set(student.profileImage, null);
        }
      } catch (detErr) {
        console.warn('[Face++] student profile detect error:', detErr.message);
      }
    } else {
      tokensToAdd.push(token);
    }
  }

  // Add tokens to FaceSet in batches of 5 (Face++ limit per addface call)
  for (let i = 0; i < tokensToAdd.length; i += 5) {
    const batch = tokensToAdd.slice(i, i + 5).join(',');
    try {
      await callFacePP('/facepp/v3/faceset/addface', {
        outer_id: outerId,
        face_tokens: batch
      });
    } catch (addErr) {
      console.warn('[Face++] faceset/addface note:', addErr.message);
    }
  }
}

/**
 * Match full classroom / group photo or student portrait against enrolled students via Face++
 */
async function matchClassroomPhoto(photoInput, enrolledStudents = [], options = {}) {
  // Require real Face++ API credentials for photo recognition
  if (!hasApiCredentials()) {
    return {
      success: false,
      engine: 'Face++',
      requiresApiKey: true,
      detections: [],
      matchedCount: 0,
      totalFaces: 0,
      message: 'Face++ API credentials (FACEPP_API_KEY and FACEPP_API_SECRET) are not configured on the server.'
    };
  }

  // 1. Detect all human faces in the uploaded photo (portrait or group photo)
  const detectedFaces = await detect(photoInput);

  if (!detectedFaces || detectedFaces.length === 0) {
    return {
      success: true,
      engine: 'Face++',
      detections: [],
      matchedCount: 0,
      totalFaces: 0,
      message: 'No human faces detected in the uploaded photo.'
    };
  }

  // Group candidates by unique profileImage to avoid redundant API calls
  const uniqueImagesMap = new Map();
  for (const s of enrolledStudents) {
    if (!s.profileImage || s.profileImage.includes('logo.jpg')) continue;
    if (!uniqueImagesMap.has(s.profileImage)) {
      uniqueImagesMap.set(s.profileImage, []);
    }
    uniqueImagesMap.get(s.profileImage).push(s);
  }

  const useFastCompare = uniqueImagesMap.size <= 12;
  const outerId = `metricsedu_${options.courseId || 'global'}_${options.division || 'all'}`.replace(/[^a-zA-Z0-9_-]/g, '_');

  if (!useFastCompare) {
    await syncCourseFaceSet(outerId, enrolledStudents);
  }

  const isGroupPhoto = detectedFaces.length > 1;
  const studentById = new Map(enrolledStudents.map(s => [s._id.toString(), s]));
  const studentByToken = new Map(
    enrolledStudents.filter(s => s.faceppToken).map(s => [s.faceppToken, s])
  );
  const matchedStudentIds = new Set();
  const faceAssignments = new Array(detectedFaces.length).fill(null);

  if (!useFastCompare) {
    for (let i = 0; i < detectedFaces.length; i++) {
      const face = detectedFaces[i];
      try {
        const searchRes = await callFacePP('/facepp/v3/search', {
          face_token: face.face_token,
          outer_id: outerId,
          return_result_count: 1
        });
        const topResult = searchRes.results?.[0];
        const threshold = isGroupPhoto
          ? Math.max(68.0, searchRes.thresholds ? parseFloat(searchRes.thresholds['1e-4']) || 69.1 : 69.1)
          : Math.max(72.0, searchRes.thresholds ? parseFloat(searchRes.thresholds['1e-5']) || 76.5 : 76.5);

        if (topResult && topResult.confidence >= threshold) {
          const candidate =
            (topResult.user_id && studentById.get(topResult.user_id)) ||
            (topResult.face_token && studentByToken.get(topResult.face_token));

          if (candidate && !matchedStudentIds.has(candidate._id.toString())) {
            matchedStudentIds.add(candidate._id.toString());
            faceAssignments[i] = {
              student: candidate,
              confidence: Number(parseFloat(topResult.confidence).toFixed(1))
            };
          }
        }
        if (i < detectedFaces.length - 1) await sleep(300);
      } catch (searchErr) {
        console.warn(`[Face++] search error for face #${i}:`, searchErr.message);
      }
    }
  }

  // Global Best-Match 1:1 Compare for any unassigned faces using cached profile face_tokens
  const unassignedIndices = detectedFaces
    .map((_, idx) => idx)
    .filter(idx => !faceAssignments[idx]);

  if (unassignedIndices.length > 0 && uniqueImagesMap.size > 0) {
    const uniqueEntries = Array.from(uniqueImagesMap.entries());
    // Pre-warm cached tokens for all unique student images (sequential to avoid free-tier concurrency limit)
    const imageTokens = new Map();
    for (const [imgPath, group] of uniqueEntries) {
      try {
        const dbToken = group.find(s => s.faceppToken)?.faceppToken;
        if (dbToken) photoTokenCache.set(imgPath, { token: dbToken, ts: Date.now() });
        const tok = await getCachedProfileToken(imgPath);
        if (tok) imageTokens.set(imgPath, tok);
      } catch {}
    }

    // Score (faceIndex, imgPath) pairs sequentially to respect free-tier concurrency, with early-accept at >= 90%
    const allScores = [];
    for (const faceIdx of unassignedIndices) {
      const faceToken = detectedFaces[faceIdx].face_token;
      for (const [imgPath, group] of uniqueEntries) {
        const target = imageTokens.get(imgPath) || imgPath;
        try {
          const cmp = await compare(faceToken, target);
          const reqThresh = isGroupPhoto ? 68.0 : Math.max(72.0, cmp.threshold || 76.5);
          if (cmp.confidence >= reqThresh) {
            allScores.push({ faceIdx, imgPath, group, confidence: cmp.confidence, ok: true });
            if (cmp.confidence >= 90.0) break; // Definitive biometric match
          }
        } catch {}
        await sleep(120);
      }
    }

    allScores.sort((a, b) => b.confidence - a.confidence);
    const assignedFaces = new Set();
    for (const match of allScores) {
      if (assignedFaces.has(match.faceIdx)) continue;
      const avail = match.group.find(s => !matchedStudentIds.has(s._id.toString()));
      if (!avail) continue;
      assignedFaces.add(match.faceIdx);
      matchedStudentIds.add(avail._id.toString());
      faceAssignments[match.faceIdx] = {
        student: avail,
        confidence: Number(parseFloat(match.confidence).toFixed(1))
      };
    }
  }

  const detectionResults = detectedFaces.map((face, i) => {
    const hit = faceAssignments[i];
    const isMatch = Boolean(hit?.student);
    return {
      faceIndex: i,
      box: face.box,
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
    engine: 'Face++',
    detections: detectionResults,
    matchedCount: matchedStudentIds.size,
    totalFaces: detectionResults.length
  };
}

module.exports = {
  FACEPP_API_KEY,
  FACEPP_API_SECRET,
  FACEPP_API_SERVER,
  hasApiCredentials,
  detect,
  compare,
  matchClassroomPhoto
};
