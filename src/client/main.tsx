import { createRoot } from "react-dom/client";
import { App } from "./app";
// Bundled SIL OFL fonts matching the render service's baked TTFs (zero CDN fetches).
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/montserrat/wght.css";
import "@fontsource-variable/montserrat/wght-italic.css";
import "@fontsource/anton/400.css";
import "@fontsource/barlow-condensed/700.css";
import "@fontsource/barlow-condensed/900.css";
import "@fontsource/barlow-condensed/900-italic.css";
import "@fontsource/bangers/400.css";
import "@fontsource/dm-serif-display/400.css";
import "@fontsource/dm-serif-display/400-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles.css";

// Agent dual-mode: an agent driving a browser passes ?agent (or mode=agent).
// Mark <html> so the stylesheet can enlarge tap targets for reliable clicking.
const q = new URLSearchParams(location.search);
if (q.has("agent") || q.get("mode") === "agent") {
  document.documentElement.setAttribute("data-agent", "");
}

createRoot(document.getElementById("app")!).render(<App />);
