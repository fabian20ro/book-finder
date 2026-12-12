import './style.css';
import { CameraManager } from './camera';
import { TextRecognizer } from './ocr';
import { BookSearcher } from './books';
import { exportToCsv, shareBooks } from './export';
import { getState, update, addBook, addCandidates, removeCandidateById, clearCandidates, clearBooks, removeBook, on, toast, type Book } from './state';
import { startScanning, stopScanning, scanOnce, resumeAutoScan, pauseAutoScan, searchTextBlocks } from './scanner';
import { initUI, getVideoElement, getCanvasElement, showError, hideError, getAllLanguages } from './ui';

// Core components
const bookSearcher = new BookSearcher(toast);
let cameraManager: CameraManager | null = null;
let textRecognizer: TextRecognizer;

// localStorage persistence
const STORAGE_KEY = 'ftb-books';
const AUTOSCAN_KEY = 'ftb-autoscan';
const LANG_KEY = 'ftb-language';
const LANG_USAGE_KEY = 'ftb-lang-usage';
const SUPPORTED_LANGUAGE_CODES = new Set(getAllLanguages().map((language) => language.code));

function saveBooks(): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(getState().books));
    } catch (err) {
        console.error('Failed to save books to localStorage:', err);
        toast('Could not save books. Storage may be full.');
    }
}

function normalizeStoredBook(value: unknown): Book | null {
    if (!value || typeof value !== 'object') return null;

    const c = value as Partial<Book>;
    if (typeof c.id !== 'string' || typeof c.title !== 'string') return null;

    const id = c.id.trim();
    const title = c.title.trim();
    if (id === '' || title === '') return null;

    const getTrimmedString = (val: unknown) => {
        if (typeof val !== 'string') return null;
        const trimmed = val.trim();
        return trimmed ? trimmed : null;
    };
    const getPositiveInt = (val: unknown) => typeof val === 'number' && Number.isInteger(val) && val > 0 ? val : null;
    const getStoredConfidence = (val: unknown) => {
        if (typeof val !== 'number' || !Number.isFinite(val)) return null;
        return Math.min(100, Math.max(0, Math.round(val)));
    };

    return {
        id,
        title,
        authors: Array.isArray(c.authors)
            ? c.authors
                .filter((a): a is string => typeof a === 'string')
                .map((author) => author.trim())
                .filter((author) => author.length > 0)
            : [],
        publisher: getTrimmedString(c.publisher),
        publishedDate: getTrimmedString(c.publishedDate),
        description: getTrimmedString(c.description),
        isbn: getTrimmedString(c.isbn),
        pageCount: getPositiveInt(c.pageCount),
        thumbnailUrl: getTrimmedString(c.thumbnailUrl),
        infoLink: getTrimmedString(c.infoLink),
        confidence: getStoredConfidence(c.confidence) ?? 0,
    };
}

export function parseStoredBooks(serialized: string | null): Book[] {
    if (!serialized) return [];

    try {
        const parsed: unknown = JSON.parse(serialized);
        if (!Array.isArray(parsed)) return [];

        return parsed.flatMap((item) => {
            const book = normalizeStoredBook(item);
            return book ? [book] : [];
        });
    } catch {
        return [];
    }
}

function loadBooks(): void {
    try {
        const books = parseStoredBooks(localStorage.getItem(STORAGE_KEY));
        if (books.length > 0) {
            update({ books });
            for (const book of books) {
                bookSearcher.preloadBookId(book.id);
            }
        }
    } catch {
        toast('Could not restore previously saved books.');
    }
}

function loadAutoScanPref(): void {
    try {
        const stored = localStorage.getItem(AUTOSCAN_KEY);
        if (stored !== null) {
            update({ autoScan: stored === 'true' });
        }
    } catch {
        // Ignore — default is false
    }
}

function saveAutoScanPref(): void {
    try {
        localStorage.setItem(AUTOSCAN_KEY, String(getState().autoScan));
    } catch {
        // Ignore
    }
}

function loadLanguagePref(): void {
    try {
        const stored = localStorage.getItem(LANG_KEY);
        if (stored && SUPPORTED_LANGUAGE_CODES.has(stored)) {
            update({ ocrLanguage: stored });
        }
    } catch {
        // Ignore — default is 'ron'
    }
}

