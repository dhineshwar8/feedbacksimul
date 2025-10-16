// ============================================================================
// ASSISTIVE HAT — Core Logic
// ============================================================================

// Global State
const state = {
    events: [],
    suggestions: [],
    simulationInterval: null,
    isSimulating: false,
    eventIdCounter: 1,
    suggestionIdCounter: 1,
    lastSpeechTime: 0,
    speechThrottleMs: 1000,
    maxEvents: 500,
    maxSuggestions: 100,
};

// Default Thresholds
const DEFAULT_THRESHOLDS = {
    close: 50,
    med: 100,
    far: 200,
    crowdSides: 2,
    dropDelta: 50,
    windowMs: 3000,
};

let thresholds = { ...DEFAULT_THRESHOLDS };

// ============================================================================
// CORE ANALYZER LOGIC
// ============================================================================

/**
 * Analyzes a window of events and returns a suggestion object or null.
 * @param {Array} windowEntries - Array of events within the analysis window
 * @param {Object} config - Threshold configuration
 * @returns {Object|null} - Suggestion object or null
 */
function analyzeWindowAndMakeSuggestion(windowEntries, config) {
    if (!windowEntries || windowEntries.length === 0) {
        return null;
    }

    // Build min distance per direction (favor closest reading)
    const sidesDetected = {};

    for (const e of windowEntries) {
        if (!sidesDetected[e.dir] || e.distance < sidesDetected[e.dir]) {
            sidesDetected[e.dir] = e.distance;
        }
    }

    // POTHOLE DETECTION (down sensor)
    const downReadings = windowEntries
        .filter(e => e.dir === 'down')
        .map(e => e.distance);

    if (downReadings.length > 0) {
        const maxDown = Math.max(...downReadings);
        const minDown = Math.min(...downReadings);

        if (maxDown >= config.far || (maxDown - minDown) >= config.dropDelta) {
            return {
                type: 'pothole',
                id: `s-pothole-${Date.now()}`,
                text: `POTHOLE DETECTED (depth ~${maxDown}cm) — Stop immediately and step back`,
                level: 'high',
                dirs: ['down'],
                timestamp: new Date().toISOString(),
            };
        }
    }

    // SIDE DETECTION (exclude down)
    const sides = ['front', 'left', 'right', 'back'];
    const closeSides = [];
    const medSides = [];

    for (const side of sides) {
        if (sidesDetected[side] !== undefined) {
            if (sidesDetected[side] < config.close) {
                closeSides.push(side);
            } else if (sidesDetected[side] < config.med) {
                medSides.push(side);
            }
        }
    }

    // CROWD ALERT
    if (closeSides.length >= config.crowdSides) {
        return {
            type: 'crowd',
            id: `s-crowd-${Date.now()}`,
            text: `CROWD ALERT — Multiple obstacles detected: ${closeSides.join(', ')}`,
            level: 'high',
            dirs: closeSides,
            timestamp: new Date().toISOString(),
        };
    }

    // CLOSE OBSTACLE
    if (closeSides.length > 0) {
        return {
            type: 'close',
            id: `s-close-${Date.now()}`,
            text: `OBSTACLE NEAR — ${closeSides.join(', ').toUpperCase()} (${closeSides.map(d => sidesDetected[d]).join(', ')}cm)`,
            level: 'high',
            dirs: closeSides,
            timestamp: new Date().toISOString(),
        };
    }

    // MEDIUM WARNING
    if (medSides.length > 0) {
        return {
            type: 'medium',
            id: `s-med-${Date.now()}`,
            text: `WARNING — Obstacle approaching: ${medSides.join(', ')} (${medSides.map(d => sidesDetected[d]).join(', ')}cm)`,
            level: 'medium',
            dirs: medSides,
            timestamp: new Date().toISOString(),
        };
    }

    return null;
}

// ============================================================================
// EVENT HANDLING
// ============================================================================

/**
 * Pushes a new event into the system
 * @param {Object} event - Event object matching JSON contract
 */
function pushEvent(event) {
    // Ensure required fields
    if (!event.dir || event.distance === undefined) {
        console.warn('Invalid event:', event);
        return;
    }

    // Add to state
    state.events.unshift(event);

    // Trim to max size
    if (state.events.length > state.maxEvents) {
        state.events = state.events.slice(0, state.maxEvents);
    }

    // Update UI
    renderEvents();
    updateRadar(event);
    updateStats();

    // Analyze window
    analyzeAndSuggest();
}

