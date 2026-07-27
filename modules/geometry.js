/**
 * Free-floating pill geometry helpers: edge snap + directional expansion.
 * Pure math — no Clutter/St so it can be reasoned about independently.
 */

export const SNAP_EDGES = ['top', 'bottom', 'left', 'right'];

/** @param {string} edge */
export function normalizeSnapEdge(edge) {
    const e = String(edge || 'top').toLowerCase();
    return SNAP_EDGES.includes(e) ? e : 'top';
}

/**
 * Distance from a rectangle to each monitor edge (inner gap already applied
 * by comparing against the gap-inset edges).
 *
 * @param {{x:number,y:number,width:number,height:number}} mon
 * @param {number} x actor left
 * @param {number} y actor top
 * @param {number} w actor width
 * @param {number} h actor height
 * @param {number} gap edge-distance inset
 */
export function edgeDistances(mon, x, y, w, h, gap = 0) {
    const g = Math.max(0, gap | 0);
    return {
        top: y - (mon.y + g),
        bottom: (mon.y + mon.height - g) - (y + h),
        left: x - (mon.x + g),
        right: (mon.x + mon.width - g) - (x + w),
    };
}

/**
 * Pick the nearest monitor edge for a floating rect.
 *
 * @returns {'top'|'bottom'|'left'|'right'}
 */
export function nearestEdge(mon, x, y, w, h, gap = 0) {
    const d = edgeDistances(mon, x, y, w, h, gap);
    let best = 'top';
    let bestVal = d.top;
    for (const edge of SNAP_EDGES) {
        if (d[edge] < bestVal) {
            bestVal = d[edge];
            best = edge;
        }
    }
    return best;
}

/**
 * Clamp a value into [lo, hi], tolerating inverted ranges.
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 */
export function clamp(v, lo, hi) {
    if (hi < lo)
        return lo;
    return Math.max(lo, Math.min(hi, v));
}

/**
 * Compute top-left (x, y) for a given size so the pill stays flush on
 * `snapEdge` and keeps its free-axis anchor (center along that axis).
 *
 * @param {{x:number,y:number,width:number,height:number}} mon
 * @param {'top'|'bottom'|'left'|'right'} snapEdge
 * @param {number} w
 * @param {number} h
 * @param {number} anchorCenterX free-axis center when snapped top/bottom
 * @param {number} anchorCenterY free-axis center when snapped left/right
 * @param {number} gap edge-distance
 * @returns {{x:number,y:number}}
 */
export function positionForSize(mon, snapEdge, w, h, anchorCenterX, anchorCenterY, gap = 0) {
    const g = Math.max(0, gap | 0);
    const edge = normalizeSnapEdge(snapEdge);
    const minX = mon.x + g;
    const maxX = mon.x + mon.width - w - g;
    const minY = mon.y + g;
    const maxY = mon.y + mon.height - h - g;

    if (edge === 'top') {
        return {
            x: Math.round(clamp(anchorCenterX - w / 2, minX, maxX)),
            y: Math.round(minY),
        };
    }
    if (edge === 'bottom') {
        return {
            x: Math.round(clamp(anchorCenterX - w / 2, minX, maxX)),
            y: Math.round(maxY),
        };
    }
    if (edge === 'left') {
        return {
            x: Math.round(minX),
            y: Math.round(clamp(anchorCenterY - h / 2, minY, maxY)),
        };
    }
    // right
    return {
        x: Math.round(maxX),
        y: Math.round(clamp(anchorCenterY - h / 2, minY, maxY)),
    };
}

/**
 * Snap a free-floating rect flush against the nearest edge.
 * Returns the snapped edge and the flush top-left position.
 *
 * @param {{x:number,y:number,width:number,height:number}} mon
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} gap
 */
export function snapToNearestEdge(mon, x, y, w, h, gap = 0) {
    const edge = nearestEdge(mon, x, y, w, h, gap);
    const anchorCenterX = x + w / 2;
    const anchorCenterY = y + h / 2;
    const pos = positionForSize(mon, edge, w, h, anchorCenterX, anchorCenterY, gap);
    return {
        edge,
        x: pos.x,
        y: pos.y,
        anchorCenterX,
        anchorCenterY,
    };
}

/**
 * Autohide translation that slides the pill slightly off the snapped edge,
 * leaving a thin hover sliver.
 *
 * @param {'top'|'bottom'|'left'|'right'} snapEdge
 * @param {number} width
 * @param {number} height
 * @param {number} gap
 * @param {number} [sliver=3]
 * @returns {{translation_x:number, translation_y:number}}
 */
export function autohideTranslation(snapEdge, width, height, gap = 0, sliver = 3) {
    const edge = normalizeSnapEdge(snapEdge);
    const g = Math.max(0, gap | 0);
    if (edge === 'top')
        return { translation_x: 0, translation_y: -(g + height - sliver) };
    if (edge === 'bottom')
        return { translation_x: 0, translation_y: g + height - sliver };
    if (edge === 'left')
        return { translation_x: -(g + width - sliver), translation_y: 0 };
    return { translation_x: g + width - sliver, translation_y: 0 };
}

/**
 * Content settle motion for the open layer — emerges from the snapped edge.
 *
 * @param {'top'|'bottom'|'left'|'right'} snapEdge
 * @param {number} f 0..1
 */
export function settleTransform(snapEdge, f) {
    const edge = normalizeSnapEdge(snapEdge);
    const s = 0.955 + (1 - 0.955) * f;
    if (edge === 'bottom') {
        return {
            pivot_x: 0.5,
            pivot_y: 0.68,
            scale: s,
            translation_x: 0,
            translation_y: -12 * (1 - f),
        };
    }
    if (edge === 'left') {
        return {
            pivot_x: 0.32,
            pivot_y: 0.5,
            scale: s,
            translation_x: 12 * (1 - f),
            translation_y: 0,
        };
    }
    if (edge === 'right') {
        return {
            pivot_x: 0.68,
            pivot_y: 0.5,
            scale: s,
            translation_x: -12 * (1 - f),
            translation_y: 0,
        };
    }
    // top (default)
    return {
        pivot_x: 0.5,
        pivot_y: 0.32,
        scale: s,
        translation_x: 0,
        translation_y: 12 * (1 - f),
    };
}
