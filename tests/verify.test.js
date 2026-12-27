'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SMARTPARK_HTML = fs.readFileSync(path.join(ROOT, 'SmartPark.html'), 'utf8');
const PPT_HTML = fs.readFileSync(path.join(ROOT, 'SmartPark-PPT.html'), 'utf8');

function extractInlineScripts(html) {
    return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
}

function createClassList() {
    const classes = new Set();
    return {
        add(...names) { names.forEach(n => classes.add(n)); },
        remove(...names) { names.forEach(n => classes.delete(n)); },
        toggle(name, force) {
            if (force === undefined) {
                if (classes.has(name)) {
                    classes.delete(name);
                    return false;
                }
                classes.add(name);
                return true;
            }
            if (force) {
                classes.add(name);
                return true;
            }
            classes.delete(name);
            return false;
        },
        contains(name) { return classes.has(name); },
        toArray() { return [...classes]; }
    };
}

class FakeElement {
    constructor(tagName = 'div', id = '') {
        this.tagName = tagName.toUpperCase();
        this.id = id;
        this.className = '';
        this.classList = createClassList();
        this.attributes = new Map();
        this.listeners = new Map();
        this.children = [];
        this.style = {};
        this.value = '';
        this.min = '';
        this.disabled = false;
        this.hidden = false;
        this.isContentEditable = false;
        this._textContent = '';
        this.focused = false;
        this.scrollCalls = [];
    }

    get textContent() {
        if (this.children.length === 0) {
            return this._textContent;
        }
        return this._textContent + this.children.map(c => c.textContent).join('');
    }

    set textContent(val) {
        this._textContent = String(val ?? '');
        this.children = [];
    }

    get innerHTML() {
        return this._innerHTML || '';
    }

    set innerHTML(val) {
        throw new Error('Unexpected innerHTML assignment: ' + val);
    }

    setAttribute(name, value) {
        this.attributes.set(name, String(value));
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
        this.attributes.delete(name);
    }

    appendChild(child) {
        this.children.push(child);
        return child;
    }

    addEventListener(type, fn) {
        if (!this.listeners.has(type)) {
            this.listeners.set(type, []);
        }
        this.listeners.get(type).push(fn);
    }

    dispatchEvent(event) {
        event.target = event.target || this;
        event.preventDefault = event.preventDefault || (() => { event.defaultPrevented = true; });
        const handlers = this.listeners.get(event.type) || [];
        for (const fn of handlers) {
            fn(event);
        }
    }

    click() {
        this.dispatchEvent({ type: 'click' });
    }

    focus() {
        this.focused = true;
    }

    scrollIntoView(options) {
        this.scrollCalls.push(options);
    }

    reset() {
        this.value = '';
    }
}

function createMockDate(fixedNow) {
    const RealDate = Date;
    const fixedTime = fixedNow.getTime();
    class MockDate extends RealDate {
        constructor(...args) {
            if (args.length === 0) {
                super(fixedTime);
            } else {
                super(...args);
            }
        }
        static now() {
            return fixedTime;
        }
        static [Symbol.hasInstance](instance) {
            return instance instanceof RealDate;
        }
    }
    return MockDate;
}

