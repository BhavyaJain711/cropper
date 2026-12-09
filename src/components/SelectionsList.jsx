import { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { compareEntriesByPageAndY } from '../utils/zipParser';
import { isFolderInRange } from '../utils/assemblerLayout';

function EditableText({ initialText, onSave }) {
  const [text, setText] = useState(initialText || '');
  const [prevInitialText, setPrevInitialText] = useState(initialText);

  if (initialText !== prevInitialText) {
    setPrevInitialText(initialText);
    setText(initialText || '');
  }

  return (
    <textarea
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== (initialText || '')) {
          onSave(text);
        }
      }}
      onClick={(e) => e.stopPropagation()}
      placeholder="No text layer (click to type text/notes...)"
      className="card-edit-textarea"
      title="Edit extracted text (auto-saves on blur)"
    />
  );
}

function EditableFolderNumber({ initialNumber, onSave, className = "card-edit-number", title = "Change folder number" }) {
  const [val, setVal] = useState(initialNumber ?? 0);
  const [prevInitial, setPrevInitial] = useState(initialNumber);

  if (initialNumber !== prevInitial) {
    setPrevInitial(initialNumber);
    setVal(initialNumber ?? 0);
  }

  const handleCommit = () => {
    const parsed = parseInt(val, 10);
    const num = isNaN(parsed) ? 0 : Math.max(0, parsed);
    if (num !== initialNumber) {
      onSave(num);
    }
  };

  return (
    <input
      type="number"
      min="0"
      className={className}
      value={val}
      onChange={(e) => setVal(e.target.value)}
      onBlur={handleCommit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleCommit();
          e.target.blur();
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      title={title}
    />
  );
}

export default function SelectionsList({
  selections,
  onDeleteSelection,
  onJumpToPage,
  onClearAll,
  onUpdateSelection,
  labelOptions = [],

  // Sessions management
  activeFileName,
  savedSessionsList = {},
  onRefreshSessions,
  onLoadSession,
  onDeleteSession,
  onClearAllSessions,
  onExportSessionsJSON,
  onImportSessionsJSON,
  onSelectionContextMenu,
  onCopySelectionImage
}) {
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState('selections');
  const [exportModalSession, setExportModalSession] = useState(null);
  const [exportMode, setExportMode] = useState('all'); // 'all' | 'range'
  const [exportFromFolder, setExportFromFolder] = useState('');
  const [exportToFolder, setExportToFolder] = useState('');
  const [exportRangeText, setExportRangeText] = useState('');

  const handleSwitchTab = (tab) => {
    setActiveTab(tab);
    if (tab === 'sessions' && onRefreshSessions) {
      onRefreshSessions();
    }
  };

  // Group selections by folder number using useMemo
  const groupedSelections = useMemo(() => {
    const groups = selections.reduce((acc, selection) => {
      const num = selection.number || 0;
      if (!acc[num]) {
        acc[num] = [];
      }
      acc[num].push(selection);
      return acc;
    }, {});

    Object.keys(groups).forEach((num) => {
      groups[num].sort(compareEntriesByPageAndY);
    });

    return groups;
  }, [selections]);

  // Sort folder groups in descending numeric order by folder number (#10, #9 ... #1, #0)
  const sortedFolders = useMemo(() => {
    return Object.keys(groupedSelections).sort((a, b) => {
      return b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [groupedSelections]);

  const toggleMobileExpanded = () => {
    setMobileExpanded(!mobileExpanded);
  };

  const handleExportIndividualSession = (e, sessionFileName, sessionData) => {
    e.stopPropagation();
    setExportModalSession({ fileName: sessionFileName, data: sessionData });
    setExportMode('all');
    setExportFromFolder('');
    setExportToFolder('');
    setExportRangeText('');
  };

  const exportSessionStats = useMemo(() => {
    const list = exportModalSession?.data?.selections || [];
    let min = Infinity;
    let max = -Infinity;
    list.forEach((s) => {
      const n = parseInt(s.number ?? 0, 10);
      if (!isNaN(n)) {
        if (n < min) min = n;
        if (n > max) max = n;
      }
    });
    return {
      total: list.length,
      minFolder: min !== Infinity ? min : null,
      maxFolder: max !== -Infinity ? max : null
    };
  }, [exportModalSession]);

  const matchingExportSelections = useMemo(() => {
    const list = exportModalSession?.data?.selections || [];
    if (exportMode === 'all') return list;
    if (!exportRangeText.trim()) return [];
    return list.filter((s) => isFolderInRange(s.number ?? 0, exportRangeText));
  }, [exportModalSession, exportMode, exportRangeText]);

  const updateExportRangeFromTo = (fromVal, toVal) => {
    if (fromVal !== '' || toVal !== '') {
      setExportRangeText(`${fromVal}-${toVal}`);
    } else {
      setExportRangeText('');
    }
  };

  const handleExportFromChange = (e) => {
    const val = e.target.value;
    setExportFromFolder(val);
    updateExportRangeFromTo(val, exportToFolder);
  };

  const handleExportToChange = (e) => {
    const val = e.target.value;
    setExportToFolder(val);
    updateExportRangeFromTo(exportFromFolder, val);
  };

  const handleExportRangeTextChange = (e) => {
    const val = e.target.value;
    setExportRangeText(val);
    if (val.includes('-') && !val.includes(',')) {
      const [f, t] = val.split('-').map((s) => s.trim());
      setExportFromFolder(f || '');
      setExportToFolder(t || '');
    } else {
      setExportFromFolder('');
      setExportToFolder('');
    }
  };

  const handleConfirmExportSession = () => {
    if (!exportModalSession) return;
    const { fileName: sessionFileName, data: sessionData } = exportModalSession;
    const baseName = sessionFileName.replace(/\.[^/.]+$/, '');
    const payloadData =
      exportMode === 'all'
        ? sessionData
        : { ...sessionData, selections: matchingExportSelections };

    const blob = new Blob([JSON.stringify({ [sessionFileName]: payloadData }, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;

    if (exportMode === 'range' && exportRangeText.trim()) {
      const safeRange = exportRangeText.trim().replace(/[^a-zA-Z0-9-]+/g, '_');
      a.download = `cropper_session_${baseName}_folders_${safeRange}.json`;
    } else {
      a.download = `cropper_session_${baseName}.json`;
    }

    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setExportModalSession(null);
  };

  const savedSessionsKeys = Object.keys(savedSessionsList).sort((a, b) => {
    const dateA = new Date(savedSessionsList[a].lastModified || 0);
    const dateB = new Date(savedSessionsList[b].lastModified || 0);
    return dateB - dateA; // Sort newest first
  });

  return (
    <div className={`selections-sidebar ${mobileExpanded ? 'mobile-expanded' : ''}`}>
      {/* Mobile Drawer Header / Pull bar */}
      <div className="sidebar-mobile-handle" onClick={toggleMobileExpanded}>
        <div className="handle-bar"></div>
        <div className="mobile-title-row">
          <span>Extractions ({selections.length}) & Saved Projects</span>
          <button className="btn-mobile-toggle">
            {mobileExpanded ? (
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
            )}
          </button>
        </div>
      </div>

      {/* Sidebar Navigation Tabs */}
      <div className="sidebar-tabs">
        <button
          className={`sidebar-tab ${activeTab === 'selections' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('selections')}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/><line x1="9" y1="19" x2="15" y2="19"/><line x1="9" y1="11" x2="10" y2="11"/></svg>
          Active Crop ({selections.length})
        </button>
        <button
          className={`sidebar-tab ${activeTab === 'sessions' ? 'active' : ''}`}
          onClick={() => handleSwitchTab('sessions')}
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          Saved Projects ({savedSessionsKeys.length})
        </button>
      </div>

      {/* Sidebar Content */}
      <div className="sidebar-content">
        {activeTab === 'selections' ? (
          <>
            <div className="sidebar-header">
              <h2>Active Selections</h2>
              {selections.length > 0 && (
                <button className="btn-clear-all" onClick={onClearAll} title="Clear all selections">
                  Clear All
                </button>
              )}
            </div>

            {selections.length === 0 ? (
              <div className="sidebar-empty">
                <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                {activeFileName ? (
                  <>
                    <p>No selections made on this PDF yet.</p>
                    <span className="instructions-hint">
                      1. Set <strong>Folder #</strong> and <strong>File Label</strong><br />
                      2. Click top-left corner on PDF<br />
                      3. Click bottom-right corner to crop
                    </span>
                  </>
                ) : (
                  <>
                    <p>Please open a PDF file to begin cropping.</p>
                    <span className="instructions-hint">
                      Or go to the <strong>Saved Projects</strong> tab to load your previous workspace.
                    </span>
                  </>
                )}
              </div>
            ) : (
              <div className="sidebar-groups-container">
                {sortedFolders.map((folderNum) => (
                  <div key={folderNum} className="folder-group">
                    <div className="folder-group-title">
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                      <span>Folder Group #{folderNum}</span>
                    </div>
                    
                    <div className="folder-group-items">
                      {groupedSelections[folderNum].map((sel) => (
                        <div 
                          key={sel.id} 
                          className="selection-card"
                          onClick={() => onJumpToPage(sel.page)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectionContextMenu && onSelectionContextMenu(e, sel);
                          }}
                        >
                          <div className="selection-card-header">
                            <div className="card-editor-fields" onClick={(e) => e.stopPropagation()}>
                              {/* Label drop down select */}
                              <select
                                className="card-edit-select"
                                value={sel.label}
                                onChange={(e) => onUpdateSelection(sel.id, { label: e.target.value })}
                                title="Change label"
                              >
                                {labelOptions.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt}
                                  </option>
                                ))}
                                {!labelOptions.includes(sel.label) && (
                                  <option value={sel.label}>{sel.label}</option>
                                )}
                              </select>

                              {/* Folder number input */}
                              <span className="folder-number-prefix">#</span>
                              <EditableFolderNumber
                                initialNumber={sel.number}
                                onSave={(newNum) => onUpdateSelection(sel.id, { number: newNum })}
                                className="card-edit-number"
                                title="Change folder number"
                              />
                            </div>

                            <div className="card-meta">
                              <span>Page {sel.page}</span>
                              <button
                                className="btn-card-copy"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCopySelectionImage && onCopySelectionImage(sel);
                                }}
                                title="Copy selection image to clipboard (Right-click for more options)"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                                </svg>
                              </button>
                              <button
                                className="btn-card-delete"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteSelection(sel.id);
                                }}
                                title="Delete this extraction"
                              >
                                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                              </button>
                            </div>
                          </div>

                          {/* Image Preview */}
                          {sel.imageDataUrl && (
                            <div className="card-image-preview">
                              <img src={sel.imageDataUrl} alt={`Crop of page ${sel.page}`} />
                            </div>
                          )}

                          {/* Extracted Text Area */}
                          <div className="card-text-details">
                            <EditableText
                              initialText={sel.text}
                              onSave={(newText) => onUpdateSelection(sel.id, { text: newText })}
                            />
                            {sel.fontFamily && (
                              <div className="text-style-meta">
                                <span>Style: <code>{sel.fontFamily}</code></span>
                                <span>Size: <code>{sel.fontSize}pt</code></span>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          /* Saved Projects Tab */
          <>
            <div className="sidebar-header">
              <h2>Saved Sessions</h2>
              <div className="sessions-header-actions">
                <button
                  className="btn-sessions-action"
                  onClick={onExportSessionsJSON}
                  title="Backup all saved sessions to a JSON file"
                >
                  Backup All
                </button>
                <label className="btn-sessions-action-label" title="Restore sessions from a JSON backup">
                  Import Backup
                  <input
                    type="file"
                    accept="application/json"
                    onChange={onImportSessionsJSON}
                    style={{ display: 'none' }}
                  />
                </label>
              </div>
            </div>

            <div className="sessions-list-container">
              {savedSessionsKeys.length === 0 ? (
                <div className="sidebar-empty">
                  <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                  <p>No saved projects in local storage.</p>
                  <span className="instructions-hint">
                    Sessions are saved automatically as you load a PDF and make selections.
                  </span>
                </div>
              ) : (
                <div className="saved-sessions-list">
                  {savedSessionsKeys.map((sessionName) => {
                    const session = savedSessionsList[sessionName];
                    const isActive = sessionName === activeFileName;
                    const dateStr = session.lastModified 
                      ? new Date(session.lastModified).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })
                      : 'Unknown Date';

                    return (
                      <div
                        key={sessionName}
                        className={`session-row-card ${isActive ? 'active' : ''}`}
                        onClick={() => onLoadSession(sessionName, session)}
                        title={isActive ? 'Active project workspace' : 'Click to load this workspace'}
                      >
                        <div className="session-card-body">
                          <div className="session-title-group">
                            <span className="session-name" title={sessionName}>{sessionName}</span>
                            {isActive && <span className="active-badge">Active</span>}
                          </div>
                          
                          <div className="session-details-group">
                            <span>{session.selections?.length || 0} extraction(s)</span>
                            <span className="bullet-separator">•</span>
                            <span>{dateStr}</span>
                          </div>
                        </div>

                        <div className="session-actions-overlay">
                          <button
                            className="session-icon-btn btn-export-session"
                            onClick={(e) => handleExportIndividualSession(e, sessionName, session)}
                            title="Export this session as JSON file"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                          </button>
                          <button
                            className="session-icon-btn btn-delete-session"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteSession(sessionName);
                            }}
                            title="Delete this session from storage"
                          >
                            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <div className="sidebar-sessions-footer">
                    <button className="btn-clear-all-sessions" onClick={onClearAllSessions}>
                      Clear All Saved Sessions
                    </button>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {exportModalSession &&
        createPortal(
          <div className="help-modal-overlay" onClick={() => setExportModalSession(null)}>
            <div
              className="help-modal-content session-export-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                className="help-close-btn"
                onClick={() => setExportModalSession(null)}
                aria-label="Close export dialog"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
              </button>

              <div>
                <h3 style={{ margin: 0 }}>Download Session JSON</h3>
                <p className="session-export-subtitle">{exportModalSession.fileName}</p>
              </div>

              <div className="session-export-stats">
                <span>{exportSessionStats.total} extraction(s)</span>
                {exportSessionStats.minFolder !== null && (
                  <span>
                    Folders: {exportSessionStats.minFolder} – {exportSessionStats.maxFolder}
                  </span>
                )}
              </div>

              <div className="session-export-modes">
                <button
                  type="button"
                  className={`session-export-mode-card ${exportMode === 'all' ? 'active' : ''}`}
                  onClick={() => setExportMode('all')}
                >
                  <strong>Download All</strong>
                  <span>All {exportSessionStats.total} extraction(s)</span>
                </button>
                <button
                  type="button"
                  className={`session-export-mode-card ${exportMode === 'range' ? 'active' : ''}`}
                  onClick={() => setExportMode('range')}
                >
                  <strong>Folder Range</strong>
                  <span>Filter by folder number</span>
                </button>
              </div>

              {exportMode === 'range' && (
                <div className="session-export-range-box">
                  <div className="session-export-range-row">
                    <div className="session-export-field">
                      <label htmlFor="session-export-from">From Folder</label>
                      <input
                        id="session-export-from"
                        type="number"
                        min="0"
                        placeholder={exportSessionStats.minFolder !== null ? String(exportSessionStats.minFolder) : 'Min'}
                        value={exportFromFolder}
                        onChange={handleExportFromChange}
                      />
                    </div>
                    <div className="session-export-field">
                      <label htmlFor="session-export-to">To Folder</label>
                      <input
                        id="session-export-to"
                        type="number"
                        min="0"
                        placeholder={exportSessionStats.maxFolder !== null ? String(exportSessionStats.maxFolder) : 'Max'}
                        value={exportToFolder}
                        onChange={handleExportToChange}
                      />
                    </div>
                  </div>

                  <div className="session-export-field">
                    <label htmlFor="session-export-range-expr">Or Range Expression</label>
                    <input
                      id="session-export-range-expr"
                      type="text"
                      placeholder="e.g. 1-20, 25, 30-40"
                      value={exportRangeText}
                      onChange={handleExportRangeTextChange}
                    />
                  </div>

                  <div
                    className={`session-export-match-info ${
                      exportRangeText.trim() && matchingExportSelections.length === 0 ? 'empty' : ''
                    }`}
                  >
                    {!exportRangeText.trim()
                      ? 'Enter a folder range above to filter selections.'
                      : `${matchingExportSelections.length} of ${exportSessionStats.total} extraction(s) match`}
                  </div>
                </div>
              )}

              <div className="session-export-actions">
                <button
                  type="button"
                  className="session-export-cancel-btn"
                  onClick={() => setExportModalSession(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="session-export-download-btn"
                  disabled={
                    exportMode === 'range' &&
                    (!exportRangeText.trim() || matchingExportSelections.length === 0)
                  }
                  onClick={handleConfirmExportSession}
                >
                  {exportMode === 'all'
                    ? `Download All (${exportSessionStats.total})`
                    : `Download Range (${matchingExportSelections.length})`}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