/**
 * Analyzes current window of events and creates suggestions
 */
function analyzeAndSuggest() {
    const now = Date.now();
    const cutoff = now - thresholds.windowMs;

    // Get events within window
    const windowEntries = state.events.filter(e => {
        const ts = new Date(e.ts).getTime();
        return ts >= cutoff;
    });

    // Run analyzer
    const suggestion = analyzeWindowAndMakeSuggestion(windowEntries, thresholds);

    if (suggestion) {
        addSuggestion(suggestion);
    }
}

/**
 * Adds a suggestion to the system (with deduplication)
 * @param {Object} suggestion - Suggestion object
 */
function addSuggestion(suggestion) {
    // Check if similar suggestion already exists (dedupe)
    const existing = state.suggestions.find(s =>
        s.type === suggestion.type &&
        JSON.stringify(s.dirs) === JSON.stringify(suggestion.dirs)
    );

    if (existing && (Date.now() - new Date(existing.timestamp).getTime()) < 2000) {
        return; // Skip duplicate within 2s
    }

    // Add to state
    state.suggestions.unshift(suggestion);

    // Trim to max
    if (state.suggestions.length > state.maxSuggestions) {
        state.suggestions = state.suggestions.slice(0, state.maxSuggestions);
    }

    // Handle pothole-specific behavior
    if (suggestion.type === 'pothole') {
        showPotholeBanner();
        speak('Pothole detected ahead — stop');
    }

    // Render
    renderSuggestions();
    updateStats();
}

// ============================================================================
// UI RENDERING
// ============================================================================

/**
 * Renders the event stream
 */
function renderEvents() {
    const container = document.getElementById('events-list');
    if (!container) return;

    // Show last 50 events
    const toShow = state.events.slice(0, 50);

    container.innerHTML = toShow.map(e => {
        const time = new Date(e.ts).toLocaleTimeString();
        return `
            <div class="event-item">
                <span class="event-time">${time}</span>
                <span class="event-dir ${e.dir}">${e.dir}</span>
                <span>${e.distance}cm</span>
                <span>IR:${e.ir || 'N/A'}</span>
                <span class="event-id">${e.id}</span>
            </div>
        `;
    }).join('');
}

/**
 * Renders the suggestions list
 */
function renderSuggestions() {
    const container = document.getElementById('suggestions-list');
    if (!container) return;

    if (state.suggestions.length === 0) {
        container.innerHTML = '<div style="color: #7f8c8d; text-align: center; padding: 20px;">No suggestions yet</div>';
        return;
    }

    container.innerHTML = state.suggestions.map(s => `
        <div class="suggestion-item level-${s.level}">
            <div class="suggestion-text">${s.text}</div>
            <div class="suggestion-meta">
                ${new Date(s.timestamp).toLocaleTimeString()} •
                ${s.dirs.join(', ')} •
                ${s.type}
            </div>
        </div>
    `).join('');
}

/**
 * Updates radar display with latest readings per direction
 */
function updateRadar(event) {
    const pill = document.querySelector(`.direction-pill[data-dir="${event.dir}"]`);
    if (!pill) return;

    const valueSpan = pill.querySelector('.dir-value');
    if (!valueSpan) return;

    valueSpan.textContent = `${event.distance}cm`;

    // Update intensity class
    pill.classList.remove('intensity-safe', 'intensity-warning', 'intensity-danger');

    if (event.dir === 'down') {
        // For down sensor, deeper = more dangerous
        if (event.distance >= thresholds.far) {
            pill.classList.add('intensity-danger');
        } else if (event.distance >= thresholds.med) {
            pill.classList.add('intensity-warning');
        } else {
            pill.classList.add('intensity-safe');
        }
    } else {
        // For side sensors, closer = more dangerous
        if (event.distance < thresholds.close) {
            pill.classList.add('intensity-danger');
        } else if (event.distance < thresholds.med) {
            pill.classList.add('intensity-warning');
        } else {
            pill.classList.add('intensity-safe');
        }
    }
}

/**
 * Updates statistics display
 */
function updateStats() {
    document.getElementById('stat-events').textContent = state.events.length;
    document.getElementById('stat-suggestions').textContent = state.suggestions.length;

    const potholeCount = state.suggestions.filter(s => s.type === 'pothole').length;
    document.getElementById('stat-potholes').textContent = potholeCount;
}