function loadSmartParkSandbox(options = {}) {
    const elements = new Map();
    const ids = [
        'searchForm', 'location', 'date', 'entryTime', 'exitTime', 'maxPrice', 'priceValue',
        'amenityChips', 'currentTime', 'statusMessage', 'resultCount', 'sortDistanceBtn',
        'sortPriceBtn', 'parkingResults', 'bookingPanel', 'bookingHeading', 'bookingError',
        'bookingForm', 'bookingSpot', 'vehicleNo', 'bookingName', 'bookingPhone',
        'summaryEntry', 'summaryExit', 'summaryDuration', 'summaryBilled', 'summaryRate', 'summaryTotal',
        'dailyRateHint', 'cancelBookingBtn'
    ];
    for (const id of ids) {
        elements.set(id, new FakeElement('div', id));
    }
    elements.get('maxPrice').value = '500';
    elements.get('location').value = '';
    elements.get('bookingForm').reset = function() {
        elements.get('vehicleNo').value = '';
        elements.get('bookingName').value = '';
        elements.get('bookingPhone').value = '';
    };

    const docListeners = new Map();
    const winListeners = new Map();
    const clearedIntervals = [];
    let nextIntervalId = 1;

    const document = {
        getElementById(id) {
            if (!elements.has(id)) {
                throw new Error('Missing element id: ' + id);
            }
            return elements.get(id);
        },
        createElement(tag) { return new FakeElement(tag); },
        createTextNode(text) {
            const node = new FakeElement('#text');
            node._textContent = String(text ?? '');
            return node;
        },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatchEvent(type) {
            for (const fn of docListeners.get(type) || []) fn({ type });
        }
    };

    const windowObj = {
        addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        },
        dispatchEvent(type) {
            for (const fn of winListeners.get(type) || []) fn({ type });
        },
        matchMedia() {
            return { matches: Boolean(options.reducedMotion) };
        }
    };

    const alerts = [];
    const SandboxDate = options.now instanceof Date ? createMockDate(options.now) : Date;
    const context = {
        document,
        window: windowObj,
        console,
        crypto: options.crypto,
        Date: SandboxDate,
        Math,
        Number,
        String,
        Array,
        Object,
        RegExp,
        Infinity,
        parseInt,
        alert(msg) { alerts.push(msg); },
        setInterval() { return nextIntervalId++; },
        clearInterval(id) { clearedIntervals.push(id); }
    };

    vm.createContext(context);
    const scripts = extractInlineScripts(SMARTPARK_HTML);
    assert.equal(scripts.length, 1);
    vm.runInContext(scripts[0], context, { filename: 'SmartPark.html' });
    document.dispatchEvent('DOMContentLoaded');

    return { context, elements, document, windowObj, alerts, clearedIntervals };
}

function loadPptSandbox(slideCount = 15) {
    const slides = Array.from({ length: slideCount }, (_, idx) => {
        const slide = new FakeElement('section');
        if (idx === 0) slide.classList.add('active');
        return slide;
    });
    const currentSlideEl = new FakeElement('span', 'currentSlide');
    const totalSlidesEl = new FakeElement('span', 'totalSlides');
    const prevBtn = new FakeElement('button', 'prevSlideBtn');
    const nextBtn = new FakeElement('button', 'nextSlideBtn');

    const map = new Map([
        ['currentSlide', currentSlideEl],
        ['totalSlides', totalSlidesEl],
        ['prevSlideBtn', prevBtn],
        ['nextSlideBtn', nextBtn]
    ]);
    const docListeners = new Map();

    const document = {
        body: new FakeElement('body'),
        querySelectorAll(selector) {
            return selector === '.slide' ? slides : [];
        },
        getElementById(id) {
            if (!map.has(id)) throw new Error('Missing id: ' + id);
            return map.get(id);
        },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatchKey(key, extra = {}) {
            const event = {
                key,
                altKey: false,
                ctrlKey: false,
                metaKey: false,
                target: document.body,
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; },
                ...extra
            };
            for (const fn of docListeners.get('keydown') || []) fn(event);
            return event;
        }
    };

    const context = { document, Number, Math, String, Array, Boolean };
    vm.createContext(context);
    const scripts = extractInlineScripts(PPT_HTML);
    assert.equal(scripts.length, 1);
    vm.runInContext(scripts[0], context, { filename: 'SmartPark-PPT.html' });

    return { context, slides, currentSlideEl, totalSlidesEl, prevBtn, nextBtn, document };
}

test('inline scripts parse cleanly with vm.Script', () => {
    for (const [name, html] of [['SmartPark.html', SMARTPARK_HTML], ['SmartPark-PPT.html', PPT_HTML]]) {
        const scripts = extractInlineScripts(html);
        assert.ok(scripts.length > 0, `${name} should contain inline script`);
        scripts.forEach((src, i) => {
            assert.doesNotThrow(() => new vm.Script(src, { filename: `${name}[${i}]` }));
        });
    }
});

test('SmartPark HTML markup satisfies key accessibility and security checks', () => {
    assert.doesNotMatch(SMARTPARK_HTML, /\son(?:click|change|input|submit)\s*=/i);
    assert.match(SMARTPARK_HTML, /<main\b/i);
    assert.match(SMARTPARK_HTML, /id="parkingResults"\s+class="parking-grid"/);
    assert.equal((SMARTPARK_HTML.match(/<h1\b/gi) || []).length, 1);

    const ids = [...SMARTPARK_HTML.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'Duplicate IDs found in SmartPark.html');

    const labelFors = new Set([...SMARTPARK_HTML.matchAll(/<label\b[^>]*\bfor="([^"]+)"/gi)].map(m => m[1]));
    for (const match of SMARTPARK_HTML.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/gi)) {
        assert.ok(labelFors.has(match[1]), `Missing <label for="${match[1]}">`);
    }

    for (const link of SMARTPARK_HTML.matchAll(/<a\b[^>]*target="_blank"[^>]*>/gi)) {
        assert.match(link[0], /rel="[^"]*noopener[^"]*"/i);
    }
});

