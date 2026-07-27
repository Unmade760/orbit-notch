#!/usr/bin/env node
/**
 * Pure-math unit checks for modules/geometry.js (no GNOME runtime needed).
 */
import {
    nearestEdge,
    positionForSize,
    snapToNearestEdge,
    resolveDragRelease,
    autohideTranslation,
    settleTransform,
    normalizeSnapEdge,
    isBottomFlush,
    clampToMonitor,
    useVerticalSideLayout,
    collapsedCornerRadii,
    minEdgeDistance,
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

// Top-left corner tie: without direction prefer left over top.
assert(
    nearestEdge(mon, 0, 0, 200, 32, 0) === 'left',
    'top-left tie prefers left');

// Leftward drag near top-left → left
assert(
    nearestEdge(mon, 40, 30, 200, 32, 0, { dx: -80, dy: 5 }) === 'left',
    'leftward drag bias → left');

// Upward drag near top → top
assert(
    nearestEdge(mon, 400, 20, 200, 32, 0, { dx: 5, dy: -60 }) === 'top',
    'upward drag bias → top');

const topPos = positionForSize(mon, 'top', 200, 32, 960, 100, gap);
assert(topPos.y === gap, `top y flush (${topPos.y})`);
assert(topPos.x === 860, `top x centered (${topPos.x})`);

const botPos = positionForSize(mon, 'bottom', 200, 32, 960, 100, gap);
assert(botPos.y === 1080 - 32 - gap, `bottom y flush (${botPos.y})`);
assert(isBottomFlush(mon, botPos.x, botPos.y, 200, 32, gap), 'isBottomFlush gap');

const botFlush = positionForSize(mon, 'bottom', 200, 32, 960, 100, 0);
assert(isBottomFlush(mon, botFlush.x, botFlush.y, 200, 32, 0), 'isBottomFlush zero gap');
assert(botFlush.y + 32 === 1080, `bottom edge at monitor bottom (${botFlush.y + 32})`);

const h1 = positionForSize(mon, 'bottom', 200, 32, 960, 500, gap);
const h2 = positionForSize(mon, 'bottom', 200, 232, 960, 500, gap);
assert(h1.y + 32 === h2.y + 232, 'bottom expands upward (bottom edge fixed)');

// Magnetic: far from edges → no snap
const far = resolveDragRelease(mon, 800, 500, 200, 32, 0, 120, { dx: 0, dy: 0 });
assert(!far.snapped, 'far from edges does not snap');
assert(far.x === 800 && far.y === 500, 'far drop stays put');

// Magnetic: near left → snap left
const nearLeft = resolveDragRelease(mon, 30, 400, 200, 32, 0, 120, { dx: -40, dy: 0 });
assert(nearLeft.snapped, 'near left snaps');
assert(nearLeft.edge === 'left', `near left edge=${nearLeft.edge}`);
assert(nearLeft.x === 0, `left flush x=${nearLeft.x}`);

assert(minEdgeDistance(mon, 30, 400, 200, 32, 0) === 30, 'minEdgeDistance');

assert(!useVerticalSideLayout('flat', 'left', true), 'flat default off');
assert(useVerticalSideLayout('vertical', 'left', true), 'vertical on');
assert(!useVerticalSideLayout(undefined, 'left', true), 'missing orient = flat');

// True vertical idle allocation (thickness×length) — no AABB swap.
const vertIdle = positionForSize(mon, 'left', 32, 200, 100, 540, 0);
assert(vertIdle.x === 0, `vertical idle left flush x=${vertIdle.x}`);
assert(vertIdle.y === 540 - 100, `vertical idle y centered (${vertIdle.y})`);
const vertOpen = positionForSize(mon, 'left', 700, 232, 100, 540, 0);
assert(vertOpen.x === 0, 'vertical open left flush');
assert(vertIdle.x === vertOpen.x, 'morph keeps left edge fixed');
assert(vertOpen.y === Math.round(540 - 116), 'open height morphs about anchor');

const pillR = collapsedCornerRadii('left', 'pill', 12, 200, 16);
assert(pillR.top === 16 && pillR.bottom === 16, 'pill radii');
const attTop = collapsedCornerRadii('top', 'attached', 12, 200, 16);
assert(attTop.top === 0 && attTop.bottom === 12, 'attached top radii');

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