// ============================================================================
// POTHOLE BANNER
// ============================================================================

function showPotholeBanner() {
    const banner = document.getElementById('pothole-banner');
    if (banner) {
        banner.classList.remove('hidden');
    }
}

function hidePotholeBanner() {
    const banner = document.getElementById('pothole-banner');
    if (banner) {
        banner.classList.add('hidden');
    }

    // Remove pothole suggestions
    state.suggestions = state.suggestions.filter(s => s.type !== 'pothole');
    renderSuggestions();
    updateStats();
}

// ============================================================================
// SPEECH SYNTHESIS
// ============================================================================

/**
 * Speaks a message using Web Speech API (throttled)
 * @param {string} text - Text to speak
 */
function speak(text) {
    if (!('speechSynthesis' in window)) {
        console.warn('Speech synthesis not supported');
        return;
    }

    const now = Date.now();
    if (now - state.lastSpeechTime < state.speechThrottleMs) {
        return; // Throttle
    }

    state.lastSpeechTime = now;

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.1;
    utterance.pitch = 1.0;
    speechSynthesis.speak(utterance);
}

// ============================================================================
// SIMULATION
// ============================================================================

/**
 * Generates a random sensor event
 */
function generateRandomEvent() {
    const directions = ['front', 'left', 'right', 'back', 'down'];
    const dir = directions[Math.floor(Math.random() * directions.length)];

    let distance;
    if (dir === 'down') {
        // Down sensor: typically 10-80cm, occasionally deeper
        distance = Math.random() < 0.95
            ? Math.floor(Math.random() * 70) + 10
            : Math.floor(Math.random() * 200) + 100;
    } else {
        // Side sensors: 20-300cm
        distance = Math.floor(Math.random() * 280) + 20;
    }

    return {
        id: `e-${state.eventIdCounter++}`,
        dir,
        distance,
        ir: Math.floor(Math.random() * 1024),
        ts: new Date().toISOString(),
    };
}

/**
 * Starts the simulation
 */
function startSimulation() {
    if (state.isSimulating) return;

    state.isSimulating = true;
    document.getElementById('start-sim').disabled = true;
    document.getElementById('pause-sim').disabled = false;

    state.simulationInterval = setInterval(() => {
        // Generate 1-3 events per tick
        const count = Math.floor(Math.random() * 3) + 1;
        for (let i = 0; i < count; i++) {
            pushEvent(generateRandomEvent());
        }
    }, 900);
}

/**
 * Pauses the simulation
 */
function pauseSimulation() {
    if (!state.isSimulating) return;

    state.isSimulating = false;
    clearInterval(state.simulationInterval);
    state.simulationInterval = null;

    document.getElementById('start-sim').disabled = false;
    document.getElementById('pause-sim').disabled = true;
}

/**
 * Triggers a test pothole event
 */
function triggerPotholeTest() {
    const now = new Date();

    // Inject multiple down readings showing a deep drop
    const depths = [220, 250, 280];
    depths.forEach((depth, i) => {
        setTimeout(() => {
            pushEvent({
                id: `e-pothole-test-${state.eventIdCounter++}`,
                dir: 'down',
                distance: depth,
                ir: 300,
                ts: new Date(now.getTime() + i * 100).toISOString(),
            });
        }, i * 150);
    });
}

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Loads thresholds from localStorage
 */
function loadConfig() {
    const saved = localStorage.getItem('assistivehat-thresholds');
    if (saved) {
        try {
            thresholds = JSON.parse(saved);
        } catch (e) {
            console.error('Failed to load config:', e);
        }
    }
    applyConfigToInputs();
}

/**
 * Saves thresholds to localStorage
 */
function saveConfig() {
    readConfigFromInputs();
    localStorage.setItem('assistivehat-thresholds', JSON.stringify(thresholds));
    alert('Configuration saved!');
}

/**
 * Resets thresholds to defaults
 */
function resetConfig() {
    thresholds = { ...DEFAULT_THRESHOLDS };
    applyConfigToInputs();
    localStorage.removeItem('assistivehat-thresholds');
    alert('Configuration reset to defaults!');
}

/**
 * Reads current values from input fields
 */
