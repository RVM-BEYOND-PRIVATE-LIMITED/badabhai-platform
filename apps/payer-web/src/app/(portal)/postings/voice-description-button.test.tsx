import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";
import type * as ReactModule from "react";
import { NETWORK_ERROR_MESSAGE } from "../../../lib/api-error-messages";

/**
 * The mic toggle's DRAFT call (#2720) when the connection drops: the Server Action's promise
 * REJECTS (`TypeError: Failed to fetch`) instead of answering `{ ok: false }`. The control must
 * settle on its failed state with a reason — never stuck on "Drafting…" — and keep the note it
 * heard, so Retry drafts it again. The typed description is never touched.
 *
 * Node env, no DOM: `useState` / `useRef` are injected by call order (state: status, message;
 * refs: recognition, heard, statusRef) and the component function is called directly.
 */

const draftDescriptionAction = vi.fn();
vi.mock("./voice-description-action", () => ({
  draftDescriptionAction: (input: unknown) => draftDescriptionAction(input),
}));

let stateQueue: unknown[] = [];
let refQueue: unknown[] = [];
let stateCursor = 0;
let refCursor = 0;
const setters: Array<ReturnType<typeof vi.fn>> = [];
const refs: Array<{ current: unknown }> = [];
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof ReactModule>("react");
  return {
    ...actual,
    useState: (initial: unknown) => {
      const i = stateCursor++;
      const set = vi.fn();
      setters[i] = set;
      return [i < stateQueue.length ? stateQueue[i] : initial, set];
    },
    useRef: (initial: unknown) => {
      const i = refCursor++;
      const ref = { current: i < refQueue.length ? refQueue[i] : initial };
      refs[i] = ref;
      return ref;
    },
  };
});

const { VoiceDescriptionButton } = await import("./voice-description-button");

/** Every native button the control draws, in order. */
function buttons(node: ReactNode, out: Array<ReactElement<{ onClick: () => void }>> = []) {
  if (node === null || node === undefined || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const c of node) buttons(c, out);
    return out;
  }
  const el = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (el.type === "button") out.push(el as unknown as ReactElement<{ onClick: () => void }>);
  if (el.props && "children" in el.props) buttons(el.props.children, out);
  return out;
}

const HEARD = "CNC turner chahiye, 2 saal ka experience";

beforeEach(() => {
  draftDescriptionAction.mockReset();
  setters.length = 0;
  refs.length = 0;
});

describe("VoiceDescriptionButton — a dropped connection (the draft action's promise rejects)", () => {
  it("settles on failed with the network line, keeps the heard note for Retry, and drafts nothing", async () => {
    draftDescriptionAction.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const onDraft = vi.fn();
    // A failed earlier try with a note already heard: the main button reads "Retry draft".
    stateQueue = ["failed", "Could not draft the description. Try again."];
    refQueue = [null, HEARD, "failed"];
    stateCursor = 0;
    refCursor = 0;
    const tree = VoiceDescriptionButton({ onDraft, roleLabel: "CNC Turner" }) as ReactElement;
    buttons(tree)[0]!.props.onClick();
    expect(draftDescriptionAction).toHaveBeenCalledWith({
      spokenText: HEARD,
      roleLabel: "CNC Turner",
    });
    const [setStatus, setMessage] = setters;
    await vi.waitFor(() => expect(setStatus).toHaveBeenLastCalledWith("failed"));
    expect(setStatus).toHaveBeenCalledWith("drafting");
    expect(setMessage).toHaveBeenLastCalledWith(NETWORK_ERROR_MESSAGE);
    expect(refs[1]!.current).toBe(HEARD);
    expect(onDraft).not.toHaveBeenCalled();
  });
});
