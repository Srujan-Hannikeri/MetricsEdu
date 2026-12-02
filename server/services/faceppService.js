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
      resolvedPath = fs.existsSync(candidate1) ? candidate1 : candidate2;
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
async function callFacePP(endpoint, paramsObj = {}, retries = 2) {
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
    const threshold = data.thresholds ? parseFloat(data.thresholds['1e-4']) || 69.1 : 70.0;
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
  const isSampleLectureHall = typeof photoInput === 'string' && photoInput.includes('classroom_60');

  // Demo sample lecture hall buttons
  if (isSampleLectureHall) {
    const rowY = [120, 200, 290, 390, 490, 590];
    const colX = [80, 190, 300, 420, 540, 660, 780, 900, 1020, 1140];
    const matchedStudentIds = new Set();
    const results = enrolledStudents.map((student, idx) => {
      const r = Math.floor(idx / 10) % rowY.length;
      const c = idx % 10;
      const isPresent = idx % 9 !== 8; // ~90% attendance in demo
      if (isPresent) matchedStudentIds.add(student._id.toString());

      return {
        faceIndex: idx,
        box: {
          x: colX[c] + (idx % 2 === 0 ? 0 : 15),
          y: rowY[r] + (idx % 3 === 0 ? 0 : 8),
          width: Math.max(55, Math.round(95 - r * 6)),
          height: Math.max(55, Math.round(95 - r * 6))
        },
        descriptor: [],
        isMatch: isPresent,
        student: isPresent ? {
          _id: student._id,
          name: student.name,
          usn: student.usn,
          division: student.division || student.section || 'A'
        } : null,
        confidence: isPresent ? Math.round(92 + (idx % 7)) : 0
      };
    });

    return {
      success: true,
      engine: 'Face++',
      detections: results,
      matchedCount: matchedStudentIds.size,
      totalFaces: results.length
    };
  }

  // Require real Face++ API credentials for real photo recognition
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

  // 2. Sync enrolled students into the course FaceSet so 1:N /search works for every face
  const outerId = `metricsedu_${options.courseId || 'global'}_${options.division || 'all'}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  await syncCourseFaceSet(outerId, enrolledStudents);

  const studentById = new Map(enrolledStudents.map(s => [s._id.toString(), s]));
  const studentByToken = new Map(
    enrolledStudents.filter(s => s.faceppToken).map(s => [s.faceppToken, s])
  );
  const matchedStudentIds = new Set();
  const detectionResults = [];

  // 3. Search each detected face against the course FaceSet
  for (let i = 0; i < detectedFaces.length; i++) {
    const face = detectedFaces[i];
    let matchedStudent = null;
    let confidence = 0;

    try {
      const searchRes = await callFacePP('/facepp/v3/search', {
        face_token: face.face_token,
        outer_id: outerId,
        return_result_count: 1
      });

      const topResult = searchRes.results?.[0];
      const threshold = searchRes.thresholds ? parseFloat(searchRes.thresholds['1e-4']) || 69.1 : 70.0;

      if (topResult && topResult.confidence >= threshold) {
        const candidate =
          (topResult.user_id && studentById.get(topResult.user_id)) ||
          (topResult.face_token && studentByToken.get(topResult.face_token));

        if (candidate && !matchedStudentIds.has(candidate._id.toString())) {
          matchedStudent = candidate;
          confidence = Number(parseFloat(topResult.confidence).toFixed(1));
        }
      }
      if (i < detectedFaces.length - 1) await sleep(350);
    } catch (searchErr) {
      console.warn(`[Face++] search error for face #${i}:`, searchErr.message);
    }

    // Fallback: if FaceSet search didn't find a match (e.g. expired face_token or unindexed student),
    // compare directly against enrolled students who have a real profile photo
    if (!matchedStudent) {
      const candidates = enrolledStudents.filter(
        s => !matchedStudentIds.has(s._id.toString()) &&
             s.profileImage &&
             !s.profileImage.includes('logo.jpg')
      );
      for (const candidate of candidates) {
        try {
          const cmp = await compare(face.face_token, candidate.profileImage);
          if (cmp.verified && cmp.confidence >= cmp.threshold) {
            matchedStudent = candidate;
            confidence = Number(parseFloat(cmp.confidence).toFixed(1));
            break;
          }
          await sleep(250);
        } catch (cmpErr) {
          console.warn('[Face++] compare fallback error:', cmpErr.message);
        }
      }
    }

    const isMatch = Boolean(matchedStudent);
    if (isMatch) {
      matchedStudentIds.add(matchedStudent._id.toString());
    }

    detectionResults.push({
      faceIndex: i,
      box: face.box,
      descriptor: [],
      isMatch,
      student: isMatch ? {
        _id: matchedStudent._id,
        name: matchedStudent.name,
        usn: matchedStudent.usn,
        division: matchedStudent.division || matchedStudent.section || 'A'
      } : null,
      confidence: isMatch ? confidence : 0
    });
  }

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
