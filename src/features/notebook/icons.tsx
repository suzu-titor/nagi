import type { JSX } from "solid-js";

function Icon(props: { title: string; children: JSX.Element }): JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.35"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <title>{props.title}</title>
      {props.children}
    </svg>
  );
}

export function IconPlus(): JSX.Element {
  return (
    <Icon title="New note">
      <path d="M8 3v10M3 8h10" />
    </Icon>
  );
}

export function IconSearch(): JSX.Element {
  return (
    <Icon title="Search">
      <circle cx="7" cy="7" r="3.5" />
      <path d="M10 10.5 13.5 14" />
    </Icon>
  );
}

export function IconSend(): JSX.Element {
  return (
    <Icon title="Add to request">
      <path d="M3 4.5h10v6H8l-3 2.5v-2.5H3zM8 5.8v3.4M6.3 7.5h3.4" />
    </Icon>
  );
}

export function IconTrash(): JSX.Element {
  return (
    <Icon title="Delete">
      <path d="M3.5 5h9M6 5V3.5h4V5M5 5l.5 8h5L11 5" />
    </Icon>
  );
}

export function IconExport(): JSX.Element {
  return (
    <Icon title="Export">
      <path d="M8 3v7M5.5 7.5 8 10l2.5-2.5M3.5 13h9" />
    </Icon>
  );
}

export function IconPreview(): JSX.Element {
  return (
    <Icon title="Preview">
      <path d="M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8Z" />
      <circle cx="8" cy="8" r="1.4" />
    </Icon>
  );
}

export function IconEdit(): JSX.Element {
  return (
    <Icon title="Edit">
      <path d="M3.5 12.5 4 10l6.5-6.5 2 2L6 12z" />
      <path d="M9.5 4.5 11.5 6.5" />
    </Icon>
  );
}

export function IconLink(): JSX.Element {
  return (
    <Icon title="Source">
      <path d="M6.5 9.5 9.5 6.5" />
      <path d="M7 5.5 8.2 4.3a2.2 2.2 0 0 1 3.1 3.1L10 8.7" />
      <path d="M9 10.5 7.8 11.7a2.2 2.2 0 1 1-3.1-3.1L6 7.3" />
    </Icon>
  );
}

export function IconClose(): JSX.Element {
  return (
    <Icon title="Remove">
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function IconAttach(): JSX.Element {
  return (
    <Icon title="Attach note">
      <path d="M6 8.5 9.8 4.7a2 2 0 1 1 2.8 2.8L7.2 12.9a3 3 0 0 1-4.2-4.2L8.2 3.5" />
    </Icon>
  );
}
