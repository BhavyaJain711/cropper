import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  PageBreak,
  AlignmentType,
  BorderStyle,
  Footer,
  PageNumber,
  NumberFormat
} from 'docx';
import { saveAs } from 'file-saver';
import { sortEntriesByLabelOrder, compareEntriesByPageAndY } from './zipParser';
import {
  MM_TO_PX_96,
  MM_TO_TWIPS,
  PAGE_SIZES_MM,
  resolveMargins,
  sortFolderNumbers,
  getEntryLabelKey,
  computeEntryDimensionsMm,
  loadImageDimensions,
  prepareImageForExport
} from './assemblerLayout';

/**
 * Converts a Data URL (base64) string to a Uint8Array for docx ImageRun.
 * @param {string} dataUrl
 * @returns {Uint8Array}
 */
function dataUrlToUint8Array(dataUrl) {
  if (!dataUrl) return new Uint8Array();
  const parts = dataUrl.split(',');
  const base64 = parts[1] || parts[0];
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

/**
 * Converts a Blob to a Uint8Array for docx ImageRun.
 * @param {Blob} blob
 * @returns {Promise<Uint8Array>}
 */
async function blobToUint8Array(blob) {
  if (!blob) return new Uint8Array();
  const arrayBuffer = await blob.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}

/**
 * Generates an assembled Word Document (.docx) from merged extraction folders.
 * @param {Object} folders - Merged folders { [folderNum]: Array<Entry> }
 * @param {Array<string>} labelOrder - User-defined label order
 * @param {Object} options - Formatting options
 * @returns {Promise<Blob>} Word document blob
 */
export async function generateAssembledDOCX(folders, labelOrder, options = {}) {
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
  const dimMm = PAGE_SIZES_MM[pageSize] || PAGE_SIZES_MM.a4;

  const pageWidthTwips = Math.round(dimMm.width * MM_TO_TWIPS);
  const pageHeightTwips = Math.round(dimMm.height * MM_TO_TWIPS);

  const contentWidthMm = dimMm.width - margins.left - margins.right;
  const labelOffsetMm = showLabels ? 6 : 0;
  const maxAvailableHeightMm = dimMm.height - margins.top - margins.bottom - labelOffsetMm;

  const folderNums = sortFolderNumbers(Object.keys(folders));
  const children = [];
  let isFirstFolder = true;

  for (const folderNum of folderNums) {
    const sortedEntries = sortEntriesByLabelOrder(folders[folderNum], labelOrder, separateLabelsByZip);
    if (!sortedEntries || sortedEntries.length === 0) continue;

    // Page break per folder
    if (pageBreakPerFolder && !isFirstFolder) {
      children.push(
        new Paragraph({
          children: [new PageBreak()]
        })
      );
    } else if (!isFirstFolder && !pageBreakPerFolder) {
      children.push(
        new Paragraph({
          spacing: { before: 240, after: 120 }
        })
      );
    }

    isFirstFolder = false;

    // Folder Header (keepNext prevents orphan header at bottom of page)
    if (showHeaders) {
      children.push(
        new Paragraph({
          keepNext: true,
          children: [
            new TextRun({
              text: `Folder: ${folderNum}`,
              bold: true,
              size: Math.round(headerFontSize * 2),
              color: '8B5CF6'
            })
          ],
          border: {
            bottom: {
              color: 'E5E7EB',
              space: 4,
              value: BorderStyle.SINGLE,
              size: 6
            }
          },
          spacing: { before: 200, after: 140 }
        })
      );
    }

    // Process entries in folder
    for (const entry of sortedEntries) {
      if (!entry.imageDataUrl) continue;

      const hasText = Boolean(entry.text && entry.text.trim());

      // Label Tag (keepNext keeps label attached to its image)
      if (showLabels && entry.label) {
        children.push(
          new Paragraph({
            keepNext: true,
            children: [
              new TextRun({
                text: `[${entry.label.toUpperCase()}]`,
                color: '6B7280',
                size: 18,
                bold: true
              })
            ],
            spacing: { before: 120, after: 60 }
          })
        );
      }

      // Calculate exact physical dimensions matching PDF 1:1, then convert mm -> 96 DPI px
      const dims = await loadImageDimensions(entry.imageDataUrl);
      const labelKey = getEntryLabelKey(entry, separateLabelsByZip);
      const { widthMm, heightMm } = computeEntryDimensionsMm({
        dims,
        contentWidthMm,
        maxAvailableHeightMm,
        sizeMode,
        imageScale,
        preventEnlarge,
        labelKey,
        labelScales
      });

      const imgWidthPx = Math.max(1, Math.round(widthMm * MM_TO_PX_96));
      const imgHeightPx = Math.max(1, Math.round(heightMm * MM_TO_PX_96));

      const prepared = await prepareImageForExport(entry.imageDataUrl, optimizeImages);
      const uint8Data = dataUrlToUint8Array(prepared.dataUrl);
      const afterSpacing = Math.round(imageGap * MM_TO_TWIPS);

      children.push(
        new Paragraph({
          keepNext: hasText,
          children: [
            new ImageRun({
              data: uint8Data,
              transformation: {
                width: imgWidthPx,
                height: imgHeightPx
              },
              type: prepared.docxType
            })
          ],
          spacing: { before: 40, after: afterSpacing },
          alignment: AlignmentType.CENTER
        })
      );

      if (hasText) {
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: entry.text.trim(),
                size: 20,
                color: '1F2937'
              })
            ],
            spacing: { before: 40, after: 120 }
          })
        );
      }
    }
  }

  // Configure plain page number footer if enabled
  const startNum = Number.isFinite(Number(startPageNumber)) ? Math.max(0, Math.floor(Number(startPageNumber))) : 1;
  const alignmentMap = {
    left: AlignmentType.LEFT,
    center: AlignmentType.CENTER,
    right: AlignmentType.RIGHT
  };

  const sectionConfig = {
    properties: {
      page: {
        size: {
          width: pageWidthTwips,
          height: pageHeightTwips
        },
        margin: {
          top: Math.round(margins.top * MM_TO_TWIPS),
          bottom: Math.round(margins.bottom * MM_TO_TWIPS),
          left: Math.round(margins.left * MM_TO_TWIPS),
          right: Math.round(margins.right * MM_TO_TWIPS)
        },
        ...(showPageNumbers
          ? {
              pageNumbers: {
                start: startNum,
                formatType: NumberFormat.DECIMAL
              }
            }
          : {})
      }
    },
    children
  };

  if (showPageNumbers) {
    sectionConfig.footers = {
      default: new Footer({
        children: [
          new Paragraph({
            alignment: alignmentMap[pageNumberAlign] || AlignmentType.CENTER,
            children: [
              new TextRun({
                children: [PageNumber.CURRENT],
                size: 18,
                color: '65677E'
              })
            ]
          })
        ]
      })
    };
  }

  const doc = new Document({
    sections: [sectionConfig]
  });

  return await Packer.toBlob(doc);
}

