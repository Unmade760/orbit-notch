#!/usr/bin/env node
/**
 * Pure-math unit checks for modules/geometry.js (no GNOME runtime needed).
 */
import {
    nearestEdge,
    positionForSize,
    snapToNearestEdge,
    autohideTranslation,
    settleTransform,
    normalizeSnapEdge,
    isBottomFlush,
    clampToMonitor,
    useVerticalSideLayout,
} from '../modules/geometry.js';

const mon = { x: 0, y: 0, width: 1920, height: 1080 };
const gap = 8;
let failed = 0;

function assert(cond, msg) {
    if (!cond) {
        console.error('FAIL:', msg);
        failed++;
    } else {
        console.log('OK:', msg);
    }
}

assert(normalizeSnapEdge('RIGHT') === 'right', 'normalizeSnapEdge');
assert(normalizeSnapEdge('nope') === 'top', 'normalizeSnapEdge fallback');

assert(nearestEdge(mon, 860, 20, 200, 32, gap) === 'top', 'nearest top');
assert(nearestEdge(mon, 860, 1000, 200, 32, gap) === 'bottom', 'nearest bottom');
assert(nearestEdge(mon, 10, 500, 200, 32, gap) === 'left', 'nearest left');
assert(nearestEdge(mon, 1700, 500, 200, 32, gap) === 'right', 'nearest right');

const topPos = positionForSize(mon, 'top', 200, 32, 960, 100, gap);
assert(topPos.y === gap, `top y flush (${topPos.y})`);
assert(topPos.x === 860, `top x centered (${topPos.x})`);

const botPos = positionForSize(mon, 'bottom', 200, 32, 960, 100, gap);
assert(botPos.y === 1080 - 32 - gap, `bottom y flush (${botPos.y})`);
assert(isBottomFlush(mon, botPos.x, botPos.y, 200, 32, gap), 'isBottomFlush gap');

const botFlush = positionForSize(mon, 'bottom', 200, 32, 960, 100, 0);
assert(isBottomFlush(mon, botFlush.x, botFlush.y, 200, 32, 0), 'isBottomFlush zero gap');
assert(botFlush.y + 32 === 1080, `bottom edge at monitor bottom (${botFlush.y + 32})`);

const leftPos = positionForSize(mon, 'left', 200, 232, 100, 540, gap);
assert(leftPos.x === gap, `left x flush (${leftPos.x})`);

const rightPos = positionForSize(mon, 'right', 700, 232, 100, 540, gap);
assert(rightPos.x === 1920 - 700 - gap, `right x flush (${rightPos.x})`);

// Directional expansion: bottom edge keeps bottom flush as height grows
const h1 = positionForSize(mon, 'bottom', 200, 32, 960, 500, gap);
const h2 = positionForSize(mon, 'bottom', 200, 232, 960, 500, gap);
assert(h1.y + 32 === h2.y + 232, 'bottom expands upward (bottom edge fixed)');
assert(isBottomFlush(mon, h2.x, h2.y, 200, 232, gap), 'expanded bottom still flush');

const w1 = positionForSize(mon, 'right', 200, 32, 900, 500, gap);
const w2 = positionForSize(mon, 'right', 700, 32, 900, 500, gap);
assert(w1.x + 200 === w2.x + 700, 'right expands leftward (right edge fixed)');

// Vertical side: actor 200×32 rotated → visual 32×200, flush left
assert(useVerticalSideLayout('vertical', 'left', true), 'vertical side on');
assert(!useVerticalSideLayout('flat', 'left', true), 'flat side off');
const vLeft = positionForSize(mon, 'left', 200, 32, 100, 540, gap, { verticalSide: true });
const vCenterX = vLeft.x + 200 / 2;
const vCenterY = vLeft.y + 32 / 2;
const visLeft = vCenterX - 32 / 2;
const visTop = vCenterY - 200 / 2;
assert(visLeft === gap, `vertical left visual flush (${visLeft})`);
assert(Math.abs(visTop + 100 - 540) < 1, `vertical left centered (${visTop})`);

const snap = snapToNearestEdge(mon, 50, 40, 200, 32, gap);
assert(snap.edge === 'top' || snap.edge === 'left', `snap edge ${snap.edge}`);

const ah = autohideTranslation('top', 200, 32, gap, 3);
assert(ah.translation_y < 0 && ah.translation_x === 0, 'autohide top slides up');

const st = settleTransform('left', 0);
assert(st.translation_x > 0, 'settle from left emerges rightward');

const clamped = clampToMonitor(mon, -50, 2000, 200, 32, gap);
assert(clamped.x === gap && clamped.y === 1080 - 32 - gap, 'clampToMonitor');

if (failed) {
    console.error(`\n${failed} failure(s)`);
    process.exit(1);
}
console.log('\nAll geometry math checks passed');
