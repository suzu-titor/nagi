/** Which component draws each kind of widget. */
import type { Component } from "solid-js";
import type { Widget, WidgetKind } from "../../lib/prefs/newtab";
import { Calendar } from "./widgets/Calendar";
import { Clock } from "./widgets/Clock";
import { Agents, Bookmarks, Closed, Notebooks, Projects } from "./widgets/Lists";
import { Notes } from "./widgets/Notes";
import { Search } from "./widgets/Search";
import { Sites } from "./widgets/Sites";
import { Tasks } from "./widgets/Tasks";
import { TimerWidget } from "./widgets/Timer";
import { WeatherWidget } from "./widgets/Weather";

export const VIEWS: Record<WidgetKind, Component<{ widget: Widget }>> = {
  clock: Clock,
  search: Search,
  sites: Sites,
  calendar: Calendar,
  weather: WeatherWidget,
  notes: Notes,
  tasks: Tasks,
  notebooks: Notebooks,
  projects: Projects,
  agents: Agents,
  bookmarks: Bookmarks,
  timer: TimerWidget,
  closed: Closed,
};
