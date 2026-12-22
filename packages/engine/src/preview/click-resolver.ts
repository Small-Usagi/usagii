import { BrowserControlError } from './control-lease';
import type { BrowserCdp, IsolatedWorld, NodeAddress } from './isolated-world';
import {
  type ClickPointResult,
  mapPointThroughFrame,
  resolveClickPointInFrame,
} from './page-functions';

function fail(result: Extract<ClickPointResult, { ok: false }>): never {
  if (result.why === 'occluded') {
    const { tag = 'unknown', role = null } = result.occluder ?? {};
    const by = `<${tag}>${role ? ` (role ${role})` : ''}`;
    throw new BrowserControlError('ELEMENT_OCCLUDED', `The element is covered by ${by}.`);
  }
  if (result.why === 'detached') {
    throw new BrowserControlError('STALE_REF', 'That element is no longer on the page.');
  }
  throw new BrowserControlError('ELEMENT_NOT_ACTIONABLE', `The element is ${result.why}.`);
}

/**
 * @primitive resolveClickablePoint
 * @invariants
 * - Returns main-viewport CSS pixels at which a real pointer hits the target or a descendant, or
 *   throws; it never returns a point that another element covers. It samples nine inset points,
 *   scrolls into view at most once, and names the covering element on `ELEMENT_OCCLUDED`.
 * - For a child frame it walks up every owning `<iframe>` and checks for cover at each level.
 * @consumers `BrowserAgentService`, `packages/engine/test/browser-target-safety.test.ts`
 */
export async function resolveClickablePoint(
  world: IsolatedWorld,
  cdp: BrowserCdp,
  node: NodeAddress,
): Promise<{ readonly x: number; readonly y: number }> {
  let point = await world.callOn(cdp, node, resolveClickPointInFrame);
  if (!point.ok) return fail(point);
  const frames = new Map((await world.frames(cdp)).map((frame) => [frame.frameId, frame]));
  let frame = frames.get(node.frameId);
  if (!frame) {
    throw new BrowserControlError('STALE_REF', 'That element is no longer on the page.');
  }
  while (frame.parentId !== undefined) {
    const { backendNodeId } = await cdp.callCdp<{ backendNodeId: number }>('DOM.getFrameOwner', {
      frameId: frame.frameId,
    });
    const owner = { frameId: frame.parentId, backendNodeId };
    point = await world.callOn(cdp, owner, mapPointThroughFrame, point.x, point.y);
    if (!point.ok) return fail(point);
    frame = frames.get(frame.parentId);
    if (!frame) {
      throw new BrowserControlError('STALE_REF', 'That element is no longer on the page.');
    }
  }
  return { x: point.x, y: point.y };
}
