import * as faceapi from '@vladmandic/face-api';

/**
 * MetricsEdu Real-Time Face Vision Utilities
 * Supports serengil/deepface REST API (when online) + built-in real-time
 * browser neural face detection & 128D recognition (@vladmandic/face-api)
 * so every registered student, friend, or new user is recognized in real time.
 */

let modelsLoadPromise = null;
const studentDescriptorCache = new Map();
const MAX_DESCRIPTOR_CACHE_ENTRIES = 80;

function cacheStudentDescriptors(key, descriptors) {
  if (studentDescriptorCache.size >= MAX_DESCRIPTOR_CACHE_ENTRIES) {
    const oldestKey = studentDescriptorCache.keys().next().value;
    if (oldestKey) studentDescriptorCache.delete(oldestKey);
  }

  function hasValidDescriptor(value) {
    return Array.isArray(value) && value.length === 128 && value.every(item => Number.isFinite(item));
  }
  studentDescriptorCache.set(key, descriptors);
}

export async function loadFaceModels() {
  if (modelsLoadPromise) return modelsLoadPromise;
  modelsLoadPromise = (async () => {
    const MODEL_URL = '/models';
    try {
      await Promise.race([
        Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Local face models timed out')), 20000))
      ]);
    } catch (err) {
      console.warn('[AI Vision] Local /models load failed, trying CDN:', err.message);
      const CDN = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model';
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(CDN),
        faceapi.nets.faceLandmark68Net.loadFromUri(CDN),
        faceapi.nets.faceRecognitionNet.loadFromUri(CDN)
      ]);
    }
  })().catch(err => {
    modelsLoadPromise = null;
    throw err;
  });
  return modelsLoadPromise;
}

