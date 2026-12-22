import { api } from '../services/api';

export async function photoFingerprint(file, compressed) {
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
  } catch {
    return (await api.fingerprintClassroomPhoto(compressed)).hash;
  }
}

function pixels(image, box, size) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  let signature = '';
  for (let i = 0; i < data.length; i += 4) {
    const gray = Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114);
    signature += gray.toString(16).padStart(2, '0');
  }
  return signature;
}

export function photoSignature(image) {
  const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
  return (width / height).toFixed(4) + ':' + pixels(image, { x: 0, y: 0, width, height }, 16);
}

export function reviewBox(image, box) {
  const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
  const x = Math.max(0, box.x), y = Math.max(0, box.y);
  const w = Math.min(box.width, width - x), h = Math.min(box.height, height - y);
  if (w <= 0 || h <= 0) return null;
  return { box: { x: x / width, y: y / height, width: w / width, height: h / height },
    regionSignature: pixels(image, { x, y, width: w, height: h }, 8) };
}

function overlap(a, b) {
  const area = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return area / Math.max(1e-9, a.width * a.height + b.width * b.height - area);
}

function regionSimilar(a, b) {
  if (!a || !b || a.length !== 128 || b.length !== 128) return false;
  let total = 0, changed = 0;
  for (let i = 0; i < 128; i += 2) {
    const difference = Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16));
    total += difference;
    if (difference > 25) changed++;
  }
  return total / 64 <= 9 && changed / 64 <= 0.15;
}

function descriptorSimilar(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 128 || b.length !== 128) return false;
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const difference = a[i] - b[i];
    sum += difference * difference;
  }
  return Math.sqrt(sum) <= 0.55;
}

export function applyPhotoReview(result, review, image, students) {
  if (!result || !review?.corrections?.length) return result;
  const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
  const toPixels = b => ({ x: b.x * width, y: b.y * height, width: b.width * width, height: b.height * height });
  const normalize = b => ({ x: b.x / width, y: b.y / height, width: b.width / width, height: b.height / height });
  const corrections = [...review.corrections].reverse();
  const sameImage = review.exact || review.strongMatch;
  const used = new Set();
  const detections = [];
  for (const detection of result.detections || []) {
    if (!detection.box) { detections.push(detection); continue; }
    const box = normalize(detection.box);
    const signature = reviewBox(image, detection.box)?.regionSignature;
    const descriptorMatch = c => descriptorSimilar(detection.descriptor, c.faceDescriptor);
    const index = corrections.findIndex((c, candidateIndex) => !used.has(candidateIndex) &&
      (descriptorMatch(c) || ((overlap(box, c.box) >= 0.2 || regionSimilar(signature, c.regionSignature)) &&
        (sameImage || regionSimilar(signature, c.regionSignature)))));
    if (index < 0) { detections.push(detection); continue; }
    used.add(index);
    const correction = corrections[index];
    if (correction.action === 'remove') continue;
    const student = correction.action === 'assign' ? students.find(s => s._id === correction.studentId) : null;
    detections.push({ ...detection, isMatch: Boolean(student), student: student || null, confidence: student ? 100 : 0 });
  }
  let nextIndex = Math.max(-1, ...(result.detections || []).map(d => d.faceIndex ?? -1)) + 1;
  for (let i = 0; i < corrections.length; i++) {
    const c = corrections[i];
    if (used.has(i) || c.action !== 'assign' || corrections.slice(0, i).some(newer => overlap(newer.box, c.box) >= 0.55)) continue;
    const box = toPixels(c.box);
    if (!sameImage && !regionSimilar(reviewBox(image, box)?.regionSignature, c.regionSignature)) continue;
    const student = students.find(s => s._id === c.studentId);
    if (student) detections.push({ faceIndex: nextIndex++, box, student, isMatch: true, confidence: 100, descriptor: [] });
  }
  return { ...result, detections, totalFaces: detections.length,
    matchedCount: detections.filter(d => d.isMatch).length };
}
