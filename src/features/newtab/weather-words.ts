/** What the WMO weather codes mean, and which of the small drawings goes with each. */

export type Sky = "sun" | "moon" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm";

export function weatherWords(code: number, isDay = true): { said: string; sky: Sky } {
  const clear = isDay ? "sun" : "moon";
  if (code === 0) return { said: "Clear", sky: clear };
  if (code === 1) return { said: "Mostly clear", sky: clear };
  if (code === 2) return { said: "Partly cloudy", sky: "partly" };
  if (code === 3) return { said: "Overcast", sky: "cloud" };
  if (code === 45 || code === 48) return { said: "Fog", sky: "fog" };
  if (code >= 51 && code <= 57) return { said: "Drizzle", sky: "rain" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { said: code >= 80 ? "Showers" : "Rain", sky: "rain" };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86)
    return { said: "Snow", sky: "snow" };
  if (code >= 95) return { said: "Thunderstorm", sky: "storm" };
  return { said: "Unsettled", sky: "cloud" };
}