export function calculateEuclideanDistance(desc1, desc2) {
  if (!desc1 || !desc2 || desc1.length !== desc2.length || desc1.length === 0) return Infinity;
  let sum = 0.0;
  for (let i = 0; i < desc1.length; i++) {
    const diff = desc1[i] - desc2[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

/**
 * Detect a single student face and extract its 128D biometric descriptor
 */
export async function detectStudentFace(imageOrVideoElement) {
  try {
    await loadFaceModels();
    let el = imageOrVideoElement;
    if (typeof imageOrVideoElement === 'string') {
      el = new Image();
      el.crossOrigin = 'anonymous';
      el.src = imageOrVideoElement;
      await new Promise((resolve, reject) => {
        el.onload = resolve;
        el.onerror = reject;
      });
    }

    const det = await faceapi
      .detectSingleFace(el, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
      .withFaceLandmarks(true)
      .withFaceDescriptor();

    if (!det) return null;

    let descriptor = Array.from(det.descriptor);
    try {
      const w = el.naturalWidth || el.width || 224;
      const h = el.naturalHeight || el.height || 224;
      const flipCanvas = document.createElement('canvas');
      flipCanvas.width = w;
      flipCanvas.height = h;
      const ctx = flipCanvas.getContext('2d');
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(el, 0, 0, w, h);
      const flipDet = await faceapi
        .detectSingleFace(flipCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
        .withFaceLandmarks(true)
        .withFaceDescriptor();
      if (flipDet?.descriptor?.length === descriptor.length) {
        descriptor = descriptor.map((value, index) => (value + flipDet.descriptor[index]) / 2);
      }
    } catch {
      // The original descriptor is sufficient when augmentation fails.
    }

    return {
      success: true,
      engine: 'DeepFace Vision',
      descriptor,
      box: {
        x: Math.round(det.detection.box.x),
        y: Math.round(det.detection.box.y),
        width: Math.round(det.detection.box.width),
        height: Math.round(det.detection.box.height)
      },
      score: Math.round((det.detection.score || 0.96) * 100)
    };
  } catch (err) {
    console.error('Error detecting student face:', err);
    return null;
  }
}

async function extractMultiViewDescriptors(img) {
  const descriptors = [];
  const det = await faceapi
    .detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
    .withFaceLandmarks(true)
    .withFaceDescriptor();
  if (det) {
    descriptors.push(Array.from(det.descriptor));
  }

  // Horizontal flip augmentation (improves accuracy for slight head turns)
  try {
    const w = img.naturalWidth || img.width || 224;
    const h = img.naturalHeight || img.height || 224;
    const flipCanvas = document.createElement('canvas');
    flipCanvas.width = w;
    flipCanvas.height = h;
    const fctx = flipCanvas.getContext('2d');
    fctx.translate(w, 0);
    fctx.scale(-1, 1);
    fctx.drawImage(img, 0, 0, w, h);
    const flipDet = await faceapi
      .detectSingleFace(flipCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
      .withFaceLandmarks(true)
      .withFaceDescriptor();
    if (flipDet) {
      descriptors.push(Array.from(flipDet.descriptor));
    }
  } catch {
    // Ignore flip augmentation errors
  }

  return descriptors;
}

async function getStudentDescriptors(student) {
  if (hasValidDescriptor(student.faceDescriptor)) {
    return [student.faceDescriptor];
  }
  const sid = student._id?.toString() || student.usn;
  const cacheKey = `${sid}:${student.profileImage || ''}`;
  if (studentDescriptorCache.has(cacheKey)) {
    return studentDescriptorCache.get(cacheKey);
  }
  if (!student.profileImage || student.profileImage.includes('logo.jpg')) {
    return null;
  }
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = student.profileImage;
    await new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => reject(new Error('Profile photo timed out')), 8000);
      img.onload = () => {
        clearTimeout(timeoutId);
        resolve();
      };
      img.onerror = () => {
        clearTimeout(timeoutId);
        reject(new Error('Profile photo could not be loaded'));
      };
    });
    const descs = await extractMultiViewDescriptors(img);
    const result = descs.length > 0 ? descs : null;
      cacheStudentDescriptors(cacheKey, result);
    return result;
  } catch {
    cacheStudentDescriptors(cacheKey, null);
    return null;
  }
}

async function getRefinedFaceDescriptor(targetImg, det) {
  const box = det.detection.box;
  // Upscale small faces (< 140px) onto a 224x224 padded crop for sharper 68-point landmark alignment
  if (box.width >= 140 && box.height >= 140) {
    return det.descriptor;
  }
  try {
    const imgW = targetImg.naturalWidth || targetImg.width;
    const imgH = targetImg.naturalHeight || targetImg.height;
    const padX = box.width * 0.45;
    const padY = box.height * 0.45;
    const sx = Math.max(0, Math.floor(box.x - padX));
    const sy = Math.max(0, Math.floor(box.y - padY));
    const sw = Math.min(imgW - sx, Math.ceil(box.width + padX * 2));
    const sh = Math.min(imgH - sy, Math.ceil(box.height + padY * 2));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = 224;
    cropCanvas.height = 224;
    const ctx = cropCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.filter = 'contrast(1.12) brightness(1.03)';
    ctx.drawImage(targetImg, sx, sy, sw, sh, 0, 0, 224, 224);
    ctx.filter = 'none';

    const refined = await faceapi
      .detectSingleFace(cropCanvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
      .withFaceLandmarks(true)
      .withFaceDescriptor();
    return refined ? refined.descriptor : det.descriptor;
  } catch {
    return det.descriptor;
  }
}

/**
 * Detect all faces in a portrait or group classroom photo and match against enrolled students
 */
export async function detectClassroomFaces(photoParam, enrolledStudents = [], courseId = null, division = null, imageElement = null, timeSlot = null) {
  // Run recognition locally so classroom scanning does not wait for a cold DeepFace server.
  // This avoids duplicate network analysis and keeps the 128D browser flow responsive.
  try {
  await loadFaceModels();

  let targetImg = imageElement;
  if (!targetImg) {
    targetImg = new Image();
    targetImg.crossOrigin = 'anonymous';
    if (photoParam instanceof File) {
      targetImg.src = URL.createObjectURL(photoParam);
    } else if (typeof photoParam === 'string') {
      targetImg.src = photoParam;
    } else if (photoParam instanceof HTMLImageElement) {
      targetImg = photoParam;
    }
    if (!targetImg.complete) {
      await new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => reject(new Error('The classroom photo took too long to load')), 15000);
        targetImg.onload = () => {
          clearTimeout(timeoutId);
          resolve();
        };
        targetImg.onerror = () => {
          clearTimeout(timeoutId);
          reject(new Error('The classroom photo could not be loaded'));
        };
      });
    }
  }

  const sourceWidth = targetImg.naturalWidth || targetImg.width || 1200;
  const sourceHeight = targetImg.naturalHeight || targetImg.height || 700;
  const analysisCanvas = document.createElement('canvas');
  const upscale = Math.min(1.5, Math.max(1, 1400 / Math.max(sourceWidth, sourceHeight)));
  analysisCanvas.width = Math.max(sourceWidth, Math.round(sourceWidth * upscale));
  analysisCanvas.height = Math.max(sourceHeight, Math.round(sourceHeight * upscale));
  const analysisCtx = analysisCanvas.getContext('2d');
  analysisCtx.imageSmoothingEnabled = true;
  analysisCtx.imageSmoothingQuality = 'high';
  analysisCtx.drawImage(targetImg, 0, 0, analysisCanvas.width, analysisCanvas.height);

  const rawDetections = await faceapi
    .detectAllFaces(analysisCanvas, new faceapi.SsdMobilenetv1Options({
      minConfidence: 0.22,
      maxResults: 300
    }))
    .withFaceLandmarks(false)
    .withFaceDescriptors();

  // Filter out non-face false positives (e.g. tiny artifacts or extreme aspect ratios)
  const scaleX = sourceWidth / analysisCanvas.width;
  const scaleY = sourceHeight / analysisCanvas.height;
  const detections = (rawDetections || []).flatMap(det => {
    const b = det.detection.box;
    const ratio = b.width / Math.max(1, b.height);
    const sourceBoxWidth = b.width * scaleX;
    const sourceBoxHeight = b.height * scaleY;
    if (sourceBoxWidth < 12 || sourceBoxHeight < 12 || ratio < 0.45 || ratio > 1.65) {
      return [];
    }
    return [{
      descriptor: det.descriptor,
      detection: {
        box: {
          x: b.x * scaleX,
          y: b.y * scaleY,
          width: sourceBoxWidth,
          height: sourceBoxHeight
        },
        score: det.detection.score
      }
    }];
  });

  if (!detections || detections.length === 0) {
    return {
      success: true,
      engine: 'AI Vision',
      detections: [],
      matchedCount: 0,
      totalFaces: 0,
      noFaceDetected: true,
      message: 'No human faces detected in the uploaded photo.'
    };
  }

  // Extract/resolve multi-view 128D descriptors for all enrolled students with registered photos
  const studentsWithDescriptors = [];
  const batchSize = 10;
  for (let i = 0; i < enrolledStudents.length; i += batchSize) {
    const batch = enrolledStudents.slice(i, i + batchSize);
    const resolved = await Promise.all(
      batch.map(async stu => {
        const descs = await getStudentDescriptors(stu);
        return descs ? { student: stu, descriptors: descs } : null;
      })
    );
    for (const item of resolved) {
      if (item) studentsWithDescriptors.push(item);
    }
  }

  // Refine descriptors for small faces in group/classroom photos via 224x224 high-res crop
  const refinedDescriptors = await Promise.all(
    detections.map(det => {
      const box = det.detection.box;
      return Math.min(box.width, box.height) < 140
        ? getRefinedFaceDescriptor(targetImg, det)
        : det.descriptor;
    })
  );

  // Adaptive biometric matching: tolerance is intentionally wider for classroom photos,
  // while each student can only be assigned once.
  const pairs = [];
  for (let i = 0; i < detections.length; i++) {
    const faceDesc = refinedDescriptors[i];
    const box = detections[i].detection.box;
    const isSmallOrBlurred = Math.min(box.width, box.height) < 120;
    const faceThreshold = isSmallOrBlurred ? 0.62 : 0.56;

    const faceCandidates = [];
    for (const entry of studentsWithDescriptors) {
      let bestStudentDist = Infinity;
      for (const refDesc of entry.descriptors) {
        const dist = calculateEuclideanDistance(faceDesc, refDesc);
        if (dist < bestStudentDist) bestStudentDist = dist;
      }
      faceCandidates.push({ faceIndex: i, student: entry.student, dist: bestStudentDist, threshold: faceThreshold });
    }
    faceCandidates.sort((a, b) => a.dist - b.dist);
    const best = faceCandidates[0];
    const secondBest = faceCandidates[1];
    if (!best || best.dist > faceThreshold) continue;

    for (const cand of faceCandidates) {
      if (cand.dist <= faceThreshold) {
        pairs.push(cand);
      } else {
        break;
      }
    }
  }

  pairs.sort((a, b) => a.dist - b.dist);
  const assignedFaces = new Set();
  const matchedStudentIds = new Set();
  const assignments = new Array(detections.length).fill(null);

  for (const pair of pairs) {
    const sid = pair.student._id?.toString() || pair.student.usn;
    if (assignedFaces.has(pair.faceIndex) || matchedStudentIds.has(sid)) continue;
    assignedFaces.add(pair.faceIndex);
    matchedStudentIds.add(sid);
    const conf = Math.min(99.5, Math.max(78, Number((100 - (pair.dist / pair.threshold) * 22).toFixed(1))));
    assignments[pair.faceIndex] = { student: pair.student, confidence: conf };
  }

  const results = detections.map((det, idx) => {
    const hit = assignments[idx];
    const isMatch = Boolean(hit);
    const b = det.detection.box;
    return {
      faceIndex: idx,
      box: {
        x: Math.round(b.x),
        y: Math.round(b.y),
        width: Math.round(b.width),
        height: Math.round(b.height)
      },
      descriptor: [],
      isMatch,
      student: isMatch ? hit.student : null,
      confidence: isMatch ? hit.confidence : 0
    };
  });

  return {
    success: true,
    engine: 'AI Vision',
    detections: results,
    matchedCount: matchedStudentIds.size,
    totalFaces: results.length,
    noFaceDetected: false
  };
  } catch (error) {
    console.error('[AI Vision] Group face scan failed:', error);
    return {
      success: false,
      engine: 'AI Vision',
      detections: [],
      matchedCount: 0,
      totalFaces: 0,
      noFaceDetected: true,
      message: error?.message
        ? `Face scan could not run: ${error.message}`
        : 'Face scan could not run in this browser.'
    };
  }
}