function readConfigFromInputs() {
    thresholds.close = parseInt(document.getElementById('threshold-close').value) || DEFAULT_THRESHOLDS.close;
    thresholds.med = parseInt(document.getElementById('threshold-med').value) || DEFAULT_THRESHOLDS.med;
    thresholds.far = parseInt(document.getElementById('threshold-far').value) || DEFAULT_THRESHOLDS.far;
    thresholds.dropDelta = parseInt(document.getElementById('threshold-drop-delta').value) || DEFAULT_THRESHOLDS.dropDelta;
    thresholds.crowdSides = parseInt(document.getElementById('threshold-crowd').value) || DEFAULT_THRESHOLDS.crowdSides;
    thresholds.windowMs = parseInt(document.getElementById('window-ms').value) || DEFAULT_THRESHOLDS.windowMs;
}

/**
 * Applies current threshold values to input fields
 */
function applyConfigToInputs() {
    document.getElementById('threshold-close').value = thresholds.close;
    document.getElementById('threshold-med').value = thresholds.med;
    document.getElementById('threshold-far').value = thresholds.far;
    document.getElementById('threshold-drop-delta').value = thresholds.dropDelta;
    document.getElementById('threshold-crowd').value = thresholds.crowdSides;
    document.getElementById('window-ms').value = thresholds.windowMs;
}

// ============================================================================
// CSV EXPORT
// ============================================================================

/**
 * Exports events to CSV file
 */
function exportCSV() {
    if (state.events.length === 0) {
        alert('No events to export!');
        return;
    }

    // Build CSV content
    const BOM = '\uFEFF'; // UTF-8 BOM for Excel compatibility
    const header = 'id,dir,distance,ir,ts\n';

    const rows = state.events.map(e => {
        return `${escapeCsv(e.id)},${escapeCsv(e.dir)},${e.distance},${e.ir || ''},${escapeCsv(e.ts)}`;
    }).join('\n');

    const csv = BOM + header + rows + '\n';

    // Download
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    link.setAttribute('href', url);
    link.setAttribute('download', `assistive-hat-events-${Date.now()}.csv`);
    link.style.visibility = 'hidden';

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

/**
 * Escapes CSV field values
 */
function escapeCsv(value) {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

// ============================================================================
// CLEAR LOGS
// ============================================================================

function clearLogs() {
    if (!confirm('Clear all events and suggestions?')) return;

    state.events = [];
    state.suggestions = [];

    renderEvents();
    renderSuggestions();
    updateStats();

    // Reset radar pills
    document.querySelectorAll('.direction-pill').forEach(pill => {
        const valueSpan = pill.querySelector('.dir-value');
        if (valueSpan) valueSpan.textContent = '--';
        pill.classList.remove('intensity-safe', 'intensity-warning', 'intensity-danger');
    });

    hidePotholeBanner();
}

// ============================================================================
// RADAR INTERACTION (MOUSE HOVER)
// ============================================================================

function setupRadarInteractions() {
    document.querySelectorAll('.direction-pill').forEach(pill => {
        pill.addEventListener('mouseenter', () => {
            const dir = pill.getAttribute('data-dir');
            speak(`${dir} sensor`);
        });
    });
}

// ============================================================================
// INITIALIZATION
// ============================================================================

function init() {
    console.log('🎩 Assistive Hat Dashboard Initialized');

    // Load config
    loadConfig();

    // Setup event listeners
    document.getElementById('start-sim').addEventListener('click', startSimulation);
    document.getElementById('pause-sim').addEventListener('click', pauseSimulation);
    document.getElementById('trigger-pothole').addEventListener('click', triggerPotholeTest);
    document.getElementById('clear-logs').addEventListener('click', clearLogs);
    document.getElementById('export-csv').addEventListener('click', exportCSV);
    document.getElementById('save-config').addEventListener('click', saveConfig);
    document.getElementById('reset-config').addEventListener('click', resetConfig);
    document.getElementById('acknowledge-btn').addEventListener('click', hidePotholeBanner);

    // Setup radar interactions
    setupRadarInteractions();

    // Initial render
    renderEvents();
    renderSuggestions();
    updateStats();

    // Auto-start simulation (optional)
    // startSimulation();
}

// Start when DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}

// ============================================================================
// EXPORT FOR TESTING (if needed)
// ============================================================================
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { analyzeWindowAndMakeSuggestion };
}
