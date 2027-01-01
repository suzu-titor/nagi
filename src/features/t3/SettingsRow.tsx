import { workspace } from "../../lib/app-state";
import { Button, showToast } from "../../ui";
import { Row } from "../settings/parts";
import { closeSettings } from "../settings/state";
import { goToLayout } from "../shell/navigate";
import { openBuildSettings } from "./state";

/** Leads to a page of Build's own settings, for what is set there and nowhere else. */
export function BuildSettingsRow(props: {
  label: string;
  note: string;
  also?: string;
  page: string;
}) {
  const open = () => {
    closeSettings();
    goToLayout("build");
    void openBuildSettings(props.page, workspace()?.id).catch(() =>
      showToast("Build's settings could not be opened. Try again.", { error: true }),
    );
  };
  return (
    <Row
      label={props.label}
      note={workspace() ? props.note : `${props.note} Open a project to get there.`}
      also={props.also}
    >
      <Button disabled={!workspace()} onClick={open}>
        Open Build's settings
      </Button>
    </Row>
  );
}
