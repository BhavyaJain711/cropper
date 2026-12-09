import { PDFDocument } from 'pdf-lib';

/**
 * Strips the .pdf extension (case-insensitive) from a filename.
 * @param {string} name
 * @returns {string}
 */
export function stripPdfExtension(name = '') {
  return String(name).replace(/\.pdf$/i, '').trim();
}

/**
 * Natural filename comparator so part2 comes before part10.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function naturalCompare(a = '', b = '') {
  return String(a).localeCompare(String(b), undefined, {
    numeric: true,
    sensitivity: 'base'
  });
}

/**
 * Reads a PDF File and returns its metadata + ArrayBuffer for merging.
 * @param {File} file
 * @returns {Promise<{name: string, size: number, pageCount: number, arrayBuffer: ArrayBuffer}>}
 */
export async function inspectPdfFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
  return {
    name: file.name,
    size: file.size,
    pageCount: pdfDoc.getPageCount(),
    arrayBuffer
  };
}

/**
 * Parses a Cropper session or backup JSON file into normalized session entries.
 * Supports:
 * 1) Backup / single-session export map: { "file.pdf": { fileName, selections, ... }, ... }
 * 2) Direct session object: { fileName, selections: [...] }
 * 3) Raw selections array: [...]
 * @param {File} file
 * @returns {Promise<Array<{id: string, sourceLabel: string, sessionKey: string, selectionCount: number, sessionData: object}>>}
 */
