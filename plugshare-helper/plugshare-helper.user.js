// ==UserScript==
// @name         Plugshare helper
// @namespace    https://github.com/Drubuntu
// @version      2.8
// @description  Filters and calculates true effective $/kWh rates on PlugShare using ChargePoint account status, L2/DC tier, session fees, charger kW, and session duration.
// @match        *://*.plugshare.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function() {
    'use strict';

    const VERSION = '2.8';
    const WHAT_IS_NEW = [
        'v2.8: Isolated scraping strictly to the official Payment block & Station Details modal (ignoring user check-ins/comments) and fixed decimal-cent typos like ".80c".',
        'v2.7: Removed "Rate Check:" prefix from the pill badge and added a compact 🔄 recalculate button directly beside it.',
        'v2.6: Fixed bounded regex for ChargePoint account session fees ($0.25/$0.49) and added versioned cache invalidation.'
    ];

    const STORAGE_KEYS = {
        SETTINGS: 'ps_checker_settings',
        CACHE: 'ps_rate_v28_',
    };
    const ATTR = 'data-ps-rate-badge';
    const BADGE_RECALC_ID = 'ps-badge-recalc-btn';
    const MODAL_BTN_ID = 'ps-modal-recalc-btn';

    // 1. Initialize Settings
    let settings = Object.assign({
        threshold: 0.33,
        kwSpeed: 6.48,
        duration: 2.5,
        cpAccount: true,
        chargerLevel: 'L2', // 'L2' or 'DC'
        collapsed: true
    }, JSON.parse(localStorage.getItem(STORAGE_KEYS.SETTINGS)) || {});

    function saveSettings() {
        localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
    }

    function clearRateCache() {
        Object.keys(localStorage).forEach(key => {
            if (key.startsWith('ps_rate_')) {
                localStorage.removeItem(key);
            }
        });
    }

    // 2. Tier- & Account-Aware Parsing Engine
    function parsePricing(text) {
        if (!text) return null;

        // Strip idle-fee clauses so per-minute idle penalties aren't parsed as charging rates
        const withoutIdle = text.replace(/idle\s*fee[^\n.]*(?:\([^)]*\))?[^\n.]*/gi, '');
        const low = withoutIdle.toLowerCase().replace(/\s+/g, ' ');

        const isDC = settings.chargerLevel === 'DC';
        const results = { kwh: null, hourly: null, session: 0 };

        // Helper to normalize cents only when whole/integer-like (>= 1), avoiding ".80c" -> 0.008
        const applyCentsIfNeeded = (val, rawMatch) => {
            if (/(?:c|¢|cents)\b/.test(rawMatch) && !rawMatch.includes('$') && val >= 1) {
                return val / 100;
            }
            return val;
        };

        // A. Tier-specific kWh rates: "DC - $0.30/kWh", "Level 2 - $0.12/kWh"
        const tierKwhRegex = isDC
            ? /(?:dc(?:\s*fast)?|level\s*3|l3)\s*[-:]\s*(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd|c|¢|cents)?\s*(?:\/|per)\s*kwh/
            : /(?:level\s*2|l2)\s*[-:]\s*(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd|c|¢|cents)?\s*(?:\/|per)\s*kwh/;
        const tierKwhMatch = low.match(tierKwhRegex);

        if (tierKwhMatch) {
            results.kwh = applyCentsIfNeeded(parseFloat(tierKwhMatch[1]), tierKwhMatch[0]);
        } else {
            // Generic kWh rate: "$0.80 / kWh", "0.18 USD per kWh", "45c per kWh"
            const kwhMatch = low.match(/(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd|c|¢|cents)?\s*(?:\/|per)\s*kwh/);
            if (kwhMatch) {
                results.kwh = applyCentsIfNeeded(parseFloat(kwhMatch[1]), kwhMatch[0]);
            }
        }

        // B. Tier-specific or generic Hourly rates: "$1.00/hour", "1 USD per hour"
        const tierHrRegex = isDC
            ? /(?:dc(?:\s*fast)?|level\s*3|l3)\s*[-:]\s*(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*(?:\/|per)\s*(?:hr|hour|min)/
            : /(?:level\s*2|l2)\s*[-:]\s*(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*(?:\/|per)\s*(?:hr|hour|min)/;
        const hrMatch = low.match(tierHrRegex) ||
            low.match(/(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*(?:\/|per)\s*(?:hr|hour|min)/);
        if (hrMatch) {
            results.hourly = parseFloat(hrMatch[1]);
            if (hrMatch[0].includes('min')) results.hourly *= 60;
        }

        // C. Account- & Tier-specific ChargePoint session fees (bounded before the next clause)
        const acctLineMatch = settings.cpAccount
            ? low.match(/with\s+chargepoint\s+account\s*:\s*(.*?)(?=no\s+chargepoint\s+account|the\s+new\s+fees|\.\s|$)/)
            : low.match(/no\s+chargepoint\s+account\s*:\s*(.*?)(?=with\s+chargepoint\s+account|the\s+new\s+fees|\.\s|$)/);

        if (acctLineMatch) {
            const line = acctLineMatch[1];
            const tierFeeMatch = isDC
                ? line.match(/(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*for\s*(?:dc(?:\s*fast)?|level\s*3|l3)/)
                : line.match(/(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*for\s*(?:level\s*2|l2)/);
            if (tierFeeMatch) {
                results.session = parseFloat(tierFeeMatch[1]);
            }
        }

        // D. Standard Flat / Session / Connection Fees (if no ChargePoint account rule matched)
        if (results.session === 0) {
            const feeBefore = low.match(/(?:\$|usd)?\s*(\d*\.?\d+)\s*(?:\$|usd)?\s*(?:session|connection|flat|base)\s*fee/);
            const feeAfter = low.match(/(?:session|connection|flat|base)\s*fee[:\s]*(?:\$|usd)?\s*(\d*\.?\d+)/);
            if (feeBefore) {
                results.session = parseFloat(feeBefore[1]);
            } else if (feeAfter) {
                results.session = parseFloat(feeAfter[1]);
            }
        }

        if (results.kwh === null && results.hourly === null && results.session === 0) {
            return null;
        }
        return results;
    }

    // Amortize flat/session fees across total kWh for BOTH per-kWh and per-hour pricing
    function calculateEffectiveRate(pricing) {
        if (!pricing) return null;
        const totalKwh = settings.kwSpeed * settings.duration;

        if (pricing.kwh !== null) {
            const totalCost = pricing.session + (pricing.kwh * totalKwh);
            return totalCost / totalKwh;
        }
        if (pricing.hourly !== null) {
            const totalCost = pricing.session + (pricing.hourly * settings.duration);
            return totalCost / totalKwh;
        }
        return null;
    }

    function getStored(id) {
        const raw = localStorage.getItem(STORAGE_KEYS.CACHE + id);
        return raw ? JSON.parse(raw) : null;
    }

    function isStationUnverified(id) {
        const cached = getStored(id);
        return !cached || cached.status === 'CHECK';
    }

    function classify(station) {
        const desc = (station.cost_description || "").toLowerCase();
        if (station.cost === false || /\bfree\b/.test(desc)) {
            return { status: 'PASS', label: '✅ Free', color: '#4caf50' };
        }

        const pricing = parsePricing(desc) ||
            (window._lastScrapedPricing && window._lastScrapedId === String(station.id) ? window._lastScrapedPricing : null);
        const rate = calculateEffectiveRate(pricing);

        if (rate !== null) {
            const pass = rate <= settings.threshold;
            return {
                status: pass ? 'PASS' : 'FAIL',
                label: `${pass ? '✅' : '❌'} $${rate.toFixed(2)}/kWh (${settings.chargerLevel})`,
                color: pass ? '#4caf50' : '#f44336'
            };
        }

        return (station.cost === true)
            ? { status: 'CHECK', label: '⚠️ Unverified Rate', color: '#ff9800' }
            : { status: 'CHECK', label: '❓ Unknown', color: '#9e9e9e' };
    }

    // 3. Gather Pricing Text ONLY from Official Payment Block + Open Station Details Modal
    function findStationDetailsModal() {
        const candidates = document.querySelectorAll('[role="dialog"], .MuiDialog-paper, md-dialog, .md-dialog-container');
        for (const el of candidates) {
            if (/station details/i.test(el.innerText)) {
                return el;
            }
        }
        return null;
    }

    function getOfficialPaymentText() {
        const h2 = document.querySelector('h2');
        if (!h2) return '';
        let el = h2.parentElement;
        while (el && el !== document.body) {
            const txt = el.innerText || '';
            if (/payment|plugs\s*\(/i.test(txt) && !/saved locations|bookmarks/i.test(el.firstElementChild?.innerText || '')) {
                // Slice off everything from Checkins / Photos / Nearby Locations downward
                const cutMatch = txt.search(/\n\s*(?:checkins|photos|nearby locations|location accuracy)\b/i);
                const officialSection = cutMatch !== -1 ? txt.slice(0, cutMatch) : txt;
                // Narrow further to the Payment block if present
                const payStart = officialSection.search(/payment\b/i);
                return payStart !== -1 ? officialSection.slice(payStart) : officialSection;
            }
            el = el.parentElement;
        }
        return '';
    }

    function getCombinedStationText(modalEl) {
        const parts = [];
        const officialPayment = getOfficialPaymentText();
        if (officialPayment) parts.push(officialPayment);

        const modal = modalEl || findStationDetailsModal();
        if (modal) parts.push(modal.innerText);

        return parts.join('\n');
    }

    // 4. Force Recalculation from Combined Sources
    function forceRecalc(modalEl) {
        const id = window.location.pathname.match(/\/location\/(\d+)/)?.[1];
        if (!id) return null;

        const text = getCombinedStationText(modalEl);
        const cleanedText = text.replace(/parking:\s*free/gi, '');
        const isFree = /\bfree\b/i.test(cleanedText);
        const pricing = parsePricing(text);

        let meta;
        if (pricing) {
            window._lastScrapedPricing = pricing;
            window._lastScrapedId = id;
            meta = classify({ id, cost: true });
            localStorage.setItem(STORAGE_KEYS.CACHE + id, JSON.stringify(meta));
        } else if (isFree) {
            meta = { status: 'PASS', label: '✅ Free', color: '#4caf50' };
            localStorage.setItem(STORAGE_KEYS.CACHE + id, JSON.stringify(meta));
        } else {
            meta = { status: 'CHECK', label: '⚠️ Unverified Rate', color: '#ff9800' };
        }

        updateUI();
        return meta;
    }

    // 5. Auto-Calc ONLY If Unverified on Modal Open + Show "Recalc Rate" Button
    function handleStationDetailsModal() {
        const modal = findStationDetailsModal();
        if (!modal) return;

        const id = window.location.pathname.match(/\/location\/(\d+)/)?.[1];

        if (id && !modal.dataset.psChecked && isStationUnverified(id)) {
            modal.dataset.psChecked = 'true';
            const meta = forceRecalc(modal);

            if (!meta || meta.status === 'CHECK') {
                setTimeout(() => {
                    if (document.body.contains(modal) && isStationUnverified(id)) {
                        forceRecalc(modal);
                    }
                }, 350);
            }
        }

        if (modal.querySelector(`#${MODAL_BTN_ID}`)) return;

        const header = Array.from(modal.querySelectorAll('h1, h2, h3, h4, div, span'))
            .find(el => el.children.length === 0 && /station details/i.test(el.textContent.trim()));

        const btn = document.createElement('button');
        btn.id = MODAL_BTN_ID;
        btn.type = 'button';
        btn.textContent = '🔄 Recalc Rate';
        btn.style.cssText = 'margin-left:12px; padding:4px 10px; font-size:12px; font-weight:bold; color:#fff; background:#1976d2; border:none; border-radius:6px; cursor:pointer; vertical-align:middle; box-shadow:0 1px 4px rgba(0,0,0,0.2);';

        btn.onclick = (e) => {
            e.stopPropagation();
            const meta = forceRecalc(modal);
            if (meta) {
                btn.textContent = meta.label;
                btn.style.background = meta.color;
                setTimeout(() => {
                    if (document.body.contains(btn)) {
                        btn.textContent = '🔄 Recalc Rate';
                        btn.style.background = '#1976d2';
                    }
                }, 2500);
            }
        };

        if (header && header.parentElement) {
            header.parentElement.appendChild(btn);
        } else {
            modal.prepend(btn);
        }
    }

    // 6. Settings UI Panel (Plugshare helper + Hamburger / X Collapse + What's New)
    function injectSettingsUI() {
        if (document.getElementById('ps-settings-panel')) return;
        const panel = document.createElement('div');
        panel.id = 'ps-settings-panel';
        panel.style.cssText = 'position:fixed; bottom:20px; left:20px; z-index:9999; background:white; color:#222; border:1px solid #ccc; padding:8px 10px; border-radius:8px; box-shadow:0 2px 10px rgba(0,0,0,0.2); font-family:sans-serif; font-size:12px; user-select:none; min-width:210px; max-width:260px;';
        panel.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; font-weight:bold;">
                <span>🔌 Plugshare helper v${VERSION}</span>
                <button id="ps-toggle-btn" title="Toggle Settings" style="background:none; border:1px solid #ddd; border-radius:4px; cursor:pointer; font-size:14px; line-height:1; padding:2px 6px; color:#333;">
                    ${settings.collapsed ? '☰' : '✕'}
                </button>
            </div>
            <div id="ps-settings-body" style="display:${settings.collapsed ? 'none' : 'block'}; margin-top:8px; padding-top:8px; border-top:1px solid #eee; line-height:1.9;">
                <label style="display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer;">
                    <span>ChargePoint account:</span>
                    <input type="checkbox" id="set-cp-account" ${settings.cpAccount ? 'checked' : ''} style="cursor:pointer;">
                </label>
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin:2px 0;">
                    <span>Charger level:</span>
                    <div id="set-level-group" style="display:inline-flex; border:1px solid #ccc; border-radius:4px; overflow:hidden;">
                        <button type="button" data-level="L2" style="padding:2px 8px; font-size:11px; font-weight:bold; border:none; cursor:pointer; background:${settings.chargerLevel === 'L2' ? '#1976d2' : '#f5f5f5'}; color:${settings.chargerLevel === 'L2' ? '#fff' : '#333'};">L2</button>
                        <button type="button" data-level="DC" style="padding:2px 8px; font-size:11px; font-weight:bold; border:none; cursor:pointer; background:${settings.chargerLevel === 'DC' ? '#1976d2' : '#f5f5f5'}; color:${settings.chargerLevel === 'DC' ? '#fff' : '#333'};">DC</button>
                    </div>
                </div>
                <label style="display:flex; justify-content:space-between; gap:8px;">
                    <span>Threshold ($/kWh):</span>
                    <input type="number" step="0.01" id="set-threshold" value="${settings.threshold}" style="width:55px">
                </label>
                <label style="display:flex; justify-content:space-between; gap:8px;">
                    <span>Charger kW:</span>
                    <input type="number" step="0.1" id="set-kw" value="${settings.kwSpeed}" style="width:55px">
                </label>
                <label style="display:flex; justify-content:space-between; gap:8px;">
                    <span>Duration (hrs):</span>
                    <input type="number" step="0.5" id="set-dur" value="${settings.duration}" style="width:55px">
                </label>
                <div style="margin-top:6px; padding-top:6px; border-top:1px solid #eee;">
                    <button type="button" id="ps-whats-new-btn" style="background:none; border:none; padding:0; color:#1976d2; font-size:11px; cursor:pointer; text-decoration:underline;">
                        What's new in v${VERSION}
                    </button>
                    <ul id="ps-whats-new-list" style="display:none; margin:6px 0 0 0; padding-left:16px; font-size:11px; color:#555; line-height:1.4;">
                        ${WHAT_IS_NEW.map(item => `<li style="margin-bottom:4px;">${item}</li>`).join('')}
                    </ul>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        const toggleBtn = document.getElementById('ps-toggle-btn');
        const bodyEl = document.getElementById('ps-settings-body');

        toggleBtn.onclick = () => {
            settings.collapsed = !settings.collapsed;
            bodyEl.style.display = settings.collapsed ? 'none' : 'block';
            toggleBtn.textContent = settings.collapsed ? '☰' : '✕';
            saveSettings();
        };

        const whatsNewBtn = document.getElementById('ps-whats-new-btn');
        const whatsNewList = document.getElementById('ps-whats-new-list');
        whatsNewBtn.onclick = () => {
            whatsNewList.style.display = whatsNewList.style.display === 'none' ? 'block' : 'none';
        };

        const onSettingChange = () => {
            saveSettings();
            clearRateCache();
            forceRecalc();
        };

        const cpCheckbox = document.getElementById('set-cp-account');
        cpCheckbox.onchange = () => {
            settings.cpAccount = cpCheckbox.checked;
            onSettingChange();
        };

        const levelBtns = panel.querySelectorAll('#set-level-group button');
        levelBtns.forEach(btn => {
            btn.onclick = () => {
                settings.chargerLevel = btn.dataset.level;
                levelBtns.forEach(b => {
                    const active = b.dataset.level === settings.chargerLevel;
                    b.style.background = active ? '#1976d2' : '#f5f5f5';
                    b.style.color = active ? '#fff' : '#333';
                });
                onSettingChange();
            };
        });

        panel.querySelectorAll('input[type="number"]').forEach(input => {
            input.onchange = () => {
                settings.threshold = parseFloat(document.getElementById('set-threshold').value);
                settings.kwSpeed = parseFloat(document.getElementById('set-kw').value);
                settings.duration = parseFloat(document.getElementById('set-dur').value);
                onSettingChange();
            };
        });
    }

    function scrapeCurrentPage(id) {
        const text = getCombinedStationText();
        const pricing = parsePricing(text);
        if (pricing) {
            window._lastScrapedPricing = pricing;
            window._lastScrapedId = id;
            const meta = classify({ id, cost: true });
            localStorage.setItem(STORAGE_KEYS.CACHE + id, JSON.stringify(meta));
            return meta;
        }
        return null;
    }

    function updateUI() {
        const id = window.location.pathname.match(/\/location\/(\d+)/)?.[1];
        const titleContainer = document.querySelector('.locationView .display-title') || document.querySelector('h2');
        if (!id || !titleContainer) return;

        const cached = getStored(id);
        const validCached = (cached && cached.status !== 'CHECK') ? cached : null;
        const meta = validCached || scrapeCurrentPage(id) || cached || classify({ id, cost: true });
        const nextText = meta.label;

        let badge = titleContainer.querySelector(`[${ATTR}]`);
        let recalcBtn = titleContainer.querySelector(`#${BADGE_RECALC_ID}`);

        if (badge && badge.innerText === nextText && badge.dataset.color === meta.color && recalcBtn) {
            return;
        }

        if (!badge) {
            badge = document.createElement('span');
            badge.setAttribute(ATTR, "true");
            badge.style.cssText = 'font-size:11px; padding:4px 10px; border-radius:12px; display:inline-block; margin-left:10px; color:white; font-weight:bold; vertical-align:middle;';
            titleContainer.appendChild(badge);
        }
        badge.innerText = nextText;
        badge.style.backgroundColor = meta.color;
        badge.dataset.color = meta.color;

        if (!recalcBtn) {
            recalcBtn = document.createElement('button');
            recalcBtn.id = BADGE_RECALC_ID;
            recalcBtn.type = 'button';
            recalcBtn.title = 'Recalculate Rate';
            recalcBtn.textContent = '🔄';
            recalcBtn.style.cssText = 'margin-left:6px; padding:2px 6px; font-size:11px; line-height:1.2; background:rgba(255,255,255,0.2); color:white; border:1px solid rgba(255,255,255,0.4); border-radius:10px; cursor:pointer; vertical-align:middle;';
            recalcBtn.onclick = (e) => {
                e.stopPropagation();
                localStorage.removeItem(STORAGE_KEYS.CACHE + id);
                forceRecalc();
                recalcBtn.textContent = '✓';
                setTimeout(() => {
                    if (document.body.contains(recalcBtn)) recalcBtn.textContent = '🔄';
                }, 1000);
            };
            titleContainer.appendChild(recalcBtn);
        }
    }

    // 7. Debounced Observer & Safe Fetch Interceptor
    if (window.__psRateObserver) window.__psRateObserver.disconnect();

    let debounceTimer = null;
    window.__psRateObserver = new MutationObserver(() => {
        if (debounceTimer) return;
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            injectSettingsUI();
            handleStationDetailsModal();
            updateUI();
        }, 250);
    });

    if (!window.__psFetchPatched) {
        window.__psFetchPatched = true;
        const _fetch = window.fetch;
        window.fetch = async (...args) => {
            const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
            const res = await _fetch(...args);
            if (url.includes('/locations')) {
                try {
                    const clone = res.clone();
                    const json = await clone.json();
                    if (Array.isArray(json)) {
                        const filtered = json.filter(loc => {
                            const stored = getStored(loc.id);
                            if (stored && stored.status === 'FAIL') return false;
                            return classify(loc).status !== 'FAIL';
                        });
                        return new Response(JSON.stringify(filtered), {
                            status: res.status,
                            statusText: res.statusText,
                            headers: res.headers
                        });
                    }
                } catch (err) {}
            }
            return res;
        };
    }

    injectSettingsUI();
    handleStationDetailsModal();
    updateUI();
    window.__psRateObserver.observe(document.body, { childList: true, subtree: true });
    console.log(`Plugshare helper v${VERSION}: Active.`);
})();
