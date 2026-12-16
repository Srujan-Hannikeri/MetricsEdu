const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SOURCE_SIZE_BYTES = 25 * 1024 * 1024;
const MAX_PROFILE_DIMENSION = 512;

function loadImage(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file).then(bitmap => ({
      image: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close()
    }));
  }

  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  return new Promise((resolve, reject) => {
    image.onload = () => resolve({
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cleanup: () => URL.revokeObjectURL(url)
    });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not read the selected photo. Choose a valid JPEG, PNG, or WebP image.'));
    };
  });
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Could not prepare the selected photo for upload.'));
    }, 'image/webp', 0.82);
  });
}

export async function compressClassroomPhoto(file) {
  if (!SUPPORTED_IMAGE_TYPES.has(file?.type)) {
    throw new Error('Choose a JPEG, PNG, or WebP classroom photo.');
  }
  if (file.size > MAX_SOURCE_SIZE_BYTES) {
    throw new Error('This photo is larger than 25 MB. Choose a smaller image.');
  }

  const loadedImage = await loadImage(file);
  try {
    const maxDimension = 1600;
    const scale = Math.min(1, maxDimension / Math.max(loadedImage.width, loadedImage.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(loadedImage.width * scale));
    canvas.height = Math.max(1, Math.round(loadedImage.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Photo processing is unavailable in this browser.');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(loadedImage.image, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas);
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'classroom';
    return new File([blob], `${baseName}.webp`, {
      type: 'image/webp',
      lastModified: file.lastModified
    });
  } finally {
    loadedImage.cleanup();
  }
}

export async function compressProfilePhoto(file) {
  if (!SUPPORTED_IMAGE_TYPES.has(file?.type)) {
    throw new Error('Choose a JPEG, PNG, or WebP profile photo.');
  }
  if (file.size > MAX_SOURCE_SIZE_BYTES) {
    throw new Error('This photo is larger than 25 MB. Choose a smaller image.');
  }

  let loadedImage;
  try {
    loadedImage = await loadImage(file);
  } catch {
    throw new Error('Could not read the selected photo. Choose a valid JPEG, PNG, or WebP image.');
  }

  try {
    const scale = Math.min(1, MAX_PROFILE_DIMENSION / Math.max(loadedImage.width, loadedImage.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(loadedImage.width * scale));
    canvas.height = Math.max(1, Math.round(loadedImage.height * scale));

    const context = canvas.getContext('2d');
    if (!context) throw new Error('Photo processing is unavailable in this browser.');
    context.drawImage(loadedImage.image, 0, 0, canvas.width, canvas.height);

    const blob = await canvasToBlob(canvas);
    if (!SUPPORTED_IMAGE_TYPES.has(blob.type)) {
      throw new Error('This browser could not prepare the photo in a supported format.');
    }

    const extension = blob.type === 'image/webp' ? '.webp' : blob.type === 'image/png' ? '.png' : '.jpg';
    const baseName = file.name.replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}${extension}`, {
      type: blob.type,
      lastModified: file.lastModified
    });
  } finally {
    loadedImage.cleanup();
  }
}
