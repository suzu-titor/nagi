import { For } from "solid-js";
import type { Choice } from "../../../lib/contracts";

export const Tag = (props: { option: Choice }) => (
  <span class="pp-tag" data-color={props.option.color}>
    {props.option.name}
  </span>
);

export const Tags = (props: { options: Choice[] }) => (
  <span class="pp-tags">
    <For each={props.options}>{(option) => <Tag option={option} />}</For>
  </span>
);
