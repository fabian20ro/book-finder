import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getState, addCandidates, update } from './state';
import { resumeAutoScan, pauseAutoScan } from './scanner';

// Mock style import
vi.mock('./style.css', () => ({}));

// Mock all heavy dependencies before importing app
vi.mock('./camera', () => ({
    CameraManager: class {
        start = vi.fn().mockResolvedValue(undefined);
        stop = vi.fn();
        captureFrame = vi.fn().mockReturnValue(document.createElement('canvas'));
    },
}));

const { mockOcrInit, mockSetLanguage, mockRecognize } = vi.hoisted(() => ({
    mockOcrInit: vi.fn().mockResolvedValue(undefined),
    mockSetLanguage: vi.fn().mockResolvedValue(undefined),
    mockRecognize: vi.fn().mockResolvedValue(['Test text']),
}));

const { mockPreloadBookId, mockRemoveBookId } = vi.hoisted(() => ({
    mockPreloadBookId: vi.fn(),
    mockRemoveBookId: vi.fn(),
}));

vi.mock('./ocr', () => ({
    TextRecognizer: class {
        init = mockOcrInit;
        setLanguage = mockSetLanguage;
        recognize = mockRecognize;
        resetProcessing = vi.fn();
        destroy = vi.fn();
    },
}));

vi.mock('./books', () => ({
    BookSearcher: class {
        search = vi.fn().mockResolvedValue([]);
        preloadBookId = mockPreloadBookId;
        removeBookId = mockRemoveBookId;
        clear = vi.fn();
    },
}));

vi.mock('./scanner', () => ({
    startScanning: vi.fn(),
    stopScanning: vi.fn(),
    scanOnce: vi.fn().mockResolvedValue(undefined),
    resumeAutoScan: vi.fn(),
    pauseAutoScan: vi.fn(),
    searchTextBlocks: vi.fn().mockResolvedValue([]),
}));

vi.mock('./export', () => ({
    exportToCsv: vi.fn(),
    shareBooks: vi.fn().mockResolvedValue(undefined),
}));

let capturedHandlers: any = null;
let appModule: typeof import('./app');

vi.mock('./ui', () => ({
    initUI: vi.fn((handlers: any) => { capturedHandlers = handlers; }),
    getVideoElement: vi.fn().mockReturnValue(document.createElement('video')),
    getCanvasElement: vi.fn().mockReturnValue(document.createElement('canvas')),
    showError: vi.fn(),
    hideError: vi.fn(),
    getAllLanguages: vi.fn().mockReturnValue([
        { code: 'ron', name: 'Romanian', flag: 'RO' },
        { code: 'eng', name: 'English', flag: 'EN' },
        { code: 'fra', name: 'French', flag: 'FR' },
        { code: 'deu', name: 'German', flag: 'DE' },
        { code: 'ita', name: 'Italian', flag: 'IT' },
        { code: 'spa', name: 'Spanish', flag: 'ES' },
        { code: 'por', name: 'Portuguese', flag: 'PT' },
        { code: 'nld', name: 'Dutch', flag: 'NL' },
        { code: 'pol', name: 'Polish', flag: 'PL' },
        { code: 'hun', name: 'Hungarian', flag: 'HU' },
        { code: 'ces', name: 'Czech', flag: 'CS' },
        { code: 'tur', name: 'Turkish', flag: 'TR' },
        { code: 'swe', name: 'Swedish', flag: 'SV' },
        { code: 'rus', name: 'Russian', flag: 'RU' },
        { code: 'jpn', name: 'Japanese', flag: 'JP' },
        { code: 'zho', name: 'Chinese', flag: 'ZH' },
    ]),
}));

