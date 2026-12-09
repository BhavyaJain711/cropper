import { useState, useEffect, useCallback } from 'react';
import { Routes, Route, Link, useLocation } from 'react-router-dom';
import Toolbar from './components/Toolbar';
import PDFViewer from './components/PDFViewer';
import SelectionsList from './components/SelectionsList';
import HelpModal from './components/HelpModal';
import Assembler from './components/Assembler';
import Combiner from './components/Combiner';
import SelectionContextMenu from './components/SelectionContextMenu';
import Toast from './components/Toast';
import { loadPDF, extractTextInRegion, cropCanvasRegion } from './utils/pdfUtils';
import { copyImageToClipboard, copyTextToClipboard } from './utils/clipboardUtils';
import { exportZip } from './utils/exportZip';
import { exportSelectionsDOCX } from './utils/docxGenerator';
import { saveSessionMetadata, addOrUpdateSelectionInDB, deleteSelectionFromDB, getSession, deleteSession, getAllSessions, clearAllSessions, importAllSessions } from './utils/db';
import './App.css';


// Utility to convert DataURL to Blob
function dataURLtoBlob(dataurl) {
  if (!dataurl) return null;
  try {
    const arr = dataurl.split(',');
    const mime = arr[0].match(/:(.*?);/)[1];
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  } catch (err) {
    console.error("Error converting DataURL to Blob:", err);
    return null;
  }
}

// Parse URL query parameters to retrieve custom labels
function getInitialLabelOptions() {
  const defaultLabels = [
    'Title',
    'Subtitle',
    'Body',
    'Table',
    'Image',
    'Header',
    'Footer'
  ];
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const labelsParam = searchParams.get('labels') || searchParams.get('params');
    if (labelsParam) {
      const trimmed = labelsParam.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            const clean = parsed.map(s => String(s).trim()).filter(Boolean);
            if (clean.length > 0) return clean;
          }
        } catch {
          // Fallback to comma split if JSON parse fails
        }
      }
      const splitLabels = trimmed.split(',').map(s => s.trim()).filter(Boolean);
      if (splitLabels.length > 0) {
        return splitLabels;
      }
    }
  } catch (err) {
    console.error("Error parsing URL parameters for labels:", err);
  }
  return defaultLabels;
}

