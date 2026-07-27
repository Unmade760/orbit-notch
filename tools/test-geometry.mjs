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

// Near top center
assert(nearestEdge(mon, 860, 20, 200, 32, gap) === 'top', 'nearest top');
assert(nearestEdge(mon, 860, 1000, 200, 32, gap) === 'bottom', 'nearest bottom');
assert(nearestEdge(mon, 10, 500, 200, 32, gap) === 'left', 'nearest left');
assert(nearestEdge(mon, 1700, 500, 200, 32, gap) === 'right', 'nearest right');

const topPos = positionForSize(mon, 'top', 200, 32, 960, 100, gap);
assert(topPos.y === gap, `top y flush (${topPos.y})`);
assert(topPos.x === 860, `top x centered (${topPos.x})`);

const botPos = positionForSize(mon, 'bottom', 200, 32, 960, 100, gap);
assert(botPos.y === 1080 - 32 - gap, `bottom y flush (${botPos.y})`);

const leftPos = positionForSize(mon, 'left', 200, 232, 100, 540, gap);
assert(leftPos.x === gap, `left x flush (${leftPos.x})`);

const rightPos = positionForSize(mon, 'right', 700, 232, 100, 540, gap);
assert(rightPos.x === 1920 - 700 - gap, `right x flush (${rightPos.x})`);

// Directional expansion: bottom edge keeps bottom flush as height grows
const h1 = positionForSize(mon, 'bottom', 200, 32, 960, 500, gap);
const h2 = positionForSize(mon, 'bottom', 200, 232, 960, 500, gap);
assert(h1.y + 32 === h2.y + 232, 'bottom expands upward (bottom edge fixed)');

const w1 = positionForSize(mon, 'right', 200, 32, 900, 500, gap);
const w2 = positionForSize(mon, 'right', 700, 32, 900, 500, gap);
assert(w1.x + 200 === w2.x + 700, 'right expands leftward (right edge fixed)');

const snap = snapToNearestEdge(mon, 50, 40, 200, 32, gap);
assert(snap.edge === 'top' || snap.edge === 'left', `snap edge ${snap.edge}`);
assert(snap.x === gap || snap.y === gap, 'snap flush on an axis');

const ah = autohideTranslation('top', 200, 32, gap, 3);
assert(ah.translation_y < 0 && ah.translation_x === 0, 'autohide top slides up');

const st = settleTransform('left', 0);
assert(st.translation_x > 0, 'settle from left emerges rightward');

if (failed) {
    console.error(`\n${failed} failure(s)`);
    process.exit(1);
}
console.log('\nAll geometry math checks passed');
