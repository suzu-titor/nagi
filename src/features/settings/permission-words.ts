import type { PermissionKind } from "../../lib/commands/system";

/** What each permission is called in a list, and how a site asks for it. */
export const PERMISSIONS: Record<PermissionKind, { name: string; asks: string }> = {
  camera: { name: "Camera", asks: "use your camera" },
  microphone: { name: "Microphone", asks: "use your microphone" },
  location: { name: "Location", asks: "know where you are" },
  notifications: { name: "Notifications", asks: "show notifications" },
  clipboard: { name: "Clipboard", asks: "read what you have copied" },
  popups: { name: "Pop-ups", asks: "open a new window" },
  sensors: { name: "Motion sensors", asks: "use motion and light sensors" },
  autoDownloads: { name: "Several downloads", asks: "download several files" },
  fileReadWrite: { name: "Editing files", asks: "edit files you choose" },
  autoplay: { name: "Sound by itself", asks: "play sound by itself" },
  localFonts: { name: "Your fonts", asks: "see the fonts on your computer" },
  midi: { name: "MIDI devices", asks: "use your MIDI devices" },
  windowManagement: { name: "Window placement", asks: "place windows on your screens" },
};
