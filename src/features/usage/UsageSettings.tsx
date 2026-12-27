import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { workspaces } from "../../lib/app-state";
import type { UsageCount } from "../../lib/commands/usage";
import type { AgentProvider } from "../../lib/contracts";
import { AppError, call } from "../../lib/ipc";
import { Segmented } from "../../ui";
import { fullName, providers } from "../conversation/state";
import { Group } from "../settings/parts";
import { isBrowsing } from "../shell/workspaces";
import { DayChart, PartBars } from "./DayChart";
import { PlanLimits } from "./Limits";
import { add, by, count, daily, type Measure, type Part, time } from "./sums";
import "./usage.css";

const RANGES = [7, 30, 90] as const;
const MEASURES: { value: Measure; label: string }[] = [
  { value: "messages", label: "Messages" },
  { value: "tokens", label: "Tokens" },
  { value: "took", label: "Time" },
];
/** More rows than this say nothing more in a chart. The table has them all. */
const MOST_BARS = 8;

function Table(props: { head: string; parts: Part[] }) {
  return (
    <div class="use-table">
      <table>
        <thead>
          <tr>
            <th scope="col">{props.head}</th>
            <For each={["Messages", "Read", "From memory", "Written", "Time"]}>
              {(name) => <th scope="col">{name}</th>}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={props.parts}>
            {(p) => {
              // Without a single report a 0 would be made up.
              const tokens = (n: number) =>
                p.messages > 0 && p.unknown === p.messages ? "Not told" : count(n);
              return (
                <tr>
                  <th scope="row">{p.name}</th>
                  <td>{count(p.messages)}</td>
                  <td>{tokens(p.input)}</td>
                  <td>{tokens(p.cached)}</td>
                  <td>{tokens(p.output)}</td>
                  <td>{time(p.took)}</td>
                </tr>
              );
            }}
          </For>
        </tbody>
      </table>
    </div>
  );
}

/** What Nagi's own messages used, from what it keeps about each. */
function OwnCounts() {
  const [days, setDays] = createSignal<number>(30);
  const [measure, setMeasure] = createSignal<Measure>("messages");
  const [look, setLook] = createSignal<"chart" | "table">("chart");
  const [rows, setRows] = createSignal<UsageCount[] | null>(null);
  const [range, setRange] = createSignal(30);
  const [problem, setProblem] = createSignal<string | null>(null);
  createEffect(
    on(days, (wanted) => {
      setProblem(null);
      call("usage_counts", { days: wanted })
        .then((found) => {
          if (wanted !== days()) return;
          // Both at once, so the old picture stays until the new one is there.
          setRange(wanted);
          setRows(found);
        })
        .catch((e) =>
          setProblem(e instanceof AppError ? e.message : "Couldn't count. Open this page again."),
        );
    }),
  );

  const all = createMemo(() => add(rows() ?? []));
  const byDay = createMemo(() => daily(rows() ?? [], range()));
  const model = (r: UsageCount) => {
    const p = providers()?.find((one) => one.id === r.provider);
    return p ? fullName(p, r.model) : `${r.provider}${r.model ? `, ${r.model}` : ""}`;
  };
  const project = (r: UsageCount) => {
    const found = workspaces().find((w) => w.id === r.workspaceId);
    return found && !isBrowsing(found) ? found.name : "Without a project";
  };
  const models = () => by(rows() ?? [], (r) => `${r.provider}/${r.model ?? ""}`, model, measure());
  const projects = () => by(rows() ?? [], (r) => project(r), project, measure());
  const quiet = () =>
    new Set((rows() ?? []).filter((r) => r.unknown > 0).map((r) => r.provider as string));
  const names = () =>
    new Intl.ListFormat("en").format(
      [...quiet()].map((id) => providers()?.find((p: AgentProvider) => p.id === id)?.name ?? id),
    );
  const label = () => MEASURES.find((m) => m.value === measure())?.label ?? "";
  const words = () =>
    `${count(all().messages)} ${all().messages === 1 ? "message" : "messages"}, ` +
    `${count(all().tokens)} tokens and ${time(all().took)} in the last ${range()} days.`;

  return (
    <Group title="What Nagi did">
      <div data-setting="usage statistics tokens messages time per day model project count">
        <fieldset class="use-choices" aria-label="What to show">
          <select
            class="ui-select"
            aria-label="Range"
            onChange={(e) => setDays(RANGES[e.currentTarget.selectedIndex] ?? 30)}
          >
            <For each={RANGES}>
              {(n) => <option selected={n === days()}>{`Last ${n} days`}</option>}
            </For>
          </select>
          <Segmented label="Measure" value={measure()} options={MEASURES} onChange={setMeasure} />
          <Segmented
            label="Shown as"
            value={look()}
            options={[
              { value: "chart", label: "Chart" },
              { value: "table", label: "Table" },
            ]}
            onChange={setLook}
          />
        </fieldset>
        <Show when={problem()}>
          <p class="se-problem" role="alert">
            {problem()}
          </p>
        </Show>
        <Show
          when={all().messages > 0}
          fallback={
            <Show when={rows()}>
              <p class="se-empty">No message was sent in the last {range()} days.</p>
            </Show>
          }
        >
          <p class="use-sum">{words()}</p>
          <Show
            when={look() === "chart"}
            fallback={
              <>
                <Table head="Model" parts={models()} />
                <Table head="Project" parts={projects()} />
                <Table
                  head="Day"
                  parts={byDay()
                    .filter((d) => d.messages > 0)
                    .reverse()}
                />
              </>
            }
          >
            <DayChart
              days={byDay()}
              measure={measure()}
              label={`${label()} on each of the last ${range()} days`}
            />
            <h4 class="use-by">By model</h4>
            <PartBars parts={models().slice(0, MOST_BARS)} measure={measure()} />
            <h4 class="use-by">By project</h4>
            <PartBars parts={projects().slice(0, MOST_BARS)} measure={measure()} />
          </Show>
          <p class="st-note use-notes">
            Helpers count as messages of their own. Time runs from start to end, also while it waits
            for you. Deleted conversations are gone from here too.
            <Show when={all().unknown > 0}>
              {" "}
              For {count(all().unknown)} {all().unknown === 1 ? "message" : "messages"} there are no
              tokens, because {names()} did not report them.
            </Show>
          </p>
        </Show>
      </div>
    </Group>
  );
}

export function UsageSettings() {
  return (
    <>
      <PlanLimits />
      <OwnCounts />
    </>
  );
}