function saveLanguagePref(): void {
    try {
        localStorage.setItem(LANG_KEY, getState().ocrLanguage);
    } catch {
        // Ignore
    }
}

function incrementLanguageUsage(code: string): void {
    try {
        const usage = getLanguageUsage();
        usage[code] = (usage[code] || 0) + 1;
        localStorage.setItem(LANG_USAGE_KEY, JSON.stringify(usage));
    } catch {
        // Ignore
    }
}

function normalizeLanguageUsage(value: unknown): Record<string, number> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};

    const normalized: Record<string, number> = {};
    for (const [code, count] of Object.entries(value as Record<string, unknown>)) {
        if (!SUPPORTED_LANGUAGE_CODES.has(code)) continue;
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
            normalized[code] = count;
        }
    }
    return normalized;
}

export function getLanguageUsage(): Record<string, number> {
    try {
        const stored = localStorage.getItem(LANG_USAGE_KEY);
        if (!stored) return {};
        const parsed: unknown = JSON.parse(stored);
        return normalizeLanguageUsage(parsed);
    } catch {
        return {};
    }
}

async function init(): Promise<void> {
    // Restore saved data
    loadBooks();
    loadAutoScanPref();
    loadLanguagePref();

    // Show home view immediately
    update({ view: 'home' });

    // Preload OCR engine in background with selected language
    const lang = getState().ocrLanguage;
    textRecognizer = new TextRecognizer();
    textRecognizer.init(lang).then(() => {
        update({ ocrReady: true });
    }).catch((err) => {
        console.error('OCR preload failed:', err);
        toast('Scanner engine failed to load. Scanning may not work.');
    });
}

function waitForOcrReady(): Promise<void> {
    if (getState().ocrReady) return Promise.resolve();
    return new Promise<void>((resolve) => {
        const unsub = on('change', () => {
            if (getState().ocrReady) { unsub(); resolve(); }
        });
        // Re-check after subscribing to close the race window
        if (getState().ocrReady) { unsub(); resolve(); }
    });
}

const WAIT_FOR_OCR_TIMEOUT_MS = 15000;

async function startCameraView(): Promise<void> {
    try {
        hideError();

        if (!getState().ocrReady) {
            toast('Preparing scanner, please wait...');
            await Promise.race([
                waitForOcrReady(),
                new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('OCR initialization timed out')), WAIT_FOR_OCR_TIMEOUT_MS)),
            ]);
        }

        const videoEl = getVideoElement();
        const canvasEl = getCanvasElement();
        cameraManager = new CameraManager(videoEl, canvasEl);

        await cameraManager.start(() => {
            toast('Camera disconnected');
            stopScanning();
        });

        update({ view: 'scan' });

        startScanning(cameraManager, textRecognizer, bookSearcher);
    } catch (err) {
        showError(err instanceof Error ? err.message : 'Failed to start camera. Please ensure camera access is allowed.');
    }
}

function stopCameraView(): void {
    stopScanning();
    if (cameraManager) {
        cameraManager.stop();
        cameraManager = null;
    }
    update({ view: 'home' });
}

function handleAutoScanToggle(): void {
    const newVal = !getState().autoScan;
    update({ autoScan: newVal });
    saveAutoScanPref();

    if (!cameraManager) {
        if (newVal) {
            toast('Start the camera first to use auto-scan');
        }
        return;
    }

    if (newVal) {
        // Turning auto-scan ON — resume the loop
        resumeAutoScan(cameraManager, textRecognizer, bookSearcher);
        toast('Auto-scan enabled');
        navigator.vibrate?.(40);
    } else {
        // Turning auto-scan OFF — stop the loop but keep camera active
        pauseAutoScan();
        toast('Auto-scan paused');
        navigator.vibrate?.(20);
    }
}

async function handleManualScan(): Promise<void> {
    if (!cameraManager) {
        toast('Start the camera first to scan');
        return;
    }
    await scanOnce(cameraManager, textRecognizer, bookSearcher);
}

