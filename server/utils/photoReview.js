const crypto = require('crypto');

const validSignature = value => typeof value === 'string' &&
  /^(?:[0-9]{1,3}\.[0-9]{4}):[a-f0-9]{512}$/.test(value);

function photoDifference(a, b) {
  if (!validSignature(a) || !validSignature(b)) return Infinity;
  const [ar, ap] = a.split(':'), [br, bp] = b.split(':');
  if (Math.abs(Number(ar) - Number(br)) / Number(ar) > 0.03) return Infinity;
  const av = Buffer.from(ap, 'hex'), bv = Buffer.from(bp, 'hex');
  let total = 0, changed = 0;
  for (let i = 0; i < av.length; i++) {
    const diff = Math.abs(av[i] - bv[i]);
    total += diff;
    if (diff > 24) changed++;
  }
  const mean = total / av.length;
  return mean <= 12 && changed / av.length <= 0.2 ? mean : Infinity;
}

const reviewId = (course, kind, reference) =>
  crypto.createHash('sha256').update(JSON.stringify([String(course), kind, reference])).digest('hex');

module.exports = { validSignature, photoDifference, reviewId };
