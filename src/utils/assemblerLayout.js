/**
 * Shared layout, sizing, margin, and image optimization helpers
 * for PDF and Word (.docx) document assembly.
 */

export const MM_TO_PX_96 = 96 / 25.4;
export const MM_TO_TWIPS = 56.7;

export const PAGE_SIZES_MM = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
  legal: { width: 215.9, height: 355.6 }
};

export const MARGIN_PRESETS = {
  narrow: { label: 'Narrow (12.7 mm)', top: 12.7, bottom: 12.7, left: 12.7, right: 12.7 },
  normal: { label: 'Normal (25.4 mm)', top: 25.4, bottom: 25.4, left: 25.4, right: 25.4 },
  moderate: { label: 'Moderate (25.4 / 19.05 mm)', top: 25.4, bottom: 25.4, left: 19.05, right: 19.05 },
  compact: { label: 'Compact (10 mm)', top: 10, bottom: 10, left: 10, right: 10 },
  custom: { label: 'Custom (mm)', top: 15, bottom: 15, left: 15, right: 15 }
};

/**
 * Resolves { top, bottom, left, right } margins in millimeters.
 * @param {Object} options
 * @returns {{ top: number, bottom: number, left: number, right: number }}
 */
export function resolveMargins(options = {}) {
  const { marginPreset = 'narrow', margin = 12.7, customMargins } = options;

  if (marginPreset === 'custom') {
    if (customMargins && typeof customMargins === 'object') {
      return {
        top: Math.max(0, Number(customMargins.top) || 0),
        bottom: Math.max(0, Number(customMargins.bottom) || 0),
        left: Math.max(0, Number(customMargins.left) || 0),
        right: Math.max(0, Number(customMargins.right) || 0)
      };
    }
    const val = Math.max(0, Number(margin) || 0);
    return { top: val, bottom: val, left: val, right: val };
  }

  const preset = MARGIN_PRESETS[marginPreset];
  if (preset) {
    return {
      top: preset.top,
      bottom: preset.bottom,
      left: preset.left,
      right: preset.right
    };
  }

  const fallback = Math.max(0, Number(margin) || 12.7);
  return { top: fallback, bottom: fallback, left: fallback, right: fallback };
}

/**
 * Sorts folder keys numerically when possible, falling back to localeCompare.
 * @param {Array<string>} keys
 * @returns {Array<string>}
 */
export function sortFolderNumbers(keys) {
  return [...keys].sort((a, b) => {
    const numA = parseInt(a, 10);
    const numB = parseInt(b, 10);
    if (!isNaN(numA) && !isNaN(numB)) {
      return numA - numB;
    }
    return a.localeCompare(b);
  });
}

/**
 * Computes the lookup key for a given entry's label, respecting separateLabelsByZip.
 */
export function getEntryLabelKey(entry, separateLabelsByZip = false) {
  if (!entry) return '';
  return separateLabelsByZip && entry.zipName
    ? `${entry.label} | ${entry.zipName}`
    : entry.label;
}

/**
 * Computes physical image dimensions in millimeters for an entry,
 * supporting 1:1 original size, no-enlarge guard, per-label overrides, and page boundary clamping.
 *
 * @param {Object} params
 * @param {{ width: number, height: number }} params.dims - Natural image pixel dimensions
 * @param {number} params.contentWidthMm - Printable page width in mm
 * @param {number} params.maxAvailableHeightMm - Printable page height (minus label) in mm
 * @param {string} params.sizeMode - 'original' | 'fitWidth'
 * @param {number} params.imageScale - Global scale percentage (e.g. 100)
 * @param {boolean} params.preventEnlarge - When true, never enlarge small crops above native size (unless explicitly overridden per-label)
 * @param {string} params.labelKey - Label key for per-label overrides
 * @param {Object} params.labelScales - Map of { [labelKey]: { mode: 'inherit'|'custom'|'fitWidth', scale: number } }
 * @param {number} params.renderScale - Crop render scale (default 3.0 = 216 DPI)
 * @returns {{ widthMm: number, heightMm: number }}
 */