async function handleLanguageChange(langCode: string): Promise<void> {
    if (langCode === getState().ocrLanguage) return;

    update({ isChangingLanguage: true });

    try {
        await textRecognizer.setLanguage(langCode);
        update({ ocrLanguage: langCode });
        saveLanguagePref();
        incrementLanguageUsage(langCode);
    } catch (err) {
        console.error('Language change failed:', err);
        toast('Failed to load language data. Check your connection.');
    } finally {
        update({ isChangingLanguage: false });
    }
}

const MAX_IMAGE_DIM = 1920;
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

async function handleImageUpload(file: File): Promise<void> {
    update({ isProcessingImage: true });

    try {
        if (file.size > MAX_FILE_SIZE_BYTES) {
            toast(`File too large. Max size is ${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB.`);
            return;
        }

        if (!file.type.startsWith('image/')) {
            toast('Only image files are supported.');
            return;
        }

        if (!getState().ocrReady) {
            toast('Scanner is still loading, please wait...');
            await waitForOcrReady();
        }

        const img = new Image();
        const url = URL.createObjectURL(file);
        let canvas: HTMLCanvasElement;
        try {
            img.src = url;

            await new Promise<void>((resolve, reject) => {
                img.onload = () => resolve();
                img.onerror = () => reject(new Error('Failed to load image'));
            });

            // Cap dimensions for performance
            let w = img.naturalWidth;
            let h = img.naturalHeight;
            if (w > MAX_IMAGE_DIM || h > MAX_IMAGE_DIM) {
                const scale = MAX_IMAGE_DIM / Math.max(w, h);
                w = Math.round(w * scale);
                h = Math.round(h * scale);
            }

            canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('Could not create canvas context');
            ctx.drawImage(img, 0, 0, w, h);
        } finally {
            URL.revokeObjectURL(url);
        }

        const ocrLines = await textRecognizer.recognize(canvas);
        const allNewBooks = await searchTextBlocks(ocrLines, bookSearcher);

        if (ocrLines.length === 0) {
            toast('No text detected in this image');
        } else if (allNewBooks.length === 0) {
            toast('No new books found in this image');
        } else {
            addCandidates(allNewBooks);
        }
    } catch (err) {
        console.error('Image upload error:', err);
        toast('Failed to process image');
    } finally {
        update({ isProcessingImage: false });
    }
}

function addBookAndSave(book: Book): boolean {
    const added = addBook(book);
    if (added) {
        toast(`Found: ${book.title}`);
        navigator.vibrate?.(50);
    } else {
        toast(`${book.title} is already a duplicate — skipped`);
        navigator.vibrate?.(20);
    }
    return added;
}

// Initialize UI with event handlers
initUI({
    onStartCamera: () => startCameraView(),
    onStopCamera: () => stopCameraView(),
    onAutoScanToggle: () => handleAutoScanToggle(),
    onManualScan: () => handleManualScan(),
    onImageUpload: (file: File) => handleImageUpload(file),
    onShare: () => {
        if (getState().books.length === 0) {
            toast('No books to share');
            return;
        }
        shareBooks(getState().books, toast);
    },
    onExport: () => {
        if (getState().books.length === 0) {
            toast('No books to export');
            return;
        }
        try {
            exportToCsv(getState().books, toast);
        } catch {
            toast('Could not export books');
        }
    },
    onClear: () => {
        const count = getState().books.length;
        if (count === 0) return;
        if (!confirm(`Remove all ${count} books?`)) return;
        clearBooks();
        bookSearcher.clear();
        saveBooks();
    },
    onRetry: () => {
        startCameraView();
    },
    onRemoveBook: (index: number) => {
        const removed = removeBook(index);
        if (removed) {
            bookSearcher.removeBookId(removed.id);
            saveBooks();
        }
    },
    onAddCandidate: (bookId: string) => {
        const candidates = getState().candidateBooks;
        const book = candidates.find((b) => b.id === bookId);
        if (book) {
            addBookAndSave(book);
            navigator.vibrate?.(50);
            removeCandidateById(bookId);
        }
    },
    onDismissCandidates: () => {
        clearCandidates();
    },
    onLanguageChange: (langCode: string) => handleLanguageChange(langCode),
    getLanguageUsage,
});

// Persist books on every state change
on('change', saveBooks);

// Register service worker
if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', {
        updateViaCache: 'none',
    }).catch((err) => {
        console.warn('Service worker registration failed:', err);
    });
}

// Start the app
init();