test('SmartPark-PPT HTML markup satisfies heading hierarchy and accessibility checks', () => {
    assert.doesNotMatch(PPT_HTML, /\son(?:click|change|input|submit)\s*=/i);
    assert.match(PPT_HTML, /<main\b/i);
    assert.match(PPT_HTML, /<nav\b[^>]*aria-label="Slide controls"/i);
    assert.equal((PPT_HTML.match(/<h1\b/gi) || []).length, 1);
    assert.doesNotMatch(PPT_HTML, /smartpark\.local/i);

    const ids = [...PPT_HTML.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'Duplicate IDs found in SmartPark-PPT.html');

    const headings = [...PPT_HTML.matchAll(/<h([1-6])\b/gi)].map(m => Number(m[1]));
    for (let i = 1; i < headings.length; i++) {
        assert.ok(headings[i] <= headings[i - 1] + 1, `Skipped heading level h${headings[i - 1]} -> h${headings[i]}`);
    }
});

test('SmartPark date and time defaults stay valid same-day across midnight boundary', () => {
    const { context, elements, clearedIntervals, windowObj } = loadSmartParkSandbox();

    const localDate = context.formatLocalDate(new Date(2026, 0, 5, 0, 30));
    assert.equal(localDate, '2026-01-05');

    const morning = context.getDefaultTimes(new Date(2026, 0, 5, 10, 15));
    assert.equal(morning.entryTime, '10:15');
    assert.equal(morning.exitTime, '12:15');

    const lateNight = context.getDefaultTimes(new Date(2026, 0, 5, 22, 30));
    assert.equal(lateNight.entryTime, '22:30');
    assert.equal(lateNight.exitTime, '23:59');

    const almostMidnight = context.getDefaultTimes(new Date(2026, 0, 5, 23, 55));
    assert.equal(almostMidnight.entryTime, '23:55');
    assert.equal(almostMidnight.exitTime, '23:59');
    assert.ok(context.calculateDurationMinutes(almostMidnight.entryTime, almostMidnight.exitTime) > 0);

    assert.equal(elements.get('date').min, elements.get('date').value);
    windowObj.dispatchEvent('beforeunload');
    assert.equal(clearedIntervals.length, 1);
});

test('SmartPark duration and fee calculations reject invalid, zero, and negative ranges', () => {
    const { context } = loadSmartParkSandbox();

    assert.equal(context.calculateHours('10:00', '12:00'), 2);
    assert.equal(context.calculateCost('10:00', '12:00', 50), 100);
    assert.equal(context.calculateCost('10:00', '10:01', 50), 50);
    assert.equal(context.calculateCost('10:00', '11:01', 50), 100);

    // Invalid, equal, reversed, malformed
    assert.equal(context.calculateHours('14:00', '12:00'), null);
    assert.equal(context.calculateCost('14:00', '12:00', 50), null);
    assert.equal(context.calculateCost('10:00', '10:00', 50), null);
    assert.equal(context.calculateCost('', '12:00', 50), null);
    assert.equal(context.calculateCost('25:00', '26:00', 50), null);
    assert.equal(context.calculateCost('10:00', '12:00', -10), null);
    assert.equal(context.calculateCost('10:00', '12:00', Number.NaN), null);
});

