import { createSignal, For, Show } from "solid-js";
import { Dialog, Icon, IconButton } from "../../ui";
import { draft, removeContext } from "./state";
import { contextKey } from "./turn";
import { fileSize, isUpload, pictureOf, type Upload, uploading } from "./uploads";

/** Pictures and files that go along, as they look. */
export function Shelf() {
  const items = () => draft().attachments.filter(isUpload);
  const [large, setLarge] = createSignal<Upload | null>(null);
  return (
    <>
      <Show when={items().length > 0 || uploading() > 0}>
        <ul class="bc-shelf" aria-label="Pictures and files">
          <For each={items()}>
            {(item) => (
              <li data-kind={item.kind}>
                <Show
                  when={item.kind === "image"}
                  fallback={
                    <span class="bc-file">
                      <Icon name="file" />
                      <span>
                        {item.title}
                        <small>{fileSize(item.bytes)}</small>
                      </span>
                    </span>
                  }
                >
                  <button
                    type="button"
                    aria-label={`Look at ${item.title}`}
                    onClick={() => setLarge({ ...item })}
                  >
                    <img src={pictureOf(item.id)} alt="" />
                  </button>
                </Show>
                <IconButton
                  icon="close"
                  size={10}
                  label={`Remove ${item.title}`}
                  onClick={() => removeContext(contextKey(item))}
                />
              </li>
            )}
          </For>
          <Show when={uploading() > 0}>
            <li class="bc-coming" role="status">
              Adding {uploading() === 1 ? "a file" : `${uploading()} files`}…
            </li>
          </Show>
        </ul>
      </Show>
      <Dialog
        open={large() !== null}
        title={large()?.title ?? ""}
        size="medium"
        onClose={() => setLarge(null)}
      >
        <img class="bc-large" src={pictureOf(large()?.id ?? "")} alt={large()?.title} />
      </Dialog>
    </>
  );
}
