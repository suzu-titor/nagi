/** An inline name. Enter or leaving keeps it, Escape puts the old one back. */
export function RenameField(props: {
  title: string;
  onDone: (title: string | null) => void;
  /** What is named, for those who hear it. */
  label?: string;
  placeholder?: string;
  /** Whether it may be left without a name. */
  empty?: boolean;
}) {
  let input!: HTMLInputElement;
  let done = false;
  const finish = (title: string | null) => {
    if (done) return;
    done = true;
    const next = title?.trim();
    const good = next !== undefined && (next || props.empty) && next !== props.title;
    props.onDone(good ? next : null);
  };
  return (
    <input
      ref={(el) => {
        input = el;
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
      }}
      class="bw-rename"
      aria-label={props.label ?? "Conversation name"}
      placeholder={props.placeholder}
      value={props.title}
      onBlur={() => finish(input.value)}
      onKeyDown={(e) => {
        if (e.isComposing) return;
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        finish(e.key === "Enter" ? input.value : null);
      }}
    />
  );
}