/**
 * Generates and downloads a Word Document (.docx) of crop selections directly from main view.
 * @param {Array<Object>} selections - Array of selection objects
 * @param {string} pdfName - Original PDF filename
 */
export async function exportSelectionsDOCX(selections, pdfName = 'selections') {
  if (!selections || selections.length === 0) {
    throw new Error('No selections to export');
  }

  const grouped = {};
  for (const sel of selections) {
    const num = String(sel.number || 0).trim() || '0';
    if (!grouped[num]) grouped[num] = [];
    grouped[num].push(sel);
  }

  const sortedFolderNums = sortFolderNumbers(Object.keys(grouped));
  const margins = resolveMargins({ marginPreset: 'narrow' });
  const dimMm = PAGE_SIZES_MM.a4;
  const contentWidthMm = dimMm.width - margins.left - margins.right;
  const maxAvailableHeightMm = dimMm.height - margins.top - margins.bottom - 6;

  const children = [];
  let isFirstFolder = true;

  for (const folderNum of sortedFolderNums) {
    const folderItems = [...grouped[folderNum]].sort(compareEntriesByPageAndY);

    if (!isFirstFolder) {
      children.push(
        new Paragraph({
          children: [new PageBreak()]
        })
      );
    }
    isFirstFolder = false;

    children.push(
      new Paragraph({
        keepNext: true,
        children: [
          new TextRun({
            text: `Folder: ${folderNum}`,
            bold: true,
            size: 28,
            color: '8B5CF6'
          })
        ],
        border: {
          bottom: {
            color: 'E5E7EB',
            space: 4,
            value: BorderStyle.SINGLE,
            size: 6
          }
        },
        spacing: { before: 200, after: 160 }
      })
    );

    for (const item of folderItems) {
      if (item.label) {
        children.push(
          new Paragraph({
            keepNext: true,
            children: [
              new TextRun({
                text: `[${item.label.toUpperCase()}]`,
                color: '6B7280',
                size: 18,
                bold: true
              })
            ],
            spacing: { before: 120, after: 60 }
          })
        );
      }

      if (item.imageBlob || item.imageDataUrl) {
        let uint8Data;
        let dims = { width: 500, height: 200 };

        if (item.imageDataUrl) {
          dims = await loadImageDimensions(item.imageDataUrl);
          uint8Data = dataUrlToUint8Array(item.imageDataUrl);
        } else if (item.imageBlob) {
          const objectUrl = URL.createObjectURL(item.imageBlob);
          dims = await loadImageDimensions(objectUrl);
          URL.revokeObjectURL(objectUrl);
          uint8Data = await blobToUint8Array(item.imageBlob);
        }

        const { widthMm, heightMm } = computeEntryDimensionsMm({
          dims,
          contentWidthMm,
          maxAvailableHeightMm,
          sizeMode: 'original',
          imageScale: 100,
          preventEnlarge: true
        });

        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                data: uint8Data,
                transformation: {
                  width: Math.max(1, Math.round(widthMm * MM_TO_PX_96)),
                  height: Math.max(1, Math.round(heightMm * MM_TO_PX_96))
                },
                type: 'png'
              })
            ],
            spacing: { before: 40, after: 160 },
            alignment: AlignmentType.CENTER
          })
        );
      }

      if (item.text && item.text.trim()) {
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: item.text.trim(),
                size: 20,
                color: '1F2937'
              })
            ],
            spacing: { before: 40, after: 160 }
          })
        );
      }
    }
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              width: Math.round(dimMm.width * MM_TO_TWIPS),
              height: Math.round(dimMm.height * MM_TO_TWIPS)
            },
            margin: {
              top: Math.round(margins.top * MM_TO_TWIPS),
              bottom: Math.round(margins.bottom * MM_TO_TWIPS),
              left: Math.round(margins.left * MM_TO_TWIPS),
              right: Math.round(margins.right * MM_TO_TWIPS)
            }
          }
        },
        children
      }
    ]
  });

  const blob = await Packer.toBlob(doc);
  const cleanPdfName = pdfName.replace(/\.[^/.]+$/, '');
  saveAs(blob, `${cleanPdfName}_assembled.docx`);
}
