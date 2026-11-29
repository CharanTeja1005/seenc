// The Seenc logo, as shown inside Obsidian.
import { addIcon } from "obsidian";
import header from "../../assets/seenc-header.webp";
import letter from "../../assets/seenc-icon.png";

/** The S from the logo, used for the sync button. */
export const ICON = "seenc-s";
/** The whole logo, shown at the top of the settings page. */
export const HEADER = header;

export function registerIcon(): void {
  // Obsidian draws icons in a 100 by 100 box.
  addIcon(ICON, `<image href="${letter}" width="100" height="100"/>`);
}
