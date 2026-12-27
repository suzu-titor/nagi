/** Brings the side chat of the open conversation into view. */
import { openToolTab } from "../shell/tools";
import { setNarrowPane } from "../shell/view";
import { askAbout } from "./state";

/** With a passage, it stands in the box to be asked about. */
export function openSide(passage = ""): void {
  openToolTab("side");
  setNarrowPane("tool");
  askAbout(passage);
}