export function computeEntryDimensionsMm({
  dims,
  contentWidthMm,
  maxAvailableHeightMm,
  sizeMode = 'original',
  imageScale = 100,
  preventEnlarge = true,
  labelKey = '',
  labelScales = {},
  renderScale = 3.0
}) {
  const safeW = dims?.width || 500;
  const safeH = dims?.height || 200;
  const aspectRatio = safeW / safeH;

  // Native physical size in mm (crops are rendered at 3.0 * 72 DPI)
  const pixelToMmFactor = (1 / renderScale) * (25.4 / 72);
  const nativeWidthMm = safeW * pixelToMmFactor;
  const nativeHeightMm = safeH * pixelToMmFactor;

  const override = labelKey && labelScales ? labelScales[labelKey] : null;
  const hasExplicitOverride = override && override.mode && override.mode !== 'inherit';

  let effectiveMode = sizeMode;
  let effectiveScale = imageScale;

  if (hasExplicitOverride) {
    if (override.mode === 'fitWidth') {
      effectiveMode = 'fitWidth';
      effectiveScale = 100;
    } else if (override.mode === 'custom') {
      effectiveMode = 'original';
      effectiveScale = Number(override.scale) || 100;
    }
  }

  let widthMm;
  let heightMm;

  if (effectiveMode === 'fitWidth') {
    widthMm = contentWidthMm;
    heightMm = contentWidthMm / aspectRatio;

    if (preventEnlarge && !hasExplicitOverride && widthMm > nativeWidthMm) {
      widthMm = nativeWidthMm;
      heightMm = nativeHeightMm;
    }
  } else {
    widthMm = nativeWidthMm * (effectiveScale / 100);
    heightMm = nativeHeightMm * (effectiveScale / 100);

    if (preventEnlarge && !hasExplicitOverride && widthMm > nativeWidthMm) {
      widthMm = nativeWidthMm;
      heightMm = nativeHeightMm;
    }
  }

  // Clamp to printable content width
  if (widthMm > contentWidthMm) {
    widthMm = contentWidthMm;
    heightMm = widthMm / aspectRatio;
  }

  // Clamp to printable page height
  if (maxAvailableHeightMm > 0 && heightMm > maxAvailableHeightMm) {
    heightMm = maxAvailableHeightMm;
    widthMm = heightMm * aspectRatio;
  }

  return { widthMm, heightMm };
}

/**
 * Loads an image from a Data URL and returns its natural pixel dimensions.
 * @param {string} dataUrl
 * @returns {Promise<{ width: number, height: number }>}
 */
export function loadImageDimensions(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth || 500, height: img.naturalHeight || 200 });
    };
    img.onerror = () => {
      resolve({ width: 500, height: 200 });
    };
    img.src = dataUrl;
  });
}

/**
 * Optimizes an image Data URL by converting it to high-quality JPEG when requested.
 * @param {string} dataUrl
 * @param {boolean} optimizeImages
 * @param {number} quality
 * @returns {Promise<{ dataUrl: string, pdfFormat: 'PNG'|'JPEG'|'WEBP', docxType: 'png'|'jpg' }>}
 */
export async function prepareImageForExport(dataUrl, optimizeImages = false, quality = 0.85) {
  const isJpeg = dataUrl.startsWith('data:image/jpeg') || dataUrl.startsWith('data:image/jpg');
  const isWebp = dataUrl.startsWith('data:image/webp');

  if (!optimizeImages || isJpeg) {
    return {
      dataUrl,
      pdfFormat: isJpeg ? 'JPEG' : isWebp ? 'WEBP' : 'PNG',
      docxType: isJpeg ? 'jpg' : 'png'
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 500;
        canvas.height = img.naturalHeight || 200;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        const jpegUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.width = 0;
        canvas.height = 0;
        resolve({
          dataUrl: jpegUrl,
          pdfFormat: 'JPEG',
          docxType: 'jpg'
        });
      } catch {
        resolve({
          dataUrl,
          pdfFormat: isWebp ? 'WEBP' : 'PNG',
          docxType: 'png'
        });
      }
    };
    img.onerror = () => {
      resolve({
        dataUrl,
        pdfFormat: isWebp ? 'WEBP' : 'PNG',
        docxType: 'png'
      });
    };
    img.src = dataUrl;
  });
}

/**
 * Tests whether a folder number/key matches a range expression (e.g. "1-10, 15, 20-25").
 * Empty range strings match everything.
 * @param {string|number} folderKey
 * @param {string} rangeStr
 * @returns {boolean}
 */
export function isFolderInRange(folderKey, rangeStr) {
  if (!rangeStr || !rangeStr.trim()) return true;

  const keyStr = String(folderKey);
  const num = parseInt(keyStr, 10);
  const parts = rangeStr.split(',').map((s) => s.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const rangeParts = part.split('-');
      const startStr = rangeParts[0].trim();
      const endStr = rangeParts[1].trim();

      const start = startStr !== '' ? parseInt(startStr, 10) : -Infinity;
      const end = endStr !== '' ? parseInt(endStr, 10) : Infinity;

      if (!isNaN(num)) {
        const startNum = isNaN(start) ? -Infinity : start;
        const endNum = isNaN(end) ? Infinity : end;
        if (num >= startNum && num <= endNum) return true;
      } else if (keyStr >= startStr && keyStr <= endStr) {
        return true;
      }
    } else {
      const singleNum = parseInt(part, 10);
      if (!isNaN(num) && !isNaN(singleNum)) {
        if (num === singleNum) return true;
      } else if (keyStr === part) {
        return true;
      }
    }
  }
  return false;
}
