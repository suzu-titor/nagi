/** What the paper clip of Build offers: things to add, and the quieter ways to change a message. */
import type { Command, MenuItem } from "../../ui";
import { aside, bringBack, putAside } from "./aside";
import { sourceItems } from "./sources-to-add";
import {
  chosenProvider,
  draft,
  helperLimits,
  helpersAtOnce,
  limitHelpers,
  patchDraft,
  runs,
} from "./state";
import { isActive } from "./turn";
import { firstLine } from "./words";

const helpers = (): MenuItem[] => {
  const using = chosenProvider();
  // Offered only with an assistant that can do it.
  if (!using || using.helpersReason || draft().mode !== "build") return [];
  return [
    {
      label: "Helpers",
      icon: "person",
      items: [
        {
          label: "None",
          checked: !draft().helpers,
          onSelect: () => patchDraft({ helpers: false }),
        },
        ...helperLimits().map((n) => ({
          label:
            n === 1
              ? "One at a time"
              : Number.isFinite(n)
                ? `Up to ${n} at once`
                : "As many as it needs",
          checked: draft().helpers && helpersAtOnce() === n,
          onSelect: () => {
            patchDraft({ helpers: true });
            limitHelpers(n);
          },
        })),
      ],
    },
  ];
};

export const asideItems = (done: () => void): MenuItem[] =>
  aside().map((m) => ({
    label: firstLine(m.text, 48) || m.attachments[0]?.title || "Without words",
    icon: "archive" as const,
    onSelect: () => {
      bringBack(m.id);
      done();
    },
  }));

export function addItems(at: {
  pageId: string | null;
  pickFiles: () => void;
  pick: (list: Command[]) => void;
  exact: boolean;
  showExact: () => void;
  done: () => void;
}): MenuItem[] {
  const building = draft().mode === "build";
  const written = draft().text.trim() !== "" || draft().attachments.length > 0;
  return [
    { label: "Pictures and files…", icon: "clip", onSelect: at.pickFiles },
    ...sourceItems({ pageId: at.pageId, pick: at.pick, done: at.done }),
    "separator",
    {
      label: "Only ask, change nothing",
      icon: "agent",
      checked: !building,
      onSelect: () => {
        patchDraft({ mode: building ? "ask" : "build" });
        at.done();
      },
    },
    ...helpers(),
    ...(building && runs().some((r) => r.mode === "ask" && !isActive(r.state))
      ? [
          {
            label: "Also send earlier questions and pages",
            icon: "history" as const,
            checked: draft().withReading,
            onSelect: () => patchDraft({ withReading: !draft().withReading }),
          },
        ]
      : []),
    "separator",
    {
      label: "Put this message aside",
      icon: "archive",
      hint: "Ctrl+S",
      disabled: !written,
      onSelect: () => {
        putAside();
        at.done();
      },
    },
    ...(aside().length
      ? [{ label: "Bring back", icon: "up" as const, items: asideItems(at.done) }]
      : []),
    {
      label: "Show exactly what will be sent",
      icon: "review",
      checked: at.exact,
      onSelect: at.showExact,
    },
  ];
}