test('SmartPark search trims input, filters amenities, sorts results, and uses button chips', () => {
    const { elements, context } = loadSmartParkSandbox();
    const chips = elements.get('amenityChips').children;
    assert.equal(chips.length, 5);
    assert.equal(chips[0].tagName, 'BUTTON');
    assert.equal(chips[0].getAttribute('aria-pressed'), 'false');

    elements.get('location').value = '  downtown  ';
    context.searchParking();
    assert.equal(elements.get('parkingResults').children.length, 1);
    assert.equal(elements.get('resultCount').textContent, 'Found 1 parking location');

    elements.get('location').value = '';
    elements.get('maxPrice').value = '40';
    elements.get('maxPrice').dispatchEvent({ type: 'input' });
    assert.equal(elements.get('priceValue').textContent, '₹40/hr');
    context.searchParking();
    assert.equal(elements.get('parkingResults').children.length, 2);

    // Sort by price ascending: Mall (35) before Central (40)
    elements.get('sortPriceBtn').click();
    assert.equal(elements.get('sortPriceBtn').getAttribute('aria-pressed'), 'true');
    assert.equal(elements.get('sortDistanceBtn').getAttribute('aria-pressed'), 'false');
    const priceTitles = elements.get('parkingResults').children.map(card => card.children[0].children[0].textContent);
    assert.deepEqual(priceTitles, ['Mall Parking Complex', 'Central Commercial Hub']);

    // Sort by distance ascending: Central (0.8) before Mall (1.5)
    elements.get('sortDistanceBtn').click();
    assert.equal(elements.get('sortDistanceBtn').getAttribute('aria-pressed'), 'true');
    const distTitles = elements.get('parkingResults').children.map(card => card.children[0].children[0].textContent);
    assert.deepEqual(distTitles, ['Central Commercial Hub', 'Mall Parking Complex']);

    // Sort ignores invalid criteria
    context.sortBy('invalid');
    assert.equal(elements.get('sortDistanceBtn').getAttribute('aria-pressed'), 'true');

    // Toggle EV Charging chip (id 2) with maxPrice 500
    elements.get('maxPrice').value = '500';
    chips[1].click();
    assert.equal(chips[1].getAttribute('aria-pressed'), 'true');
    context.searchParking();
    const evTitles = elements.get('parkingResults').children.map(card => card.children[0].children[0].textContent);
    assert.deepEqual(evTitles, ['Downtown Plaza Parking', 'Business District Garage']);
});

test('SmartPark avoids XSS, handles zero totalSpaces, and disables full lots', () => {
    const { context, elements } = loadSmartParkSandbox();
    vm.runInContext(`
        parkingLots.push({
            id: 99,
            name: '<img src=x onerror=alert(1)>Lot',
            location: 'Test <b>Area</b>',
            distance: 9.9,
            hourlyRate: 30,
            dailyRate: 200,
            totalSpaces: 0,
            availableSpaces: 0,
            amenities: ['<script>bad()</script>'],
            rating: 4.0
        });
    `, context);

    elements.get('location').value = 'onerror';
    context.searchParking();
    const cards = elements.get('parkingResults').children;
    assert.equal(cards.length, 1);
    assert.equal(cards[0].children[0].children[0].textContent, '<img src=x onerror=alert(1)>Lot');
    const bookBtn = cards[0].children[1].children[4].children[0];
    assert.equal(bookBtn.textContent, 'Full');
    assert.equal(bookBtn.disabled, true);
});

test('SmartPark booking validates fields, updates live summary, prevents overlap, and decrements spaces', () => {
    const fixedNow = new Date(2026, 5, 15, 8, 30);
    const { context, elements, alerts } = loadSmartParkSandbox({ reducedMotion: true, now: fixedNow });
    const today = context.formatLocalDate(fixedNow);

    // Confirming with no lot selected shows inline error instead of throwing
    context.confirmBooking();
    assert.equal(elements.get('bookingError').classList.contains('visible'), true);
    assert.equal(alerts.length, 0);

    // Start booking Downtown Plaza Parking (id 1, hourlyRate 50, dailyRate 400, availableSpaces 45)
    elements.get('date').value = today;
    elements.get('entryTime').value = '10:00';
    elements.get('exitTime').value = '20:00';
    context.initiateBooking(1);
    assert.equal(elements.get('summaryTotal').textContent, '₹500');
    assert.equal(elements.get('dailyRateHint').hidden, false);
    assert.equal(elements.get('bookingPanel').scrollCalls[0].behavior, 'auto');

    // Invalid exit time clears stale summary
    elements.get('exitTime').value = '09:00';
    elements.get('exitTime').dispatchEvent({ type: 'input' });
    assert.equal(elements.get('summaryTotal').textContent, '₹0');
    assert.equal(elements.get('summaryDuration').textContent, '---');

    // Whitespace-only fields rejected
    elements.get('exitTime').value = '12:00';
    elements.get('exitTime').dispatchEvent({ type: 'input' });
    elements.get('vehicleNo').value = '   ';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /vehicle/i);

    // Invalid phone rejected
    elements.get('vehicleNo').value = 'DL-01-AB-1234';
    elements.get('bookingPhone').value = '123';
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /phone/i);

    // Past date rejected
    elements.get('date').value = '2020-01-01';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /past/i);

    // Valid booking succeeds and decrements availability from 45 -> 44
    elements.get('date').value = today;
    context.confirmBooking();
    assert.equal(elements.get('bookingPanel').classList.contains('active'), false);
    assert.match(elements.get('statusMessage').textContent, /Booking confirmed/);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);
    assert.equal(alerts.length, 0);

    // Duplicate/overlapping booking for same normalized vehicle + lot + date is blocked
    context.initiateBooking(1);
    elements.get('date').value = today;
    elements.get('entryTime').value = '11:00';
    elements.get('exitTime').value = '13:00';
    elements.get('vehicleNo').value = 'dl-01-ab-1234';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /overlapping/i);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);

    // Cancel closes booking panel and resets active selection
    elements.get('cancelBookingBtn').click();
    assert.equal(elements.get('bookingPanel').classList.contains('active'), false);
    assert.equal(elements.get('bookingSpot').value, '');
    assert.equal(vm.runInContext('currentBooking', context), null);
});

