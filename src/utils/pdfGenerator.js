import { jsPDF } from 'jspdf';
import { sortEntriesByLabelOrder } from './zipParser';
import {
  PAGE_SIZES_MM,
  resolveMargins,
  sortFolderNumbers,
  getEntryLabelKey,
  computeEntryDimensionsMm,
  loadImageDimensions,
  prepareImageForExport
} from './assemblerLayout';

/**
 * Generates an assembled PDF from merged extraction folders.
 * @param {Object} folders - Merged folders { [folderNum]: Array<Entry> }
 * @param {Array<string>} labelOrder - User-defined label order
 * @param {Object} options - PDF formatting options
 * @returns {Promise<Blob>}
 */
export async function generateAssembledPDF(folders, labelOrder, options = {}) {
  const {
    pageSize = 'a4',
    pageBreakPerFolder = false,
    showHeaders = true,
    headerFontSize = 12,
    imageGap = 6,
    showLabels = true,
    sizeMode = 'original',
    imageScale = 100,
    preventEnlarge = true,
    labelScales = {},
    separateLabelsByZip = false,
    showPageNumbers = true,
    startPageNumber = 1,
    pageNumberAlign = 'center',
    optimizeImages = false
  } = options;

  const margins = resolveMargins(options);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: pageSize
  });

  const dimensions = PAGE_SIZES_MM[pageSize] || PAGE_SIZES_MM.a4;
  const pageWidth = dimensions.width;
  const pageHeight = dimensions.height;
  const contentWidth = pageWidth - margins.left - margins.right;
  const maxContentHeight = pageHeight - margins.top - margins.bottom;

  const folderNums = sortFolderNumbers(Object.keys(folders));

  let isFirstPage = true;
  let currentY = margins.top;

  // Pre-load all entry image dimensions & compute layout sizes
  const labelOffset = showLabels ? 6 : 0;
  const maxAvailableHeight = maxContentHeight - labelOffset;

  const loadedEntries = [];
  for (const folderNum of folderNums) {
    const sortedEntries = sortEntriesByLabelOrder(folders[folderNum], labelOrder, separateLabelsByZip);

    const entriesWithDims = [];
    for (const entry of sortedEntries) {
      if (entry.imageDataUrl) {
        const dims = await loadImageDimensions(entry.imageDataUrl);
        const labelKey = getEntryLabelKey(entry, separateLabelsByZip);
        const { widthMm, heightMm } = computeEntryDimensionsMm({
          dims,
          contentWidthMm: contentWidth,
          maxAvailableHeightMm: maxAvailableHeight,
          sizeMode,
          imageScale,
          preventEnlarge,
          labelKey,
          labelScales
        });
        const prepared = await prepareImageForExport(entry.imageDataUrl, optimizeImages);
        entriesWithDims.push({ ...entry, widthMm, heightMm, prepared });
      }
    }

    if (entriesWithDims.length > 0) {
      loadedEntries.push({ folderNum, entries: entriesWithDims });
    }
  }

  for (const group of loadedEntries) {
    const { folderNum, entries } = group;

    // Handle page breaks between folders
    if (pageBreakPerFolder && !isFirstPage) {
      doc.addPage();
      currentY = margins.top;
    } else if (!isFirstPage && !pageBreakPerFolder) {
      currentY += 8;
    }

    isFirstPage = false;

    // Draw Folder Header (keep together with at least the first item)
    if (showHeaders) {
      const headerHeight = headerFontSize * 0.35;
      const spaceRequired = headerHeight + 6;
      const firstEntry = entries[0];
      const firstItemHeight = firstEntry ? firstEntry.heightMm + labelOffset : 0;

      if (currentY > margins.top && currentY + spaceRequired + 2 + firstItemHeight > pageHeight - margins.bottom) {
        doc.addPage();
        currentY = margins.top;
      } else if (currentY + spaceRequired > pageHeight - margins.bottom) {
        doc.addPage();
        currentY = margins.top;
      }

      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(headerFontSize);
      doc.setTextColor(139, 92, 246);
      doc.text(`Folder: ${folderNum}`, margins.left, currentY + headerHeight);

      doc.setDrawColor(42, 42, 64);
      doc.setLineWidth(0.3);
      doc.line(margins.left, currentY + headerHeight + 2, pageWidth - margins.right, currentY + headerHeight + 2);

      currentY += spaceRequired + 2;
    }

    // Process each image in the folder
    for (const entry of entries) {
      const { label, widthMm, heightMm, prepared } = entry;
      const xPos = margins.left + (contentWidth - widthMm) / 2;

      // Check if image (+ optional label) fits on the current page
      if (currentY + heightMm + labelOffset > pageHeight - margins.bottom) {
        doc.addPage();
        currentY = margins.top;
      }

      if (showLabels) {
        doc.setFont('Helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(158, 160, 182);
        doc.text(`[${label.toUpperCase()}]`, xPos, currentY + 4);
        currentY += labelOffset;
      }

      try {
        doc.addImage(prepared.dataUrl, prepared.pdfFormat, xPos, currentY, widthMm, heightMm);
        currentY += heightMm + imageGap;
      } catch (err) {
        console.error('Error adding image to PDF:', err);
        doc.setDrawColor(255, 0, 0);
        doc.rect(xPos, currentY, widthMm, 15);
        doc.setFontSize(10);
        doc.setTextColor(255, 0, 0);
        doc.text(`Failed to render image (${label})`, xPos + 5, currentY + 10);
        currentY += 15 + imageGap;
      }
    }
  }

  // Add plain page numbers footer to all pages
  if (showPageNumbers) {
    const totalPages = doc.internal.getNumberOfPages();
    const startNum = Number.isFinite(Number(startPageNumber)) ? Math.max(0, Math.floor(Number(startPageNumber))) : 1;
    const footerY = pageHeight - Math.max(4, Math.min(8, margins.bottom / 2));

    let footerX = pageWidth / 2;
    if (pageNumberAlign === 'left') {
      footerX = margins.left;
    } else if (pageNumberAlign === 'right') {
      footerX = pageWidth - margins.right;
    }

    for (let i = 1; i <= totalPages; i++) {
      const displayNum = startNum + (i - 1);
      doc.setPage(i);
      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(101, 103, 126);
      doc.text(String(displayNum), footerX, footerY, { align: pageNumberAlign });
    }
  }

  return doc.output('blob');
}