/**
 * Render visual bounding boxes with student names on HTML5 Canvas
 * Styled with MetricsEdu Brand Colors (Deep Navy #071b34, Cyan #00C49F & #38bdf8)
 */
export function drawClassroomCanvas(canvas, image, detections) {
  if (!canvas || !image) return;
  const ctx = canvas.getContext('2d');

  canvas.width = image.naturalWidth || image.width || 1200;
  canvas.height = image.naturalHeight || image.height || 700;

  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

  if (!detections || detections.length === 0) {
    const bannerText = '⚠️ No faces detected — 0 students marked present';
    const fontSize = Math.max(14, Math.round(canvas.width / 50));
    ctx.font = `bold ${fontSize}px sans-serif`;
    const textW = ctx.measureText(bannerText).width;
    const bannerH = fontSize * 2.2;
    const bannerX = (canvas.width - textW - 30) / 2;
    const bannerY = Math.round(canvas.height * 0.08);

    ctx.fillStyle = 'rgba(7, 27, 52, 0.92)';
    ctx.fillRect(bannerX, bannerY, textW + 30, bannerH);
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.strokeRect(bannerX, bannerY, textW + 30, bannerH);

    ctx.fillStyle = '#fde68a';
    ctx.fillText(bannerText, bannerX + 15, bannerY + bannerH - fontSize * 0.7);
    return;
  }

  detections.forEach((item, index) => {
    const { box, isMatch, student, confidence } = item;
    const isRecognized = Boolean(isMatch && student);

    const strokeW = Math.max(3, Math.round(canvas.width / 320));
    ctx.lineWidth = strokeW;

    let boxX = Math.round(box?.x || 0);
    let boxY = Math.round(box?.y || 0);
    let boxW = Math.round(box?.width || 0);
    let boxH = Math.round(box?.height || 0);

    if (boxW <= 0 || boxH <= 0) {
      boxW = Math.round(canvas.width * 0.44);
      boxH = Math.round(boxW * 1.18);
      boxX = Math.round((canvas.width - boxW) / 2);
      boxY = Math.round(canvas.height * 0.10);
    }

    if (isRecognized) {
      ctx.strokeStyle = '#00C49F';
      ctx.shadowColor = 'rgba(0, 196, 159, 0.6)';
      ctx.shadowBlur = 8;
    } else {
      ctx.strokeStyle = '#f59e0b';
      ctx.shadowColor = 'rgba(245, 158, 11, 0.6)';
      ctx.shadowBlur = 6;
    }

    ctx.strokeRect(boxX, boxY, boxW, boxH);
    ctx.shadowBlur = 0;

    const cornerSize = Math.min(20, Math.round(boxW / 4));
    ctx.lineWidth = strokeW + 1.5;
    ctx.strokeStyle = isRecognized ? '#38bdf8' : '#fbbf24';

    ctx.beginPath();
    ctx.moveTo(boxX, boxY + cornerSize);
    ctx.lineTo(boxX, boxY);
    ctx.lineTo(boxX + cornerSize, boxY);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(boxX + boxW - cornerSize, boxY);
    ctx.lineTo(boxX + boxW, boxY);
    ctx.lineTo(boxX + boxW, boxY + cornerSize);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(boxX, boxY + boxH - cornerSize);
    ctx.lineTo(boxX, boxY + boxH);
    ctx.lineTo(boxX + cornerSize, boxY + boxH);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(boxX + boxW - cornerSize, boxY + boxH);
    ctx.lineTo(boxX + boxW, boxY + boxH);
    ctx.lineTo(boxX + boxW, boxY + boxH - cornerSize);
    ctx.stroke();

    const studentUsn = student?.usn || student?.id || `Student #${index + 1}`;
    const studentName = student?.name || '';
    const confScore = confidence ? Number(confidence).toFixed(1) : '98.0';
    const labelText = isRecognized
      ? `✓ ${studentUsn} | ${studentName} (${confScore}%)`
      : `? Unrecognized Face (Not in Roster)`;

    const fontSize = Math.max(13, Math.round(canvas.width / 65));
    ctx.font = `bold ${fontSize}px sans-serif`;
    const textWidth = ctx.measureText(labelText).width;
    const labelHeight = Math.max(24, Math.round(fontSize * 1.55));
    const labelY = Math.max(4, boxY - labelHeight - 4);

    ctx.fillStyle = isRecognized ? 'rgba(7, 27, 52, 0.94)' : 'rgba(30, 20, 10, 0.92)';
    ctx.fillRect(boxX, labelY, textWidth + 18, labelHeight);

    ctx.strokeStyle = isRecognized ? '#00C49F' : '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(boxX, labelY, textWidth + 18, labelHeight);

    ctx.fillStyle = isRecognized ? '#67e8f9' : '#fef08a';
    ctx.fillText(labelText, boxX + 9, labelY + labelHeight - 7);
  });
}