test('SmartPark compares plate numbers without formatting and still allows consecutive slots', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 5, 15, 8) });
    function book(plate, start = '10:00', end = '11:00') {
        context.initiateBooking(1);
        const fields = {
            date: '2026-06-15', entryTime: start, exitTime: end,
            vehicleNo: plate, bookingName: 'Test User', bookingPhone: '5550100'
        };
        for (const [id, value] of Object.entries(fields)) elements.get(id).value = value;
        context.confirmBooking();
    }

    book('DL-01-AB-1234');
    for (const plate of ['DL01AB1234', 'dl 01 ab 1234', 'DL 01-AB 1234']) {
        book(plate);
        assert.match(elements.get('bookingError').textContent, /overlapping/i);
    }
    assert.equal(vm.runInContext('bookings.length', context), 1);
    assert.equal(vm.runInContext('bookings[0].vehicle', context), 'DL-01-AB-1234');
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);
    book('DL01AB1234', '11:00', '12:00');
    assert.equal(vm.runInContext('bookings.length', context), 2);
    book('A--');
    assert.match(elements.get('bookingError').textContent, /vehicle number/i);
    assert.equal(vm.runInContext('bookings.length', context), 2);
});

test('SmartPark reuses the same capacity on 46 separate dates', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 5, 15, 8) });
    for (let day = 0; day < 46; day++) {
        elements.get('date').value = context.formatLocalDate(new Date(2026, 5, 15 + day));
        elements.get('entryTime').value = '10:00';
        elements.get('exitTime').value = '11:00';
        context.initiateBooking(1);
        elements.get('vehicleNo').value = 'DL-01-AB-1234';
        elements.get('bookingName').value = 'Test User';
        elements.get('bookingPhone').value = '5550100';
        context.confirmBooking();
        assert.equal(vm.runInContext('bookings.length', context), day + 1);
    }
    assert.equal(vm.runInContext('parkingLots[0].availableSpaces', context), 45);
});

test('SmartPark accounts for concurrent bookings and rechecks changed dates and times', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 5, 15, 8) });
    vm.runInContext('parkingLots[0].availableSpaces = 2', context);
    function select(start, end) {
        elements.get('entryTime').value = start;
        elements.get('exitTime').value = end;
        elements.get('exitTime').dispatchEvent({ type: 'input' });
    }
    function book(plate) {
        context.initiateBooking(1);
        elements.get('vehicleNo').value = plate;
        elements.get('bookingName').value = 'Test User';
        elements.get('bookingPhone').value = '5550100';
        context.confirmBooking();
    }
    const button = () => elements.get('parkingResults').children[0].children[1].children[4].children[0];
    select('10:00', '11:00');
    book('ABC1');
    select('11:00', '12:00');
    book('ABC2');
    // Only one of these two bookings is active at any given minute.
    select('10:30', '11:30');
    assert.equal(button().disabled, false);
    book('ABC3');
    assert.equal(vm.runInContext('bookings.length', context), 3);
    assert.equal(button().disabled, true);
    assert.equal(button().textContent, 'Full');
    elements.get('date').value = '2026-06-16';
    elements.get('date').dispatchEvent({ type: 'change' });
    assert.equal(button().disabled, false);
    context.initiateBooking(1);
    elements.get('date').value = '2026-06-15';
    elements.get('date').dispatchEvent({ type: 'input' });
    elements.get('vehicleNo').value = 'ABC4';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '5550100';
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /full/i);
    assert.equal(vm.runInContext('bookings.length', context), 3);
    select('12:00', '13:00');
    assert.equal(button().disabled, false);
    context.confirmBooking();
    assert.equal(vm.runInContext('bookings.length', context), 4);
});

