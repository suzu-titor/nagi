import { Icon } from "../../ui";

/** Said wherever someone would look for the assistant. */
export const NO_ASSISTANT = "No assistant here, because it would keep a record.";

/** A new incognito tab: what is kept, and what is not. */
export function Start() {
  return (
    <article class="in-start">
      <Icon name="incognito" size={34} />
      <h1>This window forgets</h1>
      <dl>
        <div>
          <dt>Forgotten</dt>
          <dd>
            History, cookies, site data and open tabs, as soon as the last incognito window is
            closed.
          </dd>
        </div>
        <div>
          <dt>Kept</dt>
          <dd>Files you download and bookmarks you make.</dd>
        </div>
        <div>
          <dt>Seen by others</dt>
          <dd>
            The sites you visit, and whoever runs your network or this computer, such as an employer
            or a school.
          </dd>
        </div>
        <div>
          <dt>Left out</dt>
          <dd>{NO_ASSISTANT}</dd>
        </div>
      </dl>
    </article>
  );
}
