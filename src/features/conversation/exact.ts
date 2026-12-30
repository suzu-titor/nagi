import type { ContextAttachment } from "../../lib/contracts";
import { contextHead, contextText } from "./turn";

/** Exactly what an item adds to the message, with the lines Nagi puts above it. */
export const exactText = (item: ContextAttachment) =>
  [...contextHead(item), "", contextText(item)].join("\n");