describe('app', () => {
    beforeEach(async () => {
        localStorage.clear();
        capturedHandlers = null;
        mockOcrInit.mockClear();
        mockSetLanguage.mockClear();
        mockPreloadBookId.mockClear();
        mockRemoveBookId.mockClear();

        // Stub service worker
        Object.defineProperty(navigator, 'serviceWorker', {
            value: { register: vi.fn().mockResolvedValue(undefined) },
            configurable: true,
        });

        vi.resetModules();
        appModule = await import('./app');
        // Let microtasks (like OCR init promise) flush
        await new Promise((r) => setTimeout(r, 10));
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('calls initUI with all required handler keys', () => {
        expect(capturedHandlers).not.toBeNull();
        expect(capturedHandlers).toHaveProperty('onStartCamera');
        expect(capturedHandlers).toHaveProperty('onStopCamera');
        expect(capturedHandlers).toHaveProperty('onAutoScanToggle');
        expect(capturedHandlers).toHaveProperty('onManualScan');
        expect(capturedHandlers).toHaveProperty('onImageUpload');
        expect(capturedHandlers).toHaveProperty('onShare');
        expect(capturedHandlers).toHaveProperty('onExport');
        expect(capturedHandlers).toHaveProperty('onClear');
        expect(capturedHandlers).toHaveProperty('onRetry');
        expect(capturedHandlers).toHaveProperty('onRemoveBook');
    });

    it('initializes OCR engine on startup', () => {
        // init() runs once at module load (app.ts) and must preload the engine
        // with the state's active language — a double init or a wrong language
        // would be invisible to a bare toHaveBeenCalled().
        expect(mockOcrInit).toHaveBeenCalledTimes(1);
        expect(mockOcrInit).toHaveBeenCalledWith('ron');
    });

    it('all handlers are callable functions', () => {
        for (const key of ['onStartCamera', 'onStopCamera', 'onAutoScanToggle',
            'onManualScan', 'onImageUpload', 'onShare', 'onExport', 'onClear', 'onRetry', 'onRemoveBook']) {
            expect(typeof capturedHandlers[key]).toBe('function');
        }
    });

    it('calls scanOnce when onManualScan is triggered (if camera is active)', async () => {
        const { scanOnce, startScanning } = await import('./scanner');
        await capturedHandlers.onStartCamera();
        await capturedHandlers.onManualScan();
        expect(scanOnce).toHaveBeenCalledTimes(1);
        // A manual scan must run with the same live camera / OCR / book
        // dependencies the scanning loop received — a stale or null
        // dependency would still pass a bare toHaveBeenCalled().
        expect(scanOnce).toHaveBeenCalledWith(...vi.mocked(startScanning).mock.calls[0]);
    });

    it('calls stopScanning exactly once and returns the view to home when onStopCamera is triggered', async () => {
        const { stopScanning } = await import('./scanner');
        const { getState: freshGetState } = await import('./state');
        await capturedHandlers.onStartCamera();
        expect(freshGetState().view).toBe('scan');
        await capturedHandlers.onStopCamera();
        expect(stopScanning).toHaveBeenCalledTimes(1);
        // A bare toHaveBeenCalled() would still pass if the handler skipped
        // the view reset — the user would be stranded on the scan screen.
        expect(freshGetState().view).toBe('home');
    });

    it('transitions to the scan view and starts the scanning loop once the camera is active', async () => {
        const { startScanning } = await import('./scanner');
        // After resetModules the re-imported app uses a fresh state module;
        // read state from that same instance (the top-level getState is stale).
        const { getState: freshGetState } = await import('./state');
        vi.clearAllMocks();

        await capturedHandlers.onStartCamera();

        expect(startScanning).toHaveBeenCalledTimes(1);
        expect(freshGetState().view).toBe('scan');
    });

    it('restarts the scanning loop and returns to the scan view when onRetry is triggered', async () => {
        const { startScanning } = await import('./scanner');
        // After resetModules the re-imported app uses a fresh state module;
        // read state from that same instance (the top-level getState is stale).
        const { getState: freshGetState } = await import('./state');
        vi.clearAllMocks();

        await capturedHandlers.onStartCamera();
        expect(startScanning).toHaveBeenCalledTimes(1);

        // Retry is the only escape from the error overlay shown when camera
        // start fails; a no-op or mis-wired retry would never restart the loop.
        await capturedHandlers.onRetry();

        expect(startScanning).toHaveBeenCalledTimes(2);
        expect(freshGetState().view).toBe('scan');
    });

    it('loads saved autoScan preference from localStorage', async () => {
        localStorage.setItem('ftb-autoscan', 'true');

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        // After resetModules the re-imported app uses a fresh state module;
        // read state from that same instance (the top-level getState is stale).
        const { getState: freshGetState } = await import('./state');
        await new Promise((r) => setTimeout(r, 10));

        expect(capturedHandlers).not.toBeNull();
        expect(freshGetState().autoScan).toBe(true);
    });

    it('ignores unsupported saved OCR languages', async () => {
        localStorage.setItem('ftb-language', 'zzz');

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        // After resetModules the re-imported app uses a fresh state module;
        // read state from that same instance (the top-level getState is stale).
        const { getState: freshGetState } = await import('./state');
        await new Promise((r) => setTimeout(r, 10));

        expect(freshGetState().ocrLanguage).toBe('ron');
    });

    it('restores a supported saved OCR language on startup', async () => {
        localStorage.setItem('ftb-language', 'eng');

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        // After resetModules the re-imported app uses a fresh state module;
        // read state from that same instance (the top-level getState is stale).
        const { getState: freshGetState } = await import('./state');
        await new Promise((r) => setTimeout(r, 10));

        expect(freshGetState().ocrLanguage).toBe('eng');
    });

    it('preloads each restored book id into the BookSearcher cache', async () => {
        localStorage.setItem('ftb-books', JSON.stringify([
            { id: 'loaded-book-1', title: 'Loaded Book 1' },
            { id: 'loaded-book-2', title: 'Loaded Book 2' },
        ]));

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        await new Promise((r) => setTimeout(r, 10));

        expect(mockPreloadBookId).toHaveBeenCalledTimes(2);
        expect(mockPreloadBookId).toHaveBeenCalledWith('loaded-book-1');
        expect(mockPreloadBookId).toHaveBeenCalledWith('loaded-book-2');
    });

    it('keeps the previous OCR language when a switch fails', async () => {
        // Re-import state after beforeEach's resetModules: the top-level getState
        // is bound to the pre-reset instance and would read the untouched default
        // 'ron' regardless of what the fresh app's handler actually does.
        const { getState: freshGetState, on } = await import('./state');
        let emittedMessage = '';
        on('toast', (msg: string) => { emittedMessage = msg; });
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        mockSetLanguage.mockRejectedValueOnce(new Error('language download failed'));

        await capturedHandlers.onLanguageChange('eng');

        expect(freshGetState().ocrLanguage).toBe('ron');
        expect(freshGetState().isChangingLanguage).toBe(false);
        expect(emittedMessage).toBe('Failed to load language data. Check your connection.');
        expect(localStorage.getItem('ftb-language')).toBeNull();
        expect(mockSetLanguage).toHaveBeenCalledWith('eng');
        expect(consoleError).toHaveBeenCalledWith('Language change failed:', expect.any(Error));
    });

    it('is a no-op when switching to the already-active language', async () => {
        const { getState: freshGetState } = await import('./state');
        const active = freshGetState().ocrLanguage; // default is 'ron'

        await capturedHandlers.onLanguageChange(active);

        // Re-selecting the active language must be an early return: no OCR reload,
        // no redundant pref write, and no phantom usage increment to the picker ranking.
        expect(mockSetLanguage).not.toHaveBeenCalled();
        expect(freshGetState().ocrLanguage).toBe(active);
        expect(localStorage.getItem('ftb-language')).toBeNull();
        expect(localStorage.getItem('ftb-lang-usage')).toBeNull();
    });

    it('normalizes stored language usage before returning it', () => {
        localStorage.setItem('ftb-lang-usage', JSON.stringify({
            eng: 3,
            fra: 'nope',
            pol: 0,
            ces: 2,
            zzz: 99,
        }));

        expect(appModule.getLanguageUsage()).toEqual({
            eng: 3,
            ces: 2,
        });
    });

    it('returns an empty language usage map for malformed storage', () => {
        localStorage.setItem('ftb-lang-usage', '{not-json');

        expect(appModule.getLanguageUsage()).toEqual({});
    });

    it('restores only well-formed saved books from storage', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'good-book',
                title: 'Saved Book',
                authors: ['Author A'],
                publisher: 'Publisher',
                publishedDate: '2024',
                description: 'Stored book',
                isbn: '9780000000000',
                pageCount: 123,
                thumbnailUrl: 'https://example.com/thumb.jpg',
                infoLink: 'https://example.com/info',
                confidence: 84,
            },
            { id: 42, title: 'Broken entry' },
            null,
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            id: 'good-book',
            title: 'Saved Book',
            confidence: 84,
        });
    });

    it('drops books with blank required fields when restoring from storage', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            { id: '', title: 'Blank id' },
            { id: 'blank-title', title: '   ' },
            { id: 'good-book', title: 'Kept Book' },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            id: 'good-book',
            title: 'Kept Book',
        });
    });

    it('trims whitespace from restored required fields', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: '  spaced-id  ',
                title: '  Spaced Title  ',
            },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            id: 'spaced-id',
            title: 'Spaced Title',
        });
    });

    it('drops invalid stored numeric fields when restoring books', () => {
        const restored = appModule.parseStoredBooks('[{"id":"numeric-book","title":"Numeric Book","pageCount":-12,"confidence":123.8}]');

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            id: 'numeric-book',
            title: 'Numeric Book',
            pageCount: null,
            confidence: 100,
        });
    });

    it('treats pageCount of 0 as invalid/null', () => {
        const restored = appModule.parseStoredBooks('[{"id":"zero-book","title":"Zero Book","pageCount":0}]');

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            id: 'zero-book',
            title: 'Zero Book',
            pageCount: null,
        });
    });

    it('trims and drops blank author names when restoring books', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'author-book',
                title: 'Author Book',
                authors: ['  Alice  ', '', 'Bob', '   ', 42],
            },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0].authors).toEqual(['Alice', 'Bob']);
    });

    it('trims whitespace from restored ISBN values and drops blank ones', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'isbn-book',
                title: 'ISBN Book',
                isbn: ' 9781234567890 ',
            },
            {
                id: 'blank-isbn-book',
                title: 'Blank ISBN Book',
                isbn: '   ',
            },
        ]));

        expect(restored).toHaveLength(2);
        expect(restored[0].isbn).toBe('9781234567890');
        expect(restored[1].isbn).toBeNull();
    });

    it('trims and drops blank optional metadata fields when restoring books', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'meta-book',
                title: 'Metadata Book',
                publisher: '  Publisher  ',
                publishedDate: ' 2024 ',
                description: '  Description  ',
                thumbnailUrl: '  https://example.com/thumb.jpg  ',
                infoLink: '   ',
            },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0]).toMatchObject({
            publisher: 'Publisher',
            publishedDate: '2024',
            description: 'Description',
            thumbnailUrl: 'https://example.com/thumb.jpg',
            infoLink: null,
        });
    });

    it('returns an empty array when parseStoredBooks receives invalid JSON', () => {
        expect(appModule.parseStoredBooks('{not json}')).toEqual([]);
    });

    it('returns an empty array for non-array stored books payload', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify({ id: 'x', title: 'Y' }));
        expect(restored).toEqual([]);
    });

    it('drops entries with missing required fields (id or title absent)', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            { title: 'No ID Book' },
            { id: 'no-title-book' },
            { id: 'good', title: 'Kept Book' },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0].id).toBe('good');
    });

    it('ignores extra unknown fields without erroring', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'extra-fields-book',
                title: 'Extra Fields Book',
                _unknown_field: 42,
                another_extra: true,
            },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0].id).toBe('extra-fields-book');
    });

    it('handles undefined optional fields as null/empty', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            { id: 'partial-book', title: 'Partial Book' },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0].authors).toEqual([]);
        expect(restored[0].isbn).toBeNull();
        expect(restored[0].publisher).toBeNull();
    });

    it('coerces non-string optional metadata fields to null when restoring books', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            {
                id: 'nonstring-meta-book',
                title: 'Non-String Meta Book',
                publisher: 12345,
                publishedDate: true,
                description: null as any,
                thumbnailUrl: false as any,
                infoLink: 0 as any,
            },
        ]));

        expect(restored).toHaveLength(1);
        expect(restored[0].publisher).toBeNull();
        expect(restored[0].publishedDate).toBeNull();
        expect(restored[0].description).toBeNull();
        expect(restored[0].thumbnailUrl).toBeNull();
        expect(restored[0].infoLink).toBeNull();
    });

    it('rejects NaN and Infinity confidence values when restoring books', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            { id: 'nan-conf-book', title: 'NaN Book', confidence: NaN },
            { id: 'inf-conf-book', title: 'Inf Book', confidence: Infinity },
            { id: '-inf-conf-book', title: '-Inf Book', confidence: -Infinity },
        ]));

        expect(restored).toHaveLength(3);
        // Number.isFinite is false for NaN/±Infinity, so getStoredConfidence returns null → defaults to 0.
        expect(restored[0].confidence).toBe(0);
        expect(restored[1].confidence).toBe(0);
        expect(restored[2].confidence).toBe(0);
    });

    it('adds book from candidates when onAddCandidate is triggered', async () => {
        const { getState: getTestState, addCandidates } = await import('./state');
        const candidateBook = {
            id: 'candidate-1',
            title: 'Candidate Book',
            authors: ['Author'],
            confidence: 90,
        };
        addCandidates([candidateBook as any]);
        expect(getTestState().candidateBooks.length).toBe(1);

        capturedHandlers.onAddCandidate('candidate-1');

        expect(getTestState().books.some(b => b.id === 'candidate-1')).toBe(true);
        expect(getTestState().candidateBooks.length).toBe(0);
    });

    it('persists a newly added book to localStorage via the app-level change listener', async () => {
        const { addBook, getBooks, on } = await import('./state');

        let changeEvents = 0;
        on('change', () => { changeEvents++; });

        const added = addBook({ id: 'persisted-book', title: 'Persisted Book', authors: [] } as any);

        expect(added).toBe(true);
        expect(getBooks()).toHaveLength(1);
        expect(getBooks()[0]).toMatchObject({ id: 'persisted-book', title: 'Persisted Book' });
        // app.ts registers on('change', saveBooks) at module load; addBook emits 'change' exactly once
        expect(changeEvents).toBe(1);
        const stored = JSON.parse(localStorage.getItem('ftb-books') ?? '[]');
        expect(stored).toEqual([
            expect.objectContaining({ id: 'persisted-book', title: 'Persisted Book' }),
        ]);
    });

    it('emits a duplicate toast when adding an already-in-collection candidate', async () => {
        const { getState: getTestState, addCandidates, on } = await import('./state');
        const dupBook = { id: 'dup-1', title: 'Already Found', authors: [] };
        addCandidates([dupBook as any]);
        // Push it into books so addBookAndSave detects the duplicate.
        (getTestState() as any).books.push(dupBook);

        let emittedMessage = '';
        on('toast', (msg: string) => {
            emittedMessage = msg;
        });
        capturedHandlers.onAddCandidate('dup-1');

        expect(getTestState().candidateBooks.length).toBe(0);
        // The toast must carry the exact duplicate wording (title + skipped action) so a
        // reworded or truncated message — which a substring check would let through — fails.
        expect(emittedMessage).toBe('Already Found is already a duplicate — skipped');
    });

    it('silently does nothing when onAddCandidate receives an unknown bookId', async () => {
        const { getState: getTestState, addCandidates } = await import('./state');

        capturedHandlers.onAddCandidate('nonexistent-id-xyz');

        expect(getTestState().books).toHaveLength(0);
        expect(getTestState().candidateBooks).toHaveLength(0);
    });

    it('calls resumeAutoScan when auto-scan is toggled on with camera active', async () => {
        const { resumeAutoScan } = await import('./scanner');
        await capturedHandlers.onStartCamera();
        capturedHandlers.onAutoScanToggle();

        expect(resumeAutoScan).toHaveBeenCalledOnce();
    });

    it('shows a "start camera first" toast when auto-scan is toggled on without camera active', async () => {
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        capturedHandlers.onAutoScanToggle();

        expect(emittedMessage).toBe('Start the camera first to use auto-scan');
    });

    it('does not call resumeAutoScan when toggling auto-scan on without camera active', async () => {
        const { resumeAutoScan } = await import('./scanner');
        vi.clearAllMocks();
        capturedHandlers.onAutoScanToggle();

        expect(resumeAutoScan).not.toHaveBeenCalled();
    });

    it('calls pauseAutoScan when auto-scan is toggled off with camera active', async () => {
        const { pauseAutoScan } = await import('./scanner');
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        await capturedHandlers.onStartCamera();
        capturedHandlers.onAutoScanToggle(); // turn ON first so state is true
        capturedHandlers.onAutoScanToggle(); // then OFF

        expect(pauseAutoScan).toHaveBeenCalledOnce();
        expect(getState().autoScan).toBe(false);
        expect(localStorage.getItem('ftb-autoscan')).toBe('false');
        expect(emittedMessage).toBe('Auto-scan paused');
    });

    it('calls pauseAutoScan when auto-scan is toggled off with camera active', async () => {
        const { resumeAutoScan, pauseAutoScan } = await import('./scanner');
        await capturedHandlers.onStartCamera();
        capturedHandlers.onAutoScanToggle(); // turn on
        vi.clearAllMocks();

        capturedHandlers.onAutoScanToggle(); // turn off

        expect(pauseAutoScan).toHaveBeenCalledOnce();
    });

    it('does not resume auto-scan when camera is not active', async () => {
        const { resumeAutoScan } = await import('./scanner');

        capturedHandlers.onAutoScanToggle();

        expect(resumeAutoScan).not.toHaveBeenCalled();
    });

    it('does not call resume/pause auto-scan when there is no camera', async () => {
        const { resumeAutoScan, pauseAutoScan } = await import('./scanner');

        vi.clearAllMocks();

        capturedHandlers.onAutoScanToggle(); // turns on — no camera
        capturedHandlers.onAutoScanToggle(); // turns off — no camera

        expect(resumeAutoScan).not.toHaveBeenCalled();
        expect(pauseAutoScan).not.toHaveBeenCalled();
    });

    it('persists auto-scan preference to localStorage without camera active', async () => {
        const { resumeAutoScan, pauseAutoScan } = await import('./scanner');

        vi.clearAllMocks();

        capturedHandlers.onAutoScanToggle(); // turns on — no camera started
        expect(resumeAutoScan).not.toHaveBeenCalled();
        expect(localStorage.getItem('ftb-autoscan')).toBe('true');

        capturedHandlers.onAutoScanToggle(); // turns off
        expect(pauseAutoScan).not.toHaveBeenCalled();
        expect(localStorage.getItem('ftb-autoscan')).toBe('false');
    });

    it('persists auto-scan preference to localStorage when toggled on', async () => {
        await capturedHandlers.onStartCamera();
        capturedHandlers.onAutoScanToggle();

        expect(localStorage.getItem('ftb-autoscan')).toBe('true');
    });

    it('persists auto-scan preference to localStorage when toggled off', async () => {
        await capturedHandlers.onStartCamera();
        capturedHandlers.onAutoScanToggle(); // turn on
        capturedHandlers.onAutoScanToggle(); // turn off

        expect(localStorage.getItem('ftb-autoscan')).toBe('false');
    });

    it('rejects oversized uploads with a toast and no processing', async () => {
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        const largeFile = new File(['x'.repeat(1024 * 1024)], 'large.jpg', { type: 'image/jpeg' });
        // 11 MB, exceeds the 10 MB cap
        Object.defineProperty(largeFile, 'size', { value: 11 * 1024 * 1024 });

        await capturedHandlers.onImageUpload(largeFile);

        expect(emittedMessage).toBe('File too large. Max size is 10 MB.');
        expect(mockRecognize).not.toHaveBeenCalled();
    });

    it('clears the isProcessingImage flag after the upload handler finishes', async () => {
        const file = new File(['x'.repeat(1024)], 'large.jpg', { type: 'image/jpeg' });
        Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });

        await capturedHandlers.onImageUpload(file);

        // The handler must reset the flag in its finally block so the UI
        // can re-enable the upload control and hide the busy state.
        expect(getState().isProcessingImage).toBe(false);
    });

    it('rejects non-image file types with a toast and no processing', async () => {
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        const file = new File(['text content'], 'notes.txt', { type: 'text/plain' });
        Object.defineProperty(file, 'size', { value: 1024 });

        await capturedHandlers.onImageUpload(file);

        expect(emittedMessage).toBe('Only image files are supported.');
        expect(mockRecognize).not.toHaveBeenCalled();
    });

    it('persists language and increments usage on successful switch', async () => {
        await capturedHandlers.onLanguageChange('eng');

        expect(localStorage.getItem('ftb-language')).toBe('eng');
        // A successful switch must also record usage so the picker can rank languages.
        expect(JSON.parse(localStorage.getItem('ftb-lang-usage')!)).toEqual({ eng: 1 });

        // A second switch accumulates rather than overwriting the previous count.
        await capturedHandlers.onLanguageChange('fra');

        expect(JSON.parse(localStorage.getItem('ftb-lang-usage')!)).toEqual({ eng: 1, fra: 1 });
    });

    it('does not call scanOnce when manual scan has no camera', async () => {
        const { scanOnce } = await import('./scanner');

        vi.clearAllMocks();

        await capturedHandlers.onManualScan();

        expect(scanOnce).not.toHaveBeenCalled();
    });

    it('shows a toast and does not call shareBooks when there are no books', async () => {
        const { shareBooks } = await import('./export');
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        capturedHandlers.onShare();

        expect(emittedMessage).toBe('No books to share');
        expect(shareBooks).not.toHaveBeenCalled();
    });

    it('does not call exportToCsv when there are no books to export', async () => {
        const { exportToCsv } = await import('./export');
        let emittedMessage = '';
        const { on } = await import('./state');
        on('toast', (msg: string) => { emittedMessage = msg; });

        capturedHandlers.onExport();

        expect(emittedMessage).toBe('No books to export');
        expect(exportToCsv).not.toHaveBeenCalled();
    });

    it('shows a toast matching the downloaded CSV filename when books are exported', async () => {
        const { exportToCsv } = await import('./export');
        const { addBook, on } = await import('./state');
        addBook({ id: 'exp-1', title: 'Export Book', authors: [] } as any);

        let emittedMessage = '';
        on('toast', (msg: string) => { emittedMessage = msg; });
        // Mirror the real helper: invoke the notify callback with the CSV filename.
        vi.mocked(exportToCsv).mockImplementation((books: any[], notify?: (msg: string) => void) => {
            notify?.(`Downloaded found_books_${books.length}_2026-12-12.csv`);
        });

        capturedHandlers.onExport();

        expect(exportToCsv).toHaveBeenCalledTimes(1);
        expect(emittedMessage).toMatch(/^Downloaded found_books_\d+_\d{4}-\d{2}-\d{2}\.csv$/);
    });

    it('shows a failure toast and does not throw when exportToCsv throws', async () => {
        const { exportToCsv } = await import('./export');
        const { addBook, on } = await import('./state');
        addBook({ id: 'exp-fail', title: 'Export Book', authors: [] } as any);

        let emittedMessage = '';
        on('toast', (msg: string) => { emittedMessage = msg; });
        vi.mocked(exportToCsv).mockImplementation(() => { throw new Error('boom'); });

        expect(() => capturedHandlers.onExport()).not.toThrow();
        expect(emittedMessage).toBe('Could not export books');
    });

    it('does nothing onClear when there are no books', () => {
        capturedHandlers.onClear();

        expect(getState().books).toHaveLength(0);
    });

    it('requires explicit confirmation before clearing books, then persists the empty library', async () => {
        // The handler operates on the module registry that app.ts re-imports after
        // vi.resetModules(), so read state through the same dynamic import it uses.
        const { addBook, getState: getFreshState } = await import('./state');
        addBook({ id: 'cl-1', title: 'Library Book 1', authors: [] } as any);
        addBook({ id: 'cl-2', title: 'Library Book 2', authors: [] } as any);
        const confirmSpy = vi.spyOn(window, 'confirm')
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(true);

        // A declined confirmation must leave the library intact.
        capturedHandlers.onClear();
        expect(confirmSpy).toHaveBeenLastCalledWith('Remove all 2 books?');
        expect(getFreshState().books).toHaveLength(2);
        expect(JSON.parse(localStorage.getItem('ftb-books')!)).toHaveLength(2);

        // An accepted confirmation clears the library and persists the empty list.
        capturedHandlers.onClear();
        expect(getFreshState().books).toHaveLength(0);
        expect(localStorage.getItem('ftb-books')).toBe('[]');
    });

    it('keeps ocrReady false and logs error when OCR preload fails at startup', async () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        mockOcrInit.mockRejectedValueOnce(new Error('Tesseract.js failed to load'));

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        // Let the rejected init() promise settle + microtask queue flush
        await new Promise((r) => setTimeout(r, 20));

        expect(getState().ocrReady).toBe(false);
        expect(consoleError).toHaveBeenCalledWith('OCR preload failed:', expect.any(Error));
    });

    it('gracefully handles service worker registration failure', async () => {
        const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        // Make register reject to simulate a failure scenario (e.g. mixed content)
        Object.defineProperty(navigator, 'serviceWorker', {
            value: { register: vi.fn().mockRejectedValue(new Error('Not allowed')) },
            configurable: true,
        });

        vi.resetModules();
        capturedHandlers = null;
        appModule = await import('./app');
        // Let microtasks flush (the catch is in an async .catch)
        await new Promise((r) => setTimeout(r, 20));

        expect(consoleWarn).toHaveBeenCalledWith(
            'Service worker registration failed:',
            expect.any(Error),
        );
        // The app must not throw — it should continue running normally.
    });

    it('onImageUpload reports oversized files and returns early', async () => {
        const largeFile = new File(['x'.repeat(1024 * 1024)], 'large.jpg', { type: 'image/jpeg' });
        Object.defineProperty(largeFile, 'size', { value: 11 * 1024 * 1024 });

        await capturedHandlers.onImageUpload(largeFile);

        expect(mockRecognize).not.toHaveBeenCalled();
    });

    it('onImageUpload waits for OCR readiness before processing', async () => {
        update({ ocrReady: false });

        const file = new File(['x'.repeat(1024)], 'test.jpg', { type: 'image/jpeg' });
        Object.defineProperty(file, 'size', { value: 1024 });

        // Start upload — it will block on waitForOrcyReady since ocrReady is false.
        capturedHandlers.onImageUpload(file);

        expect(mockRecognize).not.toHaveBeenCalled();

        // Wait a bit to ensure no processing happens without OCR readiness.
        await new Promise(resolve => setTimeout(resolve, 50));

        expect(mockRecognize).not.toHaveBeenCalled();
    });

    it('persists newly added candidate book to localStorage via the change listener', async () => {
        const { getState: getTestState, addCandidates } = await import('./state');
        const newBook = { id: 'persist-1', title: 'Persist Me', authors: ['Author'] };
        addCandidates([newBook as any]);

        capturedHandlers.onAddCandidate('persist-1');

        // The change listener (saveBooks) should have persisted the book to localStorage.
        const stored = JSON.parse(localStorage.getItem('ftb-books')!);
        expect(stored).toHaveLength(1);
        expect(stored[0].id).toBe('persist-1');
    });

    it('removing a candidate book also triggers persistence via saveBooks', async () => {
        const { getState: getTestState, addCandidates } = await import('./state');
        const newBook = { id: 'remove-me', title: 'Remove Me', authors: ['Author'] };
        addCandidates([newBook as any]);

        capturedHandlers.onAddCandidate('remove-me');
        expect(getTestState().books).toHaveLength(1);

        // Remove it via the handler path that explicitly calls saveBooks.
        const { removeBook } = await import('./state');
        capturedHandlers.onRemoveBook(0);

        expect(getTestState().books).toHaveLength(0);
    });

    it('onRemoveBook forwards the removed id to BookSearcher.removeBookId on success', async () => {
        const { getState: getTestState, addCandidates } = await import('./state');
        const bookA = { id: 'remove-a', title: 'Remove A', authors: [] };
        const bookB = { id: 'keep-b', title: 'Keep B', authors: [] };
        addCandidates([bookA as any, bookB as any]);

        capturedHandlers.onAddCandidate('remove-a');
        expect(getTestState().books).toHaveLength(1);

        vi.clearAllMocks();
        capturedHandlers.onRemoveBook(0);

        expect(mockRemoveBookId).toHaveBeenCalledWith('remove-a');
    });

    it('onRemoveBook does nothing when the index is out of bounds', async () => {
        vi.clearAllMocks();

        const removed = capturedHandlers.onRemoveBook(999);

        expect(mockRemoveBookId).not.toHaveBeenCalled();
        // No persistence change — localStorage should still reflect zero books.
        expect(JSON.parse(localStorage.getItem('ftb-books') ?? '[]')).toHaveLength(0);
    });

    it('rejects objects with missing required fields when restoring books', () => {
        // normalizeStoredBook is internal — verify its behavior through the exported parseStoredBooks.
        const restored = appModule.parseStoredBooks(JSON.stringify([{}]));

        expect(restored).toHaveLength(0);
    });

    it('parseStoredBooks preserves valid books and rejects invalid ones in mixed arrays', () => {
        const restored = appModule.parseStoredBooks(JSON.stringify([
            { id: 'valid-1', title: 'Valid Book 1' },
            { id: null, title: 'Null ID' },
            { id: 'valid-2', title: 'Valid Book 2' },
            'not-an-object',
        ]));

        expect(restored).toHaveLength(2);
        expect(restored[0].id).toBe('valid-1');
        expect(restored[1].id).toBe('valid-2');
    });

    it('getLanguageUsage filters out unsupported language codes', () => {
        localStorage.setItem('ftb-lang-usage', JSON.stringify({
            eng: 5,
            zzz: 999, // unsupported
            ron: 10,
        }));

        const usage = appModule.getLanguageUsage();
        expect(usage).toEqual({ eng: 5, ron: 10 });
    });

    it('getLanguageUsage returns empty object when localStorage is empty', () => {
        expect(appModule.getLanguageUsage()).toEqual({});
    });

    it('does not emit a change event when update receives an unchanged value', async () => {
        const { update, on, getState } = await import('./state');
        let changeCount = 0;
        on('change', () => { changeCount++; });

        // Writing back the current value must be a no-op (no emit)
        const currentLang = getState().ocrLanguage;
        update({ ocrLanguage: currentLang });

        expect(changeCount).toBe(0);
    });

    it('moveBook reorders books and emits exactly one change event', async () => {
        const { addBook, getState, moveBook, on } = await import('./state');
        addBook({ id: 'mb-1', title: 'Book A', authors: [] } as any);
        addBook({ id: 'mb-2', title: 'Book B', authors: [] } as any);

        let changeCount = 0;
        on('change', () => { changeCount++; });

        moveBook(1, 0); // move Book B to the front

        const books = getState().books;
        expect(books[0].id).toBe('mb-2');
        expect(books[1].id).toBe('mb-1');
        expect(changeCount).toBe(1);
    });

    it('moveBook is a no-op (no emit) when from and to indices are equal', async () => {
        const { addBook, moveBook, on } = await import('./state');
        addBook({ id: 'mn-1', title: 'Only', authors: [] } as any);

        let changeCount = 0;
        on('change', () => { changeCount++; });

        moveBook(0, 0);

        expect(changeCount).toBe(0);
    });

    it('clearBooks empties books, resets candidateFilter, and emits change', async () => {
        const { addBook, update, getState, clearBooks, on } = await import('./state');
        addBook({ id: 'cb-1', title: 'Clear A', authors: [] } as any);
        addBook({ id: 'cb-2', title: 'Clear B', authors: [] } as any);
        update({ candidateFilter: 'search-term' });

        let changeCount = 0;
        on('change', () => { changeCount++; });

        clearBooks();

        const st = getState();
        expect(st.books).toHaveLength(0);
        expect(st.candidateFilter).toBe('');
        expect(changeCount).toBe(1);
    });

    it('setView switches the view and an invalid mode throws', async () => {
        const { setView, getState } = await import('./state');

        setView('scan');
        expect(getState().view).toBe('scan');

        expect(() => setView('invalid' as any)).toThrow(
            'Invalid view mode: "invalid". Allowed modes are "home" or "scan".'
        );
        expect(getState().view).toBe('scan');
    });

    it('removeCandidateById trims the id, removes the match, and emits once', async () => {
        const { addCandidates, removeCandidateById, getState, on } = await import('./state');
        addCandidates([
            { id: 'rc-1', title: 'Candidate A', authors: [] } as any,
            { id: 'rc-2', title: 'Candidate B', authors: [] } as any,
        ]);

        let changeCount = 0;
        on('change', () => { changeCount++; });

        removeCandidateById('  rc-1  ');

        const st = getState();
        expect(st.candidateBooks).toHaveLength(1);
        expect(st.candidateBooks[0].id).toBe('rc-2');
        expect(changeCount).toBe(1);

        // No matching id: candidates unchanged and no extra emit.
        removeCandidateById('no-such-id');
        expect(getState().candidateBooks).toHaveLength(1);
        expect(changeCount).toBe(1);
    });

    it('clearAll empties books and candidates, resets the filter, and emits change', async () => {
        const { addBook, addCandidates, update, getState, clearAll, on } = await import('./state');
        addBook({ id: 'ca-book', title: 'Clear All Book', authors: [] } as any);
        addCandidates([{ id: 'ca-cand', title: 'Clear All Candidate', authors: [] } as any]);
        update({ candidateFilter: 'filter-term' });

        let changeCount = 0;
        on('change', () => { changeCount++; });

        clearAll();

        const st = getState();
        expect(st.books).toHaveLength(0);
        expect(st.candidateBooks).toHaveLength(0);
        expect(st.candidateFilter).toBe('');
        expect(changeCount).toBe(1);
    });
});