export default function App() {
  const location = useLocation();
  const isAssembler = location.pathname === '/assembler';
  const isCombiner = location.pathname === '/combiner';
  const isCropper = !isAssembler && !isCombiner;

  const pdfDocState = useState(null);
  const [pdfDoc, setPdfDoc] = pdfDocState;
  const [fileName, setFileName] = useState('');

  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [currentNumber, setCurrentNumber] = useState(1);
  const [labelOptions, setLabelOptions] = useState(() => getInitialLabelOptions());
  const [currentLabel, setCurrentLabel] = useState(() => {
    const initial = getInitialLabelOptions();
    return initial.length > 0 ? initial[0] : 'Title';
  });
  const [selections, setSelections] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);

  // Edit Mode state (when enabled, lets user freely edit labels of marked items via dropdowns)
  const [isEditMode, setIsEditMode] = useState(false);

  // Undo/Redo history stacks
  const [history, setHistory] = useState([[]]);
  const [historyPointer, setHistoryPointer] = useState(0);

  // List of all saved sessions in IndexedDB
  const [savedSessionsList, setSavedSessionsList] = useState({});

  // Load sessions from IndexedDB on component mount
  useEffect(() => {
    async function loadSessions() {
      try {
        const sessions = await getAllSessions();
        setSavedSessionsList(sessions || {});
      } catch (err) {
        console.error('Error loading sessions from IndexedDB:', err);
      }
    }
    loadSessions();
  }, []);

  // Help guide modal state
  const [showHelp, setShowHelp] = useState(false);

  // Right-click context menu state for selections
  const [contextMenu, setContextMenu] = useState(null); // { x, y, selection }

  // Global toast feedback notifications
  const [toast, setToast] = useState(null); // { message, type, id }

  const handleSelectionContextMenu = (e, selection) => {
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      selection
    });
  };

  const handleCloseContextMenu = () => {
    setContextMenu(null);
  };

  const showToast = (message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
  };

  const handleCopySelectionImage = async (selection) => {
    try {
      let source = selection.imageBlob || selection.imageDataUrl;

      // If missing, crop directly from the PDF page on demand
      if (!source && pdfDoc && selection.rect && selection.page) {
        const page = await pdfDoc.getPage(selection.page);
        const crop = await cropCanvasRegion(page, selection.rect);
        source = crop?.dataUrl;
        try {
          page.cleanup();
        } catch {
          // ignore
        }
      }

      if (!source) {
        throw new Error('Selection image is not available.');
      }

      await copyImageToClipboard(source);
      showToast(`Copied #${selection.number} ${selection.label} as image!`, 'success');
    } catch (err) {
      console.error('Failed to copy selection image:', err);
      showToast(err.message || 'Could not copy image to clipboard', 'error');
      throw err;
    }
  };

  const handleCopySelectionText = async (selection) => {
    try {
      if (!selection.text || !selection.text.trim()) {
        showToast('No text layer found for this selection', 'error');
        return;
      }
      await copyTextToClipboard(selection.text);
      showToast(`Copied text for #${selection.number} ${selection.label}!`, 'success');
    } catch (err) {
      console.error('Failed to copy selection text:', err);
      showToast(err.message || 'Could not copy text', 'error');
    }
  };

  const MAX_HISTORY_STEPS = 20;

  const updateSelectionsWithHistory = (newSelections) => {
    setSelections(newSelections);
    const newHistory = history.slice(0, historyPointer + 1);
    if (newHistory.length >= MAX_HISTORY_STEPS) {
      newHistory.shift();
    }
    setHistory([...newHistory, newSelections]);
    setHistoryPointer(newHistory.length);
  };

  const initHistory = (initialSelections) => {
    setHistory([initialSelections]);
    setHistoryPointer(0);
  };

  const handleUndo = useCallback(() => {
    if (historyPointer > 0) {
      const prevPointer = historyPointer - 1;
      setHistoryPointer(prevPointer);
      setSelections(history[prevPointer]);
    }
  }, [historyPointer, history]);

  const handleRedo = useCallback(() => {
    if (historyPointer < history.length - 1) {
      const nextPointer = historyPointer + 1;
      setHistoryPointer(nextPointer);
      setSelections(history[nextPointer]);
    }
  }, [historyPointer, history]);

  const refreshSavedSessions = useCallback(async () => {
    try {
      const sessions = await getAllSessions();
      setSavedSessionsList(sessions || {});
    } catch (err) {
      console.error('Error refreshing sessions:', err);
    }
  }, []);

  // Auto-save file metadata to IndexedDB when currentNumber or labelOptions changes
  useEffect(() => {
    if (!fileName) return;

    async function doSaveMetadata() {
      try {
        await saveSessionMetadata(fileName, {
          currentNumber,
          labelOptions,
          lastModified: new Date().toISOString()
        });
      } catch (err) {
        console.error('Error saving metadata to IndexedDB:', err);
      }
    }

    doSaveMetadata();
  }, [fileName, currentNumber, labelOptions]);

  // Global keyboard listeners for Arrows and Undo/Redo
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (!isCropper) return;

      const activeEl = document.activeElement;
      const isEditable = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT' ||
        activeEl.isContentEditable
      );
      if (isEditable) return;

      // Left and Right Arrows for page navigation
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setCurrentPage(prev => Math.max(1, prev - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setCurrentPage(prev => pageCount > 0 ? Math.min(pageCount, prev + 1) : prev);
      }

      // Shift + ArrowUp / ArrowDown for changing folder group number
      if (e.key === 'ArrowUp' && e.shiftKey) {
        e.preventDefault();
        setCurrentNumber(prev => prev + 1);
      } else if (e.key === 'ArrowDown' && e.shiftKey) {
        e.preventDefault();
        setCurrentNumber(prev => Math.max(0, prev - 1));
      }
      // Regular ArrowUp / ArrowDown for label selection
      else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (labelOptions.length > 0) {
          const currentIndex = labelOptions.indexOf(currentLabel);
          const nextIndex = currentIndex === -1 
            ? labelOptions.length - 1 
            : (currentIndex - 1 + labelOptions.length) % labelOptions.length;
          setCurrentLabel(labelOptions[nextIndex]);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (labelOptions.length > 0) {
          const currentIndex = labelOptions.indexOf(currentLabel);
          const nextIndex = currentIndex === -1 
            ? 0 
            : (currentIndex + 1) % labelOptions.length;
          setCurrentLabel(labelOptions[nextIndex]);
        }
      }

      // Toggle help modal on '?' key
      if (e.key === '?') {
        e.preventDefault();
        setShowHelp(prev => !prev);
      }

      // Increment folder number to next tens digit on 't' or 'T' key (e.g. 1021 -> 1030, 1020 -> 1030)
      if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setCurrentNumber(prev => (Math.floor((Number(prev) || 0) / 10) + 1) * 10);
      }

      // Toggle edit mode on 'e' or 'E' key
      if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setIsEditMode(prev => !prev);
      }

      // Undo & Redo shortcuts
      const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
      const cmdOrCtrl = isMac ? e.metaKey : e.ctrlKey;
      
      if (cmdOrCtrl && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (cmdOrCtrl && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [pageCount, currentLabel, labelOptions, historyPointer, history, handleUndo, handleRedo, setCurrentNumber, isCropper]);


  // File loading handler
  const handleFileSelect = async (file) => {
    try {
      setIsProcessing(true);
      if (pdfDoc) {
        try {
          pdfDoc.destroy();
        } catch (e) {
          console.error('Error destroying previous PDF document:', e);
        }
      }
      const doc = await loadPDF(file);
      
      // Load session if exists
      let savedSession = null;
      try {
        savedSession = await getSession(file.name);
      } catch (e) {
        console.error('Error loading session from IndexedDB:', e);
      }

      setPdfDoc(doc);
      setFileName(file.name);
      setPageCount(doc.numPages);
      setCurrentPage(1);

      if (savedSession) {
        const loadedSelections = savedSession.selections || [];
        setSelections(loadedSelections);
        setCurrentNumber(savedSession.currentNumber ?? 1);
        
        const searchParams = new URLSearchParams(window.location.search);
        const hasUrlParams = searchParams.has('labels') || searchParams.has('params');
        if (hasUrlParams) {
          const urlLabels = getInitialLabelOptions();
          setLabelOptions(urlLabels);
          if (urlLabels.length > 0 && !urlLabels.includes(currentLabel)) {
            setCurrentLabel(urlLabels[0]);
          }
        } else if (savedSession.labelOptions) {
          setLabelOptions(savedSession.labelOptions);
        }
        initHistory(loadedSelections);
      } else {
        setSelections([]);
        setCurrentNumber(1);
        
        const searchParams = new URLSearchParams(window.location.search);
        const hasUrlParams = searchParams.has('labels') || searchParams.has('params');
        if (hasUrlParams) {
          const urlLabels = getInitialLabelOptions();
          setLabelOptions(urlLabels);
          if (urlLabels.length > 0) {
            setCurrentLabel(urlLabels[0]);
          }
        }
        initHistory([]);
      }
      setIsProcessing(false);
    } catch (err) {
      console.error('Error loading PDF file:', err);
      alert('Error loading PDF file. Please ensure it is a valid PDF document.');
      setIsProcessing(false);
    }
  };

  // Add a newly defined custom label to the options list
  const handleAddLabel = (newLabel) => {
    if (newLabel && !labelOptions.includes(newLabel)) {
      setLabelOptions((prev) => [...prev, newLabel]);
    }
    setCurrentLabel(newLabel);
  };

  // Handle a click-to-select rectangle completion
  const handleSelectionComplete = async (rect, pageObj, viewport) => {
    try {
      // 1. Crop image from PDF page directly at high-res
      const crop = await cropCanvasRegion(pageObj, rect);
      
      // 2. Extract overlapping text & font style properties
      const textData = await extractTextInRegion(pageObj, rect, viewport);

      // Generate a unique selection ID
      const selectionId = window.crypto?.randomUUID
        ? window.crypto.randomUUID()
        : `sel_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      const newSelection = {
        id: selectionId,
        page: currentPage,
        number: currentNumber,
        label: currentLabel,
        rect: rect,
        text: textData.text,
        fontFamily: textData.fontFamily,
        fontSize: textData.fontSize,
        imageDataUrl: crop ? crop.dataUrl : null
      };

      const updatedSelections = [...selections, newSelection];
      updateSelectionsWithHistory(updatedSelections);

      // Save new selection record to IndexedDB
      await addOrUpdateSelectionInDB(fileName, newSelection);

      // Cycle to the next label option
      if (labelOptions.length > 0) {
        const currentIndex = labelOptions.indexOf(currentLabel);
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % labelOptions.length;
        setCurrentLabel(labelOptions[nextIndex]);
      }
    } catch (err) {
      console.error('Error processing selection crop:', err);
    }
  };

  const handleDeleteSelection = async (id) => {
    const updated = selections.filter((s) => s.id !== id);
    updateSelectionsWithHistory(updated);
    try {
      await deleteSelectionFromDB(id);
    } catch (e) {
      console.error('Error deleting selection:', e);
    }
  };

  const handleClearAll = async () => {
    if (window.confirm('Are you sure you want to clear all selections?')) {
      updateSelectionsWithHistory([]);
      try {
        for (const sel of selections) {
          await deleteSelectionFromDB(sel.id);
        }
      } catch (e) {
        console.error('Error clearing selections:', e);
      }
    }
  };

  // Edit selection properties
  const handleUpdateSelection = async (id, updatedFields) => {
    const updated = selections.map((s) => (s.id === id ? { ...s, ...updatedFields } : s));
    updateSelectionsWithHistory(updated);
    const updatedSel = updated.find((s) => s.id === id);
    if (updatedSel) {
      try {
        await addOrUpdateSelectionInDB(fileName, updatedSel);
      } catch (e) {
        console.error('Error updating selection:', e);
      }
    }
  };

  // Re-crop and run OCR when coordinate rect changes
  const handleSelectionUpdateRect = async (id, rect, pageObj, viewport) => {
    try {
      // 1. Crop image from PDF page directly at high-res
      const crop = await cropCanvasRegion(pageObj, rect);
      
      // 2. Extract overlapping text & font style properties
      const textData = await extractTextInRegion(pageObj, rect, viewport);

      const updatedFields = {
        rect: rect,
        text: textData.text,
        fontFamily: textData.fontFamily,
        fontSize: textData.fontSize,
        imageDataUrl: crop ? crop.dataUrl : null
      };

      const updated = selections.map((s) => (s.id === id ? { ...s, ...updatedFields } : s));
      updateSelectionsWithHistory(updated);

      const updatedSel = updated.find((s) => s.id === id);
      if (updatedSel) {
        await addOrUpdateSelectionInDB(fileName, updatedSel);
      }
    } catch (err) {
      console.error('Error updating selection crop:', err);
    }
  };

  // Load a saved project session
  const handleLoadSession = (sessionFileName, sessionData) => {
    const loadedSelections = sessionData.selections || [];
    
    setFileName(sessionFileName);
    setSelections(loadedSelections);
    setCurrentNumber(sessionData.currentNumber ?? 1);
    
    const searchParams = new URLSearchParams(window.location.search);
    const hasUrlParams = searchParams.has('labels') || searchParams.has('params');
    if (hasUrlParams) {
      const urlLabels = getInitialLabelOptions();
      setLabelOptions(urlLabels);
      if (urlLabels.length > 0 && !urlLabels.includes(currentLabel)) {
        setCurrentLabel(urlLabels[0]);
      }
    } else if (sessionData.labelOptions) {
      setLabelOptions(sessionData.labelOptions);
    }
    
    initHistory(loadedSelections);

    if (pdfDoc && fileName !== sessionFileName) {
      try {
        pdfDoc.destroy();
      } catch (e) {
        // ignore
      }
      setPdfDoc(null);
      setPageCount(0);
      setCurrentPage(1);
    }
  };

  // Delete a saved session
  const handleDeleteSession = async (nameToDelete) => {
    if (window.confirm(`Are you sure you want to delete the saved session for "${nameToDelete}"?`)) {
      try {
        await deleteSession(nameToDelete);
        await refreshSavedSessions();

        if (nameToDelete === fileName) {
          setSelections([]);
          initHistory([]);
        }
      } catch (e) {
        console.error('Error deleting session from IndexedDB:', e);
      }
    }
  };

  const handleClearAllSessions = async () => {
    if (window.confirm('Are you sure you want to delete all saved sessions? This cannot be undone.')) {
      try {
        await clearAllSessions();
        setSavedSessionsList({});
        setSelections([]);
        initHistory([]);
      } catch (e) {
        console.error('Error clearing sessions from IndexedDB:', e);
      }
    }
  };

  const handleExportSessionsJSON = async () => {
    try {
      const sessions = await getAllSessions();
      if (!sessions || Object.keys(sessions).length === 0) {
        alert('No saved sessions to export.');
        return;
      }
      const raw = JSON.stringify(sessions);
      const blob = new Blob([raw], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cropper_sessions_backup_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('Error exporting sessions from IndexedDB:', e);
      alert('Error exporting sessions.');
    }
  };

  const handleImportSessionsJSON = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const imported = JSON.parse(event.target.result);
        if (typeof imported !== 'object' || imported === null) {
          throw new Error('Invalid format');
        }

        for (const key of Object.keys(imported)) {
          if (imported[key] && !Array.isArray(imported[key].selections)) {
            throw new Error(`Session "${key}" is missing a valid selections array.`);
          }
        }

        const currentSessions = await getAllSessions();
        const merged = { ...currentSessions, ...imported };
        
        await importAllSessions(merged);
        setSavedSessionsList(merged);

        if (fileName && merged[fileName]) {
          const loadedSelections = merged[fileName].selections || [];
          setSelections(loadedSelections);
          setCurrentNumber(merged[fileName].currentNumber ?? 1);
          
          const searchParams = new URLSearchParams(window.location.search);
          const hasUrlParams = searchParams.has('labels') || searchParams.has('params');
          if (hasUrlParams) {
            const urlLabels = getInitialLabelOptions();
            setLabelOptions(urlLabels);
            if (urlLabels.length > 0 && !urlLabels.includes(currentLabel)) {
              setCurrentLabel(urlLabels[0]);
            }
          } else if (merged[fileName].labelOptions) {
            setLabelOptions(merged[fileName].labelOptions);
          }
          
          initHistory(loadedSelections);
        }

        alert('Backup imported successfully!');
      } catch (err) {
        console.error(err);
        alert('Failed to import backup. Details: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExportZip = async () => {
    try {
      setIsProcessing(true);
      await exportZip(selections, fileName);
      setIsProcessing(false);
    } catch (err) {
      console.error('Error during ZIP creation:', err);
      alert('Failed to generate ZIP archive: ' + err.message);
      setIsProcessing(false);
    }
  };

  const handleExportDocx = async () => {
    try {
      setIsProcessing(true);
      await exportSelectionsDOCX(selections, fileName || 'selections');
      setIsProcessing(false);
    } catch (err) {
      console.error('Error during DOCX creation:', err);
      alert('Failed to generate Word document: ' + err.message);
      setIsProcessing(false);
    }
  };

  const handleJumpToPage = (pageNum) => {
    if (pageNum >= 1 && pageNum <= pageCount) {
      setCurrentPage(pageNum);
    }
  };

  return (
    <div className="app-container">
      {isProcessing && (
        <div className="processing-overlay">
          <div className="processing-dialog">
            <div className="spinner"></div>
            <span>Processing...</span>
          </div>
        </div>
      )}

      {/* App Header */}
      <header className="app-header">
        <div className="logo-container">
          <div className="app-logo">
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/><line x1="9" y1="19" x2="15" y2="19"/><line x1="9" y1="11" x2="10" y2="11"/></svg>
          </div>
          <h1>Cropper Studio</h1>
          <span className="app-tag">PDF Area Extractor</span>
        </div>
        <nav className="header-nav">
          <Link to="/" className={`nav-link ${isCropper ? 'active' : ''}`}>
            Cropper
          </Link>
          <Link to="/assembler" className={`nav-link ${isAssembler ? 'active' : ''}`}>
            Assembler
          </Link>
          <Link to="/combiner" className={`nav-link ${isCombiner ? 'active' : ''}`}>
            Combiner
          </Link>
        </nav>
      </header>

      {/* Routes configuration */}
      <Routes>
        <Route path="/" element={
          <div className="app-workspace">
            <div className="workspace-main">
              <Toolbar
                onFileSelect={handleFileSelect}
                fileName={fileName}
                pageCount={pageCount}
                currentPage={currentPage}
                onPageChange={setCurrentPage}
                currentNumber={currentNumber}
                onNumberChange={setCurrentNumber}
                currentLabel={currentLabel}
                onLabelChange={setCurrentLabel}
                labelOptions={labelOptions}
                onAddLabel={handleAddLabel}
                onExportZip={handleExportZip}
                onExportDocx={handleExportDocx}
                hasSelections={selections.length}
                
                // Edit Mode props
                isEditMode={isEditMode}
                onToggleEditMode={() => setIsEditMode(prev => !prev)}

                // Undo/Redo props
                canUndo={historyPointer > 0}
                canRedo={historyPointer < history.length - 1}
                onUndo={handleUndo}
                onRedo={handleRedo}

                // Help guide prop
                onToggleHelp={() => setShowHelp(prev => !prev)}
              />

              <div className="pdf-viewer-outer">
                <PDFViewer
                  pdfDoc={pdfDoc}
                  currentPage={currentPage}
                  selections={selections}
                  onSelectionComplete={handleSelectionComplete}
                  onDeleteSelection={handleDeleteSelection}
                  onSelectionUpdateRect={handleSelectionUpdateRect}
                  onUpdateSelection={handleUpdateSelection}
                  onPageChange={setCurrentPage}
                  labelOptions={labelOptions}
                  isEditMode={isEditMode}
                  onToggleEditMode={() => setIsEditMode(prev => !prev)}
                  onSelectionContextMenu={handleSelectionContextMenu}
                />
              </div>
            </div>

            {/* Sidebar Selections Manager */}
            <SelectionsList
              selections={selections}
              onDeleteSelection={handleDeleteSelection}
              onJumpToPage={handleJumpToPage}
              onClearAll={handleClearAll}
              onUpdateSelection={handleUpdateSelection}
              labelOptions={labelOptions}
              
              // Sessions List props
              activeFileName={fileName}
              savedSessionsList={savedSessionsList}
              onRefreshSessions={refreshSavedSessions}
              onLoadSession={handleLoadSession}
              onDeleteSession={handleDeleteSession}
              onClearAllSessions={handleClearAllSessions}
              onExportSessionsJSON={handleExportSessionsJSON}
              onImportSessionsJSON={handleImportSessionsJSON}
              onSelectionContextMenu={handleSelectionContextMenu}
              onCopySelectionImage={handleCopySelectionImage}
            />
          </div>
        } />
        
        <Route path="/assembler" element={
          <Assembler />
        } />

        <Route path="/combiner" element={
          <Combiner onSessionsUpdated={refreshSavedSessions} />
        } />
      </Routes>

      {/* Help Modal Guide */}
      <HelpModal isOpen={showHelp} onClose={() => setShowHelp(false)} />

      {/* Selection Right-Click Context Menu */}
      <SelectionContextMenu
        isOpen={Boolean(contextMenu)}
        position={contextMenu ? { x: contextMenu.x, y: contextMenu.y } : null}
        selection={contextMenu?.selection}
        onClose={handleCloseContextMenu}
        onCopyImage={handleCopySelectionImage}
        onCopyText={handleCopySelectionText}
        onDelete={(sel) => handleDeleteSelection(sel.id)}
      />

      {/* Global Toast Feedback */}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