export async function parseSessionsFromJsonFile(file) {
  const text = await file.text();
  const parsed = JSON.parse(text);

  if (Array.isArray(parsed)) {
    const baseName = file.name.replace(/\.json$/i, '');
    return [
      {
        id: `file::${file.name}::${baseName}`,
        sourceLabel: `${file.name} (${parsed.length} labels)`,
        sessionKey: baseName,
        selectionCount: parsed.length,
        sessionData: {
          fileName: baseName,
          currentNumber: 1,
          labelOptions: [],
          lastModified: new Date().toISOString(),
          selections: parsed
        }
      }
    ];
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Invalid JSON format in "${file.name}".`);
  }

  // Case 2: Direct single session object { selections: [...] }
  if (Array.isArray(parsed.selections)) {
    const key = parsed.fileName || file.name.replace(/\.json$/i, '');
    return [
      {
        id: `file::${file.name}::${key}`,
        sourceLabel: `${key} (${parsed.selections.length} labels, from ${file.name})`,
        sessionKey: key,
        selectionCount: parsed.selections.length,
        sessionData: {
          ...parsed,
          fileName: key
        }
      }
    ];
  }

  // Case 1: Map of { [pdfFileName]: sessionData }
  const entries = [];
  for (const [key, val] of Object.entries(parsed)) {
    if (val && typeof val === 'object' && Array.isArray(val.selections)) {
      entries.push({
        id: `file::${file.name}::${key}`,
        sourceLabel: `${key} (${val.selections.length} labels, from ${file.name})`,
        sessionKey: key,
        selectionCount: val.selections.length,
        sessionData: {
          ...val,
          fileName: val.fileName || key
        }
      });
    }
  }

  if (entries.length === 0) {
    throw new Error(`No valid Cropper sessions found in "${file.name}".`);
  }

  return entries;
}

/**
 * Attempts to find the best matching session ID for a PDF filename.
 * Prefers exact filename match, then case-insensitive stem match.
 * @param {string} pdfName
 * @param {Array<{id: string, sessionKey: string}>} availableSessions
 * @returns {string} matching session id or ''
 */
export function findMatchingSessionId(pdfName, availableSessions) {
  if (!pdfName || !availableSessions || availableSessions.length === 0) return '';

  const exact = availableSessions.find((s) => s.sessionKey === pdfName);
  if (exact) return exact.id;

  const lowerName = pdfName.toLowerCase();
  const caseInsensitive = availableSessions.find(
    (s) => s.sessionKey.toLowerCase() === lowerName
  );
  if (caseInsensitive) return caseInsensitive.id;

  const pdfStem = stripPdfExtension(pdfName).toLowerCase();
  const stemMatch = availableSessions.find(
    (s) => stripPdfExtension(s.sessionKey).toLowerCase() === pdfStem
  );
  return stemMatch ? stemMatch.id : '';
}

/**
 * Combines multiple PDFs and their corresponding Cropper label sessions
 * into one merged PDF Blob and one combined Cropper session JSON Blob,
 * automatically offsetting selection page numbers per PDF.
 *
 * @param {Array<{name: string, arrayBuffer: ArrayBuffer, pageCount: number, sessionData: object|null}>} items
 * @param {string} outputBaseName
 * @param {(progress: {current: number, total: number, fileName: string}) => void} [onProgress]
 * @returns {Promise<{
 *   pdfBlob: Blob,
 *   jsonBlob: Blob,
 *   pdfFileName: string,
 *   jsonFileName: string,
 *   combinedSession: object,
 *   combinedSessionBackup: object,
 *   totalPages: number,
 *   totalSelections: number,
 *   pdfCount: number
 * }>}
 */
export async function combinePdfsAndLabels(items, outputBaseName, onProgress) {
  if (!items || items.length === 0) {
    throw new Error('Please add at least one PDF file to combine.');
  }

  const cleanBase = stripPdfExtension(outputBaseName || 'combined_book') || 'combined_book';
  const pdfFileName = `${cleanBase}.pdf`;
  const jsonFileName = `${cleanBase}_labels.json`;

  const mergedPdf = await PDFDocument.create();
  const mergedSelections = [];
  const mergedLabelSet = new Set();
  const seenIds = new Set();

  let pageOffset = 0;
  let maxFolderNum = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (onProgress) {
      onProgress({ current: i + 1, total: items.length, fileName: item.name });
    }

    const srcPdf = await PDFDocument.load(item.arrayBuffer, { ignoreEncryption: true });
    const srcPageCount = srcPdf.getPageCount();
    const copiedPages = await mergedPdf.copyPages(srcPdf, srcPdf.getPageIndices());
    for (const page of copiedPages) {
      mergedPdf.addPage(page);
    }

    const session = item.sessionData;
    if (session) {
      if (Array.isArray(session.labelOptions)) {
        for (const lbl of session.labelOptions) {
          const cleanLbl = String(lbl || '').trim();
          if (cleanLbl) mergedLabelSet.add(cleanLbl);
        }
      }

      if (typeof session.currentNumber === 'number' && !Number.isNaN(session.currentNumber)) {
        maxFolderNum = Math.max(maxFolderNum, session.currentNumber);
      }

      const selections = Array.isArray(session.selections) ? session.selections : [];
      for (let sIdx = 0; sIdx < selections.length; sIdx++) {
        const sel = selections[sIdx];
        const origPage = parseInt(sel.page, 10) || 1;
        const shiftedPage = origPage + pageOffset;

        let uniqueId = sel.id ? String(sel.id) : `sel_${i}_${sIdx}_${Date.now()}`;
        if (seenIds.has(uniqueId)) {
          let counter = 2;
          while (seenIds.has(`${uniqueId}_${counter}`)) {
            counter++;
          }
          uniqueId = `${uniqueId}_${counter}`;
        }
        seenIds.add(uniqueId);

        if (sel.label) {
          mergedLabelSet.add(String(sel.label).trim());
        }

        const folderNum = parseInt(sel.number, 10);
        if (!Number.isNaN(folderNum)) {
          maxFolderNum = Math.max(maxFolderNum, folderNum);
        }

        mergedSelections.push({
          ...sel,
          id: uniqueId,
          page: shiftedPage
        });
      }
    }

    pageOffset += srcPageCount;
  }

  const mergedPdfBytes = await mergedPdf.save();
  const pdfBlob = new Blob([mergedPdfBytes], { type: 'application/pdf' });

  const combinedSession = {
    fileName: pdfFileName,
    currentNumber: maxFolderNum > 0 ? maxFolderNum + 1 : 1,
    labelOptions: Array.from(mergedLabelSet),
    lastModified: new Date().toISOString(),
    selections: mergedSelections
  };

  const combinedSessionBackup = {
    [pdfFileName]: combinedSession
  };

  const jsonBlob = new Blob([JSON.stringify(combinedSessionBackup, null, 2)], {
    type: 'application/json'
  });

  return {
    pdfBlob,
    jsonBlob,
    pdfFileName,
    jsonFileName,
    combinedSession,
    combinedSessionBackup,
    totalPages: pageOffset,
    totalSelections: mergedSelections.length,
    pdfCount: items.length
  };
}
