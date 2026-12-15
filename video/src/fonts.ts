import { loadFont as loadManrope } from "@remotion/google-fonts/Manrope";
import { loadFont as loadHostGrotesk } from "@remotion/google-fonts/HostGrotesk";

export const manrope = loadManrope("normal", {
  weights: ["400", "500", "600", "700", "800"],
  subsets: ["latin"],
}).fontFamily;

export const host = loadHostGrotesk("normal", {
  weights: ["500", "600", "700"],
  subsets: ["latin"],
}).fontFamily;