test('SmartPark separates exact time parked from hours charged, including partial hours', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 5, 15, 8) });
    elements.get('entryTime').value = '10:00';
    elements.get('exitTime').value = '10:01';
    context.initiateBooking(1);
    for (const [exit, duration, billed, total] of [
        ['10:01', '1 min', '1 hour', '₹50'],
        ['10:59', '59 min', '1 hour', '₹50'],
        ['11:00', '1 hr', '1 hour', '₹50'],
        ['11:01', '1 hr 1 min', '2 hours', '₹100'],
        ['12:30', '2 hr 30 min', '3 hours', '₹150'],
        ['10:00', '---', '---', '₹0'],
    ]) {
        elements.get('exitTime').value = exit;
        elements.get('exitTime').dispatchEvent({ type: 'input' });
        assert.equal(elements.get('summaryDuration').textContent, duration);
        assert.equal(elements.get('summaryBilled').textContent, billed);
        assert.equal(elements.get('summaryTotal').textContent, total);
    }
});

test('SmartPark rejects same-day ended slots and allows active, future-today, and tomorrow slots', () => {
    const fixedNow = new Date(2026, 5, 15, 14, 0);
    const { context, elements } = loadSmartParkSandbox({ now: fixedNow });
    const today = '2026-06-15';
    const tomorrow = '2026-06-16';

    // Already-ended slot today (08:00-09:00 at 14:00) clears summary and is rejected
    elements.get('date').value = today;
    elements.get('entryTime').value = '08:00';
    elements.get('exitTime').value = '09:00';
    context.initiateBooking(1);
    assert.equal(elements.get('summaryDuration').textContent, '---');
    assert.equal(elements.get('summaryTotal').textContent, '₹0');
    assert.equal(elements.get('dailyRateHint').hidden, true);
    assert.equal(elements.get('bookingError').classList.contains('visible'), true);
    assert.match(elements.get('bookingError').textContent, /already ended today/i);

    elements.get('vehicleNo').value = 'DL-01-AB-1234';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '9876543210';
    elements.get('exitTime').focused = false;
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /already ended today/i);
    assert.equal(elements.get('exitTime').focused, true);
    assert.equal(elements.get('exitTime').getAttribute('aria-invalid'), 'true');
    assert.equal(vm.runInContext('parkingLots[0].availableSpaces', context), 45);
    assert.equal(elements.get('bookingPanel').classList.contains('active'), true);

    // Slot ending at exact current minute (13:00-14:00 at 14:00, exitMinutes === nowMinutes) is rejected
    elements.get('entryTime').value = '13:00';
    elements.get('exitTime').value = '14:00';
    elements.get('exitTime').dispatchEvent({ type: 'input' });
    assert.equal(elements.get('summaryDuration').textContent, '---');
    assert.equal(elements.get('summaryTotal').textContent, '₹0');
    assert.match(elements.get('bookingError').textContent, /already ended today/i);

    elements.get('exitTime').focused = false;
    context.confirmBooking();
    assert.match(elements.get('bookingError').textContent, /already ended today/i);
    assert.equal(elements.get('exitTime').focused, true);
    assert.equal(elements.get('exitTime').getAttribute('aria-invalid'), 'true');
    assert.equal(vm.runInContext('parkingLots[0].availableSpaces', context), 45);

    // Active slot still ending later today (13:00-14:01 at 14:00, exitMinutes > nowMinutes) is accepted
    elements.get('exitTime').value = '14:01';
    elements.get('exitTime').dispatchEvent({ type: 'input' });
    assert.equal(elements.get('bookingError').classList.contains('visible'), false);
    assert.equal(elements.get('summaryDuration').textContent, '1 hr 1 min');
    assert.equal(elements.get('summaryTotal').textContent, '₹100');
    context.confirmBooking();
    assert.equal(elements.get('bookingPanel').classList.contains('active'), false);
    assert.match(elements.get('statusMessage').textContent, /Booking confirmed/);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);

    // Future slot later today (15:00-17:00 at 14:00) is accepted
    elements.get('date').value = today;
    elements.get('entryTime').value = '15:00';
    elements.get('exitTime').value = '17:00';
    context.initiateBooking(1);
    assert.equal(elements.get('bookingError').classList.contains('visible'), false);
    assert.equal(elements.get('summaryTotal').textContent, '₹100');
    elements.get('vehicleNo').value = 'DL-01-CD-5678';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('statusMessage').textContent, /Booking confirmed/);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);
    assert.equal(vm.runInContext('bookings.length', context), 2);

    // Earlier clock time on a future date (tomorrow 08:00-09:00 at 14:00) is accepted
    elements.get('date').value = tomorrow;
    elements.get('entryTime').value = '08:00';
    elements.get('exitTime').value = '09:00';
    context.initiateBooking(1);
    assert.equal(elements.get('bookingError').classList.contains('visible'), false);
    assert.equal(elements.get('summaryDuration').textContent, '1 hr');
    assert.equal(elements.get('summaryTotal').textContent, '₹50');
    elements.get('vehicleNo').value = 'DL-01-EF-9012';
    elements.get('bookingName').value = 'Test User';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('statusMessage').textContent, /Booking confirmed/);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);
    assert.equal(vm.runInContext('bookings.length', context), 3);
});

