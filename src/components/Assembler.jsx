import { useState, useMemo, useEffect } from 'react';
import { parseExtractionZip, mergeManifests, sortEntriesByLabelOrder } from '../utils/zipParser';
import { generateAssembledPDF } from '../utils/pdfGenerator';
import { generateAssembledDOCX } from '../utils/docxGenerator';
import { MARGIN_PRESETS, getEntryLabelKey, isFolderInRange } from '../utils/assemblerLayout';

const ASSEMBLER_OPTIONS_KEY = 'cropper_assembler_options_v1';

const DEFAULT_PDF_OPTIONS = {
  pageSize: 'a4',
  marginPreset: 'narrow',
  margin: 12.7,
  customMargins: { top: 15, bottom: 15, left: 15, right: 15 },
  pageBreakPerFolder: false,
  showHeaders: true,
  headerFontSize: 12,
  imageGap: 6,
  showLabels: true,
  sizeMode: 'original',
  imageScale: 100,
  preventEnlarge: true,
  labelScales: {},
  separateLabelsByZip: false,
  showPageNumbers: true,
  startPageNumber: 1,
  pageNumberAlign: 'center',
  optimizeImages: false
};

function loadSavedPdfOptions() {
  try {
    const raw = localStorage.getItem(ASSEMBLER_OPTIONS_KEY);
    if (!raw) return DEFAULT_PDF_OPTIONS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_PDF_OPTIONS,
      ...parsed,
      customMargins: {
        ...DEFAULT_PDF_OPTIONS.customMargins,
        ...(parsed.customMargins || {})
      },
      labelScales: parsed.labelScales || {}
    };
  } catch {
    return DEFAULT_PDF_OPTIONS;
  }
}

