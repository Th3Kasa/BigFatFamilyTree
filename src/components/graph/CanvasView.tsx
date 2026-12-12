"use client";

import { CanvasController } from "./CanvasController";
import { useNoPageZoom } from "@/lib/client/use-no-page-zoom";
import type { GraphEdge, GraphNode, PersonInput } from "@/lib/graph/transform";
import type { PathHighlight } from "@/lib/graph/highlight";

type Props = {
  initialNodes: GraphNode[];
  initialEdges: GraphEdge[];
  people: PersonInput[];
  lang: "ar" | "en";
  /** Read-only view: explore the tree but no editing or details drawer. */
  readOnly?: boolean;
  /** Signed-out visitor (defaults to `readOnly`). False for a signed-in read-only view. */
  guest?: boolean;
  /** Relationship path to light up; everyone else fades back. */
  highlight?: PathHighlight | null;
  /** Open centred on this person and select them (`/?focus=<id>`). */
  focusId?: string | null;
  /**
   * The signed-in member's own person id. When set, their card shows a "You"
   * badge and the view controls gain "Center on me".
   */
  meId?: string | null;
  /** Offer full screen (and turn it on when a phone is turned sideways). The main tree page only. */
  allowFullScreen?: boolean;
  /** Still preview on touch screens until full screen (see CanvasController). */
  touchPreview?: boolean;
};

export function CanvasView(props: Props) {
  useNoPageZoom();
  return (
    <div className="relative h-full w-full">
      <CanvasController
        initialNodes={props.initialNodes}
        initialEdges={props.initialEdges}
        people={props.people}
        lang={props.lang}
        readOnly={props.readOnly}
        guest={props.guest}
        highlight={props.highlight}
        focusId={props.focusId}
        meId={props.meId}
        allowFullScreen={props.allowFullScreen}
        touchPreview={props.touchPreview}
      />
    </div>
  );
}