test('SmartPark never backdates entry to create a minimum stay', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 11, 31, 23, 58) });
    for (let minute = 0; minute < 1439; minute++) {
        const defaults = context.getDefaultTimes(new Date(2026, 11, 31, 0, minute));
        assert.equal(defaults.date, '2026-12-31');
        assert.equal(context.parseTimeToMinutes(defaults.entryTime), minute);
        assert.equal(context.parseTimeToMinutes(defaults.exitTime), Math.min(minute + 120, 1439));
    }
    context.initiateBooking(1);
    assert.equal(elements.get('summaryDuration').textContent, '1 min');
    assert.equal(elements.get('summaryBilled').textContent, '1 hour');
});

test('SmartPark validates phone punctuation as well as digit count before recording a booking', () => {
    const { context, elements } = loadSmartParkSandbox({ now: new Date(2026, 11, 27, 10) });
    let count = 0;
    function book(phone) {
        context.initiateBooking(1);
        elements.get('bookingName').value = 'Test User';
        elements.get('vehicleNo').value = 'TEST' + count;
        elements.get('bookingPhone').value = phone;
        context.confirmBooking();
        return vm.runInContext('bookings.length', context);
    }
    for (const phone of ['12++34++567', '++1234567', '123+4567', '1234567+', '(1234567',
                         '12..34-567', '123456', '+1234567890123456', '555 ABC 0100']) {
        assert.equal(book(phone), 0, phone);
        assert.match(elements.get('bookingError').textContent, /phone/i);
    }
    for (const phone of ['5550100', '(555) 123-4567', '+91 98765 43210', '+1 (555) 123-4567',
                         '555.123.4567', '+123456789012345']) {
        assert.equal(book(phone), ++count, phone);
    }
});

test('SmartPark default schedule rolls over cleanly to tomorrow at 23:59', () => {
    const at2359 = new Date(2026, 0, 5, 23, 59);
    const { context, elements } = loadSmartParkSandbox({ now: at2359 });

    assert.equal(elements.get('date').value, '2026-01-06');
    assert.equal(elements.get('date').min, '2026-01-06');
    assert.equal(elements.get('entryTime').value, '09:00');
    assert.equal(elements.get('exitTime').value, '11:00');

    // Booking with the rolled-over defaults succeeds immediately
    context.initiateBooking(1);
    assert.equal(elements.get('bookingError').classList.contains('visible'), false);
    assert.equal(elements.get('summaryDuration').textContent, '2 hr');
    assert.equal(elements.get('summaryTotal').textContent, '₹100');
    elements.get('vehicleNo').value = 'MH-01-ZZ-9999';
    elements.get('bookingName').value = 'Late Night User';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    assert.match(elements.get('statusMessage').textContent, /Booking confirmed/);
    assert.equal(vm.runInContext('availableForSelection(parkingLots[0])', context), 44);

    // Year-end rollover at 23:59 and last valid same-day minute at 23:58
    const yearEnd = context.getDefaultTimes(new Date(2026, 11, 31, 23, 59));
    assert.deepEqual({ ...yearEnd }, {
        date: '2027-01-01',
        entryTime: '09:00',
        exitTime: '11:00'
    });
    const lastSameDay = context.getDefaultTimes(new Date(2026, 0, 5, 23, 58));
    assert.deepEqual({ ...lastSameDay }, {
        date: '2026-01-05',
        entryTime: '23:58',
        exitTime: '23:59'
    });
});