export default function Assembler() {
  const [uploadedZips, setUploadedZips] = useState([]); // [{ name, allLabels, entries: [...] }]
  const [isParsing, setIsParsing] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isGeneratingDocx, setIsGeneratingDocx] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  
  // Folder range filtering state
  const [folderRange, setFolderRange] = useState('');
  const [fromFolder, setFromFolder] = useState('');
  const [toFolder, setToFolder] = useState('');
  
  // User ordered list of labels & removed labels
  const [labelOrder, setLabelOrder] = useState([]);
  const [removedLabels, setRemovedLabels] = useState([]);
  
  // PDF & Word Options state (persisted in localStorage)
  const [pdfOptions, setPdfOptions] = useState(() => loadSavedPdfOptions());

  useEffect(() => {
    try {
      localStorage.setItem(ASSEMBLER_OPTIONS_KEY, JSON.stringify(pdfOptions));
    } catch {
      // ignore storage quota errors
    }
  }, [pdfOptions]);

  // Merge manifests from all uploaded ZIPs
  const { folders } = useMemo(() => {
    return mergeManifests(uploadedZips);
  }, [uploadedZips]);

  // Helper to update uploaded ZIPs
  const updateUploadedZipsAndLabels = (nextZips) => {
    setUploadedZips(nextZips);
  };

  // Handle files selection
  const handleZipFiles = async (files) => {
    if (!files || files.length === 0) return;
    setIsParsing(true);
    setErrorMsg('');
    
    const nextZips = [...uploadedZips];
    
    // Filter out duplicates (already uploaded with same name)
    const filesToParse = Array.from(files).filter(
      (file) => !nextZips.some((z) => z.name === file.name)
    );

    if (filesToParse.length === 0) {
      setIsParsing(false);
      return;
    }

    try {
      const results = await Promise.all(
        filesToParse.map(async (file) => {
          try {
            return await parseExtractionZip(file);
          } catch (err) {
            console.error(err);
            throw new Error(`Failed to parse "${file.name}": ${err.message}`, { cause: err });
          }
        })
      );
      
      results.forEach((res) => {
        const uniqueLabelsInZip = Array.from(new Set(res.entries.map((e) => e.label)));
        nextZips.push({
          name: res.fileName,
          entries: res.entries,
          labels: uniqueLabelsInZip
        });
      });
      
      updateUploadedZipsAndLabels(nextZips);
    } catch (err) {
      setErrorMsg(err.message || 'An error occurred while parsing zip files.');
    } finally {
      setIsParsing(false);
    }
  };

  // Drag over upload zone handler
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const handleDragOverFile = (e) => {
    e.preventDefault();
    setIsDraggingFile(true);
  };
  const handleDragLeaveFile = () => {
    setIsDraggingFile(false);
  };
  const handleDropFile = (e) => {
    e.preventDefault();
    setIsDraggingFile(false);
    if (e.dataTransfer.files) {
      // Find only .zip files
      const zipFiles = Array.from(e.dataTransfer.files).filter((f) =>
        f.name.endsWith('.zip')
      );
      if (zipFiles.length > 0) {
        handleZipFiles(zipFiles);
      } else {
        setErrorMsg('Only ZIP files (.zip) from Cropper extractions are supported.');
      }
    }
  };

  // Drag-and-drop label ordering sorting handlers
  const [draggedIndex, setDraggedIndex] = useState(null);

  const handleDragStart = (e, idx) => {
    setDraggedIndex(idx);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOverLabel = (e, idx) => {
    e.preventDefault();
    if (draggedIndex === null || draggedIndex === idx) return;

    const nextOrder = [...labelOrder];
    const item = nextOrder.splice(draggedIndex, 1)[0];
    nextOrder.splice(idx, 0, item);
    setLabelOrder(nextOrder);
    setDraggedIndex(idx);
  };

  const handleDragEnd = () => {
    setDraggedIndex(null);
  };

  // Delete a ZIP file from uploaded list
  const handleRemoveZip = (index) => {
    const updated = uploadedZips.filter((_, idx) => idx !== index);
    updateUploadedZipsAndLabels(updated);
    if (updated.length === 0) {
      setRemovedLabels([]);
    }
  };

  // Clear all uploaded ZIPs
  const handleClearAll = () => {
    if (window.confirm('Clear all uploaded ZIP files?')) {
      updateUploadedZipsAndLabels([]);
      setRemovedLabels([]);
    }
  };

  // Sorted folder list
  const sortedFolderKeys = useMemo(() => {
    return Object.keys(folders).sort((a, b) => {
      const numA = parseInt(a, 10);
      const numB = parseInt(b, 10);
      if (!isNaN(numA) && !isNaN(numB)) {
        return numA - numB;
      }
      return a.localeCompare(b);
    });
  }, [folders]);

  // Compute stats on uploaded folder numbers (min & max for UI placeholders)
  const folderStats = useMemo(() => {
    const keys = Object.keys(folders);
    let min = Infinity;
    let max = -Infinity;
    keys.forEach((k) => {
      const n = parseInt(k, 10);
      if (!isNaN(n)) {
        if (n < min) min = n;
        if (n > max) max = n;
      }
    });
    return {
      totalFolders: keys.length,
      minFolder: min !== Infinity ? min : null,
      maxFolder: max !== -Infinity ? max : null
    };
  }, [folders]);

  // Folder keys after applying folderRange filter
  const filteredFolderKeys = useMemo(() => {
    if (!folderRange.trim()) return sortedFolderKeys;
    return sortedFolderKeys.filter((key) => isFolderInRange(key, folderRange));
  }, [sortedFolderKeys, folderRange]);

  // Filtered folders map for PDF generation
  const filteredFolders = useMemo(() => {
    if (!folderRange.trim()) return folders;
    const result = {};
    filteredFolderKeys.forEach((key) => {
      result[key] = folders[key];
    });
    return result;
  }, [folders, filteredFolderKeys, folderRange]);

  // Unique labels derived from the currently filtered folder range
  const uniqueLabels = useMemo(() => {
    const labelsSet = new Set();
    Object.values(filteredFolders).forEach((entries) => {
      entries.forEach((entry) => {
        labelsSet.add(getEntryLabelKey(entry, pdfOptions.separateLabelsByZip));
      });
    });
    return Array.from(labelsSet);
  }, [filteredFolders, pdfOptions.separateLabelsByZip]);

  const activeUniqueLabels = useMemo(
    () => uniqueLabels.filter((l) => !removedLabels.includes(l)),
    [uniqueLabels, removedLabels]
  );

  const removedUniqueLabels = useMemo(
    () => uniqueLabels.filter((l) => removedLabels.includes(l)),
    [uniqueLabels, removedLabels]
  );

  // Synchronize labelOrder with active labels in the current folder range
  const [prevActiveKey, setPrevActiveKey] = useState('');
  const currentActiveKey = activeUniqueLabels.join('|||');

  if (currentActiveKey !== prevActiveKey) {
    setPrevActiveKey(currentActiveKey);
    setLabelOrder((prev) => {
      const filtered = prev.filter((l) => activeUniqueLabels.includes(l));
      activeUniqueLabels.forEach((l) => {
        if (!filtered.includes(l)) {
          filtered.push(l);
        }
      });
      return filtered;
    });
  }

  const handleRemoveLabel = (labelKey) => {
    setRemovedLabels((prev) => (prev.includes(labelKey) ? prev : [...prev, labelKey]));
  };

  const handleRestoreLabel = (labelKey) => {
    setRemovedLabels((prev) => prev.filter((l) => l !== labelKey));
  };

  const handleRestoreAllLabels = () => {
    setRemovedLabels([]);
  };

  // Folders after excluding removed labels (and dropping folders with 0 remaining items)
  const assembledFolders = useMemo(() => {
    if (removedLabels.length === 0) return filteredFolders;
    const removedSet = new Set(removedLabels);
    const result = {};
    filteredFolderKeys.forEach((key) => {
      const remaining = (filteredFolders[key] || []).filter(
        (entry) => !removedSet.has(getEntryLabelKey(entry, pdfOptions.separateLabelsByZip))
      );
      if (remaining.length > 0) {
        result[key] = remaining;
      }
    });
    return result;
  }, [filteredFolders, filteredFolderKeys, removedLabels, pdfOptions.separateLabelsByZip]);

  const assembledFolderKeys = useMemo(
    () => filteredFolderKeys.filter((key) => Boolean(assembledFolders[key]?.length)),
    [filteredFolderKeys, assembledFolders]
  );

  // Handlers for From / To / Custom Range inputs
  const updateRangeFromTo = (fromVal, toVal) => {
    if (fromVal !== '' || toVal !== '') {
      const f = fromVal !== '' ? fromVal : '';
      const t = toVal !== '' ? toVal : '';
      setFolderRange(`${f}-${t}`);
    } else {
      setFolderRange('');
    }
  };

  const handleFromChange = (e) => {
    const val = e.target.value;
    setFromFolder(val);
    updateRangeFromTo(val, toFolder);
  };

  const handleToChange = (e) => {
    const val = e.target.value;
    setToFolder(val);
    updateRangeFromTo(fromFolder, val);
  };

  const handleRangeTextChange = (e) => {
    const val = e.target.value;
    setFolderRange(val);
    if (val.includes('-') && !val.includes(',')) {
      const [f, t] = val.split('-').map((s) => s.trim());
      setFromFolder(f || '');
      setToFolder(t || '');
    } else if (!val) {
      setFromFolder('');
      setToFolder('');
    } else {
      setFromFolder('');
      setToFolder('');
    }
  };

  // Generate and download the assembled PDF
  const handleGeneratePDF = async () => {
    if (assembledFolderKeys.length === 0) return;
    setIsGenerating(true);
    try {
      const pdfBlob = await generateAssembledPDF(assembledFolders, labelOrder, pdfOptions);
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `assembled_document_${new Date().toISOString().split('T')[0]}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert('Error generating PDF: ' + err.message);
    } finally {
      setIsGenerating(false);
    }
  };

  // Generate and download the assembled Word Document (.docx)
  const handleGenerateDOCX = async () => {
    if (assembledFolderKeys.length === 0) return;
    setIsGeneratingDocx(true);
    try {
      const docxBlob = await generateAssembledDOCX(assembledFolders, labelOrder, pdfOptions);
      const url = URL.createObjectURL(docxBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `assembled_document_${new Date().toISOString().split('T')[0]}.docx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      alert('Error generating Word Document: ' + err.message);
    } finally {
      setIsGeneratingDocx(false);
    }
  };

  return (
    <div className="assembler-container">
      {/* Upload Zone & Phase 1 */}
      <section className="assembler-section glass-panel">
        <div className="section-header">
          <div className="step-num">1</div>
          <h2>Upload Extractions ZIPs</h2>
        </div>
        
        <div 
          className={`upload-zone ${isDraggingFile ? 'dragover' : ''}`}
          onDragOver={handleDragOverFile}
          onDragLeave={handleDragLeaveFile}
          onDrop={handleDropFile}
          onClick={() => document.getElementById('zip-input-assembler').click()}
        >
          <input 
            type="file" 
            id="zip-input-assembler" 
            multiple 
            accept=".zip" 
            onChange={(e) => handleZipFiles(Array.from(e.target.files))}
            style={{ display: 'none' }}
          />
          <div className="upload-icon">
            <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
          </div>
          <p className="upload-primary-text">Drag & drop multiple extraction ZIP files here</p>
          <p className="upload-secondary-text">or click to browse from device</p>
        </div>

        {errorMsg && <div className="error-banner">{errorMsg}</div>}
        {isParsing && (
          <div className="parsing-indicator">
            <div className="spinner-sm"></div>
            <span>Parsing uploaded ZIP structures...</span>
          </div>
        )}

        {uploadedZips.length > 0 && (
          <div className="uploaded-list-container">
            <div className="list-title-row">
              <h3>Uploaded Archives ({uploadedZips.length})</h3>
              <button className="btn-secondary btn-sm" onClick={handleClearAll}>
                Clear All
              </button>
            </div>
            <div className="zip-cards-grid">
              {uploadedZips.map((zip, idx) => (
                <div key={zip.name} className="zip-file-card">
                  <div className="zip-card-icon">
                    <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                    </svg>
                  </div>
                  <div className="zip-card-details">
                    <span className="zip-card-name" title={zip.name}>{zip.name}</span>
                    <span className="zip-card-meta">
                      {zip.entries.length} segments • {zip.labels.length} labels
                    </span>
                  </div>
                  <button 
                    className="zip-card-remove" 
                    onClick={(e) => { e.stopPropagation(); handleRemoveZip(idx); }}
                    title="Remove ZIP"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"/>
                      <line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Phase 2: Define Label Ordering */}
      {uploadedZips.length > 0 && (
        <section className="assembler-section glass-panel">
          <div className="section-header">
            <div className="step-num">2</div>
            <h2>Define Label Sequence Order</h2>
            {folderRange.trim() && (
              <span style={{ fontSize: '12px', fontWeight: 500, color: 'var(--accent-secondary)', background: 'rgba(139, 92, 246, 0.12)', padding: '3px 10px', borderRadius: '12px', marginLeft: '8px' }}>
                Folders: {folderRange} ({filteredFolderKeys.length})
              </span>
            )}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
            <p className="section-desc" style={{ margin: 0, flex: 1, minWidth: '280px' }}>
              Drag the labels below to define the sequence order in which images should appear inside each folder row and the final PDF document.
            </p>
            <div className="settings-toggle-group" style={{ margin: 0, border: 'none', padding: 0 }}>
              <label className="toggle-switch-container">
                <input
                  type="checkbox"
                  checked={pdfOptions.separateLabelsByZip}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, separateLabelsByZip: e.target.checked }))}
                />
                <span className="toggle-slider"></span>
                <div className="toggle-label-details">
                  <span className="toggle-primary">Separate labels by ZIP</span>
                  <span className="toggle-secondary">Treat same label from different ZIPs separately</span>
                </div>
              </label>
            </div>
          </div>

          <div className="label-ordering-container">
            {labelOrder.length === 0 ? (
              <span className="empty-state-text">
                {removedUniqueLabels.length > 0
                  ? 'All labels in this folder range are removed. Restore a label below to include it.'
                  : filteredFolderKeys.length === 0
                    ? 'No folders match the current folder range.'
                    : 'No labels found. Upload a ZIP file to discover labels.'}
              </span>
            ) : (
              <div className="label-chips-drag-list">
                {labelOrder.map((labelKey, idx) => {
                  const parts = labelKey.split(' | ');
                  const labelName = parts[0];
                  const zipName = parts[1];

                  return (
                    <div
                      key={labelKey}
                      className="draggable-label-chip"
                      draggable
                      onDragStart={(e) => handleDragStart(e, idx)}
                      onDragOver={(e) => handleDragOverLabel(e, idx)}
                      onDragEnd={handleDragEnd}
                    >
                      <div className="chip-drag-handle">
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/>
                          <circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/>
                        </svg>
                      </div>
                      <span className="chip-index">{idx + 1}</span>
                      <span className="chip-text">
                        <strong>{labelName}</strong>
                        {zipName && <span className="chip-zip-name"> ({zipName})</span>}
                      </span>
                      <button
                        type="button"
                        className="chip-remove-btn"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveLabel(labelKey);
                        }}
                        title={`Remove "${labelName}" from output`}
                        aria-label={`Remove ${labelName}`}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <line x1="18" y1="6" x2="6" y2="18"/>
                          <line x1="6" y1="6" x2="18" y2="18"/>
                        </svg>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {removedUniqueLabels.length > 0 && (
              <div className="removed-labels-bar">
                <span>Removed labels (click to restore):</span>
                {removedUniqueLabels.map((labelKey) => {
                  const parts = labelKey.split(' | ');
                  const labelName = parts[0];
                  const zipName = parts[1];
                  return (
                    <button
                      key={labelKey}
                      type="button"
                      className="restorable-label-chip"
                      onClick={() => handleRestoreLabel(labelKey)}
                      title={`Restore "${labelName}"`}
                    >
                      <span>+ {labelName}</span>
                      {zipName && <span className="chip-zip-name">({zipName})</span>}
                    </button>
                  );
                })}
                {removedUniqueLabels.length > 1 && (
                  <button
                    type="button"
                    className="restore-all-btn"
                    onClick={handleRestoreAllLabels}
                  >
                    Restore all
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Phase 3: Preview and PDF Generation */}
      {uploadedZips.length > 0 && (
        <section className="assembler-section glass-panel">
          <div className="section-header">
            <div className="step-num">3</div>
            <h2>Assembled Layout Preview & Generation</h2>
          </div>

          <div className="preview-and-options-layout">
            {/* Left Column: PDF Settings Panel */}
            <div className="pdf-settings-panel">
              <h3>PDF Styling & Settings</h3>
              
              {/* Folder Range Filter Block */}
              <div className="settings-form-group folder-range-group" style={{ background: 'rgba(139, 92, 246, 0.05)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(139, 92, 246, 0.15)', marginBottom: '20px' }}>
                <label htmlFor="pdf-folder-range" style={{ color: 'var(--accent-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
                  </svg>
                  Folder Range Filter
                </label>

                <div className="range-inputs-row" style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px', marginBottom: '8px' }}>
                  <div style={{ flex: 1 }}>
                    <input
                      type="number"
                      placeholder={folderStats.minFolder !== null ? `From (${folderStats.minFolder})` : 'From'}
                      value={fromFolder}
                      onChange={handleFromChange}
                      title="Start of folder range"
                    />
                  </div>
                  <span className="range-separator" style={{ color: 'var(--text-tertiary)', fontSize: '13px', fontWeight: 500 }}>to</span>
                  <div style={{ flex: 1 }}>
                    <input
                      type="number"
                      placeholder={folderStats.maxFolder !== null ? `To (${folderStats.maxFolder})` : 'To'}
                      value={toFolder}
                      onChange={handleToChange}
                      title="End of folder range"
                    />
                  </div>
                </div>

                <input
                  type="text"
                  id="pdf-folder-range"
                  placeholder={folderStats.minFolder !== null ? `e.g. ${folderStats.minFolder}-${folderStats.maxFolder} or 1-5, 8` : 'e.g. 1-10 or 1, 3, 5-8'}
                  value={folderRange}
                  onChange={handleRangeTextChange}
                  style={{ fontFamily: 'monospace', fontSize: '13px' }}
                />

                <span className="setting-help-text" style={{ fontSize: '11px', color: 'var(--text-tertiary)', marginTop: '6px', lineHeight: '1.4' }}>
                  Use ranges like <code>1-10</code>, <code>1, 3, 5-8</code>, or <code>10-</code>.
                </span>

                {folderRange.trim() && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed rgba(139, 92, 246, 0.2)' }}>
                    <span style={{ fontSize: '11px', fontWeight: 600, color: filteredFolderKeys.length > 0 ? 'var(--accent-secondary)' : '#ef4444' }}>
                      {filteredFolderKeys.length} of {sortedFolderKeys.length} folders
                    </span>
                    <button 
                      type="button" 
                      className="btn-secondary"
                      style={{ padding: '2px 8px', fontSize: '11px', height: 'auto', borderRadius: '4px' }}
                      onClick={() => {
                        setFolderRange('');
                        setFromFolder('');
                        setToFolder('');
                      }}
                    >
                      Clear Range
                    </button>
                  </div>
                )}
              </div>

              <div className="settings-form-group">
                <label htmlFor="pdf-page-size">Page Size</label>
                <select
                  id="pdf-page-size"
                  value={pdfOptions.pageSize}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, pageSize: e.target.value }))}
                >
                  <option value="a4">A4 (210 x 297 mm)</option>
                  <option value="letter">Letter (215.9 x 279.4 mm)</option>
                  <option value="legal">Legal (215.9 x 355.6 mm)</option>
                </select>
              </div>

              <div className="settings-form-group">
                <label htmlFor="pdf-margin-preset">Page Margins</label>
                <select
                  id="pdf-margin-preset"
                  value={pdfOptions.marginPreset}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, marginPreset: e.target.value }))}
                >
                  {Object.entries(MARGIN_PRESETS).map(([key, preset]) => (
                    <option key={key} value={key}>{preset.label}</option>
                  ))}
                </select>
              </div>

              {pdfOptions.marginPreset === 'custom' && (
                <div className="settings-form-group" style={{ marginLeft: '12px', marginTop: '-8px', marginBottom: '16px' }}>
                  <label>Custom Margins (mm)</label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <div>
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>Top</span>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        step="0.5"
                        value={pdfOptions.customMargins?.top ?? 15}
                        onChange={(e) => setPdfOptions(prev => ({
                          ...prev,
                          customMargins: { ...prev.customMargins, top: parseFloat(e.target.value) || 0 }
                        }))}
                      />
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>Bottom</span>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        step="0.5"
                        value={pdfOptions.customMargins?.bottom ?? 15}
                        onChange={(e) => setPdfOptions(prev => ({
                          ...prev,
                          customMargins: { ...prev.customMargins, bottom: parseFloat(e.target.value) || 0 }
                        }))}
                      />
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>Left</span>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        step="0.5"
                        value={pdfOptions.customMargins?.left ?? 15}
                        onChange={(e) => setPdfOptions(prev => ({
                          ...prev,
                          customMargins: { ...prev.customMargins, left: parseFloat(e.target.value) || 0 }
                        }))}
                      />
                    </div>
                    <div>
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>Right</span>
                      <input
                        type="number"
                        min="0"
                        max="60"
                        step="0.5"
                        value={pdfOptions.customMargins?.right ?? 15}
                        onChange={(e) => setPdfOptions(prev => ({
                          ...prev,
                          customMargins: { ...prev.customMargins, right: parseFloat(e.target.value) || 0 }
                        }))}
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.pageBreakPerFolder}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, pageBreakPerFolder: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">New page per folder</span>
                    <span className="toggle-secondary">Start each folder group on a clean sheet</span>
                  </div>
                </label>
              </div>

              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.separateLabelsByZip}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, separateLabelsByZip: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Separate labels by ZIP</span>
                    <span className="toggle-secondary">Treat same label from different ZIPs separately</span>
                  </div>
                </label>
              </div>

              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.showHeaders}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, showHeaders: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Show folder headers</span>
                    <span className="toggle-secondary">Draw folder boundaries in PDF</span>
                  </div>
                </label>
              </div>

              {pdfOptions.showHeaders && (
                <div className="settings-form-group" style={{ marginLeft: '12px', marginTop: '-8px', marginBottom: '16px' }}>
                  <label htmlFor="pdf-header-font-size">Header Font Size (pt)</label>
                  <input
                    type="number"
                    id="pdf-header-font-size"
                    min="6"
                    max="36"
                    value={pdfOptions.headerFontSize}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, headerFontSize: parseInt(e.target.value, 10) || 12 }))}
                  />
                </div>
              )}

              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.showLabels}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, showLabels: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Show segment labels</span>
                    <span className="toggle-secondary">Draw label tags above images</span>
                  </div>
                </label>
              </div>

              <div className="settings-form-group">
                <label htmlFor="pdf-image-gap">Gap Between Images (mm)</label>
                <input
                  type="number"
                  id="pdf-image-gap"
                  min="0"
                  max="50"
                  value={pdfOptions.imageGap}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, imageGap: parseInt(e.target.value, 10) ?? 0 }))}
                />
              </div>

              <div className="settings-form-group">
                <label htmlFor="pdf-size-mode">Image Size Mode</label>
                <select
                  id="pdf-size-mode"
                  value={pdfOptions.sizeMode}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, sizeMode: e.target.value }))}
                >
                  <option value="original">Original Size (1:1 Consistent Fonts)</option>
                  <option value="fitWidth">Scale to Fit Page Width</option>
                </select>
              </div>

              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.preventEnlarge}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, preventEnlarge: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Do not enlarge small crops</span>
                    <span className="toggle-secondary">Keep small portions at original size (no upscaling)</span>
                  </div>
                </label>
              </div>

              <div className="settings-form-group">
                <label htmlFor="pdf-image-scale">Global Image Scaling ({pdfOptions.imageScale}%)</label>
                <input
                  type="range"
                  id="pdf-image-scale"
                  min="10"
                  max="200"
                  step="5"
                  value={pdfOptions.imageScale}
                  onChange={(e) => setPdfOptions(prev => ({ ...prev, imageScale: parseInt(e.target.value, 10) || 100 }))}
                  style={{ cursor: 'pointer', width: '100%' }}
                />
              </div>

              {/* Per-Label Width / Scale Overrides */}
              {labelOrder.length > 0 && (
                <div className="settings-form-group" style={{ background: 'rgba(139, 92, 246, 0.04)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(139, 92, 246, 0.14)', marginBottom: '16px' }}>
                  <label style={{ marginBottom: '8px', display: 'block' }}>Per-Label Width / Scale</label>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {labelOrder.map((labelKey) => {
                      const currentOverride = pdfOptions.labelScales?.[labelKey] || { mode: 'inherit', scale: 100 };
                      return (
                        <div key={labelKey} style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '12px', fontWeight: 500, flex: '1 1 90px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={labelKey}>
                            {labelKey}
                          </span>
                          <select
                            value={currentOverride.mode}
                            onChange={(e) => {
                              const nextMode = e.target.value;
                              setPdfOptions(prev => ({
                                ...prev,
                                labelScales: {
                                  ...(prev.labelScales || {}),
                                  [labelKey]: {
                                    mode: nextMode,
                                    scale: currentOverride.scale || 100
                                  }
                                }
                              }));
                            }}
                            style={{ flex: '0 0 auto', width: '108px', padding: '4px 6px', fontSize: '12px' }}
                          >
                            <option value="inherit">Default</option>
                            <option value="custom">Custom %</option>
                            <option value="fitWidth">Fit Width</option>
                          </select>
                          {currentOverride.mode === 'custom' && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                              <input
                                type="number"
                                min="25"
                                max="300"
                                step="5"
                                value={currentOverride.scale ?? 100}
                                onChange={(e) => {
                                  const val = Math.max(25, Math.min(300, parseInt(e.target.value, 10) || 100));
                                  setPdfOptions(prev => ({
                                    ...prev,
                                    labelScales: {
                                      ...(prev.labelScales || {}),
                                      [labelKey]: {
                                        mode: 'custom',
                                        scale: val
                                      }
                                    }
                                  }));
                                }}
                                style={{ width: '58px', padding: '4px 6px', fontSize: '12px' }}
                              />
                              <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>%</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Page Numbers */}
              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.showPageNumbers}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, showPageNumbers: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Show page numbers</span>
                    <span className="toggle-secondary">Plain page number in footer</span>
                  </div>
                </label>
              </div>

              {pdfOptions.showPageNumbers && (
                <div className="settings-form-group" style={{ marginLeft: '12px', marginTop: '-8px', marginBottom: '16px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <div>
                    <label htmlFor="pdf-start-page">Start Number</label>
                    <input
                      type="number"
                      id="pdf-start-page"
                      min="0"
                      value={pdfOptions.startPageNumber}
                      onChange={(e) => {
                        const parsed = parseInt(e.target.value, 10);
                        setPdfOptions(prev => ({ ...prev, startPageNumber: Number.isNaN(parsed) ? 1 : Math.max(0, parsed) }));
                      }}
                    />
                  </div>
                  <div>
                    <label htmlFor="pdf-page-align">Alignment</label>
                    <select
                      id="pdf-page-align"
                      value={pdfOptions.pageNumberAlign}
                      onChange={(e) => setPdfOptions(prev => ({ ...prev, pageNumberAlign: e.target.value }))}
                    >
                      <option value="left">Left</option>
                      <option value="center">Center</option>
                      <option value="right">Right</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Image Optimization (PDF & Word) */}
              <div className="settings-toggle-group">
                <label className="toggle-switch-container">
                  <input
                    type="checkbox"
                    checked={pdfOptions.optimizeImages}
                    onChange={(e) => setPdfOptions(prev => ({ ...prev, optimizeImages: e.target.checked }))}
                  />
                  <span className="toggle-slider"></span>
                  <div className="toggle-label-details">
                    <span className="toggle-primary">Optimize file size (JPEG)</span>
                    <span className="toggle-secondary">Compress crops to JPEG in PDF &amp; Word</span>
                  </div>
                </label>
              </div>

              <div className="action-buttons-group" style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '16px' }}>
                <button
                  className="btn-primary btn-lg btn-full-width"
                  disabled={assembledFolderKeys.length === 0 || isGenerating || isGeneratingDocx}
                  onClick={handleGeneratePDF}
                >
                  {isGenerating ? (
                    <>
                      <div className="spinner-sm spinner-white"></div>
                      Generating PDF...
                    </>
                  ) : (
                    <>
                      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: '8px' }}>
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>
                      </svg>
                      Assemble & Build PDF
                    </>
                  )}
                </button>

                <button
                  className="btn-secondary btn-lg btn-full-width btn-export-docx"
                  disabled={assembledFolderKeys.length === 0 || isGenerating || isGeneratingDocx}
                  onClick={handleGenerateDOCX}
                  style={{
                    background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
                    color: '#ffffff',
                    border: '1px solid rgba(37, 99, 235, 0.3)',
                    boxShadow: '0 4px 12px rgba(37, 99, 235, 0.25)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: (assembledFolderKeys.length === 0 || isGenerating || isGeneratingDocx) ? 'not-allowed' : 'pointer',
                    opacity: (assembledFolderKeys.length === 0 || isGenerating || isGeneratingDocx) ? 0.5 : 1
                  }}
                >
                  {isGeneratingDocx ? (
                    <>
                      <div className="spinner-sm spinner-white"></div>
                      Generating Word Doc...
                    </>
                  ) : (
                    <>
                      <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ marginRight: '8px' }}>
                        <path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/>
                        <polyline points="14 2 14 8 20 8"/>
                        <line x1="16" y1="13" x2="8" y2="13"/>
                        <line x1="16" y1="17" x2="8" y2="17"/>
                        <line x1="10" y1="9" x2="8" y2="9"/>
                      </svg>
                      Export Word Document (.docx)
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Right Column: Visual Preview Rows */}
            <div className="preview-display-panel">
              <div className="preview-panel-header">
                <h3>
                  Assembled Folders Preview ({assembledFolderKeys.length}
                  {sortedFolderKeys.length !== assembledFolderKeys.length ? ` of ${sortedFolderKeys.length}` : ''})
                </h3>
                <span className="preview-count-meta">
                  {folderRange.trim() ? `Filtered by range "${folderRange}"` : 'Sorted numerically'}
                </span>
              </div>

              <div className="preview-rows-container">
                {assembledFolderKeys.length === 0 ? (
                  <div className="empty-preview-state" style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-tertiary)' }}>
                    <span>
                      {sortedFolderKeys.length === 0
                        ? 'No preview available. Upload zip archives above.'
                        : filteredFolderKeys.length === 0
                          ? `No folders match the range filter "${folderRange}".`
                          : 'All labels in the selected folders are removed. Restore at least one label above.'}
                    </span>
                  </div>
                ) : (
                  assembledFolderKeys.map((folderNum) => {
                    const rawEntries = assembledFolders[folderNum] || [];
                    const sortedEntries = sortEntriesByLabelOrder(rawEntries, labelOrder, pdfOptions.separateLabelsByZip);

                    return (
                      <div key={folderNum} className="preview-folder-row">
                        <div className="preview-folder-tag">
                          <span className="folder-number">Folder {folderNum}</span>
                          <span className="segments-count">{sortedEntries.length} items</span>
                        </div>
                        <div className="preview-folder-cells">
                          {sortedEntries.map((entry, idx) => (
                            <div key={entry.id || idx} className="preview-image-cell">
                              <div className="cell-image-wrapper">
                                {entry.imageDataUrl ? (
                                  <img 
                                    src={entry.imageDataUrl} 
                                    alt={`${folderNum} - ${entry.label}`} 
                                    className="cell-image-thumbnail"
                                  />
                                ) : (
                                  <div className="cell-image-missing">No Image</div>
                                )}
                              </div>
                              <div className="cell-meta">
                                <span className="cell-label">{entry.label}</span>
                                <span className="cell-source" title={`From ${entry.zipName}`}>
                                  {entry.zipName ? entry.zipName.slice(0, 12) + '...' : ''}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
