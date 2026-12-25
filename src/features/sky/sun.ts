/** Where the sun is and how much of the moon is lit, worked out here and asked of nobody. */

const DEG = Math.PI / 180;
const DAY = 86_400_000;
/** Noon on 1 January 2000, from which astronomers count days. */
const J2000 = Date.UTC(2000, 0, 1, 12);

const sin = (deg: number) => Math.sin(deg * DEG);
const cos = (deg: number) => Math.cos(deg * DEG);
const turn = (deg: number) => ((deg % 360) + 360) % 360;

export interface Sun {
  /** Degrees above the horizon, below zero at night. */
  altitude: number;
  /** Before its highest point of the day. */
  rising: boolean;
}

/** Good to about a tenth of a degree, which is half a minute of a sunset. */
export function sunAt(time: number, latitude: number, longitude: number): Sun {
  const days = (time - J2000) / DAY;
  const anomaly = 357.529 + 0.98560028 * days;
  const mean = 280.459 + 0.98564736 * days;
  const along = mean + 1.915 * sin(anomaly) + 0.02 * sin(2 * anomaly);
  const tilt = 23.439 - 0.00000036 * days;
  const ascension = Math.atan2(cos(tilt) * sin(along), cos(along)) / DEG;
  const declination = Math.asin(sin(tilt) * sin(along)) / DEG;
  const sidereal = 280.46062 + 360.98564737 * days + longitude;
  /** Negative while the sun is in the east. */
  const hour = turn(sidereal - ascension + 180) - 180;
  const height = sin(latitude) * sin(declination) + cos(latitude) * cos(declination) * cos(hour);
  return { altitude: Math.asin(height) / DEG, rising: hour < 0 };
}

/** A place in the middle latitudes stands in for one that nobody has named. */
const MIDDLE = 38;

/**
 * The sun by the computer's clock and the season alone, for when no place is chosen.
 * Summer time says which half of the year is summer; without it, June is.
 */
export function sunByClock(time: number): Sun {
  const now = new Date(time);
  const ahead = (month: number) => -new Date(now.getFullYear(), month, 1).getTimezoneOffset();
  const [january, july] = [ahead(0), ahead(6)];
  const standard = Math.min(january, july) * 60_000;
  // As if the zone's own standard time were Greenwich's, with noon a little after twelve.
  return sunAt(time + standard, january > july ? -MIDDLE : MIDDLE, -4);
}

export interface Moon {
  /** 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  phase: number;
  /** The part of its face that is lit, 0 to 1. */
  lit: number;
}

/** From the angle between moon and sun with its six largest wobbles: good to an hour or so. */
export function moonAt(time: number): Moon {
  const t = (time - J2000) / DAY / 36_525;
  const apart = 297.8502 + 445_267.1115 * t;
  const sun = 357.5291 + 35_999.0503 * t;
  const moon = 134.9634 + 477_198.8676 * t;
  const angle = turn(
    apart +
      6.289 * sin(moon) -
      2.1 * sin(sun) +
      1.274 * sin(2 * apart - moon) +
      0.658 * sin(2 * apart) +
      0.214 * sin(2 * moon) +
      0.11 * sin(apart),
  );
  return { phase: angle / 360, lit: (1 - cos(angle)) / 2 };
}