test('SmartPark fallback booking IDs remain unique without crypto.randomUUID', () => {
    const fixedNow = new Date(2026, 5, 15, 8, 0);
    const { context, elements } = loadSmartParkSandbox({ crypto: undefined, now: fixedNow });
    const today = context.formatLocalDate(fixedNow);

    context.initiateBooking(1);
    elements.get('date').value = today;
    elements.get('entryTime').value = '09:00';
    elements.get('exitTime').value = '10:00';
    elements.get('vehicleNo').value = 'KA-01-AA-1111';
    elements.get('bookingName').value = 'User One';
    elements.get('bookingPhone').value = '9876543210';
    context.confirmBooking();
    const firstMsg = elements.get('statusMessage').textContent;

    context.initiateBooking(1);
    elements.get('date').value = today;
    elements.get('entryTime').value = '09:00';
    elements.get('exitTime').value = '10:00';
    elements.get('vehicleNo').value = 'KA-01-BB-2222';
    elements.get('bookingName').value = 'User Two';
    elements.get('bookingPhone').value = '9876543211';
    context.confirmBooking();
    const secondMsg = elements.get('statusMessage').textContent;

    const firstId = /Booking ID:\s*(\S+)/.exec(firstMsg)?.[1];
    const secondId = /Booking ID:\s*(\S+)/.exec(secondMsg)?.[1];
    assert.ok(firstId && secondId);
    assert.notEqual(firstId, secondId);
});

test('SmartPark-PPT navigation clamps bounds, updates aria-disabled, and respects editable targets', () => {
    const { slides, currentSlideEl, totalSlidesEl, prevBtn, nextBtn, document, context } = loadPptSandbox(3);
    assert.equal(totalSlidesEl.textContent, '3');
    assert.equal(currentSlideEl.textContent, '1');
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Out-of-bounds showSlide clamps safely
    context.showSlide(99);
    assert.equal(currentSlideEl.textContent, '3');
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');
    context.showSlide(-5);
    assert.equal(currentSlideEl.textContent, '1');

    // Modified keys and editable targets are ignored
    const ctrlEvt = document.dispatchKey('ArrowRight', { ctrlKey: true });
    assert.equal(ctrlEvt.defaultPrevented, false);
    assert.equal(currentSlideEl.textContent, '1');

    const inputEvt = document.dispatchKey('ArrowRight', { target: new FakeElement('input') });
    assert.equal(inputEvt.defaultPrevented, false);
    assert.equal(currentSlideEl.textContent, '1');

    // Space on button does not double-advance
    const btnSpaceEvt = document.dispatchKey(' ', { target: prevBtn });
    assert.equal(btnSpaceEvt.defaultPrevented, false);
    assert.equal(currentSlideEl.textContent, '1');

    // Normal navigation
    document.dispatchKey('ArrowRight');
    assert.equal(currentSlideEl.textContent, '2');
    assert.equal(slides[1].classList.contains('active'), true);
    document.dispatchKey('End');
    assert.equal(currentSlideEl.textContent, '3');
    document.dispatchKey('PageUp');
    assert.equal(currentSlideEl.textContent, '2');
    document.dispatchKey('Home');
    assert.equal(currentSlideEl.textContent, '1');
    document.dispatchKey(' ');
    assert.equal(currentSlideEl.textContent, '2');
});

test('SmartPark-PPT handles zero slides without throwing', () => {
    assert.doesNotThrow(() => {
        const { currentSlideEl, prevBtn, nextBtn, document } = loadPptSandbox(0);
        assert.equal(currentSlideEl.textContent, '0');
        assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
        assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');
        document.dispatchKey('End');
        document.dispatchKey('ArrowRight');
    });
});
