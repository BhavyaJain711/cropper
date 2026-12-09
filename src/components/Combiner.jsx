import { useState, useEffect, useMemo } from 'react';
import { saveAs } from 'file-saver';
import { getAllSessions, importAllSessions } from '../utils/db';
import {
  inspectPdfFile,
  parseSessionsFromJsonFile,
  findMatchingSessionId,
  combinePdfsAndLabels,
  naturalCompare,
  stripPdfExtension
} from '../utils/pdfCombiner';

function formatFileSize(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function Combiner({ onSessionsUpdated }) {
  // Ordered list of PDF items:
  // { id, name, size, pageCount, arrayBuffer, selectedSessionId }
  const [pdfItems, setPdfItems] = useState([]);

  // Available label sessions from IndexedDB + uploaded JSON files:
  // { id, sourceLabel, sessionKey, selectionCount, sessionData, origin: 'saved' | 'json' }
  const [savedSessions, setSavedSessions] = useState([]);
  const [uploadedSessions, setUploadedSessions] = useState([]);

  const [outputName, setOutputName] = useState('combined_book');
  const [hasEditedOutputName, setHasEditedOutputName] = useState(false);
  const [saveToDb, setSaveToDb] = useState(true);

  const [isLoadingPdfs, setIsLoadingPdfs] = useState(false);
  const [isLoadingJson, setIsLoadingJson] = useState(false);
  const [isCombining, setIsCombining] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [lastResult, setLastResult] = useState(null);

  // Load saved sessions from IndexedDB on mount
  useEffect(() => {
    let active = true;
    async function loadSaved() {
      try {
        const all = await getAllSessions();
        if (!active || !all) return;
        const list = Object.entries(all).map(([key, val]) => ({
          id: `saved::${key}`,
          sourceLabel: `${key} (${(val.selections || []).length} labels — Saved)`,
          sessionKey: key,
          selectionCount: (val.selections || []).length,
          sessionData: { ...val, fileName: val.fileName || key },
          origin: 'saved'
        }));
        setSavedSessions(list);
      } catch (err) {
        console.error('Failed to load saved sessions for Combiner:', err);
      }
    }
    loadSaved();
    return () => {
      active = false;
    };
  }, []);

  // Uploaded JSON sessions take priority over saved sessions in auto-matching
  const allAvailableSessions = useMemo(
    () => [...uploadedSessions, ...savedSessions],
    [uploadedSessions, savedSessions]
  );

  const sessionMap = useMemo(() => {
    const map = {};
    for (const s of allAvailableSessions) {
      map[s.id] = s;
    }
    return map;
  }, [allAvailableSessions]);

  // Compute cumulative page ranges and totals for each PDF in current order
  const pdfRowsWithOffsets = useMemo(() => {
    let offset = 0;
    return pdfItems.map((item) => {
      const startPage = offset + 1;
      const endPage = offset + item.pageCount;
      const matchedSession = item.selectedSessionId ? sessionMap[item.selectedSessionId] : null;
      const row = {
        ...item,
        pageOffset: offset,
        startPage,
        endPage,
        matchedSession
      };
      offset = endPage;
      return row;
    });
  }, [pdfItems, sessionMap]);

  const totalPages = useMemo(
    () => pdfItems.reduce((sum, item) => sum + item.pageCount, 0),
    [pdfItems]
  );

  const totalLabels = useMemo(
    () =>
      pdfRowsWithOffsets.reduce(
        (sum, row) => sum + (row.matchedSession ? row.matchedSession.selectionCount : 0),
        0
      ),
    [pdfRowsWithOffsets]
  );

  const handleAddPdfs = async (fileList) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg('');
    setLastResult(null);
    setIsLoadingPdfs(true);

    try {
      const files = Array.from(fileList).filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (files.length === 0) {
        throw new Error('Please select valid PDF files.');
      }

      const inspected = await Promise.all(files.map((f) => inspectPdfFile(f)));

      setPdfItems((prev) => {
        const existingNames = new Set(prev.map((p) => p.name));
        const additions = [];
        for (const info of inspected) {
          if (existingNames.has(info.name)) continue;
          existingNames.add(info.name);
          const matchedId = findMatchingSessionId(info.name, allAvailableSessions);
          additions.push({
            id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            ...info,
            selectedSessionId: matchedId
          });
        }
        const next = [...prev, ...additions];
        if (!hasEditedOutputName && next.length > 0 && prev.length === 0) {
          setOutputName(`${stripPdfExtension(next[0].name)}_combined`);
        }
        return next;
      });
    } catch (err) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to read one or more PDF files.');
    } finally {
      setIsLoadingPdfs(false);
    }
  };

  const handleAddJsonFiles = async (fileList) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg('');
    setLastResult(null);
    setIsLoadingJson(true);

    try {
      const files = Array.from(fileList);
      const parsedGroups = await Promise.all(files.map((f) => parseSessionsFromJsonFile(f)));
      const flatNew = parsedGroups.flat().map((entry) => ({
        ...entry,
        origin: 'json'
      }));

      setUploadedSessions((prev) => {
        const byId = new Map(prev.map((s) => [s.id, s]));
        for (const entry of flatNew) {
          byId.set(entry.id, entry);
        }
        const nextUploaded = Array.from(byId.values());
        const combinedPool = [...nextUploaded, ...savedSessions];

        // Auto-match any PDF rows that don't yet have a session or match newly uploaded JSON
        setPdfItems((prevPdfs) =>
          prevPdfs.map((pdf) => {
            const newMatch = findMatchingSessionId(pdf.name, flatNew);
            if (newMatch) {
              return { ...pdf, selectedSessionId: newMatch };
            }
            if (!pdf.selectedSessionId) {
              const poolMatch = findMatchingSessionId(pdf.name, combinedPool);
              return { ...pdf, selectedSessionId: poolMatch };
            }
            return pdf;
          })
        );

        return nextUploaded;
      });
    } catch (err) {
      console.error(err);
      setErrorMsg(err.message || 'Failed to parse JSON label file.');
    } finally {
      setIsLoadingJson(false);
    }
  };

  const handleMoveItem = (index, direction) => {
    const target = index + direction;
    if (target < 0 || target >= pdfItems.length) return;
    setPdfItems((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setLastResult(null);
  };

  const handleRemoveItem = (id) => {
    setPdfItems((prev) => prev.filter((item) => item.id !== id));
    setLastResult(null);
  };

  const handleSortByName = () => {
    setPdfItems((prev) => [...prev].sort((a, b) => naturalCompare(a.name, b.name)));
    setLastResult(null);
  };

  const handleAutoMatchAll = () => {
    setPdfItems((prev) =>
      prev.map((item) => ({
        ...item,
        selectedSessionId: findMatchingSessionId(item.name, allAvailableSessions)
      }))
    );
  };

  const handleSessionChange = (pdfId, sessionId) => {
    setPdfItems((prev) =>
      prev.map((item) => (item.id === pdfId ? { ...item, selectedSessionId: sessionId } : item))
    );
    setLastResult(null);
  };

  const handleClearAll = () => {
    setPdfItems([]);
    setUploadedSessions([]);
    setLastResult(null);
    setErrorMsg('');
  };

  const handleCombine = async () => {
    if (pdfItems.length === 0) return;
    setErrorMsg('');
    setIsCombining(true);
    setProgressText('Preparing PDFs...');

    try {
      const itemsToMerge = pdfItems.map((item) => ({
        name: item.name,
        arrayBuffer: item.arrayBuffer,
        pageCount: item.pageCount,
        sessionData: item.selectedSessionId
          ? sessionMap[item.selectedSessionId]?.sessionData || null
          : null
      }));

      const result = await combinePdfsAndLabels(itemsToMerge, outputName, ({ current, total, fileName }) => {
        setProgressText(`Merging ${current}/${total}: ${fileName}`);
      });

      if (saveToDb) {
        setProgressText('Saving combined session to Cropper...');
        const currentAll = await getAllSessions();
        const mergedSessions = {
          ...(currentAll || {}),
          [result.pdfFileName]: result.combinedSession
        };
        await importAllSessions(mergedSessions);
        if (onSessionsUpdated) {
          await onSessionsUpdated();
        }
        setSavedSessions((prev) => {
          const filtered = prev.filter((s) => s.sessionKey !== result.pdfFileName);
          return [
            {
              id: `saved::${result.pdfFileName}`,
              sourceLabel: `${result.pdfFileName} (${result.totalSelections} labels — Saved)`,
              sessionKey: result.pdfFileName,
              selectionCount: result.totalSelections,
              sessionData: result.combinedSession,
              origin: 'saved'
            },
            ...filtered
          ];
        });
      }

      saveAs(result.pdfBlob, result.pdfFileName);
      saveAs(result.jsonBlob, result.jsonFileName);

      setLastResult(result);
    } catch (err) {
      console.error('Combine failed:', err);
      setErrorMsg(err.message || 'Failed to combine PDFs and labels.');
    } finally {
      setIsCombining(false);
      setProgressText('');
    }
  };

  return (
    <div className="assembler-container combiner-container">
      {/* Step 1: Upload PDFs and Label JSONs */}
      <section className="assembler-section">
        <div className="section-header">
          <h2>1. Add Split PDFs &amp; Label Files</h2>
          <p className="section-desc">
            Upload the PDFs you want to merge into one book. Matching label sessions saved in
            this browser are detected automatically, or you can upload exported session/backup{' '}
            <code>.json</code> files.
          </p>
        </div>

        <div className="combiner-upload-grid">
          <label
            className="upload-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              e.currentTarget.classList.add('dragover');
            }}
            onDragLeave={(e) => {
              e.currentTarget.classList.remove('dragover');
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.currentTarget.classList.remove('dragover');
              handleAddPdfs(e.dataTransfer.files);
            }}
          >
            <input
              type="file"
              accept="application/pdf,.pdf"
              multiple
              onChange={(e) => {
                handleAddPdfs(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="upload-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="12" y1="18" x2="12" y2="12" />
                <line x1="9" y1="15" x2="15" y2="15" />
              </svg>
            </div>
            <div className="upload-text">
              {isLoadingPdfs ? (
                <span>Reading PDFs...</span>
              ) : (
                <>
                  <strong>Click or drop PDF files here</strong>
                  <span>Select all parts of your split book (.pdf)</span>
                </>
              )}
            </div>
          </label>

          <label
            className="upload-dropzone combiner-json-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              e.currentTarget.classList.add('dragover');
            }}
            onDragLeave={(e) => {
              e.currentTarget.classList.remove('dragover');
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.currentTarget.classList.remove('dragover');
              handleAddJsonFiles(e.dataTransfer.files);
            }}
          >
            <input
              type="file"
              accept="application/json,.json"
              multiple
              onChange={(e) => {
                handleAddJsonFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="upload-icon">
              <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
            </div>
            <div className="upload-text">
              {isLoadingJson ? (
                <span>Parsing label files...</span>
              ) : (
                <>
                  <strong>Click or drop Label JSON files (optional)</strong>
                  <span>
                    Supports individual session JSONs or Backup All JSON (
                    {savedSessions.length} saved session{savedSessions.length === 1 ? '' : 's'} already
                    available)
                  </span>
                </>
              )}
            </div>
          </label>
        </div>

        {errorMsg && <div className="assembler-error">{errorMsg}</div>}
      </section>

      {/* Step 2: Order & Match Labels */}
      {pdfItems.length > 0 && (
        <section className="assembler-section">
          <div className="section-header combiner-list-header">
            <div>
              <h2>2. Order PDFs &amp; Verify Label Mapping</h2>
              <p className="section-desc">
                Arrange the PDFs in the exact page order of the combined book. Label page numbers
                will automatically shift by the preceding PDFs&apos; page counts.
              </p>
            </div>
            <div className="combiner-list-actions">
              <span className="combiner-summary-pill">
                {pdfItems.length} PDF{pdfItems.length === 1 ? '' : 's'} &bull; {totalPages} pages
                &bull; {totalLabels} labels
              </span>
              <button type="button" className="btn btn-secondary" onClick={handleSortByName}>
                Sort by Name
              </button>
              <button type="button" className="btn btn-secondary" onClick={handleAutoMatchAll}>
                Auto-Match Labels
              </button>
              <button type="button" className="btn btn-secondary" onClick={handleClearAll}>
                Clear All
              </button>
            </div>
          </div>

          <div className="combiner-rows">
            {pdfRowsWithOffsets.map((row, idx) => (
              <div key={row.id} className="combiner-row">
                <div className="combiner-row-order">
                  <span className="combiner-index-badge">#{idx + 1}</span>
                  <div className="combiner-move-btns">
                    <button
                      type="button"
                      className="btn-icon-sm"
                      disabled={idx === 0}
                      onClick={() => handleMoveItem(idx, -1)}
                      title="Move up"
                    >
                      ▲
                    </button>
                    <button
                      type="button"
                      className="btn-icon-sm"
                      disabled={idx === pdfItems.length - 1}
                      onClick={() => handleMoveItem(idx, 1)}
                      title="Move down"
                    >
                      ▼
                    </button>
                  </div>
                </div>

                <div className="combiner-row-pdf">
                  <div className="combiner-pdf-name" title={row.name}>
                    {row.name}
                  </div>
                  <div className="combiner-pdf-meta">
                    <span>{row.pageCount} page{row.pageCount === 1 ? '' : 's'}</span>
                    <span>&bull;</span>
                    <span>{formatFileSize(row.size)}</span>
                    <span>&bull;</span>
                    <span className="combiner-page-range">
                      Combined pages {row.startPage}–{row.endPage}
                      {row.pageOffset > 0 ? ` (+${row.pageOffset} offset)` : ''}
                    </span>
                  </div>
                </div>

                <div className="combiner-row-labels">
                  <select
                    className="combiner-session-select"
                    value={row.selectedSessionId || ''}
                    onChange={(e) => handleSessionChange(row.id, e.target.value)}
                  >
                    <option value="">No labels attached (PDF pages only)</option>
                    {uploadedSessions.length > 0 && (
                      <optgroup label="Uploaded JSON Files">
                        {uploadedSessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.sourceLabel}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {savedSessions.length > 0 && (
                      <optgroup label="Saved Sessions (This Browser)">
                        {savedSessions.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.sourceLabel}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <span
                    className={`combiner-label-badge ${
                      row.matchedSession ? 'matched' : 'unmatched'
                    }`}
                  >
                    {row.matchedSession
                      ? `${row.matchedSession.selectionCount} labels`
                      : '0 labels'}
                  </span>
                </div>

                <button
                  type="button"
                  className="btn-remove-zip"
                  onClick={() => handleRemoveItem(row.id)}
                  title="Remove PDF"
                >
                  &times;
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Step 3: Output & Combine */}
      {pdfItems.length > 0 && (
        <section className="assembler-section">
          <div className="section-header">
            <h2>3. Combine &amp; Export</h2>
            <p className="section-desc">
              Generates one merged PDF and one combined Cropper session JSON file. You can open the
              merged PDF in the Cropper tab right away.
            </p>
          </div>

          <div className="combiner-export-controls">
            <div className="combiner-name-field">
              <label htmlFor="combiner-output-name">Output Base Name</label>
              <input
                id="combiner-output-name"
                type="text"
                className="combiner-text-input"
                value={outputName}
                onChange={(e) => {
                  setOutputName(e.target.value);
                  setHasEditedOutputName(true);
                  setLastResult(null);
                }}
                placeholder="combined_book"
              />
              <span className="combiner-output-preview">
                Files: <code>{stripPdfExtension(outputName) || 'combined_book'}.pdf</code> &amp;{' '}
                <code>{stripPdfExtension(outputName) || 'combined_book'}_labels.json</code>
              </span>
            </div>

            <label className="combiner-checkbox-label">
              <input
                type="checkbox"
                checked={saveToDb}
                onChange={(e) => setSaveToDb(e.target.checked)}
              />
              <span>
                Also save combined labels to Cropper&apos;s Saved Sessions (auto-loads when you open
                the combined PDF)
              </span>
            </label>

            <div className="combiner-action-row">
              <button
                type="button"
                className="btn btn-primary btn-generate"
                disabled={isCombining || pdfItems.length === 0}
                onClick={handleCombine}
              >
                {isCombining
                  ? progressText || 'Combining...'
                  : `Combine & Download PDF + Labels (${totalPages} pages, ${totalLabels} labels)`}
              </button>
            </div>
          </div>

          {lastResult && (
            <div className="combiner-success-box">
              <div>
                <strong>Combined successfully!</strong> Merged {lastResult.pdfCount} PDFs (
                {lastResult.totalPages} pages) and {lastResult.totalSelections} labels
                {saveToDb ? ' — saved to Cropper sessions' : ''}.
              </div>
              <div className="combiner-redownload-btns">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => saveAs(lastResult.pdfBlob, lastResult.pdfFileName)}
                >
                  Download {lastResult.pdfFileName}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => saveAs(lastResult.jsonBlob, lastResult.jsonFileName)}
                >
                  Download {lastResult.jsonFileName}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
