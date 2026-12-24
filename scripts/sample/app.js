// Each tide is [kind, local time, height in metres].
const week = [
  {
    day: "Monday",
    date: "3 May",
    tides: [
      ["High", "03:10", 5.1],
      ["Low", "09:22", 0.6],
      ["High", "15:35", 5.0],
      ["Low", "21:47", 0.7],
    ],
  },
  {
    day: "Tuesday",
    date: "4 May",
    tides: [
      ["High", "04:00", 4.9],
      ["Low", "10:12", 0.8],
      ["High", "16:25", 4.8],
      ["Low", "22:37", 0.9],
    ],
  },
  {
    day: "Wednesday",
    date: "5 May",
    tides: [
      ["High", "04:50", 4.7],
      ["Low", "11:02", 1.0],
      ["High", "17:15", 4.6],
      ["Low", "23:27", 1.1],
    ],
  },
  {
    day: "Thursday",
    date: "6 May",
    tides: [
      ["High", "05:40", 4.5],
      ["Low", "11:52", 1.2],
      ["High", "18:05", 4.4],
    ],
  },
  {
    day: "Friday",
    date: "7 May",
    tides: [
      ["Low", "00:17", 1.3],
      ["High", "06:30", 4.3],
      ["Low", "12:42", 1.4],
      ["High", "18:55", 4.1],
    ],
  },
  {
    day: "Saturday",
    date: "8 May",
    tides: [
      ["Low", "01:07", 1.5],
      ["High", "07:20", 4.0],
      ["Low", "13:32", 1.6],
      ["High", "19:45", 3.9],
    ],
  },
  {
    day: "Sunday",
    date: "9 May",
    tides: [
      ["Low", "01:57", 1.7],
      ["High", "08:10", 3.8],
      ["Low", "14:22", 1.8],
      ["High", "20:35", 3.7],
    ],
  },
];

const highest = Math.max(...week.flatMap(({ tides }) => tides.map(([, , height]) => height)));

function tideRow([kind, time, height]) {
  return `
    <li class="tide ${kind.toLowerCase()}">
      <span class="kind">${kind}</span>
      <time>${time}</time>
      <span class="height">${height.toFixed(1)} m</span>
      <span class="level" style="--level: ${height / highest}" aria-hidden="true"></span>
    </li>`;
}

document.getElementById("week").innerHTML = week
  .map(
    ({ day, date, tides }) => `
      <section class="day">
        <h2>${day} <span>${date}</span></h2>
        <ul>${tides.map(tideRow).join("")}</ul>
      </section>`,
  )
  .join("");
