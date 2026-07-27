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
        // Use exact bottom flush line so 1px rounding cannot leave a gap.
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
 * Keep a free-floating rect fully inside the monitor (with gap inset).
 *
 * @param {{x:number,y:number,width:number,height:number}} mon
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} gap
 * @returns {{x:number,y:number}}
 */
export function clampToMonitor(mon, x, y, w, h, gap = 0) {
    const g = Math.max(0, gap | 0);
    return {
        x: Math.round(clamp(x, mon.x + g, mon.x + mon.width - w - g)),
        y: Math.round(clamp(y, mon.y + g, mon.y + mon.height - h - g)),
    };
}

/**
 * Whether left/right snaps should use a 90°-rotated vertical capsule.
 * @param {string} orientation 'vertical' | 'flat'
 * @param {string} snapEdge
 * @param {boolean} collapsed
 */
export function useVerticalSideLayout(orientation, snapEdge, collapsed = true) {
    if (!collapsed)
        return false;
    if (String(orientation || 'vertical') !== 'vertical')
        return false;
    const edge = normalizeSnapEdge(snapEdge);
    return edge === 'left' || edge === 'right';
}

/**
 * Compute top-left (x, y) for a given size so the pill stays flush on
 * `snapEdge` and keeps its free-axis anchor (center along that axis).
 *
 * When `verticalSide` is true (left/right + vertical orientation), the actor
 * is assumed to be rotated ±90° about its center, so the on-screen AABB is
 * (h × w). Positioning targets that visual AABB.
 *
 * @param {{x:number,y:number,width:number,height:number}} mon
 * @param {'top'|'bottom'|'left'|'right'} snapEdge
 * @param {number} w actor allocation width (pre-rotation)
 * @param {number} h actor allocation height (pre-rotation)
 * @param {number} anchorCenterX free-axis center when snapped top/bottom
 * @param {number} anchorCenterY free-axis center when snapped left/right
 * @param {number} gap edge-distance
 * @param {{verticalSide?: boolean}} [opts]
 * @returns {{x:number,y:number}}
 */
export function positionForSize(mon, snapEdge, w, h, anchorCenterX, anchorCenterY, gap = 0, opts = {}) {
    const g = Math.max(0, gap | 0);
    const edge = normalizeSnapEdge(snapEdge);
    const verticalSide = !!opts.verticalSide && (edge === 'left' || edge === 'right');

    // Visual AABB after optional ±90° rotation about center.
    const visW = verticalSide ? h : w;
    const visH = verticalSide ? w : h;

    const minVisX = mon.x + g;
    const maxVisX = mon.x + mon.width - visW - g;
    const minVisY = mon.y + g;
    // Exact flush: bottom of visual == monitor bottom - gap (no Math.round drift).
    const maxVisY = mon.y + mon.height - g - visH;

    let visX;
    let visY;

    if (edge === 'top') {
        visX = clamp(anchorCenterX - visW / 2, minVisX, maxVisX);
        visY = minVisY;
    } else if (edge === 'bottom') {
        visX = clamp(anchorCenterX - visW / 2, minVisX, maxVisX);
        visY = maxVisY;
    } else if (edge === 'left') {
        visX = minVisX;
        visY = clamp(anchorCenterY - visH / 2, minVisY, maxVisY);
    } else {
        visX = maxVisX;
        visY = clamp(anchorCenterY - visH / 2, minVisY, maxVisY);
    }

    // Convert visual AABB top-left back to actor allocation top-left.
    const centerX = visX + visW / 2;
    const centerY = visY + visH / 2;
    return {
        x: Math.round(centerX - w / 2),
        y: Math.round(centerY - h / 2),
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
 * @param {{verticalSide?: boolean, orientation?: string}} [opts]
 */
export function snapToNearestEdge(mon, x, y, w, h, gap = 0, opts = {}) {
    const edge = nearestEdge(mon, x, y, w, h, gap);
    const anchorCenterX = x + w / 2;
    const anchorCenterY = y + h / 2;
    const verticalSide = useVerticalSideLayout(
        opts.orientation || 'vertical', edge, opts.collapsed !== false);
    const pos = positionForSize(
        mon, edge, w, h, anchorCenterX, anchorCenterY, gap, { verticalSide });
    return {
        edge,
        x: pos.x,
        y: pos.y,
        anchorCenterX: pos.x + w / 2,
        anchorCenterY: pos.y + h / 2,
        verticalSide,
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
 * @param {{verticalSide?: boolean}} [opts]
 * @returns {{translation_x:number, translation_y:number}}
 */
export function autohideTranslation(snapEdge, width, height, gap = 0, sliver = 3, opts = {}) {
    const edge = normalizeSnapEdge(snapEdge);
    const g = Math.max(0, gap | 0);
    const verticalSide = !!opts.verticalSide && (edge === 'left' || edge === 'right');
    const visW = verticalSide ? height : width;
    const visH = verticalSide ? width : height;
    if (edge === 'top')
        return { translation_x: 0, translation_y: -(g + visH - sliver) };
    if (edge === 'bottom')
        return { translation_x: 0, translation_y: g + visH - sliver };
    if (edge === 'left')
        return { translation_x: -(g + visW - sliver), translation_y: 0 };
    return { translation_x: g + visW - sliver, translation_y: 0 };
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

/**
 * Verify bottom flush: visual bottom == monitor bottom - gap.
 * @returns {boolean}
 */
export function isBottomFlush(mon, x, y, w, h, gap = 0) {
    const g = Math.max(0, gap | 0);
    return (y + h) === (mon.y + mon.height - g);
}
