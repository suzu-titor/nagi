import wordmark from "../../../assets/brand/nagi.svg?raw";

/** The drawn wordmark, taking the surrounding text colour. */
export function Wordmark(props: { height: number }) {
  return <span class="sh-wordmark" style={{ height: `${props.height}px` }} innerHTML={wordmark} />;
}
