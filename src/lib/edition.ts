/** Whether this is the edition with a Chromium of its own, which says so before anything runs. */
export const ownChromium = () => "__NAGI_CHROMIUM__" in window;
