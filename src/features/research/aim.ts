import { wishIn } from "../conversation/wish";

export const asksForResearch = (text: string) => wishIn(text)?.kind === "research";
/** What the words are about, without "start a research into". */
export const aimOf = (text: string): string => {
  const wish = wishIn(text);
  return (wish?.kind === "research" && wish.topic) || text;
};
